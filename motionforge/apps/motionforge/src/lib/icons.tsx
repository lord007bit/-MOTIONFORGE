/**
 * Icon set. Hand-drawn 16px geometry on a 16-unit grid with a 1.5 stroke —
 * consistent weight matters more than variety. All icons are decorative:
 * the accessible name lives on the control, never on the SVG.
 */
import type { ReactElement } from 'react';

const Svg = ({ children }: { children: ReactElement | ReactElement[] }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

export const Icon = {
  Logo: () => (
    <svg className="mf-logo" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <rect x="0.75" y="0.75" width="16.5" height="16.5" rx="3" fill="var(--mf-accent-soft)" stroke="var(--mf-accent-border)" strokeWidth="1" />
      <path d="M5 12.5V5.5L9 9.6L13 5.5V12.5" stroke="var(--mf-accent)" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  New: () => <Svg><path d="M8 3v10M3 8h10" /></Svg>,
  Open: () => <Svg><path d="M2 4.5h4l1.2 1.5H14v7.5H2z" /><path d="M2 6h12" /></Svg>,
  Save: () => <Svg><path d="M3 2.5h8l2.5 2.5v8.5h-11z" /><path d="M5 2.5v4h5v-4M5 13.5v-4h6v4" /></Svg>,
  Undo: () => <Svg><path d="M4 7H10a3 3 0 010 6H7" /><path d="M6.2 4.8L4 7l2.2 2.2" /></Svg>,
  Redo: () => <Svg><path d="M12 7H6a3 3 0 000 6h3" /><path d="M9.8 4.8L12 7l-2.2 2.2" /></Svg>,
  Play: () => <Svg><path d="M5.5 3.8l7 4.2-7 4.2z" fill="currentColor" stroke="none" /></Svg>,
  Pause: () => <Svg><path d="M5.5 4v8M10.5 4v8" strokeWidth="2" /></Svg>,
  SkipStart: () => <Svg><path d="M4 4v8" /><path d="M12 4L6 8l6 4z" fill="currentColor" stroke="none" /></Svg>,
  SkipEnd: () => <Svg><path d="M12 4v8" /><path d="M4 4l6 4-6 4z" fill="currentColor" stroke="none" /></Svg>,
  Export: () => <Svg><path d="M8 10.5V2.5" /><path d="M5.2 5.3L8 2.5l2.8 2.8" /><path d="M2.5 9.5v3.2h11V9.5" /></Svg>,
  Layers: () => <Svg><path d="M8 2.5l5.5 3L8 8.5 2.5 5.5z" /><path d="M2.5 8.5L8 11.5l5.5-3" /></Svg>,
  Project: () => <Svg><path d="M2.5 3.5h11v9h-11z" /><path d="M2.5 6.5h11" /></Svg>,
  Palette: () => <Svg><circle cx="8" cy="8" r="5.5" /><circle cx="6" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="10" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="8" cy="10" r="1" fill="currentColor" stroke="none" /></Svg>,
  Sun: () => <Svg><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.2M8 13.3v1.2M1.5 8h1.2M13.3 8h1.2M3.4 3.4l.85.85M11.75 11.75l.85.85M12.6 3.4l-.85.85M4.25 11.75l-.85.85" /></Svg>,
  Moon: () => <Svg><path d="M12.5 9.8A5.2 5.2 0 016.2 3.5a5.5 5.5 0 106.3 6.3z" /></Svg>,
  PanelLeft: () => <Svg><rect x="2" y="3" width="12" height="10" rx="1.2" /><path d="M6 3v10" /></Svg>,
  PanelRight: () => <Svg><rect x="2" y="3" width="12" height="10" rx="1.2" /><path d="M10 3v10" /></Svg>,
  PanelBottom: () => <Svg><rect x="2" y="3" width="12" height="10" rx="1.2" /><path d="M2 10h12" /></Svg>,
  Help: () => <Svg><circle cx="8" cy="8" r="5.5" /><path d="M6.4 6.2a1.7 1.7 0 113 1.1c-.5.5-.9.7-.9 1.4" /><circle cx="8.5" cy="11.3" r=".7" fill="currentColor" stroke="none" /></Svg>,
  ZoomIn: () => <Svg><circle cx="7" cy="7" r="4.3" /><path d="M4.9 7h4.2M7 4.9v4.2M10.2 10.2L14 14" /></Svg>,
  ZoomOut: () => <Svg><circle cx="7" cy="7" r="4.3" /><path d="M4.9 7h4.2M10.2 10.2L14 14" /></Svg>,
  Fit: () => <Svg><path d="M2.5 5.5v-3h3M13.5 5.5v-3h-3M2.5 10.5v3h3M13.5 10.5v3h-3" /></Svg>,
  Cursor: () => <Svg><path d="M3.5 2.5l4.6 11 1.5-4.4 4.4-1.5z" /></Svg>,
  Move: () => <Svg><path d="M8 2v12M2 8h12M8 2L6.2 4M8 2l1.8 2M8 14l-1.8-2M8 14l1.8-2M2 8l2-1.8M2 8l2 1.8M14 8l-2-1.8M14 8l-2 1.8" /></Svg>,
  Text: () => <Svg><path d="M3.5 3.5h9M8 3.5v9M6 12.5h4" /></Svg>,
  Shape: () => <Svg><rect x="2.8" y="2.8" width="10.4" height="10.4" rx="1.2" /></Svg>,
  /* Frame with a horizon and a sun: the conventional image glyph, drawn at the
     same 16px grid and stroke weight as the rest rather than pulled from a set. */
  Image: () => <Svg><rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1.2" /><circle cx="6" cy="6.4" r="1.1" /><path d="M2.6 11.4l3.2-3.2 2.4 2.4 2-2 3.2 3.2" /></Svg>,
  Check: () => <Svg><path d="M3 8.5l3.2 3.2L13 5" /></Svg>,
  Warning: () => <Svg><path d="M8 2.8l5.6 10.4H2.4z" /><path d="M8 6.5v3.2" /><circle cx="8" cy="11.5" r=".7" fill="currentColor" stroke="none" /></Svg>,
  /* Layer-kind glyphs. Same 16px grid, same 1.5 stroke, no fills — a layer list
     where each row's icon comes from a different family reads as a collage. */
  Particle: () => <Svg><circle cx="8" cy="8" r="2.2" /><circle cx="3.2" cy="4.2" r="1" /><circle cx="12.6" cy="4.6" r="1" /><circle cx="4.4" cy="12.2" r="1" /><circle cx="11.8" cy="12.4" r="1" /></Svg>,
  Cube: () => <Svg><path d="M8 2.2l5 2.7v6.2l-5 2.7-5-2.7V4.9z" /><path d="M3 4.9l5 2.7 5-2.7M8 7.6v6.2" /></Svg>,
  Solid: () => <Svg><rect x="2.8" y="2.8" width="10.4" height="10.4" rx="1.2" fill="currentColor" stroke="none" opacity="0.55" /></Svg>,
  Group: () => <Svg><rect x="2.4" y="2.4" width="6" height="6" rx="1" /><rect x="7.6" y="7.6" width="6" height="6" rx="1" /></Svg>,
  Close: () => <Svg><path d="M4 4l8 8M12 4l-8 8" /></Svg>,
  Lock: () => <Svg><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 015 0v2" /></Svg>,
  Unlock: () => <Svg><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 014.8-1" /></Svg>,
  Trash: () => <Svg><path d="M3 4.5h10M6 4.5V2.8h4v1.7M4.5 4.5l.7 8.7h5.6l.7-8.7" /></Svg>,
} as const;

export type IconName = keyof typeof Icon;
