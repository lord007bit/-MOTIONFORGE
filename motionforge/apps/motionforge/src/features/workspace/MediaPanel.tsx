/**
 * Media panel: imported assets, storage health, and the recovery offer.
 *
 * ## Why recovery lives here
 *
 * It is a decision about a *document*, so it could belong in the project library.
 * It is here instead because it is about *data that was kept for you*, which is what
 * this panel is about — and because the panel is reachable from the rail, so the
 * offer is one click away whatever the library panel is showing.
 *
 * ## What this panel refuses to imply
 *
 * Nothing here says "saved". Autosave protects unsaved work against a crash; it is
 * not a save, and the wording keeps that distinction on screen: "protected" versus
 * "saved". Browser storage can be evicted, so the export advice is permanent, not a
 * notice that disappears.
 */
import { useRef } from 'react';
import { Button, EmptyState, Panel } from '@mf/ui';
import type { RecoveryPreview, StoredAsset } from '@mf/project-store';
import styles from './Panels.module.css';

export interface MediaPanelProps {
  readonly assets: readonly StoredAsset[];
  readonly storage: {
    readonly records: string;
    readonly bytes: string;
    readonly byteReason: string;
    readonly quotaBytes: number | null;
    readonly usedBytes: number;
  };
  readonly autosave: { readonly enabled: boolean; readonly lastAt: string | null };
  readonly recovery: RecoveryPreview | null;
  readonly videoSummary: string;

  readonly onImportAsset: (file: File) => void;
  /** Import a glTF 2.0 model (.glb, or a self-contained .gltf) (R6.5). */
  readonly onImportModel?: (file: File) => void;
  /** Import a Radiance .hdr or OpenEXR .exr environment map (R6.7, F2). */
  readonly onImportEnvironment?: (file: File) => void;
  /** Place a stored asset on the canvas as a layer. */
  readonly onPlaceAsset: (asset: StoredAsset) => void;
  readonly onAcceptRecovery: () => void;
  readonly onDeclineRecovery: () => void;
}

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const formatWhen = (iso: string | null): string => {
  if (!iso) return 'not yet';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'unknown';
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${String(minutes)} min ago`;
  if (minutes < 1440) return `${String(Math.round(minutes / 60))} h ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

function Section({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) {
  return (
    <section className={styles['historySection']} {...(testId !== undefined ? { 'data-testid': testId } : {})}>
      <h3 className={styles['historyHeading']}>{title}</h3>
      {children}
    </section>
  );
}

export function MediaPanel(props: MediaPanelProps) {
  const assetRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const environmentRef = useRef<HTMLInputElement>(null);
  const total = props.assets.reduce((sum, asset) => sum + asset.bytes, 0);
  const modelCount = props.assets.filter((asset) => asset.kind === 'model').length;
  const environmentCount = props.assets.filter((asset) => asset.kind === 'environment').length;
  const imageCount = props.assets.length - modelCount - environmentCount;
  const counts = [
    imageCount > 0 || (modelCount === 0 && environmentCount === 0) ? `${String(imageCount)} image${imageCount === 1 ? '' : 's'}` : null,
    modelCount > 0 ? `${String(modelCount)} model${modelCount === 1 ? '' : 's'}` : null,
    environmentCount > 0 ? `${String(environmentCount)} environment map${environmentCount === 1 ? '' : 's'}` : null,
  ].filter((part): part is string => part !== null).join(' · ');
  const importModelButton = props.onImportModel ? (
    <Button size="sm" variant="ghost" onClick={() => { modelRef.current?.click(); }}>Import 3D model…</Button>
  ) : null;
  const importEnvironmentButton = props.onImportEnvironment ? (
    <Button size="sm" variant="ghost" onClick={() => { environmentRef.current?.click(); }}>Import HDR environment…</Button>
  ) : null;

  const quotaLine =
    props.storage.quotaBytes === null
      ? 'This browser does not report its storage limit.'
      : `${formatBytes(props.storage.usedBytes)} used, about ${formatBytes(props.storage.quotaBytes)} available.`;

  return (
    <Panel title="Media" labelledBy="media-panel-title">
      {props.recovery && (
        <div className={styles['recoveryBanner']} role="alert" data-testid="recovery-banner">
          <div className={styles['recoveryTitle']}>Unsaved changes were found</div>
          <p className={styles['recoveryBody']}>
            An autosave of <strong>{props.recovery.name}</strong> from {formatWhen(props.recovery.journalAt)} holds{' '}
            {String(props.recovery.layerCount)} layer{props.recovery.layerCount === 1 ? '' : 's'}, newer than the last
            save ({formatWhen(props.recovery.savedAt)}).
          </p>
          {props.recovery.warnings.length > 0 && (
            <ul className={styles['recoveryWarnings']}>
              {props.recovery.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          <div className={styles['recoveryActions']}>
            <Button size="sm" variant="primary" onClick={props.onAcceptRecovery}>Restore unsaved changes</Button>
            <Button size="sm" variant="ghost" onClick={props.onDeclineRecovery}>Keep saved version</Button>
          </div>
          <p className={styles['recoveryNote']}>
            Restoring overwrites nothing: the restored document stays unsaved until you press Save.
          </p>
        </div>
      )}

      <Section title="Imported media">
        {props.assets.length === 0 ? (
          <EmptyState title="No media yet" action={<div className={styles['importActions']}><Button size="sm" variant="primary" onClick={() => { assetRef.current?.click(); }}>Import image…</Button>{importModelButton}{importEnvironmentButton}</div>}>
            PNG, JPEG, GIF, WebP, AVIF and BMP up to 40 megapixels; glTF 2.0 models as .glb (static meshes, PBR
            materials, embedded textures); Radiance .hdr and OpenEXR .exr environment maps to light 3D layers. Video is detected and checked for codec support, but frame extraction is
            not part of this build.
          </EmptyState>
        ) : (
          <>
            <p className={styles['rowMeta']} data-testid="media-summary">
              {counts} · {formatBytes(total)}
            </p>
            <ul className={styles['list']} aria-label="Imported media">
              {props.assets.map((asset) => (
                <li key={asset.id}>
                  <div className={styles['row']} style={{ cursor: 'default' }}>
                    <span className={styles['rowMain']}>
                      <span className={styles['rowTitle']}>{asset.name}</span>
                      <span className={styles['rowMeta']}>
                        {asset.kind === 'model' && asset.model
                          ? `3D model · ${asset.model.triangles.toLocaleString('en-GB')} triangles · ${String(asset.model.meshes)} mesh${asset.model.meshes === 1 ? '' : 'es'}`
                          : asset.kind === 'environment'
                            ? `HDR environment · ${asset.mimeType === 'image/x-exr' ? 'OpenEXR · ' : ''}${String(asset.width)}×${String(asset.height)}`
                            : `${String(asset.width)}×${String(asset.height)} · ${asset.mimeType.replace('image/', '').toUpperCase()}`}
                        {asset.colourSpace === 'unknown-profile' ? ' · embedded profile, shown as sRGB' : ''}
                      </span>
                    </span>
                    <span className={styles['rowTag']}>{formatBytes(asset.bytes)}</span>
                    <span className={styles['rowActions']}>
                      <Button size="sm" variant="ghost" onClick={() => { props.onPlaceAsset(asset); }} aria-label={asset.kind === 'model' ? `Place ${asset.name} in a 3D layer` : asset.kind === 'environment' ? `Light the selected 3D layer with ${asset.name}` : `Place ${asset.name} on the canvas`}>
                        {asset.kind === 'environment' ? 'Use' : 'Place'}
                      </Button>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            <div className={`${styles['importActions'] ?? ''} ${styles['importActionsInset'] ?? ''}`}>
              <Button size="sm" variant="ghost" onClick={() => { assetRef.current?.click(); }}>Import image…</Button>
              {importModelButton}
              {importEnvironmentButton}
            </div>
          </>
        )}
        <input
          ref={assetRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp"
          aria-label="Import an image"
          data-testid="import-asset-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) props.onImportAsset(file);
            event.target.value = '';
          }}
        />
        <input
          ref={modelRef}
          type="file"
          accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
          aria-label="Import a 3D model"
          data-testid="import-model-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) props.onImportModel?.(file);
            event.target.value = '';
          }}
        />
        <input
          ref={environmentRef}
          type="file"
          accept=".hdr,.exr,image/vnd.radiance,image/x-exr"
          aria-label="Import an HDR environment map"
          data-testid="import-environment-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) props.onImportEnvironment?.(file);
            event.target.value = '';
          }}
        />
        <p className={styles['rowMeta']} style={{ padding: 'var(--mf-space-2) var(--mf-space-3) 0' }} data-testid="video-capability">
          {props.videoSummary}
        </p>
      </Section>

      <Section title="Storage" testId="storage-section">
        <dl className={styles['metaGrid']}>
          <dt>Projects</dt>
          <dd>{props.storage.records === 'indexeddb' ? 'This browser' : 'Memory only'}</dd>
          <dt>Media</dt>
          <dd>{props.storage.bytes === 'opfs' ? 'Origin private file system' : props.storage.bytes === 'indexeddb' ? 'This browser' : 'Memory only'}</dd>
          <dt>Autosave</dt>
          <dd data-testid="autosave-state">{props.autosave.enabled ? `Protecting · ${formatWhen(props.autosave.lastAt)}` : 'Off'}</dd>
          <dt>Space</dt>
          <dd>{quotaLine}</dd>
        </dl>
        <p className={styles['rowMeta']} style={{ marginTop: 'var(--mf-space-2)' }} data-testid="storage-note">
          {props.storage.byteReason}
        </p>
        <p className={styles['rowMeta']}>
          Storage lives in this browser and is not permanent: clearing site data, or running low on disk, can remove it.
          Export a project file for anything you need to keep.
        </p>
      </Section>
    </Panel>
  );
}
