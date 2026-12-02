/**
 * Materials, and the colour-space rule they exist to enforce.
 *
 * ## The one rule
 *
 * Every colour entering a material is **linear-light**, and exactly one conversion to
 * display-referred happens at the very end of the pipeline. Three ways this goes wrong, all of
 * which produce a plausible-looking but wrong picture:
 *
 *  1. Treating an authored `#808080` as `0.5` in the shader. `#808080` decodes to `~0.216` in
 *     linear light; using `0.5` makes every mid-grey look washed out and lighting flat.
 *  2. Converting twice — once when authoring and once when uploading — which crushes shadows.
 *  3. Setting `material.color` from a linear triple and letting three convert it *again*
 *     because the renderer's colour management assumes `SRGBColorSpace` for a `Color`.
 *
 * Three's own colour management adds the third trap. `Color` values are interpreted per
 * `ColorManagement.enabled` and the working space, and `setRGB(r,g,b, colorSpace)` is the
 * explicit form. This module always passes an explicit working-space conversion, so a reader
 * can see exactly which space a triple is in at every step.
 *
 * ## Material instances
 *
 * Materials are shared when their parameters are identical (see `materialKey`). Sharing is not a
 * micro-optimisation: each distinct `MeshStandardMaterial` is a separate shader program
 * compile, and a scene where every object has its own copy of "the same grey" pays that compile
 * per object on first frame.
 */
import { MeshStandardMaterial, CanvasTexture, SRGBColorSpace, LinearSRGBColorSpace, RepeatWrapping, type Texture } from 'three';
import { Color } from 'three';
import type { Scene3DMaterialIr, Scene3DTextureIr } from '@mf/ir';

/**
 * Build a `MeshStandardMaterial` from resolved IR values.
 *
 * `MeshStandardMaterial` (rather than `MeshPhysicalMaterial`) because it is the smallest
 * material that renders the PBR subset this stage declares: base colour, roughness, metalness,
 * emissive. Physical adds clearcoat/sheen/transmission cost for features the model does not
 * expose, and a material paying for unused features is a slower shader with more uniform slots.
 */
export function buildMaterial(desc: Scene3DMaterialIr, textures: TextureCache): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    color: new Color().setRGB(desc.baseColor[0], desc.baseColor[1], desc.baseColor[2], LinearSRGBColorSpace),
    roughness: desc.roughness,
    metalness: desc.metalness,
    emissive: new Color().setRGB(desc.emissive[0], desc.emissive[1], desc.emissive[2], LinearSRGBColorSpace),
    emissiveIntensity: desc.emissiveIntensity,
    opacity: desc.opacity,
    transparent: desc.opacity < 1,
    side: desc.doubleSided ? 2 : 0, // DoubleSide : FrontSide
    depthWrite: desc.depthWrite,
  });

  if (desc.baseColorTexture) material.map = textures.lookup(desc.baseColorTexture.assetId, true) ?? textures.get(desc.baseColorTexture);
  if (desc.normalTexture) material.normalMap = textures.lookup(desc.normalTexture.assetId, false) ?? textures.get(desc.normalTexture);
  if (desc.roughnessTexture) material.roughnessMap = textures.lookup(desc.roughnessTexture.assetId, false) ?? textures.get(desc.roughnessTexture);

  /**
   * A map on a standard material multiplies the base colour, so an untextured grey multiplied by
   * a photo is a photo tinted grey. When a base-colour map is present the tint is reset to white
   * so the texture is shown as authored — the alternative silently darkens every textured object
   * by whatever grey the material defaulted to.
   */
  if (desc.baseColorTexture) {
    material.color = new Color().setRGB(1, 1, 1, LinearSRGBColorSpace);
  }

  material.needsUpdate = true;
  return material;
}

/**
 * Upload decoded pixels as a texture, with the correct colour space per slot.
 *
 * The distinction matters: a base-colour map is **display-referred** (it is a picture, authored
 * to look right) and must be decoded to linear before lighting. A normal map and a roughness map
 * are **data**, not colour, and must *not* be decoded — sRGB-decoding a normal map bends every
 * normal and produces lighting that is subtly wrong everywhere and obviously wrong nowhere.
 */
export class TextureCache {
  private readonly textures = new Map<string, Texture>();

  get(texture: Scene3DTextureIr): Texture {
    const key = `${texture.assetId}:${texture.srgb ? 'srgb' : 'linear'}`;
    const existing = this.textures.get(key);
    if (existing) return existing;

    const canvas = createCanvas(texture.width, texture.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('TextureCache requires a 2D canvas context');
    const image = context.createImageData(texture.width, texture.height);
    // `ImageData` requires a clamped view; the IR carries a plain `Uint8Array` so it can be
    // structured-cloned between threads without losing its type.
    image.data.set(new Uint8ClampedArray(texture.pixels.buffer, texture.pixels.byteOffset, texture.pixels.byteLength));
    context.putImageData(image, 0, 0);

    const created = new CanvasTexture(canvas);
    /**
     * The single colour-space decision for a sampled image. `srgb` marks a picture; leaving it
     * `NoColorSpace`-equivalent marks data.
     */
    created.colorSpace = texture.srgb ? SRGBColorSpace : LinearSRGBColorSpace;
    created.wrapS = RepeatWrapping;
    created.wrapT = RepeatWrapping;
    /**
     * Mipmaps: on for a base-colour map (it is minified heavily on most objects and aliases
     * badly without them), off for data maps (.5 mip levels of a normal map are not a normal
     * map).
     */
    created.generateMipmaps = texture.srgb;
    created.needsUpdate = true;
    this.textures.set(key, created);
    return created;
  }

  /**
   * An already-uploaded texture, without uploading. The material cache builds materials from a
   * key, which names textures but cannot carry their pixels; the graph uploads an object's
   * textures with `get` before it asks the material cache, and the factory finds them here.
   */
  lookup(assetId: string, srgb: boolean): Texture | undefined {
    return this.textures.get(`${assetId}:${srgb ? 'srgb' : 'linear'}`);
  }

  dispose(): void {
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
  }

  get size(): number {
    return this.textures.size;
  }
}

/** A canvas in a browser, or a minimal stand-in under a DOM shim (tests). */
function createCanvas(width: number, height: number): HTMLCanvasElement {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) throw new Error('TextureCache needs a DOM; supply textures only when a document exists');
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
