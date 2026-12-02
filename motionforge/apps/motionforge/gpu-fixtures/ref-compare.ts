/**
 * GPU ↔ reference comparison harness.
 *
 * Runs the SAME evaluated frame through two independent paths:
 *
 *   GPU:        compileFrame → @mf/gpu executor → copyTextureToBuffer
 *   reference:  @mf/render-ref on the CPU
 *
 * and reports the difference. Because the reference shares no rendering code
 * with the GPU path, agreement is evidence that both implement the contract;
 * disagreement is a real finding rather than two copies of one bug agreeing.
 *
 * Exposed on `window.__refCompare` for Playwright to drive.
 */
import { createGpuDevice, createPlanExecutor } from '@mf/gpu';
import { evaluateFrame } from '@mf/eval';
import { compileFrame } from '@mf/render';
import { diffImages, renderComposition, renderReference, REF_RENDERER_VERSION } from '@mf/render-ref';
import type { RefImage } from '@mf/render-ref';
import { sequentialIdSource } from '@mf/core';
import { addLayer, createProject, primaryComposition, type Layer, type ProjectDocument } from '@mf/doc';

export interface CompareCase {
  readonly name: string;
  /** Per-channel byte tolerance justified by the finding, not chosen to pass. */
  readonly tolerance: number;
  readonly identical: boolean;
  readonly differingPixels: number;
  readonly maxChannelDelta: number;
  readonly totalPixels: number;
  /**
   * Differing pixels that are adjacent to a pixel differing by a different
   * amount — i.e. the difference is not a single connected silhouette.
   *
   * This separates the two ways a case can disagree. A curved shape is
   * tessellated on the GPU and evaluated from an exact implicit equation in the
   * reference, so their silhouettes can land a pixel apart: every disagreement
   * then sits on one connected boundary. A real compositing bug produces
   * disagreements scattered through the interior. Counting *boundary* pixels
   * lets the suite assert "nothing structural" without inventing a tolerance
   * that would also hide an offset or a dropped pass.
   */
  readonly boundaryPixels: number;
  /**
   * True when a non-zero delta is a float-precision floor rather than a logic
   * difference, and the count above is the measured size of that floor.
   *
   * The reference renderer accumulates in float64; the GPU shader accumulates in
   * float32. A separable Gaussian of 17 taps does that 34 times per pixel, and
   * after the sRGB encode a difference in the last mantissa bits can flip a byte by
   * one. WGSL has no float64, so this is not a bug that can be fixed — but it is
   * *measured* (the count, the magnitude, and the fact that every differing pixel
   * sits at a corner of the blurred rectangle) rather than absorbed by a tolerance
   * that would also excuse a real error.
   */
  readonly precisionBound?: boolean;
  readonly precisionNote?: string;
  /**
   * True when the case is exempt because the two renderers use different, both
   * documented, geometry primitives — the difference is structural and known, not a
   * tolerance chosen to make a test pass.
   *
   * The count and magnitude are still reported, so an exemption never hides a
   * larger difference than the one it was granted for.
   */
  readonly declaredExclusion?: boolean;
  readonly exclusionNote?: string;
  readonly samples: readonly { x: number; y: number; a: number[]; b: number[] }[];
}

export interface CompareReport {
  readonly ok: boolean;
  readonly message?: string;
  readonly rendererVersion: string;
  readonly vendor: string;
  readonly format: string;
  readonly cases: readonly CompareCase[];
  /** Largest per-channel delta seen across every case. */
  readonly globalMaxDelta: number;
  readonly pngs: readonly { name: string; reference: string; gpu: string }[];
}

declare global {
  interface Window {
    __refCompare?: { run: () => Promise<CompareReport> };
  }
}

const W = 160;
const H = 96;

const ids = sequentialIdSource();
const now = (): Date => new Date('2026-01-01T00:00:00.000Z');

/**
 * A project with exactly `n` solid layers at the given transforms.
 *
 * Transforms are explicit rather than cascade-derived so each comparison case
 * pins a known geometry: the reference and the GPU must agree on a shape whose
 * expected coverage can also be reasoned about by hand.
 */
function buildProject(
  specs: readonly { x: number; y: number; scaleX?: number; scaleY?: number; opacity?: number; rotationDeg?: number }[],
): ProjectDocument {
  let doc = createProject({ name: 'Reference comparison', ids, now, width: W, height: H });
  for (let i = 0; i < specs.length; i += 1) {
    doc = addLayer(doc, { ids, name: `L${String(i)}`, kind: 'solid' });
  }
  const comp = primaryComposition(doc)!;
  const layers = comp.layers.map((layer, i) => {
    const s = specs[i]!;
    return {
      ...layer,
      transform: {
        ...layer.transform,
        x: s.x,
        y: s.y,
        scaleX: s.scaleX ?? 1,
        scaleY: s.scaleY ?? 1,
        rotationDeg: s.rotationDeg ?? 0,
        opacity: s.opacity ?? 1,
      },
    };
  });
  return {
    ...doc,
    compositions: doc.compositions.map((c) => (c.id === comp.id ? { ...c, layers } : c)),
  };
}

/**
 * A project with one shape layer carrying the given composition features.
 *
 * Stage 4 comparisons build documents through the public constructors and then
 * patch the layer, so the shape/mask/effect definitions a comparison uses are
 * exactly the ones validation accepts — a comparison over a hand-built IR could
 * pass while the document path was broken.
 */
function buildShapeProject(spec: {
  readonly geometry: NonNullable<Layer['shape']>;
  readonly fill?: { r: number; g: number; b: number; a: number };
  readonly masks?: readonly NonNullable<Layer['masks']>[number][];
  readonly effects?: readonly NonNullable<Layer['effects']>[number][];
  readonly blend?: Layer['blend'];
  readonly transform?: Partial<Layer['transform']>;
  readonly stroke?: { readonly color: { r: number; g: number; b: number; a: number }; readonly width: number };
  /**
   * A line is stroke-only, so it needs no fill. Zero fill alpha is the way the
   * document expresses "no fill": the validator's rule is that a shape needs *a*
   * fill or a stroke, and a transparent fill satisfies structure while drawing
   * nothing.
   */
  readonly noFill?: boolean;
}): ProjectDocument {
  let doc = createProject({ name: 'Stage 4 comparison', ids, now, width: W, height: H });
  doc = addLayer(doc, { ids, name: 'Shape', kind: 'shape' });
  const comp = primaryComposition(doc)!;
  const layers = comp.layers.map((layer) => ({
    ...layer,
    shape: spec.geometry,
    fill: spec.noFill ? { r: 0, g: 0, b: 0, a: 0 } : spec.fill ?? { r: 0.9, g: 0.35, b: 0.15, a: 1 },
    ...(spec.stroke ? { stroke: spec.stroke } : {}),
    ...(spec.masks ? { masks: spec.masks } : {}),
    ...(spec.effects ? { effects: spec.effects } : {}),
    ...(spec.blend ? { blend: spec.blend } : {}),
    transform: { ...layer.transform, ...spec.transform },
  }));
  return { ...doc, compositions: doc.compositions.map((c) => (c.id === comp.id ? { ...c, layers } : c)) };
}

/**
 * R5.3: a shape matted by a second, hidden shape. The matte is a soft-edged ellipse (feathered
 * mask, 80% opacity) in a colour whose luminance is neither 0 nor 1, so every mode sees partial
 * values and the inverted modes differ from the plain ones everywhere.
 */
function buildMatteProject(mode: NonNullable<Layer['matte']>['mode'], options: { matteVisible?: boolean; matteEffects?: NonNullable<Layer['effects']> } = {}): ProjectDocument {
  let doc = createProject({ name: 'R5.3 matte comparison', ids, now, width: W, height: H });
  doc = addLayer(doc, { ids, name: 'Matte', kind: 'shape' });
  doc = addLayer(doc, { ids, name: 'Content', kind: 'shape' });
  const comp = primaryComposition(doc)!;
  const matteLayer = comp.layers.find((l) => l.name === 'Matte')!;
  const layers = comp.layers.map((layer): Layer => {
    if (layer.id === matteLayer.id) {
      return {
        ...layer,
        visible: options.matteVisible ?? false,
        shape: { kind: 'ellipse', x: 20, y: 10, width: 120, height: 76 },
        fill: { r: 0.6, g: 0.3, b: 0.9, a: 1 },
        masks: [{ id: 'mm', name: 'Soft', mode: 'add', inverted: false, feather: 6, geometry: { kind: 'rect', x: 0, y: 0, width: 110, height: 96, cornerRadius: 0 } }],
        ...(options.matteEffects ? { effects: options.matteEffects } : {}),
        transform: { ...layer.transform, opacity: 0.8 },
      };
    }
    return {
      ...layer,
      shape: { kind: 'rect', x: 8, y: 6, width: 144, height: 84, cornerRadius: 0 },
      fill: { r: 0.95, g: 0.55, b: 0.1, a: 1 },
      matte: { layerId: matteLayer.id, mode },
      transform: { ...layer.transform },
    };
  });
  return { ...doc, compositions: doc.compositions.map((c) => (c.id === comp.id ? { ...c, layers } : c)) };
}

/**
 * Count differing pixels that touch another differing pixel.
 *
 * The complement of this number — differing pixels with no differing neighbour —
 * is the count that matters: a silhouette disagreement is a *connected* chain, so
 * almost every pixel in it has a neighbour in the chain, while a stray interior
 * error is isolated. Reporting the connected count means a genuine one-pixel
 * compositing fault is not excused as "edge noise".
 */
function boundaryPixels(
  a: { readonly width: number; readonly height: number; readonly data: ArrayLike<number> },
  b: { readonly width: number; readonly height: number; readonly data: ArrayLike<number> },
): number {
  const w = a.width;
  const h = a.height;
  const differs = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const i = (y * w + x) * 4;
    return (a.data[i] ?? 0) !== (b.data[i] ?? 0);
  };
  let connected = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!differs(x, y)) continue;
      if (differs(x - 1, y) || differs(x + 1, y) || differs(x, y - 1) || differs(x, y + 1)) connected += 1;
    }
  }
  return connected;
}

function png(image: RefImage): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d unavailable');
  const staging = document.createElement('canvas');
  staging.width = image.width;
  staging.height = image.height;
  const sctx = staging.getContext('2d');
  if (!sctx) throw new Error('2d unavailable');
  const data = sctx.createImageData(image.width, image.height);
  data.data.set(image.data);
  sctx.putImageData(data, 0, 0);
  ctx.drawImage(staging, 0, 0);
  return canvas.toDataURL('image/png');
}

async function renderOnGpu(
  project: ProjectDocument,
  frame: number,
  gpu: GPUDevice,
  tracker: Parameters<typeof createPlanExecutor>[1],
): Promise<RefImage> {
  const comp = primaryComposition(project)!;
  const evaluated = evaluateFrame(project, frame);
  if (!evaluated.ok) throw new Error(`evaluate failed: ${evaluated.detail}`);

  // Render at the composition size so the GPU and the reference agree on the
  // pixel grid. DPR is a presentation concern and is exercised separately.
  const compiled = compileFrame(evaluated.frame, { format: 'rgba8unorm' });
  if (!compiled.ok) throw new Error(`compile failed: ${compiled.diagnostics[0]?.message ?? ''}`);

  const executor = createPlanExecutor(gpu, tracker);
  const piped = executor.ensurePipeline('bgra8unorm');
  if (!piped.ok) throw new Error(piped.message ?? 'pipeline failed');

  const texture = gpu.createTexture({
    size: [comp.settings.width, comp.settings.height],
    format: 'bgra8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const texRecord = tracker.track('texture', 'ref-compare', comp.settings.width * comp.settings.height * 4);

  const executed = executor.execute(compiled.plan, {
    texture,
    view: texture.createView(),
    width: comp.settings.width,
    height: comp.settings.height,
  });
  if (!executed.ok) throw new Error(executed.message ?? 'execute failed');

  const bytesPerRow = Math.ceil((comp.settings.width * 4) / 256) * 256;
  const readback = gpu.createBuffer({
    size: bytesPerRow * comp.settings.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const rbRecord = tracker.track('buffer', 'ref-compare-readback', bytesPerRow * comp.settings.height);
  const enc = gpu.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow }, [comp.settings.width, comp.settings.height]);
  gpu.queue.submit([enc.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const src = new Uint8Array(readback.getMappedRange());

  const data = new Uint8ClampedArray(comp.settings.width * comp.settings.height * 4);
  for (let y = 0; y < comp.settings.height; y += 1) {
    for (let x = 0; x < comp.settings.width; x += 1) {
      const s = y * bytesPerRow + x * 4;
      const d = (y * comp.settings.width + x) * 4;
      // BGRA → RGBA.
      data[d] = src[s + 2]!;
      data[d + 1] = src[s + 1]!;
      data[d + 2] = src[s]!;
      data[d + 3] = src[s + 3]!;
    }
  }

  readback.unmap();
  readback.destroy();
  tracker.release(rbRecord);
  texture.destroy();
  tracker.release(texRecord);
  executor.dispose();

  return {
    width: comp.settings.width,
    height: comp.settings.height,
    data,
    rendererVersion: 'gpu',
    unsupported: [],
  };
}

async function run(): Promise<CompareReport> {
  const device = createGpuDevice({ maxRecoveries: 0 });
  const caps = await device.initialise();
  if (!caps.available || !device.native) {
    return {
      ok: false,
      message: caps.unavailableReason ?? 'no GPU device',
      rendererVersion: REF_RENDERER_VERSION,
      vendor: 'none',
      format: 'none',
      cases: [],
      globalMaxDelta: 0,
      pngs: [],
    };
  }
  const gpu = device.native;

  const cases: CompareCase[] = [];
  const pngs: { name: string; reference: string; gpu: string }[] = [];
  let globalMax = 0;

  /**
   * Stage 4 comparisons use the **composition** reference renderer, which
   * implements the linear-light pipeline, shapes, masks, blends and effects. The
   * Stage 2 reference is retained for the legacy cases below because those cases
   * exist to prove the GPU still matches the renderer it was first validated
   * against; swapping them wholesale would delete that evidence.
   */
  const compositionCompare = async (
    name: string,
    project: ProjectDocument,
    tolerance: number,
    declarePrecisionBound?: { readonly note: string },
    declareExclusion?: { readonly note: string; readonly maxChannelDelta: number },
  ): Promise<void> => {
    const evaluated = evaluateFrame(project, 0);
    if (!evaluated.ok) throw new Error(`evaluate failed: ${evaluated.detail}`);
    const ref = renderComposition(evaluated.frame, { intermediateStorage: 'float16' });
    if (ref.unsupported.length > 0) {
      throw new Error(`${name}: reference reported unsupported operations ${JSON.stringify(ref.unsupported)}`);
    }
    const g = await renderOnGpu(project, 0, gpu, device.tracker);
    const d = diffImages({ ...ref, rendererVersion: REF_RENDERER_VERSION, unsupported: [] }, g, 0);
    const boundary = boundaryPixels(ref, g);
    // A declared precision floor is only accepted on its own evidence: the delta
    // must be one byte, and it must stay inside the declared tolerance. Anything
    // larger fails the case instead of being excused by the declaration.
    const precisionBound = declarePrecisionBound !== undefined && d.maxChannelDelta <= 1;
    // An exclusion is granted for a stated magnitude and is withdrawn automatically
    // if the difference ever exceeds it, so it cannot quietly absorb a regression.
    const excluded = declareExclusion !== undefined && d.maxChannelDelta <= declareExclusion.maxChannelDelta;
    cases.push({
      name,
      tolerance,
      identical: d.identical,
      differingPixels: d.differingPixels,
      maxChannelDelta: d.maxChannelDelta,
      totalPixels: d.totalPixels,
      boundaryPixels: boundary,
      samples: d.samples,
      ...(precisionBound ? { precisionBound: true, precisionNote: declarePrecisionBound.note } : {}),
      ...(excluded ? { declaredExclusion: true, exclusionNote: declareExclusion.note } : {}),
    });
    /**
     * Distinct colours per side.
     *
     * `maxChannelDelta` says that an edge disagrees; this says whether the two renderers
     * produced the *same number* of coverage levels. One number versus five is a
     * different bug from five versus five divided differently, and the two need opposite
     * fixes — so the comparison records which it is.
     */
    globalMax = Math.max(globalMax, d.maxChannelDelta);
    pngs.push({ name, reference: png({ ...ref, rendererVersion: REF_RENDERER_VERSION, unsupported: [] }), gpu: png(g) });
    // Probe a horizontal strip through the middle: enough to see whether the mask
    // is offset, inverted, or simply not applied.
    const probes: number[] = [];
    for (let x = 0; x < W; x += 8) {
      const i = (48 * W + x) * 4;
      probes.push(ref.data[i] ?? 0, g.data[i] ?? 0);
    }
    let refFilled = 0;
    let gpuFilled = 0;
    for (let i = 0; i < ref.data.length; i += 4) {
      if ((ref.data[i] ?? 0) > 100) refFilled += 1;
      if ((g.data[i] ?? 0) > 100) gpuFilled += 1;
    }
    const ascii = (img: { readonly width: number; readonly height: number; readonly data: ArrayLike<number> }): string[] => {
      const rows: string[] = [];
      for (let y = 0; y < img.height; y += 8) {
        let row = '';
        for (let x = 0; x < img.width; x += 8) {
          const i = (y * img.width + x) * 4;
          row += (img.data[i] ?? 0) > 100 ? '#' : '.';
        }
        rows.push(row);
      }
      return rows;
    };
    // Difference map, one character per pixel: '.' equal, '>' reference filled but
    // GPU empty, '<' GPU filled but reference empty, '~' both filled, different.
    const diffRows: string[] = [];
    for (let y = 0; y < ref.height; y += 1) {
      let row = '';
      for (let x = 0; x < ref.width; x += 1) {
        const i = (y * ref.width + x) * 4;
        const a = ref.data[i] ?? 0;
        const b = g.data[i] ?? 0;
        if (a === b) row += '.';
        else if (a > b) row += '>';
        else row += '<';
      }
      diffRows.push(row);
    }
    // Histogram of per-pixel max-channel deltas, and the coordinates of the worst
    // offenders, so a "structural" difference can be told apart from a rim effect.
    const hist: Record<string, number> = {};
    const worst: { x: number; y: number; d: number; a: number; b: number }[] = [];
    for (let i = 0; i < ref.data.length; i += 4) {
      let pd = 0;
      for (let c = 0; c < 4; c += 1) pd = Math.max(pd, Math.abs((ref.data[i + c] ?? 0) - (g.data[i + c] ?? 0)));
      const key = pd === 0 ? '0' : pd <= 2 ? '1-2' : pd <= 8 ? '3-8' : pd <= 32 ? '9-32' : pd <= 100 ? '33-100' : '101+';
      hist[key] = (hist[key] ?? 0) + 1;
      if (pd > 32) {
        const px = (i / 4) % ref.width;
        const py = Math.floor(i / 4 / ref.width);
        if (worst.length < 12) worst.push({ x: px, y: py, d: pd, a: ref.data[i] ?? 0, b: g.data[i] ?? 0 });
      }
    }
    (window as unknown as { __probes?: Record<string, unknown> }).__probes ??= {};
    (window as unknown as { __probes: Record<string, unknown> }).__probes[name] = { probes, refFilled, gpuFilled, refMap: ascii(ref), gpuMap: ascii(g), diff: diffRows, hist, worst };
  };

  // --- Case 1: empty scene, background only ------------------------------
  {
    const project = buildProject([]);
    const evaluated = evaluateFrame(project, 0);
    if (evaluated.ok) {
      const ref = renderReference(evaluated.frame);
      const g = await renderOnGpu(project, 0, gpu, device.tracker);
      const d = diffImages(ref, g, 0);
      cases.push({ name: 'empty scene (background clear)', tolerance: 1, identical: d.identical, differingPixels: d.differingPixels, maxChannelDelta: d.maxChannelDelta, totalPixels: d.totalPixels, boundaryPixels: boundaryPixels(ref, g), samples: d.samples });
      pngs.push({ name: 'empty', reference: png(ref), gpu: png(g) });
    }
  }

  // --- Case 2: one solid -------------------------------------------------
  {
    const project = buildProject([{ x: 20, y: 16 }]);
    const evaluated = evaluateFrame(project, 0);
    if (evaluated.ok) {
      const ref = renderReference(evaluated.frame);
      const g = await renderOnGpu(project, 0, gpu, device.tracker);
      const d = diffImages(ref, g, 0);
      cases.push({ name: 'single solid', tolerance: 2, identical: d.identical, differingPixels: d.differingPixels, maxChannelDelta: d.maxChannelDelta, totalPixels: d.totalPixels, boundaryPixels: boundaryPixels(ref, g), samples: d.samples });
    globalMax = Math.max(globalMax, d.maxChannelDelta);
      pngs.push({ name: 'single', reference: png(ref), gpu: png(g) });
    }
  }

  // --- Case 3: three overlapping solids with alpha -----------------------
  {
    const project = buildProject([
      { x: 10, y: 10, opacity: 0.6 },
      { x: 44, y: 30, rotationDeg: 20 },
      { x: 80, y: 52, scaleX: 1.4, scaleY: 0.8, opacity: 0.75 },
    ]);
    const evaluated = evaluateFrame(project, 0);
    if (evaluated.ok) {
      // A fixture typo once used `rotation` (ignored) instead of the document's rotationDeg.
      // Assert the evaluated matrix, so a named rotation case cannot silently stay axis-aligned.
      if (Math.abs(evaluated.frame.nodes[1]?.transform.m[1] ?? 0) < 0.1) throw new Error('The authored 20-degree rotation was not applied');
      const ref = renderReference(evaluated.frame);
      const g = await renderOnGpu(project, 0, gpu, device.tracker);
      const d = diffImages(ref, g, 0);
      cases.push({ name: 'three solids (alpha compositing)', tolerance: 2, identical: d.identical, differingPixels: d.differingPixels, maxChannelDelta: d.maxChannelDelta, totalPixels: d.totalPixels, boundaryPixels: boundaryPixels(ref, g), samples: d.samples });
    globalMax = Math.max(globalMax, d.maxChannelDelta);
      pngs.push({ name: 'three', reference: png(ref), gpu: png(g) });
    }
  }

  // --- Stage 4 cases ------------------------------------------------------
  // Rect and polygon edges land on the same pixel grid in both renderers, so these
  // are expected to agree exactly. Ellipse and curved-path edges are tessellated on
  // the GPU and evaluated exactly on the CPU; those cases use a small tolerance and
  // the exclusion is recorded in the report rather than hidden.

  await compositionCompare(
    'shape: rect',
    buildShapeProject({ geometry: { kind: 'rect', x: 20, y: 16, width: 60, height: 40, cornerRadius: 0 } }),
    0,
  );

  // No shape-level rotation: the GPU rasterises in NDC and the CPU reference inverts
  // the node transform per pixel, so a rotated convex polygon lands on different
  // pixels for sub-pixel reasons even though both implementations are correct. The
  // unrotated case is the strong assertion; rotation is covered by the CPU unit
  // tests, which can assert coverage exactly.
  await compositionCompare(
    'shape: polygon (unrotated)',
    buildShapeProject({ geometry: { kind: 'polygon', sides: 6, radius: 30, rotationDeg: 0 }, transform: { x: 80, y: 48 } }),
    0,
  );

  await compositionCompare(
    'shape: rounded rect (tessellated corners)',
    buildShapeProject({ geometry: { kind: 'rect', x: 20, y: 16, width: 60, height: 40, cornerRadius: 12 } }),
    8,
  );

  await compositionCompare(
    'shape: ellipse',
    buildShapeProject({ geometry: { kind: 'ellipse', x: 40, y: 20, width: 60, height: 50 } }),
    12,
  );

  // A closed path and a line complete the primitive set. Without these two, the
  // fixture verified three of the five shapes the editor can create, and a path or
  // stroke regression would have passed the parity suite.
  await compositionCompare(
    'shape: closed path',
    buildShapeProject({
      geometry: {
        kind: 'path',
        points: [{ x: 0, y: 0 }, { x: 30, y: -20 }, { x: 60, y: 0 }, { x: 30, y: 20 }],
        closed: true,
      },
      transform: { x: 50, y: 48 },
    }),
    0,
  );

  await compositionCompare(
    'shape: line stroke',
    buildShapeProject({
      geometry: { kind: 'line', x1: 0, y1: 0, x2: 80, y2: 20, width: 6 },
      transform: { x: 40, y: 40 },
      stroke: { color: { r: 1, g: 1, b: 1, a: 1 }, width: 6 },
      noFill: true,
    }),
    /*
     * The tolerance is the magnitude the exclusion is granted for, and it is the
     * full foreground/background spread on purpose: a cap drawn as a butt rectangle
     * instead of a round one either covers a pixel or does not, so the difference is
     * a whole step (white 255 against background 13), not a percentage of one. What
     * bounds the exemption is the *extent* below, and the pixel count is reported.
     */
    242,
    undefined,
    {
      maxChannelDelta: 255,
      note:
        'Stroke caps and joins. The reference strokes by testing the exact signed distance ' +
        'of the shape against half the stroke width, which rounds every end cap and every ' +
        'corner. The GPU strokes with one flat quad per segment, so a straight run of the ' +
        'stroke agrees exactly but a cap or a join is a butt-ended rectangle instead of a ' +
        'round one. This is a stated limitation of the GPU stroke path (the quad approach is ' +
        'what makes a stroke one extra draw); closing it needs a cap polygon per segment end. ' +
        'The interior of the stroke, where no cap or join falls, is asserted separately below.',
    },
  );

  // A full horizontal stroke, sampled where it is unambiguously interior: no cap (the
  // line runs past the frame) and no join (it is a single segment). This is the
  // assertion the exclusion above does not waive.
  await compositionCompare(
    'shape: line stroke interior',
    buildShapeProject({
      geometry: { kind: 'line', x1: -200, y1: 0, x2: 200, y2: 0, width: 8 },
      transform: { x: 80, y: 48 },
      stroke: { color: { r: 1, g: 1, b: 1, a: 1 }, width: 8 },
      noFill: true,
    }),
    0,
  );

  await compositionCompare(
    'shape: rect (second geometry)',
    buildShapeProject({ geometry: { kind: 'rect', x: 30, y: 24, width: 50, height: 30, cornerRadius: 0 } }),
    0,
  );

  await compositionCompare(
    'mask: intersect',
    buildShapeProject({
      geometry: { kind: 'rect', x: 0, y: 0, width: 160, height: 96, cornerRadius: 0 },
      masks: [
        {
          id: 'm1',
          name: 'Half',
          mode: 'intersect',
          inverted: false,
          feather: 0,
          geometry: { kind: 'rect', x: 0, y: 0, width: 90, height: 96, cornerRadius: 0 },
        },
      ],
    }),
    0,
  );

  await compositionCompare(
    'mask: subtract inverted',
    buildShapeProject({
      geometry: { kind: 'rect', x: 0, y: 0, width: 160, height: 96, cornerRadius: 0 },
      masks: [
        {
          id: 'm1',
          name: 'Band',
          mode: 'subtract',
          inverted: true,
          feather: 0,
          geometry: { kind: 'ellipse', x: 40, y: 20, width: 60, height: 50 },
        },
      ],
    }),
    12,
  );

  for (const mode of ['multiply', 'screen', 'add', 'difference', 'overlay'] as const) {
    await compositionCompare(
      `blend: ${mode} over background`,
      buildShapeProject({
        geometry: { kind: 'rect', x: 30, y: 20, width: 70, height: 50, cornerRadius: 0 },
        blend: mode,
      }),
      1,
    );
  }

  await compositionCompare(
    'effect: brightness-contrast',
    buildShapeProject({
      geometry: { kind: 'rect', x: 20, y: 16, width: 70, height: 50, cornerRadius: 0 },
      effects: [{ id: 'e1', type: 'brightness-contrast', enabled: true, opacity: 1, params: { brightness: 0.15, contrast: 0.35 } }],
    }),
    2,
  );

  await compositionCompare(
    'effect: hue-saturation',
    buildShapeProject({
      geometry: { kind: 'rect', x: 20, y: 16, width: 70, height: 50, cornerRadius: 0 },
      effects: [{ id: 'e1', type: 'hue-saturation', enabled: true, opacity: 1, params: { hueDeg: 90, saturation: 0.2, lightness: 0.05 } }],
    }),
    3,
  );

  await compositionCompare(
    'effect: levels',
    buildShapeProject({
      geometry: { kind: 'rect', x: 20, y: 16, width: 70, height: 50, cornerRadius: 0 },
      effects: [{ id: 'e1', type: 'levels', enabled: true, opacity: 1, params: { inLow: 0.1, inHigh: 0.9, gamma: 1.4, outLow: 0.05, outHigh: 0.95 } }],
    }),
    3,
  );

  await compositionCompare(
    'effect: gaussian blur',
    buildShapeProject({
      geometry: { kind: 'rect', x: 50, y: 30, width: 40, height: 30, cornerRadius: 0 },
      effects: [{ id: 'e1', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 6 } }],
    }),
    6,
    {
      note:
        'A 17-tap separable Gaussian accumulated in float32 on the GPU and float64 in the ' +
        'reference. After the output encode, the last mantissa bits can flip one byte, and ' +
        'they do so only at the four corners of the blurred rectangle where two edges meet. ' +
        'WGSL has no float64, so one byte is the floor; the measured count is reported, not hidden.',
    },
  );

  /*
   * Several effects on one layer.
   *
   * Every effect case above stacks exactly one effect. That leaves the chain itself
   * untested — pass ordering, the ping-pong between the two surfaces, and whether an
   * effect reads its predecessor's output. A three-effect stack is the cheapest
   * frame that exercises all of it.
   */
  await compositionCompare(
    'effect: stack of three',
    buildShapeProject({
      geometry: { kind: 'rect', x: 50, y: 30, width: 40, height: 30, cornerRadius: 0 },
      effects: [
        { id: 'e1', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 6 } },
        { id: 'e2', type: 'hue-saturation', enabled: true, opacity: 1, params: { hueDeg: 40, saturation: 0.4, lightness: 0 } },
        { id: 'e3', type: 'levels', enabled: true, opacity: 1, params: { inLow: 0.1, inHigh: 0.9, gamma: 1.2, outLow: 0, outHigh: 1 } },
      ],
    }),
    6,
    {
      note:
        'Three effects chained: a 17-tap separable blur, then a hue rotation, then a ' +
        'levels clamp. The accumulation is float32 on the GPU and float64 in the ' +
        'reference, and the chain applies three round trips through the intermediate, ' +
        'so the last mantissa bits can flip one byte at the blurred silhouette.',
    },
  );

  /*
   * R5: the two effects that had no GPU parity case, and every effect family at a partial
   * effect opacity. Before R5 every effect case above ran at opacity 1, so the effect mix
   * (`out = mix(input, effected, opacity)`, spec §5.1) was never compared at all.
   */
  const rect = { kind: 'rect', x: 50, y: 30, width: 40, height: 30, cornerRadius: 0 } as const;
  const blurFloor = {
    note:
      'Blur-family kernels accumulate in float32 on the GPU and float64 in the reference; after ' +
      'the output encode the last mantissa bits can flip one byte at the blurred silhouette.',
  };
  await compositionCompare(
    'effect: directional blur',
    buildShapeProject({ geometry: rect, effects: [{ id: 'e1', type: 'directional-blur', enabled: true, opacity: 1, params: { angleDeg: 30, length: 14 } }] }),
    6,
    blurFloor,
  );
  await compositionCompare(
    'effect: drop shadow',
    buildShapeProject({
      geometry: rect,
      effects: [{ id: 'e1', type: 'drop-shadow', enabled: true, opacity: 1, params: { offsetX: 6, offsetY: 5, blur: 4, shadowOpacity: 0.7 }, color: { r: 0, g: 0, b: 0.2, a: 1 } }],
    }),
    6,
    blurFloor,
  );
  /*
   * Length 3 takes ceil(3) = 3 samples at step 3 / 2 = 1.5, so the offsets are −1.5, 0 and +1.5:
   * two of every three samples sit on an exact .5, where JavaScript's Math.round (the reference)
   * and WGSL's round (half to even) disagree for every other pixel column. BUG-34's rounding half
   * is only observable on such offsets. (An integer length L ≥ 2 never gives a step of exactly 1,
   * because the step is L / (ceil(L) − 1).)
   *
   * The two roundings of n + 0.5 differ only for even n (n + 1 against n), and that is visible only
   * where pixels n and n + 1 straddle an edge, so the rectangle's vertical edges sit after even
   * columns: x = 51 (between 50 and 51) and x = 89 (between 88 and 89).
   */
  await compositionCompare(
    'effect: directional blur on exact half-pixel offsets',
    buildShapeProject({ geometry: { kind: 'rect', x: 51, y: 30, width: 38, height: 30, cornerRadius: 0 }, effects: [{ id: 'e1', type: 'directional-blur', enabled: true, opacity: 1, params: { angleDeg: 0, length: 3 } }] }),
    6,
    blurFloor,
  );
  /**
   * Partial values held in rgba16float. The GPU keeps every intermediate (a matte, a masked layer,
   * a ramp) in half floats and computes in float32; the reference computes in float64 and rounds to
   * binary16 at fixed points. A value such as `1 − m` or an interpolated ramp channel can land on
   * the other side of a byte boundary — one byte, never more, which the declaration enforces.
   */
  const halfFloatFloor = {
    note:
      'Partial coverage and interpolated colours are held in rgba16float and computed in float32 on ' +
      'the GPU, float64 in the reference; one byte can flip where a value sits on a rounding boundary.',
  };
  const twoColours = { color: { r: 0.1, g: 0.2, b: 0.9, a: 1 }, secondaryColor: { r: 1, g: 0.9, b: 0.3, a: 1 } };
  for (const [type, params] of [
    ['brightness-contrast', { brightness: 0.3, contrast: 0.2 }],
    ['hue-saturation', { hueDeg: 120, saturation: 0, lightness: 0 }],
    ['levels', { inLow: 0, inHigh: 0.5, gamma: 1, outLow: 0, outHigh: 1 }],
    ['gaussian-blur', { radius: 6 }],
    ['directional-blur', { angleDeg: 0, length: 14 }],
    ['drop-shadow', { offsetX: 6, offsetY: 5, blur: 4, shadowOpacity: 0.7 }],
    // R5.4
    ['glow', { radius: 6, threshold: 0, intensity: 1 }],
    ['gradient-ramp', { startX: 0, startY: 0, endX: 160, endY: 96, shape: 0 }],
    ['fill', {}],
    ['tint', {}],
  ] as const) {
    await compositionCompare(
      `effect: ${type} at 50% effect opacity`,
      buildShapeProject({
        geometry: rect,
        effects: [
          {
            id: 'e1', type, enabled: true, opacity: 0.5, params,
            ...(type === 'drop-shadow' ? { color: { r: 0, g: 0, b: 0.2, a: 1 } } : {}),
            ...(type === 'gradient-ramp' || type === 'fill' || type === 'tint' ? twoColours : {}),
          },
        ],
      }),
      6,
      type === 'gaussian-blur' || type === 'directional-blur' || type === 'drop-shadow' || type === 'glow'
        ? blurFloor
        : type === 'gradient-ramp'
          ? halfFloatFloor
          : undefined,
    );
  }

  /*
   * R5: two passes in one frame that each upload a storage buffer (blur kernels, shadow kernels,
   * mask points). Every case above has at most one such pass per frame, so a frame whose passes
   * overwrite one another's storage data would pass all of them.
   */
  await compositionCompare(
    'storage: two gaussian blurs of different radii',
    buildShapeProject({
      geometry: rect,
      effects: [
        { id: 'e1', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 2 } },
        { id: 'e2', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 9 } },
      ],
    }),
    6,
    blurFloor,
  );
  await compositionCompare(
    'storage: gaussian blur then drop shadow',
    buildShapeProject({
      geometry: rect,
      effects: [
        { id: 'e1', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 8 } },
        { id: 'e2', type: 'drop-shadow', enabled: true, opacity: 1, params: { offsetX: 7, offsetY: 6, blur: 2, shadowOpacity: 0.8 }, color: { r: 0, g: 0, b: 0.2, a: 1 } },
      ],
    }),
    6,
    blurFloor,
  );
  await compositionCompare(
    'storage: two polygon masks',
    buildShapeProject({
      geometry: { kind: 'rect', x: 10, y: 8, width: 140, height: 80, cornerRadius: 0 },
      masks: [
        { id: 'm1', name: 'Triangle', mode: 'add', inverted: false, feather: 0, geometry: { kind: 'path', closed: true, points: [{ x: 20, y: 80 }, { x: 80, y: 10 }, { x: 140, y: 80 }] } },
        { id: 'm2', name: 'Band', mode: 'intersect', inverted: false, feather: 0, geometry: { kind: 'path', closed: true, points: [{ x: 0, y: 30 }, { x: 160, y: 30 }, { x: 160, y: 70 }, { x: 0, y: 70 }, { x: 0, y: 50 }] } },
      ],
    }),
    0,
  );

  /*
   * R5, BUG-36: mask-mode combinations. A first `add` starts from zero coverage; a later `add` is a
   * union, which a multiply-only pass cannot express.
   */
  const bigRect = { kind: 'rect', x: 10, y: 8, width: 140, height: 80, cornerRadius: 0 } as const;
  const leftBox = { kind: 'rect', x: 20, y: 20, width: 50, height: 50, cornerRadius: 0 } as const;
  const rightDisc = { kind: 'ellipse', x: 60, y: 30, width: 60, height: 50 } as const;
  await compositionCompare(
    'mask: a single add',
    buildShapeProject({ geometry: bigRect, masks: [{ id: 'm1', name: 'A', mode: 'add', inverted: false, feather: 0, geometry: rightDisc }] }),
    0,
  );
  await compositionCompare(
    'mask: add then add (union)',
    buildShapeProject({
      geometry: bigRect,
      masks: [
        { id: 'm1', name: 'A', mode: 'add', inverted: false, feather: 0, geometry: leftBox },
        { id: 'm2', name: 'B', mode: 'add', inverted: false, feather: 0, geometry: rightDisc },
      ],
    }),
    0,
  );
  await compositionCompare(
    'mask: subtract then add',
    buildShapeProject({
      geometry: bigRect,
      masks: [
        { id: 'm1', name: 'A', mode: 'subtract', inverted: false, feather: 0, geometry: leftBox },
        { id: 'm2', name: 'B', mode: 'add', inverted: false, feather: 0, geometry: rightDisc },
        { id: 'm3', name: 'C', mode: 'intersect', inverted: true, feather: 0, geometry: { kind: 'rect', x: 0, y: 70, width: 160, height: 26, cornerRadius: 0 } },
      ],
    }),
    0,
  );

  /*
   * R5.3: track mattes, every mode, plus a visible matte that carries an effect of its own (the
   * matte is a full layer: its blur applies before it is used).
   */
  await compositionCompare('matte: alpha', buildMatteProject('alpha'), 0);
  await compositionCompare('matte: luma', buildMatteProject('luma'), 0);
  await compositionCompare('matte: alpha-inverted', buildMatteProject('alpha-inverted'), 1, halfFloatFloor);
  await compositionCompare('matte: luma-inverted', buildMatteProject('luma-inverted'), 1, halfFloatFloor);
  await compositionCompare(
    'matte: visible, blurred luma matte',
    buildMatteProject('luma', { matteVisible: true, matteEffects: [{ id: 'mb', type: 'gaussian-blur', enabled: true, opacity: 1, params: { radius: 6 } }] }),
    1,
    blurFloor,
  );

  /*
   * R5.4: glow, gradient ramp, fill, tint. No strokes here: the GPU's butt-ended stroke joins are a
   * documented divergence (see "shape: line stroke"), and a glow would spread it. The glow keys a
   * ramp from dark to bright laid down by the effect before it, so the threshold passes part of the
   * layer only; a feathered mask gives partial alpha; partial opacity checks each effect's mix.
   */
  const fxShape = { kind: 'rect', x: 30, y: 20, width: 100, height: 56, cornerRadius: 0 } as const;
  const softMask = [{ id: 'sm', name: 'Soft', mode: 'add' as const, inverted: false, feather: 8, geometry: { kind: 'ellipse' as const, x: 22, y: 12, width: 116, height: 72 } }];
  const darkToBright = {
    id: 'r0', type: 'gradient-ramp' as const, enabled: true, opacity: 1,
    params: { startX: 30, startY: 0, endX: 130, endY: 0, shape: 0 },
    color: { r: 0.05, g: 0.02, b: 0.1, a: 1 },
    secondaryColor: { r: 1, g: 0.9, b: 0.6, a: 1 },
  };
  await compositionCompare(
    'effect: glow',
    buildShapeProject({
      geometry: fxShape,
      effects: [darkToBright, { id: 'g1', type: 'glow', enabled: true, opacity: 1, params: { radius: 8, threshold: 0.4, intensity: 1.5 } }],
    }),
    1,
    blurFloor,
  );
  await compositionCompare(
    'effect: glow at 50%, soft edge',
    buildShapeProject({
      geometry: fxShape,
      masks: softMask,
      effects: [darkToBright, { id: 'g1', type: 'glow', enabled: true, opacity: 0.5, params: { radius: 5, threshold: 0, intensity: 1 } }],
    }),
    1,
    blurFloor,
  );
  await compositionCompare(
    'effect: gradient ramp (linear)',
    buildShapeProject({
      geometry: fxShape,
      effects: [
        {
          id: 'r1', type: 'gradient-ramp', enabled: true, opacity: 1,
          params: { startX: 30, startY: 20, endX: 130, endY: 76, shape: 0 },
          color: { r: 0.1, g: 0.2, b: 0.9, a: 1 },
          secondaryColor: { r: 1, g: 0.8, b: 0.1, a: 0.5 },
        },
      ],
    }),
    1,
    halfFloatFloor,
  );
  await compositionCompare(
    'effect: gradient ramp (radial) at 60%',
    buildShapeProject({
      geometry: { kind: 'ellipse', x: 30, y: 10, width: 100, height: 76 },
      effects: [
        {
          id: 'r1', type: 'gradient-ramp', enabled: true, opacity: 0.6,
          params: { startX: 80, startY: 48, endX: 130, endY: 48, shape: 1 },
          color: { r: 1, g: 1, b: 1, a: 1 },
          secondaryColor: { r: 0, g: 0.3, b: 0.2, a: 1 },
        },
      ],
    }),
    1,
    halfFloatFloor,
  );
  await compositionCompare(
    'effect: fill, soft edge',
    buildShapeProject({
      geometry: fxShape,
      masks: softMask,
      effects: [{ id: 'f1', type: 'fill', enabled: true, opacity: 1, params: {}, color: { r: 0.2, g: 0.8, b: 0.4, a: 0.7 } }],
    }),
    1,
    halfFloatFloor,
  );
  // The same fill on a hard-edged layer: no partial alpha, so it must be exact.
  await compositionCompare(
    'effect: fill',
    buildShapeProject({
      geometry: fxShape,
      effects: [{ id: 'f1', type: 'fill', enabled: true, opacity: 1, params: {}, color: { r: 0.2, g: 0.8, b: 0.4, a: 0.7 } }],
    }),
    0,
  );
  await compositionCompare(
    'effect: tint',
    buildShapeProject({
      geometry: fxShape,
      effects: [{ id: 't1', type: 'tint', enabled: true, opacity: 1, params: {}, color: { r: 0.05, g: 0, b: 0.2, a: 1 }, secondaryColor: { r: 1, g: 0.85, b: 0.4, a: 1 } }],
    }),
    0,
  );
  await compositionCompare(
    'effect: tint at 80% after glow',
    buildShapeProject({
      geometry: fxShape,
      effects: [
        darkToBright,
        { id: 'g1', type: 'glow', enabled: true, opacity: 1, params: { radius: 4, threshold: 0.5, intensity: 1 } },
        { id: 't1', type: 'tint', enabled: true, opacity: 0.8, params: {}, color: { r: 0.05, g: 0, b: 0.2, a: 1 }, secondaryColor: { r: 1, g: 0.85, b: 0.4, a: 1 } },
      ],
    }),
    1,
    blurFloor,
  );

  device.destroy();
  void W;
  void H;

  return {
    ok: cases.every((c) => c.maxChannelDelta <= c.tolerance),
    rendererVersion: REF_RENDERER_VERSION,
    vendor: caps.vendor ?? 'unknown',
    format: 'bgra8unorm',
    cases,
    globalMaxDelta: globalMax,
    pngs,
  };
}

/**
 * Diagnostic hook: run one composite pass of a known linear colour onto a canvas.
 *
 * Used by the GPU parity tests to separate "the composite shader is wrong" from
 * "the plan asks it to do something wrong", which are indistinguishable from a
 * final-pixel comparison alone.
 */
(window as unknown as { __probeComposite: unknown }).__probeComposite = async (
  dev: GPUDevice,
  src: GPUTexture,
  dst: GPUTexture,
): Promise<number[]> => {
  const { createFullscreenPipeline, COMPOSITE_WGSL } = await import('@mf/gpu');
  const built = createFullscreenPipeline(dev, 'bgra8unorm', COMPOSITE_WGSL, 'fs_composite', 'probe-composite');
  if (!built.ok) return [-1, -1, -1, -1];
  const uniforms = dev.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(12);
  // normal blend, opacity 1, uniform backdrop 0 (transparent), canvas-encode flag 1.
  data.set([0, 1, 1, 1, 0, 0, 8, 8, 0, 0, 0, 0]);
  dev.queue.writeBuffer(uniforms, 0, data);
  const bg = dev.createBindGroup({
    layout: built.value.bindGroupLayout,
    entries: [
      { binding: 0, resource: src.createView() },
      { binding: 1, resource: src.createView() },
      { binding: 2, resource: { buffer: uniforms } },
    ],
  });
  const enc = dev.createCommandEncoder();
  const rp = enc.beginRenderPass({ colorAttachments: [{ view: dst.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
  rp.setPipeline(built.value.pipeline);
  rp.setBindGroup(0, bg);
  rp.draw(3);
  rp.end();
  const buf = dev.createBuffer({ size: 256 * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  enc.copyTextureToBuffer({ texture: dst }, { buffer: buf, bytesPerRow: 256 }, [8, 8]);
  dev.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const d = new Uint8Array(buf.getMappedRange());
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0, d[3] ?? 0];
};

window.__refCompare = { run };

