/**
 * Capability probe. Every browser feature the shell depends on is detected
 * once at boot and reported, rather than being assumed and discovered by
 * throwing later. Degraded mode is an explicit state, not a surprise.
 */
export interface CapabilityReport {
  readonly indexedDb: boolean;
  readonly webWorkers: boolean;
  readonly offscreenCanvas: boolean;
  readonly webgpu: boolean;
  readonly structuredClone: boolean;
  readonly storageEstimate: boolean;
  readonly userAgent: string;
  readonly platform: 'browser' | 'unknown';
}

type NavigatorWithGpu = Navigator & { gpu?: unknown };

export function probeCapabilities(nav: Navigator = navigator): CapabilityReport {
  const hasIdb = typeof (globalThis as { indexedDB?: unknown }).indexedDB !== 'undefined';
  const hasWorkers = typeof Worker !== 'undefined';
  const hasOffscreen = typeof (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas !== 'undefined';
  const hasGpu = typeof (nav as NavigatorWithGpu).gpu !== 'undefined';
  const hasClone = typeof (globalThis as { structuredClone?: unknown }).structuredClone === 'function';
  const hasEstimate = typeof (nav as Navigator & { storage?: { estimate?: unknown } }).storage?.estimate === 'function';

  return {
    indexedDb: hasIdb,
    webWorkers: hasWorkers,
    offscreenCanvas: hasOffscreen,
    webgpu: hasGpu,
    structuredClone: hasClone,
    storageEstimate: hasEstimate,
    userAgent: nav.userAgent,
    platform: 'browser',
  };
}

/** The capability profile that determines whether normal mode is possible. */
export function isFullyCapable(report: CapabilityReport): boolean {
  return report.indexedDb && report.webWorkers && report.offscreenCanvas && report.webgpu;
}

export function describeCapabilities(report: CapabilityReport): readonly string[] {
  const missing: string[] = [];
  if (!report.indexedDb) missing.push('IndexedDB');
  if (!report.webWorkers) missing.push('Web Workers');
  if (!report.offscreenCanvas) missing.push('OffscreenCanvas');
  if (!report.webgpu) missing.push('WebGPU');
  return missing;
}
