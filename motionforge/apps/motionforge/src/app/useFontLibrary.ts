/**
 * The app's font library, as React state.
 *
 * `@mf/text` holds the loaded faces; this holds the **list** the UI shows and the
 * `textUnavailable` map the evaluator needs. Splitting them this way keeps the expensive
 * thing (parsing bytes into HarfBuzz faces) out of React, and keeps the evaluator
 * synchronous — it is handed a plain `Map` of font id → reason, so a missing font is a
 * named skip instead of a silent blank layer.
 *
 * ## Why the map is rebuilt rather than mutated
 *
 * The evaluator and the preview loop compare references to decide whether a frame is
 * clean. Handing out a mutated `Map` would make "the fonts changed" invisible to that
 * comparison, and the one frame that matters — the first after a font arrives — would not
 * re-render.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FontDescriptor } from '@mf/text';
import {
  adoptFontBytes,
  availableFonts,
  ensureFontLoaded,
  fontAvailable,
  importFontFile,
  loadBundledFonts,
  loadSystemFonts,
  systemFontsAvailable,
  type AvailableFont,
} from '../fonts/registry.js';

const FONT_BYTES_PREFIX = 'font-bytes:';
/**
 * Where an imported face's *display* name lives.
 *
 * The family cannot be recovered from the id: `imported:noto-sans-hebrew-thin` folds away
 * the casing and the spacing, so a reload offered "noto sans hebrew thin" in the picker.
 * Cosmetic, but it is the kind of cosmetic that reads as a bug — the same face is listed
 * two different ways depending on how the session started. The name is written next to the
 * bytes instead, and a missing sidecar falls back to the derived name so older imports keep
 * working.
 */
const FONT_NAME_PREFIX = 'font-name:';

export interface FontLibrary {
  /** Every face the picker offers, in preference order. */
  readonly fonts: readonly AvailableFont[];
  /** Font id → why a face could not be loaded. Handed to `evaluateFrame`. */
  readonly unavailable: ReadonlyMap<string, string>;
  readonly bundledReady: boolean;
  /** Set when the build shipped no fonts — a packaging fault the UI must state. */
  readonly bundledProblem: string | null;
  readonly systemSupported: boolean;
  readonly systemLoading: boolean;
  /** Import a `.ttf`/`.otf`/`.woff2` file (or a project package's font bytes). */
  readonly importFile: (file: File) => Promise<FontDescriptor | null>;
  /** Ask the browser for installed faces. Requires a user gesture. */
  readonly requestSystemFonts: () => Promise<void>;
  /** Register bytes that came from a package, keyed by the id the document uses. */
  readonly adoptBytes: (id: string, family: string, bytes: Uint8Array) => void;
  /** Ensure every font the open document references is loaded, and report failures. */
  readonly revalidate: (fontIds: readonly string[]) => void;
  /** Bumped whenever the set of loaded faces changes, so callers can re-evaluate. */
  readonly version: number;
}

export function useFontLibrary(byteStore: {
  put(key: string, bytes: Uint8Array): Promise<unknown>;
  get(key: string): Promise<Uint8Array | null>;
  list(): Promise<readonly { readonly key: string }[]>;
}): FontLibrary {
  const [imported, setImported] = useState<readonly FontDescriptor[]>([]);
  const [system, setSystem] = useState<readonly FontDescriptor[]>([]);
  const [bundledReady, setBundledReady] = useState(false);
  const [systemLoading, setSystemLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const unavailableRef = useRef<ReadonlyMap<string, string>>(new Map());

  /**
   * Bundled faces load **once, at boot**, and the app waits for them.
   *
   * Six faces across ~7 MB; they are fetched in parallel and the Promise resolves when all
   * of them have arrived. Skipping the wait would let the first frame evaluate before any
   * font exists, and a text layer would flash its skip reason for one frame — which reads
   * as the feature being broken.
   */
  const [bundledProblem, setBundledProblem] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadBundledFonts().then((result) => {
      if (cancelled) return;
      setBundledReady(true);
      /**
       * A build that shipped no font files is not something the user can fix by clicking,
       * so it is reported as a sentence rather than left to manifest as blank text
       * layers. In development this is the message that says "your glob is wrong".
       */
      if (result.loaded === 0) {
        setBundledProblem(
          'No bundled fonts were found in this build, so text layers cannot render. This is a packaging fault, not a project one.',
        );
      }
      setVersion((v) => v + 1);
    });
    return () => { cancelled = true; };
  }, []);

  /**
   * Replay fonts imported in an earlier session.
   *
   * The bytes were written to the byte store under `font-bytes:<id>` when the file was
   * chosen, so a project saved yesterday still shapes today without asking the user to
   * find the file again. A face whose bytes are gone is not an error here: it becomes an
   * entry in `unavailable`, and the layer says which font it is missing.
   */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const entries = await byteStore.list();
      const fontEntries = entries.filter((entry) => entry.key.startsWith(FONT_BYTES_PREFIX));
      const adopted: FontDescriptor[] = [];
      for (const entry of fontEntries) {
        const id = entry.key.slice(FONT_BYTES_PREFIX.length);
        if (fontAvailable(id)) continue;
        const bytes = await byteStore.get(entry.key);
        if (!bytes) continue;
        /**
         * The family is recovered from the id, which was derived from it at import time.
         * The original name is in the font's own `name` table, so the id is a faithful
         * round trip: `imported:my-font` → "my font". Display casing is not recoverable,
         * and that is a cosmetic limitation the report states.
         */
        const storedName = await byteStore.get(`${FONT_NAME_PREFIX}${id}`);
        const family = storedName
          ? new TextDecoder().decode(storedName)
          : id.replace(/^imported:/, '').replace(/-/g, ' ');
        adopted.push(adoptFontBytes(id, family, bytes));
      }
      if (!cancelled && adopted.length > 0) {
        setImported((prev) => [...prev, ...adopted.filter((a) => !prev.some((p) => p.id === a.id))]);
        setVersion((v) => v + 1);
      }
    })();
    return () => { cancelled = true; };
  }, [byteStore]);

  const importFile = useCallback(async (file: File) => {
    const descriptor = await importFontFile(file);
    setImported((prev) => (prev.some((p) => p.id === descriptor.id) ? prev : [...prev, descriptor]));
    /**
     * Persist the bytes now, not at save time.
     *
     * A font is the one asset whose absence is unfixable by the renderer: without it the
     * layer draws nothing at all. Writing on import means the only window in which the
     * bytes can be lost is the few milliseconds this await takes.
     */
    const bytes = await file.arrayBuffer();
    try {
      await byteStore.put(`${FONT_BYTES_PREFIX}${descriptor.id}`, new Uint8Array(bytes));
      /**
       * The family name goes with the bytes. A failure to write the sidecar is not worth
       * reporting to the user — the face still loads and the picker falls back to the
       * derived name — so it shares the same catch as the bytes.
       */
      await byteStore.put(`${FONT_NAME_PREFIX}${descriptor.id}`, new TextEncoder().encode(descriptor.family));
    } catch {
      // Storage can refuse (quota, private mode). The face still works this session, and
      // the report calls that out as a limitation rather than pretending otherwise.
    }
    setVersion((v) => v + 1);
    return descriptor;
  }, [byteStore]);

  const requestSystemFonts = useCallback(async () => {
    if (!systemFontsAvailable()) return;
    setSystemLoading(true);
    const found = await loadSystemFonts();
    setSystemLoading(false);
    if (found.length > 0) {
      setSystem(found);
      setVersion((v) => v + 1);
    }
  }, []);

  const adoptBytes = useCallback((id: string, family: string, bytes: Uint8Array) => {
    const descriptor = adoptFontBytes(id, family, bytes);
    setImported((prev) => (prev.some((p) => p.id === descriptor.id) ? prev : [...prev, descriptor]));
    setVersion((v) => v + 1);
  }, []);

  /**
   * Load every font the document references.
   *
   * Called whenever the set of `fontId`s in the open project changes. Failures are
   * collected into a fresh map so the evaluator, on the very next frame, reports
   * "The font X is not available" on the offending layer rather than drawing nothing.
   *
   * ## Why a *successful* load has to bump `version` too
   *
   * This function used to bump `version` only when the set of *unavailable* fonts changed.
   * Nothing else it does is observable React state — `ensureFontLoaded` writes into
   * `@mf/text`'s module-level font cache, which no hook is subscribed to. So a font that
   * loaded successfully left `version` at 0, no state changed, and **the preview was never
   * re-evaluated**.
   *
   * The visible consequence was the sample project: opened from the first-run screen, its
   * two text layers reported "The text shaped to no glyphs" and stayed that way
   * indefinitely — measured for 20 seconds, unchanged. Moving the playhead or adding a
   * layer made the text appear instantly, because those re-run the render effect for
   * unrelated reasons. That is the worst shape of bug: correct on any second interaction,
   * so a quick manual check says it works.
   *
   * The comment at the top of this hook already claimed the bundling step existed so that
   * "a text layer would [not] flash its skip reason for one frame — which reads as the
   * feature being broken". The boot-time wait does not cover this case, because the wait
   * is on the *bytes*, and this is about the *hook being told* the bytes became a face.
   *
   * So: count how many ids this call actually loaded, and bump when that number rises.
   * Bumping on every call would defeat the preview loop's signature-based "do not
   * re-render" rule; bumping only on progress keeps it a genuine change signal.
   */
  const loadedCountRef = useRef(0);
  const revalidate = useCallback((fontIds: readonly string[]) => {
    const next = new Map<string, string>();
    let loadedNow = 0;
    for (const id of fontIds) {
      const descriptor =
        imported.find((f) => f.id === id) ??
        system.find((f) => f.id === id) ??
        undefined;
      if (descriptor) {
        const result = ensureFontLoaded(descriptor);
        if (!result.ok) next.set(id, result.reason);
        else loadedNow += 1;
        continue;
      }
      /**
       * A bundled id needs no descriptor lookup: `ensureFontLoaded` resolves it from the
       * bundled table. Anything else is genuinely unknown to this build.
       */
      const bundledResult = ensureFontLoaded({ id, family: id, scripts: [], origin: 'bundled' });
      if (!bundledResult.ok) {
        next.set(id, `The font "${id}" is not installed here. Import the font file, or pick another face.`);
      } else {
        loadedNow += 1;
      }
    }
    const identical =
      next.size === unavailableRef.current.size &&
      [...next].every(([key, value]) => unavailableRef.current.get(key) === value);
    /**
     * Two independent reasons to notify: the failure set changed, or more faces are now
     * loaded than before. The second is what makes a successful load reach the renderer.
     */
    const progressed = loadedNow > loadedCountRef.current;
    /**
     * The two signals are kept **separate on purpose.**
     *
     * `unavailableRef.current` is a prop passed down to the viewport, and reassigning it
     * re-runs the render effect as a side effect of a map-identity change. That worked —
     * it is what made the sample project's text appear once `version` was bumped at all —
     * but it is an accidental trigger: it says "the availability map is new" when the
     * availability has not changed, and a future `useMemo` around that map would silently
     * break the fix.
     *
     * So the map is only replaced when its *contents* change, and `version` carries the
     * "a face became available" signal explicitly, through a prop that exists to say so.
     */
    if (!identical) unavailableRef.current = next;
    if (progressed) loadedCountRef.current = loadedNow;
    if (!identical || progressed) setVersion((v) => v + 1);
  }, [imported, system]);

  const fonts = useMemo(() => availableFonts(imported, system), [imported, system]);

  return {
    fonts,
    unavailable: unavailableRef.current,
    bundledReady,
    bundledProblem,
    systemSupported: systemFontsSupported(),
    systemLoading,
    importFile,
    requestSystemFonts,
    adoptBytes,
    revalidate,
    version,
  };
}

/**
 * Feature detection wrapped in a function so this module stays importable in a test
 * environment with no `window` — `systemFontsAvailable` reads `window` at call time,
 * which is correct in the browser and harmless here.
 */
function systemFontsSupported(): boolean {
  try {
    return systemFontsAvailable();
  } catch {
    return false;
  }
}
