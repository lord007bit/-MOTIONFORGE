/**
 * React binding for the preview loop.
 *
 * This hook exists so that the React layer owns *no* render authority. It
 * forwards an explicit frame number to `PreviewLoop`, publishes the loop's
 * snapshot into component state, and tears the worker down on unmount. It never
 * infers a frame from elapsed time, never calls into `@mf/gpu`, and never
 * re-implements any part of evaluation or pass compilation.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectDocument } from '@mf/doc';
import { createRendererClient, type RendererClient, type RendererEvents } from './RendererClient.js';
import {
  createPreviewLoop,
  type PreviewLoop,
  type PreviewLoopOptions,
  type PreviewSnapshot,
} from './PreviewLoop.js';

export type PreviewLoopRender3D = NonNullable<PreviewLoopOptions['render3d']>;
import type { ImagePixelSource, Scene3DEnvironmentSource, Scene3DModelSource } from '@mf/eval';

const IDLE: PreviewSnapshot = {
  status: 'idle',
  diagnostics: null,
  metrics: null,
  lastSignature: null,
  lastFrame: null,
  renderedFrame: null,
  planDiagnostics: [],
  error: null,
  compileMs: 0,
  skippedLayers: [],
};

export interface UsePreviewLoopResult {
  readonly snapshot: PreviewSnapshot;
  /**
   * The worker client, once `attach` has run; `null` before that and after teardown.
   *
   * Exposed so **export can use the same worker**. The alternative — a second `RendererClient` for
   * export — would create a second device, which is the one thing the P5 ownership contract
   * forbids, and would mean the exported pixels came from a renderer the preview had never been
   * compared against.
   *
   * As state rather than a ref because a component that needs it must re-render when it appears;
   * it changes exactly twice per mount (set, cleared).
   */
  readonly client: RendererClient | null;
  /** Attach a canvas and start the worker. Safe to call once per canvas. */
  readonly attach: (canvas: HTMLCanvasElement) => void;
  /** Ask for a specific frame of a specific document. */
  readonly present: (
    doc: ProjectDocument,
    frame: number,
    imagePixels?: ImagePixelSource,
    textUnavailable?: ReadonlyMap<string, string>,
    /** Playback is running, so particles draw at the draft budget. */
    animated?: boolean,
    /** Audio-driven property values, already resolved to numbers by the caller. */
    bindingValues?: ReadonlyMap<string, number>,
    /** Parsed models for 3D model objects (R6.5). */
    models?: Scene3DModelSource,
    /** Decoded environment maps (R6.7). */
    environments?: Scene3DEnvironmentSource,
  ) => void;
  readonly resize: (width: number, height: number) => void;
  readonly refreshStats: () => void;
}

export interface UsePreviewLoopOptions {
  /**
   * Render 3D layers for a frame. Threaded straight through to `PreviewLoop`, which is where the
   * two-pass evaluation lives; the hook only carries it.
   *
   * Read from a ref by the memoised loop factory so that passing an inline arrow does not tear the
   * worker down and rebuild it on every parent render — the same reasoning as `onRendererReady` in
   * `Viewport`.
   */
  readonly render3d?: PreviewLoopRender3D;
}

export function usePreviewLoop(loopOptions: UsePreviewLoopOptions = {}): UsePreviewLoopResult {
  const [snapshot, setSnapshot] = useState<PreviewSnapshot>(IDLE);
  const [client, setClient] = useState<RendererClient | null>(null);
  const loopRef = useRef<PreviewLoop | null>(null);
  const clientRef = useRef<ReturnType<typeof createRendererClient> | null>(null);

  /**
   * Identity of the worker that currently owns the canvas, or null.
   *
   * A canvas transferred with `transferControlToOffscreen` is permanently bound
   * to a placeholder bitmap: it can only be attached once per *canvas element*,
   * but React StrictMode mounts effects twice in development and tears the
   * worker down in between. So the guard must key on the canvas element while
   * still allowing a fresh worker after a teardown — the previous owner is
   * disposed before the new one is created, which is why re-attaching the same
   * element is safe here.
   */
  const ownerRef = useRef<HTMLCanvasElement | null>(null);
  const mountedRef = useRef(false);
  const pendingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  /**
   * The 3D renderer, held in a ref so `attach` stays referentially stable.
   *
   * `attach` is memoised with an empty dependency list because re-creating it tears down and
   * rebuilds the worker; a `render3d` in its closure would either break that or capture a stale
   * callback. A ref decouples "which function renders 3D" from "which worker owns the canvas".
   */
  const render3dRef = useRef<PreviewLoopRender3D | undefined>(loopOptions.render3d);
  render3dRef.current = loopOptions.render3d;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const loop = loopRef.current;
      loopRef.current = null;
      const current = clientRef.current;
      clientRef.current = null;
      ownerRef.current = null;
      pendingCanvasRef.current = null;
      setClient(null);
      if (loop) void loop.dispose();
      else if (current) current.dispose();
    };
  }, []);

  const attach = useCallback((canvas: HTMLCanvasElement) => {
    if (!mountedRef.current) return;
    // Already owned by this mount: nothing to do.
    if (ownerRef.current === canvas && loopRef.current) return;
    ownerRef.current = canvas;
    pendingCanvasRef.current = canvas;

    // The worker is constructed here, in the app layer, so `@mf/render` and
    // `@mf/gpu` stay free of bundler-specific worker imports.
    // The loop writes its handlers into this object; the client reads them at
    // event time, so the loop can own the status transitions.
    try {
      if (typeof Worker === 'undefined' || typeof canvas.transferControlToOffscreen !== 'function') {
        throw new Error('Web Workers and OffscreenCanvas transfer are required for WebGPU rendering.');
      }
      const events: RendererEvents = {};
      const newClient = createRendererClient(
        () => new Worker(new URL('../workers/render.worker.ts', import.meta.url), { type: 'module' }),
        events,
      );
      clientRef.current = newClient;
      const render3d = render3dRef.current;
      const loop = createPreviewLoop({
        client: newClient,
        onSnapshot: setSnapshot,
        events,
        ...(render3d === undefined ? {} : { render3d }),
      });
      loopRef.current = loop;
      setClient(newClient);

      // The worker owns the GPU device and draws into this canvas, so the bitmap
      // is transferred rather than shared.
      const offscreen = canvas.transferControlToOffscreen();
      void loop.init(offscreen);
    } catch (cause) {
      const current = clientRef.current;
      clientRef.current = null;
      loopRef.current = null;
      setClient(null);
      if (current) void current.dispose();
      setSnapshot({ ...IDLE, status: 'unavailable', error: {
        code: 'RENDER_CAPABILITY_UNAVAILABLE',
        message: cause instanceof Error ? cause.message : String(cause), recoverable: false,
      } });
    }

  }, []);

  const present = useCallback(
    (
      doc: ProjectDocument,
      frame: number,
      imagePixels?: ImagePixelSource,
      textUnavailable?: ReadonlyMap<string, string>,
      animated?: boolean,
      bindingValues?: ReadonlyMap<string, number>,
      models?: Scene3DModelSource,
      environments?: Scene3DEnvironmentSource,
    ) => {
      loopRef.current?.present(doc, frame, imagePixels, textUnavailable, animated, bindingValues, models, environments);
    },
    [],
  );

  const resize = useCallback((width: number, height: number) => {
    loopRef.current?.resize(width, height);
  }, []);

  const refreshStats = useCallback(() => {
    loopRef.current?.refreshStats();
  }, []);

  return { snapshot, client, attach, present, resize, refreshStats };
}
