/**
 * Capability inspection. Everything here reads real limits from a real adapter;
 * nothing is assumed from the user agent or from the mere presence of
 * `navigator.gpu` (threejs-webgpu: "a browser exposing navigator.gpu is not
 * proof that this scene rendered successfully").
 */
export interface GpuLimits {
  readonly maxTextureDimension2D: number;
  readonly maxBufferSize: number;
  readonly maxBindGroups: number;
  readonly maxUniformBufferBindingSize: number;
}

export interface GpuCapabilities {
  readonly available: boolean;
  readonly vendor: string;
  readonly architecture: string;
  readonly description: string;
  readonly limits: GpuLimits | null;
  readonly preferredCanvasFormat: string | null;
  /** Why WebGPU is unavailable, when it is. */
  readonly unavailableReason: string | null;
}

export const UNAVAILABLE: GpuCapabilities = Object.freeze({
  available: false,
  vendor: 'unknown',
  architecture: 'unknown',
  description: 'no adapter',
  limits: null,
  preferredCanvasFormat: null,
  unavailableReason: 'WebGPU is not exposed by this browser or context.',
});

export type CapabilityOutcome =
  | { readonly ok: true; readonly capabilities: GpuCapabilities; readonly adapter: GPUAdapter }
  | { readonly ok: false; readonly capabilities: GpuCapabilities };

/**
 * Request an adapter and report what it can do. Never throws: a failure is a
 * capability report with a reason, so the caller can show an honest message
 * instead of a stack trace.
 */
export async function inspectCapabilities(): Promise<CapabilityOutcome> {
  const nav = globalThis.navigator as Navigator & { gpu?: GPU };
  if (!nav.gpu) {
    return {
      ok: false,
      capabilities: { ...UNAVAILABLE, unavailableReason: 'navigator.gpu is unavailable. WebGPU requires a secure context (https or localhost) and a supporting browser.' },
    };
  }
  try {
    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      return { ok: false, capabilities: { ...UNAVAILABLE, unavailableReason: 'No WebGPU adapter was returned. The GPU may be blocklisted or no suitable backend is installed.' } };
    }
    const info = (adapter as GPUAdapter & { info?: { vendor?: string; architecture?: string; description?: string } }).info;
    const l = adapter.limits;
    return {
      ok: true,
      adapter,
      capabilities: {
        available: true,
        vendor: info?.vendor ?? 'unknown',
        architecture: info?.architecture ?? 'unknown',
        description: info?.description ?? 'WebGPU adapter',
        limits: {
          maxTextureDimension2D: l.maxTextureDimension2D,
          maxBufferSize: l.maxBufferSize,
          maxBindGroups: l.maxBindGroups,
          maxUniformBufferBindingSize: l.maxUniformBufferBindingSize,
        },
        preferredCanvasFormat: nav.gpu.getPreferredCanvasFormat(),
        unavailableReason: null,
      },
    };
  } catch (cause) {
    return {
      ok: false,
      capabilities: { ...UNAVAILABLE, unavailableReason: `Adapter request failed: ${cause instanceof Error ? cause.message : String(cause)}` },
    };
  }
}
