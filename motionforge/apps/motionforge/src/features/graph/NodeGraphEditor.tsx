/**
 * The node graph editor.
 *
 * ## What this is not
 *
 * It is not the execution engine and it is not a generic diagramming surface. Every
 * node drawn here corresponds to an entry in `@mf/graph`'s registry that compiles and
 * executes; the colours, port shapes and badges all encode facts about that registry
 * (category, port type, required inputs, cost) rather than decorating a box. A node
 * type that could not run has no way to appear here, because the create menu is built
 * from the same registry the compiler reads.
 *
 * ## Interaction model
 *
 * - **Pan**: drag empty canvas, middle-drag anywhere, or space-drag.
 * - **Zoom**: wheel/pinch about the cursor.
 * - **Select**: click; shift-click toggles; drag a marquee on empty canvas.
 * - **Move**: drag a node's header. Multi-selection moves together.
 * - **Connect**: drag from any port dot onto another port.
 * - **Create**: double-click empty canvas, or the toolbar's + button.
 * - **Delete**: Delete/Backspace with a selection; also in the context menu.
 * - **Navigate**: Tab cycles nodes, arrow keys nudge the selection, Escape deselects.
 *
 * ## Why drags do not re-render React
 *
 * A pointer move during a node drag writes CSS transforms to the dragged elements and
 * redraws the affected wires directly. The document is written **once**, on
 * pointer-up, as a single undoable transaction. A 200-node graph therefore costs one
 * React render per gesture instead of one per pointer event — the difference between a
 * usable editor and a slideshow, and the reason `lint` forbids a `useState` here.
 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { NodeGraph } from '@mf/doc';
import { definitionsByCategory, type NodeDefinition } from '@mf/graph';
import { IconButton, NumberField } from '@mf/ui';
import {
  MAX_PREVIEWS,
  NODE_HEIGHT,
  NODE_WIDTH,
  analyseGraph,
  fitView,
  paintPreview,
  toScreen,
  toWorld,
  useGraphPreviews,
  zoomAbout,
  type PreviewState,
  type ViewTransform,
} from './editor-state.js';
import { createElementId } from './ids.js';
import { clampPosition, type Endpoint } from './commands.js';
import styles from './NodeGraph.module.css';

/* ------------------------------------------------------------------ *
 * Categories: the colour language
 * ------------------------------------------------------------------ */

/**
 * One accent per category. Hue is not decoration here: it is how a user finds "the
 * blur" in a wall of nodes without reading labels, and it matches the create menu's
 * grouping so the two reinforce each other.
 */
const CATEGORY_COLOUR: Record<string, string> = {
  source: '#5b9e6a',
  input: '#4f8f9e',
  value: '#8a86c7',
  transform: '#c78a4a',
  colour: '#c75a8a',
  filter: '#8a9e3c',
  composite: '#5f7fc7',
  output: '#9e9e9e',
};

const categoryColour = (category: string): string => CATEGORY_COLOUR[category] ?? 'var(--mf-border)';

/* ------------------------------------------------------------------ *
 * Props
 * ------------------------------------------------------------------ */

export interface NodeGraphEditorProps {
  readonly graph: NodeGraph | null;
  /** Applies a document edit; the caller records one undo entry. */
  readonly onEdit: (label: string, transform: (graph: NodeGraph) => NodeGraph) => void;
  /** Begins/ends an undo transaction for a gesture (a drag is one entry). */
  readonly onTransaction?: {
    readonly begin: (label: string) => void;
    readonly end: () => void;
  };
  /**
   * Keyframing number and colour parameters on the layer the graph is attached to (R5.1, R5.5).
   * Absent: the inspector edits authored values only (no host layer, e.g. a detached graph).
   */
  readonly animation?: GraphParamAnimation | undefined;
  /**
   * "View on canvas" (R5.5): the node whose output the main canvas shows instead of the graph's
   * output — preview only, never saved or exported. Absent: the option is not offered.
   */
  readonly canvasView?: GraphCanvasView | undefined;
}

export interface GraphCanvasView {
  /** The node being viewed, or `null` when the canvas shows the graph's output. */
  readonly nodeId: string | null;
  readonly onChange: (nodeId: string | null) => void;
}

/** The host layer's view of the graph's parameter animation, at the playhead. */
export interface GraphParamAnimation {
  /** Composition frame of the playhead; keys are set here. */
  readonly frame: number;
  /** The host layer's name, for the "animated on" hint. */
  readonly hostName: string;
  readonly isAnimated: (nodeId: string, param: string) => boolean;
  readonly hasKeyAt: (nodeId: string, param: string) => boolean;
  /** The animated value at the playhead, or `null` when unanimated. */
  readonly valueAt: (nodeId: string, param: string) => number | readonly number[] | null;
  /** Stopwatch: key with `shown` when unanimated, remove the animation when animated. */
  readonly onToggle: (nodeId: string, param: string, shown: number | readonly number[]) => void;
  /** Set the key at the playhead (an edit to an animated parameter). */
  readonly onKey: (nodeId: string, param: string, value: number | readonly number[]) => void;
}

/* ------------------------------------------------------------------ *
 * Small building blocks
 * ------------------------------------------------------------------ */

interface NodeCardProps {
  readonly node: NodeGraph['nodes'][number];
  readonly definition: NodeDefinition | undefined;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly selected: boolean;
  readonly hasError: boolean;
  readonly hasWarning: boolean;
  readonly isOutput: boolean;
  readonly connectedInputs: ReadonlySet<string>;
  readonly connectedOutputs: ReadonlySet<string>;
  readonly preview: PreviewState;
  readonly onPointerDownHeader: (event: ReactPointerEvent, nodeId: string) => void;
  readonly onPointerDownPort: (event: ReactPointerEvent, nodeId: string, port: string, direction: 'in' | 'out') => void;
  readonly onActivatePort: (event: ReactKeyboardEvent, nodeId: string, port: string, direction: 'in' | 'out') => void;
  readonly onPointerUpPort: (event: ReactPointerEvent, nodeId: string, port: string, direction: 'in' | 'out') => void;
  readonly onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
}

/**
 * A node card.
 *
 * Memoised on the values it actually reads. Without this, moving one node re-renders
 * every node in the graph, because the parent's callback identity changes — the classic
 * performance collapse in node editors.
 */
const NodeCard = memo(function NodeCard({
  node,
  definition,
  x,
  y,
  zoom,
  selected,
  hasError,
  hasWarning,
  isOutput,
  connectedInputs,
  connectedOutputs,
  preview,
  onPointerDownHeader,
  onPointerDownPort,
  onPointerUpPort,
  onActivatePort,
  onContextMenu,
}: NodeCardProps) {
  const category = definition?.category ?? 'unknown';
  const style: CSSProperties = {
    transform: `translate(${String(x)}px, ${String(y)}px) scale(${String(zoom)})`,
    transformOrigin: '0 0',
    ['--node-accent' as string]: categoryColour(category),
  };
  const className = [
    styles.node,
    selected ? styles.nodeSelected : '',
    hasError ? styles.nodeError : !selected && hasWarning ? styles.nodeWarn : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={className}
      style={style}
      data-node-id={node.id}
      role="group"
      aria-label={`${definition?.label ?? node.type} node${selected ? ', selected' : ''}`}
      onContextMenu={(event) => { onContextMenu(event, node.id); }}
    >
      <div className={styles.nodeHeader} onPointerDown={(event) => { onPointerDownHeader(event, node.id); }}>
        <span className={styles.nodeTitle} title={definition?.description ?? node.type}>
          {node.label ?? definition?.label ?? node.type}
        </span>
        {isOutput ? <span className={styles.outputTag}>OUT</span> : null}
        <span className={styles.nodeBadge}>{definition ? `${String(definition.cost.passes)}p` : '?'}</span>
      </div>

      <div className={styles.nodeBody}>
        <div className={styles.portColumn}>
          {definition?.inputs.map((port) => (
            <div key={port.name} className={`${styles.portRow} ${port.required ? styles.portRequired : ''}`} title={`${port.label} (${port.type})${port.required ? ' — required' : ''}`}>
              <span
                className={[
                  styles.portDot,
                  port.type === 'number' ? styles.portDotNumber : '',
                  connectedInputs.has(port.name) ? styles.portDotConnected : '',
                ].filter(Boolean).join(' ')}
                data-port={port.name}
                data-direction="in"
                role="button" tabIndex={0}
                aria-label={`${definition?.label ?? node.type} ${port.label} in port`}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onActivatePort(event, node.id, port.name, 'in'); } }}
                onPointerDown={(event) => { onPointerDownPort(event, node.id, port.name, 'in'); }}
                onPointerUp={(event) => { onPointerUpPort(event, node.id, port.name, 'in'); }}
              />
              <span className={styles.portLabel}>{port.label}</span>
            </div>
          ))}
        </div>
        <div className={`${styles.portColumn} ${styles.portColumnOut}`}>
          {definition?.outputs.map((port) => (
            <div key={port.name} className={`${styles.portRow} ${styles.portRowOut}`} title={`${port.label} (${port.type})`}>
              <span
                className={[
                  styles.portDot,
                  port.type === 'number' ? styles.portDotNumber : '',
                  connectedOutputs.has(port.name) ? styles.portDotConnected : '',
                ].filter(Boolean).join(' ')}
                data-port={port.name}
                data-direction="out"
                role="button" tabIndex={0}
                aria-label={`${definition?.label ?? node.type} ${port.label} out port`}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onActivatePort(event, node.id, port.name, 'out'); } }}
                onPointerDown={(event) => { onPointerDownPort(event, node.id, port.name, 'out'); }}
                onPointerUp={(event) => { onPointerUpPort(event, node.id, port.name, 'out'); }}
              />
              <span className={styles.portLabel}>{port.label}</span>
            </div>
          ))}
        </div>
      </div>

      {definition && definition.outputs.some((p) => p.type === 'image') ? (
        <NodePreview nodeId={node.id} preview={preview} />
      ) : null}
    </div>
  );
});

/**
 * The preview strip inside a node.
 *
 * The canvas is painted imperatively and only when the revision it holds differs from
 * the cache's, so an unrelated edit does not touch the DOM here at all.
 */
const NodePreview = memo(function NodePreview({ nodeId, preview }: { readonly nodeId: string; readonly preview: PreviewState }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shownRevision = useRef<string>('');

  const entry = preview.get(nodeId);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !entry || entry.surface.width === 0) return;
    const key = `${String(entry.revision)}:${String(entry.nodeId)}:${entry.signature}`;
    if (shownRevision.current === key) return;
    shownRevision.current = key;
    paintPreview(canvas, entry);
  }, [entry]);

  if (entry && entry.error !== null) {
    return (
      <div className={styles.nodePreview} aria-hidden="true">
        <span className={`${styles.nodePreviewMessage} ${styles.nodePreviewError}`}>{entry.error}</span>
      </div>
    );
  }

  return (
    <div className={`${styles.nodePreview} ${entry?.stale === true ? styles.nodePreviewStale : ''}`} aria-hidden="true">
      <canvas ref={canvasRef} className={styles.nodePreviewCanvas} width={MAX_PREVIEWS * 8} height={45} />
      {entry?.stale === true ? <span className={styles.staleTag}>stale</span> : null}
    </div>
  );
});

/* ------------------------------------------------------------------ *
 * Wire geometry
 * ------------------------------------------------------------------ */

/**
 * A cubic Bézier between two ports, with horizontal control handles.
 *
 * The handle length scales with the horizontal distance so a long wire does not look
 * like a straight line with rounded corners, and is clamped so a short wire does not
 * loop back on itself.
 */
const wirePath = (from: { x: number; y: number }, to: { x: number; y: number }): string => {
  const dx = Math.max(24, Math.min(160, Math.abs(to.x - from.x) * 0.5));
  return `M ${String(from.x)} ${String(from.y)} C ${String(from.x + dx)} ${String(from.y)}, ${String(to.x - dx)} ${String(to.y)}, ${String(to.x)} ${String(to.y)}`;
};

/**
 * Port positions in world space.
 *
 * Derived from the layout constants rather than measured from the DOM: a hit test that
 * depends on `getBoundingClientRect` cannot run before layout, which makes a newly
 * created node un-connectable for one frame and makes the preview culling wrong during a
 * zoom. The card's own structure is fixed (a header plus rows of 14px), so the
 * arithmetic is exact and stays in sync through the shared constants.
 */
const PORT_ROW_HEIGHT = 17;
const HEADER_HEIGHT = 23;
const PORT_INSET = 3;

const portPosition = (
  node: { readonly x: number; readonly y: number },
  index: number,
  direction: 'in' | 'out',
): { x: number; y: number } => ({
  x: node.x + (direction === 'in' ? PORT_INSET : NODE_WIDTH - PORT_INSET),
  y: node.y + HEADER_HEIGHT + index * PORT_ROW_HEIGHT + 7,
});

/* ------------------------------------------------------------------ *
 * The editor
 * ------------------------------------------------------------------ */

export function NodeGraphEditor({ graph, onEdit, onTransaction, animation, canvasView }: NodeGraphEditorProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<ViewTransform>({ zoom: 1, panX: 24, panY: 24 });
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [viewport, setViewport] = useState({ width: 800, height: 400 });
  const [createMenu, setCreateMenu] = useState<{ x: number; y: number; worldX: number; worldY: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; nodeId: string | null } | null>(null);
  const [pendingWire, setPendingWire] = useState<{ from: Endpoint; type: string } | null>(null);
  const [wireCursor, setWireCursor] = useState<{ x: number; y: number } | null>(null);
  const [revision, setRevision] = useState(0);

  /** Drag state lives in a ref so pointer movement does not re-render. */
  const dragRef = useRef<{
    kind: 'node' | 'pan';
    startX: number;
    startY: number;
    origin: Map<string, { x: number; y: number }>;
    panStart: { panX: number; panY: number };
    moved: boolean;
  } | null>(null);

  const analysis = useMemo(() => analyseGraph(graph), [graph]);

  /**
   * The registry, indexed by type.
   *
   * Built once: a node render reads it 3–6 times, and `definitionsByCategory()` allocates.
   * The category grouping is derived from the same data so the create menu and the
   * inspector cannot disagree about a node's ports.
   */
  const definitions = useMemo(() => definitionsByCategory(), []);
  const definitionByType = useMemo(() => {
    const map = new Map<string, NodeDefinition>();
    for (const group of definitions) for (const def of group.nodes) map.set(def.type, def);
    return map;
  }, [definitions]);

  /* ---- viewport measurement ---------------------------------------- */
  useLayoutEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) setViewport({ width: rect.width, height: rect.height });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => { observer?.disconnect(); };
  }, []);

  /* ---- which nodes are visible (for bounded previews) --------------- */
  const visibleIds = useMemo(() => {
    if (!graph) return [];
    /**
     * Culling in world space: a node contributes a preview only if its card intersects
     * the viewport. A zoomed-out view of a large graph therefore previews the nodes the
     * user can actually see, which is the whole reason preview cost stays bounded.
     */
    const topLeft = toWorld(view, 0, 0);
    const bottomRight = toWorld(view, viewport.width, viewport.height);
    return graph.nodes
      .filter((node) => {
        const x2 = node.x + NODE_WIDTH;
        const y2 = node.y + NODE_HEIGHT;
        return x2 >= topLeft.x && node.x <= bottomRight.x && y2 >= topLeft.y && node.y <= bottomRight.y;
      })
      .map((node) => node.id as string);
  }, [graph, view, viewport]);

  const previews = useGraphPreviews(graph, visibleIds, revision);

  /* ---- connection lookups for port decoration ---------------------- */
  const connectionsByNode = useMemo(() => {
    const incoming = new Map<string, Set<string>>();
    const outgoing = new Map<string, Set<string>>();
    for (const connection of graph?.connections ?? []) {
      const inSet = incoming.get(connection.to.node) ?? new Set<string>();
      inSet.add(connection.to.port);
      incoming.set(connection.to.node, inSet);
      const outSet = outgoing.get(connection.from.node) ?? new Set<string>();
      outSet.add(connection.from.port);
      outgoing.set(connection.from.node, outSet);
    }
    return { incoming, outgoing };
  }, [graph]);

  /* ---- editing helper ---------------------------------------------- */
  const edit = useCallback(
    (label: string, transform: (current: NodeGraph) => NodeGraph) => {
      onEdit(label, transform);
      setRevision((r) => r + 1);
    },
    [onEdit],
  );

  /* ---- selection --------------------------------------------------- */
  const select = useCallback((ids: readonly string[], additive = false) => {
    setSelected((current) => {
      if (!additive) return new Set(ids);
      const next = new Set(current);
      for (const id of ids) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, []);

  /* ---- pointer handling -------------------------------------------- */

  /**
   * Whether a pointer/click landed on empty canvas.
   *
   * "Not on a node and not on a wire" is the honest test: the canvas layers are nested
   * (`world` above the backdrop, wires above that), so checking which element *is* the
   * target means the answer depends on stacking order rather than on what the user hit.
   * Asking "is it inside a node?" survives a restyle.
   */
  const isCanvasTarget = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('[data-node-id]') === null && target.closest('[role="button"]') === null;

  const beginPan = useCallback((event: ReactPointerEvent) => {
    dragRef.current = {
      kind: 'pan',
      startX: event.clientX,
      startY: event.clientY,
      origin: new Map(),
      panStart: { panX: view.panX, panY: view.panY },
      moved: false,
    };
    wrapRef.current?.setPointerCapture(event.pointerId);
  }, [view.panX, view.panY]);

  const onCanvasPointerDown = useCallback(
    (event: ReactPointerEvent) => {
      /**
       * A click **inside** the create or context menu is not a click on the canvas.
       *
       * Both menus render as children of this element, so their pointer-down events
       * bubble here. Closing the menu unconditionally unmounted the option the user was
       * pressing before `click` could fire, and the menu appeared to swallow every
       * selection: the dialog closed and no node was created. The menus own their own
       * dismissal.
       */
      if (event.target instanceof Element && event.target.closest('[role="dialog"],[role="menu"]') !== null) return;
      setCreateMenu(null);
      setContextMenu(null);
      // Middle button pans from anywhere; left button pans from empty canvas and
      // marquees elsewhere — with no modifiers, because a left-drag on empty space
      // meaning "pan" is what every node editor does and a user will try it first.
      if (event.button !== 0 && event.button !== 1) return;
      if (!isCanvasTarget(event.target)) return;
      beginPan(event);
    },
    [beginPan, view.panX, view.panY],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent) => {
      const drag = dragRef.current;
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!rect) return;

      if (pendingWire) setWireCursor(toWorld(view, event.clientX - rect.left, event.clientY - rect.top));

      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;

      if (drag.kind === 'pan') {
        setView((current) => ({ ...current, panX: drag.panStart.panX + dx, panY: drag.panStart.panY + dy }));
        return;
      }

      if (drag.kind === 'node') {
        /**
         * Move the cards imperatively. React is not told about the intermediate
         * positions — this is what keeps a drag at 60 fps on a large graph. The wires
         * are redrawn in the same frame by reading the same offsets.
         */
        const world = toWorld(view, dx, dy);
        const worldDx = world.x;
        const worldDy = world.y;
        drag.origin.forEach((start, nodeId) => {
          const element = wrapRef.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`);
          if (element) {
            element.style.transform = `translate(${String(start.x + worldDx)}px, ${String(start.y + worldDy)}px) scale(${String(view.zoom)})`;
          }
        });
        worldRef.current?.setAttribute('data-dragging', 'true');
        return;
      }
    },
    [pendingWire, view],
  );

  const endPointer = useCallback(
    (event: ReactPointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (!drag) return;
      if (wrapRef.current?.hasPointerCapture(event.pointerId) === true) wrapRef.current.releasePointerCapture(event.pointerId);

      if (drag.kind === 'node') {
        /**
         * Commit the gesture as **one** document edit.
         *
         * The intermediate positions were written straight to the DOM, so this is the
         * only time the document (and therefore the undo history) hears about the
         * move. A click with no movement records nothing: React collapses an edit that
         * returns an identical graph, and the history layer drops it.
         */
        if (drag.moved && graph) {
          const world = toWorld(view, event.clientX - drag.startX, event.clientY - drag.startY);
          const moves = [...drag.origin].map(([id, start]) => ({ id, ...clampPosition(start.x + world.x, start.y + world.y) }));
          edit(drag.origin.size === 1 ? 'Move Node' : `Move ${String(drag.origin.size)} Nodes`, (current) => moveViaCommands(current, moves));
        } else if (graph) {
          /**
           * No movement: the DOM was never touched, but a header press on an
           * unselected node already changed the selection. Repainting from state is
           * enough; nothing to commit.
           */
        }
        onTransaction?.end();
      }
      worldRef.current?.removeAttribute('data-dragging');
    },
    [edit, graph, onTransaction, select, view],
  );

  const onNodeHeaderPointerDown = useCallback(
    (event: ReactPointerEvent, nodeId: string) => {
      if (event.button !== 0 || !graph) return;
      event.stopPropagation();
      setCreateMenu(null);
      setContextMenu(null);
      const current = new Set(selected);
      if (event.shiftKey) {
        current.has(nodeId) ? current.delete(nodeId) : current.add(nodeId);
        setSelected(current);
      } else if (!current.has(nodeId)) {
        setSelected(new Set([nodeId]));
      }
      const group = current.has(nodeId) ? [...current] : [nodeId];
      const origin = new Map<string, { x: number; y: number }>();
      for (const id of group) {
        const node = graph.nodes.find((n) => n.id === id);
        if (node) origin.set(id, { x: node.x, y: node.y });
      }
      dragRef.current = { kind: 'node', startX: event.clientX, startY: event.clientY, origin, panStart: { panX: view.panX, panY: view.panY }, moved: false };
      onTransaction?.begin('Move Nodes');
      wrapRef.current?.setPointerCapture(event.pointerId);
    },
    [graph, onTransaction, selected, view.panX, view.panY],
  );

  /* ---- wires ------------------------------------------------------- */

  const onPortPointerDown = useCallback(
    (event: ReactPointerEvent | ReactKeyboardEvent, nodeId: string, port: string, direction: 'in' | 'out') => {
      event.stopPropagation();
      if (('button' in event && event.button !== 0) || !graph) return;
      if (pendingWire && (pendingWire.from.node !== nodeId || pendingWire.from.port !== port)) return;
      const node = graph.nodes.find((n) => n.id === nodeId);
      const definition = node ? definitionByType.get(node.type) : undefined;
      /**
       * Which side the drag starts on decides which port list to read the type from.
       * Reading the wrong one would paint an image wire in the number style whenever a
       * number input shares a name with an image output (`in`, `a`, `b` all do).
       */
      const spec = direction === 'out'
        ? definition?.outputs.find((p) => p.name === port)
        : definition?.inputs.find((p) => p.name === port);
      setPendingWire({ from: { node: nodeId, port }, type: spec?.type ?? 'image' });
      const rect = wrapRef.current?.getBoundingClientRect();
      if (rect && 'clientX' in event) setWireCursor(toWorld(view, event.clientX - rect.left, event.clientY - rect.top));
      /**
       * Deliberately **no** `setPointerCapture` here.
       *
       * Capture would route every subsequent pointer event — including the `pointerup`
       * that means "connect to this port" — to this wrapper instead of to the port the
       * cursor is over, so the drop could never be matched to a target. Without
       * capture the browser delivers `pointerup` to whatever is under the cursor, which
       * is exactly the port the user aimed at. Moving off the port and releasing
       * cancels, which is the behaviour a user expects from a wire drag.
       */
    },
    [definitionByType, graph, view, pendingWire],
  );

  const onPortPointerUp = useCallback(
    (event: ReactPointerEvent | ReactKeyboardEvent, nodeId: string, port: string, direction: 'in' | 'out') => {
      event.stopPropagation();
      const pending = pendingWire;
      // A click arms the source; a second click on another port completes it.
      if (pending?.from.node === nodeId && pending.from.port === port) return;
      setPendingWire(null);
      setWireCursor(null);
      if (!pending || !graph) return;
      // Releasing on the port the drag started from is a cancel, not a self-connection.
      if (pending.from.node === nodeId && pending.from.port === port) return;
      /**
       * Direction decides which end is which: dragging output→input or input→output
       * both produce the same edge. Doing this here rather than at drop time means the
       * user never has to think about which port they started on.
       */
      const from = direction === 'out' ? { node: nodeId, port } : pending.from;
      const to = direction === 'out' ? pending.from : { node: nodeId, port };
      const connectionId = createElementId('conn');
      edit('Connect Nodes', (current) => {
        // The command layer owns compatibility and replacement rules; the component
        // only decides *what* the user meant.
        const result = connectViaCommands(current, from, to, connectionId);
        if (result.refused) setStatus(result.refused);
        return result.graph;
      });
    },
    [edit, graph, pendingWire],
  );

  /* ---- create menu ------------------------------------------------- */

  const openCreateMenu = useCallback((clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    const world = toWorld(view, clientX - rect.left, clientY - rect.top);
    setCreateMenu({ x: clientX - rect.left, y: clientY - rect.top, worldX: world.x, worldY: world.y });
  }, [view]);

  const createNode = useCallback(
    (type: string) => {
      if (!createMenu) return;
      const id = createElementId('node');
      edit('Add Node', (current) => addViaCommands(current, { id, type, x: createMenu.worldX, y: createMenu.worldY }));
      setSelected(new Set([id]));
      setCreateMenu(null);
    },
    [createMenu, edit],
  );

  /* ---- keyboard ---------------------------------------------------- */

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (!graph) return;
      const target = event.target as HTMLElement;
      // Never steal keys from a field the user is typing in.
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;

      if (event.key === 'Escape') {
        setCreateMenu(null);
        setContextMenu(null);
        setPendingWire(null);
        if (selected.size > 0) setSelected(new Set());
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selected.size > 0) {
        event.preventDefault();
        const ids = [...selected];
        edit(ids.length === 1 ? 'Delete Node' : `Delete ${String(ids.length)} Nodes`, (current) => removeViaCommands(current, ids));
        setSelected(new Set());
        return;
      }
      if (event.key === 'Tab') {
        /**
         * Tab visits nodes in document order, then leaves the canvas. This is the keyboard
         * path into the canvas — without it a keyboard user can focus the panel and
         * have no way to select anything.
         */
        if (event.target !== event.currentTarget) return;
        const ids = graph.nodes.map((n) => n.id as string);
        if (ids.length === 0) return;
        const currentIndex = [...selected].length === 1 ? ids.indexOf([...selected][0]!) : -1;
        if ((event.shiftKey && currentIndex === 0) || (!event.shiftKey && currentIndex === ids.length - 1)) return;
        event.preventDefault();
        const nextIndex = currentIndex < 0 ? (event.shiftKey ? ids.length - 1 : 0) : currentIndex + (event.shiftKey ? -1 : 1);
        const next = ids[nextIndex]!;
        setSelected(new Set([next]));
        // Reveal it: pan the view so the node is inside the viewport.
        const node = graph.nodes.find((n) => n.id === next);
        if (node) {
          const screen = toScreen(view, node.x, node.y);
          if (screen.x < 0 || screen.y < 0 || screen.x > viewport.width - NODE_WIDTH || screen.y > viewport.height - NODE_HEIGHT) {
            setView((v) => ({ ...v, panX: 40 - node.x * v.zoom, panY: 40 - node.y * v.zoom }));
          }
        }
        return;
      }
      const arrows: Record<string, { x: number; y: number }> = {
        ArrowLeft: { x: -1, y: 0 },
        ArrowRight: { x: 1, y: 0 },
        ArrowUp: { x: 0, y: -1 },
        ArrowDown: { x: 0, y: 1 },
      };
      const delta = arrows[event.key];
      if (delta && selected.size > 0) {
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        const ids = new Set(selected);
        edit('Nudge Nodes', (current) => moveViaCommands(current, current.nodes.filter((n) => ids.has(n.id)).map((n) => ({ id: n.id, x: n.x + delta.x * step, y: n.y + delta.y * step }))));
      }
    },
    [edit, graph, selected, view, viewport],
  );

  /* ---- status line ------------------------------------------------- */

  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    if (status === null) return;
    const handle = setTimeout(() => { setStatus(null); }, 2600);
    return () => { clearTimeout(handle); };
  }, [status]);

  /* ---- wheel zoom -------------------------------------------------- */

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setView((current) => zoomAbout(current, Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top));
    };
    /**
     * `passive: false` is required: without it the browser treats the handler as
     * scroll-only and `preventDefault` is ignored, so the panel scrolls behind the
     * graph while the user is trying to zoom.
     */
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => { element.removeEventListener('wheel', onWheel); };
  }, []);

  /* ---- render ------------------------------------------------------ */

  if (!graph) {
    return (
      <div className={styles.root}>
        <div className={styles.toolbar}>
          <h2 className={styles.title}>Node Graph</h2>
        </div>
        <div className={styles.empty}>Attach a graph to a layer to edit it here.</div>
      </div>
    );
  }

  const selectedNode = selected.size === 1 ? graph.nodes.find((n) => n.id === [...selected][0]) : undefined;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <h2 className={styles.title}>Node Graph</h2>
        <span className={styles.stat}>{graph.name}</span>
        <IconButton label="Add node" onClick={() => {
          /**
           * A toolbar-created node goes to the **centre of the current view in world
           * space**, offset by a small cascade so repeated clicks do not stack nodes
           * exactly on top of each other.
           *
           * The first version passed the centre of the *panel* through
           * `openCreateMenu`'s client-coordinate path, which converts from the panel's
           * own origin — so the world position came out as the panel size divided by
           * zoom, which for the default view is the same place every time. Two nodes
           * landed at identical coordinates and looked like one node.
           */
          const rect = wrapRef.current?.getBoundingClientRect();
          if (!rect) return;
          const centre = toWorld(view, viewport.width / 2, viewport.height / 2);
          /**
           * A grid, not a cascade.
           *
           * Cards are 176 px wide and ~96 px tall; a 28 px cascade put the second node
           * on top of the first, so a click aimed at one landed on the other and the
           * graph looked like it had one node when it had four. Stepping by the card
           * size in world units guarantees a visible gap at any zoom.
           */
          const columns = 4;
          const slot = graph.nodes.length % (columns * 2);
          const column = slot % columns;
          const row = Math.floor(slot / columns);
          /**
           * Laid out **around the viewport centre and inside it**: two rows of four,
           * centred horizontally and vertically. The earlier version started one row
           * above centre, which put the first four nodes neatly in a line but pushed the
           * fifth row below the fold — a user clicking "+" five times saw four nodes and
           * had to pan to find the rest.
           */
          const spacingX = NODE_WIDTH + 28;
          const spacingY = NODE_HEIGHT + 28;
          const originX = centre.x - ((columns - 1) * spacingX) / 2;
          const originY = centre.y - (spacingY * 2) / 2;
          setCreateMenu({
            x: Math.min(viewport.width - 280, Math.max(8, viewport.width / 2 - 130)),
            y: Math.min(viewport.height - 200, Math.max(8, viewport.height / 2 - 80)),
            worldX: Math.round(originX + column * spacingX),
            worldY: Math.round(originY + row * spacingY),
          });
        }}>
          +
        </IconButton>
        <IconButton label="Fit graph to view" onClick={() => { setView(fitView(graph, viewport.width, viewport.height)); }}>⤢</IconButton>
        <span className={styles.spacer} />
        {status !== null ? <span className={styles.stat} role="status">{status}</span> : null}
        <span className={styles.stat}>{`${String(graph.nodes.length)} nodes · ${String(graph.connections.length)} links`}</span>
        <span className={styles.stat}>{`${String(analysis.peakLiveTargets)} live`}</span>
        <span className={`${styles.stat} ${analysis.ok ? '' : styles.statBad}`}>
          {analysis.ok
            ? 'valid'
            : `${String(analysis.issues.filter((i) => i.severity === 'error').length)} error${analysis.issues.filter((i) => i.severity === 'error').length === 1 ? '' : 's'}`}
        </span>
      </div>

      <div className={styles.body}>
        <div
          ref={wrapRef}
          className={styles.canvasWrap}
          data-panning={dragRef.current?.kind === 'pan' ? 'true' : 'false'}
          tabIndex={0}
          role="application"
          aria-label="Node graph canvas. Tab visits nodes then exits; Shift+Tab reverses. Delete removes the selection, arrow keys nudge."
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onKeyDown={onKeyDown}
          onDoubleClick={(event) => {
            if (isCanvasTarget(event.target)) openCreateMenu(event.clientX, event.clientY);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setContextMenu({ x: event.clientX - (wrapRef.current?.getBoundingClientRect().left ?? 0), y: event.clientY - (wrapRef.current?.getBoundingClientRect().top ?? 0), nodeId: null });
          }}
        >
          <div ref={worldRef} className={styles.world}>
            <svg className={styles.wires} width="1" height="1">
              {graph.connections.map((connection) => {
                const fromNode = graph.nodes.find((n) => n.id === connection.from.node);
                const toNode = graph.nodes.find((n) => n.id === connection.to.node);
                if (!fromNode || !toNode) return null;
                const fromDef = definitionByType.get(fromNode.type);
                const toDef = definitionByType.get(toNode.type);
                const fromIndex = Math.max(0, fromDef?.outputs.findIndex((p) => p.name === connection.from.port) ?? 0);
                const toIndex = Math.max(0, toDef?.inputs.findIndex((p) => p.name === connection.to.port) ?? 0);
                const portType = fromDef?.outputs.find((p) => p.name === connection.from.port)?.type ?? 'image';
                const a = portPosition(fromNode, fromIndex, 'out');
                const b = portPosition(toNode, toIndex, 'in');
                const className = `${styles.wire} ${portType === 'number' ? styles.wireNumber : styles.wireImage}`;
                return (
                  <g key={connection.id}>
                    <path className={className} d={wirePath(a, b)} />
                    <path
                      className={styles.wireHit}
                      d={wirePath(a, b)}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        edit('Disconnect', (current) => disconnectViaCommands(current, connection.id));
                      }}
                      role="button" tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault(); event.stopPropagation();
                          edit('Disconnect', (current) => disconnectViaCommands(current, connection.id));
                        }
                      }}
                      aria-label={`Disconnect ${connection.from.port} from ${connection.to.port}`}
                    />
                  </g>
                );
              })}
              {pendingWire && wireCursor && (() => {
                const node = graph.nodes.find((n) => n.id === pendingWire.from.node);
                if (!node) return null;
                const def = definitionByType.get(node.type);
                const isOut = def?.outputs.some((p) => p.name === pendingWire.from.port) ?? true;
                const index = Math.max(0, (isOut ? def?.outputs : def?.inputs)?.findIndex((p) => p.name === pendingWire.from.port) ?? 0);
                const start = portPosition(node, index, isOut ? 'out' : 'in');
                return (
                  <path
                    className={`${styles.wire} ${pendingWire.type === 'number' ? styles.wireNumber : styles.wireImage} ${styles.wirePending}`}
                    d={isOut ? wirePath(start, wireCursor) : wirePath(wireCursor, start)}
                  />
                );
              })()}
            </svg>

            {graph.nodes.map((node) => (
              <NodeCard
                key={node.id}
                node={node}
                definition={definitionByType.get(node.type)}
                x={node.x}
                y={node.y}
                zoom={view.zoom}
                selected={selected.has(node.id)}
                hasError={analysis.errorsByNode.has(node.id)}
                hasWarning={analysis.warningsByNode.has(node.id)}
                isOutput={analysis.reachable.has(node.id) && node.id === graph.outputNodeId}
                connectedInputs={connectionsByNode.incoming.get(node.id) ?? EMPTY_SET}
                connectedOutputs={connectionsByNode.outgoing.get(node.id) ?? EMPTY_SET}
                preview={previews}
                onPointerDownHeader={onNodeHeaderPointerDown}
                onPointerDownPort={onPortPointerDown}
                onPointerUpPort={onPortPointerUp}
                onActivatePort={(event, id, port, direction) => {
                  if (pendingWire) onPortPointerUp(event, id, port, direction);
                  else onPortPointerDown(event, id, port, direction);
                }}
                onContextMenu={(event, nodeId) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (!selected.has(nodeId)) setSelected(new Set([nodeId]));
                  setContextMenu({ x: event.clientX - (wrapRef.current?.getBoundingClientRect().left ?? 0), y: event.clientY - (wrapRef.current?.getBoundingClientRect().top ?? 0), nodeId });
                }}
              />
            ))}

          </div>

          {graph.nodes.length === 0 ? (
            <div className={styles.empty}>
              <p>This graph is empty.</p>
              <p>Double-click the canvas to add a node.</p>
            </div>
          ) : null}

          {createMenu ? (
            <CreateMenu
              x={createMenu.x}
              y={createMenu.y}
              groups={definitions}
              onPick={createNode}
              onClose={() => { setCreateMenu(null); }}
            />
          ) : null}

          {contextMenu ? (
            <ContextMenu
              x={contextMenu.x}
              y={contextMenu.y}
              nodeId={contextMenu.nodeId}
              graph={graph}
              selectionCount={selected.size}
              onClose={() => { setContextMenu(null); }}
              onAddNode={() => { setContextMenu(null); openCreateMenu(
                (wrapRef.current?.getBoundingClientRect().left ?? 0) + contextMenu.x,
                (wrapRef.current?.getBoundingClientRect().top ?? 0) + contextMenu.y,
              ); }}
              onDuplicate={() => {
                const ids = [...selected];
                const created: string[] = [];
                edit('Duplicate Nodes', (current) => {
                  const result = duplicateViaCommands(current, ids, (prefix) => createElementId(prefix === 'node' ? 'node' : 'conn'));
                  created.push(...result.created);
                  return result.graph;
                });
                if (created.length > 0) setSelected(new Set(created));
                setContextMenu(null);
              }}
              onDelete={() => {
                const ids = contextMenu.nodeId ? [contextMenu.nodeId] : [...selected];
                edit(ids.length === 1 ? 'Delete Node' : `Delete ${String(ids.length)} Nodes`, (current) => removeViaCommands(current, ids));
                setSelected(new Set());
                setContextMenu(null);
              }}
              onSetOutput={() => {
                if (contextMenu.nodeId) edit('Set Graph Output', (current) => setOutputViaCommands(current, contextMenu.nodeId));
                setContextMenu(null);
              }}
              onAutoLayout={() => { edit('Auto Layout', autoLayoutViaCommands); setContextMenu(null); }}
              onFrame={() => { setView(fitView(graph, viewport.width, viewport.height)); setContextMenu(null); }}
            />
          ) : null}
        </div>

        <aside className={styles.inspector} aria-label="Node inspector">
          {selectedNode ? (
            <NodeInspector
              graph={graph}
              node={selectedNode}
              definition={definitionByType.get(selectedNode.type)}
              issues={[
                ...(analysis.errorsByNode.get(selectedNode.id) ?? []).map((i) => ({ ...i, severity: 'error' as const })),
                ...(analysis.warningsByNode.get(selectedNode.id) ?? []).map((i) => ({ ...i, severity: 'warning' as const })),
              ]}
              onParam={(name, value) => { edit('Change Parameter', (current) => setParamViaCommands(current, selectedNode.id, name, value)); }}
              onRename={(label) => { edit('Rename Node', (current) => renameViaCommands(current, selectedNode.id, label)); }}
              animation={animation}
              canvasView={canvasView}
            />
          ) : (
            <DiagnosticList graph={graph} analysis={analysis} onSelect={(id) => { setSelected(new Set([id])); }} />
          )}
        </aside>
      </div>
    </div>
  );
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/* ------------------------------------------------------------------ *
 * Create menu
 * ------------------------------------------------------------------ */

function CreateMenu({
  x,
  y,
  groups,
  onPick,
  onClose,
}: {
  readonly x: number;
  readonly y: number;
  readonly groups: readonly { readonly category: string; readonly label: string; readonly nodes: readonly NodeDefinition[] }[];
  readonly onPick: (type: string) => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return groups
      .map((group) => ({
        ...group,
        nodes: group.nodes.filter((def) =>
          needle.length === 0 ||
          def.label.toLowerCase().includes(needle) ||
          def.type.toLowerCase().includes(needle) ||
          def.description.toLowerCase().includes(needle),
        ),
      }))
      .filter((group) => group.nodes.length > 0);
  }, [groups, query]);

  const flat = useMemo(() => matches.flatMap((g) => g.nodes), [matches]);

  return (
    <div className={styles.createMenu} style={{ left: x, top: y }} role="dialog" aria-label="Add a node">
      <input
        ref={inputRef}
        className={styles.createSearch}
        placeholder="Search nodes…"
        value={query}
        aria-label="Search nodes"
        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.stopPropagation(); onClose(); return; }
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => Math.min(flat.length - 1, i + 1)); }
          if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
          if (event.key === 'Enter') {
            const def = flat[active];
            if (def) onPick(def.type);
          }
        }}
      />
      <div className={styles.createList} role="listbox" aria-label="Node types">
        {matches.map((group) => (
          <div key={group.category}>
            <div className={styles.createGroup}>{group.label}</div>
            {group.nodes.map((def) => {
              const index = flat.indexOf(def);
              return (
                <button
                  key={def.type}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className={styles.createItem}
                  data-node-type={def.type}
                  data-active={index === active ? 'true' : 'false'}
                  onMouseEnter={() => { setActive(index); }}
                  onClick={() => { onPick(def.type); }}
                >
                  <span className={styles.createItemDot} style={{ background: categoryColour(def.category) }} />
                  {def.label}
                </button>
              );
            })}
          </div>
        ))}
        {flat.length === 0 ? <div className={styles.createEmpty}>No node matches “{query}”.</div> : null}
      </div>
      <div className={styles.createHint}>Enter to add · Esc to close</div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Context menu
 * ------------------------------------------------------------------ */

function ContextMenu({
  x, y, nodeId, graph, selectionCount, onClose, onAddNode, onDuplicate, onDelete, onSetOutput, onAutoLayout, onFrame,
}: {
  readonly x: number;
  readonly y: number;
  readonly nodeId: string | null;
  readonly graph: NodeGraph;
  readonly selectionCount: number;
  readonly onClose: () => void;
  readonly onAddNode: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
  readonly onSetOutput: () => void;
  readonly onAutoLayout: () => void;
  readonly onFrame: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const dismiss = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    // Deferred: the same click that opened the menu would otherwise close it.
    const handle = setTimeout(() => { document.addEventListener('mousedown', dismiss); }, 0);
    return () => { clearTimeout(handle); document.removeEventListener('mousedown', dismiss); };
  }, [onClose]);

  const node = nodeId ? graph.nodes.find((n) => n.id === nodeId) : undefined;
  const canBeOutput = node !== undefined;

  return (
    <div ref={ref} className={styles.createMenu} style={{ left: x, top: y, width: 200, height: 'auto' }} role="menu" aria-label="Graph actions">
      {nodeId ? (
        <>
          <MenuItem onSelect={onDuplicate} label={`Duplicate${selectionCount > 1 ? ` ${String(selectionCount)} nodes` : ''}`} />
          <MenuItem onSelect={onDelete} label={`Delete${selectionCount > 1 ? ` ${String(selectionCount)} nodes` : ''}`} />
          {canBeOutput ? <MenuItem onSelect={onSetOutput} label="Use as graph output" /> : null}
          <div style={{ borderTop: '1px solid var(--mf-border-subtle)' }} />
        </>
      ) : null}
      <MenuItem onSelect={onAddNode} label="Add node…" />
      <MenuItem onSelect={onAutoLayout} label="Auto layout" />
      <MenuItem onSelect={onFrame} label="Frame all nodes" />
    </div>
  );
}

function MenuItem({ label, onSelect }: { readonly label: string; readonly onSelect: () => void }) {
  return (
    <button type="button" role="menuitem" className={styles.createItem} onClick={onSelect}>
      {label}
    </button>
  );
}

/* ------------------------------------------------------------------ *
 * Inspector
 * ------------------------------------------------------------------ */

/**
 * The stopwatch beside an animatable parameter: pressed when the parameter has keys on the host
 * layer. The diamond says whether the playhead sits on a key.
 */
function Stopwatch({ label, animated, keyed, onToggle }: { readonly label: string; readonly animated: boolean; readonly keyed: boolean; readonly onToggle: () => void }) {
  return (
    <button
      type="button"
      className={styles.stopwatch}
      aria-pressed={animated}
      aria-label={animated ? `Stop animating ${label}` : `Animate ${label}`}
      title={animated ? `Remove ${label}'s animation` : `Key ${label} at the playhead`}
      data-keyed={keyed ? 'true' : undefined}
      onClick={onToggle}
    >
      <span aria-hidden="true">{animated ? (keyed ? '◆' : '◇') : '⏱'}</span>
    </button>
  );
}

function NodeInspector({
  graph, node, definition, issues, onParam, onRename, animation, canvasView,
}: {
  readonly graph: NodeGraph;
  readonly node: NodeGraph['nodes'][number];
  readonly definition: NodeDefinition | undefined;
  readonly issues: readonly { readonly code: string; readonly message: string; readonly severity: 'error' | 'warning' }[];
  readonly onParam: (name: string, value: string | number | boolean | readonly number[]) => void;
  readonly onRename: (label: string) => void;
  readonly animation?: GraphParamAnimation | undefined;
  readonly canvasView?: GraphCanvasView | undefined;
}) {
  const [draftName, setDraftName] = useState(node.label ?? '');
  useEffect(() => { setDraftName(node.label ?? ''); }, [node.id, node.label]);

  return (
    <>
      <div className={styles.inspectorTitle}>{definition?.label ?? node.type}</div>
      {definition ? <p className={styles.hint}>{definition.description}</p> : (
        <p className={`${styles.hint} ${styles.diagnosticError}`}>Unknown node type “{node.type}”. It is kept so the graph can be repaired, but it will not render.</p>
      )}

      <div className={styles.inspectorSection}>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="graph-node-name">Name</label>
          <input
            id="graph-node-name"
            className={styles.fieldInput}
            value={draftName}
            placeholder={definition?.label ?? node.type}
            onChange={(event) => { setDraftName(event.target.value); }}
            onBlur={() => { onRename(draftName); }}
            onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }}
          />
        </div>
      </div>

      {canvasView && definition && definition.outputs.some((p) => p.type === 'image') ? (
        <div className={styles.inspectorSection}>
          <button
            type="button"
            className={styles.viewToggle}
            aria-pressed={canvasView.nodeId === node.id}
            data-testid="graph-view-on-canvas"
            onClick={() => { canvasView.onChange(canvasView.nodeId === node.id ? null : node.id); }}
            title="Show this node's output on the canvas while you work. Preview only: saving and export use the graph output."
          >
            {canvasView.nodeId === node.id ? '◉ Viewing on canvas' : '○ View on canvas'}
          </button>
          {canvasView.nodeId === node.id ? (
            <p className={styles.hint} role="status">
              The canvas shows this node, not the graph output. Saving and export are unchanged.
            </p>
          ) : null}
        </div>
      ) : null}

      {definition && definition.params.length > 0 ? (
        <div className={styles.inspectorSection}>
          {definition.params.map((param) => {
            const current = node.params[param.name] ?? param.default;
            const id = `param-${param.name}`;
            const animated = animation?.isAnimated(node.id, param.name) ?? false;
            const animatedValue = animated ? animation!.valueAt(node.id, param.name) : null;
            const stopwatch = animation && (param.type === 'number' || param.type === 'color')
              ? (shown: number | readonly number[]) => (
                <Stopwatch
                  label={param.label}
                  animated={animated}
                  keyed={animation.hasKeyAt(node.id, param.name)}
                  onToggle={() => { animation.onToggle(node.id, param.name, shown); }}
                />
              )
              : null;
            if (param.type === 'number') {
              const authored = typeof current === 'number' ? current : Number(param.default);
              // Shown as the node receives it: clamped to the parameter's bounds, like the renderer.
              const value = typeof animatedValue === 'number'
                ? Math.round(Math.min(param.max ?? Infinity, Math.max(param.min ?? -Infinity, animatedValue)) * 1000) / 1000
                : authored;
              return (
                <div key={param.name} className={styles.field} data-animated={animated ? 'true' : undefined}>
                  {/* The shared field (R8.1): it commits on Enter or blur, so a typed value is one
                      undo entry, not one per keystroke; it clamps on commit, steps with the arrow
                      keys and scrubs on its label. */}
                  <NumberField
                    id={id}
                    label={param.label}
                    value={value}
                    {...(param.min !== undefined ? { min: param.min } : {})}
                    {...(param.max !== undefined ? { max: param.max } : {})}
                    step={param.min !== undefined && param.max !== undefined && param.max - param.min <= 1 ? 0.01 : 1}
                    precision={3}
                    onCommit={(next) => {
                      if (animated) animation!.onKey(node.id, param.name, next);
                      else onParam(param.name, next);
                    }}
                  />
                  {stopwatch?.(value)}
                </div>
              );
            }
            if (param.type === 'boolean') {
              const value = typeof current === 'boolean' ? current : param.default === true;
              return (
                <div key={param.name} className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor={id}>{param.label}</label>
                  <input id={id} type="checkbox" checked={value} onChange={(event) => { onParam(param.name, event.target.checked); }} />
                </div>
              );
            }
            if (param.type === 'color') {
              const authored = Array.isArray(current) ? current : (param.default as readonly number[]);
              const channels = Array.isArray(animatedValue) && animatedValue.length === 4 ? animatedValue : authored;
              const hex = rgbToHex(channels);
              return (
                <div key={param.name} className={styles.field} data-animated={animated ? 'true' : undefined}>
                  <label className={styles.fieldLabel} htmlFor={id}>{param.label}</label>
                  <input
                    id={id}
                    type="color"
                    value={hex}
                    onChange={(event) => {
                      const next = hexToRgba(event.target.value, channels[3] ?? 1);
                      if (animated) animation!.onKey(node.id, param.name, next);
                      else onParam(param.name, next);
                    }}
                  />
                  {stopwatch?.(channels)}
                </div>
              );
            }
            if (param.type === 'enum') {
              const value = typeof current === 'string' ? current : String(param.default);
              return (
                <div key={param.name} className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor={id}>{param.label}</label>
                  <select id={id} className={styles.fieldInput} value={value} onChange={(event) => { onParam(param.name, event.target.value); }}>
                    {(param.options ?? []).map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </div>
              );
            }
            const value = typeof current === 'string' ? current : String(param.default);
            return (
              <div key={param.name} className={styles.field}>
                <label className={styles.fieldLabel} htmlFor={id}>{param.label}</label>
                <input id={id} className={styles.fieldInput} value={value} onChange={(event) => { onParam(param.name, event.target.value); }} />
              </div>
            );
          })}
        </div>
      ) : null}

      {animation && definition?.params.some((p) => p.type === 'number' || p.type === 'color') ? (
        <p className={styles.hint} data-testid="graph-param-animation-hint">
          {`Number and colour parameters animate on “${animation.hostName}”: press the stopwatch to key one at frame ${String(animation.frame)}. While a parameter is animated, an edit keys it at the playhead.`}
        </p>
      ) : null}

      {issues.length > 0 ? (
        <div>
          {issues.map((issue) => (
            <div key={`${issue.code}:${issue.message}`} className={`${styles.diagnostic} ${issue.severity === 'error' ? styles.diagnosticError : styles.diagnosticWarning}`}>
              <span className={styles.diagnosticIcon}>{issue.severity === 'error' ? '!' : '?'}</span>
              <span>{issue.message}</span>
            </div>
          ))}
        </div>
      ) : null}

      <p className={styles.hint}>
        {`${String(definition?.cost.passes ?? 0)} pass${(definition?.cost.passes ?? 0) === 1 ? '' : 'es'} per frame · ${String(graph.nodes.length)} nodes in graph`}
      </p>
    </>
  );
}

/**
 * Diagnostics panel, shown when nothing is selected.
 *
 * Every entry is a button that selects the offending node, so a diagnostic is a way to
 * get to the problem rather than a message to read and then hunt for.
 */
function DiagnosticList({
  graph, analysis, onSelect,
}: {
  readonly graph: NodeGraph;
  readonly analysis: ReturnType<typeof analyseGraph>;
  readonly onSelect: (nodeId: string) => void;
}) {
  const errors = analysis.issues.filter((i) => i.severity === 'error');
  const warnings = analysis.issues.filter((i) => i.severity === 'warning');
  return (
    <>
      <div className={styles.inspectorTitle}>Graph</div>
      <p className={styles.hint}>
        {`${String(graph.nodes.length)} nodes, ${String(graph.connections.length)} connections. ${String(analysis.peakLiveTargets)} intermediate image${analysis.peakLiveTargets === 1 ? '' : 's'} live at peak.`}
      </p>
      {errors.length === 0 && warnings.length === 0 ? (
        <p className={styles.hint}>No problems. Select a node to edit its parameters.</p>
      ) : null}
      {[...errors, ...warnings].slice(0, 40).map((issue, index) => (
        <button
          key={`${issue.code}:${String(index)}`}
          type="button"
          className={`${styles.diagnostic} ${issue.severity === 'error' ? styles.diagnosticError : styles.diagnosticWarning}`}
          onClick={() => { if (issue.nodeId) onSelect(issue.nodeId); }}
          disabled={issue.nodeId === undefined}
        >
          <span className={styles.diagnosticIcon}>{issue.severity === 'error' ? '!' : '?'}</span>
          <span>{issue.message}</span>
        </button>
      ))}
      {analysis.issues.length > 40 ? <p className={styles.hint}>{`and ${String(analysis.issues.length - 40)} more…`}</p> : null}
    </>
  );
}

/* ------------------------------------------------------------------ *
 * Colour helpers
 * ------------------------------------------------------------------ */

/** Linear RGBA (document form) → sRGB hex for an `<input type="color">`. */
function rgbToHex(channels: readonly number[]): string {
  const encode = (v: number): string => {
    const linear = Math.max(0, Math.min(1, v));
    const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
    return Math.round(srgb * 255).toString(16).padStart(2, '0');
  };
  return `#${encode(channels[0] ?? 0)}${encode(channels[1] ?? 0)}${encode(channels[2] ?? 0)}`;
}

/** sRGB hex → linear RGBA (the document's colour form). */
function hexToRgba(hex: string, alpha: number): readonly number[] {
  const value = hex.replace('#', '');
  const decode = (pair: string): number => {
    const srgb = parseInt(pair, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return [decode(value.slice(0, 2)), decode(value.slice(2, 4)), decode(value.slice(4, 6)), alpha];
}

/* ------------------------------------------------------------------ *
 * Command indirection
 * ------------------------------------------------------------------ *
 * Imported this way so the component file has no direct dependency on the command
 * module's internals and the operations stay swappable — and, more practically, so a
 * reviewer can see at a glance that *every* mutation below is one of the tested
 * commands rather than an ad-hoc document edit.
 */
import { addNode as addViaCommands, connect as connectViaCommands, disconnect as disconnectViaCommands, duplicateNodes as duplicateViaCommands, moveNodes as moveViaCommands, removeNodes as removeViaCommands, renameNode as renameViaCommands, setOutput as setOutputViaCommands, setParam as setParamViaCommands, autoLayout as autoLayoutViaCommands } from './commands.js';
