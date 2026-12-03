/**
 * Stage 7 inspector: the text layer's content, style, font and kinetic animation.
 *
 * Three rules shape this file, carried forward from Stage 4:
 *
 *  - **Every control writes through `effectCommands`** and then to `onCommand`, so the
 *    undo history is the only place document state changes. There is no local mirror of
 *    the text that could drift from the document while typing.
 *  - **A control that cannot act says why**, in the label and the title. The kinetic
 *    section, for example, needs at least two clusters before stagger means anything, so
 *    it explains that instead of offering a slider that changes nothing.
 *  - **Numbers are validated before they are written.** A `NaN` from an empty number
 *    field is rejected by document validation, and the resulting session error is far
 *    from the field that caused it. Clamping here keeps the document always valid.
 *
 * ## Why the textarea is uncontrolled-looking but controlled
 *
 * It is a controlled `<textarea>` bound to the document. `setLayerText` returns the same
 * document object when the serialised value is unchanged, which is what stops one undo
 * entry per keystroke — the reason typing is one command, not sixty.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { KineticOrder, KineticPreset, KineticSettings, Layer, ProjectDocument, TextAlign, TextContent } from '@mf/doc';
import { KINETIC_ORDER_LABELS, KINETIC_PRESET_LABELS, kineticDurationFrames } from '@mf/eval';
import type { FontDescriptor } from '@mf/text';
import { effectCommands } from '../../commands/effectCommands.js';
import type { FontLibrary } from '../../app/useFontLibrary.js';
import styles from './Panels.module.css';

export interface TextPanelProps {
  readonly document: ProjectDocument | null;
  readonly layer: Layer | null;
  readonly frame: number;
  readonly fontLibrary: FontLibrary;
  readonly onCommand: (label: string, fn: (doc: ProjectDocument) => ProjectDocument) => void;
  /** See the note on `ParticlePanelProps.chrome`. These panels have no outer heading, so it only
   *  marks the section frame. */
  readonly chrome?: 'bare' | 'framed';
  /** Create a text layer, so the section is reachable from an empty selection. */
  readonly onCreateTextLayer?: () => void;
  /** Choose a font file to import. */
  readonly onImportFont?: (file: File) => void;
}

const ALIGN_LABELS: readonly { readonly value: TextAlign; readonly label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
];

/** Presets in the order a designer reaches for them, not alphabetically. */
const PRESETS: readonly KineticPreset[] = ['fade-in', 'rise', 'drop', 'scale-in', 'slide-left', 'slide-right', 'blur-in', 'wave'];
const ORDERS: readonly KineticOrder[] = ['sequential', 'reverse', 'center-out', 'edges-in'];

const DEFAULT_KINETIC: KineticSettings = Object.freeze({
  preset: 'fade-in',
  stagger: 2,
  duration: 12,
  order: 'sequential',
});

/**
 * A cluster count for the animation-length readout.
 *
 * The true count comes from shaping, which is the evaluator's job and is asynchronous to
 * this panel. Counting characters is an **upper bound** and a good one for Latin; the
 * label says "about" and the number is never written to the document, so an approximation
 * here cannot corrupt anything. Getting the exact number would mean shaping inside the
 * inspector on every keystroke, for a sentence that reads better than "—".
 */
const approximateClusters = (text: string): number => [...text.replace(/\s+/g, '')].length;

/** Clamp a numeric field's value, rejecting empty and non-finite input. */
function numberOr(value: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function FontPicker({
  content,
  fonts,
  systemSupported,
  systemLoading,
  onImportFont,
  onRequestSystemFonts,
  onPick,
}: {
  readonly content: TextContent;
  readonly fonts: readonly { readonly descriptor: FontDescriptor; readonly loaded: boolean }[];
  readonly systemSupported: boolean;
  readonly systemLoading: boolean;
  readonly onImportFont?: (file: File) => void;
  readonly onRequestSystemFonts: () => Promise<void>;
  readonly onPick: (fontId: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const known = fonts.some((f) => f.descriptor.id === content.fontId);
  const grouped = useMemo(() => {
    const groups = new Map<string, typeof fonts>();
    for (const font of fonts) {
      const key = font.descriptor.origin;
      const list = groups.get(key) ?? [];
      groups.set(key, [...list, font]);
    }
    return [...groups.entries()];
  }, [fonts]);

  const groupLabel = (origin: string): string =>
    origin === 'imported' ? 'Imported' : origin === 'bundled' ? 'Bundled' : 'This machine';

  return (
    <>
      <select
        className={styles['select']}
        value={content.fontId}
        aria-label="Text font"
        data-testid="text-font-select"
        onChange={(e) => { onPick(e.currentTarget.value); }}
      >
        {/**
         * A font the picker has never heard of needs its own option, or the select would
         * silently show the first bundled face while the document says something else —
         * the exact "control disagrees with the document" failure the brief forbids.
         */}
        {!known && <option value={content.fontId}>{content.fontId} — not available</option>}
        {grouped.map(([origin, list]) => (
          <optgroup key={origin} label={groupLabel(origin)}>
            {list.map((font) => (
              <option key={font.descriptor.id} value={font.descriptor.id}>
                {font.descriptor.family}
                {font.descriptor.origin === 'bundled' ? '' : ` (${groupLabel(font.descriptor.origin)})`}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <div className={styles['addRow']}>
        <button
          type="button"
          className={styles['addButton']}
          data-testid="import-font"
          onClick={() => { fileRef.current?.click(); }}
          title="Import a font file from this computer. The bytes are stored with the project."
        >
          Import font file…
        </button>
        <button
          type="button"
          className={styles['addButton']}
          data-testid="load-system-fonts"
          disabled={!systemSupported || systemLoading}
          title={
            systemSupported
              ? 'Ask the browser for fonts installed on this computer. The browser will ask for permission.'
              : 'This browser does not expose installed fonts. Chromium does; import the font file instead.'
          }
          onClick={() => { void onRequestSystemFonts(); }}
        >
          {systemLoading ? 'Reading…' : 'Use installed fonts'}
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf"
        hidden
        data-testid="font-file-input"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file && onImportFont) onImportFont(file);
        }}
      />
      {!systemSupported && (
        <p className={styles['hintLine']}>
          Installed fonts are not exposed by this browser (the Local Font Access API is
          Chromium-only). Bundled and imported faces work everywhere.
        </p>
      )}
    </>
  );
}

export function TextPanel({ layer, fontLibrary, onCommand, onCreateTextLayer, onImportFont }: TextPanelProps) {
  /** Local echo for text while an IME composition is in flight. See `onCompositionEnd`. */
  const [composing, setComposing] = useState<string | null>(null);

  const isText = layer?.kind === 'text';
  const content = isText ? layer.text : undefined;

  /**
   * Ask the library to load any font this layer uses.
   *
   * Keyed on the id, so it runs on the frame a font is chosen rather than on every
   * render. When it fails the evaluator names the missing font on the layer itself.
   */
  const fontId = content?.fontId;
  useEffect(() => {
    if (fontId) fontLibrary.revalidate([fontId]);
  }, [fontId, fontLibrary]);

  if (!isText || !content) {
    return (
      <div className={styles['stackSection']} data-testid="text-panel">
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Text</span>
        </div>
        {onCreateTextLayer ? (
          <>
            <button type="button" className={styles['smallButton']} data-testid="create-text-layer" onClick={onCreateTextLayer}>
              Add a text layer
            </button>
            <p className={styles['hintLine']}>
              Creates a layer with editable type, shapes it with HarfBuzz, and selects it.
            </p>
          </>
        ) : null}
        <p className={styles['rowMeta']}>Select a text layer to edit its content, style and animation.</p>
      </div>
    );
  }

  const layerId = layer.id;
  const kinetic = content.kinetic;
  /**
   * The font problem, shown where the font is chosen.
   *
   * The evaluator reports the same sentence on the skipped layer, but a skip is an
   * absence — nothing appears on the canvas and nothing on the canvas can explain it. So
   * the reason is also stated at the control the author would reach for, which is the
   * only place it can be acted on.
   */
  const fontProblem = fontLibrary.unavailable.get(content.fontId);
  const clusters = approximateClusters(content.text);
  const setText = (patch: Partial<TextContent>): void => {
    onCommand('Edit text', (doc) => effectCommands.setLayerText(doc, layerId, patch));
  };
  const setKinetic = (patch: Partial<KineticSettings>): void => {
    const next: KineticSettings = { ...(kinetic ?? DEFAULT_KINETIC), ...patch };
    onCommand(`Set text animation to ${KINETIC_PRESET_LABELS[next.preset]}`, (doc) =>
      effectCommands.setLayerKinetic(doc, layerId, next),
    );
  };

  return (
    <div data-testid="text-panel" data-layer-id={layerId}>
      {/* ---- content -------------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Content</span>
        </div>
        <textarea
          className={styles['textArea']}
          rows={3}
          aria-label="Text content"
          data-testid="text-content"
          value={composing ?? content.text}
          spellCheck={false}
          onChange={(e) => {
            /**
             * While an IME is composing (Japanese, Korean, Chinese, and any accent method),
             * the browser's input events carry partial text that is not what the user
             * means. Writing those into the document shapes nonsense and, worse, pushes an
             * undo entry for each intermediate step. So during composition the field is
             * driven by local state and the document is written once, on commit.
             */
            if (composing !== null) { setComposing(e.currentTarget.value); return; }
            setText({ text: e.currentTarget.value });
          }}
          onCompositionStart={() => { setComposing(content.text); }}
          onCompositionEnd={(e) => {
            const committed = e.currentTarget.value;
            setComposing(null);
            setText({ text: committed });
          }}
        />
        <p className={styles['hintLine']}>
          Shift+Enter makes a new line. Type is shaped every frame, so ligatures and
          kerning are always current.
        </p>
      </div>

      {/* ---- style ---------------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Type</span>
        </div>

        <FontPicker
          content={content}
          fonts={fontLibrary.fonts}
          systemSupported={fontLibrary.systemSupported}
          systemLoading={fontLibrary.systemLoading}
          {...(onImportFont ? { onImportFont } : {})}
          onRequestSystemFonts={fontLibrary.requestSystemFonts}
          onPick={(id) => { setText({ fontId: id }); }}
        />

        {fontProblem !== undefined && (
          <p className={styles['warnLine']} role="status" data-testid="text-font-problem">
            {/* The evaluator draws a missing font in the bundled Noto Sans (R8.3); the panel says so in the same words. */}
            {fontProblem} It is drawn in Noto Sans until the font is available.
          </p>
        )}

        <div className={styles['paramRow']}>
          <label className={styles['paramLabel']} htmlFor="text-size">Size</label>
          <input
            id="text-size"
            className={styles['numberInput']}
            type="number"
            min={0.5}
            max={4096}
            step={1}
            value={content.fontSize}
            data-testid="text-size"
            onChange={(e) => { setText({ fontSize: numberOr(e.currentTarget.value, content.fontSize, 0.5, 4096) }); }}
          />
        </div>

        <div className={styles['paramRow']}>
          <label className={styles['paramLabel']} htmlFor="text-leading">Leading</label>
          <input
            id="text-leading"
            className={styles['numberInput']}
            type="number"
            min={0.1}
            max={20}
            step={0.05}
            value={content.lineHeight}
            data-testid="text-leading"
            onChange={(e) => { setText({ lineHeight: numberOr(e.currentTarget.value, content.lineHeight, 0.1, 20) }); }}
          />
        </div>

        <div className={styles['paramRow']}>
          <label className={styles['paramLabel']} htmlFor="text-tracking">Tracking</label>
          <input
            id="text-tracking"
            className={styles['numberInput']}
            type="number"
            min={-0.5}
            max={2}
            step={0.01}
            value={content.letterSpacing ?? 0}
            data-testid="text-tracking"
            onChange={(e) => { setText({ letterSpacing: numberOr(e.currentTarget.value, content.letterSpacing ?? 0, -0.5, 2) }); }}
          />
        </div>

        <div className={styles['paramRow']}>
          <label className={styles['paramLabel']} htmlFor="text-word-spacing">Word space</label>
          <input
            id="text-word-spacing"
            className={styles['numberInput']}
            type="number"
            min={-0.5}
            max={3}
            step={0.01}
            value={content.wordSpacing ?? 0}
            data-testid="text-word-spacing"
            onChange={(e) => { setText({ wordSpacing: numberOr(e.currentTarget.value, content.wordSpacing ?? 0, -0.5, 3) }); }}
          />
        </div>

        <div className={styles['paramRow']}>
          <span className={styles['paramLabel']}>Align</span>
          <div className={styles['segmentRow']} role="group" aria-label="Text alignment">
            {ALIGN_LABELS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={styles['segmentButton']}
                data-on={content.align === option.value}
                aria-pressed={content.align === option.value}
                onClick={() => { setText({ align: option.value }); }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className={styles['paramRow']}>
          <label className={styles['paramLabel']} htmlFor="text-colour">Colour</label>
          {/**
            * A hex field beside the picker.
            *
            * Not a duplicate control: the picker cannot be typed into, so on its own the
            * only way to set an exact brand colour is to drag a colour wheel. The two stay
            * in sync because both write the same document field and neither holds state.
            */}
          <input
            className={styles['numberInput']}
            style={{ width: '8ch', textAlign: 'right' }}
            type="text"
            inputMode="text"
            aria-label="Text colour hex"
            data-testid="text-colour-hex"
            value={toHex(content.color)}
            onChange={(e) => {
              const next = fromHexInput(e.currentTarget.value);
              if (next) setText({ color: { ...next, a: content.color.a } });
            }}
          />
          <input
            id="text-colour"
            type="color"
            className={styles['colourInput']}
            data-testid="text-colour"
            value={toHex(content.color)}
            onChange={(e) => { setText({ color: fromHex(e.currentTarget.value, content.color.a) }); }}
          />
        </div>
      </div>

      {/* ---- kinetic -------------------------------------------------- */}
      <div className={styles['stackSection']}>
        <div className={styles['stackHeader']}>
          <span className={styles['stackTitle']}>Per-character animation</span>
          <button
            type="button"
            className={styles['iconButton']}
            data-on={kinetic !== undefined}
            aria-pressed={kinetic !== undefined}
            aria-label={kinetic ? 'Turn off per-character animation' : 'Turn on per-character animation'}
            title={kinetic ? 'Turn off per-character animation' : 'Animate each character in turn'}
            onClick={() => {
              onCommand(kinetic ? 'Remove text animation' : 'Add text animation', (doc) =>
                effectCommands.setLayerKinetic(doc, layerId, kinetic ? null : DEFAULT_KINETIC),
              );
            }}
          >
            {kinetic ? '◉' : '○'}
          </button>
        </div>

        {kinetic ? (
          <>
            <select
              className={styles['select']}
              value={kinetic.preset}
              aria-label="Text animation preset"
              data-testid="kinetic-preset"
              onChange={(e) => { setKinetic({ preset: e.currentTarget.value as KineticPreset }); }}
            >
              {PRESETS.map((preset) => (
                <option key={preset} value={preset}>{KINETIC_PRESET_LABELS[preset]}</option>
              ))}
            </select>

            <div className={styles['paramRow']}>
              <label className={styles['paramLabel']} htmlFor="kinetic-order">Order</label>
              <select
                id="kinetic-order"
                className={styles['selectNarrow']}
                value={kinetic.order ?? 'sequential'}
                data-testid="kinetic-order"
                onChange={(e) => { setKinetic({ order: e.currentTarget.value as KineticOrder }); }}
              >
                {ORDERS.map((order) => (
                  <option key={order} value={order}>{KINETIC_ORDER_LABELS[order]}</option>
                ))}
              </select>
            </div>

            <div className={styles['paramRow']}>
              <label className={styles['paramLabel']} htmlFor="kinetic-stagger">Gap</label>
              <input
                id="kinetic-stagger"
                className={styles['numberInput']}
                type="number"
                min={0}
                max={600}
                step={1}
                value={kinetic.stagger}
                data-testid="kinetic-stagger"
                onChange={(e) => { setKinetic({ stagger: Math.round(numberOr(e.currentTarget.value, kinetic.stagger, 0, 600)) }); }}
              />
            </div>

            <div className={styles['paramRow']}>
              <label className={styles['paramLabel']} htmlFor="kinetic-duration">Each takes</label>
              <input
                id="kinetic-duration"
                className={styles['numberInput']}
                type="number"
                min={1}
                max={3600}
                step={1}
                value={kinetic.duration}
                data-testid="kinetic-duration"
                onChange={(e) => { setKinetic({ duration: Math.round(numberOr(e.currentTarget.value, kinetic.duration, 1, 3600)) }); }}
              />
            </div>

            <div className={styles['paramRow']}>
              <label className={styles['paramLabel']} htmlFor="kinetic-delay">Starts at</label>
              <input
                id="kinetic-delay"
                className={styles['numberInput']}
                type="number"
                min={0}
                max={3600}
                step={1}
                value={kinetic.delay ?? 0}
                data-testid="kinetic-delay"
                onChange={(e) => { setKinetic({ delay: Math.round(numberOr(e.currentTarget.value, kinetic.delay ?? 0, 0, 3600)) }); }}
              />
            </div>

            {/**
              * The end of the animation, derived rather than stored. It is the single most
              * useful number in this section: without it an author scrubs hoping to find
              * where the type settles, and a stored copy would go stale the moment they
              * edited the text.
              */}
            <p className={styles['hintLine']} data-testid="kinetic-length">
              {clusters < 2
                ? 'Type at least two characters for the stagger to be visible.'
                : `About ${String(kineticDurationFrames(kinetic, clusters))} frames for ${String(clusters)} characters, ending at frame ${String((kinetic.delay ?? 0) + kineticDurationFrames(kinetic, clusters))}.`}
            </p>
            <p className={styles['hintLine']}>
              Clusters animate on top of the layer's own keyframes, so position, scale and
              rotation still apply to the whole block.
            </p>
          </>
        ) : (
          <p className={styles['rowMeta']}>
            Off — the layer animates as one object. Turn it on to stagger the characters.
          </p>
        )}
      </div>
    </div>
  );
}

/** `#rrggbb` for a colour input, ignoring alpha (which the input cannot show). */
function toHex(color: { readonly r: number; readonly g: number; readonly b: number }): string {
  const channel = (v: number): string => Math.round(Math.min(Math.max(v, 0), 1) * 255).toString(16).padStart(2, '0');
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/**
 * Parse `#rrggbb`, returning `null` for anything unconvincing.
 *
 * The hex field is free text, so partial input arrives on every keystroke: "#ff8" while
 * typing. Writing those through would make the document's colour depend on typing speed,
 * so an incomplete value is simply not committed — the field keeps showing what was typed
 * because it is controlled by the document, and completes once three pairs exist.
 */
function fromHexInput(value: string): { r: number; g: number; b: number } | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const hex = match[1]!;
  const part = (offset: number): number => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return { r: part(0), g: part(2), b: part(4) };
}

function fromHex(hex: string, alpha: number): { r: number; g: number; b: number; a: number } {
  const parsed = fromHexInput(hex) ?? { r: 1, g: 1, b: 1 };
  return { ...parsed, a: alpha };
}
