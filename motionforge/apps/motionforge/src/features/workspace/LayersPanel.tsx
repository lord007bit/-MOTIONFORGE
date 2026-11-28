/**
 * Layers panel.
 *
 * Split out of `ProjectPanel.tsx` in Stage 5, when the project panel grew row
 * actions and portable files and stopped being about layers at all. The markup is
 * accessible grid semantics — the e2e specs address rows by `role="row"` inside
 * `aria-labelledby="layers-panel-title"`, and that contract is deliberately stable.
 */
import { EmptyState, Menu, Panel } from '@mf/ui';
import { Icon, type IconName } from '../../lib/icons.js';
import styles from './Panels.module.css';

/**
 * Layer kind → glyph.
 *
 * A colour dot alone cannot be read by someone who has trouble telling the hues
 * apart, and the kind is the single most useful fact about a row. The dot carries
 * the kind colour; the icon carries the kind. Both are decorative — the row's
 * accessible name already says the kind in words.
 */
const KIND_ICON: Record<string, IconName> = {
  shape: 'Shape',
  text: 'Text',
  image: 'Image',
  particle: 'Particle',
  scene3d: 'Cube',
  solid: 'Solid',
  group: 'Group',
  'composition-ref': 'Project',
};
const kindIcon = (kind: string): IconName => KIND_ICON[kind] ?? 'Shape';

export interface LayersPanelProps {
  readonly layers: readonly { readonly id: string; readonly name: string; readonly kind: string; readonly visible: boolean }[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onAddLayer: () => void;
  /**
   * Every layer kind the document can create, in one place.
   *
   * Before this the panel had a single `Add` button that always made a solid, so
   * the only way to get a shape, text or particle layer was to already have one
   * selected — the inspector that offers "New particle layer" only renders for a
   * particle selection. A menu that lists the real constructors fixes that and is
   * the discoverable entry point the brief asks for.
   */
  readonly addLayerItems?: readonly { readonly id: string; readonly label: string; readonly onSelect: () => void }[] | undefined;
  /**
   * The composition's real duration. The badge previously showed a hardcoded
   * "1f" on every row, which is a fake value: it implies a per-layer duration
   * that the document does not yet model.
   */
  readonly durationFrames: number;
  /** Toggle document visibility. Must dispatch a real, undoable document command. */
  readonly onToggleVisibility: (id: string) => void;
}

export function LayersPanel({
  layers,
  selectedId,
  onSelect,
  onAddLayer,
  addLayerItems,
  durationFrames,
  onToggleVisibility,
}: LayersPanelProps) {
  return (
    <Panel
      title="Layers"
      labelledBy="layers-panel-title"
      flush
      actions={
        addLayerItems && addLayerItems.length > 0 ? (
          <Menu
            label="Add layer"
            size="sm"
            items={[
              ...addLayerItems.map((item) => ({ id: item.id, label: item.label, onSelect: item.onSelect })),
              { id: 'solid', label: 'Solid', onSelect: onAddLayer },
            ]}
          />
        ) : undefined
      }
    >
      {layers.length === 0 ? (
        <EmptyState title="No layers yet">
          The composition is empty. Add a solid layer to populate the document and exercise save/load.
        </EmptyState>
      ) : (
        <ul role="grid" aria-label="Composition layers">
          {layers.map((layer) => (
            <li key={layer.id} role="presentation">
              <div
                className={styles['layerRow']}
                role="row"
                aria-selected={layer.id === selectedId}
                tabIndex={0}
                onClick={() => { onSelect(layer.id); }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(layer.id); } }}
              >
                <span role="gridcell">
                <button
                  type="button"
                  className={styles['layerToggle']}
                  data-visible={layer.visible}
                  aria-pressed={layer.visible}
                  aria-label={`${layer.visible ? 'Hide' : 'Show'} ${layer.name}`}
                  title={`${layer.visible ? 'Hide' : 'Show'} ${layer.name}`}
                  onClick={(e) => { e.stopPropagation(); onToggleVisibility(layer.id); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
                >
                  <span aria-hidden="true">{layer.visible ? '◉' : '○'}</span>
                </button>
                </span>
                <span className={styles['layerKindIcon']} data-kind={layer.kind} aria-hidden="true">
                  {(() => {
                    const G = Icon[kindIcon(layer.kind)];
                    return <G />;
                  })()}
                </span>
                <span role="gridcell" className={styles['layerName']} data-hidden={!layer.visible}>{layer.name}</span>
                <span role="gridcell" className={styles['layerKind']}>{layer.kind}</span>
                <span role="gridcell" className={styles['layerDuration']}>{durationFrames}f</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
