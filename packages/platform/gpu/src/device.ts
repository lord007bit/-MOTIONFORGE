import { probeAntialiasing } from './antialiasing.js';
/**
 * Device lifecycle and ownership.
 *
 * `@mf/gpu` is the single owner of the GPUDevice. Nothing else in the codebase
 * calls `requestDevice` (asserted by a boundary test). This class holds the
 * device, the resource tracker, the pipeline cache and the loss-recovery seam.
 *
 * ## One owner, and (as shipped) two devices
 *
 * `GPUDevice` cannot cross threads. The 2-D preview and every export render in a worker
 * (`workers/render.worker.ts`); the 3-D viewport must run on the main thread (ADR-0005 §4), so it
 * creates its own device through this same function. The honest description of the shipped app is
 * therefore **one owner and two devices**, and H-11 exists because documentation used to imply one.
 *
 * Rather than leave that as prose nobody can check, every device registers here with the role that
 * asked for it. `liveDevices()` reports what actually exists, so a claim of "one device" is a
 * measurement rather than a sentence, and the H-11 test asserts the count.
 */
import type { ResourceTracker } from './resources.js';
import { ResourceTracker as Tracker } from './resources.js';
import { inspectCapabilities, UNAVAILABLE, type GpuCapabilities } from './capabilities.js';

export type DeviceState = 'uninitialised' | 'initialising' | 'ready' | 'lost' | 'unavailable' | 'destroyed';

export interface DeviceLossInfo {
  readonly reason: string;
  readonly message: string;
  readonly at: number;
}

export interface GpuDevice {
  readonly state: DeviceState;
  readonly capabilities: GpuCapabilities;
  readonly tracker: ResourceTracker;
  /** Present only when `state === 'ready'`. */
  readonly native: GPUDevice | null;
  readonly loss: DeviceLossInfo | null;
  initialise(): Promise<GpuCapabilities>;
  /** Re-acquire after `device.lost`. Bounded: refuses after `maxRecoveries`. */
  recover(): Promise<boolean>;
  destroy(): void;
  onLost(listener: (info: DeviceLossInfo) => void): () => void;
  /**
   * Test-only: destroy the live device and report it as a fault.
   *
   * `GPUDevice.destroy()` resolves `device.lost` with `reason: 'destroyed'`,
   * which the normal handler deliberately ignores because it is indistinguishable
   * from our own teardown. A recovery test needs the loss *treated as a fault*,
   * so this destroys the real device through its real lifecycle API and then
   * explicitly emits the loss. That exercises the same recovery path a driver
   * reset would take — it does not simulate the platform handing back a broken
   * adapter, and it makes no claim about hardware resets.
   */
  simulateDeviceFault(message?: string): void;
}

/**
 * What a device is for.
 *
 * Recorded at creation so the app can state its device count by role instead of by assertion.
 * `preview` is the worker that renders the 2-D composition and every export; `viewport3d` is the
 * main-thread renderer for the 3-D viewport, which cannot share the worker's device.
 */
export type GpuDeviceRole = 'preview' | 'viewport3d';

export interface GpuDeviceOptions {
  /** How many automatic recoveries are attempted before giving up. */
  readonly maxRecoveries?: number;
  /** What asked for this device. Defaults to `preview` for callers that do not care. */
  readonly role?: GpuDeviceRole;
}

/** One live device, as reported by `liveDevices()`. */
export interface DeviceRecord {
  readonly role: GpuDeviceRole;
  readonly state: DeviceState;
}

/**
 * Every device this module has created and not destroyed.
 *
 * A registry rather than a counter, because the question that matters is not "how many" but "which
 * role asked for the one that ran out of memory". Tests read it; nothing in the render path does.
 */
const registry = new Set<{ readonly role: GpuDeviceRole; get state(): DeviceState }>();

/** Devices currently alive, by role. The H-11 assertion reads this. */
export function liveDevices(): readonly DeviceRecord[] {
  return [...registry].map((d) => ({ role: d.role, state: d.state }));
}

export function createGpuDevice(options: GpuDeviceOptions = {}): GpuDevice {
  const maxRecoveries = options.maxRecoveries ?? 1;
  const role: GpuDeviceRole = options.role ?? 'preview';
  let state: DeviceState = 'uninitialised';
  let native: GPUDevice | null = null;
  let capabilities: GpuCapabilities = UNAVAILABLE;
  let loss: DeviceLossInfo | null = null;
  let recoveries = 0;
  let destroyed = false;
  let acquisition: Promise<GpuCapabilities> | null = null;
  const tracker = new Tracker();
  const lossListeners = new Set<(info: DeviceLossInfo) => void>();

  const emitLost = (info: DeviceLossInfo): void => {
    if (destroyed) return;
    native = null;
    capabilities = { ...capabilities, available: false, unavailableReason: info.message };
    loss = info;
    state = 'lost';
    for (const l of [...lossListeners]) l(info);
  };

  const attachLossHandler = (device: GPUDevice): void => {
    // `device.lost` resolves when the device dies. Recovering unboundedly would
    // spin on a driver that keeps dying, so recovery is counted (threejs-webgpu:
    // "Avoid unbounded workload retries after initialization failure").
    void device.lost.then((info) => {
      if (destroyed || native !== device || info.reason === 'destroyed') return; // our own teardown, not a fault
      emitLost({ reason: info.reason, message: info.message, at: Date.now() });
    });
  };

  const acquire = (): Promise<GpuCapabilities> => {
    if (destroyed) return Promise.resolve(capabilities);
    if (acquisition) return acquisition;
    state = 'initialising';
    acquisition = (async () => {
      let candidate: GPUDevice | null = null;
      try {
        const outcome = await inspectCapabilities();
        if (destroyed) return capabilities;
        capabilities = outcome.capabilities;
        if (!outcome.ok) { state = 'unavailable'; return capabilities; }
        candidate = await outcome.adapter.requestDevice();
        if (destroyed) { candidate.destroy(); return capabilities; }
        if (role === 'preview') {
          const unavailable = await probeAntialiasing(candidate);
          if (destroyed) { candidate.destroy(); return capabilities; }
          if (unavailable) throw new Error(`4x antialiasing unavailable: ${unavailable}`);
        }
        native = candidate;
        attachLossHandler(candidate);
        state = 'ready';
      } catch (cause) {
        candidate?.destroy();
        if (destroyed) return capabilities;
        state = 'unavailable';
        native = null;
        capabilities = {
          ...capabilities, available: false,
          unavailableReason: `Device request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        };
      }
      return capabilities;
    })().finally(() => { acquisition = null; });
    return acquisition;
  };

  const self = { role, get state(): DeviceState { return state; } };
  registry.add(self);

  return {
    get state() { return state; },
    get capabilities() { return capabilities; },
    get native() { return native; },
    get loss() { return loss; },
    tracker,

    async initialise() {
      if (destroyed || state === 'ready') return capabilities;
      return acquire();
    },

    async recover() {
      if (destroyed) return false;
      if (acquisition) return (await acquisition).available && !destroyed;
      if (state === 'ready') return true;
      if (recoveries >= maxRecoveries) {
        native?.destroy();
        native = null;
        for (const entry of tracker.leaks()) tracker.release(entry);
        capabilities = { ...capabilities, available: false, unavailableReason: 'Device recovery budget exhausted.' };
        state = 'unavailable';
        return false;
      }
      recoveries += 1;
      // Everything created on the dead device is invalid by definition.
      for (const leak of tracker.leaks()) tracker.release(leak);
      native?.destroy();
      native = null;
      loss = null;
      const caps = await acquire();
      return caps.available && native !== null && !destroyed;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      capabilities = { ...capabilities, available: false, unavailableReason: 'GPU owner was destroyed.' };
      // Release tracked references first, then destroy resources the tracker
      // knows are still alive, then the device itself.
      for (const entry of tracker.leaks()) tracker.release(entry);
      native?.destroy();
      native = null;
      state = 'destroyed';
      lossListeners.clear();
      // A destroyed device is no longer live, so it must not inflate the count.
      registry.delete(self);
    },

    onLost(listener) {
      if (!destroyed) lossListeners.add(listener);
      return () => { lossListeners.delete(listener); };
    },

    simulateDeviceFault(message) {
      if (!native) return;
      const victim = native;
      // Destroy first so the subsequent recovery genuinely has to reacquire a
      // device rather than reusing a live one.
      victim.destroy();
      native = null;
      emitLost({
        reason: 'simulated',
        message: message ?? 'The GPU device was destroyed by a test hook.',
        at: Date.now(),
      });
    },
  };
}
