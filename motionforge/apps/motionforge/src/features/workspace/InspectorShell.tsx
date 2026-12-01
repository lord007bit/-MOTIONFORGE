import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { LayerKind } from '@mf/doc';
import styles from './InspectorShell.module.css';

/**
 * The right dock, rebuilt as a **selection-aware inspector** instead of a stacked column.
 *
 * ## The problem this replaces
 *
 * The dock used to be nine panels concatenated in document order. On a new project with one shape
 * selected it measured **1 436 px of content in a 932 px viewport** — and three of the panels it
 * scrolled past were placeholders reading "select a text layer to edit its content". The control
 * the user wanted was usually below four panels telling them it was elsewhere, and the scroll
 * position did not change when the selection did, so selecting a text layer could leave the text
 * controls off-screen underneath the 3-D panel.
 *
 * ## The model
 *
 * Two axes, because one is not enough:
 *
 * - **Selection** decides *which* editors are present. A shape selection shows the shape editor;
 *   it does not show a text editor that has to be scrolled past.
 * - **Sections** decide *what* is expanded inside them. The editors that belong to the selection
 *   are stacked as collapsible sections, so a text layer's typography, animation and effects can
 *   all be present without any one of them forcing the others off-screen.
 *
 * ## Why audio is not gated by selection
 *
 * Audio in this product is a property of the **composition**, not of a layer: `doc.audio` holds the
 * clips and the bindings, and `LayerKind` has no `audio` member. Gating it behind "an audio layer is
 * selected" would hide the only path to importing audio, because there is no such layer to select.
 * The audio editor is therefore always available — it is a project-level tool, like the media
 * library — and the brief's "audio selection shows audio controls" is satisfied at the level the
 * data model actually has: any selection still offers audio, and a *bound* layer's panel reports
 * which of its properties the audio is driving.
 *
 * ## Accessibility
 *
 * The sections are real `<button aria-expanded aria-controls>` disclosures, not `<div onclick>`.
 * The tab strip is a `tablist` only where it is genuinely a tab interface (the Inspector scopes it
 * to one panel); the editor stack uses disclosures, which is what it is. Keyboard focus survives a
 * selection change because the sections are keyed by kind, not remounted wholesale.
 */

export type InspectorSectionId =
  | 'properties'
  | 'animate'
  | 'timing'
  | 'shape'
  | 'text'
  | 'particles'
  | 'scene3d'
  | 'graph'
  | 'audio'
  | 'composition'
  | 'project';

export interface InspectorSection {
  readonly id: InspectorSectionId;
  readonly title: string;
  /** Rendered inside a `<section>`; the section supplies the heading and the disclosure chrome. */
  readonly content: ReactNode;
  /** Open on first sight. Users can change it; the preference is remembered per section id. */
  readonly defaultOpen?: boolean;
  /** Shown right-aligned in the header — a count, a state, a short fact. */
  readonly meta?: string | undefined;
}

export interface InspectorShellProps {
  /** The selected layer's kind, or null when nothing is selected. */
  readonly selectionKind: LayerKind | null;
  /** Sections for the current selection. Rebuilt by the caller on selection change. */
  readonly sections: readonly InspectorSection[];
  /**
   * Everything that must always be reachable regardless of selection — project settings, the
   * media library, export. Rendered behind a scope switch so it cannot be scrolled past by accident.
   */
  readonly projectSections: readonly InspectorSection[];
  /** Human-readable summary of the selection, shown at the top. */
  readonly selectionLabel: string;
  /** What kind of thing is selected, in words: "Text layer", "Composition", "Nothing". */
  readonly selectionKindLabel: string;
  /** Called when the user picks the "Project" scope. */
  readonly onScopeChange?: (scope: 'selection' | 'project') => void;
}

const SCOPE_KEY = 'mf.inspector.scope';

export function InspectorShell({
  selectionKind,
  sections,
  projectSections,
  selectionLabel,
  selectionKindLabel,
  onScopeChange,
}: InspectorShellProps) {
  /**
   * Scope: the selection's editors, or the project's.
   *
   * Two scopes rather than one long list because they answer different questions ("what is this
   * layer" vs "what is this document") and mixing them is how the old column reached 1 436 px.
   * The project scope is persisted, because a user who works on export settings keeps coming back
   * to them; the *selection* scope is deliberately not persisted, since restoring "project" when
   * the user then selects a layer would hide the thing they just asked for.
   */
  const [scope, setScope] = useState<'selection' | 'project'>(() => {
    if (typeof window === 'undefined') return 'selection';
    return window.localStorage.getItem(SCOPE_KEY) === 'project' ? 'project' : 'selection';
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SCOPE_KEY, scope);
  }, [scope]);

  /**
   * Selecting a layer always brings the selection scope back.
   *
   * This is the "avoid losing panel context when the selected layer changes" requirement read the
   * other way round: context is *kept* within a selection, but a new selection is a new question
   * and the answer is its properties. Left in project scope, clicking a text layer would appear to
   * do nothing.
   */
  const lastKind = useRef<LayerKind | null>(selectionKind);
  useEffect(() => {
    if (selectionKind !== null && selectionKind !== lastKind.current) {
      lastKind.current = selectionKind;
      setScope('selection');
    }
  }, [selectionKind]);

  const changeScope = useCallback(
    (next: 'selection' | 'project') => {
      setScope(next);
      onScopeChange?.(next);
    },
    [onScopeChange],
  );

  const active = scope === 'project' ? projectSections : sections;

  /*
    The dock is a named `region` called "Inspector".
   *
   * This took three attempts and each failure is worth recording:
   *
   * 1. `role="complementary" aria-label="Inspector"` plus a visually-hidden `<h2>` produced three
   *    matches for `getByLabel('Inspector')` — the wrapper and both embedded `Panel` headings.
   * 2. Renaming the inner groups was necessary but not sufficient: the *other* labels in the dock
   *    ("Inspector scope", "Resize inspector") also match a substring query, so the region has to be
   *    the only thing in the dock whose name is exactly this word.
   * 3. The heading must be real and visible, because `chrome="bare"` strips the `Panel` heading the
   *    old column used to provide, and `getByRole('heading', {name:'Inspector'})` is how a
   *    screen-reader user jumps here.
   *
   * The two inner groups are now "Editing target" and "Selected properties" — names that describe
   * what they group rather than repeating the dock's own word.
   */
  return (
    <div className={styles['shell']} data-scope={scope} role="region" aria-label="Inspector">
      {/*
        The heading the replaced panel used to provide.

        `InspectorPanel` renders inside a `<Panel title="Inspector">`, and the shell asks it for
        `chrome="bare"` so the panel does not draw a second frame inside this one. That also removed
        the heading — which is a real loss: `getByRole('heading', { name: 'Inspector' })` is how the
        existing specs locate this region, and it is how a screen-reader user jumps to it. Visible
        rather than hidden: the word belongs at the top of the column, and a bare scope bar with no
        title is a panel that does not say what it is.
      */}
      <h2 className={styles['shellTitle']} id="inspector-panel-title">Inspector</h2>
      <div className={styles['scopeBar']} role="group" aria-label="Editing target">
        <ScopeButton
          active={scope === 'selection'}
          onClick={() => { changeScope('selection'); }}
          label="Selection"
          testId="inspector-scope-selection"
        />
        <ScopeButton
          active={scope === 'project'}
          onClick={() => { changeScope('project'); }}
          label="Project"
          testId="inspector-scope-project"
        />
      </div>

      <div className={styles['identity']}>
        <span className={styles['identityKind']} data-kind={selectionKind ?? 'none'}>
          {selectionKindLabel}
        </span>
        <span className={styles['identityName']} title={selectionLabel}>
          {selectionLabel}
        </span>
      </div>

      <div className={styles['sections']}>
        {active.length === 0 ? (
          <p className={styles['empty']}>Nothing to edit here yet.</p>
        ) : (
          active.map((section) => (
            <Disclosure key={`${scope}:${section.id}`} section={section} />
          ))
        )}
      </div>
    </div>
  );
}

function ScopeButton({
  active,
  onClick,
  label,
  testId,
}: {
  readonly active: boolean;
  readonly onClick: () => void;
  readonly label: string;
  readonly testId: string;
}) {
  return (
    <button
      type="button"
      className={styles['scopeButton']}
      data-active={active}
      aria-pressed={active}
      onClick={onClick}
      data-testid={testId}
    >
      {label}
    </button>
  );
}

/**
 * One collapsible editor section.
 *
 * A `<button aria-expanded>` plus a region, which is the disclosure pattern. `hidden` rather than
 * unmounting keeps a section's local state — a half-typed value, a scroll position — across a
 * collapse, and keeps its controls out of the tab order while closed (a `hidden` subtree is not
 * focusable). `content-visibility` is deliberately not used: the sections are small and the
 * browser's own layout is fast enough.
 */
function Disclosure({ section }: { readonly section: InspectorSection }) {
  const [open, setOpen] = useState(section.defaultOpen ?? true);
  const panelId = `inspector-section-${section.id}`;
  const buttonId = `${panelId}-label`;

  return (
    <section className={styles['section']} data-open={open} data-section={section.id}>
      <h3 className={styles['sectionHeading']}>
        <button
          type="button"
          id={buttonId}
          className={styles['sectionToggle']}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => { setOpen((o) => !o); }}
        >
          <svg className={styles['chevron']} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path d="M4 2.5 L8 6 L4 9.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className={styles['sectionTitle']}>{section.title}</span>
          {section.meta ? <span className={styles['sectionMeta']}>{section.meta}</span> : null}
        </button>
      </h3>
      <div
        className={styles['sectionBody']}
        id={panelId}
        role="region"
        aria-labelledby={buttonId}
        hidden={!open}
      >
        {section.content}
      </div>
    </section>
  );
}

/**
 * Group the sections for a given selection.
 *
 * Exported so the mapping is testable without rendering the whole app, and so the rule lives in
 * one place rather than being re-derived in App.tsx.
 */
export interface SectionAvailability {
  readonly shape: boolean;
  readonly text: boolean;
  readonly particles: boolean;
  readonly scene3d: boolean;
}

export function availabilityFor(kind: LayerKind | null): SectionAvailability {
  /**
   * **Nothing selected means no layer editor at all.**
   *
   * This is the rule that actually fixes the audit's critical finding. The obvious reading of
   * "show only the panels relevant to the selection" is "when nothing is selected, show
   * everything, because everything is potentially relevant" — and that is how the dock got six
   * empty panels and 1 436 px of content. A user with nothing selected is not about to edit a
   * particle emitter; they are looking at the composition.
   *
   * With no selection the inspector shows the composition's own properties and the composition-level
   * audio tool. The way to get the particle editor is to select a particle layer, which is also the
   * only state in which its controls would do anything.
   */
  if (kind === null) {
    return { shape: false, text: false, particles: false, scene3d: false };
  }
  return {
    // `solid`, `image`, `group` and `composition-ref` share the shape editor's blend/mask/effect
    // controls, so they all open it. A solid is a rectangle with no geometry to edit, and the
    // panel itself hides the geometry rows for it.
    //
    // `text` and `particle` too (R5, J5): their render nodes carry masks, effects, blend and a
    // track matte exactly like a shape's, but until R5 the section was withheld from them, so a
    // text layer's effect stack and matte existed in the renderer and could not be reached. A 3D
    // scene's node carries none of these, so it still does not get the section.
    shape: kind === 'shape' || kind === 'solid' || kind === 'image' || kind === 'group' || kind === 'composition-ref' || kind === 'text' || kind === 'particle',
    text: kind === 'text',
    particles: kind === 'particle',
    scene3d: kind === 'scene3d',
  };
}

/** A short, human label for a layer kind. Used by the identity row and by the layers list. */
export const KIND_LABEL: Record<LayerKind, string> = {
  solid: 'Solid layer',
  text: 'Text layer',
  shape: 'Shape layer',
  group: 'Group',
  'composition-ref': 'Nested composition',
  image: 'Image layer',
  particle: 'Particle layer',
  scene3d: '3-D layer',
};
