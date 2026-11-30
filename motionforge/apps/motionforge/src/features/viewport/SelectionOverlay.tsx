/**
 * Selection outline for the viewport.
 *
 * Drawn in **composition coordinates** on an SVG that shares the artboard's
 * transform. Because the coordinates are the same ones the renderer used, the
 * outline cannot drift from the pixels under zoom, pan or device pixel ratio —
 * there is no separate screen-space projection to keep in sync.
 *
 * The outline follows the *transformed* quad, so a rotated layer gets a rotated
 * outline rather than a misleading axis-aligned box.
 */
import type { NodeBounds } from './hitTest.js';
import styles from '../workspace/Viewport.module.css';

export interface SelectionOverlayProps {
  readonly bounds: NodeBounds | null;
  readonly width: number;
  readonly height: number;
  /** Layer name shown beside the outline. */
  readonly label: string | null;
  /**
   * Screen pixels per composition pixel.
   *
   * Handles and the label are *chrome*, not content: they must stay the same
   * size on screen whatever the zoom. Without this, a label rendered at 0.33x
   * becomes 3-4px tall and unreadable, and it would be useless at a glance —
   * which is the only reason it exists.
   */
  readonly zoom: number;
  /**
   * What kind of layer is selected ("Text", "Graph", "3D scene"…). Shown after the name so
   * the user can tell a graph layer from the solid it lives on, and exposed as `data-kind`.
   */
  readonly kind?: string | null;
}

/** Handle edge length in screen pixels. */
const HANDLE_PX = 7;
/** Label offset above the quad's top edge, in screen pixels. */
const LABEL_OFFSET_PX = 6;

export function SelectionOverlay({ bounds, width, height, label, zoom, kind = null }: SelectionOverlayProps) {
  if (!bounds) return null;

  // Convert screen-pixel chrome sizes into composition units for this zoom.
  const safeZoom = zoom > 0 ? zoom : 1;
  const handle = HANDLE_PX / safeZoom;
  const labelOffset = LABEL_OFFSET_PX / safeZoom;

  const points = bounds.corners.map((c) => `${String(c.x)},${String(c.y)}`).join(' ');
  const topLeft = bounds.corners[0]!;

  return (
    <svg
      className={styles['overlay']}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      data-testid="selection-overlay"
      data-selected={label !== null}
      data-kind={kind ?? undefined}
    >
      <polygon className={styles['selectionOutline']} points={points} />
      {bounds.corners.map((c, i) => (
        <rect
          key={i}
          className={styles['selectionHandle']}
          x={c.x - handle / 2}
          y={c.y - handle / 2}
          width={handle}
          height={handle}
        />
      ))}
      {label !== null && (
        <text
          className={styles['selectionLabel']}
          x={topLeft.x}
          y={topLeft.y - labelOffset}
          // A `font-size` in the CSS class would be interpreted as *user units*
          // and scaled by the viewBox — at 33% zoom an 11px label would render
          // at 3.6px. An inline style overrides the class, and dividing by the
          // zoom cancels the viewBox scale so the label is 11 screen px always. The halo
          // stroke has the same problem and the same fix: 3 screen px at any zoom.
          style={{ fontSize: `${String(11 / safeZoom)}px`, strokeWidth: `${String(3 / safeZoom)}px` }}
        >
          {label}
          {kind ? <tspan className={styles['selectionKind']}>{` · ${kind}`}</tspan> : null}
        </text>
      )}
    </svg>
  );
}
