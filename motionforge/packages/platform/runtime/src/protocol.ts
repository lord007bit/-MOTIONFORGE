/**
 * Render-worker protocol (the Stage 2 portion of P5).
 *
 * Typed discriminated unions with request/response envelopes. Comlink was
 * rejected in the proposal because implicit proxying hides transfer costs; this
 * protocol makes every transfer explicit and every message diagnosable.
 *
 * The contract established here is *ownership*, not throughput: the worker owns
 * the device and all GPU resources; the main thread sends data and receives
 * statistics. Throughput measurement is Stage 11.
 */
export const PROTOCOL_VERSION = 1 as const;

export interface SerializedFrame {
  readonly plan: unknown; // RenderPlan, kept structural to avoid a gpu→render type cycle in the worker boundary
  readonly signature: string;
}

/** Main thread → worker. */
export type MainToWorker =
  | { readonly type: 'init'; readonly requestId: number; readonly canvas: OffscreenCanvas }
  | { readonly type: 'render'; readonly requestId: number; readonly signature: string; readonly plan: unknown }
  | { readonly type: 'resize'; readonly requestId: number; readonly width: number; readonly height: number }
  /**
   * Execute one compiled plan into an offscreen rgba8unorm target and return its pixels.
   *
   * Added for Stage 11 export. Export renders at the composition's own size, into textures it owns,
   * and reads the result back — none of which the presentation path can do, because it draws into
   * the swap-chain texture and never reads it. Routing this through the same worker keeps the
   * single-device rule intact: an export would otherwise have to create a device of its own, which
   * the P5 contract forbids and the boundary test in `tests/integration/boundaries.test.ts` exists
   * to catch.
   *
   * The plan is `unknown` for the same reason `render`'s is: the worker boundary must not import
   * `@mf/render`'s types into a package that the renderer already depends on.
   */
  | {
      readonly type: 'rasterise';
      readonly requestId: number;
      readonly plan: unknown;
      readonly width: number;
      readonly height: number;
    }
  | { readonly type: 'stats'; readonly requestId: number }
  | { readonly type: 'dispose'; readonly requestId: number }
  /**
   * Test-only: destroy the live device to exercise the real loss lifecycle.
   * The product UI never sends this; it exists for the recovery suite.
   */
  | { readonly type: 'debugDestroyDevice'; readonly requestId: number };

export interface WorkerMetrics {
  readonly framesSubmitted: number;
  readonly framesRendered: number;
  readonly framesSkipped: number;
  readonly lastCpuMs: number;
  readonly meanCpuMs: number;
  readonly draws: number;
  readonly vertexBytes: number;
  readonly resourcesAlive: number;
  readonly resourcesCreated: number;
  readonly resourcesDisposed: number;
  readonly estimatedAliveBytes: number;
  readonly peakAlive: number;
}

export interface WorkerDiagnostics {
  readonly state: 'idle' | 'ready' | 'rendering' | 'lost' | 'unavailable' | 'disposed';
  readonly vendor: string;
  readonly architecture: string;
  readonly description: string;
  readonly preferredFormat: string;
  readonly maxTextureDimension2D: number;
  readonly width: number;
  readonly height: number;
  readonly unavailableReason: string | null;
  /**
   * How many times the device has been lost and a recovery attempted. Reported
   * so the UI can distinguish "healthy" from "recovered once, be careful".
   */
  readonly deviceLossCount: number;
}

/** Worker → main thread. */
export type WorkerToMain =
  | { readonly type: 'ready'; readonly requestId: number; readonly diagnostics: WorkerDiagnostics }
  | { readonly type: 'rendered'; readonly requestId: number; readonly signature: string; readonly metrics: WorkerMetrics }
  | { readonly type: 'metrics'; readonly requestId: number; readonly metrics: WorkerMetrics; readonly diagnostics: WorkerDiagnostics }
  | { readonly type: 'error'; readonly requestId: number; readonly code: string; readonly message: string; readonly recoverable: boolean }
  | { readonly type: 'lost'; readonly requestId: number; readonly reason: string; readonly message: string }
  | { readonly type: 'disposed'; readonly requestId: number }
  /**
   * Pixels from `rasterise`, RGBA8, row-major, sRGB-encoded.
   *
   * Transferred rather than copied: a 4K tile is 4 MB and a 40-tile export would otherwise copy
   * 160 MB through the structured clone algorithm.
   */
  | {
      readonly type: 'rasterised';
      readonly requestId: number;
      readonly width: number;
      readonly height: number;
      readonly pixels: ArrayBuffer;
      /** Why the plan could not be executed, when it could not. */
      readonly error: string | null;
      readonly stats: {
        readonly draws: number;
        readonly passes: number;
        readonly cpuMs: number;
        /**
         * Image layers the executor could not draw, with the reason.
         *
         * Carried across the worker boundary because the executor has collected this since
         * before Correction Stage 1 and **nothing read it**: an image whose texture upload
         * failed vanished from the frame and the job reported success. Optional so an older
         * worker build stays compatible; absent means "no issues reported", never "unknown".
         */
        readonly imageIssues?: readonly string[];
      };
    };

export const isMainToWorker = (v: unknown): v is MainToWorker =>
  typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';

let requestSeq = 0;
export const nextRequestId = (): number => { requestSeq += 1; return requestSeq; };
