/**
 * The Draco decoder for model import (F4): three's bundled copy of Google's decoder (Apache-2.0,
 * the glTF build), emitted by Vite as two static files and fetched only when a Draco-compressed
 * model is first parsed. Nothing is fetched from another origin, and a project without Draco
 * models never downloads it.
 */
import { instantiateDraco, type DracoBox } from '@mf/scene3d';
import wrapperUrl from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url';
import wasmUrl from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';

let pending: Promise<DracoBox> | null = null;

export function loadDracoDecoder(): Promise<DracoBox> {
  pending ??= (async () => {
    const [source, wasm] = await Promise.all([
      fetch(wrapperUrl).then((r) => { if (!r.ok) throw new Error(`the Draco decoder did not load (${String(r.status)})`); return r.text(); }),
      fetch(wasmUrl).then((r) => { if (!r.ok) throw new Error(`the Draco decoder did not load (${String(r.status)})`); return r.arrayBuffer(); }),
    ]);
    return instantiateDraco(source, wasm);
  })().catch((cause: unknown) => {
    // A failed load is not cached, so a later import can try again.
    pending = null;
    throw cause;
  });
  return pending;
}
