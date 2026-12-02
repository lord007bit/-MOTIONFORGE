/**
 * The property registry (R4.1): one description of every property a user can animate.
 *
 * Before R4 that knowledge was spread over five places that disagreed: the Inspector's key row
 * (six transform properties), the timeline's label table, the evaluator's transform resolver,
 * `animCommands`' static read/write (which assumed every path was `transform.<field>`, BUG-26) and
 * the effect catalogue in the app. Each new animatable property had to be added to all of them, and
 * a property added to only some of them was keyable but not visible, or visible but not rendered.
 *
 * Now each property is described once, here:
 *
 * - **what it is:** path, value type, label, group, unit, range, default;
 * - **where its authored (static) value lives:** `read` and `write` on a `Layer`.
 *
 * The Inspector's stopwatches and the timeline's rows list `propertiesOf(layer)`; `animCommands`
 * reads and writes static values through `read`/`write`; the evaluator samples every non-transform
 * property through `animateLayer`, which writes the sampled values back through the same `write`.
 * A coverage test walks the registry and fails if an entry cannot be keyed from the UI.
 *
 * ## Paths
 *
 * A path is the track's `property` string. The six transform paths predate the registry and keep
 * their names. Families whose target is document data (a mask, an effect) put the target id in the
 * path, as effect parameters always have: `mask.<maskId>.feather`, `effect.<effectId>.radius`.
 *
 * ## Values
 *
 * `scalar` is a number. `vec2` is `[x, y]`. `color` is `[r, g, b, a]` **in the project's input
 * space**, exactly as the document stores colours; interpolation decodes to linear light first
 * (`sampleTypedKeys`), so animated colour blends the way the renderer composites.
 *
 * ## Graph parameters (R5.5)
 *
 * A layer that hosts a node graph also animates that graph's number and colour parameters, at
 * `graph.<nodeId>.<param>` (ADR-0018). Their description lives with the node types in `@mf/graph`,
 * and the graph itself lives in the document, not on the layer, so `propertiesOf(layer)` cannot list
 * them. The app's `layerPropertiesIn(doc, layer)` appends them as ordinary `PropertySpec`s, and
 * every command that asks "what is this path?" asks it. A graph colour's values are linear RGBA,
 * the graph's working space; `colorSpace: 'linear'` says so.
 *
 * ## 3D scene properties (R6.4, S-22)
 *
 * A 3D layer lists, after its 2D transform, every animatable property of its scene: for each
 * object its position, rotation, scale and material opacity; for each light its position,
 * rotation and intensity; for each camera its position, rotation and field of view (perspective)
 * or height (orthographic). Paths are `object|light|camera.<id>.<property>` (`scene3dTrackPath`);
 * each target is its own group, named after it. The evaluator's 3D resolver samples these tracks
 * itself (`eval/scene3d.ts`), so `animateLayer` skips them rather than rewriting the scene every
 * frame.
 */
import {
  MAX_SOLID_SIZE,
  TEXT_LIMITS,
  isScene3DPath,
  scene3dTrackPath,
  type EffectType,
  type Layer,
  type Mask,
  type Rgba,
  type Scene3D,
  type Scene3DProperty,
  type Scene3DTargetKind,
  type SceneObjectTransform,
  type ShapeGeometry,
} from '@mf/doc';

export type PropertyType = 'scalar' | 'color' | 'vec2';
export type PropertyValue = number | readonly number[];
export type PropertyUnit = '' | 'px' | '°' | '×';

export interface PropertySpec {
  /** Track path. Stable: renaming a layer, mask or effect does not change it. */
  readonly path: string;
  readonly type: PropertyType;
  readonly label: string;
  /** Twirl-down the property is listed under, e.g. "Transform", "Mask 1", "Gaussian Blur". */
  readonly group: string;
  /** Stable id of that group (`transform`, `content`, `mask.<id>`, `effect.<id>`), for UI state. */
  readonly groupId: string;
  readonly unit: PropertyUnit;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** Value used when the layer has no authored value (and what a new layer starts with). */
  readonly defaultValue: PropertyValue;
  /** The authored (static) value on this layer, or `null` when the layer has none. */
  readonly read: (layer: Layer) => PropertyValue | null;
  /** The layer with its authored value replaced. Returns the same layer when nothing changes. */
  readonly write: (layer: Layer, value: PropertyValue) => Layer;
  /**
   * The range on `layer`, when it depends on the layer's other values (levels black/white points).
   * Absent: `min..max` is the whole story.
   */
  readonly boundsOn?: (layer: Layer) => { readonly min: number; readonly max: number };
  /**
   * The space a `color` property's values are in. Absent: the project's input space, as the
   * document stores layer colours. `'linear'`: linear RGBA (graph parameters, R5.5).
   */
  readonly colorSpace?: 'linear';
}

/* ------------------------------------------------------------------------------------------- */
/* Effect parameters: the catalogue moved here from the app (effectCommands re-exports it).     */
/* ------------------------------------------------------------------------------------------- */

export interface EffectParamSpec {
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly default: number;
  readonly unit?: string;
  /**
   * Cross-parameter rule: this parameter stays at least one `step` below (or above) another
   * parameter of the same effect. The validator demands it (levels: inHigh > inLow), so an editor
   * that only clamped to `min..max` could save a project that then failed to load (BUG-28).
   */
  readonly below?: string;
  readonly above?: string;
  /**
   * A parameter that picks one of a few whole numbers (gradient-ramp `shape`): the editor offers
   * these labelled choices instead of a slider, and the value is always one of them.
   */
  readonly options?: readonly { readonly value: number; readonly label: string }[];
}

/** An effect colour the editor offers (R5.4), with the default a freshly added effect gets. */
export interface EffectColorSpec {
  readonly key: 'color' | 'secondaryColor';
  readonly label: string;
  /** In the project's input space, like every authored colour. */
  readonly default: Rgba;
}

/**
 * The range a parameter may take **given the effect's other parameters**: `min..max`, narrowed by
 * its `below` / `above` rule. `params` is the effect's current parameter record.
 */
export function effectParamBounds(param: EffectParamSpec, params: Readonly<Record<string, number>>): { readonly min: number; readonly max: number } {
  let { min, max } = param;
  const partner = (key: string | undefined) => (key !== undefined && isNum(params[key]) ? params[key] : null);
  const b = partner(param.below);
  const a = partner(param.above);
  if (b !== null) max = Math.min(max, b - param.step);
  if (a !== null) min = Math.max(min, a + param.step);
  return { min, max };
}

/**
 * `value` held to `effectParamBounds`. If the bounds have crossed (the partner is already invalid,
 * which no editor can produce), only the parameter's own `min..max` applies.
 */
export function clampEffectParam(param: EffectParamSpec, params: Readonly<Record<string, number>>, value: number): number {
  const b = effectParamBounds(param, params);
  const { min, max } = b.min <= b.max ? b : param;
  return Math.min(max, Math.max(min, value));
}

export interface EffectSpec {
  readonly type: EffectType;
  readonly label: string;
  readonly description: string;
  readonly params: readonly EffectParamSpec[];
  /**
   * The colours the editor offers for this effect (R5.4). Absent: none. Replaces a `usesColor` flag
   * that no entry set, so the drop shadow's colour was never editable.
   */
  readonly colors?: readonly EffectColorSpec[];
}

/**
 * The supported effect catalogue.
 *
 * Every entry renders on the CPU reference *and* implements in WGSL, so the list contains no
 * effect that would appear in the UI and then be rejected at render time. All ten document effect
 * types are listed (glow, gradient ramp, fill and tint since R5.4): `directional-blur` and `drop-shadow` were once excluded because the GPU
 * executor lacked them; the executor now implements both (`fs_directional` / `fs_drop_shadow` in
 * `@mf/gpu`), so they are offered like the others. (Comment corrected in renovation stage R1;
 * moved from the app's `stage4Commands.ts` — renamed `effectCommands.ts` in R5.7 — in R4.1.)
 */
export const EFFECT_CATALOGUE: readonly EffectSpec[] = Object.freeze([
  {
    type: 'gaussian-blur',
    label: 'Gaussian Blur',
    description: 'Separable blur. Two passes, one per axis, on premultiplied linear colour.',
    params: [{ key: 'radius', label: 'Radius', min: 0, max: 100, step: 0.5, default: 8, unit: 'px' }],
  },
  {
    type: 'directional-blur',
    label: 'Directional Blur',
    description: 'Samples along an arbitrary angle over a stated length. Centred, so the layer does not drift.',
    params: [
      { key: 'angleDeg', label: 'Angle', min: -3600, max: 3600, step: 1, default: 0, unit: '°' },
      { key: 'length', label: 'Length', min: 0, max: 100, step: 0.5, default: 16, unit: 'px' },
    ],
  },
  {
    type: 'drop-shadow',
    label: 'Drop Shadow',
    description: 'The layer silhouette, offset, blurred and tinted, composited underneath it.',
    params: [
      { key: 'offsetX', label: 'Offset X', min: -10000, max: 10000, step: 1, default: 8 },
      { key: 'offsetY', label: 'Offset Y', min: -10000, max: 10000, step: 1, default: 8 },
      { key: 'blur', label: 'Blur', min: 0, max: 100, step: 0.5, default: 6, unit: 'px' },
      { key: 'shadowOpacity', label: 'Opacity', min: 0, max: 1, step: 0.01, default: 0.6 },
    ],
    colors: [{ key: 'color', label: 'Shadow colour', default: { r: 0, g: 0, b: 0, a: 1 } }],
  },
  {
    type: 'glow',
    label: 'Glow',
    description: 'The bright part of the layer (above the threshold), blurred and added back. Spreads past the layer\'s edge.',
    params: [
      { key: 'radius', label: 'Radius', min: 0, max: 100, step: 0.5, default: 12, unit: 'px' },
      { key: 'threshold', label: 'Threshold', min: 0, max: 1, step: 0.01, default: 0.5 },
      { key: 'intensity', label: 'Intensity', min: 0, max: 4, step: 0.05, default: 1 },
    ],
  },
  {
    type: 'gradient-ramp',
    label: 'Gradient Ramp',
    description: 'Replaces the layer\'s colour with a linear or radial ramp between two colours, inside the layer\'s own shape. Points are in composition pixels.',
    params: [
      { key: 'startX', label: 'Start X', min: -10000, max: 10000, step: 1, default: 0, unit: 'px' },
      { key: 'startY', label: 'Start Y', min: -10000, max: 10000, step: 1, default: 0, unit: 'px' },
      { key: 'endX', label: 'End X', min: -10000, max: 10000, step: 1, default: 1920, unit: 'px' },
      { key: 'endY', label: 'End Y', min: -10000, max: 10000, step: 1, default: 1080, unit: 'px' },
      {
        key: 'shape', label: 'Shape', min: 0, max: 1, step: 1, default: 0,
        options: [{ value: 0, label: 'Linear' }, { value: 1, label: 'Radial' }],
      },
    ],
    colors: [
      { key: 'color', label: 'Start colour', default: { r: 0, g: 0, b: 0, a: 1 } },
      { key: 'secondaryColor', label: 'End colour', default: { r: 1, g: 1, b: 1, a: 1 } },
    ],
  },
  {
    type: 'fill',
    label: 'Fill',
    description: 'Paints the layer one colour, keeping its shape and transparency. The colour\'s opacity is how much of it replaces the original.',
    params: [],
    colors: [{ key: 'color', label: 'Colour', default: { r: 1, g: 1, b: 1, a: 1 } }],
  },
  {
    type: 'tint',
    label: 'Tint',
    description: 'Maps the layer\'s brightness from one colour (black) to another (white): a duotone.',
    params: [],
    colors: [
      { key: 'color', label: 'Map black to', default: { r: 0, g: 0, b: 0, a: 1 } },
      { key: 'secondaryColor', label: 'Map white to', default: { r: 1, g: 1, b: 1, a: 1 } },
    ],
  },
  {
    type: 'brightness-contrast',
    label: 'Brightness & Contrast',
    description: 'Additive brightness and a power contrast curve, applied to straight alpha.',
    params: [
      { key: 'brightness', label: 'Brightness', min: -1, max: 1, step: 0.01, default: 0 },
      { key: 'contrast', label: 'Contrast', min: -1, max: 1, step: 0.01, default: 0 },
    ],
  },
  {
    type: 'hue-saturation',
    label: 'Hue & Saturation',
    description: 'Hue rotation, saturation and lightness in linear light.',
    // Every parameter the document validator requires for this type must appear here. A missing
    // one is not a cosmetic gap: the effect would save and then fail validation on reload, turning
    // a project into "Unreadable", which is exactly what happened before `lightness` was added.
    // A unit test cross-checks this catalogue against the validator's required keys.
    params: [
      { key: 'hueDeg', label: 'Hue', min: -180, max: 180, step: 1, default: 0, unit: '°' },
      { key: 'saturation', label: 'Saturation', min: -1, max: 1, step: 0.01, default: 0 },
      { key: 'lightness', label: 'Lightness', min: -1, max: 1, step: 0.01, default: 0 },
    ],
  },
  {
    type: 'levels',
    label: 'Levels',
    description: 'Input and output black/white points with gamma. A clamp, not a curve fit.',
    params: [
      { key: 'inLow', label: 'Input black', min: 0, max: 1, step: 0.01, default: 0, below: 'inHigh' },
      { key: 'inHigh', label: 'Input white', min: 0, max: 1, step: 0.01, default: 1, above: 'inLow' },
      { key: 'gamma', label: 'Gamma', min: 0.1, max: 4, step: 0.01, default: 1 },
      { key: 'outLow', label: 'Output black', min: 0, max: 1, step: 0.01, default: 0 },
      { key: 'outHigh', label: 'Output white', min: 0, max: 1, step: 0.01, default: 1 },
    ],
  },
]);

export function effectSpec(type: EffectType): EffectSpec | undefined {
  return EFFECT_CATALOGUE.find((e) => e.type === type);
}

/* ------------------------------------------------------------------------------------------- */
/* Value helpers                                                                                 */
/* ------------------------------------------------------------------------------------------- */

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const asNum = (v: PropertyValue): number | null => (isNum(v) ? v : null);
const asVec = (v: PropertyValue, n: number): readonly number[] | null =>
  Array.isArray(v) && v.length === n && v.every(isNum) ? (v as readonly number[]) : null;

const rgbaOf = (c: Rgba): readonly number[] => [c.r, c.g, c.b, c.a];
const rgbaFrom = (v: readonly number[]): Rgba => ({ r: v[0]!, g: v[1]!, b: v[2]!, a: v[3]! });
const sameRgba = (c: Rgba | undefined, v: readonly number[]): boolean =>
  !!c && c.r === v[0] && c.g === v[1] && c.b === v[2] && c.a === v[3];

/** Values are equal (numbers, or element-wise for vectors). */
export function sameValue(a: PropertyValue, b: PropertyValue): boolean {
  if (isNum(a) || isNum(b)) return a === b;
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/* ------------------------------------------------------------------------------------------- */
/* Static properties                                                                             */
/* ------------------------------------------------------------------------------------------- */

const IDENTITY = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } as const;
type TransformField = keyof typeof IDENTITY;

function transformProp(
  field: TransformField,
  label: string,
  unit: PropertyUnit,
  extra: { min?: number; max?: number; step?: number } = {},
): PropertySpec {
  return {
    path: `transform.${field}`,
    type: 'scalar',
    label,
    group: 'Transform',
    groupId: 'transform',
    unit,
    ...extra,
    defaultValue: IDENTITY[field],
    read: (layer) => (isNum(layer.transform[field]) ? layer.transform[field] : null),
    write: (layer, value) => {
      const n = asNum(value);
      if (n === null || layer.transform[field] === n) return layer;
      return { ...layer, transform: { ...layer.transform, [field]: n } };
    },
  };
}

/** The six transform properties, in the order every surface lists them. */
export const TRANSFORM_PROPERTY_SPECS: readonly PropertySpec[] = Object.freeze([
  transformProp('x', 'Position X', 'px', { step: 1 }),
  transformProp('y', 'Position Y', 'px', { step: 1 }),
  transformProp('scaleX', 'Scale X', '×', { step: 0.01 }),
  transformProp('scaleY', 'Scale Y', '×', { step: 0.01 }),
  transformProp('rotationDeg', 'Rotation', '°', { step: 1 }),
  transformProp('opacity', 'Opacity', '', { min: 0, max: 1, step: 0.01 }),
]);

const ANCHOR: PropertySpec = {
  path: 'anchor',
  type: 'vec2',
  label: 'Anchor',
  group: 'Transform',
  groupId: 'transform',
  unit: 'px',
  step: 1,
  defaultValue: [0, 0],
  read: (layer) => [layer.anchor?.x ?? 0, layer.anchor?.y ?? 0],
  write: (layer, value) => {
    const v = asVec(value, 2);
    if (!v || ((layer.anchor?.x ?? 0) === v[0] && (layer.anchor?.y ?? 0) === v[1])) return layer;
    return { ...layer, anchor: { x: v[0]!, y: v[1]! } };
  },
};

const SOLID_COLOR: PropertySpec = {
  path: 'solid.color',
  type: 'color',
  label: 'Colour',
  group: 'Solid',
  groupId: 'content',
  unit: '',
  defaultValue: [1, 1, 1, 1],
  read: (layer) => (layer.solid ? rgbaOf(layer.solid.color) : null),
  write: (layer, value) => {
    const v = asVec(value, 4);
    if (!v || !layer.solid || sameRgba(layer.solid.color, v)) return layer;
    return { ...layer, solid: { ...layer.solid, color: rgbaFrom(v) } };
  },
};

const SOLID_SIZE: PropertySpec = {
  path: 'solid.size',
  type: 'vec2',
  label: 'Size',
  group: 'Solid',
  groupId: 'content',
  unit: 'px',
  min: 1,
  max: MAX_SOLID_SIZE,
  step: 1,
  defaultValue: [100, 100],
  read: (layer) => (layer.solid ? [layer.solid.width, layer.solid.height] : null),
  write: (layer, value) => {
    const v = asVec(value, 2);
    if (!v || !layer.solid || (layer.solid.width === v[0] && layer.solid.height === v[1])) return layer;
    return { ...layer, solid: { ...layer.solid, width: v[0]!, height: v[1]! } };
  },
};

const SHAPE_FILL: PropertySpec = {
  path: 'shape.fill',
  type: 'color',
  label: 'Fill',
  group: 'Shape',
  groupId: 'content',
  unit: '',
  defaultValue: [1, 1, 1, 1],
  read: (layer) => (layer.fill ? rgbaOf(layer.fill) : null),
  write: (layer, value) => {
    const v = asVec(value, 4);
    if (!v || !layer.fill || sameRgba(layer.fill, v)) return layer;
    return { ...layer, fill: rgbaFrom(v) };
  },
};

const SHAPE_STROKE_COLOR: PropertySpec = {
  path: 'shape.stroke.color',
  type: 'color',
  label: 'Stroke colour',
  group: 'Shape',
  groupId: 'content',
  unit: '',
  defaultValue: [1, 1, 1, 1],
  read: (layer) => (layer.stroke ? rgbaOf(layer.stroke.color) : null),
  write: (layer, value) => {
    const v = asVec(value, 4);
    if (!v || !layer.stroke || sameRgba(layer.stroke.color, v)) return layer;
    return { ...layer, stroke: { ...layer.stroke, color: rgbaFrom(v) } };
  },
};

const SHAPE_STROKE_WIDTH: PropertySpec = {
  path: 'shape.stroke.width',
  type: 'scalar',
  label: 'Stroke width',
  group: 'Shape',
  groupId: 'content',
  unit: 'px',
  min: 0,
  step: 0.5,
  defaultValue: 0,
  read: (layer) => (layer.stroke ? layer.stroke.width : null),
  write: (layer, value) => {
    const n = asNum(value);
    if (n === null || !layer.stroke || layer.stroke.width === n) return layer;
    return { ...layer, stroke: { ...layer.stroke, width: n } };
  },
};

const TEXT_COLOR: PropertySpec = {
  path: 'text.color',
  type: 'color',
  label: 'Colour',
  group: 'Text',
  groupId: 'content',
  unit: '',
  defaultValue: [1, 1, 1, 1],
  read: (layer) => (layer.text ? rgbaOf(layer.text.color) : null),
  write: (layer, value) => {
    const v = asVec(value, 4);
    if (!v || !layer.text || sameRgba(layer.text.color, v)) return layer;
    return { ...layer, text: { ...layer.text, color: rgbaFrom(v) } };
  },
};

const TEXT_SIZE: PropertySpec = {
  path: 'text.fontSize',
  type: 'scalar',
  label: 'Font size',
  group: 'Text',
  groupId: 'content',
  unit: 'px',
  min: TEXT_LIMITS.minFontSize,
  max: TEXT_LIMITS.maxFontSize,
  step: 1,
  defaultValue: 48,
  read: (layer) => (layer.text ? layer.text.fontSize : null),
  write: (layer, value) => {
    const n = asNum(value);
    if (n === null || !layer.text || layer.text.fontSize === n) return layer;
    return { ...layer, text: { ...layer.text, fontSize: n } };
  },
};

/* ------------------------------------------------------------------------------------------- */
/* Families: masks and effects                                                                   */
/* ------------------------------------------------------------------------------------------- */

function withMask(layer: Layer, maskId: string, update: (mask: Mask) => Mask): Layer {
  const masks = layer.masks;
  if (!masks) return layer;
  let changed = false;
  const next = masks.map((m) => {
    if (m.id !== maskId) return m;
    const u = update(m);
    if (u !== m) changed = true;
    return u;
  });
  return changed ? { ...layer, masks: next } : layer;
}

const maskOf = (layer: Layer, maskId: string): Mask | undefined => layer.masks?.find((m) => m.id === maskId);

function maskProps(mask: Mask, index: number): PropertySpec[] {
  const group = mask.name.trim() === '' ? `Mask ${String(index + 1)}` : mask.name;
  const groupId = `mask.${mask.id}`;
  const base = { group, groupId } as const;
  const geom = (layer: Layer): ShapeGeometry | undefined => maskOf(layer, mask.id)?.geometry;
  const setGeom = (layer: Layer, g: ShapeGeometry): Layer => withMask(layer, mask.id, (m) => ({ ...m, geometry: g }));
  const out: PropertySpec[] = [
    {
      ...base,
      path: `mask.${mask.id}.feather`,
      type: 'scalar',
      label: 'Feather',
      unit: 'px',
      min: 0,
      step: 0.5,
      defaultValue: 0,
      read: (layer) => maskOf(layer, mask.id)?.feather ?? null,
      write: (layer, value) => {
        const n = asNum(value);
        return n === null ? layer : withMask(layer, mask.id, (m) => (m.feather === n ? m : { ...m, feather: n }));
      },
    },
  ];
  const g = mask.geometry;
  if (g.kind === 'rect' || g.kind === 'ellipse') {
    out.push(
      {
        ...base,
        path: `mask.${mask.id}.position`,
        type: 'vec2',
        label: 'Position',
        unit: 'px',
        step: 1,
        defaultValue: [0, 0],
        read: (layer) => {
          const c = geom(layer);
          return c && (c.kind === 'rect' || c.kind === 'ellipse') ? [c.x, c.y] : null;
        },
        write: (layer, value) => {
          const v = asVec(value, 2);
          const c = geom(layer);
          if (!v || !c || (c.kind !== 'rect' && c.kind !== 'ellipse') || (c.x === v[0] && c.y === v[1])) return layer;
          return setGeom(layer, { ...c, x: v[0]!, y: v[1]! });
        },
      },
      {
        ...base,
        path: `mask.${mask.id}.size`,
        type: 'vec2',
        label: 'Size',
        unit: 'px',
        // BUG-28: not 0. The validator rejects a rect or ellipse with zero width or height ("covers
        // nothing"), so a size clamped to 0 saved a project that then failed to load.
        min: 1,
        step: 1,
        defaultValue: [100, 100],
        read: (layer) => {
          const c = geom(layer);
          return c && (c.kind === 'rect' || c.kind === 'ellipse') ? [c.width, c.height] : null;
        },
        write: (layer, value) => {
          const v = asVec(value, 2);
          const c = geom(layer);
          if (!v || !c || (c.kind !== 'rect' && c.kind !== 'ellipse') || (c.width === v[0] && c.height === v[1])) return layer;
          return setGeom(layer, { ...c, width: v[0]!, height: v[1]! });
        },
      },
    );
  }
  if (g.kind === 'rect') {
    out.push({
      ...base,
      path: `mask.${mask.id}.cornerRadius`,
      type: 'scalar',
      label: 'Corner radius',
      unit: 'px',
      min: 0,
      step: 1,
      defaultValue: 0,
      read: (layer) => {
        const c = geom(layer);
        return c?.kind === 'rect' ? c.cornerRadius : null;
      },
      write: (layer, value) => {
        const n = asNum(value);
        const c = geom(layer);
        if (n === null || c?.kind !== 'rect' || c.cornerRadius === n) return layer;
        return setGeom(layer, { ...c, cornerRadius: n });
      },
    });
  }
  if (g.kind === 'polygon') {
    const polyScalar = (key: 'radius' | 'rotationDeg', label: string, unit: PropertyUnit, min?: number): PropertySpec => ({
      ...base,
      path: `mask.${mask.id}.${key}`,
      type: 'scalar',
      label,
      unit,
      ...(min === undefined ? {} : { min }),
      step: 1,
      defaultValue: key === 'radius' ? 50 : 0,
      read: (layer) => {
        const c = geom(layer);
        return c?.kind === 'polygon' ? c[key] : null;
      },
      write: (layer, value) => {
        const n = asNum(value);
        const c = geom(layer);
        if (n === null || c?.kind !== 'polygon' || c[key] === n) return layer;
        return setGeom(layer, { ...c, [key]: n });
      },
    });
    // BUG-28: radius min 1, not 0 — the validator requires a positive polygon radius.
    out.push(polyScalar('radius', 'Radius', 'px', 1), polyScalar('rotationDeg', 'Rotation', '°'));
  }
  return out;
}

function withEffect(layer: Layer, effectId: string, update: (e: NonNullable<Layer['effects']>[number]) => NonNullable<Layer['effects']>[number]): Layer {
  const effects = layer.effects;
  if (!effects) return layer;
  let changed = false;
  const next = effects.map((e) => {
    if (e.id !== effectId) return e;
    const u = update(e);
    if (u !== e) changed = true;
    return u;
  });
  return changed ? { ...layer, effects: next } : layer;
}

function effectProps(effect: NonNullable<Layer['effects']>[number]): PropertySpec[] {
  const spec = effectSpec(effect.type);
  const group = spec?.label ?? effect.type;
  const groupId = `effect.${effect.id}`;
  const effectOf = (layer: Layer) => layer.effects?.find((e) => e.id === effect.id);
  // A parameter with labelled options is a switch (gradient-ramp shape), not a value to interpolate.
  const out: PropertySpec[] = (spec?.params ?? []).filter((p) => p.options === undefined).map((p) => ({
    path: `effect.${effect.id}.${p.key}`,
    type: 'scalar' as const,
    label: p.label,
    group,
    groupId,
    unit: (p.unit === 'px' || p.unit === '°' ? p.unit : '') as PropertyUnit,
    min: p.min,
    max: p.max,
    step: p.step,
    defaultValue: p.default,
    ...(p.below !== undefined || p.above !== undefined
      ? { boundsOn: (layer: Layer) => effectParamBounds(p, effectOf(layer)?.params ?? {}) }
      : {}),
    read: (layer: Layer) => {
      const v = effectOf(layer)?.params[p.key];
      return isNum(v) ? v : null;
    },
    write: (layer: Layer, value: PropertyValue) => {
      const n = asNum(value);
      return n === null
        ? layer
        : withEffect(layer, effect.id, (e) => (e.params[p.key] === n ? e : { ...e, params: { ...e.params, [p.key]: n } }));
    },
  }));
  /**
   * The effect's colours (R5.4: two slots). Each is animatable once the effect has it; the label
   * comes from the catalogue ("Start colour", "Map white to"), falling back to "Colour".
   */
  for (const key of ['color', 'secondaryColor'] as const) {
    if (!effect[key]) continue;
    const colorSpec = spec?.colors?.find((c) => c.key === key);
    out.push({
      path: `effect.${effect.id}.${key}`,
      type: 'color',
      label: colorSpec?.label ?? 'Colour',
      group,
      groupId,
      unit: '',
      defaultValue: colorSpec ? rgbaOf(colorSpec.default) : [0, 0, 0, 0.5],
      read: (layer) => {
        const c = effectOf(layer)?.[key];
        return c ? rgbaOf(c) : null;
      },
      write: (layer, value) => {
        const v = asVec(value, 4);
        return !v
          ? layer
          : withEffect(layer, effect.id, (e) => {
            const current = e[key];
            return !current || sameRgba(current, v) ? e : { ...e, [key]: rgbaFrom(v) };
          });
      },
    });
  }
  return out;
}

/* ------------------------------------------------------------------------------------------- */
/* 3D scene properties (R6.4)                                                                   */
/* ------------------------------------------------------------------------------------------- */

type Scene3DTarget = { readonly id: string; readonly transform: SceneObjectTransform };
const AXES = ['x', 'y', 'z'] as const;
const TRIPLE_FIELD = { position: 'position', rotation: 'rotationDeg', scale: 'scale' } as const;
const TRIPLE_LABEL = { position: 'Position', rotation: 'Rotation', scale: 'Scale' } as const;
const TRIPLE_UNIT: Record<keyof typeof TRIPLE_FIELD, PropertyUnit> = { position: '', rotation: '°', scale: '×' };
const TRIPLE_STEP = { position: 0.01, rotation: 1, scale: 0.01 } as const;
const LIST = { object: 'objects', light: 'lights', camera: 'cameras' } as const;

function sceneOf(layer: Layer): Scene3D | null {
  return layer.kind === 'scene3d' && layer.scene ? layer.scene : null;
}

/** Replace target `id` of `kind` in the layer's scene; the same layer when nothing changes. */
function withTarget<T extends Scene3DTarget>(layer: Layer, kind: Scene3DTargetKind, id: string, fn: (target: T) => T): Layer {
  const scene = sceneOf(layer);
  if (!scene) return layer;
  const list = scene[LIST[kind]] as unknown as readonly T[];
  const index = list.findIndex((t) => t.id === id);
  if (index < 0) return layer;
  const next = fn(list[index]!);
  if (next === list[index]) return layer;
  const updated = list.map((t, i) => (i === index ? next : t));
  return { ...layer, scene: { ...scene, [LIST[kind]]: updated } } as Layer;
}

function targetOf(layer: Layer, kind: Scene3DTargetKind, id: string): Scene3DTarget | null {
  const scene = sceneOf(layer);
  return scene ? ((scene[LIST[kind]] as readonly Scene3DTarget[]).find((t) => t.id === id) ?? null) : null;
}

function scene3dSpec(
  kind: Scene3DTargetKind,
  id: string,
  group: string,
  property: Scene3DProperty,
  label: string,
  unit: PropertyUnit,
  extra: { min?: number; max?: number; step?: number },
  defaultValue: number,
  read: (layer: Layer) => number | null,
  write: (layer: Layer, value: number) => Layer,
): PropertySpec {
  return {
    path: scene3dTrackPath(kind, id, property),
    type: 'scalar',
    label,
    group,
    groupId: `${kind}.${id}`,
    unit,
    ...extra,
    defaultValue,
    read,
    write: (layer, value) => {
      const n = asNum(value);
      return n === null || read(layer) === n ? layer : write(layer, n);
    },
  };
}

function tripleSpecs(kind: Scene3DTargetKind, target: Scene3DTarget, group: string, triples: readonly (keyof typeof TRIPLE_FIELD)[]): PropertySpec[] {
  const out: PropertySpec[] = [];
  for (const triple of triples) {
    const field = TRIPLE_FIELD[triple];
    AXES.forEach((axis, i) => {
      out.push(scene3dSpec(
        kind, target.id, group, `${triple}.${axis}` as Scene3DProperty, `${TRIPLE_LABEL[triple]} ${axis.toUpperCase()}`,
        TRIPLE_UNIT[triple], { step: TRIPLE_STEP[triple] }, triple === 'scale' ? 1 : 0,
        (layer) => {
          const v = targetOf(layer, kind, target.id)?.transform[field][i];
          return isNum(v) ? v : null;
        },
        (layer, n) => withTarget(layer, kind, target.id, (t) => {
          const v = [...t.transform[field]] as [number, number, number];
          v[i] = n;
          return { ...t, transform: { ...t.transform, [field]: v } };
        }),
      ));
    });
  }
  return out;
}

/**
 * Every animatable property of a 3D layer's scene, grouped per object, light and camera.
 *
 * Material opacity is the alpha of the object's base colour (BUG-42): it is what the viewport's
 * opacity field edits and what the evaluator renders when the property is not animated.
 */
export function scene3dProperties(layer: Layer): readonly PropertySpec[] {
  const scene = sceneOf(layer);
  if (!scene) return [];
  const out: PropertySpec[] = [];
  for (const object of scene.objects) {
    type O = typeof object;
    out.push(...tripleSpecs('object', object, object.name, ['position', 'rotation', 'scale']));
    out.push(scene3dSpec(
      'object', object.id, object.name, 'material.opacity', 'Opacity', '', { min: 0, max: 1, step: 0.01 }, 1,
      (l) => {
        const a = sceneOf(l)?.objects.find((o) => o.id === object.id)?.material.baseColor[3];
        return isNum(a) ? a : null;
      },
      (l, n) => withTarget<O>(l, 'object', object.id, (o) => {
        const c = o.material.baseColor;
        return { ...o, material: { ...o.material, baseColor: [c[0], c[1], c[2], Math.min(1, Math.max(0, n))] } };
      }),
    ));
  }
  for (const light of scene.lights) {
    type L = typeof light;
    out.push(...tripleSpecs('light', light, light.name, ['position', 'rotation']));
    out.push(scene3dSpec(
      'light', light.id, light.name, 'light.intensity', 'Intensity', '', { min: 0, step: 0.1 }, 1,
      (l) => {
        const v = sceneOf(l)?.lights.find((t) => t.id === light.id)?.light.intensity;
        return isNum(v) ? v : null;
      },
      (l, n) => withTarget<L>(l, 'light', light.id, (t) => ({ ...t, light: { ...t.light, intensity: Math.max(0, n) } })),
    ));
  }
  for (const camera of scene.cameras) {
    type C = typeof camera;
    out.push(...tripleSpecs('camera', camera, camera.name, ['position', 'rotation']));
    const ortho = camera.camera.kind === 'orthographic';
    const field = ortho ? 'orthoHeight' : 'fovDeg';
    out.push(scene3dSpec(
      'camera', camera.id, camera.name, ortho ? 'camera.orthoHeight' : 'camera.fov', ortho ? 'Height' : 'Field of view',
      ortho ? '' : '°', ortho ? { min: 0.001, step: 0.1 } : { min: 1, max: 179, step: 1 }, ortho ? 5 : 45,
      (l) => {
        const v = sceneOf(l)?.cameras.find((t) => t.id === camera.id)?.camera[field];
        return isNum(v) ? v : null;
      },
      (l, n) => withTarget<C>(l, 'camera', camera.id, (t) => ({
        ...t, camera: { ...t.camera, [field]: ortho ? Math.max(0.001, n) : Math.min(179, Math.max(1, n)) },
      })),
    ));
  }
  return out;
}

/* ------------------------------------------------------------------------------------------- */
/* Queries                                                                                       */
/* ------------------------------------------------------------------------------------------- */

/**
 * Every animatable property of `layer`, grouped and ordered as the UI lists them: Transform, the
 * layer's content (Solid, Shape or Text), then each mask, then each effect.
 *
 * 3D layers list their 2D transform (no anchor), then their scene's properties (R6.4).
 */
export function propertiesOf(layer: Layer): readonly PropertySpec[] {
  const out: PropertySpec[] = [...TRANSFORM_PROPERTY_SPECS];
  if (layer.kind !== 'scene3d') out.push(ANCHOR);
  if (layer.kind === 'solid' && layer.solid) out.push(SOLID_COLOR, SOLID_SIZE);
  if (layer.kind === 'shape') {
    if (layer.fill) out.push(SHAPE_FILL);
    if (layer.stroke) out.push(SHAPE_STROKE_COLOR, SHAPE_STROKE_WIDTH);
  }
  if (layer.kind === 'text' && layer.text) out.push(TEXT_COLOR, TEXT_SIZE);
  (layer.masks ?? []).forEach((mask, i) => { out.push(...maskProps(mask, i)); });
  for (const effect of layer.effects ?? []) out.push(...effectProps(effect));
  if (layer.kind === 'scene3d') out.push(...scene3dProperties(layer));
  return out;
}

/** The spec for `path` on `layer`, or `null` when the layer has no such property. */
export function propertySpec(layer: Layer, path: string): PropertySpec | null {
  return propertiesOf(layer).find((p) => p.path === path) ?? null;
}

/** Is `path` a registry path with a non-scalar (typed) value on `layer`? */
export function propertyType(layer: Layer, path: string): PropertyType | null {
  return propertySpec(layer, path)?.type ?? null;
}

/**
 * The layer with every **non-transform** registry property replaced by its animated value.
 *
 * `sample(path, type)` returns the animated value at the frame being evaluated, or `null` when the
 * property is not animated. Transform properties are excluded because `resolveTransform` already
 * resolves them (with parenting) and the evaluator relies on its `source` reporting.
 *
 * Returns the same layer when nothing is animated, so evaluation of a static layer allocates
 * nothing.
 */
export function animateLayer(layer: Layer, sample: (path: string, type: PropertyType) => PropertyValue | null): Layer {
  let out = layer;
  for (const spec of propertiesOf(layer)) {
    if (spec.groupId === 'transform' && spec.path !== 'anchor') continue;
    // The 3D resolver samples scene tracks itself; writing them back here would copy the scene
    // every frame for the same result.
    if (isScene3DPath(spec.path)) continue;
    const v = sample(spec.path, spec.type);
    if (v === null) continue;
    out = spec.write(out, v);
  }
  return out;
}
