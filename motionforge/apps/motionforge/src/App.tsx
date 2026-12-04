import { skipNoticeFor, type SkipEntry } from './features/workspace/skip-presentation.js';
import { ProjectConflictNotice } from './features/workspace/ProjectConflictNotice.js';
import { DepthPlacementPanel } from './features/workspace/DepthPlacementPanel.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_AUDIO_ANALYSIS, type NodeGraph, type ProjectDocument } from '@mf/doc';
import * as layerCommands from './commands/layerCommands.js';
import { addModelObject, setSceneEnvironmentAsset, type Scene3DTargetRef } from './commands/scene3dCommands.js';
import { keyAnimatedChanges, layerAtFrame, propertyCommands, propertyGroups, propertyIsAnimated, propertyValueAt } from './commands/propertyCommands.js';
import { PropertyTree } from './features/workspace/PropertyTree.js';
import { LayerTimingFields } from './features/workspace/LayerTimingFields.js';
import * as layerTimeCommands from './commands/layerTimeCommands.js';
import * as parentCommands from './commands/parentCommands.js';
import * as compositionCommands from './commands/compositionCommands.js';
import { CompositionBar, CompositionSettingsDialog } from './features/workspace/CompositionBar.js';
import { documentColourToHex, hexToDocumentColour } from './app/colour-hex.js';
import type { CreatedLayer, ShapeKind, TransformDelta } from './commands/layerCommands.js';
import { resolveActiveComposition, useActiveCompositionId } from './app/active-composition.js';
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
import { EffectsPanel } from './features/workspace/EffectsPanel.js';
import { Scene3DPanel } from './features/workspace/Scene3DPanel.js';
import { effectCommands } from './commands/effectCommands.js';
import { setLayerMatte } from './commands/matteCommands.js';
import { graphParamValueAt, hasGraphParamKeyAt, isGraphParamAnimated, setGraphParamKey, toggleGraphParamAnimation } from './commands/graphParamCommands.js';
import { useCoordination, useCoordinationStore, useDispatch } from './app/coordination/store.js';
import { createAudioPlayback } from './platform/audio-playback.js';
import { compositionAudio, ownClips } from './app/composition-audio.js';
import * as exportPresetCommands from './commands/exportPresetCommands.js';
import { activeLayerId, selectedLayerIds as selectedLayerIdsSelector } from './app/coordination/selectors.js';
import { propertiesOf, type AnimatableProperty } from '@mf/anim';
import { TimelineEditor } from './features/timeline/TimelineEditor.js';
import { GraphEditor } from './features/graph/GraphEditor.js';
import { NodeGraphEditor, type GraphCanvasView, type GraphParamAnimation } from './features/graph/NodeGraphEditor.js';
import { createElementId } from './features/graph/ids.js';
import { attachGraph, canHostGraph, detachGraph, findLayer, graphForLayer, replaceGraph, withGraphOutputView } from './features/graph/document-graphs.js';
import { Viewport } from './features/workspace/Viewport.js';
import { Viewport3D } from './features/viewport3d/Viewport3D.js';
import { StatusBar } from './features/workspace/StatusBar.js';
import { RenameDialog, ShortcutsDialog, AboutDialog, CommandPalette } from './features/workspace/Dialogs.js';
import { useShortcuts } from './commands/useShortcuts.js';
import type { AppCommandId } from './commands/registry.js';
import { useDocumentHistory } from './commands/useDocumentHistory.js';
import { placeImageLayer } from './commands/documentCommands.js';
import { useDecodedImages } from './app/useDecodedImages.js';
import { useDecodedEnvironments, useDecodedModels } from './app/useDecodedModels.js';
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
import { APP_CONFIG } from './app/config.js';
import workspace from './features/workspace/Workspace.module.css';

const ids = createIdSource();

export interface AppProps {
  readonly boot: BootContext;
  readonly theme: ThemeName;
  readonly onThemeChange: (theme: ThemeName) => void;
}

/** "1 clip", "3 clips": the Audio section's count. */
function audioClipCount(n: number): string {
  return `${String(n)} clip${n === 1 ? '' : 's'}`;
}

export function App({ boot, theme, onThemeChange }: AppProps) {
  const store = useAppStore(boot);
  const document = useSessionDocument(store);
  const dirty = useIsDirty(store);
  const media = useMediaCapability();
  const images = useDecodedImages(boot.adapter, boot.byteStore);
  /** Parsed 3D models (R6.5): one map for the 3D viewport, the composition preview and export. */
  const models = useDecodedModels(boot.byteStore);
  /** Decoded HDR environment maps (R6.7), held and shared exactly as models are. */
  const environments = useDecodedEnvironments(boot.byteStore);

  /**
   * Decode whatever the open project references.
   *
   * Keyed on the id list rather than the document object: the document is replaced on
   * every keystroke, and decoding is only needed when the *set of referenced assets*
   * changes.
   */
  const referencedAssets = useMemo(
    // Models are parsed, and environment maps decoded as HDR, not as images (R6.5, R6.7); each has
    // its own cache below.
    () => (document?.assets ?? []).filter((asset) => asset.kind !== 'model' && asset.kind !== 'environment').map((asset) => asset.id).sort().join(','),
    [document?.assets],
  );
  const referencedModels = useMemo(
    () => (document?.assets ?? []).filter((asset) => asset.kind === 'model').map((asset) => ({ id: asset.id, name: asset.name })),
    [document?.assets],
  );
  const loadModels = models.load;
  useEffect(() => {
    if (referencedModels.length > 0) void loadModels(referencedModels);
  }, [referencedModels, loadModels]);
  /** Problems parsing a model are said once each, as they are found, rather than silently drawing nothing. */
  const reportedModelProblems = useRef(new Set<string>());
  const notifyModelProblem = store.notify;
  useEffect(() => {
    for (const [id, message] of Object.entries(models.problems)) {
      if (reportedModelProblems.current.has(id)) continue;
      reportedModelProblems.current.add(id);
      notifyModelProblem('error', 'A 3D model could not be loaded.', message);
    }
  }, [models.problems, notifyModelProblem]);
  const modelLibrary = useMemo(() => store.assets.filter((asset) => asset.kind === 'model'), [store.assets]);
  const imageLibrary = useMemo(() => store.assets.filter((asset) => asset.kind === 'image'), [store.assets]);
  const referencedEnvironments = useMemo(
    () => (document?.assets ?? []).filter((asset) => asset.kind === 'environment').map((asset) => ({ id: asset.id, name: asset.name })),
    [document?.assets],
  );
  const loadEnvironments = environments.load;
  useEffect(() => {
    if (referencedEnvironments.length > 0) void loadEnvironments(referencedEnvironments);
  }, [referencedEnvironments, loadEnvironments]);
  const reportedEnvironmentProblems = useRef(new Set<string>());
  useEffect(() => {
    for (const [id, message] of Object.entries(environments.problems)) {
      if (reportedEnvironmentProblems.current.has(id)) continue;
      reportedEnvironmentProblems.current.add(id);
      notifyModelProblem('error', 'An environment map could not be loaded.', message);
    }
  }, [environments.problems, notifyModelProblem]);
  const environmentLibrary = useMemo(() => store.assets.filter((asset) => asset.kind === 'environment'), [store.assets]);
  const loadedEnvironmentIds = useMemo(() => new Set(environments.environments.keys()), [environments.environments]);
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

  /**
   * The export queue.
   *
   * A hook rather than a store slice because everything it does is edge-triggered and imperative —
   * probe the encoders, run a serial queue, hand bytes to a download — while the *result* it
   * publishes is a snapshot the panel renders. It writes nothing to the document, so a finished
   * export leaves the undo history and the dirty flag untouched, which is correct: exporting is not
   * an edit.
   */
  const exporter = useExport({
    project: document,
    renderer: rendererClient,
    imagePixels: images.pixels,
    models: models.models,
    environments: environments.environments,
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
  const [dialog, setDialog] = useState<'open' | 'rename' | 'shortcuts' | 'about' | 'composition-settings' | 'palette' | null>(null);
  // Selection is owned by the coordination layer (ADR-0001, E-a). The workspace
  // reads the derived active layer; it never keeps a copy. Two authorities is
  // exactly what made the timeline and the Inspector disagree before this change.
  const selectedLayerId = useCoordination(activeLayerId);
  const selectedLayerIds = useCoordination(selectedLayerIdsSelector);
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
  /** What is selected inside the open 3D scene: objects, lights and cameras (R6.1). */
  const [selection3d, setSelection3d] = useState<readonly Scene3DTargetRef[]>([]);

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

  const activeCompositionId = useActiveCompositionId();
  const composition = useMemo(() => resolveActiveComposition(document, activeCompositionId), [document, activeCompositionId]);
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

  /**
   * Graph parameter keyframing for the open graph (R5.1, R5.5): its host is the selected layer,
   * keys go at the playhead, and each edit is one undo entry run against the live document.
   */
  const graphAnimation = useMemo((): GraphParamAnimation | undefined => {
    if (!document || !selectedGraph || !selectedLayerId) return undefined;
    const host = composition?.layers.find((l) => l.id === selectedLayerId);
    if (!host) return undefined;
    const g = selectedGraph;
    const layerId = selectedLayerId;
    const frame = playheadFrame;
    const run = (label: string, fn: (doc: ProjectDocument, graph: NodeGraph) => ProjectDocument) => {
      const current = getCurrentDoc();
      const live = current ? graphForLayer(current, layerId) : null;
      if (!current || !live) return;
      const next = fn(current, live);
      if (next !== current) history.run(label, next);
    };
    return {
      frame,
      hostName: host.name,
      isAnimated: (nodeId, param) => isGraphParamAnimated(document, g, layerId, nodeId, param),
      hasKeyAt: (nodeId, param) => hasGraphParamKeyAt(document, g, layerId, nodeId, param, frame),
      valueAt: (nodeId, param) => graphParamValueAt(document, g, layerId, nodeId, param, frame),
      onToggle: (nodeId, param, shown) => {
        const animated = isGraphParamAnimated(document, g, layerId, nodeId, param);
        run(animated ? 'Remove Parameter Animation' : 'Animate Parameter', (doc, live) => toggleGraphParamAnimation(doc, live, layerId, nodeId, param, frame, shown));
      },
      onKey: (nodeId, param, value) => {
        run('Key Parameter', (doc, live) => setGraphParamKey(doc, live, layerId, nodeId, param, frame, value));
      },
    };
  }, [document, selectedGraph, selectedLayerId, composition, playheadFrame, getCurrentDoc, history]);

  /**
   * "View on canvas" (R5.5): the graph node the preview shows instead of the graph's output. It
   * applies only while that graph's editor is open and the node exists, so it cannot outlive the
   * context that explains it — closing the editor or selecting another layer shows the real output.
   */
  const [graphViewRequest, setGraphViewRequest] = useState<{ readonly graphId: string; readonly nodeId: string } | null>(null);
  const graphView = showGraph && selectedGraph && graphViewRequest?.graphId === selectedGraph.id && selectedGraph.nodes.some((n) => n.id === graphViewRequest.nodeId)
    ? graphViewRequest
    : null;
  const previewDocument = useMemo(() => withGraphOutputView(document, graphView), [document, graphView]);
  const graphCanvasView = useMemo((): GraphCanvasView | undefined => (selectedGraph
    ? {
      nodeId: graphView?.nodeId ?? null,
      onChange: (nodeId) => { setGraphViewRequest(nodeId ? { graphId: selectedGraph.id as string, nodeId } : null); },
    }
    : undefined), [selectedGraph, graphView]);

  /**
   * Composition actions the command switch reaches (R3.5/R3.6). A ref, because they are defined
   * further down beside the other document edits and `runCommand` must not hold a stale copy.
   */
  const compositionActions = useRef<{ readonly create: () => void; readonly precompose: () => void } | null>(null);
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
      case 'help.commandPalette':
        setDialog('palette');
        break;
      case 'help.about':
        setDialog('about');
        break;
      case 'composition.new':
        compositionActions.current?.create();
        break;
      case 'composition.settings':
        if (boot.session.current()) setDialog('composition-settings');
        break;
      case 'composition.precompose':
        compositionActions.current?.precompose();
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
        const target = resolveActiveComposition(current, activeCompositionId);
        if (!target) break;
        if (asset.kind === 'environment') {
          /**
           * An environment map lights the selected 3D layer (R6.7). There is no "new layer" fallback,
           * unlike a model: a layer holding only an environment shows nothing to light.
           */
          const into = selectedLayer?.kind === 'scene3d' ? selectedLayer : null;
          if (!into) { store.notify('warning', 'Environment maps light 3D layers. Select a 3D layer first.'); break; }
          const lit = setSceneEnvironmentAsset(current, into.id as string, asset);
          if ('refused' in lit) { store.notify('warning', lit.refused); break; }
          history.run(`Light with ${asset.name}`, lit.doc);
          break;
        }
        if (asset.kind === 'model') {
          /**
           * A model goes into the selected 3D layer when there is one — the author is building that
           * scene — and otherwise into a new 3D layer with a light and a camera (R6.5).
           */
          const into = selectedLayer?.kind === 'scene3d' ? selectedLayer : null;
          if (into) {
            const added = addModelObject(current, into.id as string, asset, ids);
            if ('refused' in added) { store.notify('warning', added.refused); break; }
            history.run(`Place ${asset.name}`, added.doc);
            setSelection3d([{ kind: 'object', id: added.objectId }]);
          } else {
            const created = layerCommands.create3dLayerWithModel(current, target.id, ids, asset);
            if (!created) break;
            history.run(created.label, created.doc);
            dispatch({ type: 'selectLayer', layerId: created.layerId as string });
            setSelection3d([{ kind: 'object', id: created.objectId }]);
          }
          break;
        }
        const existing = target.layers.length;
        const step = 48;
        const next = placeImageLayer(current, {
          ids,
          compositionId: target.id,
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
        const edit = layerCommands.toggleVisibility(current, selectedLayerId);
        if (edit) history.run(edit.label, edit.doc);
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
  }, [store, boot.session, onThemeChange, theme, history, selectedLayerId, selectedLayer, activeCompositionId]);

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
   * Open the built-in sample.
   *
   * One undo entry, like any other document-level operation — a user who opens the sample and
   * immediately undoes gets their empty state back rather than a half-loaded document.
   */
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

  /**
   * Layer creation and edits are pure functions in `commands/layerCommands.ts` (R3.1). These
   * callbacks only wire them up: read the current document, act on the active composition, run
   * the result through history as one undo entry, and select what was created.
   */
  const runCreated = useCallback(
    (created: CreatedLayer | null, select: boolean) => {
      if (!created) return;
      history.run(created.label, created.doc);
      if (select && created.layerId) dispatch({ type: 'selectLayer', layerId: created.layerId });
    },
    [history, dispatch],
  );

  /** Key the selected layer's X and Y at the playhead, as one undo entry. */
  // The playhead is read at call time, so this callback (a graph editor prop) does not change on
  // every playhead step and the memoised graph editor stays put while scrubbing.
  const coordinationStore = useCoordinationStore();
  const runHistory = history.run;
  const keySelectedPosition = useCallback(() => {
    if (!document || !composition || !selectedLayerId) return;
    const edit = layerCommands.keyPosition(document, composition.id, selectedLayerId, coordinationStore.getState().playhead);
    if (edit) runHistory(edit.label, edit.doc);
  }, [document, composition, selectedLayerId, coordinationStore, runHistory]);
  const graphCommand = useCallback((label: string, fn: (doc: ProjectDocument) => ProjectDocument) => {
    if (document) runHistory(label, fn(document));
  }, [document, runHistory]);
  const notify = store.notify;
  const notifyWarning = useCallback((message: string) => { notify('warning', message); }, [notify]);

  /** The composition new layers go into: the active one, read fresh at call time. */
  const targetComposition = useCallback(
    (current: ProjectDocument) => resolveActiveComposition(current, activeCompositionId)?.id ?? null,
    [activeCompositionId],
  );

  const addNewLayer = useCallback(() => {
    const current = boot.session.current();
    const target = current ? targetComposition(current) : null;
    if (!current || !target) return;
    // A new solid is not auto-selected (unchanged from before R3).
    runCreated(layerCommands.createSolidLayer(current, target, ids), false);
  }, [boot.session, targetComposition, runCreated]);

  const addNewShape = useCallback(
    (kind: ShapeKind) => {
      const current = boot.session.current();
      const target = current ? targetComposition(current) : null;
      if (!current || !target) return;
      runCreated(layerCommands.createShapeLayer(current, target, ids, kind), true);
    },
    [boot.session, targetComposition, runCreated],
  );

  const addNewTextLayer = useCallback(() => {
    const current = boot.session.current();
    const target = current ? targetComposition(current) : null;
    if (!current || !target) return;
    runCreated(layerCommands.createTextLayer(current, target, ids), true);
  }, [boot.session, targetComposition, runCreated]);

  const addNewGroup = useCallback(() => {
    const current = boot.session.current();
    const target = current ? targetComposition(current) : null;
    if (!current || !target) return;
    runCreated(layerCommands.createGroupLayer(current, target, ids), true);
  }, [boot.session, targetComposition, runCreated]);

  const addNew3dLayer = useCallback(() => {
    const current = boot.session.current();
    const target = current ? targetComposition(current) : null;
    if (!current || !target) return;
    runCreated(layerCommands.create3dLayer(current, target, ids), true);
  }, [boot.session, targetComposition, runCreated]);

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
  const playbackRef = useRef<ReturnType<typeof createAudioPlayback> | null>(null);
  if (playbackRef.current === null && typeof window !== 'undefined') {
    playbackRef.current = createAudioPlayback();
  }
  useEffect(() => () => playbackRef.current?.dispose(), []);

  useEffect(() => {
    const adapter = playbackRef.current;
    if (!adapter) return;
    // R7.7: the composition being edited plays its own clips and its precomps', as export mixes them.
    const audioClips = document && composition ? compositionAudio(document, composition.id as string) : [];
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
        ...(clip.fromFrame === undefined ? {} : { fromFrame: clip.fromFrame }),
        ...(clip.toFrame === undefined ? {} : { toFrame: clip.toFrame }),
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
      // R7.7: placed in the composition being edited, which is the one whose timeline the user sees.
      compositionId: (composition?.id as string | undefined) ?? (withAsset.compositions[0]!.id as string),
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
      // R7.7: placed in the composition being edited, which is the one whose timeline the user sees.
      compositionId: (composition?.id as string | undefined) ?? (withAsset.compositions[0]!.id as string),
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
    const target = current ? targetComposition(current) : null;
    if (!current || !target) return;
    runCreated(layerCommands.createParticleLayer(current, target, ids, Math.floor(Math.random() * 1_000_000)), true);
  }, [boot.session, targetComposition, runCreated]);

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
      { id: 'group', label: 'Group', onSelect: () => { addNewGroup(); } },
    ],
    [addNewShape, addNewTextLayer, addNewParticleLayer, addNew3dLayer, addNewGroup],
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
          history.run(`Use ${descriptor.family}`, effectCommands.setLayerText(current, selectedLayer.id, { fontId: descriptor.id }));
        }
      })();
    },
    [fonts, history, selectedLayer, boot.session],
  );

  /** Commit one gizmo gesture as one undo entry (see `layerCommands.commitTransform`). */
  const commitTransform = useCallback(
    (delta: TransformDelta) => {
      if (!document || !composition || !selectedLayerId) return;
      const edit = layerCommands.commitTransform(document, composition.id, selectedLayerId, playheadFrame, delta);
      if (edit) history.run(edit.label, edit.doc);
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /** Write a transform property at the playhead, as one undo entry. */
  const setPropertyValue = useCallback(
    (property: AnimatableProperty, value: number) => {
      if (!document || !composition || !selectedLayerId) return;
      const edit = layerCommands.setPropertyValue(document, composition.id, selectedLayerId, playheadFrame, property, value);
      if (edit) history.run(edit.label, edit.doc);
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /**
   * Live preview during a `NumberField` scrub, with one undo entry for the whole drag: the scrub
   * opens a history gesture, updates it on every pointer move, and the commit closes it (the same
   * mechanism the graph editor uses for a node drag).
   */
  const scrubPropertyValue = useCallback(
    (property: AnimatableProperty, value: number) => {
      if (!document || !composition || !selectedLayerId) return;
      const next = layerCommands.scrubPropertyValue(document, composition.id, selectedLayerId, playheadFrame, property, value);
      if (next) history.duringGesture(next);
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /** One undo entry per effect-slider drag (R8.1), through the same gesture as a scrub. */
  const effectsGesture = useMemo(() => ({
    begin: (label: string) => { const current = boot.session.current(); if (current) history.beginGesture(label, current); },
    end: () => { const current = boot.session.current(); if (current) history.endGesture(current); },
  }), [history, boot]);

  /** Open and close the gesture around a scrub. One undo entry per completed drag. */
  const beginPropertyScrub = useCallback(() => {
    if (document) history.beginGesture('Scrub property', document);
  }, [document, history]);
  const endPropertyScrub = useCallback(() => {
    const current = boot.session.current();
    if (current) history.endGesture(current);
  }, [history, boot]);

  /** Key or un-key a transform property at the playhead, as one undo entry. */
  const toggleKeyframe = useCallback(
    (property: AnimatableProperty, exists: boolean) => {
      if (!document || !composition || !selectedLayerId) return;
      const edit = layerCommands.toggleKeyframe(document, composition.id, selectedLayerId, playheadFrame, property, exists);
      if (edit) history.run(edit.label, edit.doc);
    },
    [document, composition, selectedLayerId, playheadFrame, history],
  );

  /**
   * Layer structure operations (R3.2), each one undo entry on the active composition.
   *
   * The clipboard is app state, not the system clipboard: a layer is a document fragment with
   * tracks and bindings, and pasting it into another application means nothing. It is a snapshot,
   * so copying and then editing the source does not change what is pasted.
   */
  const [layerClipboard, setLayerClipboard] = useState<layerCommands.LayerClipboard | null>(null);
  const activeTarget = useCallback(() => {
    const current = boot.session.current();
    const target = current ? targetComposition(current) : null;
    return current && target ? { current, target } : null;
  }, [boot.session, targetComposition]);
  const selectCreated = useCallback(
    (created: layerCommands.CreatedLayers | layerCommands.PasteRefusal | null) => {
      if (!created) return;
      if ('refused' in created) {
        store.notify('warning', created.refused);
        return;
      }
      history.run(created.label, created.doc);
      if (created.layerIds.length > 0) dispatch({ type: 'selectLayers', layerIds: created.layerIds });
    },
    [history, dispatch, store],
  );
  const deleteLayers = useCallback((ids: readonly string[]) => {
    const t = activeTarget();
    if (!t) return;
    const r = layerCommands.deleteLayers(t.current, t.target, ids);
    if (!r) {
      store.notify('warning', ids.length === 1 ? 'That layer is locked. Unlock it to delete it.' : 'Those layers are locked. Unlock them to delete them.');
      return;
    }
    history.run(r.label, r.doc);
    dispatch({ type: 'clearSelection' });
    if (r.keptLocked > 0) store.notify('info', `${String(r.keptLocked)} locked ${r.keptLocked === 1 ? 'layer was' : 'layers were'} kept. Unlock to delete.`);
  }, [activeTarget, history, dispatch, store]);
  const duplicateLayers = useCallback((layerIds: readonly string[]) => {
    const t = activeTarget();
    if (t) selectCreated(layerCommands.duplicateLayers(t.current, t.target, layerIds, ids));
  }, [activeTarget, selectCreated]);
  const copyLayers = useCallback((ids: readonly string[]) => {
    const t = activeTarget();
    const clip = t ? layerCommands.copyLayers(t.current, t.target, ids) : null;
    if (!clip) return;
    setLayerClipboard(clip);
    store.notify('info', clip.layers.length === 1 ? 'Copied 1 layer.' : `Copied ${String(clip.layers.length)} layers.`);
  }, [activeTarget, store]);
  const pasteLayers = useCallback(() => {
    const t = activeTarget();
    if (!t || !layerClipboard) return;
    selectCreated(layerCommands.pasteLayers(t.current, t.target, layerClipboard, ids, { aboveLayerId: selectedLayerId }));
  }, [activeTarget, layerClipboard, selectCreated, selectedLayerId]);
  const runEdit = useCallback((edit: layerCommands.LabelledEdit | null) => {
    if (edit) history.run(edit.label, edit.doc);
  }, [history]);
  const stepLayers = useCallback((ids: readonly string[], direction: 'up' | 'down') => {
    const t = activeTarget();
    if (t) runEdit(layerCommands.stepLayers(t.current, t.target, ids, direction));
  }, [activeTarget, runEdit]);
  const moveLayers = useCallback((ids: readonly string[], targetId: string, position: 'above' | 'below') => {
    const t = activeTarget();
    if (t) runEdit(layerCommands.moveLayers(t.current, t.target, ids, targetId, position));
  }, [activeTarget, runEdit]);
  const renameLayer = useCallback((id: string, name: string) => {
    const current = boot.session.current();
    if (current) runEdit(layerCommands.renameLayer(current, id, name));
  }, [boot.session, runEdit]);
  const toggleLayersLocked = useCallback((ids: readonly string[]) => {
    const current = boot.session.current();
    const comp = current ? resolveActiveComposition(current, activeCompositionId) : null;
    if (!current || !comp) return;
    // Lock unless every one of them is already locked, the usual rule for a mixed selection.
    const allLocked = ids.every((id) => comp.layers.find((l) => l.id === id)?.locked);
    runEdit(layerCommands.setLayersLocked(current, ids, !allLocked));
  }, [boot.session, activeCompositionId, runEdit]);

  /**
   * Parenting (R3.4). Every reparent keeps the layer where it is drawn at the playhead; when that
   * can only be approximated (skew, or eased motion under a rotated parent) the user is told.
   */
  const groupSelected = useCallback((layerIds: readonly string[]) => {
    const t = activeTarget();
    if (t) selectCreated(parentCommands.groupLayers(t.current, t.target, layerIds, ids));
  }, [activeTarget, selectCreated]);
  const ungroupSelected = useCallback((groupIds: readonly string[]) => {
    const t = activeTarget();
    const r = t ? parentCommands.ungroupLayers(t.current, t.target, groupIds, playheadFrame) : null;
    if (!r) return;
    if ('refused' in r) { store.notify('warning', r.refused); return; }
    history.run(r.label, r.doc);
    dispatch({ type: 'selectLayers', layerIds: r.layerIds });
    if (r.approximate) store.notify('info', 'Ungrouped. The group’s animation, opacity, masks or effects could not all be carried over exactly — check the result.');
  }, [activeTarget, playheadFrame, history, dispatch, store]);
  const setSelectedParent = useCallback((parentId: string | null) => {
    const t = activeTarget();
    if (!t || !selectedLayerId) return;
    const r = parentCommands.setLayerParent(t.current, t.target, selectedLayerId, parentId, playheadFrame);
    if (!r) return;
    if ('refused' in r) { store.notify('warning', r.refused); return; }
    history.run(r.label, r.doc);
    if (r.approximate) store.notify('info', 'Kept in place on this frame. Its new parent skews it, or its eased motion between keyframes, so it may differ slightly elsewhere.');
  }, [activeTarget, selectedLayerId, playheadFrame, history, store]);
  /* ---- Compositions and precomps (R3.5, R3.6) -------------------------------------------- */
  const compositionTrail = useCoordination((s) => s.compositionTrail);
  const runCompositionEdit = useCallback(
    <E extends compositionCommands.CompositionEdit>(r: E | compositionCommands.CompositionRefusal | null, open: 'open' | 'stay' = 'open'): E | null => {
      if (!r) return null;
      if ('refused' in r) { store.notify('warning', r.refused); return null; }
      history.run(r.label, r.doc);
      if (open === 'open') dispatch({ type: 'openComposition', compositionId: r.compositionId });
      return r;
    },
    [history, dispatch, store],
  );
  const createComposition = useCallback(() => {
    const current = boot.session.current();
    if (current) runCompositionEdit(compositionCommands.createComposition(current, ids, composition?.id ?? null));
  }, [boot.session, composition, runCompositionEdit]);
  const renameComposition = useCallback((id: string, name: string) => {
    const current = boot.session.current();
    if (current) runCompositionEdit(compositionCommands.renameComposition(current, id, name), 'stay');
  }, [boot.session, runCompositionEdit]);
  const duplicateComposition = useCallback((id: string) => {
    const current = boot.session.current();
    if (current) runCompositionEdit(compositionCommands.duplicateComposition(current, id, ids));
  }, [boot.session, runCompositionEdit]);
  const deleteComposition = useCallback((id: string) => {
    const current = boot.session.current();
    if (current) runCompositionEdit(compositionCommands.deleteComposition(current, id), id === composition?.id ? 'open' : 'stay');
  }, [boot.session, composition, runCompositionEdit]);
  const applyCompositionSettings = useCallback((settings: import('@mf/doc').CompositionSettings) => {
    const current = boot.session.current();
    if (!current || !composition) return;
    setDialog(null);
    runCompositionEdit(compositionCommands.setCompositionSettings(current, composition.id as string, settings), 'stay');
  }, [boot.session, composition, runCompositionEdit]);
  const placeComposition = useCallback((targetId: string) => {
    const current = boot.session.current();
    if (!current || !composition) return;
    const r = runCompositionEdit(compositionCommands.placeComposition(current, composition.id as string, targetId, ids), 'stay');
    if (r) dispatch({ type: 'selectLayers', layerIds: [r.layerId] });
  }, [boot.session, composition, runCompositionEdit, dispatch]);
  const precomposeLayers = useCallback((layerIds: readonly string[]) => {
    const current = boot.session.current();
    if (!current || !composition) return;
    if (layerIds.length === 0) { store.notify('info', 'Select the layers to precompose first.'); return; }
    const r = runCompositionEdit(compositionCommands.precomposeLayers(current, composition.id as string, layerIds, ids, playheadFrame), 'stay');
    if (!r) return;
    dispatch({ type: 'selectLayers', layerIds: [r.layerId] });
    if (r.approximate) store.notify('info', 'Precomposed. Layers from different groups were taken out of them first; one could only be kept in place approximately — check the result.');
  }, [boot.session, composition, playheadFrame, runCompositionEdit, dispatch, store]);
  /** Enter the composition a precomp layer shows, extending the breadcrumb. */
  const enterPrecomp = useCallback((layerId: string) => {
    const layer = composition?.layers.find((l) => l.id === layerId);
    if (!composition || layer?.kind !== 'composition-ref' || !layer.compositionId) return;
    dispatch({ type: 'enterComposition', compositionId: layer.compositionId as string, fromCompositionId: composition.id as string });
  }, [composition, dispatch]);
  compositionActions.current = {
    create: createComposition,
    precompose: () => { precomposeLayers(selectedLayerIds); },
  };
  const compositionTabs = useMemo(() => (document?.compositions ?? []).map((c) => ({ id: c.id as string, name: c.name })), [document]);
  const placeOptions = useMemo(() => {
    if (!document || !composition) return [];
    return document.compositions
      .filter((c) => c.id !== composition.id)
      .map((c) => ({ id: c.id as string, name: c.name, blocked: compositionCommands.placementBlockReason(document, composition.id as string, c.id as string) }));
  }, [document, composition]);
  const breadcrumb = useMemo(() => {
    if (!document) return [];
    return compositionTrail
      .map((id) => document.compositions.find((c) => c.id === id))
      .filter((c): c is NonNullable<typeof c> => c !== undefined)
      .map((c) => ({ id: c.id as string, name: c.name }));
  }, [document, compositionTrail]);
  const inputSpace = document?.settings.colorConfig.inputSpace ?? 'srgb';
  const toHex = useCallback((c: import('@mf/doc').Rgba) => documentColourToHex(c, inputSpace), [inputSpace]);
  const fromHex = useCallback((hex: string, alpha: number) => hexToDocumentColour(hex, inputSpace, alpha), [inputSpace]);
  const selectedLayerExtras = useMemo(() => {
    if (!selectedLayer || !document) return undefined;
    const id = selectedLayer.id as string;
    const edit = (fn: (doc: ProjectDocument) => layerCommands.LabelledEdit | null) => {
      const current = boot.session.current();
      if (current) runEdit(fn(current));
    };
    const target = selectedLayer.kind === 'composition-ref' && selectedLayer.compositionId
      ? document.compositions.find((c) => c.id === selectedLayer.compositionId)
      : undefined;
    // R4: the fields show the value at the playhead, and an edit of an animated property keys it
    // (through `propertyCommands`); an unanimated one keeps its own command and undo label.
    const compId = composition?.id as string | undefined;
    const shown = (path: string): readonly number[] | null => {
      const spec = composition ? propertiesOf(selectedLayer).find((p) => p.path === path) : undefined;
      const v = spec && composition ? propertyValueAt(document, composition, selectedLayer, spec, playheadFrame) : null;
      return Array.isArray(v) ? v : null;
    };
    const keyedEdit = (d: ProjectDocument, path: string, value: readonly number[], otherwise: () => layerCommands.LabelledEdit | null) =>
      compId && propertyIsAnimated(d, compId, id, path)
        ? propertyCommands.setValue(d, compId, id, path, playheadFrame, value)
        : otherwise();
    const anchor = shown('anchor') ?? [selectedLayer.anchor?.x ?? 0, selectedLayer.anchor?.y ?? 0];
    const size = shown('solid.size');
    const colour = shown('solid.color');
    return {
      anchor: {
        x: anchor[0] ?? 0,
        y: anchor[1] ?? 0,
        onChange: (x: number, y: number) => { edit((d) => keyedEdit(d, 'anchor', [x, y], () => layerCommands.setLayerAnchor(d, id, x, y))); },
      },
      ...(selectedLayer.kind === 'solid' && selectedLayer.solid ? {
        solid: {
          width: size?.[0] ?? selectedLayer.solid.width,
          height: size?.[1] ?? selectedLayer.solid.height,
          hex: toHex(colour ? { r: colour[0]!, g: colour[1]!, b: colour[2]!, a: colour[3]! } : selectedLayer.solid.color),
          onSize: (width: number, height: number) => {
            edit((d) => keyedEdit(d, 'solid.size', [width, height], () => layerCommands.setSolidContent(d, id, { width, height })));
          },
          onColour: (hex: string) => {
            const c = fromHex(hex, colour?.[3] ?? selectedLayer.solid?.color.a ?? 1);
            edit((d) => keyedEdit(d, 'solid.color', [c.r, c.g, c.b, c.a], () => layerCommands.setSolidContent(d, id, { color: c })));
          },
        },
      } : {}),
      ...(target ? { compositionRef: { name: target.name, onOpen: () => { enterPrecomp(id); } } } : {}),
    };
  }, [selectedLayer, document, composition, playheadFrame, boot.session, runEdit, toHex, fromHex, enterPrecomp]);

  const layerRows = useMemo(() => {
    if (!composition) return [];
    const depths = parentCommands.layerDepths(composition);
    const byId = new Map(composition.layers.map((l) => [l.id as string, l]));
    return composition.layers.map((l) => {
      const parent = l.parentId ? byId.get(l.parentId as string) : undefined;
      return { ...l, depth: depths.get(l.id as string) ?? 0, ...(parent ? { parentName: parent.name } : {}) };
    });
  }, [composition]);

  /** Toggle a layer's document visibility as one undo entry. */
  const toggleLayerVisibility = useCallback(
    (id: string) => {
      const current = boot.session.current();
      const edit = current ? layerCommands.toggleVisibility(current, id) : null;
      if (edit) history.run(edit.label, edit.doc);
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
  /** The selected layer as it looks at the playhead, for editors that show content values (R4.2). */
  const selectedLayerAtFrame = useMemo(
    () => (selectedLayer && composition && document ? layerAtFrame(document, composition, selectedLayer, playheadFrame) : selectedLayer),
    [selectedLayer, composition, document, playheadFrame],
  );

  const inspectorSections = useMemo<InspectorSection[]>(() => {
    const available = availabilityFor(selectedLayer?.kind ?? null);
    const out: InspectorSection[] = [];

    out.push({
      id: 'properties',
      // UX-11 (R8): not "Composition", which the identity line right above already says.
      title: selectedLayer ? 'Transform' : 'Overview',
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
          skipReason={skipNoticeFor(previewSkips, selectedLayerId)}
          onCreateGraph={() => { runCommand('graph.createForLayer'); }}
          onDetachGraph={() => { runCommand('graph.detachFromLayer'); }}
          chrome="bare"
          parent={selectedLayer && composition ? {
            value: (selectedLayer.parentId as string | null | undefined) ?? null,
            options: parentCommands.parentCandidates(composition, selectedLayer.id as string).map((g) => ({
              id: g.id as string,
              name: g.name,
              depth: layerRows.find((r) => r.id === g.id)?.depth ?? 0,
            })),
            blockedReason: parentCommands.parentBlockReason(composition, selectedLayer),
            onChange: setSelectedParent,
          } : undefined}
          layerExtras={selectedLayerExtras}
          onCompositionSettings={() => { setDialog('composition-settings'); }}
        />
        <DepthPlacementPanel composition={composition} layer={selectedLayer} onCommand={(label, apply) => { if (document) history.run(label, apply(document)); }} />
        </>
      ),
    });

    if (selectedLayer && composition && document) {
      const groups = propertyGroups(document, composition, selectedLayer, playheadFrame);
      const animatedCount = groups.reduce((n, g) => n + g.rows.filter((r) => r.animated).length, 0);
      const layerId = selectedLayer.id as string;
      const compId = composition.id as string;
      const run = (fn: (d: ProjectDocument) => layerCommands.LabelledEdit | null) => {
        const current = boot.session.current();
        if (current) runEdit(fn(current));
      };
      out.push({
        id: 'animate',
        title: 'Animate',
        meta: animatedCount === 0 ? 'nothing animated' : `${String(animatedCount)} animated`,
        defaultOpen: false,
        content: (
          <PropertyTree
            groups={groups}
            frame={playheadFrame}
            inputSpace={inputSpace}
            disabledReason={selectedLayer.locked ? 'The layer is locked. Unlock it to animate it.' : null}
            onToggleKey={(path) => { run((d) => propertyCommands.toggleKey(d, compId, layerId, path, playheadFrame)); }}
            onSetAnimated={(path, on) => { run((d) => propertyCommands.setAnimated(d, compId, layerId, path, playheadFrame, on)); }}
            onSetValue={(path, value) => { run((d) => propertyCommands.setValue(d, compId, layerId, path, playheadFrame, value)); }}
            onSeek={(f) => { dispatch({ type: 'setPlayhead', frame: f, max: duration - 1 }); }}
          />
        ),
      });
      // R4.4: exact in / out / precomp start — the numeric twin of the timeline bar's drags.
      const runTime = (fn: (d: ProjectDocument) => layerTimeCommands.TimeEdit): void => {
        const current = boot.session.current();
        if (!current) return;
        const r = fn(current);
        if (r && 'refused' in r) store.notify('warning', r.refused);
        else runEdit(r);
      };
      const span = layerTimeCommands.layerSpan(composition, selectedLayer);
      out.push({
        id: 'timing',
        title: 'Timing',
        meta: `${String(span.start)}–${String(span.end - 1)}`,
        defaultOpen: false,
        content: (
          <LayerTimingFields
            start={span.start}
            end={span.end}
            playhead={playheadFrame}
            isPrecomp={selectedLayer.kind === 'composition-ref'}
            startFrame={selectedLayer.startFrame ?? 0}
            disabledReason={selectedLayer.locked ? 'The layer is locked. Unlock it to change its timing.' : null}
            onTrim={(edge, f) => { runTime((d) => layerTimeCommands.layerTimeCommands.trimLayer(d, compId, layerId, edge, f)); }}
            onSetStartFrame={(f) => { runTime((d) => layerTimeCommands.layerTimeCommands.setStartFrame(d, compId, layerId, f)); }}
          />
        ),
      });
    }

    if (available.shape) {
      out.push({
        id: 'shape',
        title: selectedLayer?.kind === 'shape' ? 'Shape' : 'Effects and masks',
        defaultOpen: selectedLayer?.kind === 'shape' || selectedLayer?.kind === 'solid',
        content: (
          <EffectsPanel
            document={document}
            layer={selectedLayerAtFrame}
            frame={playheadFrame}
            onCreateShapeLayer={addNewShape}
            onCommand={(label, fn) => {
              if (document) history.run(label, keyAnimatedChanges(document, fn(document), playheadFrame));
            }}
            onGesture={effectsGesture}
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
            layer={selectedLayerAtFrame}
            frame={playheadFrame}
            fontLibrary={fonts}
            onCreateTextLayer={addNewTextLayer}
            onImportFont={importFont}
            onCommand={(label, fn) => {
              if (document) history.run(label, keyAnimatedChanges(document, fn(document), playheadFrame));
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
              if (document) history.run(label, keyAnimatedChanges(document, fn(document), playheadFrame));
            }}
            chrome="bare"
            environmentAssets={environmentLibrary}
            loadedEnvironmentIds={loadedEnvironmentIds}
            environmentProblems={environments.problems}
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
      // The count is the edited composition's own clips (R7.7), the list the panel shows below it.
      meta: document?.audio && composition ? audioClipCount(ownClips(document, composition.id as string).length) : undefined,
      defaultOpen: false,
      content: (
        <AudioPanel
          document={document}
          compositionId={(composition?.id as string | undefined) ?? null}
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
    setSelectedParent, layerRows, selectedLayerExtras, inputSpace, boot.session, runEdit, dispatch, duration, selectedLayerAtFrame,
    environmentLibrary, loadedEnvironmentIds, environments.problems,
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
            compositionId={(composition?.id as string | undefined) ?? null}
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
        undoLabel={history.undoLabel}
        redoLabel={history.redoLabel}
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
                  onImportModel={(file) => { void store.importModel(file); }}
                  onImportEnvironment={(file) => { void store.importEnvironment(file); }}
                  onPlaceAsset={(asset) => { runCommand('media.placeAsset', { assetId: asset.id }); }}
                  onAcceptRecovery={store.acceptRecovery}
                  onDeclineRecovery={() => { void store.declineRecovery(); }}
                />
              )}
              {activePanel === 'layers' && (
                <LayersPanel
                  layers={layerRows}
                  selectedIds={selectedLayerIds}
                  anchorId={selectedLayerId}
                  onSelectionChange={(layerIds, anchorId) => { dispatch({ type: 'selectLayers', layerIds, anchorId }); }}
                  onAddLayer={addNewLayer}
                  addLayerItems={addLayerMenuItems}
                  durationFrames={composition?.settings.durationFrames ?? 0}
                  onToggleVisibility={toggleLayerVisibility}
                  onToggleLock={toggleLayersLocked}
                  onSetVisible={(layerIds, visible) => {
                    const current = boot.session.current();
                    if (current) runEdit(layerCommands.setLayersVisible(current, layerIds, visible));
                  }}
                  onRename={renameLayer}
                  onDelete={deleteLayers}
                  onDuplicate={duplicateLayers}
                  onCopy={copyLayers}
                  onPaste={pasteLayers}
                  canPaste={layerClipboard !== null}
                  onStep={stepLayers}
                  onMove={moveLayers}
                  onGroup={groupSelected}
                  onUngroup={ungroupSelected}
                  onPrecompose={precomposeLayers}
                  onOpenComposition={enterPrecomp}
                  onSetMatte={(layerId, matte) => {
                    const current = boot.session.current();
                    if (!current) return;
                    const next = setLayerMatte(current, layerId, matte);
                    if (next !== current) history.run(matte ? 'Set track matte' : 'Remove track matte', next);
                  }}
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
                  keepNotices={store.keepNotices}
                  onKeepNoticesChange={store.setKeepNotices}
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
                  layerName={(id) => document?.compositions.flatMap((c) => c.layers).find((l) => l.id === id)?.name}
                  activeJobId={exporter.activeJobId}
                  compositions={(document?.compositions ?? []).map((c) => ({
                    id: c.id as string,
                    name: c.name,
                    width: c.settings.width,
                    height: c.settings.height,
                    frames: c.settings.durationFrames,
                    fpsNumerator: c.settings.fpsNumerator,
                    fpsDenominator: c.settings.fpsDenominator,
                    ...(c.workArea ? { workArea: c.workArea } : {}),
                    hasAudio: document ? compositionAudio(document, c.id as string).length > 0 : false,
                  }))}
                  activeCompositionId={(composition?.id as string | undefined) ?? null}
                  playhead={playheadFrame}
                  presets={document?.exportPresets ?? []}
                  onSavePreset={(preset) => {
                    const current = boot.session.current();
                    if (!current) return;
                    const r = exportPresetCommands.savePreset(current, preset);
                    if ('refused' in r) store.notify('warning', r.refused);
                    else { history.run(r.label, r.doc); store.notify('success', `Saved export preset “${preset.name.trim()}” in this project.`); }
                  }}
                  onDeletePreset={(id) => {
                    const current = boot.session.current();
                    const r = current ? exportPresetCommands.deletePreset(current, id) : null;
                    if (r) history.run(r.label, r.doc);
                  }}
                  canStreamToDisk={exporter.canStreamToDisk}
                  canStreamToFolder={exporter.canStreamToFolder}
                  onOpen={exporter.open}
                  savedTo={exporter.savedTo}
                  onEnqueue={(request) => { void exporter.enqueue(request); }}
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
          {document && composition ? (
            <CompositionBar
              compositions={compositionTabs}
              activeId={composition.id as string}
              trail={breadcrumb}
              placeOptions={placeOptions}
              onOpen={(id) => { dispatch({ type: 'openComposition', compositionId: id }); }}
              onExitTo={(id) => { dispatch({ type: 'exitToComposition', compositionId: id }); }}
              onCreate={createComposition}
              onRename={renameComposition}
              onDuplicate={duplicateComposition}
              onDelete={deleteComposition}
              onSettings={() => { setDialog('composition-settings'); }}
              onPlace={placeComposition}
            />
          ) : null}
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
                // An edit to an animated 3D property keys it at the playhead, as in every other
                // panel (R4.2); the viewport shows the scene at the playhead (R6.4).
                run={(label, next) => { if (document) history.run(label, keyAnimatedChanges(document, next, playheadFrame)); }}
                frame={playheadFrame}
                ids={ids}
                selection={selection3d}
                imagePixels={images.pixels}
                models={models.models}
                environments={environments.environments}
                modelLibrary={modelLibrary}
                imageLibrary={imageLibrary}
                onImportModel={store.importModel}
                onSelect={setSelection3d}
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
                onEnterComposition={enterPrecomp}
                project={previewDocument}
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
                models={models.models}
                environments={environments.environments}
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
                data-graph-kind={selectedGraph ? 'node' : 'curves'}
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
                  onNotice={(message, level) => { store.notify(level ?? 'warning', message); }}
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
                      animation={graphAnimation}
                      canvasView={graphCanvasView}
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
                    onCommand={graphCommand}
                    onKeyPosition={keySelectedPosition}
                    onNotice={notifyWarning}
                    document={document}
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

      {composition ? (
        <CompositionSettingsDialog
          open={dialog === 'composition-settings'}
          name={composition.name}
          settings={composition.settings}
          toHex={toHex}
          fromHex={fromHex}
          check={compositionCommands.checkCompositionSettings}
          onCancel={() => { setDialog(null); }}
          onConfirm={applyCompositionSettings}
        />
      ) : null}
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
      <CommandPalette
        open={dialog === 'palette'}
        onClose={() => { setDialog((d) => (d === 'palette' ? null : d)); }}
        onRun={runCommand}
        context={{ hasProject: document !== null, dirty }}
      />
      <AboutDialog open={dialog === 'about'} onClose={() => { setDialog(null); }} version={APP_CONFIG.version} />

    </div>
  );
}
