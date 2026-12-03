/**
 * Draco mesh decompression for glTF import (R6 follow-up F4), on the calling thread.
 *
 * three's `DRACOLoader` decodes in Web Workers it builds from blob URLs and fetches its decoder from
 * a configured path. Neither fits here: `parseModel` is a pure function of the bytes that runs the
 * same in the browser and in unit tests (no `Worker` in Node), and the app imports one model at a
 * time, so a worker pool buys nothing. This module does what the worker does — decode a Draco
 * buffer with Google's decoder (the glTF build three ships, Apache-2.0, `libs/draco/gltf/`) and
 * copy each attribute out — and hands `GLTFLoader` an object with the two methods it calls on a
 * Draco loader (`preload`, `decodeDracoFile`).
 *
 * Where the decoder comes from is the caller's concern: the app fetches the wrapper script and the
 * `.wasm` bundled by Vite on first use (`platform/draco.ts`); tests read the same two files from
 * `node_modules`. Either way they reach `instantiateDraco`.
 */
import { BufferAttribute, BufferGeometry } from 'three';

/** The parts of the emscripten Draco module the decode uses. */
interface DracoArray { readonly ptr: number }
interface DracoStatus { ok(): boolean; error_msg(): string }
interface DracoMeshLike extends DracoArray { num_faces(): number; num_points(): number }
interface DracoAttribute extends DracoArray { num_components(): number }
interface DracoDecoder extends DracoArray {
  GetEncodedGeometryType(array: Int8Array): number;
  DecodeArrayToMesh(array: Int8Array, length: number, mesh: DracoMeshLike): DracoStatus;
  GetAttributeByUniqueId(mesh: DracoMeshLike, id: number): DracoAttribute;
  GetAttributeDataArrayForAllPoints(mesh: DracoMeshLike, attribute: DracoAttribute, type: number, byteLength: number, ptr: number): boolean;
  GetTrianglesUInt32Array(mesh: DracoMeshLike, byteLength: number, ptr: number): boolean;
}
export interface DracoModule {
  readonly Decoder: new () => DracoDecoder;
  readonly Mesh: new () => DracoMeshLike;
  readonly TRIANGULAR_MESH: number;
  readonly HEAPF32: Float32Array;
  readonly DT_FLOAT32: number;
  readonly DT_INT8: number;
  readonly DT_INT16: number;
  readonly DT_INT32: number;
  readonly DT_UINT8: number;
  readonly DT_UINT16: number;
  readonly DT_UINT32: number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
  destroy(object: DracoArray): void;
}

/**
 * The decoder module, boxed: the emscripten module may be promise-like (it can carry a `then`), so
 * a promise that resolved with it directly would try to chain through it. Three boxes it the same way.
 */
export interface DracoBox { readonly draco: DracoModule }

/** Supplies the decoder module; the loader below calls it at most once. */
export type DracoModuleLoader = () => Promise<DracoBox>;

/**
 * Instantiate the decoder from the wrapper script's source and the `.wasm` bytes. The wrapper is
 * a classic script that defines `DracoDecoderModule`; it is evaluated in a function scope so it
 * leaves no global behind. The `.wasm` is given as bytes, so the wrapper never fetches anything.
 */
export function instantiateDraco(wrapperSource: string, wasmBinary: ArrayBuffer | Uint8Array): Promise<DracoBox> {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the decoder ships as a script, not a module
  // `process` and `require` are shadowed so the wrapper never takes its Node path (which would
  // `require('fs')` to read the .wasm it has already been given): it behaves the same everywhere.
  const factory = new Function('process', 'require', `${wrapperSource}\n;return DracoDecoderModule;`)(undefined, undefined) as (config: Record<string, unknown>) => unknown;
  return new Promise((resolve, reject) => {
    try {
      factory({ wasmBinary, onModuleLoaded: (draco: DracoModule) => { resolve({ draco }); } });
    } catch (cause) {
      reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}

type TypedArrayName = 'Float32Array' | 'Int8Array' | 'Int16Array' | 'Int32Array' | 'Uint8Array' | 'Uint16Array' | 'Uint32Array';
const TYPED: Record<TypedArrayName, { ctor: Float32ArrayConstructor | Int8ArrayConstructor | Int16ArrayConstructor | Int32ArrayConstructor | Uint8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor; dt: keyof DracoModule }> = {
  Float32Array: { ctor: Float32Array, dt: 'DT_FLOAT32' },
  Int8Array: { ctor: Int8Array, dt: 'DT_INT8' },
  Int16Array: { ctor: Int16Array, dt: 'DT_INT16' },
  Int32Array: { ctor: Int32Array, dt: 'DT_INT32' },
  Uint8Array: { ctor: Uint8Array, dt: 'DT_UINT8' },
  Uint16Array: { ctor: Uint16Array, dt: 'DT_UINT16' },
  Uint32Array: { ctor: Uint32Array, dt: 'DT_UINT32' },
};

/**
 * Decode one `KHR_draco_mesh_compression` buffer into a geometry. `attributeIds` maps three's
 * attribute names to the Draco unique ids the glTF extension declares; `attributeTypes` gives
 * each one's typed-array name (from the accessor). Only triangle meshes: a glTF Draco primitive is
 * always one (point clouds are not part of the extension).
 */
export function decodeDracoGeometry(
  draco: DracoModule,
  buffer: ArrayBuffer,
  attributeIds: Readonly<Record<string, number>>,
  attributeTypes: Readonly<Record<string, string>>,
): BufferGeometry {
  const array = new Int8Array(buffer);
  const decoder = new draco.Decoder();
  const mesh = new draco.Mesh();
  try {
    if (decoder.GetEncodedGeometryType(array) !== draco.TRIANGULAR_MESH) throw new Error('the Draco data is not a triangle mesh');
    const status = decoder.DecodeArrayToMesh(array, array.byteLength, mesh);
    if (!status.ok() || mesh.ptr === 0) throw new Error(`Draco decoding failed: ${status.error_msg()}`);
    const geometry = new BufferGeometry();
    const count = mesh.num_points();
    for (const [name, id] of Object.entries(attributeIds)) {
      const typed = TYPED[attributeTypes[name] as TypedArrayName] ?? TYPED.Float32Array;
      const attribute = decoder.GetAttributeByUniqueId(mesh, id);
      if (attribute.ptr === 0) throw new Error(`the Draco data has no attribute ${String(id)} (${name})`);
      const itemSize = attribute.num_components();
      const byteLength = count * itemSize * typed.ctor.BYTES_PER_ELEMENT;
      const ptr = draco._malloc(byteLength);
      try {
        decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, draco[typed.dt] as number, byteLength, ptr);
        const View = typed.ctor as unknown as new (buffer: ArrayBufferLike, offset: number, length: number) => Float32Array;
        const values = new View(draco.HEAPF32.buffer, ptr, byteLength / typed.ctor.BYTES_PER_ELEMENT).slice();
        geometry.setAttribute(name, new BufferAttribute(values, itemSize));
      } finally {
        draco._free(ptr);
      }
    }
    const indexCount = mesh.num_faces() * 3;
    const indexBytes = indexCount * 4;
    const ptr = draco._malloc(indexBytes);
    try {
      decoder.GetTrianglesUInt32Array(mesh, indexBytes, ptr);
      geometry.setIndex(new BufferAttribute(new Uint32Array(draco.HEAPF32.buffer, ptr, indexCount).slice(), 1));
    } finally {
      draco._free(ptr);
    }
    return geometry;
  } finally {
    draco.destroy(mesh);
    draco.destroy(decoder);
  }
}

/** What `GLTFLoader.setDRACOLoader` needs from a Draco loader: these two methods and nothing else. */
export interface InThreadDracoLoader {
  preload(): InThreadDracoLoader;
  decodeDracoFile(
    buffer: ArrayBuffer,
    callback: (geometry: BufferGeometry) => void,
    attributeIds: Record<string, number>,
    attributeTypes: Record<string, string>,
    vertexColorSpace?: string,
    onError?: (error: Error) => void,
  ): void;
  dispose(): void;
}

export function inThreadDracoLoader(load: DracoModuleLoader): InThreadDracoLoader {
  let module: Promise<DracoBox> | null = null;
  const loader: InThreadDracoLoader = {
    preload: () => loader,
    decodeDracoFile(buffer, callback, attributeIds, attributeTypes, _vertexColorSpace, onError) {
      module ??= load();
      module
        .then(({ draco }) => { callback(decodeDracoGeometry(draco, buffer, attributeIds, attributeTypes)); })
        .catch((cause: unknown) => { onError?.(cause instanceof Error ? cause : new Error(String(cause))); });
    },
    dispose: () => undefined,
  };
  return loader;
}
