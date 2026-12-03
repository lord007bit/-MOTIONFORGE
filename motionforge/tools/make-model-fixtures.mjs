#!/usr/bin/env node
/**
 * Writes the glTF fixtures used by the R6.5 and R8.8 tests (`tests/fixtures/models/`).
 *
 * Built here, byte by byte, rather than downloaded: the files are tiny, their every vertex is
 * known to the tests that assert on them, and there is no licence question — they are generated
 * by this script, in this repository (plan §R6 testing: "created in-house or CC0").
 *
 *   node tools/make-model-fixtures.mjs          # write
 *   node tools/make-model-fixtures.mjs --check  # fail if the committed files differ
 *
 * Output is deterministic (no timestamps; zlib at a fixed level), so `--check` is meaningful.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'fixtures', 'models');

// ---------------------------------------------------------------- PNG ----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(width, height, pixel) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      const o = y * (width * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The crate texture: 64×64, a 2×2 checker of orange and blue, with the **top-left** quadrant
 * orange. The GPU golden asserts that quadrant lands where glTF says the image's top-left goes,
 * which is what catches a flipped V.
 */
const CRATE_ORANGE = [235, 120, 20];
const CRATE_BLUE = [30, 70, 200];
const crateTexture = png(64, 64, (x, y) => ((x < 32) === (y < 32) ? CRATE_ORANGE : CRATE_BLUE));

// ---------------------------------------------------------------- mesh ----
/** A unit cube as 6 faces × 4 vertices, with outward normals and glTF UVs (v = 0 at image top). */
function cube(half) {
  const faces = [
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
    { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  ];
  const positions = [], normals = [], uvs = [], indices = [];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let i = 0; i < 3; i += 1) positions.push(half * (f.n[i] + su * f.u[i] + sv * f.v[i]));
      normals.push(...f.n);
      // Image top (v=0) at the face's +v edge.
      uvs.push((su + 1) / 2, (1 - sv) / 2);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, uvs, indices };
}

/** A square pyramid (4 sides + base), flat-shaded by leaving normals to the importer. */
function pyramid(half, height) {
  const p = [
    [-half, 0, -half], [half, 0, -half], [half, 0, half], [-half, 0, half], [0, height, 0],
  ];
  const tris = [[0, 4, 1], [1, 4, 2], [2, 4, 3], [3, 4, 0], [0, 1, 2], [0, 2, 3]];
  const positions = [];
  for (const t of tris) for (const i of t) positions.push(...p[i]);
  return { positions };
}

// ------------------------------------------------------------- buffers ----
class BinaryBuilder {
  constructor() { this.parts = []; this.length = 0; this.views = []; this.accessors = []; }
  align() {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.parts.push(Buffer.alloc(pad)); this.length += pad; }
  }
  view(bytes, target) {
    this.align();
    const view = { buffer: 0, byteOffset: this.length, byteLength: bytes.length, ...(target ? { target } : {}) };
    this.parts.push(bytes);
    this.length += bytes.length;
    this.views.push(view);
    return this.views.length - 1;
  }
  floats(values, type, withBounds) {
    const size = type === 'VEC3' ? 3 : 2;
    const bytes = Buffer.from(new Float32Array(values).buffer);
    const accessor = { bufferView: this.view(bytes, 34962), componentType: 5126, count: values.length / size, type };
    if (withBounds) {
      const min = Array(size).fill(Infinity), max = Array(size).fill(-Infinity);
      for (let i = 0; i < values.length; i += 1) {
        min[i % size] = Math.min(min[i % size], values[i]);
        max[i % size] = Math.max(max[i % size], values[i]);
      }
      Object.assign(accessor, { min, max });
    }
    this.accessors.push(accessor);
    return this.accessors.length - 1;
  }
  indices(values) {
    const bytes = Buffer.from(new Uint16Array(values).buffer);
    this.accessors.push({ bufferView: this.view(bytes, 34963), componentType: 5123, count: values.length, type: 'SCALAR' });
    return this.accessors.length - 1;
  }
  /** Any accessor (R8.8): float or unsigned-byte components, optional target and bounds. */
  accessor(values, type, { componentType = 5126, target, bounds = false } = {}) {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const bytes = componentType === 5121 ? Buffer.from(Uint8Array.from(values)) : Buffer.from(new Float32Array(values).buffer);
    const accessor = { bufferView: this.view(bytes, target), componentType, count: values.length / size, type };
    if (bounds) {
      const min = Array(size).fill(Infinity), max = Array(size).fill(-Infinity);
      for (let i = 0; i < values.length; i += 1) {
        min[i % size] = Math.min(min[i % size], values[i]);
        max[i % size] = Math.max(max[i % size], values[i]);
      }
      Object.assign(accessor, { min, max });
    }
    this.accessors.push(accessor);
    return this.accessors.length - 1;
  }
  bytes() { this.align(); return Buffer.concat(this.parts); }
}

function glb(json, bin) {
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = Buffer.concat([jsonBytes, Buffer.alloc((4 - (jsonBytes.length % 4)) % 4, 0x20)]);
  const binPad = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonPad.length + 8 + binPad.length, 8);
  const ch = (type, data) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, data]);
  };
  return Buffer.concat([header, ch(0x4e4f534a, jsonPad), ch(0x004e4942, binPad)]);
}

const ASSET = { version: '2.0', generator: 'MotionForge tools/make-model-fixtures.mjs' };

/**
 * `textured-crate.glb`: a 1 m textured cube at the origin, and a child node — a red pyramid,
 * 0.5 m wide and tall, sitting on the cube's top face — so the hierarchy has to be baked.
 * 12 + 6 = 18 triangles, 2 meshes, 2 materials, 1 texture.
 */
function texturedCrate() {
  const b = new BinaryBuilder();
  const c = cube(0.5);
  const cubePrim = {
    attributes: { POSITION: b.floats(c.positions, 'VEC3', true), NORMAL: b.floats(c.normals, 'VEC3'), TEXCOORD_0: b.floats(c.uvs, 'VEC2') },
    indices: b.indices(c.indices),
    material: 0,
  };
  const p = pyramid(0.25, 0.5);
  const pyramidPrim = { attributes: { POSITION: b.floats(p.positions, 'VEC3', true) }, material: 1 };
  const imageView = b.view(crateTexture);
  const json = {
    asset: ASSET,
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Crate', mesh: 0, children: [1] },
      { name: 'Roof', mesh: 1, translation: [0, 0.5, 0] },
    ],
    meshes: [{ name: 'CrateMesh', primitives: [cubePrim] }, { name: 'RoofMesh', primitives: [pyramidPrim] }],
    materials: [
      { name: 'Crate', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } },
      { name: 'Roof', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.05, 0.05, 1], metallicFactor: 0, roughnessFactor: 0.6 } },
    ],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    images: [{ bufferView: imageView, mimeType: 'image/png' }],
    accessors: b.accessors,
    bufferViews: b.views,
    buffers: [{ byteLength: 0 }],
  };
  const bin = b.bytes();
  json.buffers[0].byteLength = bin.length;
  return glb(json, bin);
}

/** `green-triangle.gltf`: one green triangle, JSON with an embedded `data:` buffer. */
function greenTriangle() {
  const b = new BinaryBuilder();
  const prim = { attributes: { POSITION: b.floats([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', true) }, material: 0 };
  const bin = b.bytes();
  const json = {
    asset: ASSET,
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [prim] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.1, 0.8, 0.2, 1] }, doubleSided: true }],
    accessors: b.accessors,
    bufferViews: b.views,
    buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString('base64')}` }],
  };
  return Buffer.from(`${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

/**
 * `animated-rig.glb` (R8.8): everything glTF animation can do, small enough to check by hand.
 *
 * - **Arm**: a 0.4 m square column, 2 m tall, with rings of 4 vertices at y = 0, 0.5, 1, 1.5, 2,
 *   skinned to two joints: *Rig* at the origin and its child *Elbow* at y = 1. Rings at y ≤ 0.5
 *   follow Rig, rings at y ≥ 1.5 follow Elbow, and the ring at y = 1 is weighted half and half.
 *   No normals (the renderer computes them). 36 triangles, orange.
 * - **Flag**: a 0.6 m blue square facing +Z at (1.2, 0.5, 0), with normals and one morph target
 *   that moves its top edge 0.4 m up and 0.3 m towards the viewer. 2 triangles.
 * - Clip **Bend** (2 s): Elbow rotates about Z from 0° to 90° at 1 s and back at 2 s (LINEAR,
 *   so spherical interpolation), and Flag slides up from y = 0.5 to 1.1 (LINEAR translation of a
 *   node that is not skinned).
 * - Clip **Wave** (1 s): Flag's morph weight eases from 0 to 1 (CUBICSPLINE, zero tangents, so
 *   0.15625 at 0.25 s and 0.5 at 0.5 s), and Rig jumps up 0.25 m at 0.5 s (STEP).
 */
function animatedRig() {
  const b = new BinaryBuilder();
  const ringsY = [0, 0.5, 1, 1.5, 2];
  const corners = [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]];
  const positions = [];
  const joints = [];
  const weights = [];
  for (const y of ringsY) {
    for (const [x, z] of corners) {
      positions.push(x, y, z);
      // Only the joints a vertex uses are listed (a zero weight names joint 0, as glTF asks).
      if (y < 1) { joints.push(0, 0, 0, 0); weights.push(1, 0, 0, 0); }
      else if (y > 1) { joints.push(1, 0, 0, 0); weights.push(1, 0, 0, 0); }
      else { joints.push(0, 1, 0, 0); weights.push(0.5, 0.5, 0, 0); }
    }
  }
  const indices = [];
  for (let ring = 0; ring < ringsY.length - 1; ring += 1) {
    for (let side = 0; side < 4; side += 1) {
      const a = ring * 4 + side, b2 = ring * 4 + ((side + 1) % 4), c = a + 4, d = b2 + 4;
      indices.push(a, b2, d, a, d, c);
    }
  }
  indices.push(0, 2, 1, 0, 3, 2); // bottom cap
  const top = (ringsY.length - 1) * 4;
  indices.push(top, top + 1, top + 2, top, top + 2, top + 3); // top cap
  const armPrim = {
    attributes: {
      POSITION: b.floats(positions, 'VEC3', true),
      JOINTS_0: b.accessor(joints, 'VEC4', { componentType: 5121, target: 34962 }),
      WEIGHTS_0: b.accessor(weights, 'VEC4', { target: 34962 }),
    },
    indices: b.indices(indices),
    material: 0,
  };
  const flagPositions = [-0.3, -0.3, 0, 0.3, -0.3, 0, 0.3, 0.3, 0, -0.3, 0.3, 0];
  const flagPrim = {
    attributes: { POSITION: b.floats(flagPositions, 'VEC3', true), NORMAL: b.floats([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3') },
    indices: b.indices([0, 1, 2, 0, 2, 3]),
    targets: [{ POSITION: b.accessor([0, 0, 0, 0, 0, 0, 0, 0.4, 0.3, 0, 0.4, 0.3], 'VEC3', { target: 34962, bounds: true }) }],
    material: 1,
  };
  const inverseBind = b.accessor([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1], 'MAT4');
  const s45 = Math.SQRT1_2;
  const bendTimes = b.accessor([0, 1, 2], 'SCALAR', { bounds: true });
  const bendRotation = b.accessor([0, 0, 0, 1, 0, 0, s45, s45, 0, 0, 0, 1], 'VEC4');
  const slideTimes = b.accessor([0, 2], 'SCALAR', { bounds: true });
  const slide = b.accessor([1.2, 0.5, 0, 1.2, 1.1, 0], 'VEC3');
  const waveTimes = b.accessor([0, 1], 'SCALAR', { bounds: true });
  const waveWeights = b.accessor([0, 0, 0, 0, 1, 0], 'SCALAR'); // (in, value, out) per key
  const hopTimes = b.accessor([0, 0.5], 'SCALAR', { bounds: true });
  const hop = b.accessor([0, 0, 0, 0, 0.25, 0], 'VEC3');
  const json = {
    asset: ASSET,
    scene: 0,
    scenes: [{ nodes: [0, 2, 3] }],
    nodes: [
      { name: 'Rig', children: [1] },
      { name: 'Elbow', translation: [0, 1, 0] },
      { name: 'Arm', mesh: 0, skin: 0 },
      { name: 'Flag', mesh: 1, translation: [1.2, 0.5, 0] },
    ],
    meshes: [{ name: 'ArmMesh', primitives: [armPrim] }, { name: 'FlagMesh', primitives: [flagPrim], weights: [0] }],
    skins: [{ name: 'ArmSkin', joints: [0, 1], inverseBindMatrices: inverseBind, skeleton: 0 }],
    animations: [
      {
        name: 'Bend',
        samplers: [{ input: bendTimes, output: bendRotation, interpolation: 'LINEAR' }, { input: slideTimes, output: slide, interpolation: 'LINEAR' }],
        channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }, { sampler: 1, target: { node: 3, path: 'translation' } }],
      },
      {
        name: 'Wave',
        samplers: [{ input: waveTimes, output: waveWeights, interpolation: 'CUBICSPLINE' }, { input: hopTimes, output: hop, interpolation: 'STEP' }],
        channels: [{ sampler: 0, target: { node: 3, path: 'weights' } }, { sampler: 1, target: { node: 0, path: 'translation' } }],
      },
    ],
    materials: [
      { name: 'Arm', pbrMetallicRoughness: { baseColorFactor: [0.9, 0.35, 0.05, 1], metallicFactor: 0, roughnessFactor: 0.7 } },
      { name: 'Flag', pbrMetallicRoughness: { baseColorFactor: [0.1, 0.3, 0.9, 1], metallicFactor: 0, roughnessFactor: 0.7 }, doubleSided: true },
    ],
    accessors: b.accessors,
    bufferViews: b.views,
    buffers: [{ byteLength: 0 }],
  };
  const bin = b.bytes();
  json.buffers[0].byteLength = bin.length;
  return glb(json, bin);
}

const FILES = {
  'animated-rig.glb': animatedRig(),
  'textured-crate.glb': texturedCrate(),
  'green-triangle.gltf': greenTriangle(),
};

const check = process.argv.includes('--check');
mkdirSync(OUT, { recursive: true });
let stale = 0;
for (const [name, bytes] of Object.entries(FILES)) {
  const path = join(OUT, name);
  if (check) {
    let existing = null;
    try { existing = readFileSync(path); } catch { /* missing */ }
    if (!existing || !existing.equals(bytes)) { console.error(`stale: ${path}`); stale += 1; }
  } else {
    writeFileSync(path, bytes);
    console.log(`wrote ${path} (${String(bytes.length)} bytes)`);
  }
}
if (stale > 0) process.exit(1);
