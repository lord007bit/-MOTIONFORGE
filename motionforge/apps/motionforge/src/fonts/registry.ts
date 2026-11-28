/**
 * Font availability in the app: bundled, system and user-imported.
 *
 * `@mf/text` deliberately knows nothing about browsers — it takes bytes and returns
 * glyphs. This module is the other half: it finds bytes, which is the only part that
 * needs a DOM.
 *
 * ## The three sources, and why all three
 *
 * - **Bundled** faces ship with the build. They are the reason a fresh install can render
 *   Latin, Devanagari, Arabic and Hebrew on the first frame, offline, with identical
 *   glyphs on every machine. A project that used only system fonts would look different
 *   on two computers, which breaks the determinism the rest of the app depends on.
 * - **System** faces are read through `queryLocalFonts()` where the browser exposes it.
 *   They matter because a designer's real project uses the font their brand uses, and
 *   refusing to see it would make the tool unusable for the job it exists for.
 * - **Imported** files are the escape hatch that always works: no permission prompt, no
 *   browser support lottery. The bytes go into the project's asset store, so the font
 *   travels with the project — the one source that is genuinely portable.
 *
 * The order of preference in the UI is imported → bundled → system, because that is the
 * order of "definitely works here, definitely works everywhere, works on this machine".
 */

import { BUNDLED_FONTS, loadFontFromBytes, registerFont, type FontDescriptor } from '@mf/text';

export interface AvailableFont {
  readonly descriptor: FontDescriptor;
  /** Loaded lazily; `null` until first use. */
  readonly loaded: boolean;
}

const bundledBytes = new Map<string, Uint8Array>();
const importedBytes = new Map<string, Uint8Array>();
const systemFaces = new Map<string, FontFace>();

/**
 * Bundle URLs.
 *
 * `import.meta.glob` with `query: '?url'` makes Vite emit each font as an asset and give
 * us its hashed URL at build time. A runtime `new URL('./x.ttf', import.meta.url)` would
 * not be rewritten by a production build and would 404 — a failure that only appears
 * after `vite build`, which is exactly when it is most expensive to find.
 */
const bundledUrls = import.meta.glob('../../../../packages/foundation/text/fonts/*.ttf', {
  query: '?url',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const urlFor = (descriptor: FontDescriptor): string | undefined => {
  if (!descriptor.url) return undefined;
  const file = descriptor.url.split('/').pop() ?? '';
  const key = Object.keys(bundledUrls).find((path) => path.endsWith(`/${file}`));
  return key === undefined ? undefined : bundledUrls[key];
};

/** Decode base64 (imports travel as data URLs through the same path as images). */
const fromDataUrl = (dataUrl: string): Uint8Array | null => {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!meta.includes('base64')) return null;
  const binary = atob(payload);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

/**
 * Load the **bundled** library.
 *
 * Called once at startup and awaited before the first evaluation, because a frame that
 * silently lacks its font would render nothing and then render correctly a moment later —
 * a flicker that reads as a bug.
 */
export const loadBundledFonts = async (): Promise<{ readonly loaded: number; readonly missing: readonly string[] }> => {
  const missing: string[] = [];
  await Promise.all(
    BUNDLED_FONTS.map(async (descriptor) => {
      const url = urlFor(descriptor);
      if (!url) {
        missing.push(descriptor.id);
        return;
      }
      const response = await fetch(url);
      if (!response.ok) {
        missing.push(descriptor.id);
        return;
      }
      bundledBytes.set(descriptor.id, new Uint8Array(await response.arrayBuffer()));
    }),
  );
  /**
   * The count is returned, and the app turns a shortfall into a sentence.
   *
   * This is not defensive noise: the bundling step is a build-time glob whose pattern can
   * point one directory too high and match nothing, which produces a build that succeeds,
   * ships, and renders no text anywhere. That happened once while writing this file. A
   * silent zero here is the one failure mode of this module that a user cannot diagnose
   * from the UI, so it is counted rather than assumed.
   */
  return { loaded: bundledBytes.size, missing };
};

/** Ids whose bytes are available, whichever source supplied them. */
export const fontBytesFor = (descriptor: FontDescriptor): Uint8Array | null => {
  const bundled = bundledBytes.get(descriptor.id);
  if (bundled) return bundled;
  const imported = importedBytes.get(descriptor.id);
  if (imported) return imported;
  return null;
};

/**
 * Load one face into `@mf/text`.
 *
 * Idempotent: `@mf/text` caches by id, so calling this every frame is a map lookup.
 * Returns the reason on failure, which the caller forwards to the evaluator so a missing
 * font names itself on the layer instead of blanking it.
 */
export const ensureFontLoaded = (descriptor: FontDescriptor): { ok: true } | { ok: false; reason: string } => {
  const existing = bundledBytes.get(descriptor.id) ?? importedBytes.get(descriptor.id);
  if (!existing) {
    const systemFace = systemFaces.get(descriptor.id);
    return systemFace ? { ok: true } : { ok: false, reason: `The font "${descriptor.family}" is not available in this build.` };
  }
  loadFontFromBytes(descriptor.id, descriptor.family, existing, descriptor.scripts);
  return { ok: true };
};

/**
 * Register a user-imported font file.
 *
 * The id is derived from the family name so two imports of the same face collapse into
 * one entry — and so a project that references it by a stable id keeps working after a
 * reload, when the import is replayed from storage.
 */
export const importFontFile = async (file: File): Promise<FontDescriptor> => {
  const buffer = new Uint8Array(await file.arrayBuffer());
  const family = familyNameFromBytes(buffer) ?? file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
  const id = `imported:${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const descriptor: FontDescriptor = { id, family, scripts: [], origin: 'imported' };
  importedBytes.set(id, buffer);
  registerFont(descriptor);
  loadFontFromBytes(id, family, buffer, []);
  return descriptor;
};

/**
 * Adopt bytes that arrived from somewhere other than a file picker.
 *
 * Two callers: a project package whose `fonts/` folder carries the faces the document
 * references, and the replay of imports from the byte store at boot. Both already have
 * the id the document uses, which is why adoption takes it rather than deriving one.
 */
export const adoptFontBytes = (id: string, family: string, bytes: Uint8Array): FontDescriptor => {
  /**
   * The real family name wins over whatever the caller passed.
   *
   * A package records the family, but the *file* is authoritative: it is what HarfBuzz
   * parses, and it carries the face's own `name` table. Reading it here means a font
   * adopted from a package or replayed from storage is listed exactly as it was when the
   * user chose it, instead of by a name derived from the id.
   */
  const realFamily = familyNameFromBytes(bytes) ?? family;
  const existing = BUNDLED_FONTS.find((f) => f.id === id);
  // A bundle id must never be shadowed by an identical-looking import: the bundled
  // face is the determinism guarantee, and letting a same-named import replace it would
  // make two machines render the same project differently.
  if (existing) return existing;
  const descriptor: FontDescriptor = { id, family: realFamily, scripts: [], origin: 'imported' };
  importedBytes.set(id, bytes);
  registerFont(descriptor);
  loadFontFromBytes(id, realFamily, bytes, []);
  return descriptor;
};

/**
 * Family name from the `name` table's ID 1 (Windows, Unicode BMP).
 *
 * Parsed here rather than by a library because it is ~30 lines and the alternative is a
 * dependency whose own parser would still need this table offset arithmetic. Falls back
 * to the filename, which is what a user sees anyway.
 */
const familyNameFromBytes = (bytes: Uint8Array): string | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12) return null;
  const numTables = view.getUint16(4);
  for (let i = 0; i < numTables; i += 1) {
    const offset = 12 + i * 16;
    if (offset + 16 > bytes.byteLength) return null;
    const tag = String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
    if (tag !== 'name') continue;
    const tableOffset = view.getUint32(offset + 8);
    if (tableOffset + 6 > bytes.byteLength) return null;
    const count = view.getUint16(tableOffset + 2);
    const stringOffset = tableOffset + view.getUint16(tableOffset + 4);
    /**
     * **Typographic family (ID 16) wins over the legacy family (ID 1).**
     *
     * A variable face's ID 1 is "Noto Sans Hebrew Thin" — the legacy table folds the weight
     * instance into the family name — while ID 16 is "Noto Sans Hebrew" with the weight in
     * ID 17. A picker that shows ID 1 lists one entry per weight and tells the author the
     * family has a name it does not have. Two passes rather than one keeps the parse flat:
     * collect both, then prefer.
     */
    let legacy: string | null = null;
    let typographic: string | null = null;
    for (let r = 0; r < count; r += 1) {
      const record = tableOffset + 6 + r * 12;
      if (record + 12 > bytes.byteLength) break;
      const platformId = view.getUint16(record);
      const nameId = view.getUint16(record + 6);
      const length = view.getUint16(record + 8);
      const strOffset = stringOffset + view.getUint16(record + 10);
      if ((nameId !== 1 && nameId !== 16) || strOffset + length > bytes.byteLength) continue;
      // Platform 3 stores UTF-16BE; platform 1 is MacRoman, close enough to ASCII for a
      // family name and not worth a codec table for the few faces that use it.
      let name = '';
      if (platformId === 3) {
        for (let k = 0; k + 1 < length; k += 2) name += String.fromCharCode(view.getUint16(strOffset + k));
      } else {
        for (let k = 0; k < length; k += 1) name += String.fromCharCode(bytes[strOffset + k]!);
      }
      const trimmed = name.trim();
      if (trimmed.length === 0) continue;
      if (nameId === 16) {
        typographic = trimmed;
      } else {
        legacy = trimmed;
      }
    }
    const chosen = typographic ?? legacy;
    if (chosen !== null) return chosen;
  }
  return null;
};

/**
 * Ask the browser for locally installed fonts.
 *
 * `queryLocalFonts` is Chromium-only and requires a user gesture plus a permission
 * prompt, so this is offered as an explicit action rather than run on load. The feature is
 * detected rather than assumed: an unsupported browser gets a disabled control with an
 * explanation, not a button that does nothing.
 */
export const systemFontsAvailable = (): boolean =>
  typeof window !== 'undefined' && typeof (window as { queryLocalFonts?: unknown }).queryLocalFonts === 'function';

interface LocalFontData {
  readonly postscriptName: string;
  readonly fullName: string;
  readonly family: string;
  blob(): Promise<Blob>;
}

export const loadSystemFonts = async (): Promise<readonly FontDescriptor[]> => {
  const query = (window as unknown as { queryLocalFonts?: () => Promise<LocalFontData[]> }).queryLocalFonts;
  if (!query) return [];
  let faces: LocalFontData[];
  try {
    faces = await query();
  } catch {
    // A denied permission is a normal outcome, not an error to surface: the user said no.
    return [];
  }
  const descriptors: FontDescriptor[] = [];
  /**
   * One entry per **family**, not per face.
   *
   * A family has several faces (regular, bold, italic) sharing a simple name; listing all
   * of them would put twenty "Inter" rows in the picker. The first face of each family is
   * kept, which is the regular one in practice.
   */
  const seen = new Set<string>();
  for (const face of faces) {
    const family = face.family.trim();
    if (family.length === 0) continue;
    const id = `system:${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    if (seen.has(id)) continue;
    seen.add(id);
    try {
      const blob = await face.blob();
      const buffer = new Uint8Array(await blob.arrayBuffer());
      importedBytes.set(id, buffer);
    } catch {
      continue;
    }
    const descriptor: FontDescriptor = { id, family, scripts: [], origin: 'system' };
    registerFont(descriptor);
    descriptors.push(descriptor);
  }
  return descriptors;
};

/** Load a system face on first use, since its bytes arrive during discovery. */
/**
 * Licensing policy for a face, which decides whether its bytes may travel in a project file.
 *
 * Bundled faces are OFL and explicitly installable. An **imported** file is the user's own,
 * so it is embedded: they chose it, they can see it named, and a project that loses its type
 * on another machine is not portable. A **system** face is *restricted*: it is licensed to
 * this machine's owner, and copying a commercial font into a `.mfpkg` that gets mailed around
 * is redistribution. This is the same distinction the font-embedding bits in OpenType exist
 * to express, applied to the sources this build actually has.
 */
export const embeddingPolicyFor = (origin: FontDescriptor['origin']): 'installable' | 'restricted' | 'unknown' => {
  if (origin === 'bundled') return 'installable';
  if (origin === 'system') return 'restricted';
  return 'installable';
};

/** The bytes this session holds for a face, by id — the export path's one lookup. */
export const descriptorBytes = (id: string): Uint8Array | null =>
  bundledBytes.get(id) ?? importedBytes.get(id) ?? null;

export const fontAvailable = (id: string): boolean => bundledBytes.has(id) || importedBytes.has(id) || systemFaces.has(id);

/** Every face the app can offer, bundled first. */
export const availableFonts = (imported: readonly FontDescriptor[], system: readonly FontDescriptor[]): readonly AvailableFont[] => [
  ...imported.map((descriptor) => ({ descriptor, loaded: true })),
  ...BUNDLED_FONTS.map((descriptor) => ({ descriptor, loaded: bundledBytes.has(descriptor.id) })),
  ...system.map((descriptor) => ({ descriptor, loaded: true })),
];

/** Family names for a `<select>`, without duplicating a bundled face the user also has installed. */
export const fontLabel = (font: FontDescriptor): string =>
  font.origin === 'bundled' ? font.family : `${font.family} (${font.origin})`;

/** Exposed for tests: decode a data URL the way the importer would. */
export const fontBytesFromDataUrl = fromDataUrl;
