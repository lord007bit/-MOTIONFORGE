/**
 * The 3D viewport.
 *
 * ## What this component owns, and what it refuses to own
 *
 * It owns: the canvas element, the orbit state (a view preference), the selection display, and
 * transient interaction state (the gesture in progress, and the preview of a gizmo drag). It does
 * **not** own the scene. Every persistent change — add an object, move it, change a material,
 * switch camera — goes through `scene3dCommands` and the document history. The scene graph drawn
 * on screen is derived from the document, and if this component unmounted and remounted the
 * picture would be identical.
 *
 * A gizmo drag is the one place a picture is drawn from something other than the document: while
 * the pointer is down the viewport renders a **preview document** (the drag start with the drag
 * applied), and on release it runs that change once (R6.2: one undo entry per drag). Cancelling
 * the drag (Escape, or the pointer being taken away) drops the preview and leaves no entry.
 *
 * ## Why the canvas can be blank and still be honest
 *
 * When WebGPU is unavailable, or the three bridge cannot be built, the viewport shows a panel
 * saying so with the reason. It does not show an empty black rectangle pretending to be a scene,
 * because "your browser cannot do this" and "your scene is empty" are different problems that
 * would otherwise look identical.
 *
 * ## Direct manipulation (R6.1, R6.2)
 *
 * - **Click** an object, a light glyph or a camera glyph to select it; **shift-click** adds or
 *   removes it. Clicking empty space clears the selection.
 * - **Drag** in empty space orbits, **shift-drag** or the middle button pans, the wheel zooms; with
 *   Alt, Ctrl or ⌘ held, a drag orbits wherever it starts.
 * - **Drag a gizmo handle** to move, rotate or scale every selected target. The handles are a
 *   fixed size on screen. Snapping (0.25 units, 15°, ×0.1) is a toolbar toggle; holding Ctrl or ⌘
 *   during the drag inverts it. The space toggle switches between the target's own axes and the
 *   world's.
 * - The −/+ buttons beside the gizmo are its keyboard alternative.
 *
 * Picking and the gizmo are computed in `view.ts` from the evaluated scene, through the same camera
 * the picture is rendered with, so what is under the pointer is what is selected.
 *
 * ## The view camera
 *
 * By default the viewport renders through the **editor camera**, the orbit, injected into the
 * rendered node only (it is not a document camera and orbiting is not an edit). "Scene camera"
 * renders through the document's active camera instead, which is what the composition shows.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentAsset, ProjectDocument } from '@mf/doc';
import type { Layer, Scene3D, SceneObjectTransform } from '@mf/doc';
import type { IdSource } from '@mf/core';
import { hashSceneNode, Scene3DRuntime } from '../../platform/scene3d-runtime';
import { evaluateFrame, type ImagePixelSource, type Scene3DEnvironmentSource, type Scene3DModelSource } from '@mf/eval';
import type { Scene3DNode } from '@mf/ir';
import {
  addModelObject,
  addSceneCamera,
  assignTexture,
  TEXTURE_SLOTS,
  addSceneLight,
  addSceneObject,
  removeSceneObject,
  setActiveCamera,
  setModelAnimation,
  setTargetTransform,
  targetById,
  updateSceneObject,
  type Scene3DTargetRef,
} from '../../commands/scene3dCommands';
import { keyAnimatedChanges } from '../../commands/propertyCommands';
import { ModelAnimationFields } from './ModelAnimationFields';
import { shownTargetTransform } from '../../commands/scene3dShown';
import {
  DEFAULT_ORBIT,
  dolly,
  orbitKey,
  frameSphere,
  orbit,
  pan,
  positionFrom,
  preset,
  type OrbitState,
  type ViewPresetName,
} from './orbit';
import {
  BOX_EDGES,
  boxCentre,
  boxCorners,
  compose,
  distanceToPolyline,
  distanceToSegment,
  dot,
  EDITOR_CAMERA_ID,
  editorCameraIr,
  gizmoAxes,
  halfExtents,
  lookAt,
  parentWorld,
  pick,
  project,
  ringPoints,
  rotateDrag,
  rotationForDrag,
  scaleDrag,
  screenAxis,
  sub,
  translateDrag,
  transformPoint,
  translationOf,
  viewOf,
  worldMatrices,
  GIZMO_PX,
  type GizmoSpace,
  type M4,
  type ScreenAxis,
  type V3,
  type Vec2,
  type ViewCamera,
} from './view';
import './viewport3d.css';

export interface Viewport3DProps {
  readonly document: ProjectDocument;
  readonly layer: Layer;
  /** Run a document command, undoably. */
  readonly run: (label: string, next: ProjectDocument) => void;
  readonly ids: IdSource;
  /**
   * The selected objects, lights and cameras of this scene, in the order they were picked; the
   * last is the **primary** target, the one the gizmo is drawn on and the Inspector shows.
   */
  readonly selection: readonly Scene3DTargetRef[];
  readonly onSelect: (selection: readonly Scene3DTargetRef[]) => void;
  readonly onStatus: (message: string, tone: 'info' | 'warn' | 'error') => void;
  /**
   * Decoded image assets, for material textures (R6.3): the same map the composition preview and
   * export evaluate with, so a texture looks the same in all three.
   */
  readonly imagePixels?: ImagePixelSource;
  /** Parsed models (R6.5): the same map the composition preview and export evaluate with. */
  readonly models?: Scene3DModelSource;
  /** Decoded environment maps (R6.7), as `models`. */
  readonly environments?: Scene3DEnvironmentSource;
  /** Model assets in the media library, offered as "add model" buttons (R6.5). */
  readonly modelLibrary?: readonly DocumentAsset[];
  /** Images in the media library, offered in the texture slots (BUG-50). */
  readonly imageLibrary?: readonly DocumentAsset[];
  /**
   * Import a glTF/GLB file into the library; resolves to the stored asset, or `null` when it was
   * refused (the caller has already said why). The viewport then adds it to this scene.
   */
  readonly onImportModel?: (file: File) => Promise<DocumentAsset | null>;
  /**
   * Composition frame to show (R6.4): the playhead, so animated 3D properties are seen where they
   * are keyed. Default 0.
   */
  readonly frame?: number;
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
type ViewMode = 'editor' | 'camera';

/** A gizmo handle: an axis (0, 1, 2) of the current mode, or the scale gizmo's centre. */
interface Handle {
  readonly mode: GizmoMode;
  readonly axis: 0 | 1 | 2 | 'uniform';
}

/** What the gizmo looks like this frame, in canvas CSS pixels. */
interface GizmoGeometry {
  readonly origin: V3;
  readonly centre: Vec2;
  readonly axes: readonly [V3, V3, V3];
  readonly screen: readonly (ScreenAxis | null)[];
  readonly rings: readonly (readonly Vec2[])[];
  readonly towardCamera: V3;
}

type Gesture =
  | { readonly kind: 'pending'; readonly x: number; readonly y: number; readonly shift: boolean; readonly hit: Scene3DTargetRef | null }
  | { readonly kind: 'orbit' | 'pan'; x: number; y: number }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'gizmo';
      readonly handle: Handle;
      readonly startDoc: ProjectDocument;
      readonly start: Vec2;
      readonly geometry: GizmoGeometry;
      readonly targets: readonly { readonly ref: Scene3DTargetRef; readonly name: string; readonly transform: SceneObjectTransform; readonly parent: M4 }[];
      candidate: ProjectDocument | null;
    };

/** A drag must travel this far (CSS px) before it is a drag rather than a click. */
const CLICK_SLOP = 4;
/** Handles are grabbed within this many CSS px. */
const HANDLE_GRAB = 9;
const RING_RADIUS = GIZMO_PX * 0.85;

const sameRef = (a: Scene3DTargetRef, b: Scene3DTargetRef) => a.kind === b.kind && a.id === b.id;
const refKey = (r: Scene3DTargetRef) => `${r.kind}:${r.id}`;

export function Viewport3D(props: Viewport3DProps): React.ReactElement {
  const { document: doc, layer, run, ids, onSelect, onStatus, exportBusy = false } = props;
  const frame = props.frame ?? 0;
  /** Set while the runtime has been stood down for an export; drives the caption. */
  const [suspendedForExport, setSuspendedForExport] = useState(false);
  const scene: Scene3D = layer.scene ?? { objects: [], lights: [], cameras: [], activeCameraId: null, ambientColor: [0.03, 0.03, 0.04], ambientIntensity: 1, background: [0, 0, 0, 1], shadowsEnabled: true };
  const [orbitState, setOrbitState] = useState<OrbitState>(DEFAULT_ORBIT);
  const [gizmo, setGizmo] = useState<GizmoMode>('translate');
  const [space, setSpace] = useState<GizmoSpace>('local');
  const [snap, setSnap] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('editor');
  const [status, setStatus] = useState<string>('Starting the 3D runtime…');
  const [runtimeState, setRuntimeState] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const runtimeRef = useRef<Scene3DRuntime | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  /** The document a gizmo drag is previewing; `null` when no drag is in progress. */
  const [preview, setPreview] = useState<ProjectDocument | null>(null);
  const [hoverHandle, setHoverHandle] = useState<string | null>(null);

  /** The selection, without targets that no longer exist (deleted, or undone away). */
  const selection = useMemo(
    () => props.selection.filter((ref) => targetById(scene, ref.id)?.kind === ref.kind),
    [props.selection, scene],
  );
  const primary = selection.length > 0 ? selection[selection.length - 1]! : null;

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

  // ---- canvas sizing --------------------------------------------------------
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** CSS size (the overlay's and the pointer's space) and device size (the render's). */
  const [size, setSize] = useState({ css: [0, 0] as Vec2, device: [0, 0] as Vec2 });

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
       *
       * Assigning `width` clears the canvas even to the same value, so it is assigned only when it
       * changes; a changed size changes the render signature, which redraws.
       */
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      setSize((current) =>
        current.device[0] === w && current.device[1] === h && current.css[0] === rect.width && current.css[1] === rect.height
          ? current
          : { css: [rect.width, rect.height], device: [w, h] },
      );
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  /**
   * ---- what is shown ------------------------------------------------------
   *
   * The frame is evaluated without pixels to get this layer's IR node, the same two-pass shape
   * `export-runtime.ts` uses: the evaluator is a pure function of `(document, frame)`, and calling
   * it here rather than hand-building the node means the viewport resolves animation exactly as
   * export does.
   */
  const shownDoc = preview ?? doc;
  const evaluated = useMemo((): { readonly node: Scene3DNode } | { readonly error: string } => {
    const result = evaluateFrame(shownDoc, frame, {
      ...(layer.compositionId === undefined ? {} : { compositionId: layer.compositionId }),
      ...(props.imagePixels === undefined ? {} : { imagePixels: props.imagePixels }),
      ...(props.models === undefined ? {} : { models: props.models }),
      ...(props.environments === undefined ? {} : { environments: props.environments }),
    });
    if (!result.ok) return { error: result.detail };
    const node = result.frame.nodes.find(
      (candidate): candidate is Scene3DNode => candidate.kind === 'scene3d' && candidate.id === layer.id,
    );
    if (!node) return { error: result.skipped.find((skip) => skip.layerId === layer.id)?.reason ?? 'the layer did not evaluate to a 3D node' };
    return { node };
  }, [shownDoc, frame, layer.compositionId, layer.id, props.imagePixels, props.models, props.environments]);

  /**
   * The node actually rendered: the whole scene (partitions belong to composition rendering),
   * at the canvas's own buffer size, through the editor camera unless the scene camera is chosen.
   *
   * Rendering at the canvas size rather than the composition size is what makes the viewport cost
   * track the canvas: a viewport at 25 % would otherwise render 1920×1080 to show 480 pixels.
   */
  const renderNode = useMemo((): Scene3DNode | null => {
    if (!('node' in evaluated) || size.device[0] === 0) return null;
    const { depthPlane: _placement, ...wholeScene } = evaluated.node;
    const sized: Scene3DNode = { ...wholeScene, width: size.device[0], height: size.device[1] };
    if (viewMode === 'camera') return sized;
    return {
      ...sized,
      cameras: [...sized.cameras, editorCameraIr(positionFrom(orbitState), orbitState.target)],
      activeCameraId: EDITOR_CAMERA_ID,
    };
  }, [evaluated, size, viewMode, orbitState]);

  /**
   * ---- the draw loop (R6.6: on demand) ----------------------------------------
   *
   * This is the correction for the defect the Stage 11 audit found: the viewport created a
   * runtime, reported `Ready.`, drew a CSS grid, and **never rendered the scene**.
   *
   * ## Why the pixels come back through `readTarget` instead of drawing straight to the canvas
   *
   * 1. **One render path.** The compositor, the export and this viewport must agree about what a
   *    scene looks like. Rendering into a texture, reading it back and blitting it means the
   *    viewport shows exactly the pixels `Scene3DRuntime.renderLayers` returns to export.
   * 2. **The readback already exists and is already tested.** Using it here means a readback
   *    regression breaks the viewport too, and is caught by a human within seconds.
   *
   * ## When it draws
   *
   * Only when the picture would change. The signature is `hashSceneNode` of the node above — every
   * input that affects pixels, including the view camera and the canvas size — and a render runs
   * only when it differs from the one on screen. An edit to another layer, a playhead move over an
   * unanimated scene, a selection change or a re-render of the app draw nothing; the render counter
   * on the canvas (`data-render-count`) is how the harness proves an idle viewport draws zero
   * frames (M-15, R6.6).
   *
   * A render costs ~800 ms on SwiftShader, so requests are coalesced: while one render is in
   * flight, later changes only mark the picture stale, and when it lands the latest scene is drawn
   * once. An orbit drag therefore costs at most one queued render, not one per pointer event.
   */
  const [drawState, setDrawState] = useState<'idle' | 'drawing' | 'drawn' | 'failed'>('idle');
  const [drawNote, setDrawNote] = useState<string | null>(null);
  const [renderCount, setRenderCount] = useState(0);
  const latest = useRef<{ node: Scene3DNode | null; signature: string | null }>({ node: null, signature: null });
  const drawnSignature = useRef<string | null>(null);
  const inFlight = useRef(false);
  const signature = useMemo(() => (renderNode ? hashSceneNode(renderNode) : null), [renderNode]);
  latest.current = { node: renderNode, signature };

  const pump = useCallback(async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      for (;;) {
        const runtime = runtimeRef.current;
        const canvas = canvasRef.current;
        const { node, signature: wanted } = latest.current;
        if (!runtime || !canvas || !node || wanted === null || wanted === drawnSignature.current) break;
        setDrawState('drawing');
        setRenderCount((n) => n + 1);
        const outcome = await runtime.renderLayers([node]);
        if (runtimeRef.current !== runtime) break; // stood down for an export meanwhile
        const render = outcome.renders.get(node.id);
        if (!render) {
          setDrawState('failed');
          setDrawNote(outcome.skipped.find((skip) => skip.layerId === node.id)?.reason ?? 'the layer produced no pixels');
          drawnSignature.current = wanted;
          continue;
        }
        /**
         * Blit through a 2D context, exactly as the node-graph preview does. `Scene3DRender.pixels`
         * is straight-alpha sRGB RGBA8, the layout `ImageData` wants, so this is a copy.
         */
        if (canvas.width !== render.width) canvas.width = render.width;
        if (canvas.height !== render.height) canvas.height = render.height;
        const context = canvas.getContext('2d');
        if (!context) {
          setDrawState('failed');
          setDrawNote('the canvas has no 2D context');
          break;
        }
        context.putImageData(new ImageData(render.pixels, render.width, render.height), 0, 0);
        drawnSignature.current = wanted;
        if (latest.current.signature === wanted) {
          setDrawState('drawn');
          setDrawNote(null);
        }
      }
    } catch (error: unknown) {
      setDrawState('failed');
      setDrawNote(error instanceof Error ? error.message : 'the 3D render failed');
      drawnSignature.current = latest.current.signature;
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (runtimeState !== 'ready') {
      // A rebuilt runtime has an empty canvas behind it: the next ready state must draw.
      drawnSignature.current = null;
      return;
    }
    if ('error' in evaluated) {
      setDrawState('failed');
      setDrawNote(evaluated.error);
      return;
    }
    void pump();
  }, [runtimeState, signature, evaluated, pump]);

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

  // ---- geometry for picking and the overlay -----------------------------------
  const shownNode = 'node' in evaluated ? evaluated.node : null;
  const view: ViewCamera | null = useMemo(() => (renderNode ? viewOf(renderNode) : null), [renderNode]);
  const [cssW, cssH] = size.css;

  /** A target's world matrix in the shown scene (objects follow their parents). */
  const worldOf = useCallback(
    (ref: Scene3DTargetRef): M4 | null => {
      if (!shownNode) return null;
      if (ref.kind === 'object') return worldMatrices(shownNode.objects).get(ref.id) ?? null;
      if (ref.kind === 'light') {
        const light = shownNode.lights.find((l) => l.id === ref.id);
        return light ? compose(light.position as unknown as V3, light.rotationDeg as unknown as V3, [1, 1, 1]) : null;
      }
      const camera = shownNode.cameras.find((c) => c.id === ref.id);
      if (!camera) return null;
      return camera.rotationDeg.every((v) => v === 0)
        ? lookAt(camera.position as unknown as V3, camera.target as unknown as V3)
        : compose(camera.position as unknown as V3, camera.rotationDeg as unknown as V3, [1, 1, 1]);
    },
    [shownNode],
  );

  /** Scale is an object property; a light or camera primary shows no scale handles. */
  const gizmoGeometry = useMemo((): GizmoGeometry | null => {
    if (!primary || !view || cssW === 0) return null;
    if (gizmo === 'scale' && primary.kind !== 'object') return null;
    const world = worldOf(primary);
    if (!world) return null;
    const origin = translationOf(world);
    const centre = project(view, cssW, cssH, origin);
    if (!centre) return null;
    const axes = gizmoAxes(world, gizmo === 'scale' ? 'local' : space);
    const camPos = translationOf(view.world);
    const towardCamera = view.kind === 'orthographic' ? ([view.world[8]!, view.world[9]!, view.world[10]!] as V3) : sub(camPos, origin);
    return {
      origin,
      centre: [centre.x, centre.y],
      axes,
      screen: axes.map((a) => screenAxis(view, cssW, cssH, origin, a)),
      rings: gizmo === 'rotate' ? ([0, 1, 2] as const).map((i) => ringPoints(view, cssW, cssH, origin, axes, i, RING_RADIUS)) : [],
      towardCamera,
    };
  }, [primary, view, cssW, cssH, gizmo, space, worldOf]);

  /** The handle under a canvas point, if any. */
  const handleAt = useCallback(
    (p: Vec2): Handle | null => {
      const g = gizmoGeometry;
      if (!g) return null;
      if (gizmo === 'scale' && Math.hypot(p[0] - g.centre[0], p[1] - g.centre[1]) <= HANDLE_GRAB) return { mode: 'scale', axis: 'uniform' };
      let best: { axis: 0 | 1 | 2; d: number } | null = null;
      for (const i of [0, 1, 2] as const) {
        const d = gizmo === 'rotate'
          ? distanceToPolyline(p, g.rings[i] ?? [])
          : g.screen[i] && g.screen[i]!.pxPerUnit > 0 ? distanceToSegment(p, g.screen[i]!.from, g.screen[i]!.to) : Infinity;
        if (d <= HANDLE_GRAB && (!best || d < best.d)) best = { axis: i, d };
      }
      return best ? { mode: gizmo, axis: best.axis } : null;
    },
    [gizmoGeometry, gizmo],
  );

  // ---- selection ------------------------------------------------------------
  const select = useCallback(
    (ref: Scene3DTargetRef | null, additive: boolean) => {
      if (!ref) {
        if (!additive) onSelect([]);
        return;
      }
      if (!additive) {
        onSelect([ref]);
        return;
      }
      onSelect(selection.some((r) => sameRef(r, ref)) ? selection.filter((r) => !sameRef(r, ref)) : [...selection, ref]);
    },
    [onSelect, selection],
  );

  // ---- pointer --------------------------------------------------------------
  const localPoint = (event: React.PointerEvent | React.MouseEvent): Vec2 => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };

  const startGizmo = useCallback(
    (handle: Handle, at: Vec2): Gesture | null => {
      if (!gizmoGeometry) return null;
      const targets = selection
        .filter((ref) => handle.mode !== 'scale' || ref.kind === 'object')
        .flatMap((ref) => {
          const stored = targetById(scene, ref.id);
          const shown = shownTargetTransform(doc, layer, ref, frame);
          if (!stored || !shown) return [];
          const cameraIr = ref.kind === 'camera' ? shownNode?.cameras.find((c) => c.id === ref.id) : undefined;
          const transform = { ...shown, rotationDeg: rotationForDrag(ref.kind, cameraIr, shown.rotationDeg) };
          return [{ ref, name: stored.name, transform, parent: ref.kind === 'object' && shownNode ? parentWorld(shownNode.objects, ref.id) : compose([0, 0, 0], [0, 0, 0], [1, 1, 1]) }];
        });
      if (targets.length === 0) return null;
      return { kind: 'gizmo', handle, startDoc: doc, start: at, geometry: gizmoGeometry, targets, candidate: null };
    },
    [doc, frame, gizmoGeometry, layer, scene, selection, shownNode],
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
      const at = localPoint(event);
      const modified = event.altKey || event.ctrlKey || event.metaKey;
      if (event.button === 1) {
        gestureRef.current = { kind: 'pan', x: at[0], y: at[1] };
        return;
      }
      if (event.button !== 0) {
        gestureRef.current = { kind: 'orbit', x: at[0], y: at[1] };
        return;
      }
      if (modified) {
        gestureRef.current = { kind: event.shiftKey ? 'pan' : 'orbit', x: at[0], y: at[1] };
        return;
      }
      const handle = handleAt(at);
      if (handle) {
        gestureRef.current = startGizmo(handle, at);
        if (gestureRef.current) return;
      }
      const hit = shownNode && view ? pick(renderNode ?? shownNode, view, cssW, cssH, at[0], at[1]) : null;
      gestureRef.current = { kind: 'pending', x: at[0], y: at[1], shift: event.shiftKey, hit };
    },
    [cssH, cssW, handleAt, renderNode, shownNode, startGizmo, view],
  );

  const applyGizmo = useCallback(
    (g: Extract<Gesture, { kind: 'gizmo' }>, at: Vec2, invertSnap: boolean): ProjectDocument => {
      const delta: Vec2 = [at[0] - g.start[0], at[1] - g.start[1]];
      const snapping = snap !== invertSnap;
      const { handle, geometry } = g;
      let next = g.startDoc;
      for (const t of g.targets) {
        const transform = { ...t.transform };
        if (handle.mode === 'translate' && handle.axis !== 'uniform') {
          transform.position = translateDrag(t.transform.position, geometry.axes[handle.axis], geometry.screen[handle.axis]!, delta, t.parent, snapping);
        } else if (handle.mode === 'rotate' && handle.axis !== 'uniform') {
          const faces = dot(geometry.axes[handle.axis], geometry.towardCamera) > 0;
          transform.rotationDeg = rotateDrag(t.transform.rotationDeg, handle.axis, geometry.centre, g.start, at, faces, snapping);
        } else if (handle.mode === 'scale') {
          const screen = handle.axis === 'uniform' ? null : geometry.screen[handle.axis] ?? null;
          transform.scale = scaleDrag(t.transform.scale, handle.axis, screen, delta, snapping);
        }
        next = setTargetTransform(next, layer.id, t.ref, transform);
      }
      return next;
    },
    [layer.id, snap],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const at = localPoint(event);
      const g = gestureRef.current;
      if (!g) {
        const handle = handleAt(at);
        setHoverHandle(handle ? `${handle.mode}-${handle.axis}` : null);
        return;
      }
      if (g.kind === 'pending') {
        if (Math.hypot(at[0] - g.x, at[1] - g.y) < CLICK_SLOP) return;
        /**
         * A drag that starts on a target selects it and does nothing else; a drag in empty space
         * navigates. Orbiting from a press on an object would make a slightly careless click spin
         * the view.
         */
        if (g.hit) {
          select(g.hit, g.shift);
          gestureRef.current = { kind: 'none' };
        } else {
          gestureRef.current = { kind: g.shift ? 'pan' : 'orbit', x: at[0], y: at[1] };
        }
        return;
      }
      if (g.kind === 'orbit' || g.kind === 'pan') {
        const dx = at[0] - g.x;
        const dy = at[1] - g.y;
        g.x = at[0];
        g.y = at[1];
        setOrbitState((current) => (g.kind === 'pan' ? pan(current, dx, dy, cssH || 1, 45) : orbit(current, dx, dy)));
        return;
      }
      if (g.kind === 'gizmo') {
        const raw = applyGizmo(g, at, event.ctrlKey || event.metaKey);
        g.candidate = raw;
        // The preview keys animated properties exactly as the commit will (R6.4).
        setPreview(keyAnimatedChanges(g.startDoc, raw, frame));
      }
    },
    [applyGizmo, cssH, frame, handleAt, select],
  );

  const finishGesture = useCallback(
    (commit: boolean) => {
      const g = gestureRef.current;
      gestureRef.current = null;
      if (!g) return;
      if (g.kind === 'pending' && commit) select(g.hit, g.shift);
      if (g.kind === 'gizmo') {
        setPreview(null);
        if (commit && g.candidate && g.candidate !== g.startDoc) {
          const verb = g.handle.mode === 'translate' ? 'Move' : g.handle.mode === 'rotate' ? 'Rotate' : 'Scale';
          const what = g.targets.length === 1 ? g.targets[0]!.name : `${g.targets.length} items`;
          run(`${verb} ${what}`, g.candidate);
        }
      }
    },
    [run, select],
  );

  const onWheel = useCallback((event: React.WheelEvent<HTMLCanvasElement>) => {
    setOrbitState((current) => dolly(current, event.deltaY));
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLCanvasElement>) => {
      if (event.key === 'Escape' && gestureRef.current?.kind === 'gizmo') {
        event.preventDefault();
        finishGesture(false);
        return;
      }
      // R8.2: the keyboard alternative to orbit / pan / zoom. Only the editor view moves; the scene
      // camera view is the document's camera, which navigation must not change. Chords with Ctrl,
      // Alt or Meta stay the application's shortcuts.
      if (viewMode !== 'editor' || gestureRef.current || event.ctrlKey || event.altKey || event.metaKey) return;
      const next = orbitKey(orbitState, event.key, event.shiftKey, cssH || 1);
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      setOrbitState(next);
    },
    [finishGesture, viewMode, orbitState, cssH],
  );

  // ---- keyboard alternative: nudge ----------------------------------------------
  const primaryInfo = primary ? targetById(scene, primary.id) : null;
  const selectedObject = primary?.kind === 'object' ? scene.objects.find((o) => o.id === primary.id) ?? null : null;

  /**
   * Nudge the primary target by one gizmo step.
   *
   * Every one of these is a **command** with an undoable label, not a direct mutation. A gizmo
   * that wrote into a local copy of the scene would desync from the document the moment undo ran.
   */
  const nudge = useCallback(
    (axis: 0 | 1 | 2, delta: number) => {
      if (!primary || !primaryInfo) return;
      // From the transform shown at the playhead, so an animated axis is keyed correctly (R6.4).
      const next = { ...(shownTargetTransform(doc, layer, primary, frame) ?? primaryInfo.transform) };
      if (gizmo === 'translate') {
        const position = [...next.position] as [number, number, number];
        position[axis] += delta;
        run(`Move ${primaryInfo.name}`, setTargetTransform(doc, layer.id, primary, { ...next, position }));
      } else if (gizmo === 'rotate') {
        const cameraIr = primary.kind === 'camera' ? shownNode?.cameras.find((c) => c.id === primary.id) : undefined;
        const rotationDeg = rotationForDrag(primary.kind, cameraIr, next.rotationDeg);
        rotationDeg[axis] += delta * 15;
        run(`Rotate ${primaryInfo.name}`, setTargetTransform(doc, layer.id, primary, { ...next, rotationDeg }));
      } else if (primary.kind === 'object') {
        const scale = [...next.scale] as [number, number, number];
        scale[axis] = Math.max(0.01, scale[axis] + delta * 0.1);
        run(`Scale ${primaryInfo.name}`, setTargetTransform(doc, layer.id, primary, { ...next, scale }));
      }
    },
    [doc, frame, gizmo, layer, primary, primaryInfo, run, shownNode],
  );

  const focusSelection = useCallback(() => {
    const world = primary ? worldOf(primary) : null;
    if (!world) {
      setOrbitState(preset(orbitState, 'perspective'));
      return;
    }
    // A sphere around the object's largest half-extent, so a 10-unit box frames like a 1-unit one.
    const shown = selectedObject && shownNode ? shownNode.objects.find((o) => o.id === selectedObject.id) : undefined;
    const extent = shown?.primitive === 'model'
      ? Math.max(...halfExtents(shown).map((h) => h * 2), 0.1)
      : selectedObject
        ? Math.max(selectedObject.geometry.width, selectedObject.geometry.height, selectedObject.geometry.depth, selectedObject.geometry.radius * 2, 1)
        : 1;
    // A model's pivot need not be its middle: aim at the middle of its bounds.
    const centre = shown?.primitive === 'model' ? (transformPoint(world, boxCentre(shown)) as [number, number, number]) : (translationOf(world) as [number, number, number]);
    setOrbitState((current) => frameSphere(current, centre, extent * 0.75, 45));
  }, [orbitState, primary, selectedObject, shownNode, worldOf]);

  // ---- scene editing --------------------------------------------------------
  const addPrimitive = useCallback(
    (primitive: Parameters<typeof addSceneObject>[2]['primitive']) => {
      const result = addSceneObject(doc, layer.id, { primitive }, ids);
      run(`Add ${primitive}`, result.doc);
      onSelect([{ kind: 'object', id: result.objectId }]);
    },
    [doc, ids, layer.id, onSelect, run],
  );

  // ---- models (R6.5) -------------------------------------------------------------
  const modelInputRef = useRef<HTMLInputElement>(null);
  const addModel = useCallback(
    (asset: DocumentAsset) => {
      const outcome = addModelObject(doc, layer.id, asset, ids);
      if ('refused' in outcome) { onStatus(outcome.refused, 'warn'); return; }
      run(`Add model ${asset.name}`, outcome.doc);
      onSelect([{ kind: 'object', id: outcome.objectId }]);
    },
    [doc, ids, layer.id, onSelect, onStatus, run],
  );
  const selectedModelAsset = selectedObject?.primitive === 'model'
    ? (doc.assets ?? []).find((a) => a.id === selectedObject.modelAssetId) ?? null
    : null;

  // ---- textures (R6.3) -----------------------------------------------------------
  /**
   * Images a texture slot can use: the document's and the media library's (BUG-50). A library image
   * is declared in the document when it is assigned.
   */
  const imageLibrary = useMemo(() => (props.imageLibrary ?? []).filter((a) => a.kind === 'image'), [props.imageLibrary]);
  const imageAssets = useMemo(() => {
    const declared = (doc.assets ?? []).filter((a) => a.kind === 'image');
    const ids = new Set(declared.map((a) => a.id));
    return [...declared, ...imageLibrary.filter((a) => !ids.has(a.id))];
  }, [doc.assets, imageLibrary]);
  /**
   * Small previews of the images in texture slots, drawn from the decoded pixels the render uses,
   * so the swatch is the texture the object shows rather than a separately loaded file.
   */
  const thumbnails = useMemo(() => {
    const out = new Map<string, string>();
    const pixels = props.imagePixels;
    if (!pixels || typeof document === 'undefined' || !selectedObject) return out;
    for (const { slot } of TEXTURE_SLOTS) {
      const id = selectedObject.material[slot];
      const image = id ? pixels.get(id) : undefined;
      if (!id || !image || out.has(id)) continue;
      const source = document.createElement('canvas');
      source.width = image.width;
      source.height = image.height;
      const thumb = document.createElement('canvas');
      thumb.width = 32;
      thumb.height = 32;
      const sctx = source.getContext('2d');
      const tctx = thumb.getContext('2d');
      if (!sctx || !tctx) continue;
      sctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
      tctx.drawImage(source, 0, 0, 32, 32);
      out.set(id, thumb.toDataURL());
    }
    return out;
  }, [props.imagePixels, selectedObject]);

  // ---- overlay ----------------------------------------------------------------
  const isSelected = (ref: Scene3DTargetRef) => selection.some((r) => sameRef(r, ref));
  const overlay = useMemo(() => {
    if (!view || !shownNode || cssW === 0) return null;
    const worlds = worldMatrices(shownNode.objects);
    const outlines = selection.flatMap((ref) => {
      if (ref.kind !== 'object') return [];
      const o = shownNode.objects.find((x) => x.id === ref.id);
      const world = worlds.get(ref.id);
      if (!o || !world) return [];
      const corners = boxCorners(world, halfExtents(o), boxCentre(o)).map((c) => project(view, cssW, cssH, c));
      const segments = BOX_EDGES.flatMap(([a, b]) => {
        const p = corners[a], q = corners[b];
        return p && q ? [[p.x, p.y, q.x, q.y] as const] : [];
      });
      return [{ key: refKey(ref), segments }];
    });
    const glyphs = [
      ...shownNode.lights.map((l) => ({ ref: { kind: 'light' as const, id: l.id }, p: project(view, cssW, cssH, l.position as unknown as V3), name: scene.lights.find((x) => x.id === l.id)?.name ?? l.id })),
      ...shownNode.cameras.filter((c) => c.id !== EDITOR_CAMERA_ID).map((c) => ({ ref: { kind: 'camera' as const, id: c.id }, p: project(view, cssW, cssH, c.position as unknown as V3), name: scene.cameras.find((x) => x.id === c.id)?.name ?? c.id })),
    ].filter((g) => g.p !== null);
    return { outlines, glyphs };
  }, [view, shownNode, cssW, cssH, selection, scene.lights, scene.cameras]);

  const AXIS = ['x', 'y', 'z'] as const;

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
          <button
            type="button"
            className="vp3d__btn"
            onClick={() => setSpace((s) => (s === 'local' ? 'world' : 'local'))}
            aria-label={`Gizmo axes: ${space}. Switch to ${space === 'local' ? 'world' : 'local'}`}
            disabled={gizmo === 'scale'}
          >
            {space}
          </button>
          <button type="button" className={`vp3d__btn ${snap ? 'is-active' : ''}`} aria-pressed={snap} onClick={() => setSnap((s) => !s)}>
            snap
          </button>
        </div>
        <div className="vp3d__group" role="group" aria-label="View">
          <button
            type="button"
            className={`vp3d__btn ${viewMode === 'camera' ? 'is-active' : ''}`}
            aria-pressed={viewMode === 'camera'}
            onClick={() => setViewMode((m) => (m === 'editor' ? 'camera' : 'editor'))}
          >
            scene camera
          </button>
          {(['perspective', 'front', 'right', 'top'] as const).map((name: ViewPresetName | 'perspective') => (
            <button
              key={name}
              type="button"
              className="vp3d__btn"
              disabled={viewMode === 'camera'}
              onClick={() => setOrbitState((s) => preset(s, name as ViewPresetName))}
            >
              {name}
            </button>
          ))}
          <button type="button" className="vp3d__btn" onClick={focusSelection} disabled={viewMode === 'camera'}>
            focus
          </button>
        </div>
        <div className="vp3d__group" role="group" aria-label="Add model">
          {(props.modelLibrary ?? []).map((asset) => (
            <button key={asset.id} type="button" className="vp3d__btn" onClick={() => addModel(asset)} aria-label={`Add model ${asset.name}`}>
              + {asset.name.replace(/\.(glb|gltf)$/i, '')}
            </button>
          ))}
          {props.onImportModel && (
            <>
              <button type="button" className="vp3d__btn" onClick={() => modelInputRef.current?.click()}>
                import model…
              </button>
              <input
                ref={modelInputRef}
                type="file"
                accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
                aria-label="Import a glTF or GLB model"
                data-testid="viewport-3d-model-input"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file || !props.onImportModel) return;
                  void props.onImportModel(file).then((asset) => { if (asset) addModel(asset); });
                }}
              />
            </>
          )}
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
            data-render-count={renderCount}
            data-view={viewMode}
            data-gizmo-handle={hoverHandle ?? undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => finishGesture(true)}
            onPointerCancel={() => finishGesture(false)}
            onLostPointerCapture={() => { if (gestureRef.current?.kind === 'gizmo') finishGesture(true); }}
            onWheel={onWheel}
            onKeyDown={onKeyDown}
            aria-label="3D scene. Click to select, shift-click to add to the selection. Drag empty space or press the arrow keys to orbit, shift-drag or shift-arrows to pan, scroll or plus and minus to zoom. Drag a gizmo handle to transform the selection; the buttons beside the gizmo do the same from the keyboard."
            tabIndex={0}
            style={{ cursor: preview ? 'grabbing' : hoverHandle ? 'grab' : undefined }}
          />

          {overlay && (
            <svg className="vp3d__overlay3d" width={cssW} height={cssH} viewBox={`0 0 ${cssW} ${cssH}`} aria-hidden="true" data-testid="viewport-3d-overlay">
              {overlay.outlines.map((o) => (
                <g key={o.key} className="vp3d__outline" data-outline={o.key}>
                  {o.segments.map(([x1, y1, x2, y2], i) => <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />)}
                </g>
              ))}
              {overlay.glyphs.map(({ ref, p, name }) => (
                <g
                  key={refKey(ref)}
                  className={`vp3d__glyph vp3d__glyph--${ref.kind} ${isSelected(ref) ? 'is-selected' : ''}`}
                  data-target={refKey(ref)}
                  data-x={p!.x}
                  data-y={p!.y}
                  transform={`translate(${p!.x} ${p!.y})`}
                >
                  <title>{name}</title>
                  {ref.kind === 'light' ? (
                    <>
                      <circle r={6} />
                      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
                        <line key={a} x1={9 * Math.cos((a * Math.PI) / 180)} y1={9 * Math.sin((a * Math.PI) / 180)} x2={12 * Math.cos((a * Math.PI) / 180)} y2={12 * Math.sin((a * Math.PI) / 180)} />
                      ))}
                    </>
                  ) : (
                    <>
                      <rect x={-8} y={-5} width={11} height={10} rx={1.5} />
                      <path d="M3 -3 L9 -6 L9 6 L3 3 Z" />
                    </>
                  )}
                </g>
              ))}
              {gizmoGeometry && (
                <g className="vp3d__gizmo3d" data-testid="viewport-3d-gizmo" data-mode={gizmo} data-cx={gizmoGeometry.centre[0]} data-cy={gizmoGeometry.centre[1]}>
                  {gizmo === 'rotate'
                    ? gizmoGeometry.rings.map((ring, i) => (
                        <polyline
                          key={i}
                          className={`vp3d__handle vp3d__handle--${AXIS[i]} ${hoverHandle === `rotate-${i}` ? 'is-hot' : ''}`}
                          data-handle={`rotate-${AXIS[i]}`}
                          data-grab={ring.length > 0 ? `${ring[Math.floor(ring.length / 8)]![0]},${ring[Math.floor(ring.length / 8)]![1]}` : undefined}
                          points={ring.map((p) => `${p[0]},${p[1]}`).join(' ')}
                        />
                      ))
                    : gizmoGeometry.screen.map((s, i) =>
                        s && s.pxPerUnit > 0 ? (
                          <g
                            key={i}
                            className={`vp3d__handle vp3d__handle--${AXIS[i]} ${hoverHandle === `${gizmo}-${i}` ? 'is-hot' : ''}`}
                            data-handle={`${gizmo}-${AXIS[i]}`}
                            data-grab={`${s.from[0] + s.unit[0] * GIZMO_PX * 0.75},${s.from[1] + s.unit[1] * GIZMO_PX * 0.75}`}
                          >
                            <line x1={s.from[0]} y1={s.from[1]} x2={s.to[0]} y2={s.to[1]} />
                            {gizmo === 'translate' ? (
                              <path
                                d={`M${s.to[0] + s.unit[0] * 10} ${s.to[1] + s.unit[1] * 10} L${s.to[0] - s.unit[1] * 5} ${s.to[1] + s.unit[0] * 5} L${s.to[0] + s.unit[1] * 5} ${s.to[1] - s.unit[0] * 5} Z`}
                              />
                            ) : (
                              <rect x={s.to[0] - 5} y={s.to[1] - 5} width={10} height={10} />
                            )}
                          </g>
                        ) : null,
                      )}
                  {gizmo === 'scale' && (
                    <rect
                      className={`vp3d__handle vp3d__handle--all ${hoverHandle === 'scale-uniform' ? 'is-hot' : ''}`}
                      data-handle="scale-uniform"
                      data-grab={`${gizmoGeometry.centre[0]},${gizmoGeometry.centre[1]}`}
                      x={gizmoGeometry.centre[0] - 6}
                      y={gizmoGeometry.centre[1] - 6}
                      width={12}
                      height={12}
                    />
                  )}
                </g>
              )}
            </svg>
          )}

          {runtimeState !== 'ready' && (
            <div className="vp3d__overlay" role="status" data-testid="viewport-3d-status">
              <p className="vp3d__overlayTitle">
                {runtimeState === 'starting' ? 'Starting 3D…' : '3D is not available here'}
              </p>
              <p className="vp3d__overlayDetail">{status}</p>
            </div>
          )}

          {/*
            A draw failure is **stated**, not swallowed: pixels that silently do not arrive have
            to be distinguishable from an empty scene. The reason comes from
            `Scene3DRuntime.renderLayers`, which returns a `skipped` entry with the runtime's own
            explanation rather than an empty image.
          */}
          {drawState === 'failed' && drawNote !== null && (
            <div className="vp3d__overlay" role="alert" data-testid="viewport-3d-draw-error">
              <p className="vp3d__overlayTitle">This scene could not be drawn</p>
              <p className="vp3d__overlayDetail">{drawNote}</p>
            </div>
          )}

          <div className="vp3d__hint" data-testid="viewport-3d-draw-state" data-state={drawState}>
            {drawState === 'drawing' ? 'Rendering… · ' : ''}
            {viewMode === 'camera'
              ? `Through ${scene.cameras.find((c) => c.id === scene.activeCameraId)?.name ?? scene.cameras[0]?.name ?? 'the default camera'} · Click: select`
              : `Click: select · Shift-click: add · Drag or arrows: orbit · Shift-drag or Shift+arrows: pan · Scroll or +/−: zoom · ${Math.round(orbitState.distance * 10) / 10} units`}
          </div>

          {primary && primaryInfo && (gizmo !== 'scale' || primary.kind === 'object') && (
            <div className="vp3d__gizmo" role="group" aria-label={`${gizmo} gizmo for ${primaryInfo.name}`}>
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
              {scene.objects.map((object) => {
                const ref = { kind: 'object' as const, id: object.id };
                return (
                  <li key={object.id}>
                    <button
                      type="button"
                      className={`vp3d__item ${isSelected(ref) ? 'is-selected' : ''}`}
                      aria-pressed={isSelected(ref)}
                      onClick={(event) => select(ref, event.shiftKey)}
                    >
                      <span className="vp3d__itemName">{object.name}</span>
                      <span className="vp3d__itemKind">{object.primitive}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <h3 className="vp3d__panelTitle">Lights</h3>
          {scene.lights.length === 0 ? (
            <p className="vp3d__empty">Ambient only.</p>
          ) : (
            <ul className="vp3d__list">
              {scene.lights.map((light) => {
                const ref = { kind: 'light' as const, id: light.id };
                return (
                  <li key={light.id}>
                    <button
                      type="button"
                      className={`vp3d__item ${isSelected(ref) ? 'is-selected' : ''}`}
                      aria-pressed={isSelected(ref)}
                      onClick={(event) => select(ref, event.shiftKey)}
                    >
                      <span className="vp3d__itemName">{light.name}</span>
                      <span className="vp3d__itemKind">{light.light.kind}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <h3 className="vp3d__panelTitle">Cameras</h3>
          {scene.cameras.length === 0 ? (
            <p className="vp3d__empty">Using the default view camera.</p>
          ) : (
            <ul className="vp3d__list">
              {scene.cameras.map((camera) => {
                const ref = { kind: 'camera' as const, id: camera.id };
                const active = camera.id === (scene.activeCameraId ?? scene.cameras[0]?.id);
                return (
                  <li key={camera.id} className="vp3d__row">
                    <button
                      type="button"
                      className={`vp3d__item ${isSelected(ref) ? 'is-selected' : ''}`}
                      aria-pressed={isSelected(ref)}
                      onClick={(event) => select(ref, event.shiftKey)}
                    >
                      <span className="vp3d__itemName">{camera.name}</span>
                      <span className="vp3d__itemKind">{camera.camera.kind}</span>
                    </button>
                    <button
                      type="button"
                      className={`vp3d__btn ${active ? 'is-active' : ''}`}
                      aria-pressed={active}
                      aria-label={`Render through ${camera.name}`}
                      onClick={() => { if (!active) run('Set active camera', setActiveCamera(doc, layer.id, camera.id)); }}
                    >
                      {active ? 'active' : 'use'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {primary && primaryInfo && !selectedObject && (
            <>
              <h3 className="vp3d__panelTitle">Inspector</h3>
              <p className="vp3d__empty" data-testid="viewport-3d-selected">
                {primaryInfo.name} ({primary.kind}) at {primaryInfo.transform.position.map((v) => Math.round(v * 100) / 100).join(', ')}.
                Its properties are in the Scene panel; drag the gizmo or use the buttons to move it.
              </p>
            </>
          )}

          {selectedObject && (
            <>
              <h3 className="vp3d__panelTitle">Inspector</h3>
              <div className="vp3d__inspector">
                <label className="vp3d__field">
                  <span>Name</span>
                  <input
                    value={selectedObject.name}
                    onChange={(event) => run('Rename object', updateSceneObject(doc, layer.id, selectedObject.id, { name: event.target.value }))}
                  />
                </label>
                <label className="vp3d__field vp3d__field--check">
                  <input
                    type="checkbox"
                    checked={selectedObject.visible}
                    onChange={(event) => run('Toggle object visibility', updateSceneObject(doc, layer.id, selectedObject.id, { visible: event.target.checked }))}
                  />
                  <span>Visible</span>
                </label>
                <label className="vp3d__field vp3d__field--check">
                  <input
                    type="checkbox"
                    checked={selectedObject.castShadow}
                    onChange={(event) => run('Toggle cast shadow', updateSceneObject(doc, layer.id, selectedObject.id, { castShadow: event.target.checked }))}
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
                     * Alpha is the fourth component of `baseColor`, not a separate field: in a
                     * linear-light material the colour and its covering power travel together.
                     */
                    value={selectedObject.material.baseColor[3]}
                    onChange={(event) => {
                      const alpha = Number(event.target.value);
                      const colour = selectedObject.material.baseColor;
                      run(
                        'Set opacity',
                        updateSceneObject(doc, layer.id, selectedObject.id, {
                          material: { ...selectedObject.material, baseColor: [colour[0], colour[1], colour[2], alpha] },
                        }),
                      );
                    }}
                  />
                </label>
                {selectedObject.primitive === 'model' && (
                  <p className="vp3d__empty" data-testid="viewport-3d-model-info">
                    {selectedModelAsset?.model
                      ? `${selectedModelAsset.name}: ${selectedModelAsset.model.triangles.toLocaleString('en-GB')} triangles, ${String(selectedModelAsset.model.meshes)} mesh${selectedModelAsset.model.meshes === 1 ? '' : 'es'}, ${String(selectedModelAsset.model.textures)} texture${selectedModelAsset.model.textures === 1 ? '' : 's'}. Materials come from the file; opacity fades them all.`
                      : 'This object’s model is not in the project.'}
                    {selectedModelAsset && shownNode?.objects.find((o) => o.id === selectedObject.id)?.model === null ? ' The model is still loading, or could not be read.' : ''}
                  </p>
                )}
                {selectedObject.primitive === 'model' && selectedModelAsset && (() => {
                  const parsed = props.models?.get(selectedModelAsset.id);
                  return (
                    <ModelAnimationFields
                      clips={parsed?.rig?.clips ?? []}
                      loaded={parsed !== undefined}
                      animation={selectedObject.animation ?? null}
                      onChange={(animation) => run(animation ? 'Set animation' : 'Remove animation', setModelAnimation(doc, layer.id, selectedObject.id, animation))}
                    />
                  );
                })()}
                {selectedObject.primitive !== 'model' && (<>
                <label className="vp3d__field">
                  <span>Roughness</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={selectedObject.material.roughness}
                    onChange={(event) =>
                      run(
                        'Set roughness',
                        updateSceneObject(doc, layer.id, selectedObject.id, {
                          material: { ...selectedObject.material, roughness: Number(event.target.value) },
                        }),
                      )
                    }
                  />
                </label>
                <fieldset className="vp3d__textures" data-testid="viewport-3d-textures">
                  <legend>Textures</legend>
                  {imageAssets.length === 0 && <p className="vp3d__empty">Import an image in Media to use it as a texture.</p>}
                  {TEXTURE_SLOTS.map(({ slot, label }) => {
                    const assigned = selectedObject.material[slot];
                    const thumb = assigned ? thumbnails.get(assigned) : undefined;
                    const missing = assigned !== null && !imageAssets.some((a) => a.id === assigned);
                    return (
                      <label key={slot} className="vp3d__field vp3d__field--texture">
                        <span>{label}</span>
                        <span className="vp3d__textureRow">
                          <span className="vp3d__thumb" aria-hidden="true" style={thumb ? { backgroundImage: `url(${thumb})` } : undefined} />
                          <select
                            value={assigned ?? ''}
                            aria-label={`${label} texture`}
                            onChange={(event) => {
                              const outcome = assignTexture(doc, layer.id, selectedObject.id, slot, event.target.value === '' ? null : event.target.value, imageLibrary);
                              if ('refused' in outcome) onStatus(outcome.refused, 'warn');
                              else run(event.target.value === '' ? `Clear ${label.toLowerCase()} texture` : `Set ${label.toLowerCase()} texture`, outcome.doc);
                            }}
                          >
                            <option value="">None</option>
                            {missing && <option value={assigned!}>Missing image</option>}
                            {imageAssets.map((asset) => (
                              <option key={asset.id} value={asset.id}>
                                {asset.name} ({asset.width}×{asset.height})
                              </option>
                            ))}
                          </select>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
                </>)}
                <button
                  type="button"
                  className="vp3d__danger"
                  onClick={() => {
                    run(`Delete ${selectedObject.name}`, removeSceneObject(doc, layer.id, selectedObject.id));
                    onSelect(selection.filter((r) => !(r.kind === 'object' && r.id === selectedObject.id)));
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
