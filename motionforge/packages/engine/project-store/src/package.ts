/**
 * The `.mfproj` portable project package (OQ-6 option (c)).
 *
 * A package is a ZIP with a documented layout:
 *
 *     manifest.json      this module's `PackageManifest`
 *     document.json      the canonical document, byte-for-byte as saved
 *     assets/<id>        one file per asset, bytes as-is
 *     fonts/<id>         one file per embedded font
 *     thumbnail.png      optional
 *
 * ## Why the document is copied rather than re-serialised from a model
 *
 * `document.json` is written by the same `serializeProject` that writes the
 * database record, and read by the same `deserializeProject`. If the package had
 * its own projection of the document — a "portable subset", a reordering, a
 * "cleaned" copy — then export and save would be two code paths and a round trip
 * would not prove anything about either. Copying the canonical bytes makes
 * "export, import, save, reload" a test of one codec, and makes the archive
 * diffable against the stored record with `unzip -p | diff`.
 *
 * ## Validation order is part of the contract
 *
 * Every failure in `validatePackage` has its own code, and the order is fixed
 * (structural → version → presence → checksum → extras → schema → document →
 * asset references). An import that reported "missing asset" for a package with a
 * damaged manifest would send the user looking in the wrong place, so the first
 * thing checked is the thing most likely to explain everything after it.
 */
import {
  domainError,
  type DomainError,
  type DomainIssue,
  type Result,
} from '@mf/core';
import {
  CURRENT_SCHEMA_VERSION,
  deserializeProject,
  serializeProject,
  validateProjectDocument,
  type DocumentAsset,
  type ProjectDocument,
} from '@mf/doc';
import { sha256Hex } from '@mf/persistence/hash';
import { readZip, writeZip, ZipError, type ZipEntry } from './zip.js';

export const PACKAGE_FORMAT_VERSION = 1;
export const PACKAGE_KIND = 'motionforge.package';
export const PACKAGE_EXTENSION = '.mfproj';

export const MANIFEST_PATH = 'manifest.json';
export const DOCUMENT_PATH = 'document.json';
export const THUMBNAIL_PATH = 'thumbnail.png';
export const ASSET_DIR = 'assets/';
export const FONT_DIR = 'fonts/';

/* ------------------------------------------------------------------ *
 * Manifest
 * ------------------------------------------------------------------ */

export interface PackageAssetEntry {
  readonly id: string;
  readonly path: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  /**
   * Colour interpretation recorded at import.
   *
   * `srgb` when the file carried no profile or an sRGB one; `unknown-profile`
   * when it carried a profile this build does not interpret. Recorded rather than
   * recomputed so a package opened on another machine reports what was decided,
   * not what that machine would decide.
   */
  readonly colourSpace: 'srgb' | 'unknown-profile';
  readonly hash: string;
  /**
   * What the bytes are (R6.5). Absent in packages written before models existed, which only
   * carried images; the document's own `assets` list is the authority on name and model metadata.
   */
  readonly kind?: DocumentAsset['kind'];
}

export interface PackageFontEntry {
  readonly id: string;
  readonly path: string;
  readonly family: string;
  readonly style: string;
  readonly weight: number;
  readonly licence: string;
  readonly embedding: 'installable' | 'restricted' | 'unknown';
}

export interface PackageManifest {
  readonly kind: typeof PACKAGE_KIND;
  readonly formatVersion: number;
  readonly schemaVersion: number;
  readonly createdAt: string;
  readonly producer: { readonly name: string; readonly version: string };
  readonly project: { readonly id: string; readonly name: string; readonly updatedAt: string };
  readonly checksums: { readonly algorithm: 'sha256'; readonly files: Readonly<Record<string, string>> };
  readonly assets: readonly PackageAssetEntry[];
  readonly fonts: readonly PackageFontEntry[];
  /** Present iff `thumbnail.png` is in the archive. */
  readonly thumbnail?: { readonly path: string; readonly bytes: number };
}

/* ------------------------------------------------------------------ *
 * Export
 * ------------------------------------------------------------------ */

export interface PackageAssetInput {
  readonly id: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly colourSpace: 'srgb' | 'unknown-profile';
  /** What the bytes are; omitted means an image (R6.5). */
  readonly kind?: DocumentAsset['kind'];
}

export interface PackageFontInput {
  readonly id: string;
  readonly family: string;
  readonly style: string;
  readonly weight: number;
  readonly licence: string;
  readonly embedding: 'installable' | 'restricted' | 'unknown';
  /** Omitted when the licence forbids embedding. */
  readonly bytes?: Uint8Array;
}

export interface BuildPackageOptions {
  readonly document: ProjectDocument;
  readonly assets?: readonly PackageAssetInput[];
  readonly fonts?: readonly PackageFontInput[];
  readonly thumbnail?: Uint8Array;
  readonly producer?: { readonly name: string; readonly version: string };
  readonly now?: () => Date;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Build a package.
 *
 * Deterministic given the same inputs except for `createdAt`, which is recorded
 * because a file that cannot say when it was made is a file that cannot be
 * audited. Everything else — entry order, timestamps inside the ZIP, key order in
 * JSON — is fixed, so two exports of one unchanged project differ only in that
 * field.
 */
export async function buildPackage(options: BuildPackageOptions): Promise<Uint8Array> {
  const now = options.now ?? (() => new Date());
  const assets = options.assets ?? [];
  const fonts = options.fonts ?? [];

  // The canonical bytes. Not re-serialised from anything else.
  const documentText = serializeProject(options.document);

  const files: { name: string; data: Uint8Array; sha: string }[] = [];
  const documentBytes = encoder.encode(documentText);
  files.push({ name: DOCUMENT_PATH, data: documentBytes, sha: await sha256Hex(documentBytes) });

  const manifestAssets: PackageAssetEntry[] = [];
  for (const asset of assets) {
    const path = `${ASSET_DIR}${asset.id}`;
    const sha = await sha256Hex(asset.bytes);
    files.push({ name: path, data: asset.bytes, sha });
    manifestAssets.push({
      id: asset.id,
      path,
      mimeType: asset.mimeType,
      bytes: asset.bytes.byteLength,
      width: asset.width,
      height: asset.height,
      colourSpace: asset.colourSpace,
      hash: sha,
      ...(asset.kind !== undefined && asset.kind !== 'image' ? { kind: asset.kind } : {}),
    });
  }

  const manifestFonts: PackageFontEntry[] = [];
  for (const font of fonts) {
    const embedded = font.bytes !== undefined && font.embedding !== 'restricted';
    const path = `${FONT_DIR}${font.id}`;
    if (embedded && font.bytes) {
      const sha = await sha256Hex(font.bytes);
      files.push({ name: path, data: font.bytes, sha });
    }
    /**
     * A restricted font is listed but not embedded. The entry still records the
     * family and weight, so a reader can say "this project needs Inter Bold 700,
     * which its licence does not permit packaging" instead of substituting a
     * different face and looking right by accident.
     */
    manifestFonts.push({
      id: font.id,
      path,
      family: font.family,
      style: font.style,
      weight: font.weight,
      licence: font.licence,
      embedding: font.embedding,
    });
    if (!embedded) {
      // Remove the path from checksums below by not adding it to `files`.
    }
  }

  if (options.thumbnail) {
    const sha = await sha256Hex(options.thumbnail);
    files.push({ name: THUMBNAIL_PATH, data: options.thumbnail, sha });
  }

  const checksums: Record<string, string> = {};
  for (const file of files) checksums[file.name] = file.sha;

  const manifest: PackageManifest = {
    kind: PACKAGE_KIND,
    formatVersion: PACKAGE_FORMAT_VERSION,
    schemaVersion: options.document.schemaVersion,
    createdAt: now().toISOString(),
    producer: options.producer ?? { name: 'MotionForge', version: '0.1.0' },
    project: {
      id: options.document.id as string,
      name: options.document.name,
      updatedAt: options.document.updatedAt,
    },
    checksums: { algorithm: 'sha256', files: checksums },
    assets: manifestAssets,
    fonts: manifestFonts,
    ...(options.thumbnail ? { thumbnail: { path: THUMBNAIL_PATH, bytes: options.thumbnail.byteLength } } : {}),
  };

  const manifestBytes = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
  return writeZip([
    { name: MANIFEST_PATH, data: manifestBytes },
    ...files.map((file) => ({ name: file.name, data: file.data })),
  ]);
}

/* ------------------------------------------------------------------ *
 * Import
 * ------------------------------------------------------------------ */

export interface ImportedPackage {
  readonly manifest: PackageManifest;
  readonly document: ProjectDocument;
  readonly assets: readonly { readonly id: string; readonly bytes: Uint8Array; readonly entry: PackageAssetEntry }[];
  readonly fonts: readonly { readonly id: string; readonly bytes: Uint8Array | null; readonly entry: PackageFontEntry }[];
  readonly thumbnail: Uint8Array | null;
  /** Non-fatal notes: a font that was not embedded, an iconv'd document version. */
  readonly warnings: readonly string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const packageError = (code: Parameters<typeof domainError>[0], message: string, cause?: unknown): DomainError =>
  domainError(code, message, cause !== undefined ? { cause } : undefined);

function parseManifest(text: string): Result<PackageManifest, DomainError> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'The package manifest is not valid JSON.', cause) };
  }
  if (!isRecord(raw)) return { ok: false, error: packageError('PACKAGE_INVALID', 'The package manifest is not an object.') };
  if (raw['kind'] !== PACKAGE_KIND) {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'This ZIP is not a MotionForge package (manifest kind mismatch).') };
  }
  const formatVersion = raw['formatVersion'];
  if (typeof formatVersion !== 'number' || !Number.isInteger(formatVersion)) {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'The package manifest has no numeric formatVersion.') };
  }
  if (formatVersion > PACKAGE_FORMAT_VERSION) {
    return {
      ok: false,
      error: packageError(
        'UNSUPPORTED_PACKAGE_VERSION',
        `This package was made by a newer MotionForge (format v${String(formatVersion)}); this build reads up to v${String(PACKAGE_FORMAT_VERSION)}.`,
      ),
    };
  }
  const checksums = raw['checksums'];
  if (!isRecord(checksums) || checksums['algorithm'] !== 'sha256' || !isRecord(checksums['files'])) {
    /**
     * A package whose checksum algorithm this build does not know is refused
     * rather than accepted unverified. Skipping verification would mean importing
     * bytes the format promised to check, which is the one thing a transport
     * format must not do.
     */
    const algorithm = isRecord(checksums) ? String(checksums['algorithm']) : 'missing';
    return {
      ok: false,
      error: packageError(
        'PACKAGE_INVALID',
        `The package uses checksum algorithm "${algorithm}", which this build cannot verify.`,
      ),
    };
  }

  const project = raw['project'];
  const producer = raw['producer'];
  const manifest: PackageManifest = {
    kind: PACKAGE_KIND,
    formatVersion,
    schemaVersion: typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : -1,
    createdAt: typeof raw['createdAt'] === 'string' ? raw['createdAt'] : '',
    producer: isRecord(producer)
      ? { name: String(producer['name'] ?? 'unknown'), version: String(producer['version'] ?? 'unknown') }
      : { name: 'unknown', version: 'unknown' },
    project: isRecord(project)
      ? {
          id: String(project['id'] ?? ''),
          name: String(project['name'] ?? ''),
          updatedAt: typeof project['updatedAt'] === 'string' ? project['updatedAt'] : '',
        }
      : { id: '', name: '', updatedAt: '' },
    checksums: {
      algorithm: 'sha256',
      files: Object.fromEntries(
        Object.entries(checksums['files'] as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
      ),
    },
    assets: Array.isArray(raw['assets']) ? (raw['assets'] as PackageAssetEntry[]) : [],
    fonts: Array.isArray(raw['fonts']) ? (raw['fonts'] as PackageFontEntry[]) : [],
    ...(isRecord(raw['thumbnail']) ? { thumbnail: raw['thumbnail'] as NonNullable<PackageManifest['thumbnail']> } : {}),
  };
  // `thumbnail` is required to be present on the object when it is typed; strip a
  // malformed one rather than carrying a half-object into the return value.
  if (manifest.thumbnail && typeof manifest.thumbnail.path !== 'string') {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'The manifest thumbnail record is malformed.') };
  }
  return { ok: true, value: manifest };
}

/**
 * Validate and read a package.
 *
 * Stops at the first failure, with a code that names the class of problem. See the
 * module comment for why the order is fixed.
 */
export async function readPackage(bytes: Uint8Array): Promise<Result<ImportedPackage, DomainError>> {
  // 1. Is it a ZIP at all?
  let entries: readonly ZipEntry[];
  try {
    entries = await readZip(bytes);
  } catch (cause) {
    if (cause instanceof ZipError) {
      const message =
        cause.code === 'crc-mismatch'
          ? 'A file inside this package is damaged (checksum mismatch inside the archive).'
          : cause.code === 'unsupported'
            ? cause.message
            : 'This file is not a readable MotionForge package.';
      return { ok: false, error: packageError('PACKAGE_INVALID', message, cause) };
    }
    return { ok: false, error: packageError('PACKAGE_INVALID', 'This file could not be read as a package.', cause) };
  }

  const byName = new Map(entries.map((entry) => [entry.name, entry] as const));

  // 2. Is there a manifest, and does it parse?
  const manifestEntry = byName.get(MANIFEST_PATH);
  if (!manifestEntry) {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'This archive has no manifest.json, so it is not a MotionForge package.') };
  }
  let manifestText: string;
  try {
    manifestText = decoder.decode(manifestEntry.data);
  } catch {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'The package manifest is not valid UTF-8.') };
  }
  const parsed = parseManifest(manifestText);
  // 3. Kind and version. (parseManifest checks both, after structural parsing.)
  if (!parsed.ok) return parsed;
  const manifest = parsed.value;

  // 4. Every file the manifest lists is present.
  const listed = Object.keys(manifest.checksums.files);
  for (const path of listed) {
    if (!byName.has(path)) {
      return {
        ok: false,
        error: packageError('PACKAGE_INVALID', `This package is missing a file its manifest lists: ${path}.`),
      };
    }
  }

  // 5. Every checksum matches.
  for (const path of listed) {
    const entry = byName.get(path)!;
    const actual = await sha256Hex(entry.data);
    if (actual !== manifest.checksums.files[path]) {
      return {
        ok: false,
        error: packageError(
          'CHECKSUM_MISMATCH',
          `${path} does not match the checksum recorded in the manifest — the package has been modified or damaged.`,
        ),
      };
    }
  }

  // 6. Every archive file is listed (manifest.json itself excepted).
  for (const entry of entries) {
    if (entry.name === MANIFEST_PATH) continue;
    if (!(entry.name in manifest.checksums.files)) {
      return {
        ok: false,
        error: packageError(
          'PACKAGE_INVALID',
          `This package contains a file its manifest does not list: ${entry.name}. It is either damaged or not a MotionForge package.`,
        ),
      };
    }
  }

  // 7. Document version.
  const documentEntry = byName.get(DOCUMENT_PATH);
  if (!documentEntry) {
    return { ok: false, error: packageError('PACKAGE_INVALID', 'This package has no document.json.') };
  }
  if (typeof manifest.schemaVersion === 'number' && manifest.schemaVersion > CURRENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: packageError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `This package holds a schema v${String(manifest.schemaVersion)} document; this build reads up to v${String(CURRENT_SCHEMA_VERSION)}.`,
      ),
    };
  }

  // 8. The document validates.
  let documentText: string;
  try {
    documentText = decoder.decode(documentEntry.data);
  } catch {
    return { ok: false, error: packageError('INVALID_PROJECT', 'The document inside this package is not valid UTF-8.') };
  }
  const decoded = deserializeProject(documentText);
  if (!decoded.ok) {
    return {
      ok: false,
      error: packageError('INVALID_PROJECT', `The document inside this package could not be opened: ${decoded.error.message}`, decoded.error),
    };
  }
  const document = decoded.document;
  const validated = validateProjectDocument(document);
  if (!validated.ok) {
    const issues: DomainIssue[] = [...validated.issues];
    return {
      ok: false,
      error: domainError('INVALID_PROJECT', 'The document inside this package failed validation.', { issues }),
    };
  }

  // 9. Every asset the document references exists.
  const warnings: string[] = [];
  const referenced = referencedAssetIds(document);
  const present = new Set(manifest.assets.map((a) => a.id));
  for (const id of referenced) {
    if (!present.has(id)) {
      return {
        ok: false,
        error: packageError(
          'MISSING_ASSET',
          `This project uses an asset that is not in the package: ${id}. Export it again from a machine that has the file.`,
        ),
      };
    }
  }

  const assets = manifest.assets.map((entry) => {
    const file = byName.get(entry.path)!;
    return { id: entry.id, bytes: file.data, entry };
  });

  const fonts = manifest.fonts.map((entry) => {
    const file = byName.get(entry.path);
    if (!file) {
      /**
       * Two different absences.
       *
       * A `restricted` font is *supposed* to be missing — its licence forbids
       * packaging, and the manifest says so. That is not a warning: warning about a
       * documented, correct outcome trains people to ignore warnings. Any other font
       * that is absent is a real gap and is reported.
       */
      if (entry.embedding !== 'restricted') {
        warnings.push(`Font "${entry.family} ${entry.style}" was not embedded in this package.`);
      }
      void warnings;
      return { id: entry.id, bytes: null, entry };
    }
    return { id: entry.id, bytes: file.data, entry };
  });

  const thumbnail = byName.get(THUMBNAIL_PATH)?.data ?? null;

  return { ok: true, value: { manifest, document, assets, fonts, thumbnail, warnings } };
}

/**
 * Asset ids the document refers to.
 *
 * Reads `assetId` off any layer that has one, rather than importing a typed
 * accessor: image layers are the first thing to carry it, and a hard-coded layer
 * kind check here would silently stop checking when the next kind gains an asset.
 *
 * A 3D layer's scene refers to assets too (R6.5): an object's `modelAssetId` and its
 * material's texture slots. Missed here, a package could ship without the model it draws
 * and open as a scene of empty objects with no word said.
 */
export function referencedAssetIds(document: ProjectDocument): readonly string[] {
  const ids = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === 'string' && value.length > 0) ids.add(value);
  };
  for (const composition of document.compositions) {
    for (const layer of composition.layers as readonly unknown[]) {
      if (!isRecord(layer)) continue;
      add(layer['assetId']);
      const scene = layer['scene'];
      // A scene's environment map (R6.7) travels with the project like the models it lights.
      if (isRecord(scene) && isRecord(scene['environment'])) add(scene['environment']['assetId']);
      if (!isRecord(scene) || !Array.isArray(scene['objects'])) continue;
      for (const object of scene['objects'] as readonly unknown[]) {
        if (!isRecord(object)) continue;
        add(object['modelAssetId']);
        const material = object['material'];
        if (!isRecord(material)) continue;
        add(material['baseColorTextureId']);
        add(material['normalTextureId']);
        add(material['roughnessTextureId']);
      }
    }
  }
  return [...ids];
}

/**
 * Filename for an exported package, safe on every platform.
 *
 * Project names are free text, and a name like `../../.bashrc` would otherwise pick
 * the download path on a careless client. Everything outside `[A-Za-z0-9-_]` becomes
 * a dash — including dots, which rules out `..` segments, a leading dot hiding the
 * file, and a name that ends in `.mfproj` gaining a second extension.
 */
export function packageFileName(name: string): string {
  const safe = name
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${safe.length > 0 ? safe : 'project'}${PACKAGE_EXTENSION}`;
}
