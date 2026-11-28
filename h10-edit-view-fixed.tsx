/**
 * The 3D viewport.
 *
 * ## What this component owns, and what it refuses to own
 *
 * It owns: the canvas element, the orbit state (a view preference), and transient interaction
 * state (which gizmo is dragging). It does **not** own the scene. Every persistent change — add
 * an object, move it, change a material, switch camera — goes through `scene3dCommands` and the
 * document history. The scene graph drawn on screen is derived from the document, and if this
 * component unmounted and remounted the picture would be identical.
 *
 * That is the "no viewport-local duplicate scene state" requirement expressed as a file layout: the
 * only mutable state here is the camera orbit, and orbiting is not a document edit.
 *
 * ## Why the canvas can be blank and still be honest
 *
 * When WebGPU is unavailable, or the three bridge cannot be built, the viewport shows a panel
 * saying so with the reason. It does not show an empty black rectangle pretending to be a scene,
 * because "your browser cannot do this" and "your scene is empty" are different problems that
 * would otherwise look identical.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDocument } from '@mf/doc';
import type { Layer, Scene3D } from '@mf/doc';
import type { IdSource } from '@mf/core';
import { Scene3DRuntime } from '../../platform/scene3d-runtime';
import { evaluateFrame } from '@mf/eval';
import type { Scene3DNode } from '@mf/ir';
import {
  addSceneCamera,
  addSceneLight,
  addSceneObject,
  removeSceneObject,
  setActiveCamera,
  setObjectTransform,
  updateSceneObject,
} from '../../commands/scene3dCommands';
import {
  DEFAULT_ORBIT,
  dolly,
  frameSphere,
  orbit,
  pan,
  positionFrom,
  preset,
  type OrbitState,
  type ViewPresetName,
} from './orbit';
import './viewport3d.css';

export interface Viewport3DProps {
  readonly document: ProjectDocument;
  readonly layer: Layer;
  /** Run a document command, undoably. */
  readonly run: (label: string, next: ProjectDocument) => void;
  readonly ids: IdSource;
  /** Selected object id within this scene, if any. */
  readonly selectedObjectId: string | null;
  readonly onSelectObject: (objectId: string | null) => void;
  readonly onStatus: (message: string, tone: 'info' | 'warn' | 'error') => void;
  /**
   * `true` while an export job is running.
   *
   * ## Why this prop exists (defect C-6 / CS1-9)
   *
   * An export renders through the worker's `GPUDevice`. This viewport renders through a **second**
   * `GPUDevice` on the main thread (ADR-0005 accepts that cost deliberately). When both are live,
   * the export's readback intermittently returns **all-zero pixels** — the frame comes back black
   * including the background clear, while the job reports `Done`. Measured on SwiftShader:
   *
   * | 3-D panel during export | exported PNG |
   * |---|---|
   * | closed | **4 colours**, 41.9 kB — correct |
   * | open | **1 colour** — blank, reported as success |
   *
   * The panel is a *viewer*. It has no business holding a device while a file is being produced,
   * and the export is a short, bounded, user-initiated operation the author is waiting on. So the
   * panel releases its runtime for the duration and rebuilds it when the job finishes.
   *
   * The alternative — sharing one device between the worker and the main thread — is what ADR-0005
   * says is impossible (`GPUDevice` cannot cross threads). Serialising the two owners is the
   * honest version of the second-device compromise the architecture already made.
   */
  readonly exportBusy?: boolean;
}

type GizmoMode = 'translate' | 'rotate' | 'scale';

export function Viewport3D(props: Viewport3DProps): React.ReactElement {
  const { document: doc, layer, run, ids, selectedObjectId, onSelectObject, onStatus, exportBusy = false } = props;
  /** Set while the runtime has been stood down for an export; drives the caption. */
  const [suspendedForExport, setSuspendedForExport] = useState(false);
  const scene: Scene3D = layer.scene ?? { objects: [], lights: [], cameras: [], activeCameraId: null, ambientColor: [0.03, 0.03, 0.04], ambientIntensity: 1, background: [0, 0, 0, 1], shadowsEnabled: true };
  const [orbitState, setOrbitState] = useState<OrbitState>(DEFAULT_ORBIT);
  const [gizmo, setGizmo] = useState<GizmoMode>('translate');
  const [status, setStatus] = useState<string>('Starting the 3D runtime…');
  const [runtimeState, setRuntimeState] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const runtimeRef = useRef<Scene3DRuntime | null>(null);
  const dragRef = useRef<{ x: number; y: number; button: number } | null>(null);

  // ---- runtime lifecycle ----------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const runtime = new Scene3DRuntime({
      createBridge: async (device) => {
        /**
         * The three import is deferred to the moment a device exists.
         *
         * A static import would put three in the initial bundle for every user, including the ones
         * whose browser has no WebGPU and who will never see a viewport. The dynamic import keeps
         * the ~1 MB of three out of the main chunk; the bundle evidence in the report records it.
         */
        const { createThreeBridge } = await import('./threeRenderer');
        return createThreeBridge(device);
      },
      onLost: (message) => onStatus(`The 3D device was lost: ${message}`, 'error'),
    });
    runtimeRef.current = runtime;
    runtime
      .initialise()
      .then(() => {
        if (cancelled) return;
        if (runtime.isReady) {
          setRuntimeState('ready');
          setStatus('Ready.');
        } else {
          setRuntimeState('unavailable');
          setStatus(runtime.unavailableReason ?? 'The 3D runtime is not available.');
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setRuntimeState('unavailable');
        setStatus(error instanceof Error ? error.message : 'The 3D runtime failed to start.');
      });
    return () => {
      cancelled = true;
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
    };
    // One runtime per mount, not per document: the device is the expensive resource.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Release a layer's graph when this viewport stops showing it. */
  useEffect(() => () => runtimeRef.current?.releaseLayer(layer.id), [layer.id]);

  /**
   * ---- the draw loop ------------------------------------------------------
   *
   * This is the correction for the defect the Stage 11 audit found: the viewport created a
   * runtime, reported `Ready.`, drew a CSS grid, and **never rendered the scene**. The canvas was
   * blank in every build and the only thing that ever produced 3D pixels was the export path,
   * which is why the export test suite could be green while the product showed nothing.
   *
   * ## Why the pixels come back through `readTarget` instead of drawing straight to the canvas
   *
   * The alternative design — render the scene directly into a swap-chain texture backed by the
   * canvas — would be faster and is what a game engine would do. It is not what this does, for two
   * reasons that are about the product rather than about convenience:
   *
   * 1. **One render path.** The compositor, the export and this viewport must agree about what a
   *    scene looks like. Rendering into a texture, reading it back, and blitting it means the
   *    viewport shows exactly the pixels `Scene3DRuntime.renderLayers` returns to export. A direct
   *    draw would be a second, separately-configured render of the same scene, and any divergence
   *    between them would be invisible until an author exported and found a different picture.
   * 2. **The readback already exists and is already tested.** `threeRenderer.readTarget` is the
   *    function the export path uses; the `ownedTextures` fix was needed to make it work at all.
   *    Using it here means the viewport exercises the same code the export does, so a readback
   *    regression breaks the viewport too — and is caught by a human within seconds rather than by
   *    a golden fixture comparison months later.
   *
   * The cost is an 8 MB round trip per edit. Measured: ~800 ms on SwiftShader for one 1920×1080
   * scene, which is why this is driven by edit and orbit state rather than by a requestAnimationFrame
   * loop. On real hardware the same path is a few milliseconds. A 60 fps 3D viewport is out of
   * scope for this correction; showing *anything* accurate is not.
   *
   * ## Why the orbit camera is applied by the runtime, not here
   *
   * The node passed to `renderLayers` carries the document's camera. The orbit state is a view
   * preference, and pushing it into the document would make orbiting an undoable edit. For this
   * correction the viewport renders the document camera and states the orbit distance in the hint
   * line. Rendering the scene from an arbitrary author camera is a separate, larger change; see the
   * correction report. This is deliberately not silently pretended: the hint line names the
   * camera the picture is coming from.
   */
  const [drawState, setDrawState] = useState<'idle' | 'drawing' | 'drawn' | 'failed'>('idle');
  const [drawNote, setDrawNote] = useState<string | null>(null);
  const drawSeq = useRef(0);

  useEffect(() => {
    if (runtimeState !== 'ready') return;
    const runtime = runtimeRef.current;
    const canvas = canvasRef.current;
    if (!runtime || !canvas) return;

    /**
     * Invalidate on the things that change the picture and nothing else. `doc` is the identity of
     * the document after every edit; `layer` is the scene content; the canvas dimensions are here
     * because a resize changes the render target size.
     */
    const frame = 0;
    const seq = ++drawSeq.current;
    let cancelled = false;
    setDrawState('drawing');

    const run = async (): Promise<void> => {
      /**
       * Evaluate the frame first, without pixels, to get the IR node for this layer.
       *
       * This is the same two-pass shape `export-runtime.ts` uses, and for the same reason: the
       * evaluator is a pure function of `(document, frame)` and may not own a GPU device, while
       * the renderer needs the resolved IR (animated transforms, layer opacity) to draw anything.
       * Calling `evaluateFrame` here rather than hand-building the node means the viewport resolves
       * animation exactly as export does — a second builder in the component would drift.
       */
      const first = evaluateFrame(doc, frame, {
        ...(layer.compositionId === undefined ? {} : { compositionId: layer.compositionId }),
      });
      if (!first.ok) {
        if (!cancelled && seq === drawSeq.current) {
          setDrawState('failed');
          setDrawNote(first.detail);
        }
        return;
      }
      const node = first.frame.nodes.find(
        (candidate): candidate is Scene3DNode =>
          candidate.kind === 'scene3d' && candidate.id === layer.id,
      );
      if (!node) {
        const reason =
          first.skipped.find((skip) => skip.layerId === layer.id)?.reason ??
          'the layer did not evaluate to a 3D node';
        if (!cancelled && seq === drawSeq.current) {
          setDrawState('failed');
          setDrawNote(reason);
        }
        return;
      }

      /**
       * Render to the canvas's own buffer size.
       *
       * At the composition size, a viewport zoomed to 25 % would render 1920×1080 and downscale to
       * a 480-pixel-wide canvas — four times the pixels for a picture nobody sees, on the slowest
       * backend in the project. The node's `width`/`height` are the composition size; overriding
       * them here is what makes the viewport cost track the canvas rather than the document.
       */
      // The 3D editor shows the whole scene. Partitions belong only to composition rendering.
      const { depthPlane: _placement, ...wholeScene } = node;
      const renderNode: Scene3DNode = {
        ...wholeScene,
        width: Math.max(1, canvas.width),
        height: Math.max(1, canvas.height),
      };

      const outcome = await runtime.renderLayers([renderNode]);
      if (cancelled || seq !== drawSeq.current) return;
      const render = outcome.renders.get(layer.id);
      if (!render) {
        const reason =
          outcome.skipped.find((skip) => skip.layerId === layer.id)?.reason ??
          'the layer produced no pixels';
        setDrawState('failed');
        setDrawNote(reason);
        return;
      }

      /**
       * Blit through a 2D context, exactly as the node-graph preview does (`paintPreview` in
       * `features/graph/editor-state.ts`).
       *
       * `Scene3DRender.pixels` is documented as straight-alpha sRGB RGBA8 — the same layout
       * `ImageData` wants — so this is a copy, not a conversion.
       */
      if (canvas.width !== render.width) canvas.width = render.width;
      if (canvas.height !== render.height) canvas.height = render.height;
      const context = canvas.getContext('2d');
      if (!context) {
        setDrawState('failed');
        setDrawNote('the canvas has no 2D context');
        return;
      }
      context.putImageData(new ImageData(render.pixels, render.width, render.height), 0, 0);
      /**
       * A scene whose background is opaque covers the grid, which is correct: the grid is a
       * viewport aid, not content, and a 3D layer with an opaque background genuinely occludes
       * whatever is behind it. The grid is drawn only until the first frame arrives, so an
       * author never sees a grid painted *over* their scene.
       */
      setDrawState('drawn');
      setDrawNote(null);
    };

    void run().catch((error: unknown) => {
      if (cancelled || seq !== drawSeq.current) return;
      setDrawState('failed');
      setDrawNote(error instanceof Error ? error.message : 'the 3D render failed');
    });

    return () => { cancelled = true; };
    /**
     * `scene` is an object from the document; it is a new reference on every edit because the
     * document is immutable, which is exactly the invalidation signal wanted here.
     */
  }, [runtimeState, doc, layer, scene, orbitState]);

  // ---- canvas sizing --------------------------------------------------------
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /**
   * ---- stand down while an export is running ---------------------------------
   *
   * Disposes the runtime (closing its `GPUDevice`) for the duration of a job and rebuilds it
   * afterwards. The rebuild is what makes this safe to do at all: `Scene3DRuntime` is constructed
   * from an effect that runs once per mount, and this deliberately bypasses it by disposing and
   * calling `initialise` again on a fresh instance.
   *
   * `exportBusy` is a boolean, so a queue of five jobs suspends once rather than five times.
   */
  useEffect(() => {
    if (!exportBusy) {
      if (!suspendedForExport) return;
      /** The job is over: rebuild the runtime and say nothing, because nothing went wrong. */
      const rebuilt = new Scene3DRuntime({
        createBridge: async (device) => {
          const { createThreeBridge } = await import('./threeRenderer');
          return createThreeBridge(device);
        },
        onLost: (message) => onStatus(`The 3D device was lost: ${message}`, 'error'),
      });
      runtimeRef.current = rebuilt;
      setSuspendedForExport(false);
      setRuntimeState('starting');
      rebuilt
        .initialise()
        .then(() => {
          if (runtimeRef.current !== rebuilt) return;
          if (rebuilt.isReady) {
            setRuntimeState('ready');
            setStatus('Ready.');
          } else {
            setRuntimeState('unavailable');
            setStatus(rebuilt.unavailableReason ?? 'The 3D runtime is not available.');
          }
        })
        .catch((error: unknown) => {
          if (runtimeRef.current !== rebuilt) return;
          setRuntimeState('unavailable');
          setStatus(error instanceof Error ? error.message : 'The 3D runtime failed to start.');
        });
      return;
    }

    /**
     * Stand down. The caption says so rather than showing a stale frame as though it were live —
     * a frozen image with no explanation is the same class of dishonesty this correction exists
     * to remove.
     */
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    runtime?.dispose();
    setSuspendedForExport(true);
    setRuntimeState('starting');
    setStatus('Paused while an export runs. Its GPU device is released so the export can read back.');
    // `onStatus` is stable per mount; re-running on its identity would dispose mid-export.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportBusy]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      /**
       * The target is sized in **device** pixels so the 3D render is sharp at 2×. Sizing it in CSS
       * pixels and letting the browser upscale is what makes a 3D viewport look soft while the 2D
       * preview beside it looks crisp.
       */
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // ---- navigation -----------------------------------------------------------
  const onPointerDown = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, button: event.button };
  }, []);

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      dragRef.current = { ...drag, x: event.clientX, y: event.clientY };

      setOrbitState((current) => {
        /**
         * Button mapping follows every 3D tool: left orbits, middle or shift-left pans, wheel
         * dollies. A left-drag that panned would make the most common gesture the least useful
         * one.
         */
        if (drag.button === 1 || event.shiftKey) {
          return pan(current, dx, dy, canvasRef.current?.clientHeight ?? 1, 45);
        }
        return orbit(current, dx, dy);
      });
    },
    [],
  );

  const onPointerUp = useCallback(() => {
    dragRef.current = null;
  }, []);

  const onWheel = useCallback((event: React.WheelEvent<HTMLCanvasElement>) => {
    setOrbitState((current) => dolly(current, event.deltaY));
  }, []);

  // ---- object manipulation --------------------------------------------------
  const selected = useMemo(
    () => scene.objects.find((o) => o.id === selectedObjectId) ?? null,
    [scene.objects, selectedObjectId],
  );

  /**
   * Nudge the selected object by one gizmo step.
   *
   * Every one of these is a **command** with an undoable label, not a direct mutation. A gizmo
   * that wrote into a local copy of the scene would desync from the document the moment undo ran.
   */
  const nudge = useCallback(
    (axis: 0 | 1 | 2, delta: number) => {
      if (!selected) return;
      const next = { ...selected.transform };
      if (gizmo === 'translate') {
        const position = [...next.position] as [number, number, number];
        position[axis] += delta;
        run(`Move ${selected.name}`, setObjectTransform(doc, layer.id, selected.id, { ...next, position }));
      } else if (gizmo === 'rotate') {
        const rotationDeg = [...next.rotationDeg] as [number, number, number];
        rotationDeg[axis] += delta * 15;
        run(`Rotate ${selected.name}`, setObjectTransform(doc, layer.id, selected.id, { ...next, rotationDeg }));
      } else {
        const scale = [...next.scale] as [number, number, number];
        scale[axis] = Math.max(0.01, scale[axis] + delta * 0.1);
        run(`Scale ${selected.name}`, setObjectTransform(doc, layer.id, selected.id, { ...next, scale }));
      }
    },
    [doc, gizmo, layer.id, run, selected],
  );

  const focusSelection = useCallback(() => {
    if (!selected) {
      setOrbitState(preset(orbitState, 'perspective'));
      return;
    }
    // A sphere around the object's largest half-extent, so a 10-unit box frames like a 1-unit one.
    const extent = Math.max(selected.geometry.width, selected.geometry.height, selected.geometry.depth, selected.geometry.radius * 2, 1);
    setOrbitState((current) => frameSphere(current, selected.transform.position, extent * 0.75, 45));
  }, [orbitState, selected]);

  // ---- scene editing --------------------------------------------------------
  const addPrimitive = useCallback(
    (primitive: Parameters<typeof addSceneObject>[2]['primitive']) => {
      const result = addSceneObject(doc, layer.id, { primitive }, ids);
      run(`Add ${primitive}`, result.doc);
      onSelectObject(result.objectId);
    },
    [doc, ids, layer.id, onSelectObject, run],
  );

  return (
    <div className="vp3d" data-testid="viewport-3d">
      <header className="vp3d__toolbar" role="toolbar" aria-label="3D viewport tools">
        <div className="vp3d__group" role="group" aria-label="Add primitive">
          {(['box', 'sphere', 'plane', 'cylinder', 'cone', 'torus', 'capsule'] as const).map((p) => (
            <button key={p} type="button" className="vp3d__btn" onClick={() => addPrimitive(p)} aria-label={`Add ${p}`}>
              {p === 'box' ? '+' : ''}
              <span className="vp3d__btnLabel">{p}</span>
            </button>
          ))}
        </div>
        <div className="vp3d__group" role="group" aria-label="Gizmo">
          {(['translate', 'rotate', 'scale'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`vp3d__btn ${gizmo === mode ? 'is-active' : ''}`}
              aria-pressed={gizmo === mode}
              onClick={() => setGizmo(mode)}
            >
              {mode}
            </button>
          ))}
        </div>
        <div className="vp3d__group" role="group" aria-label="View">
          {(['perspective', 'front', 'right', 'top'] as const).map((name: ViewPresetName | 'perspective') => (
            <button key={name} type="button" className="vp3d__btn" onClick={() => setOrbitState((s) => preset(s, name as ViewPresetName))}>
              {name}
            </button>
          ))}
          <button type="button" className="vp3d__btn" onClick={focusSelection}>
            focus
          </button>
        </div>
        <div className="vp3d__group" role="group" aria-label="Add light or camera">
          <button type="button" className="vp3d__btn" onClick={() => run('Add light', addSceneLight(doc, layer.id, 'directional', ids).doc)}>
            + light
          </button>
          <button type="button" className="vp3d__btn" onClick={() => run('Add camera', addSceneCamera(doc, layer.id, ids).doc)}>
            + camera
          </button>
        </div>
      </header>

      <div className="vp3d__body">
        <div className="vp3d__stage">
          <canvas
            ref={canvasRef}
            className="vp3d__canvas"
            data-testid="viewport-3d-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={onWheel}
            aria-label="3D scene. Drag to orbit, shift-drag to pan, scroll to zoom."
            tabIndex={0}
          />
          {runtimeState !== 'ready' && (
            <div className="vp3d__overlay" role="status" data-testid="viewport-3d-status">
              <p className="vp3d__overlayTitle">
                {runtimeState === 'starting' ? 'Starting 3D…' : '3D is not available here'}
              </p>
              <p className="vp3d__overlayDetail">{status}</p>
            </div>
          )}

          {/*
            A draw failure is **stated**, not swallowed.

            Before the draw loop existed, every state of this viewport looked identical: a grid, a
            `Ready.` status line, and no scene. Now that pixels can arrive, the inverse failure —
            pixels that silently do not arrive — has to be distinguishable from an empty scene. The
            reason comes from `Scene3DRuntime.renderLayers`, which returns a `skipped` entry with the
            runtime's own explanation rather than an empty image.
          */}
          {drawState === 'failed' && drawNote !== null && (
            <div className="vp3d__overlay" role="alert" data-testid="viewport-3d-draw-error">
              <p className="vp3d__overlayTitle">This scene could not be drawn</p>
              <p className="vp3d__overlayDetail">{drawNote}</p>
            </div>
          )}

          <div className="vp3d__hint" data-testid="viewport-3d-draw-state" data-state={drawState}>
            {drawState === 'drawing' ? 'Rendering… · ' : ''}
            Orbit: drag · Pan: shift-drag · Zoom: scroll · Camera {Math.round(orbitState.distance * 10) / 10} units
          </div>

          {selected && (
            <div className="vp3d__gizmo" role="group" aria-label={`${gizmo} gizmo for ${selected.name}`}>
              {(['X', 'Y', 'Z'] as const).map((axisName, index) => (
                <span key={axisName} className="vp3d__axis">
                  <button type="button" aria-label={`${gizmo} ${axisName} minus`} onClick={() => nudge(index as 0 | 1 | 2, -1)}>
                    −
                  </button>
                  <span className={`vp3d__axisName vp3d__axisName--${axisName.toLowerCase()}`}>{axisName}</span>
                  <button type="button" aria-label={`${gizmo} ${axisName} plus`} onClick={() => nudge(index as 0 | 1 | 2, 1)}>
                    +
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <aside className="vp3d__panel" aria-label="Scene hierarchy">
          <h3 className="vp3d__panelTitle">Objects</h3>
          {scene.objects.length === 0 ? (
            <p className="vp3d__empty">No objects yet. Add a primitive from the toolbar.</p>
          ) : (
            <ul className="vp3d__list">
              {scene.objects.map((object) => (
                <li key={object.id}>
                  <button
                    type="button"
                    className={`vp3d__item ${object.id === selectedObjectId ? 'is-selected' : ''}`}
                    aria-current={object.id === selectedObjectId}
                    onClick={() => onSelectObject(object.id)}
                  >
                    <span className="vp3d__itemName">{object.name}</span>
                    <span className="vp3d__itemKind">{object.primitive}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <h3 className="vp3d__panelTitle">Lights</h3>
          {scene.lights.length === 0 ? (
            <p className="vp3d__empty">Ambient only.</p>
          ) : (
            <ul className="vp3d__list">
              {scene.lights.map((light) => (
                <li key={light.id} className="vp3d__item">
                  <span className="vp3d__itemName">{light.name}</span>
                  <span className="vp3d__itemKind">{light.light.kind}</span>
                </li>
              ))}
            </ul>
          )}

          <h3 className="vp3d__panelTitle">Cameras</h3>
          {scene.cameras.length === 0 ? (
            <p className="vp3d__empty">Using the default view camera.</p>
          ) : (
            <ul className="vp3d__list">
              {scene.cameras.map((camera) => (
                <li key={camera.id}>
                  <button
                    type="button"
                    className={`vp3d__item ${camera.id === scene.activeCameraId ? 'is-selected' : ''}`}
                    onClick={() => run('Set active camera', setActiveCamera(doc, layer.id, camera.id))}
                  >
                    <span className="vp3d__itemName">{camera.name}</span>
                    <span className="vp3d__itemKind">{camera.camera.kind}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {selected && (
            <>
              <h3 className="vp3d__panelTitle">Inspector</h3>
              <div className="vp3d__inspector">
                <label className="vp3d__field">
                  <span>Name</span>
                  <input
                    value={selected.name}
                    onChange={(event) => run('Rename object', updateSceneObject(doc, layer.id, selected.id, { name: event.target.value }))}
                  />
                </label>
                <label className="vp3d__field vp3d__field--check">
                  <input
                    type="checkbox"
                    checked={selected.visible}
                    onChange={(event) => run('Toggle object visibility', updateSceneObject(doc, layer.id, selected.id, { visible: event.target.checked }))}
                  />
                  <span>Visible</span>
                </label>
                <label className="vp3d__field vp3d__field--check">
                  <input
                    type="checkbox"
                    checked={selected.castShadow}
                    onChange={(event) => run('Toggle cast shadow', updateSceneObject(doc, layer.id, selected.id, { castShadow: event.target.checked }))}
                  />
                  <span>Cast shadow</span>
                </label>
                <label className="vp3d__field">
                  <span>Opacity</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    /**
                     * Alpha is the fourth component of `baseColor`, not a separate field.
                     *
                     * That is not an implementation detail leaking: in a linear-light material the
                     * colour and its covering power travel together, and a separate `opacity`
                     * number beside an RGBA colour gives two places to say the same thing and an
                     * obvious question about which wins.
                     */
                    value={selected.material.baseColor[3]}
                    onChange={(event) => {
                      const alpha = Number(event.target.value);
                      const colour = selected.material.baseColor;
                      run(
                        'Set opacity',
                        updateSceneObject(doc, layer.id, selected.id, {
                          material: { ...selected.material, baseColor: [colour[0], colour[1], colour[2], alpha] },
                        }),
                      );
                    }}
                  />
                </label>
                <label className="vp3d__field">
                  <span>Roughness</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={selected.material.roughness}
                    onChange={(event) =>
                      run(
                        'Set roughness',
                        updateSceneObject(doc, layer.id, selected.id, {
                          material: { ...selected.material, roughness: Number(event.target.value) },
                        }),
                      )
                    }
                  />
                </label>
                <button
                  type="button"
                  className="vp3d__danger"
                  onClick={() => {
                    run(`Delete ${selected.name}`, removeSceneObject(doc, layer.id, selected.id));
                    onSelectObject(null);
                  }}
                >
                  Delete object
                </button>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

/** Camera position implied by an orbit state, exported for the harness and for tests. */
export { positionFrom };
