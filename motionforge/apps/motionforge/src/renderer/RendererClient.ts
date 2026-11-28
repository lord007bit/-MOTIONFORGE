/**
 * Main-thread client for the render worker.
 *
 * The only object in the app that talks to the worker. It owns the message
 * envelopes, correlates responses by request id, forwards the OffscreenCanvas
 * once (transferable, so the main thread keeps no reference), and exposes
 * metrics/diagnostics as events.
 */
import {
  nextRequestId,
  type MainToWorker,
  type WorkerDiagnostics,
  type WorkerMetrics,
  type WorkerToMain,
} from '@mf/runtime';
import type { RenderPlan } from '@mf/render';

export interface RendererError {
  readonly code: string;
  readonly message: string;
  readonly recoverable: boolean;
}

export interface RendererEvents {
  onReady?: (diagnostics: WorkerDiagnostics) => void;
  onRendered?: (signature: string, metrics: WorkerMetrics) => void;
  onMetrics?: (metrics: WorkerMetrics, diagnostics: WorkerDiagnostics) => void;
  onError?: (error: RendererError) => void;
  onLost?: (reason: string, message: string) => void;
  onDisposed?: () => void;
}

export interface RasteriseResult {
  readonly ok: boolean;
  readonly width: number;
  readonly height: number;
  /** RGBA8, tightly packed, sRGB-encoded. Present only when `ok`. */
  readonly pixels: Uint8Array | null;
  readonly error: string | null;
  readonly draws: number;
  readonly passes: number;
  readonly cpuMs: number;
  /**
   * Image layers the executor could not draw, with the reason.
   *
   * Empty when the frame was fully drawn. This reaches the export report through
   * `frame-source`, which is what stops a dropped image layer from being reported as success.
   */
  readonly imageIssues: readonly string[];
}

export interface RendererClient {
  init(canvas: OffscreenCanvas): Promise<WorkerDiagnostics>;
  render(plan: RenderPlan, signature: string): void;
  resize(width: number, height: number): void;
  requestStats(): void;
  /**
   * Draw a plan into an offscreen target and return the pixels.
   *
   * The main thread's only way to obtain rendered pixels. It exists for export — the presentation
   * path draws into the swap chain and never reads it — and it deliberately returns a promise,
   * because an export needs the bytes before it can write a file, unlike a preview frame which may
   * be dropped.
   */
  rasterise(plan: RenderPlan, width: number, height: number, signal?: AbortSignal): Promise<RasteriseResult>;
  dispose(): Promise<void>;
  readonly terminated: boolean;
}

export function createRendererClient(
  createWorker: () => Worker,
  events: RendererEvents,
): RendererClient {
  const worker = createWorker();
  const pending = new Map<number, { resolve: (v: WorkerDiagnostics) => void; reject: (e: unknown) => void }>();
  /**
   * Pending `rasterise` calls, kept apart from `pending` rather than folded into it.
   *
   * The two carry different payloads and, more importantly, different failure semantics: an `init`
   * that never answers leaves the preview unavailable, while a `rasterise` that never answers must
   * fail one export job and leave the app running. Sharing a map would mean one resolver typed to
   * satisfy both, which is how a timeout intended for one path starts cancelling the other.
   */
  const pendingRaster = new Map<number, { resolve: (v: RasteriseResult) => void; reject: (e: unknown) => void }>();
  let terminated = false;
  let closing = false;
  let disposal: Promise<void> | null = null;
  let finishDisposal: (() => void) | null = null;
  const rejectWork = (error: unknown): void => {
    for (const waiter of pending.values()) waiter.reject(error);
    for (const waiter of pendingRaster.values()) waiter.reject(error);
    pending.clear();
    pendingRaster.clear();
  };
  const terminate = (): void => {
    if (terminated) return;
    terminated = true;
    worker.terminate();
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
  };
  const fatal = (message: string): void => {
    rejectWork(new Error(message));
    terminate();
    finishDisposal?.();
    events.onError?.({ code: 'WORKER_CRASH', message, recoverable: false });
  };
  worker.onmessage = (event: MessageEvent<WorkerToMain>) => {
    const msg = event.data;
    if (terminated || (closing && msg.type !== 'disposed')) return;
    switch (msg.type) {
      case 'ready': {
        pending.get(msg.requestId)?.resolve(msg.diagnostics);
        pending.delete(msg.requestId);
        events.onReady?.(msg.diagnostics);
        break;
      }
      case 'rendered':
        events.onRendered?.(msg.signature, msg.metrics);
        break;
      case 'metrics':
        events.onMetrics?.(msg.metrics, msg.diagnostics);
        break;
      case 'error': {
        const err: RendererError = { code: msg.code, message: msg.message, recoverable: msg.recoverable };
        pending.get(msg.requestId)?.reject(err);
        pending.delete(msg.requestId);
        pendingRaster.get(msg.requestId)?.reject(new Error(msg.message));
        pendingRaster.delete(msg.requestId);
        events.onError?.(err);
        break;
      }
      case 'lost':
        rejectWork(new Error(`GPU device lost: ${msg.message}`));
        events.onLost?.(msg.reason, msg.message);
        break;
      case 'rasterised': {
        const waiter = pendingRaster.get(msg.requestId);
        pendingRaster.delete(msg.requestId);
        if (!waiter) break;
        waiter.resolve({
          ok: msg.error === null,
          width: msg.width,
          height: msg.height,
          pixels: msg.error === null ? new Uint8Array(msg.pixels) : null,
          error: msg.error,
          draws: msg.stats.draws,
          passes: msg.stats.passes,
          cpuMs: msg.stats.cpuMs,
          imageIssues: msg.stats.imageIssues ?? [],
        });
        break;
      }
      case 'disposed':
        events.onDisposed?.();
        finishDisposal?.();
        break;
    }
  };

  worker.onerror = (event) => { fatal(event.message || 'The render worker crashed.'); };
  worker.onmessageerror = () => { fatal('The render worker response could not be decoded.'); };

  const send = (msg: MainToWorker, transfer: Transferable[] = []): void => {
    if (terminated || (closing && msg.type !== 'dispose')) return;
    try { worker.postMessage(msg, transfer); }
    catch (cause) { fatal(cause instanceof Error ? cause.message : String(cause)); }
  };

  return {
    get terminated() { return terminated; },

    init(canvas) {
      if (terminated || closing) return Promise.reject(new Error('The render worker has been disposed.'));
      const requestId = nextRequestId();
      return new Promise<WorkerDiagnostics>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.get(requestId)?.reject(new Error('Render worker did not respond to init within 10s.'));
        }, 10_000);
        const cleanup = (): void => { clearTimeout(timer); pending.delete(requestId); };
        pending.set(requestId, {
          resolve: (value) => { cleanup(); resolve(value); },
          reject: (error) => { cleanup(); reject(error); },
        });
        send({ type: 'init', requestId, canvas }, [canvas]);
      });
    },

    render(plan, signature) {
      send({ type: 'render', requestId: nextRequestId(), signature, plan });
    },

    resize(width, height) {
      send({ type: 'resize', requestId: nextRequestId(), width, height });
    },

    requestStats() {
      send({ type: 'stats', requestId: nextRequestId() });
    },

    rasterise(plan, width, height, signal) {
      if (terminated || closing) {
        return Promise.resolve<RasteriseResult>({ ok: false, width: 0, height: 0, pixels: null, error: 'the render worker has been disposed', draws: 0, passes: 0, cpuMs: 0, imageIssues: [] });
      }
      const requestId = nextRequestId();
      return new Promise<RasteriseResult>((resolve, reject) => {
        /**
         * A worker that stops answering must fail the job, not hang it.
         *
         * The limit is generous because a 4K tile on a software rasteriser genuinely takes seconds;
         * it exists to turn a dead worker into a reported failure rather than a progress bar that
         * never moves. The same reasoning as `init`'s timeout, with a budget that matches the work.
         */
        const timer = setTimeout(() => {
          if (!pendingRaster.has(requestId)) return;
          pendingRaster.get(requestId)?.reject(new Error(`the render worker did not return pixels within 120s (${String(width)}×${String(height)})`));
        }, 120_000);
        const onAbort = (): void => {
          pendingRaster.get(requestId)?.reject(new DOMException('Export cancelled', 'AbortError'));
        };
        const settle = (fn: () => void): void => {
          clearTimeout(timer);
          pendingRaster.delete(requestId);
          signal?.removeEventListener('abort', onAbort);
          fn();
        };
        pendingRaster.set(requestId, {
          resolve: (value) => { settle(() => { resolve(value); }); },
          reject: (error) => { settle(() => { reject(error instanceof Error ? error : new Error(String(error))); }); },
        });
        /**
         * Cancellation is observed here rather than inside the worker, because aborting a submitted
         * command buffer is not something WebGPU offers. The worker finishes the tile and its result
         * is discarded; what cancellation buys is that the *next* tile is never requested, which is
         * where the time actually goes.
         */
        if (signal) {
          if (signal.aborted) { onAbort(); return; }
          signal.addEventListener('abort', onAbort, { once: true });
        }
        send({ type: 'rasterise', requestId, plan: plan as unknown, width, height });
      });
    },

    dispose() {
      if (disposal) return disposal;
      if (terminated) return Promise.resolve();
      closing = true;
      rejectWork(new Error('The render worker has been disposed.'));
      disposal = new Promise<void>((resolve) => {
        const timer = setTimeout(() => { finishDisposal?.(); }, 2000);
        finishDisposal = () => {
          clearTimeout(timer);
          finishDisposal = null;
          terminate();
          resolve();
        };
        send({ type: 'dispose', requestId: nextRequestId() });
      });
      return disposal;
    },
  };
}
