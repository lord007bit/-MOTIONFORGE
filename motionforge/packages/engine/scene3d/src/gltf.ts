/**
 * glTF / GLB import (R6.5): bytes in, plain `Scene3DModelIr` out.
 *
 * ## Two passes, on purpose
 *
 * 1. `inspectModel` reads the container and the JSON **without** three.js and without decoding
 *    anything. It is where every limit is enforced and every unsupported feature is named: the
 *    file size, the triangle count (from accessor counts, which the file cannot lie about without
 *    also failing to parse), external file references, and required extensions we cannot honour.
 *    A refused file costs a JSON parse, never a decode — a 2 GB model fails with a sentence, not
 *    by exhausting the tab's memory.
 * 2. `parseModel` hands an accepted file to three's `GLTFLoader` (MIT, already a dependency) and
 *    flattens the result into plain arrays: one entry per drawable primitive, with its model-space
 *    matrix, geometry and a material in the same IR shape a primitive object uses.
 *
 * ## Why flatten instead of keeping three's objects
 *
 * The IR is plain data everywhere else (ADR-0006: this package is the only owner of three), the
 * material and geometry caches are keyed by strings, and the scene graph adapter already knows how
 * to turn IR materials into shaders. Rebuilding from the flattened form means an imported model
 * goes through the same caches, colour-space rules and texture uploads as a primitive — so the
 * viewport, the preview and the export renderer draw it the same way by construction.
 *
 * ## What is supported (and what is not)
 *
 * Static meshes (triangle lists; strips and fans are converted by the loader), the node hierarchy
 * baked into each mesh's matrix, metallic-roughness PBR factors, emissive, double-sidedness, and
 * the base-colour, normal and roughness maps embedded in the file. Postponed, and reported rather
 * than silently dropped where the file declares them: animations, skins, morph targets, cameras,
 * lights, points and lines, the metalness and occlusion maps, texture transforms, alpha masking
 * and compression extensions (Draco, meshopt, KTX2).
 */
import { DoubleSide, Matrix4, Vector3, type BufferAttribute, type InterleavedBufferAttribute, type Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Scene3DMaterialIr, Scene3DModelIr, Scene3DModelMeshIr, Scene3DTextureIr } from '@mf/ir';

/** The import caps (plan §R6.5). Chosen so a capped model stays well inside a laptop GPU's memory. */
export const MODEL_LIMITS: ModelLimits = Object.freeze({
  /** File size. Large enough for a detailed prop with 2K textures; small enough to hold in memory twice. */
  maxBytes: 32 * 1024 * 1024,
  /** Triangles across the whole model. */
  maxTriangles: 500_000,
  /** Drawable primitives — each is a draw call. */
  maxMeshes: 256,
  /** Embedded images. */
  maxTextures: 16,
  /** Longest texture side; larger images are downscaled on import, which the result reports. */
  maxTextureSide: 4096,
});

export interface ModelLimits {
  readonly maxBytes: number;
  readonly maxTriangles: number;
  readonly maxMeshes: number;
  readonly maxTextures: number;
  readonly maxTextureSide: number;
}

/** Extensions the loader handles with no extra setup and whose effect we either keep or can ignore. */
const TOLERATED_EXTENSIONS = new Set([
  'KHR_materials_emissive_strength',
  'KHR_materials_unlit',
  'KHR_mesh_quantization',
  'KHR_texture_transform',
  'KHR_materials_ior',
  'KHR_materials_specular',
]);

export interface ModelInspection {
  readonly container: 'glb' | 'gltf';
  readonly triangles: number;
  readonly meshes: number;
  readonly materials: number;
  readonly textures: number;
  /** Things the file contains that the import will not keep, as short phrases. */
  readonly ignored: readonly string[];
}

export type ModelCheck = { readonly ok: true; readonly inspection: ModelInspection } | { readonly ok: false; readonly message: string };

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;

/** Read the JSON part of a `.glb` or `.gltf` file, or explain why it is not one. */
function readJson(bytes: Uint8Array): { container: 'glb' | 'gltf'; json: Record<string, unknown> } | string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength >= 12 && view.getUint32(0, true) === GLB_MAGIC) {
    const version = view.getUint32(4, true);
    if (version !== 2) return `This is a glTF ${String(version)}.0 binary; only glTF 2.0 is supported.`;
    if (bytes.byteLength < 20) return 'The GLB file is truncated: it ends before its first chunk.';
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== CHUNK_JSON || 20 + jsonLength > bytes.byteLength) {
      return 'The GLB file is damaged: its first chunk is not a complete JSON chunk.';
    }
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
      if (typeof parsed !== 'object' || parsed === null) return 'The GLB file’s JSON chunk is not an object.';
      return { container: 'glb', json: parsed as Record<string, unknown> };
    } catch {
      return 'The GLB file is damaged: its JSON chunk does not parse.';
    }
  }
  // A .gltf is JSON text; allow a UTF-8 byte-order mark and leading whitespace.
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  while (start < bytes.length && (bytes[start] === 0x20 || bytes[start] === 0x0a || bytes[start] === 0x0d || bytes[start] === 0x09)) start += 1;
  if (bytes[start] !== 0x7b /* { */) return 'This file is not a glTF model: it is neither a GLB binary nor glTF JSON.';
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(start)));
    if (typeof parsed !== 'object' || parsed === null) return 'This file is not a glTF model.';
    return { container: 'gltf', json: parsed as Record<string, unknown> };
  } catch {
    return 'This file is not a glTF model: its JSON does not parse.';
  }
}

const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null) : [];

/**
 * Check a file against the limits and the supported feature set without decoding it.
 *
 * Every refusal is one sentence that names the file's problem and, where there is one, what to do.
 */
export function inspectModel(bytes: Uint8Array, limits: ModelLimits = MODEL_LIMITS): ModelCheck {
  const mb = (n: number): string => `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  if (bytes.byteLength === 0) return { ok: false, message: 'The file is empty.' };
  if (bytes.byteLength > limits.maxBytes) {
    return { ok: false, message: `The model is ${mb(bytes.byteLength)}; the limit is ${mb(limits.maxBytes)}. Reduce its textures or polygon count and export again.` };
  }
  const read = readJson(bytes);
  if (typeof read === 'string') return { ok: false, message: read };
  const { container, json } = read;

  const asset = json['asset'] as Record<string, unknown> | undefined;
  const version = typeof asset?.['version'] === 'string' ? asset['version'] : '';
  if (!version.startsWith('2.')) {
    return { ok: false, message: version ? `This is a glTF ${version} file; only glTF 2.0 is supported.` : 'The file has no glTF version; it is not a valid glTF 2.0 model.' };
  }

  const required = Array.isArray(json['extensionsRequired']) ? (json['extensionsRequired'] as unknown[]).filter((e): e is string => typeof e === 'string') : [];
  const unsupported = required.filter((e) => !TOLERATED_EXTENSIONS.has(e));
  if (unsupported.length > 0) {
    const named = unsupported.join(', ');
    const hint = unsupported.some((e) => /draco|meshopt|basisu|ktx/i.test(e)) ? ' Export it again without mesh or texture compression.' : '';
    return { ok: false, message: `The model requires ${named}, which MotionForge does not support.${hint}` };
  }

  // Every buffer and image must be inside the file: there is nowhere to fetch a sibling from.
  const buffers = list(json['buffers']);
  for (const [i, buffer] of buffers.entries()) {
    const uri = buffer['uri'];
    if (uri === undefined) {
      if (container === 'gltf' || i > 0) return { ok: false, message: 'The model’s binary data is missing. Export it as a single .glb file.' };
      continue;
    }
    if (typeof uri !== 'string' || !uri.startsWith('data:')) {
      return { ok: false, message: `The model refers to a separate file (${String(uri)}). Export it as a single .glb file, or a .gltf with embedded data.` };
    }
  }
  const images = list(json['images']);
  for (const image of images) {
    const uri = image['uri'];
    if (typeof uri === 'string' && !uri.startsWith('data:')) {
      return { ok: false, message: `The model refers to a separate image (${uri}). Export it as a single .glb file so its textures travel with it.` };
    }
  }
  if (images.length > limits.maxTextures) {
    return { ok: false, message: `The model has ${String(images.length)} textures; the limit is ${String(limits.maxTextures)}.` };
  }

  // Triangles, from accessor counts: indices if present, otherwise vertices.
  const accessors = list(json['accessors']);
  let triangles = 0;
  let meshes = 0;
  let droppedPrimitives = 0;
  for (const mesh of list(json['meshes'])) {
    for (const primitive of list(mesh['primitives'])) {
      const mode = typeof primitive['mode'] === 'number' ? primitive['mode'] : 4;
      if (mode < 4) {
        droppedPrimitives += 1;
        continue;
      }
      const attributes = (primitive['attributes'] ?? {}) as Record<string, unknown>;
      const indexAccessor = typeof primitive['indices'] === 'number' ? accessors[primitive['indices']] : undefined;
      const positionAccessor = typeof attributes['POSITION'] === 'number' ? accessors[attributes['POSITION']] : undefined;
      if (!positionAccessor) return { ok: false, message: 'A mesh in the model has no vertex positions; the file is not valid glTF.' };
      const count = Number((indexAccessor ?? positionAccessor)['count'] ?? 0);
      if (!Number.isFinite(count) || count < 0) return { ok: false, message: 'A mesh in the model has an invalid vertex count.' };
      triangles += mode === 4 ? Math.floor(count / 3) : Math.max(0, count - 2);
      meshes += 1;
    }
  }
  if (meshes === 0) return { ok: false, message: 'The model contains no triangle meshes, so there is nothing to draw.' };
  if (triangles > limits.maxTriangles) {
    return { ok: false, message: `The model has ${triangles.toLocaleString('en-GB')} triangles; the limit is ${limits.maxTriangles.toLocaleString('en-GB')}. Decimate it and export again.` };
  }
  if (meshes > limits.maxMeshes) {
    return { ok: false, message: `The model has ${String(meshes)} separate meshes; the limit is ${String(limits.maxMeshes)}. Join meshes that share a material and export again.` };
  }

  const ignored: string[] = [];
  if (list(json['animations']).length > 0) ignored.push('animations');
  if (list(json['skins']).length > 0) ignored.push('skinning');
  if (list(json['cameras']).length > 0) ignored.push('cameras');
  if (droppedPrimitives > 0) ignored.push('points and lines');
  const extensionsUsed = Array.isArray(json['extensionsUsed']) ? (json['extensionsUsed'] as unknown[]) : [];
  if (extensionsUsed.includes('KHR_lights_punctual')) ignored.push('lights');

  return {
    ok: true,
    inspection: { container, triangles, meshes, materials: list(json['materials']).length, textures: images.length, ignored },
  };
}

export type ModelParseResult =
  | { readonly ok: true; readonly model: Scene3DModelIr; readonly inspection: ModelInspection; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly message: string };

/** Decoded image pixels: straight-alpha RGBA8, top-left origin. `null` when the image cannot be decoded. */
export type ModelImageDecoder = (bytes: Uint8Array, mimeType: string) => Promise<{ readonly width: number; readonly height: number; readonly data: Uint8Array | Uint8ClampedArray } | null>;

export interface ModelParseOptions {
  readonly limits?: ModelLimits;
  readonly timeoutMs?: number;
  /**
   * How embedded images are decoded. Defaults to `createImageBitmap` and a 2D canvas; the app
   * passes the decoder image import already uses, so a texture decodes exactly like an imported
   * image. Tests pass a pure decoder.
   */
  readonly decodeImage?: ModelImageDecoder;
}

/**
 * Parse a model into IR. `assetId` names the model's textures (`<assetId>#t<n>`), so it must be
 * the content-addressed id the bytes are stored under.
 *
 * ## The loader never fetches and never decodes an image
 *
 * The accepted file is rewritten into a single GLB **without** its images, textures and texture
 * references, and only then given to `GLTFLoader`; the embedded images are decoded here, through
 * `decodeImage`, and attached to the IR by material index. Three reasons:
 *
 *  - The loader decodes images through `fetch` of blob/data URLs and `createImageBitmap`. One
 *    image it cannot decode rejects the whole parse — a model refused because of a WebP thumbnail.
 *    Here a texture that will not decode is dropped and reported; the model still imports.
 *  - The same decoder as image import means the same colour handling and the same limits.
 *  - With no fetch, parsing is a pure function of the bytes, which is what lets it be unit-tested
 *    outside a browser and lets the export renderer rely on it.
 */
export async function parseModel(bytes: Uint8Array, assetId: string, options: ModelParseOptions = {}): Promise<ModelParseResult> {
  const limits = options.limits ?? MODEL_LIMITS;
  const checked = inspectModel(bytes, limits);
  if (!checked.ok) return checked;

  const split = splitContainer(bytes);
  if (typeof split === 'string') return { ok: false, message: split };
  const { json, bin } = split;

  const warnings: string[] = [];
  if (checked.inspection.ignored.length > 0) warnings.push(`Not imported: ${checked.inspection.ignored.join(', ')}.`);

  // ---- textures, decoded here --------------------------------------------------------------
  const decode = options.decodeImage ?? defaultDecodeImage;
  const images = list(json['images']);
  const textures = list(json['textures']);
  const materials = list(json['materials']);
  const views = list(json['bufferViews']);
  const decodedByImage = new Map<number, { width: number; height: number; pixels: Uint8Array } | null>();
  let downscaled = 0;
  let unreadable = 0;
  const imageBytes = (image: Record<string, unknown>): { bytes: Uint8Array; mime: string } | null => {
    const mime = typeof image['mimeType'] === 'string' ? image['mimeType'] : '';
    if (typeof image['bufferView'] === 'number') {
      const view = views[image['bufferView']];
      if (!view) return null;
      const offset = Number(view['byteOffset'] ?? 0);
      const length = Number(view['byteLength'] ?? 0);
      if (offset + length > bin.byteLength) return null;
      return { bytes: bin.subarray(offset, offset + length), mime };
    }
    if (typeof image['uri'] === 'string') {
      const data = decodeDataUri(image['uri']);
      return data ? { bytes: data.bytes, mime: mime || data.mime } : null;
    }
    return null;
  };
  const textureOf = async (ref: unknown): Promise<number | null> => {
    if (typeof ref !== 'object' || ref === null) return null;
    const index = (ref as Record<string, unknown>)['index'];
    if (typeof index !== 'number') return null;
    const source = textures[index]?.['source'];
    if (typeof source !== 'number' || !images[source]) return null;
    if (!decodedByImage.has(source)) {
      const raw = imageBytes(images[source]);
      let decoded: { width: number; height: number; pixels: Uint8Array } | null = null;
      if (raw) {
        try {
          const result = await decode(raw.bytes, raw.mime);
          if (result && result.width > 0 && result.height > 0 && result.data.byteLength === result.width * result.height * 4) {
            const fitted = fitTexture(result.width, result.height, new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength), limits.maxTextureSide);
            if (fitted.downscaled) downscaled += 1;
            decoded = fitted;
          }
        } catch {
          decoded = null;
        }
      }
      if (!decoded) unreadable += 1;
      decodedByImage.set(source, decoded);
    }
    return decodedByImage.get(source) ? source : null;
  };
  /** Material index → its three slots, as image indices. */
  const slots = await Promise.all(materials.map(async (m) => {
    const pbr = (m['pbrMetallicRoughness'] ?? {}) as Record<string, unknown>;
    return {
      base: await textureOf(pbr['baseColorTexture']),
      normal: await textureOf(m['normalTexture']),
      roughness: await textureOf(pbr['metallicRoughnessTexture']),
    };
  }));
  const textureIr = (image: number | null, srgb: boolean): Scene3DTextureIr | null => {
    if (image === null) return null;
    const d = decodedByImage.get(image);
    return d ? { assetId: `${assetId}#t${String(image)}`, width: d.width, height: d.height, pixels: d.pixels, srgb } : null;
  };

  // ---- geometry and factors, through the loader ---------------------------------------------
  let gltf: Awaited<ReturnType<GLTFLoader['parseAsync']>>;
  try {
    const glbBytes = writeGlb(withoutTextures(json, bin.byteLength), bin);
    gltf = await withTimeout(new GLTFLoader().parseAsync(glbBytes.buffer as ArrayBuffer, ''), options.timeoutMs ?? 30_000);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message.replace(/^THREE\.GLTFLoader:\s*/, '') : String(cause);
    return { ok: false, message: `The model could not be read: ${detail}` };
  }

  gltf.scene.updateMatrixWorld(true);
  const meshes: Scene3DModelMeshIr[] = [];
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = new Vector3(-Infinity, -Infinity, -Infinity);
  const point = new Vector3();
  let triangles = 0;
  let morphs = false;
  gltf.scene.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.isMesh !== true) return;
    const geometry = mesh.geometry;
    if (Object.keys(geometry.morphAttributes).length > 0) morphs = true;
    const position = geometry.getAttribute('position') as BufferAttribute | InterleavedBufferAttribute | undefined;
    if (!position) return;
    const positions = readVec(position, 3, false);
    const normalAttr = geometry.getAttribute('normal') as BufferAttribute | InterleavedBufferAttribute | undefined;
    const uvAttr = geometry.getAttribute('uv') as BufferAttribute | InterleavedBufferAttribute | undefined;
    const indices = geometry.index ? Uint32Array.from(geometry.index.array as ArrayLike<number>) : null;
    const matrix = new Matrix4().copy(mesh.matrixWorld);
    for (let i = 0; i < positions.length; i += 3) {
      point.set(positions[i]!, positions[i + 1]!, positions[i + 2]!).applyMatrix4(matrix);
      lo.min(point);
      hi.max(point);
    }
    triangles += Math.floor((indices ? indices.length : positions.length / 3) / 3);
    const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as unknown as GltfMaterialLike | undefined;
    const index = material ? (gltf.parser.associations.get(material as never) as { materials?: number } | undefined)?.materials : undefined;
    const slot = index !== undefined ? slots[index] : undefined;
    meshes.push({
      matrix: matrix.toArray(),
      positions,
      normals: normalAttr ? readVec(normalAttr, 3, false) : null,
      // glTF puts v = 0 at the image's top; three's primitives (and our uploads) put it at the bottom.
      uvs: uvAttr ? readVec(uvAttr, 2, true) : null,
      indices,
      material: materialIr(material, {
        base: textureIr(slot?.base ?? null, true),
        normal: textureIr(slot?.normal ?? null, false),
        roughness: textureIr(slot?.roughness ?? null, false),
      }),
    });
  });
  disposeLoaded(gltf.scene);

  if (meshes.length === 0) return { ok: false, message: 'The model contains no meshes that can be drawn.' };
  if (morphs) warnings.push('Morph targets were not imported; the model is shown in its base shape.');
  if (downscaled > 0) warnings.push(`${String(downscaled)} texture${downscaled === 1 ? ' was' : 's were'} larger than ${String(limits.maxTextureSide)} px and ${downscaled === 1 ? 'was' : 'were'} downscaled.`);
  if (unreadable > 0) warnings.push(`${String(unreadable)} texture${unreadable === 1 ? '' : 's'} could not be decoded and ${unreadable === 1 ? 'is' : 'are'} not shown.`);

  return {
    ok: true,
    model: { assetId, meshes, boundsMin: [lo.x, lo.y, lo.z], boundsMax: [hi.x, hi.y, hi.z], triangles },
    inspection: checked.inspection,
    warnings,
  };
}

/** The JSON and one binary body. A `.gltf`'s `data:` buffers are decoded and concatenated. */
function splitContainer(bytes: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array } | string {
  const read = readJson(bytes);
  if (typeof read === 'string') return read;
  const json = structuredClone(read.json);
  if (read.container === 'glb') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const jsonLength = view.getUint32(12, true);
    let offset = 20 + jsonLength;
    while (offset + 8 <= bytes.byteLength) {
      const length = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      if (type === 0x004e4942 /* BIN */) {
        if (offset + 8 + length > bytes.byteLength) return 'The GLB file is damaged: its binary chunk is truncated.';
        return { json, bin: bytes.subarray(offset + 8, offset + 8 + length) };
      }
      offset += 8 + length;
    }
    return { json, bin: new Uint8Array(0) };
  }
  // .gltf: every buffer is a data: URI (inspection guarantees it). Concatenate, 4-byte aligned.
  const buffers = list(json['buffers']);
  const parts: Uint8Array[] = [];
  const starts: number[] = [];
  let total = 0;
  for (const buffer of buffers) {
    const data = decodeDataUri(String(buffer['uri'] ?? ''));
    if (!data) return 'The model’s embedded data is not valid base64.';
    total = Math.ceil(total / 4) * 4;
    starts.push(total);
    parts.push(data.bytes);
    total += data.bytes.byteLength;
  }
  const bin = new Uint8Array(Math.ceil(total / 4) * 4);
  parts.forEach((p, i) => { bin.set(p, starts[i]!); });
  for (const view of list(json['bufferViews'])) {
    const b = typeof view['buffer'] === 'number' ? view['buffer'] : 0;
    view['byteOffset'] = Number(view['byteOffset'] ?? 0) + (starts[b] ?? 0);
    view['buffer'] = 0;
  }
  return { json, bin };
}

/** A copy of the JSON with every image, texture and texture reference removed (see `parseModel`). */
function withoutTextures(json: Record<string, unknown>, binLength: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...json };
  delete out['images'];
  delete out['textures'];
  delete out['samplers'];
  out['buffers'] = [{ byteLength: binLength }];
  const strip = (names: unknown): string[] | undefined => {
    if (!Array.isArray(names)) return undefined;
    const left = (names as unknown[]).filter((n): n is string => typeof n === 'string' && n !== 'KHR_texture_transform' && n !== 'KHR_texture_basisu' && n !== 'EXT_texture_webp' && n !== 'EXT_texture_avif');
    return left;
  };
  const used = strip(json['extensionsUsed']);
  if (used) out['extensionsUsed'] = used;
  const required = strip(json['extensionsRequired']);
  if (required) out['extensionsRequired'] = required;
  out['materials'] = list(json['materials']).map((m) => {
    const copy: Record<string, unknown> = { ...m };
    delete copy['normalTexture'];
    delete copy['occlusionTexture'];
    delete copy['emissiveTexture'];
    if (typeof m['pbrMetallicRoughness'] === 'object' && m['pbrMetallicRoughness'] !== null) {
      const pbr: Record<string, unknown> = { ...(m['pbrMetallicRoughness'] as Record<string, unknown>) };
      delete pbr['baseColorTexture'];
      delete pbr['metallicRoughnessTexture'];
      copy['pbrMetallicRoughness'] = pbr;
    }
    // Material extensions may reference textures too; keep only the factor-only ones we read.
    if (typeof m['extensions'] === 'object' && m['extensions'] !== null) {
      const ext = m['extensions'] as Record<string, unknown>;
      const kept: Record<string, unknown> = {};
      for (const name of ['KHR_materials_emissive_strength', 'KHR_materials_unlit']) if (ext[name] !== undefined) kept[name] = ext[name];
      copy['extensions'] = kept;
    }
    return copy;
  });
  return out;
}

function writeGlb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const binPadded = Math.ceil(bin.byteLength / 4) * 4;
  const total = 12 + 8 + jsonPadded + (binPadded > 0 ? 8 + binPadded : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonPadded, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonPadded);
  if (binPadded > 0) {
    const at = 20 + jsonPadded;
    view.setUint32(at, binPadded, true);
    view.setUint32(at + 4, 0x004e4942, true);
    out.set(bin, at + 8);
  }
  return out;
}

function decodeDataUri(uri: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(uri);
  if (!match) return null;
  try {
    if (match[2]) {
      const binary = atob(match[3] ?? '');
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return { bytes, mime: match[1] ?? '' };
    }
    return { bytes: new TextEncoder().encode(decodeURIComponent(match[3] ?? '')), mime: match[1] ?? '' };
  } catch {
    return null;
  }
}

/** Downscale (nearest-neighbour box) an image whose longest side exceeds the cap. */
function fitTexture(width: number, height: number, pixels: Uint8Array, maxSide: number): { width: number; height: number; pixels: Uint8Array; downscaled: boolean } {
  if (Math.max(width, height) <= maxSide) return { width, height, pixels, downscaled: false };
  const scale = maxSide / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) / scale));
      out.set(pixels.subarray((sy * width + sx) * 4, (sy * width + sx) * 4 + 4), (y * w + x) * 4);
    }
  }
  return { width: w, height: h, pixels: out, downscaled: true };
}

/** `createImageBitmap` and a 2D canvas: the browser default. `null` outside a browser. */
const defaultDecodeImage: ModelImageDecoder = async (bytes, mimeType) => {
  if (typeof createImageBitmap === 'undefined') return null;
  const bitmap = await createImageBitmap(new Blob([bytes.slice()], { type: mimeType }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    const canvas = makeCanvas(bitmap.width, bitmap.height);
    const context = canvas?.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return { width: bitmap.width, height: bitmap.height, data };
  } finally {
    bitmap.close();
  }
};

/** The subset of three's standard/physical/basic material fields the conversion reads. */
interface GltfMaterialLike {
  readonly color?: { r: number; g: number; b: number };
  readonly opacity?: number;
  readonly roughness?: number;
  readonly metalness?: number;
  readonly emissive?: { r: number; g: number; b: number };
  readonly emissiveIntensity?: number;
  readonly side?: number;
  readonly isMeshBasicMaterial?: boolean;
}

/**
 * The loader's material, as IR. Colours stay linear: the loader stores glTF factors (which are
 * linear by the spec) in three's linear working space, which is the space the IR is in.
 */
function materialIr(
  material: GltfMaterialLike | undefined,
  maps: { base: Scene3DTextureIr | null; normal: Scene3DTextureIr | null; roughness: Scene3DTextureIr | null },
): Scene3DMaterialIr {
  const c = material?.color ?? { r: 1, g: 1, b: 1 };
  const e = material?.emissive ?? { r: 0, g: 0, b: 0 };
  const opacity = clamp01(material?.opacity ?? 1);
  /**
   * An unlit material (KHR_materials_unlit) has no lighting model of its own here; it is drawn as
   * a fully rough dielectric with its colour as emission, which is how it looks under the default
   * lights — the closest the standard material gets without a second shader family.
   */
  const unlit = material?.isMeshBasicMaterial === true;
  return {
    baseColor: [c.r, c.g, c.b, opacity],
    roughness: unlit ? 1 : clamp01(material?.roughness ?? 1),
    metalness: unlit ? 0 : clamp01(material?.metalness ?? 0),
    emissive: unlit ? [c.r, c.g, c.b, 1] : [e.r, e.g, e.b, 1],
    emissiveIntensity: unlit ? 1 : Math.max(0, material?.emissiveIntensity ?? 1),
    opacity,
    baseColorTexture: maps.base,
    normalTexture: unlit ? null : maps.normal,
    roughnessTexture: unlit ? null : maps.roughness,
    doubleSided: material?.side === DoubleSide,
    depthWrite: opacity >= 1,
  };
}

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Copy an attribute into a tight `Float32Array`, de-interleaving and de-normalising as needed. */
function readVec(attribute: BufferAttribute | InterleavedBufferAttribute, size: 2 | 3, flipV: boolean): Float32Array {
  const out = new Float32Array(attribute.count * size);
  for (let i = 0; i < attribute.count; i += 1) {
    out[i * size] = attribute.getX(i);
    out[i * size + 1] = flipV ? 1 - attribute.getY(i) : attribute.getY(i);
    if (size === 3) out[i * size + 2] = attribute.getZ(i);
  }
  return out;
}

function makeCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) return null;
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** The loader's own geometries and materials are copied out; release them. */
function disposeLoaded(root: { traverse: (cb: (o: unknown) => void) => void }): void {
  root.traverse((object) => {
    const mesh = object as Partial<Mesh>;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) material.dispose();
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`reading it took longer than ${String(Math.round(ms / 1000))} s`)); }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); },
    );
  });
}
