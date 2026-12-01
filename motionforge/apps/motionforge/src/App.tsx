import { skipReasonFor, type SkipEntry } from './features/workspace/skip-presentation.js';
import { applyDeltaAboutPivot } from './features/viewport/gizmo.js';
import { ProjectConflictNotice } from './features/workspace/ProjectConflictNotice.js';
import { DepthPlacementPanel } from './features/workspace/DepthPlacementPanel.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addLayer, DEFAULT_AUDIO_ANALYSIS, DEFAULT_EMITTER, DEFAULT_SIMULATION, primaryComposition, type ProjectDocument } from '@mf/doc';
import { createIdSource } from '@mf/core';
import { Dialog, Button, IconButton } from '@mf/ui';
import { Icon } from './lib/icons.js';
import type { BootContext } from './app/bootstrap.js';
import { useAppStore, useSessionDocument, useIsDirty } from './app/store.js';
import { buildSampleProject } from './app/sampleProject.js';
import { ErrorBoundary } from './app/ErrorBoundary.js';
import { TopBar } from './features/workspace/TopBar.js';
import { ToolRail, type RailPanel } from './features/workspace/ToolRail.js';
import { ProjectPanel } from './features/workspace/ProjectPanel.js';
import { LayersPanel } from './features/workspace/LayersPanel.js';
import { MediaPanel } from './features/workspace/MediaPanel.js';
import { useMediaCapability } from './app/useMediaCapability.js';
import { InspectorPanel, DiagnosticsPanel } from './features/workspace/InspectorPanel.js';
import { InspectorShell, availabilityFor, KIND_LABEL, type InspectorSection } from './features/workspace/InspectorShell.js';
import { Splitter } from './features/workspace/Splitter.js';
import { useWorkspaceLayout, LEFT_MIN, RIGHT_MIN, BOTTOM_MIN, GRAPH_MIN, GRAPH_MAX } from './features/workspace/useWorkspaceLayout.js';
import { Stage4Panel } from './features/workspace/Stage4Panel.js';
import { Scene3DPanel } from './features/workspace/Scene3DPanel.js';
import { defaultGeometry, stage4Commands } from './commands/stage4Commands.js';
import { useCoordination, useDispatch } from './app/coordination/store.js';
import { createAudioPlayback } from './platform/audio-playback.js';
import { activeLayerId } from './app/coordination/selectors.js';
import { animatedPropertiesOf, animCommands } from './commands/animCommands.js';
import { addSceneCamera, addSceneLight, addSceneObject } from './commands/scene3dCommands.js';
import { ANIMATABLE_PROPERTIES, resolveTransform, type AnimatableProperty } from '@mf/anim';
import { TimelineEditor } from './features/timeline/TimelineEditor.js';
import { GraphEditor } from './features/graph/GraphEditor.js';
import { NodeGraphEditor } from './features/graph/NodeGraphEditor.js';
import { createElementId } from './features/graph/ids.js';
import { attachGraph, canHostGraph, detachGraph, findLayer, graphForLayer, replaceGraph } from './features/graph/document-graphs.js';
import { Viewport } from './features/workspace/Viewport.js';
import { Viewport3D } from './features/viewport3d/Viewport3D.js';
import { StatusBar } from './features/workspace/StatusBar.js';
import { RenameDialog, ShortcutsDialog, AboutDialog } from './features/workspace/Dialogs.js';
import { useShortcuts } from './commands/useShortcuts.js';
import type { AppCommandId } from './commands/registry.js';
import { useDocumentHistory } from './commands/useDocumentHistory.js';
import { documentCommands, layerById, placeImageLayer } from './commands/documentCommands.js';
import { useDecodedImages } from './app/useDecodedImages.js';
import { useFontLibrary } from './app/useFontLibrary.js';
import { TextPanel } from './features/workspace/TextPanel.js';
import { ParticlePanel } from './features/workspace/ParticlePanel.js';
import { AudioPanel } from './features/workspace/AudioPanel.js';
import { ExportPanel } from './features/workspace/ExportPanel.js';
import { useExport } from './app/useExport.js';
import { createScene3DExportRenderer } from './app/scene3d-export.js';
import type { RendererClient } from './renderer/RendererClient.js';
import { particleBudget } from '@mf/ir';
import { bindingOverrides } from '@mf/audio';
import { audioCommands, nextClipId } from './commands/audioCommands.js';
import { buildDemo, type DemoId } from './app/demos.js';
import type { TestSignalKind } from './app/test-signal.js';
import type { ThemeName } from './platform/theme.js';
import workspace from './features/workspace/Workspace.module.css';

const ids = createIdSource();

export interface AppProps {
  readonly boot: BootContext;
  readonly theme: ThemeName;
  readonly onThemeChange: (theme: ThemeName) => void;
}

export function App({ boot, theme, onThemeChange }: AppProps) {
  const store = useAppStore(boot);
  const document = useSessionDocument(store);
  const dirty = useIsDirty(store);
  const media = useMediaCapability();
  const images = useDecodedImages(boot.adapter, boot.byteStore);

  /**
   * Decode whatever the open project references.
   *
   * Keyed on the id list rather than the document object: the document is replaced on
   * every keystroke, and decoding is only needed when the *set of referenced assets*
   * changes.
   */
  const referencedAssets = useMemo(
    () => (document?.assets ?? []).map((asset) => asset.id).sort().join(','),
    [document?.assets],
  );
  /**
   * Depend on `images.load`, not `images`.
   *
   * The hook returns a fresh object on every render; depending on it would re-run
   * this effect every render. `load` is a stable callback and the call is already
   * idempotent for cached ids, so this is the honest dependency.
   */
  const loadImages = images.load;
  useEffect(() => {
    const ids = referencedAssets.length > 0 ? referencedAssets.split(',') : [];
    if (ids.length > 0) void loadImages(ids);
  }, [referencedAssets, loadImages]);

  /**
   * The font library.
   *
   * Bundled faces load at boot (the hook does it and reports `bundledReady`), imported
   * faces replay from the byte store, and system faces arrive on demand. What the rest of
   * the app consumes is `unavailable`: the map that turns "this project wants a font we
   * do not have" into a sentence on the layer, instead of a frame that renders nothing.
   */
  const fonts = useFontLibrary(boot.byteStore);

  /**
   * Every font id the open document references.
   *
   * Keyed on the joined string rather than on the document: `setLayerText` replaces the
   * document on every keystroke, and re-validating fonts on each of those would be pure
   * waste. The set changes only when a font is chosen or a project is opened.
   */
  const referencedFonts = useMemo(() => {
    const ids = new Set<string>();
    for (const comp of document?.compositions ?? []) {
      for (const layer of comp.layers) {
        if (layer.kind === 'text' && layer.text) ids.add(layer.text.fontId);
      }
    }
    return [...ids].sort().join(',');
  }, [document]);
  const validateFonts = fonts.revalidate;
  useEffect(() => {
    if (referencedFonts.length > 0) validateFonts(referencedFonts.split(','));
  }, [referencedFonts, validateFonts, fonts.bundledReady]);

  /**
   * The render worker, as export sees it.
   *
   * Set by `Viewport` once its `usePreviewLoop` has created the worker, and cleared on teardown.
   * Export cannot create its own: that would be a second `GPUDevice`, which the P5 ownership
   * contract forbids, and the boundary test that enforces it would fail. So export waits for the
   * preview to exist — which is also the honest ordering, because a project that has never been
   * previewed has never been proven to render at all.
   */
  const [rendererClient, setRendererClient] = useState<RendererClient | null>(null);
  /** The preview's not-drawn layers, lifted from the Viewport so the inspector can name them too. */
  const [previewSkips, setPreviewSkips] = useState<readonly SkipEntry[]>([]);

  /**
   * The export queue.
   *
   * A hook rather than a store slice because everything it does is edge-triggered and imperative —
   * probe the encoders, run a serial queue, hand bytes to a download — while the *result* it
   * publishes is a snapshot the panel renders. It writes nothing to the document, so a finished
   * export leaves the undo history and the dirty flag untouched, which is correct: exporting is not
   * an edit.
   */
  /**
   * The 3-D renderer export borrows.
   *
   * `useRef` with a lazy initialiser rather than `useState`: creating it constructs nothing (the
   * device is opened on first `renderNodes`), so this is safe on every render, and a `ref` keeps it
   * out of the React render cycle entirely — it is a resource, not state.
   */
  const scene3dExportRef = useRef<ReturnType<typeof createScene3DExportRenderer> | null>(null);
  if (scene3dExportRef.current === null) scene3dExportRef.current = createScene3DExportRenderer();
  /**
   * The **preview's own** 3-D renderer, separate from export's.
   *
   * `Scene3DRuntime`'s own header says it: "Callers that render at different sizes should own
   * separate runtimes; this lock makes the shared case merely slow instead of silently broken."
   * The composition preview renders at canvas size and the export at composition size, so sharing
   * one runtime meant every exported frame resized the target out from under the preview and every
   * preview frame resized it out from under the export.
   *
   * The measured consequence of sharing was not slowness: a 3-D export came back **all zero,
   * including the background clear**, under a `Done`. Two runtimes, two target caches, two locks.
   */
  const scene3dPreviewRef = useRef<ReturnType<typeof createScene3DExportRenderer> | null>(null);
  if (scene3dPreviewRef.current === null) scene3dPreviewRef.current = createScene3DExportRenderer();
  useEffect(() => () => {
    scene3dExportRef.current?.dispose();
    scene3dExportRef.current = null;
  }, []);

  const exporter = useExport({
    project: document,
    renderer: rendererClient,
    imagePixels: images.pixels,
    textUnavailable: fonts.unavailable,
    onNotice: (tone, message) => { store.notify(tone, message); },
    audioSources: store.audioSources,
    /**
     * 3D layers: rendered through a lazily-created `Scene3DRuntime`.
     *
     * Without this the export reported layers it had silently dropped as nothing at all — a still
     * of a 3D composition came out as pure background under a `Done`. The renderer is created on
     * the first 3D export and kept for the session, because a device per job would leak.
     */
    render3d: (nodes) => (scene3dExportRef.current ?? createScene3DExportRenderer()).renderNodes(nodes),
  });

  const [activePanel, setActivePanel] = useState<RailPanel>('project');
  /**
   * Workspace dock sizes and open state.
   *
   * Replaces three booleans with a persisted, resizable layout. The booleans survive as derived
   * getters (`layout.leftOpen`) so the View menu's toggles keep their existing semantics while the
   * dock widths become real, draggable, remembered values.
   */
  const workspaceLayout = useWorkspaceLayout();
  const layout = workspaceLayout.layout;
  const [dialog, setDialog] = useState<'open' | 'rename' | 'shortcuts' | 'about' | null>(null);
  // Selection is owned by the coordination layer (ADR-0001, E-a). The workspace
  // reads the derived active layer; it never keeps a copy. Two authorities is
  // exactly what made the timeline and the Inspector disagree before this change.
  const selectedLayerId = useCoordination(activeLayerId);
  const dispatch = useDispatch();
  /**
   * Zoom, read from the one place that owns it.
   *
   * This was `const [zoomPercent] = useState(50)` — a constant with no setter, frozen at 50 % for
   * eleven stages while the real viewport zoom was 33 %. Two numbers for one quantity, one of them
   * a lie that looked like a measurement. The viewport publishes; this selects.
   */
  const viewportZoom = useCoordination((s) => s.viewportZoom);
  // The graph is a second view of the timeline's tracks, shown beneath it.
  // Hidden by default so the timeline keeps its working height on small screens.
  const [showGraph, setShowGraph] = useState(true);
  /**
   * Whether the main area is showing the 3D viewport instead of the 2D canvas.
   *
   * A view mode, not document state: it is a preference about how the author is looking at the
   * project, so it survives a selection change but is not saved and not undoable. The 3D viewport
   * is only reachable when the selected layer actually is a 3D layer — switching to it for a solid
   * layer would show a scene that does not exist.
   */
  const [threeViewOpen, setThreeViewOpen] = useState(false);
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);

  /**
   * Publish the canonical document for end-to-end tests.
   *
   * The alternative is to read the document out of IndexedDB from the test, which
   * asserts what was stored but not what the editor is holding — and the whole
   * point of the Stage 4 tests is that a control wrote into the document the
   * editor is actually using. This is a read-only diagnostic handle with no
   * mutation path, so it cannot become a second source of truth.
   */
  if (typeof window !== 'undefined') {
    (window as unknown as { __mfDocument?: unknown }).__mfDocument = document;
    (window as unknown as { __mfSelectedLayerId?: string | null }).__mfSelectedLayerId = selectedLayerId;
  }

  const composition = useMemo(() => (document ? primaryComposition(document) ?? null : null), [document]);
  // The selected layer, derived from the same shared id. Stage 4's panel needs the
  // object itself (its effects, masks and blend), and deriving it here keeps a
  // single selection authority.
  const selectedLayer = useMemo(
    () => (composition && selectedLayerId ? composition.layers.find((l) => l.id === selectedLayerId) ?? null : null),
    [composition, selectedLayerId],
  );

  /**
   * The node graph attached to the selected layer, if any.
   *
   * Derived, never stored: there is one authority for graph data (the document) and
   * one for selection (the coordination layer), and this is the join. Keeping a copy in
   * local state is how an editor ends up showing a graph the document no longer has.
   */
  const selectedGraph = useMemo(() => graphForLayer(document, selectedLayerId), [document, selectedLayerId]);

  // The playhead lives in the coordination layer — one authority, shared by the
  // timeline, the graph editor and the preview. It is interaction state and is
  // never part of project data.
  const duration = composition?.settings.durationFrames ?? 300;
  const playheadFrame = useCoordination((s) => s.playhead);
  /**
   * Whether playback is running, which selects the particle draw budget.
   *
   * Read from the same coordination state the transport writes, so there is exactly one
   * answer to "is it moving" in the app. A scrub (a jump with playback paused) still draws at
   * preview quality: the frame the user lands on is a *still*, and reducing its density would
   * make a paused scrub look like a different effect.
   */
  const isPlaying = useCoordination((s) => s.playback.playing);

  // Undo/redo over the canonical document. Every document edit below goes
  // through `history.run` so a control can never mutate the document without an
  // undo path.
  const getCurrentDoc = useCallback(() => boot.session.current(), [boot.session]);
  const applyDoc = useCallback((next: ProjectDocument) => { boot.session.apply(next); }, [boot.session]);
  const history = useDocumentHistory(getCurrentDoc, applyDoc);

  const runCommand = useCallback((id: AppCommandId, argument?: { readonly assetId: string }) => {
    /**
     * A second parameter rather than a second switching mechanism.
     *
     * Only one command needs an argument, and giving it one keeps a single closed
     * union as the source of truth for what the app can do. `command.assetId` below
     * reads from it; every other case ignores it.
     */
    const command = { assetId: argument?.assetId ?? '' };
    switch (id) {
      case 'project.new':
        store.newProject();
        dispatch({ type: 'clearSelection' });
        break;
      case 'project.open':
        setDialog('open');
        break;
      case 'project.save':
        void store.saveProject();
        break;
      case 'project.rename':
        setDialog('rename');
        break;
      case 'project.library':
        setActivePanel('project');
        if (!layout.leftOpen) workspaceLayout.toggleLeft();
        void store.refreshProjects();
        break;
      case 'project.close':
        boot.session.close();
        dispatch({ type: 'clearSelection' });
        break;
      case 'view.toggleLeft':
        workspaceLayout.toggleLeft();
        break;
      case 'view.toggleRight':
        workspaceLayout.toggleRight();
        break;
      case 'view.toggleGraph':
        setShowGraph((v) => !v);
        break;
      case 'view.toggleBottom':
        workspaceLayout.toggleBottom();
        break;
      case 'view.resetLayout':
        workspaceLayout.reset();
        break;
      case 'theme.toggle':
        onThemeChange(theme === 'dark' ? 'light' : 'dark');
        break;
      case 'help.shortcuts':
        setDialog('shortcuts');
        break;
      case 'help.about':
        setDialog('about');
        break;
      case 'edit.undo':
        history.undo();
        break;
      case 'edit.redo':
        history.redo();
        break;
      case 'media.placeAsset': {
        const current = boot.session.current();
        if (!current) break;
        const asset = store.assets.find((candidate) => candidate.id === command.assetId);
        if (!asset) break;
        const existing = primaryComposition(current)?.layers.length ?? 0;
        const step = 48;
        const next = placeImageLayer(current, {
          ids,
          assetId: asset.id,
          name: asset.name,
          width: asset.width,
          height: asset.height,
          x: 120 + (existing % 6) * step,
          y: 120 + (existing % 6) * step,
        });
        /**
         * The manifest entry must exist or validation rejects the layer. The asset
         * store already holds the asset; the document only needs to declare it.
         */
        const declared = current.assets?.some((entry) => entry.id === asset.id) ?? false;
        const documented = declared
          ? next
          : {
              ...next,
              assets: [
                ...(next.assets ?? []),
                {
                  id: asset.id,
                  name: asset.name,
                  mimeType: asset.mimeType,
                  bytes: asset.bytes,
                  width: asset.width,
                  height: asset.height,
                  hash: asset.hash,
                  colourSpace: asset.colourSpace,
                  kind: 'image' as const,
                },
              ],
            };
        history.run(`Place ${asset.name}`, documented);
        break;
      }
      case 'layer.toggleVisibility': {
        const current = boot.session.current();
        if (!current || !selectedLayerId) break;
        const layer = layerById(current, selectedLayerId);
        if (!layer) break;
        history.run(
          layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`,
          documentCommands.toggleLayerVisibility(current, selectedLayerId),
        );
        break;
      }
      case 'graph.createForLayer': {
        const current = boot.session.current();
        if (!current || !selectedLayerId) break;
        const target = findLayer(current, selectedLayerId);
        if (!target || !canHostGraph(target.layer)) break;
        if (target.layer.graphId) break;
        /**
         * The graph starts **empty**, not with a prefilled source→output pair.
         *
         * A prefilled graph would render (a solid is a legitimate graph), which means a
         * user who clicks this button and sees nothing change would have no way to tell
         * whether the graph is doing what they asked. Empty + a validation message
         * naming the missing output is the honest state.
         */
        const id = createElementId('graph');
        history.run(`Add graph to ${target.layer.name}`, attachGraph(current, selectedLayerId, id, `${target.layer.name} Graph`));
        break;
      }
      case 'graph.detachFromLayer': {
        const current = boot.session.current();
        if (!current || !selectedLayerId) break;
        const target = findLayer(current, selectedLayerId);
        if (!target) break;
        history.run(`Remove graph from ${target.layer.name}`, detachGraph(current, selectedLayerId));
        break;
      }
    }
  }, [store, boot.session, onThemeChange, theme, history, selectedLayerId]);

  useShortcuts(runCommand);

  const statusMessage = useMemo(() => {
    if (store.activity) return store.activity;
    if (store.snapshot.state.status === 'error') return store.snapshot.state.error.message;
    if (!document) return 'No project open';
    return dirty ? 'Unsaved changes' : 'All changes saved';
  }, [store.activity, store.snapshot.state, document, dirty]);

  const saveState = store.snapshot.saving
    ? 'Saving…'
    : dirty
      ? 'Unsaved'
      : store.snapshot.lastSavedAt
        ? 'Saved'
        : 'Not saved';

  const compositionMeta = composition
    ? `${String(composition.settings.width)}×${String(composition.settings.height)} · ${String(composition.settings.fpsNumerator / composition.settings.fpsDenominator)}fps · ${String(composition.settings.durationFrames)}f`
    : '';

  /**
   * Add a solid layer.
   *
   * The transform is written into the document, not applied at draw time: a new
   * layer would otherwise land at the comp origin and sit exactly under the
   * previous one, which is correct but useless to look at. The cascade is a
   * real property of the document, so it survives save/load and is what
   * evaluation and rendering actually read.
   */
  /**
   * Open the built-in sample.
   *
   * One undo entry, like any other document-level operation — a user who opens the sample and
   * immediately undoes gets their empty state back rather than a half-loaded document.
   */
  /**
   * Key the selected layer's X and Y at the playhead, from wherever the user is.
   *
   * Two properties in one command means two tracks but **one** undo entry, which is what a user
   * means by "key the position". Reading the current *evaluated* value rather than the static is
   * deliberate: on an already-animated layer this adds a key at the value the user can see, so the
   * curve does not jump.
   */
  const keySelectedPosition = useCallback(() => {
    if (!document || !composition || !selectedLayerId) return;
    const layer = composition.layers.find((l) => l.id === selectedLayerId);
    if (!layer) return;
    const withX = animCommands.setKey(document, selectedLayerId, 'transform.x', {
      frame: playheadFrame,
      value: layer.transform.x,
      interpolation: 'bezier',
    });
    const withY = animCommands.setKey(withX, selectedLayerId, 'transform.y', {
      frame: playheadFrame,
      value: layer.transform.y,
      interpolation: 'bezier',
    });
    if (withY === document) return;
    history.run(`Key position at ${String(playheadFrame)}`, withY);
  }, [document, composition, selectedLayerId, playheadFrame, history]);

  const openSampleProject = useCallback(() => {
    /*
     * Adopting a document is a session operation, not an undoable command.
     *
     * The first version routed this through `history.run`, which silently did nothing: that path
     * requires a current document to transform, and on the first-run screen there is none. The
     * sample then appeared to open and left an empty workspace — the exact "looks functional, does
     * nothing" failure the brief forbids, and it was caught by a probe rather than by review.
     */
    store.openDocument(buildSampleProject());
    dispatch({ type: 'clearSelection' });
  }, [store, dispatch]);

  const addNewLayer = useCallback(() => {
    const current = boot.session.current();
    if (!current) return;
    const existing = primaryComposition(current)?.layers.length ?? 0;
    const layerNumber = existing + 1;
    const step = 64;
    const next: ProjectDocument = addLayer(current, {
      ids,
      name: `Solid ${String(layerNumber)}`,
      kind: 'solid',
      transform: {
        x: 80 + (existing % 6) * step,
        y: 80 + (existing % 6) * step,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        opacity: 1,
      },
    });
    history.run(`Add ${next.name}`, next);
  }, [history]);

  /**
   * Add a shape layer of the given kind.
   *
   * Composed from `addLayer` plus `setLayerGeometry`/`setLayerFill` rather than
   * teaching `addLayer` about geometry: the factory stays the one place that knows
   * how a layer is constructed, and shape data goes through the same command the
   * inspector's geometry controls use. One code path, one set of invariants.
   *
   * A fill is written because a shape with no fill and no stroke draws nothing —
   * adding one would look broken.
   */
  const addNewShape = useCallback(
    (kind: 'rect' | 'ellipse' | 'polygon' | 'line' | 'path') => {
      const current = boot.session.current();
      if (!current) return;
      const existing = primaryComposition(current)?.layers.length ?? 0;
      const step = 64;
      const label = kind.charAt(0).toUpperCase() + kind.slice(1);
      let next: ProjectDocument = addLayer(current, {
        ids,
        name: `${label} ${String(existing + 1)}`,
        kind: 'shape',
        transform: {
          x: 120 + (existing % 6) * step,
          y: 100 + (existing % 6) * step,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          opacity: 1,
        },
      });
      const createdId = primaryComposition(next)?.layers.at(-1)?.id;
      if (createdId) {
        next = stage4Commands.setLayerGeometry(next, createdId, defaultGeometry(kind));
        // A line is stroke-only, so it needs a stroke rather than a fill.
        if (kind === 'line') {
          next = stage4Commands.setLayerStroke(next, createdId, {
            color: { r: 0.95, g: 0.95, b: 0.95, a: 1 },
            width: 4,
          });
        } else {
          next = stage4Commands.setLayerFill(next, createdId, { r: 0.85, g: 0.45, b: 0.2, a: 1 });
        }
      }
      history.run(`Add ${label}`, next);
      if (createdId) dispatch({ type: 'selectLayer', layerId: createdId });
    },
    [history, dispatch],
  );

  /**
   * Add a text layer.
   *
   * Same composition as `addNewShape`: `addLayer` builds the layer, then the command
   * writes the content. `addLayer` deliberately knows nothing about content (it takes
   * name, kind and transform), so this is the one path that produces a text layer that
   * draws — a layer created without `text` would render as the "has no content" skip.
   *
   * The default is centred horizontally at a readable size rather than at the origin:
   * text anchored at (0,0) puts its baseline on the top-left corner and the first thing
   * a new user sees is a fragment clipped by the frame.
   */
  const addNewTextLayer = useCallback(() => {
    const current = boot.session.current();
    if (!current) return;
    const comp = primaryComposition(current);
    const existing = comp?.layers.length ?? 0;
    const step = 48;
    let next: ProjectDocument = addLayer(current, {
      ids,
      name: `Text ${String(existing + 1)}`,
      kind: 'text',
      transform: {
        /**
         * Placed at a third of the way in, in composition pixels. The layer transform is
         * in the parent's coordinate space, which for a top-level layer is the frame.
         */
        x: Math.round((comp?.settings.width ?? 1920) * 0.12) + (existing % 4) * step,
        y: Math.round((comp?.settings.height ?? 1080) * 0.42) + (existing % 4) * step,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        opacity: 1,
      },
    });
    const createdId = primaryComposition(next)?.layers.at(-1)?.id;
    if (createdId) {
      // A default face that is bundled and always loaded, so the first keystroke shapes.
      next = stage4Commands.setLayerText(next, createdId, { text: 'Text', fontId: 'noto-sans' });
    }
    history.run('Add Text', next);
    if (createdId) dispatch({ type: 'selectLayer', layerId: createdId });
  }, [history, dispatch]);

  /**
   * Create a 3D layer with one object in it.
   *
   * Composed the same way the shape and text creators are: `addLayer` builds the layer, then a
   * command writes the content. A 3D layer created empty renders nothing, and "add a 3D layer and
   * see a blank viewport" is indistinguishable from a broken feature — so one primitive is added
   * as part of the same undo entry.
   *
   * The scene is sized to the composition, which is what makes the render target resolution
   * follow the project rather than a hardcoded guess.
   */
  const addNew3dLayer = useCallback(() => {
    const current = boot.session.current();
    if (!current) return;
    const comp = primaryComposition(current);
    const existing = comp?.layers.length ?? 0;
    let next: ProjectDocument = addLayer(current, {
      ids,
      name: `3D ${String(existing + 1)}`,
      kind: 'scene3d',
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 },
    });
    const createdId = primaryComposition(next)?.layers.at(-1)?.id;
    if (createdId) {
      /**
       * A cube, a key light and a camera — the smallest scene that demonstrates lighting,
       * shadowing and depth. A single object under ambient light only would look flat and give no
       * evidence that the 3D path is working beyond "something is on screen".
       */
      const withObject = addSceneObject(next, createdId, { primitive: 'box' }, ids);
      next = withObject.doc;
      next = addSceneLight(next, createdId, 'directional', ids, [3, 5, 4]).doc;
      next = addSceneCamera(next, createdId, ids).doc;
    }
    history.run('Add 3D layer', next);
    if (createdId) dispatch({ type: 'selectLayer', layerId: createdId });
  }, [boot, dispatch, history, ids]);

  /**
   * Create a particle layer with a working emitter.
   *
   * Placed low in the frame and pointing up, because that is the configuration a person means
   * by "fountain" — and a new layer that emits off the top edge or from the corner would need
   * three edits before it showed anything, which reads as "the feature is broken".
   */
  /**
   * Audio-driven property values for the current frame.
   *
   * Computed here, in `App`, because this is where the document, the grid cache and the
   * playhead are all in scope — and **not** in the Viewport or the evaluator. The evaluator
   * receives plain numbers keyed `layerId::property` and merges them into the resolver's track
   * map, which is what makes a binding an animated source rather than a second mechanism.
   *
   * `problems` (a binding whose audio is gone, say) is deliberately not re-reported on every
   * frame: the store already warned once at import time, and a notice per frame would bury the
   * UI. The panel shows the per-binding state instead.
   */
  const bindingValues = useMemo(() => {
    const doc = boot.session.current();
    const bindings = doc?.audio?.bindings;
    if (!bindings || bindings.length === 0 || store.audioGrids.size === 0) return undefined;
    const { values } = bindingOverrides(bindings, store.audioGrids, playheadFrame);
    return values.size === 0 ? undefined : values;
  }, [boot.session, store.audioGrids, playheadFrame, document]);

  /**
   * Audio playback, following the transport (OQ-9).
   *
   * The adapter is created once and disposed on unmount. It is told what frame we are on; it
   * never tells the transport anything. `isPlaying` gates the sync so a paused playhead makes no
   * sound and opens no device — the `AudioContext` is created on the first *play*, because a
   * context built before a user gesture is suspended and silently produces nothing.
   *
   * Deliberately not a dependency of `bindingValues` or of the renderer: sound is for the human
   * checking the work, and neither export nor evaluation may learn about it.
   */
  /**
   * Escape closes an open drawer in compact mode.
   *
   * Registered on the document rather than on the drawer because the drawer's contents change with
   * the active panel, and an escape that only works when focus happens to be inside a particular
   * child is not a working escape. Other Escape handlers (dialogs, menus) stop propagation, so this
   * only fires when nothing more local claimed the key.
   */
  useEffect(() => {
    if (!workspaceLayout.compact) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && (layout.leftOpen || layout.rightOpen)) workspaceLayout.closeDrawers();
    };
    // `document` is the project document in this component; the DOM document needs qualifying.
    window.document.addEventListener('keydown', onKeyDown);
    return () => { window.document.removeEventListener('keydown', onKeyDown); };
  }, [workspaceLayout, layout.leftOpen, layout.rightOpen]);

  const playbackRef = useRef<ReturnType<typeof createAudioPlayback> | null>(null);
  if (playbackRef.current === null && typeof window !== 'undefined') {
    playbackRef.current = createAudioPlayback();
  }
  useEffect(() => () => playbackRef.current?.dispose(), []);

  useEffect(() => {
    const adapter = playbackRef.current;
    if (!adapter) return;
    const audioClips = document?.audio?.clips ?? [];
    const fps = composition
      ? composition.settings.fpsNumerator / composition.settings.fpsDenominator
      : 0;
    adapter.sync({
      /**
       * `muted` is forwarded, not dropped.
       *
       * It used to be omitted here, so a muted clip was silent in the export and *audible* in
       * the preview — the same class of divergence as the single-clip bug, hiding in an
       * argument list.
       */
      clips: audioClips.map((clip) => ({
        assetId: clip.assetId,
        startFrame: clip.startFrame,
        gain: clip.gain,
        muted: clip.muted,
      })),
      sources: store.audioSources(),
      fps,
      frame: playheadFrame,
      playing: isPlaying && audioClips.length > 0,
      durationFrames: composition?.settings.durationFrames ?? 0,
    });
  }, [document, composition, playheadFrame, isPlaying, store]);

  /**
   * Import audio, then place it on the timeline.
   *
   * Two steps on purpose: the store decodes and analyses (async, no history), and the clip is
   * placed here through `history.run` so Ctrl+Z removes it like any other edit. The asset
   * manifest entry is declared in the same edit, because validation rejects a clip whose asset
   * the document does not mention.
   */
  const importAudioAndPlace = useCallback(async (file: File) => {
    const imported = await store.importAudio(file);
    if (!imported) return;
    const current = boot.session.current();
    if (!current) return;
    const { asset, assetId, metadata } = imported;
    const declared = current.assets?.some((a) => a.id === assetId) ?? false;
    const withAsset: ProjectDocument = declared
      ? current
      : {
          ...current,
          assets: [
            ...(current.assets ?? []),
            {
              id: assetId,
              name: asset.name,
              mimeType: asset.mimeType,
              bytes: asset.bytes,
              width: 0,
              height: 0,
              hash: asset.hash,
              colourSpace: 'srgb',
              kind: 'audio',
              durationSeconds: metadata.durationSeconds,
              audio: {
                sampleRate: metadata.sampleRate,
                channels: metadata.channels,
                // `channelLayout` arrives as a plain string from the store; narrowed here where
                // the document type requires the union.
                channelLayout: metadata.channelLayout === 'mono' ? 'mono' : metadata.channelLayout === 'stereo' ? 'stereo' : 'unknown',
                container: metadata.container,
                codecConfirmed: metadata.codecConfirmed,
                decodedVia: 'Web Audio decodeAudioData',
              },
            },
          ],
        };
    const placed = audioCommands.addAudioClip(withAsset, {
      id: nextClipId(withAsset, assetId),
      assetId,
      name: asset.name,
      startFrame: 0,
      gain: 1,
      muted: false,
      analysis: DEFAULT_AUDIO_ANALYSIS,
    });
    if (placed === withAsset) return;
    history.run(`Place ${asset.name}`, placed);
    store.refreshAudioGrids();
  }, [store, boot.session, history]);

  /**
   * Load a demo composition.
   *
   * The demo is built as a whole document and **replaces** the current one through history, so
   * a single undo returns the author to what they had. Its audio bytes are written to the asset
   * store first, because the document references them by hash and the grid cache needs them to
   * analyse.
   */
  const loadDemo = useCallback((id: DemoId) => {
    const built = buildDemo(id);
    void (async () => {
      await boot.assets.put(
        {
          id: built.asset.id,
          name: built.asset.name,
          mimeType: 'audio/wav',
          bytes: built.asset.bytes.byteLength,
          width: 0,
          height: 0,
          hash: built.asset.hash,
          colourSpace: 'srgb',
          kind: 'audio',
          durationSeconds: built.asset.durationSeconds,
          audio: {
            sampleRate: built.asset.sampleRate,
            channels: built.asset.channels,
            channelLayout: built.asset.channels === 1 ? 'mono' : 'stereo',
            container: 'wav',
            codecConfirmed: true,
            decodedVia: 'built-in PCM 16-bit reader',
          },
        },
        built.asset.bytes,
      );
      history.run(`Load demo — ${built.definition.name}`, built.document, { replaceProject: true });
      /**
       * Decode **before** asking for grids.
       *
       * The first version called `refreshAudioGrids()` straight after placing the document, and
       * the grid builder correctly reported "not analysed": the decoded samples were never
       * registered, so every binding in the demo drove nothing. A demo that renders one frame
       * of static geometry and no motion is the exact failure this ordering prevents.
       */
      const decoded = await store.registerDecodedAudio(built.asset.id, built.asset.hash, built.asset.bytes);
      if (!decoded) return;
      store.refreshAudioGrids();
      await store.refreshAssets();
    })();
  }, [boot.assets, history, store]);

  const createTestSignal = useCallback(async (kind: TestSignalKind) => {
    const imported = await store.createTestTone(kind);
    if (!imported) return;
    /**
     * `createTestTone` already ran the real import; placing it is the same work
     * `importAudioAndPlace` does after its own import. Rather than duplicate it, the test-tone
     * path re-reads the most recent asset and places that — so both entry points end in the same
     * command.
     */
    const current = boot.session.current();
    if (!current) return;
    const { asset, assetId, metadata } = imported;
    const declared = current.assets?.some((a) => a.id === assetId) ?? false;
    const withAsset: ProjectDocument = declared
      ? current
      : {
          ...current,
          assets: [
            ...(current.assets ?? []),
            {
              id: assetId,
              name: asset.name,
              mimeType: asset.mimeType,
              bytes: asset.bytes,
              width: 0,
              height: 0,
              hash: asset.hash,
              colourSpace: 'srgb',
              kind: 'audio',
              durationSeconds: metadata.durationSeconds,
              audio: {
                sampleRate: metadata.sampleRate,
                channels: metadata.channels,
                channelLayout: metadata.channelLayout === 'mono' ? 'mono' : metadata.channelLayout === 'stereo' ? 'stereo' : 'unknown',
                container: metadata.container,
                codecConfirmed: metadata.codecConfirmed,
                decodedVia: 'Web Audio decodeAudioData',
              },
            },
          ],
        };
    const placed = audioCommands.addAudioClip(withAsset, {
      id: nextClipId(withAsset, assetId),
      assetId,
      name: asset.name,
      startFrame: 0,
      gain: 1,
      muted: false,
      analysis: DEFAULT_AUDIO_ANALYSIS,
    });
    if (placed === withAsset) return;
    history.run(`Place ${asset.name}`, placed);
    store.refreshAudioGrids();
  }, [store, boot.session, history]);

  const addNewParticleLayer = useCallback(() => {
    const current = boot.session.current();
    if (!current) return;
    const comp = primaryComposition(current);
    const existing = comp?.layers.length ?? 0;
    let next: ProjectDocument = addLayer(current, {
      ids,
      name: `Particles ${String(existing + 1)}`,
      kind: 'particle',
      transform: {
        x: Math.round((comp?.settings.width ?? 1920) / 2),
        y: Math.round((comp?.settings.height ?? 1080) * 0.8),
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        opacity: 1,
      },
    });
    const createdId = primaryComposition(next)?.layers.at(-1)?.id;
    if (createdId) {
      /**
       * A seed **and** a starting burst.
       *
       * `DEFAULT_EMITTER` is rate-driven with `burst: 0`, which is the honest physics default
       * — but at frame 0 a rate-driven emitter has not accumulated anything yet, so a brand-new
       * layer would draw an empty frame and read as broken. The layer an author creates starts
       * mid-plume: forty particles already in flight, so the first frame shows the effect they
       * asked for and the rate carries it forward.
       */
      next = stage4Commands.createParticleLayer(next, createdId, {
        emitter: { ...DEFAULT_EMITTER, burst: 40, seed: Math.floor(Math.random() * 1_000_000) },
        simulation: DEFAULT_SIMULATION,
      });
    }
    history.run('Add Particle Layer', next);
    if (createdId) dispatch({ type: 'selectLayer', layerId: createdId });
  }, [history, dispatch]);

  /**
   * The real layer constructors, for the Layers panel's add menu.
   *
   * Each entry calls the same callback the rest of the app calls, so the menu is
   * a second *entry point* to existing capability rather than a parallel
   * implementation. Nothing here invents a layer kind the document cannot hold.
   */
  const addLayerMenuItems = useMemo(
    () => [
      { id: 'rect', label: 'Rectangle', onSelect: () => { addNewShape('rect'); } },
      { id: 'ellipse', label: 'Ellipse', onSelect: () => { addNewShape('ellipse'); } },
      { id: 'text', label: 'Text', onSelect: () => { addNewTextLayer(); } },
      { id: 'particle', label: 'Particle system', onSelect: () => { addNewParticleLayer(); } },
      { id: 'scene3d', label: '3D scene', onSelect: () => { addNew3dLayer(); } },
    ],
    [addNewShape, addNewTextLayer, addNewParticleLayer, addNew3dLayer],
  );

  /**
   * Import a font file and select it on the selected text layer.
   *
   * Importing without selecting would leave the user with a new face in a dropdown and no
   * visible change — the classic "did that work?" moment.
   */
  const importFont = useCallback(
    (file: File) => {
      void (async () => {
        const descriptor = await fonts.importFile(file);
        if (!descriptor) return;
        const current = boot.session.current();
        if (current && selectedLayer?.kind === 'text') {
          history.run(`Use ${descriptor.family}`, stage4Commands.setLayerText(current, selectedLayer.id, { fontId: descriptor.id }));
        }
      })();
    },
    [fonts, history, selectedLayer, boot.session],
  );

  /** Toggle a layer's document visibility as one undoable command. */
  /**
   * Commit a completed viewport transform gesture.
   *
   * Called once per drag with the total delta. Writes through `patchLayer`, so
   * the viewport edits the same `Transform2D` the Inspector shows and the same
   * document the renderer reads. A layer that is keyed at the current frame gets
   * its key updated instead, so dragging a gizmo while parked on a keyframe
   * edits the animation rather than silently changing the static underneath it.
   */
  /**
   * Commit one gizmo gesture.
   *
   * A gizmo drag is a delta **from what the user can see**, which on an animated
   * property is the resolved value at the playhead, not the authored static. So
   * the gesture is written the same way the Inspector writes an edit:
   *
   *  - an animated property gets a key at the playhead holding the dragged value,
   *    because the delta is relative to the curve and cannot be folded into a
   *    static without moving the whole animation;
   *  - an unanimated property has its static moved by the delta, exactly as
   *    before.
   *
   * Either way it is one command and one undo entry for the whole gesture, which
   * is what makes `Ctrl+Z` after a drag restore the pre-drag reading.
   */
  const commitTransform = useCallback(
    (delta: { x: number; y: number; scaleX: number; scaleY: number; rotationDeg: number; pivot?: { x: number; y: number } }) => {
      if (!document || !composition || !selectedLayerId) return;
      const layer = composition.layers.find((l) => l.id === selectedLayerId);
      if (!layer) return;
      if (layer.locked) return; // Locked layers are not transformable.

      /**
       * Scale and rotate pivot about the selection's centre — what the gizmo measured and what
       * its ghost showed — for every layer kind (R2.3). Without a parent the layer's transform is
       * in composition space, so the compensation is exact; a parented layer (no UI creates one
       * yet, GAP-01) keeps the plain factors.
       */
      const placeFrom = (current: { x: number; y: number; scaleX: number; scaleY: number; rotationDeg: number }) =>
        delta.pivot && !layer.parentId
          ? applyDeltaAboutPivot(current, delta, delta.pivot)
          : {
              x: current.x + delta.x,
              y: current.y + delta.y,
              scaleX: current.scaleX * delta.scaleX,
              scaleY: current.scaleY * delta.scaleY,
              rotationDeg: current.rotationDeg + delta.rotationDeg,
            };

      const fields: { property: AnimatableProperty; factor: number }[] = [
        { property: 'transform.x', factor: delta.x },
        { property: 'transform.y', factor: delta.y },
        { property: 'transform.scaleX', factor: delta.scaleX },
        { property: 'transform.scaleY', factor: delta.scaleY },
        { property: 'transform.rotationDeg', factor: delta.rotationDeg },
      ];
      // Only **this** layer's tracks decide keying (BUG-16).
      const animated = animatedPropertiesOf(composition.tracks, selectedLayerId);
      const isAnimated = fields.some((f) => animated.has(f.property));

      if (isAnimated) {
        const tracks = new Map<string, import('@mf/anim').Track>();
        for (const t of composition.tracks) {
          if (!(ANIMATABLE_PROPERTIES as readonly string[]).includes(t.property)) continue;
          tracks.set(`${t.layerId}::${t.property}`, {
            layerId: t.layerId,
            property: t.property as AnimatableProperty,
            keys: t.keys,
          });
        }
        const resolved = resolveTransform(selectedLayerId, layer.transform, tracks, playheadFrame);
        const placed = placeFrom(resolved);
        let next = document;
        for (const { property } of fields) {
          const field = property.split('.')[1] as keyof typeof placed;
          const value = placed[field];
          const keyedHere = composition.tracks
            .find((t) => t.layerId === selectedLayerId && t.property === property)
            ?.keys.some((k) => k.frame === playheadFrame) ?? false;
          next = keyedHere
            ? animCommands.editKeyValue(next, selectedLayerId, property, playheadFrame, value)
            : animCommands.setKey(next, selectedLayerId, property, {
                frame: playheadFrame,
                value,
                interpolation: 'linear',
              });
        }
        history.run(`Transform ${layer.name}`, next);
        return;
      }

      const t = layer.transform;
      const next = { ...t, ...placeFrom(t) };
      history.run(`Transform ${layer.name}`, documentCommands.patchLayer(document, selectedLayerId, { transform: next }));
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /**
   * Write a transform property.
   *
   * If the property is keyed at the current frame, update that key. Otherwise set
   * the static value. Either way it is one command and one undo entry.
   */
  const setPropertyValue = useCallback(
    (property: AnimatableProperty, value: number) => {
      if (!document || !composition || !selectedLayerId) return;
      const layer = composition.layers.find((l) => l.id === selectedLayerId);
      if (!layer) return;
      const field = property.split('.')[1] as keyof typeof layer.transform;
      const track = composition.tracks.find((t) => t.layerId === selectedLayerId && t.property === property);
      const keyedHere = track?.keys.some((k) => k.frame === playheadFrame) ?? false;

      if (keyedHere) {
        // The edit belongs to the key, and the key records the static it is
        // masking so deleting the key restores the authored value. Writing into
        // the static here would move the curve everywhere the key does not cover.
        history.run(
          `Set ${property} key`,
          animCommands.editKeyValue(document, selectedLayerId, property, playheadFrame, value),
        );
        return;
      }
      if (track) {
        // The property is animated but has no key here. Writing the static would
        // be invisible: the track overrides it on every frame it covers, so the
        // field would accept the number and show the old value straight back.
        // The honest reading of "set this value at this frame on an animated
        // property" is a key at this frame — the same thing the keying button
        // would do — so that is what happens, in one undoable entry.
        history.run(
          `Key ${property} at ${String(playheadFrame)}`,
          animCommands.setKey(document, selectedLayerId, property, {
            frame: playheadFrame,
            value,
            interpolation: 'linear',
          }),
        );
        return;
      }
      history.run(`Set ${property}`, documentCommands.patchLayer(document, selectedLayerId, {
        transform: { ...layer.transform, [field]: value },
      }));
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /**
   * Live preview during a `NumberField` scrub, with one undo entry for the whole drag.
   *
   * `NumberField` calls this on every pointer move and `setPropertyValue` once on release. Writing
   * the intermediate values into history would produce a hundred entries per drag; writing nothing
   * would show the user a number that does not move the artwork. The document history already models
   * exactly this distinction as a gesture, so the scrub opens one, updates it, and the commit closes
   * it — the same mechanism the graph editor uses for a node drag.
   *
   * A scrub on an *animated* property at a keyed frame must not touch the static, so the preview
   * routes through the same command the commit does and simply does not open a history entry while
   * the pointer is down.
   */
  const scrubPropertyValue = useCallback(
    (property: AnimatableProperty, value: number) => {
      if (!document || !composition || !selectedLayerId) return;
      const layer = composition.layers.find((l) => l.id === selectedLayerId);
      if (!layer) return;
      const field = property.split('.')[1] as keyof typeof layer.transform;
      const track = composition.tracks.find((t) => t.layerId === selectedLayerId && t.property === property);
      const keyedHere = track?.keys.some((k) => k.frame === playheadFrame) ?? false;
      const next = keyedHere
        ? animCommands.editKeyValue(document, selectedLayerId, property, playheadFrame, value)
        : track
          ? animCommands.setKey(document, selectedLayerId, property, {
              frame: playheadFrame,
              value,
              interpolation: 'linear',
            })
          : documentCommands.patchLayer(document, selectedLayerId, {
              transform: { ...layer.transform, [field]: value },
            });
      history.duringGesture(next);
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /** Open and close the gesture around a scrub. One undo entry per completed drag. */
  const beginPropertyScrub = useCallback(() => {
    if (document) history.beginGesture('Scrub property', document);
  }, [document, history]);
  const endPropertyScrub = useCallback(() => {
    const current = boot.session.current();
    if (current) history.endGesture(current);
  }, [history, boot]);


  /**
   * Key or un-key a transform property at the shared playhead.
   *
   * One command, one undo entry. The value written is the property's *resolved*
   * value at this frame, so keying an already-animated property captures what the
   * user can actually see rather than the authored static underneath it.
   */
  const toggleKeyframe = useCallback(
    (property: AnimatableProperty, exists: boolean) => {
      if (!document || !composition || !selectedLayerId) return;
      const layer = composition.layers.find((l) => l.id === selectedLayerId);
      if (!layer) return;
      const frame = playheadFrame;

      if (exists) {
        history.run(`Remove ${property} key`, animCommands.removeKey(document, selectedLayerId, property, frame));
        return;
      }

      const tracks = new Map<string, import('@mf/anim').Track>();
      for (const t of composition.tracks) {
        if (!(ANIMATABLE_PROPERTIES as readonly string[]).includes(t.property)) continue;
        tracks.set(`${t.layerId}::${t.property}`, {
          layerId: t.layerId,
          property: t.property as AnimatableProperty,
          keys: t.keys,
        });
      }
      const resolved = resolveTransform(selectedLayerId, layer.transform, tracks, frame);
      const field = property.split('.')[1] as keyof typeof resolved;
      const value = resolved[field];

      history.run(
        `Set ${property} key`,
        animCommands.setKey(document, selectedLayerId, property, {
          frame,
          value,
          interpolation: 'linear',
        }),
      );
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  const toggleLayerVisibility = useCallback(
    (id: string) => {
      const current = boot.session.current();
      if (!current) return;
      const layer = layerById(current, id);
      if (!layer) return;
      history.run(
        layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`,
        documentCommands.toggleLayerVisibility(current, id),
      );
    },
    [boot.session, history],
  );

  /**
   * The inspector's sections for the current selection.
   *
   * ## The ordering rule
   *
   * Property editing comes first because it is what a user does most; the type-specific editor
   * comes second because it is what they came to this layer *for*; the project-level audio tool
   * comes last because it is shared by every layer and is rarely the reason a layer was selected.
   *
   * ## The availability rule
   *
   * A layer's own editor appears only for its own kind. Selecting a shape does not put a text
   * editor in the dock — that was the defect being fixed, and re-adding it in a collapsed tray
   * would only move the scrolling. `availabilityFor` is the single place this is decided, and it
   * is unit-tested rather than inferred from what happens to render.
   *
   * ## Memoisation
   *
   * The array is rebuilt only when the inputs that actually change its contents change. A new
   * array identity on every render would collapse and re-expand every section on each keystroke,
   * because the disclosure state is keyed by section id inside a freshly-built list.
   */
  const inspectorSections = useMemo<InspectorSection[]>(() => {
    const available = availabilityFor(selectedLayer?.kind ?? null);
    const out: InspectorSection[] = [];

    out.push({
      id: 'properties',
      title: selectedLayer ? 'Transform' : 'Composition',
      defaultOpen: true,
      content: (
        <>
        <InspectorPanel
          project={document}
          composition={composition}
          selectedLayerId={selectedLayerId}
          frame={playheadFrame}
          onToggleKey={toggleKeyframe}
          onSetProperty={setPropertyValue}
          onScrubProperty={scrubPropertyValue}
          onBeginScrub={beginPropertyScrub}
          onEndScrub={endPropertyScrub}
          layerGraph={selectedGraph ? { id: selectedGraph.id, name: selectedGraph.name, nodes: selectedGraph.nodes.length } : null}
          skipReason={skipReasonFor(previewSkips, selectedLayerId)}
          onCreateGraph={() => { runCommand('graph.createForLayer'); }}
          onDetachGraph={() => { runCommand('graph.detachFromLayer'); }}
          chrome="bare"
        />
        <DepthPlacementPanel composition={composition} layer={selectedLayer} onCommand={(label, apply) => { if (document) history.run(label, apply(document)); }} />
        </>
      ),
    });

    if (available.shape) {
      out.push({
        id: 'shape',
        title: selectedLayer?.kind === 'shape' ? 'Shape' : 'Effects and masks',
        defaultOpen: selectedLayer?.kind === 'shape' || selectedLayer?.kind === 'solid',
        content: (
          <Stage4Panel
            document={document}
            layer={selectedLayer}
            frame={playheadFrame}
            onCreateShapeLayer={addNewShape}
            onCommand={(label, fn) => {
              if (document) history.run(label, fn(document));
            }}
            chrome="bare"
          />
        ),
      });
    }

    if (available.text) {
      out.push({
        id: 'text',
        title: 'Typography',
        defaultOpen: true,
        content: (
          <TextPanel
            document={document}
            layer={selectedLayer}
            frame={playheadFrame}
            fontLibrary={fonts}
            onCreateTextLayer={addNewTextLayer}
            onImportFont={importFont}
            onCommand={(label, fn) => {
              if (document) history.run(label, fn(document));
            }}
            chrome="bare"
          />
        ),
      });
    }

    if (available.particles) {
      out.push({
        id: 'particles',
        title: 'Particles',
        defaultOpen: true,
        content: (
          <ParticlePanel
            document={document}
            layer={selectedLayer}
            frame={playheadFrame}
            drawBudget={
              selectedLayer?.particle
                ? particleBudget(isPlaying ? 'draft' : 'preview', selectedLayer.particle.emitter.capacity)
                : undefined
            }
            evaluationMode={isPlaying ? 'draft' : 'preview'}
            onCreateParticleLayer={addNewParticleLayer}
            onCommand={(label, fn) => {
              if (document) history.run(label, fn(document));
            }}
            chrome="bare"
          />
        ),
      });
    }

    if (available.scene3d) {
      out.push({
        id: 'scene3d',
        title: '3-D scene',
        defaultOpen: true,
        content: (
          <Scene3DPanel
            document={document}
            layer={selectedLayer}
            ids={ids}
            onCreate3dLayer={addNew3dLayer}
            viewportOpen={threeViewOpen}
            onToggleViewport={() => { setThreeViewOpen((open) => !open); }}
            onCommand={(label, fn) => {
              if (document) history.run(label, fn(document));
            }}
            chrome="bare"
          />
        ),
      });
    }

    /**
     * Audio is composition-level, so it is offered for every selection.
     *
     * `LayerKind` has no `audio` member and `doc.audio` holds the clips, so gating this behind "an
     * audio layer is selected" would hide the only way to import audio. It sits last because it is
     * the least common reason for selecting a layer, and it is collapsed by default when the
     * selection is not audio-related, so it cannot push a layer's own controls off-screen.
     */
    out.push({
      id: 'audio',
      title: 'Audio',
      meta: document?.audio ? `${String(document.audio.clips.length)} clip${document.audio.clips.length === 1 ? '' : 's'}` : undefined,
      defaultOpen: false,
      content: (
        <AudioPanel
          document={document}
          layer={selectedLayer}
          frame={playheadFrame}
          grids={store.audioGrids}
          assets={document?.assets ?? []}
          busy={store.audioBusy}
          onImportAudio={(file) => { void importAudioAndPlace(file); }}
          onCreateTestSignal={(kind) => { void createTestSignal(kind); }}
          onCommand={(label, fn) => {
            if (document) history.run(label, fn(document));
          }}
          onRequestGridRefresh={() => { store.refreshAudioGrids(); }}
          onLoadDemo={loadDemo}
          chrome="bare"
        />
      ),
    });

    return out;
  }, [
    selectedLayer, selectedLayerId, document, composition, playheadFrame,
    toggleKeyframe, setPropertyValue, selectedGraph, runCommand, addNewShape,
    addNewTextLayer, fonts, importFont, addNewParticleLayer, isPlaying,
    addNew3dLayer, threeViewOpen, ids, store.audioGrids, store.audioBusy,
    store.refreshAudioGrids, importAudioAndPlace, createTestSignal, loadDemo,
  ]);

  /**
   * The project scope: what is true of the document rather than of the selection.
   *
   * Deliberately small. Environment diagnostics already live in the left dock's Appearance panel,
   * where they describe the *machine*; duplicating them here would give the same facts two homes
   * and the user two places to look. What belongs here is the audio tool and the demos, because
   * both act on the composition and neither is a property of whichever layer happens to be
   * selected — which is exactly why the old stacked column could never place them sensibly.
   *
   * The `Audio` section is also present in the selection scope (collapsed), so a user who works on
   * audio does not have to switch scope to reach it; see the note there for why audio is not
   * gated behind a layer kind that does not exist.
   */
  const projectInspectorSections = useMemo<InspectorSection[]>(
    () => [
      {
        id: 'composition',
        title: 'Composition',
        defaultOpen: true,
        content: (
          <InspectorPanel
            project={document}
            composition={composition}
            selectedLayerId={null}
            frame={playheadFrame}
            onToggleKey={toggleKeyframe}
            onSetProperty={setPropertyValue}
            layerGraph={null}
            chrome="bare"
          />
        ),
      },
      {
        id: 'audio',
        title: 'Audio',
        defaultOpen: true,
        content: (
          <AudioPanel
            document={document}
            layer={selectedLayer}
            frame={playheadFrame}
            grids={store.audioGrids}
            assets={document?.assets ?? []}
            busy={store.audioBusy}
            onImportAudio={(file) => { void importAudioAndPlace(file); }}
            onCreateTestSignal={(kind) => { void createTestSignal(kind); }}
            onCommand={(label, fn) => {
              if (document) history.run(label, fn(document));
            }}
            onRequestGridRefresh={() => { store.refreshAudioGrids(); }}
            onLoadDemo={loadDemo}
            chrome="bare"
          />
        ),
      },
    ],
    [
      document, composition, playheadFrame, toggleKeyframe, setPropertyValue,
      selectedLayer, store.audioGrids, store.audioBusy, store.refreshAudioGrids,
      importAudioAndPlace, createTestSignal, loadDemo,
    ],
  );

  return (
  /*
    Each dock carries `data-dock`, which is read by exactly one thing: the focus-order test.

    §3.12 of the audit was that tab order crossed the docks in an order that did not match the screen.
    The fix was to lay the grid tracks out in visual order — rail, left, centre, **bottom**, right —
    and let the DOM follow, since document order *is* tab order for elements without a positive
    `tabindex`. That is a property of the whole layout, not of any one component, so it needs a test
    that reads the assembled page; these attributes are how that test finds the boundaries without
    depending on CSS class names that are hashed at build time.
  */
    <div className={workspace['shell']}>
      <a className="mf-skip-link" href="#mf-main">Skip to main content</a>

      <TopBar
        projectName={document?.name ?? null}
        dirty={dirty}
        hasProject={document !== null}
        saveState={saveState}
        compositionMeta={compositionMeta}
        theme={theme}
        onCommand={runCommand}
      />

      <div
        className={workspace['body']}
        data-left={layout.leftOpen ? 'open' : 'collapsed'}
        data-right={layout.rightOpen ? 'open' : 'collapsed'}
        data-bottom={layout.bottomOpen ? 'open' : 'collapsed'}
        style={{
          // Widths and heights are driven from the persisted layout rather than from CSS defaults,
          // so a dragged dock survives a reload. The CSS file keeps the same custom properties as
          // fallbacks for the first paint before the hook has read storage.
          ['--left-w' as string]: `${String(layout.leftWidth)}px`,
          ['--right-w' as string]: `${String(layout.rightWidth)}px`,
          ['--bottom-h' as string]: `${String(layout.bottomHeight)}px`,
        }}
      >
        <div className={workspace['railArea']} data-dock="rail">
          <ToolRail
            active={activePanel}
            onSelect={(panel) => {
              setActivePanel(panel);
              // Below the breakpoint the left dock is a drawer, so choosing a panel must reveal it.
              // Without this the rail is a row of buttons that appear to do nothing — the exact
              // defect the old `display: none` dock created.
              if (workspaceLayout.compact) workspaceLayout.openDrawer('left');
            }}
            footer={
              /*
                At compact widths the inspector is a drawer, so it needs an on-screen opener. At
                desktop widths it is already visible and this control would be a no-op, so it is
                not rendered at all rather than rendered disabled.
              */
              workspaceLayout.compact ? (
                <IconButton
                  label={layout.rightOpen ? 'Hide inspector' : 'Show inspector'}
                  pressed={layout.rightOpen}
                  onClick={() => { workspaceLayout.openDrawer('right'); }}
                >
                  <Icon.PanelRight />
                </IconButton>
              ) : null
            }
          />
        </div>

        {/*
          Drawer scrim. Pointer-only dismissal plus Escape: a scrim that can only be clicked traps
          a keyboard user inside the drawer, and one that swallows Escape without closing is worse
          than no scrim at all.
        */}
        {workspaceLayout.compact && (layout.leftOpen || layout.rightOpen) ? (
          <button
            type="button"
            className={workspace['drawerScrim']}
            aria-label="Close panel"
            data-testid="drawer-scrim"
            onClick={workspaceLayout.closeDrawers}
          />
        ) : null}

        <div className={workspace['leftArea']} data-open={layout.leftOpen} data-dock="left">
          {layout.leftOpen && (
            <ErrorBoundary fallbackTitle="Left panel failed">
              {activePanel === 'project' && (
                <ProjectPanel
                  projects={store.projects}
                  loading={store.projectsLoading}
                  currentId={document?.id ?? null}
                  onOpen={(id) => { void store.openProject(id); }}
                  onNew={() => { runCommand('project.new'); }}
                  onOpenSample={openSampleProject}
                  onDuplicate={(id, name) => { void store.duplicateProject(id, name); }}
                  onDelete={(id) => { void store.deleteProject(id); }}
                  onExport={() => { void store.exportProject(); }}
                  onImport={(file) => { void store.importPackage(file); }}
                />
              )}
              {activePanel === 'media' && (
                <MediaPanel
                  assets={store.assets}
                  storage={boot.storage}
                  autosave={{
                    enabled: store.snapshot.autosave.enabled,
                    lastAt: store.snapshot.autosave.lastAt,
                  }}
                  recovery={store.snapshot.recovery}
                  videoSummary={media.summary}
                  onImportAsset={(file) => { void store.importImage(file); }}
                  onPlaceAsset={(asset) => { runCommand('media.placeAsset', { assetId: asset.id }); }}
                  onAcceptRecovery={store.acceptRecovery}
                  onDeclineRecovery={() => { void store.declineRecovery(); }}
                />
              )}
              {activePanel === 'layers' && (
                <LayersPanel
                  layers={composition?.layers ?? []}
                  selectedId={selectedLayerId}
                  onSelect={(id) => { dispatch({ type: 'selectLayer', layerId: id }); }}
                  onAddLayer={addNewLayer}
                  addLayerItems={addLayerMenuItems}
                  durationFrames={composition?.settings.durationFrames ?? 0}
                  onToggleVisibility={toggleLayerVisibility}
                />
              )}
              {activePanel === 'appearance' && (
                <DiagnosticsPanel
                  rows={[
                    { label: 'Theme', value: theme === 'dark' ? 'Dark' : 'Light' },
                    { label: 'Storage', value: boot.adapter.kind === 'indexeddb' ? 'IndexedDB' : 'Memory', ok: boot.adapter.kind === 'indexeddb' },
                    { label: 'Rendering fallback', value: 'Not shipped (WebGPU required)' },
                    { label: 'WebGPU', value: boot.capabilities.webgpu ? 'API exposed (device checked separately)' : 'Not exposed', ok: boot.capabilities.webgpu },
                    { label: 'Workers', value: boot.capabilities.webWorkers ? 'Available' : 'Missing', ok: boot.capabilities.webWorkers },
                    { label: 'Offscreen', value: boot.capabilities.offscreenCanvas ? 'Available' : 'Missing', ok: boot.capabilities.offscreenCanvas },
                  ]}
                />
              )}
              {activePanel === 'export' && (
                /**
                 * In the left dock rather than the inspector stack, because a long export must stay
                 * visible while the user selects another layer — and selecting a layer changes
                 * nothing about the job.
                 */
                <ExportPanel
                  rendererReady={rendererClient !== null && !rendererClient.terminated}
                  capabilities={exporter.capabilities}
                  capabilitiesError={exporter.capabilitiesError}
                  jobs={exporter.jobs}
                  layerName={(id) => composition?.layers.find((l) => l.id === id)?.name}
                  activeJobId={exporter.activeJobId}
                  compositionName={document?.name ?? 'no project'}
                  compositionWidth={composition?.settings.width ?? 0}
                  compositionHeight={composition?.settings.height ?? 0}
                  compositionFrames={composition?.settings.durationFrames ?? 0}
                  fps={
                    composition
                      ? composition.settings.fpsNumerator / composition.settings.fpsDenominator
                      : 0
                  }
                  onEnqueue={(request) => { exporter.enqueue(request); }}
                  onCancel={exporter.cancel}
                  onDownload={exporter.download}
                  onClearFinished={exporter.clearFinished}
                  restoreNotice={exporter.restoreNotice}
                  onDismissRestoreNotice={exporter.dismissRestoreNotice}
                />
              )}
            </ErrorBoundary>
          )}
        </div>

        <main className={workspace['centerArea']} id="mf-main" tabIndex={-1} data-dock="centre">
          <ErrorBoundary fallbackTitle="The composition stage failed">
            {/*
              The 2-D Viewport stays mounted even when the 3-D viewport is showing.

              ## Why this is not a conditional render (defect C-6, root cause)

              `Viewport` **owns the render worker** — `usePreviewLoop` constructs the
              `RendererClient` inside it and disposes it on unmount. Export renders through that
              same worker client (`export-runtime` → `renderer.rasterise`). So the original
              `threeViewOpen ? <Viewport3D/> : <Viewport/>` unmounted the worker the moment the
              3-D panel opened, and every later export failed with

                  render-failed: the renderer is not ready yet; the first preview frame initialises it

              ...or, when the worker survived long enough, hung waiting for pixels that a
              contested device never produced. The panel was never the problem: **the preview
              canvas was the export's renderer**, and swapping the centre stage killed it.

              Keeping it mounted and hidden (`display: none` via the workspace style) means the
              worker lives for the session, which is what export always assumed. The canvas is
              detached from layout, so no pixels are presented and no second live surface is
              shown — the visual behaviour is unchanged.
            */}
            <div
              className={workspace['centerStack']}
              data-testid="center-stack"
              data-mode={threeViewOpen && selectedLayer?.kind === 'scene3d' && document ? '3d' : '2d'}
            >
              {/*
                The 3-D pane takes the stage only when it has something to show; otherwise the
                wrapper is hidden and the 2-D pane fills the area.
              */}
              <div
                className={workspace['centerPane']}
                hidden={!(threeViewOpen && selectedLayer?.kind === 'scene3d' && document !== null)}
              >
              {threeViewOpen && selectedLayer?.kind === 'scene3d' && document ? (
              <Viewport3D
                document={document}
                layer={selectedLayer}
                run={(label, next) => history.run(label, next)}
                ids={ids}
                selectedObjectId={selectedObjectId}
                onSelectObject={setSelectedObjectId}
                onStatus={(message, tone) => store.notify(tone === 'error' ? 'error' : 'info', message)}
                /**
                 * Stand the panel's GPU device down while a job runs.
                 *
                 * Measured: with this viewport live during an export the PNG came back blank
                 * (1 colour) under a `Done`; with it closed the same export produced the correct
                 * 4-colour frame. The panel is a viewer — it yields.
                 */
                exportBusy={exporter.activeJobId !== null}
              />
              ) : null}
              </div>
              <div
                className={workspace['centerPane']}
                hidden={threeViewOpen && selectedLayer?.kind === 'scene3d' && document !== null}
              >
              <Viewport
                project={document}
                composition={composition}
                hasProject={document !== null}
                frame={playheadFrame}
                selectedLayerId={selectedLayerId}
                onTransformCommit={commitTransform}
                onSkippedLayers={setPreviewSkips}
                onSelectionChange={(id) => {
                  if (id) dispatch({ type: 'selectLayer', layerId: id });
                  else dispatch({ type: 'clearSelection' });
                }}
                onCreateProject={() => { runCommand('project.new'); }}
                /**
                 * The empty-composition guidance in the viewport needs the same two actions the
                 * first-run screen offers, or it is a sentence with no way to act on it — which is
                 * the defect the audit named (§3.10).
                 *
                 * `addNewLayer` is the same function the Layers panel's `Add layer` → `Solid` menu
                 * item calls, so this is one implementation reached from two places — not a second
                 * create path, which is the defect workstream H existed to remove.
                 */
                onAddFirstLayer={addNewLayer}
                onOpenSample={openSampleProject}
                imagePixels={images.pixels}
                bindingValues={bindingValues}
                textUnavailable={fonts.unavailable}
                fontVersion={fonts.version}
                animated={isPlaying}
                /**
                 * 3-D composites into the composition preview (defect C-7, fixed 2026-11-02).
                 *
                 * ## What the old comment here said, and what was wrong with it
                 *
                 * It recorded, correctly, that wiring this made a 3-D **export** produce blank
                 * frames, and it kept the preview disconnected as the lesser evil. The evidence
                 * table it quoted — `connected` → 1 colour, `not connected` → 4 colours — was
                 * accurate. The **explanation** was wrong, and that is what cost two stages.
                 *
                 * The cause was never the preview's existence, or device contention, or the
                 * two-pass evaluation. It was in `@mf/gpu`'s image cache: a cached texture held
                 * one `bindGroup`, created against one pipeline's layout, and the cache key was
                 * `assetId:contentHash` — the same for a `bgra8unorm` canvas draw and an
                 * `rgba8unorm` offscreen draw. Whichever ran second bound the other pipeline's
                 * bind group. WebGPU accepts that submission and writes nothing, so
                 * `exec ok=true draws=1 issues=[]` sat underneath an all-zero frame.
                 *
                 * The fix is one line at the draw site plus a per-format map on the cache entry:
                 * `imageCache.bindGroupForEntry(cached, key, bundle)`. Measured after the fix, on
                 * a freshly built bundle: export-3d `2 passed`, 4 colours, with the preview wired.
                 *
                 * ## The two conditions that are still real
                 *
                 * 1. **The preview owns its own runtime.** `Scene3DRuntime` says so itself:
                 *    callers rendering at different sizes should own separate runtimes. Sharing
                 *    export's meant the two fought over one target cache.
                 * 2. **The preview yields during a job.** Even with separate runtimes, two live
                 *    devices on a software rasteriser starve the export's readback. The callback
                 *    returns an empty result for the duration of a job, and the viewport says the
                 *    3-D layer is paused rather than showing a stale picture.
                 */
                render3d={(nodes) =>
                  exporter.activeJobId !== null
                    ? Promise.resolve({
                        renders: new Map(),
                        renderCount: 0,
                        skipped: nodes.map((node) => ({
                          layerId: node.id,
                          reason: '3-D preview is paused while an export runs',
                        })),
                      })
                    : (scene3dPreviewRef.current ?? createScene3DExportRenderer()).renderNodes(nodes)
                }
                degradedReasons={boot.degradedReasons}
                onRendererReady={setRendererClient}
              />
              </div>
            </div>
          </ErrorBoundary>
        {store.notice && (
          <div role="status" aria-live="polite" className={workspace['notice']} data-tone={store.notice.tone} data-testid="notice">
            <div className={workspace['noticeBody']}>
              <div className={workspace['noticeMessage']}>{store.notice.message}</div>
              {store.notice.detail && (
                <div className={workspace['noticeDetail']}>{store.notice.detail}</div>
              )}
            </div>
            <button
              type="button"
              className={`mf-icon-button ${workspace['noticeDismiss'] ?? ''}`}
              style={{ pointerEvents: 'auto' }}
              aria-label="Dismiss notification"
              onClick={store.dismissNotice}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.4" fill="none" /></svg>
            </button>
          </div>
        )}
        </main>

        {layout.rightOpen && (
          <div className={workspace['rightSplit']}>
            <Splitter
              orientation="vertical"
              value={layout.rightWidth}
              min={RIGHT_MIN}
              max={workspaceLayout.bounds.rightMax}
              onChange={workspaceLayout.setRightWidth}
              invert
              label="Resize the property dock"
              testId="splitter-right"
            />
          </div>
        )}

        {layout.bottomOpen && (
          <div className={workspace['bottomSplit']}>
            <Splitter
              orientation="horizontal"
              value={layout.bottomHeight}
              min={BOTTOM_MIN}
              max={workspaceLayout.bounds.bottomMax}
              onChange={workspaceLayout.setBottomHeight}
              invert
              label="Resize timeline and graph dock"
              testId="splitter-bottom"
            />
          </div>
        )}

        {layout.leftOpen && (
          <div className={workspace['leftSplit']}>
            <Splitter
              orientation="vertical"
              value={layout.leftWidth}
              min={LEFT_MIN}
              max={workspaceLayout.bounds.leftMax}
              onChange={workspaceLayout.setLeftWidth}
              label="Resize left dock"
              testId="splitter-left"
            />
          </div>
        )}

        <div className={workspace['bottomArea']} data-dock="bottom">
          {layout.bottomOpen && (
            <ErrorBoundary fallbackTitle="Timeline failed">
              <div
                className={workspace['bottomStack']}
                data-graph={showGraph ? 'open' : 'closed'}
                style={{
                  ['--graph-h' as string]: `${String(layout.graphHeight)}px`,
                  ['--bottom-h' as string]: `${String(layout.bottomHeight)}px`,
                }}
              >
                <TimelineEditor
                  document={document}
                  composition={composition}
                  onCommand={(label, fn) => {
                    // Resolve against the live document, then commit one entry.
                    if (document) history.run(label, fn(document));
                  }}
                  onNotice={(message) => { store.notify('warning', message); }}
                />
                {showGraph && (
                  <div className={workspace['graphSplit']}>
                    <Splitter
                      orientation="horizontal"
                      value={layout.graphHeight}
                      min={GRAPH_MIN}
                      max={GRAPH_MAX}
                      onChange={workspaceLayout.setGraphHeight}
                      invert
                      label="Resize graph panel"
                      testId="splitter-graph"
                    />
                  </div>
                )}
                {showGraph && selectedGraph && (
                  <ErrorBoundary fallbackTitle="Graph editor failed">
                    <NodeGraphEditor
                      graph={selectedGraph}
                      onEdit={(label, transform) => {
                        /**
                         * One graph transform → one undo entry. The transform runs
                         * against the *live* document, not the one captured when the
                         * panel rendered, so an edit made while a save was in flight
                         * still applies to the current state.
                         */
                        const current = getCurrentDoc();
                        if (!current || !selectedGraph) return;
                        const live = graphForLayer(current, selectedLayerId);
                        if (!live) return;
                        const next = transform(live);
                        if (next === live) return;
                        history.run(label, replaceGraph(current, next));
                      }}
                      onTransaction={{
                        begin: (label) => {
                          const current = getCurrentDoc();
                          if (current) history.beginGesture(label, current);
                        },
                        end: () => {
                          const current = getCurrentDoc();
                          if (current) history.endGesture(current);
                        },
                      }}
                    />
                  </ErrorBoundary>
                )}
                {showGraph && !selectedGraph && (
                  <GraphEditor
                    composition={composition}
                    onCommand={(label, fn) => {
                      if (document) history.run(label, fn(document));
                    }}
                    onKeyPosition={keySelectedPosition}
                    onNotice={(message) => { store.notify('warning', message); }}
                  />
                )}
              </div>
            </ErrorBoundary>
          )}
        </div>
        <div className={workspace['rightArea']} data-open={layout.rightOpen} data-dock="right">
          {layout.rightOpen && (
            <ErrorBoundary fallbackTitle="Inspector failed">
              <InspectorShell
                selectionKind={selectedLayer?.kind ?? null}
                selectionLabel={selectedLayer?.name ?? (composition ? composition.name : 'No document')}
                selectionKindLabel={selectedLayer ? KIND_LABEL[selectedLayer.kind] : (composition ? 'Composition' : 'Nothing open')}
                sections={inspectorSections}
                projectSections={projectInspectorSections}
              />
            </ErrorBoundary>
          )}
        </div>

      </div>

      {boot.writeGuard && <ProjectConflictNotice guard={boot.writeGuard} projectId={document?.id ?? null} />}
      <StatusBar
        message={statusMessage}
        dirty={dirty}
        storageKind={boot.adapter.kind === 'indexeddb' ? 'IndexedDB' : 'Memory'}
        frame={playheadFrame}
        duration={duration}
        zoom={viewportZoom}
        theme={theme}
      />

      <Dialog
        open={dialog === 'open'}
        title="Open Project"
        onClose={() => { setDialog(null); }}
        footer={<Button onClick={() => { setDialog(null); }}>Cancel</Button>}
      >
        {store.projects.length === 0 ? (
          <p>No saved projects yet. Create one and save it to see it listed here.</p>
        ) : (
          <ul style={{ display: 'flex', flexDirection: 'column', gap: 'var(--mf-space-1)' }} role="listbox" aria-label="Open a project">
            {store.projects.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={p.id === document?.id}
                  className="mf-menu-item"
                  onClick={() => { setDialog(null); void store.openProject(p.id); }}
                >
                  <span>{p.name}</span>
                  <span className="mf-menu-shortcut">{Math.max(1, Math.round(p.sizeBytes / 1024))} KB</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      <RenameDialog
        open={dialog === 'rename'}
        initialName={document?.name ?? ''}
        onCancel={() => { setDialog(null); }}
        onConfirm={(name) => { store.renameProject(name); setDialog(null); }}
      />
      <ShortcutsDialog open={dialog === 'shortcuts'} onClose={() => { setDialog(null); }} />
      <AboutDialog open={dialog === 'about'} onClose={() => { setDialog(null); }} version="0.1.0-stage1" />

    </div>
  );
}
