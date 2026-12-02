/**
 * Audio playback adapter — the only place in the app that *produces* sound.
 *
 * ## OQ-9, restated as code
 *
 * The `requestAnimationFrame` transport is the clock. This adapter follows it; it never
 * advances the playhead and it is never asked what time it is. Every frame the app hands it the
 * frame the transport says we are on, and it makes the audio agree with that — by starting at
 * the right offset, by nudging `playbackRate` for small error, or by restarting when the error
 * is large enough that a nudge would sound like a warble.
 *
 * Three consequences the rest of Stage 9 depends on:
 *
 * 1. **Export never touches this file.** An export renders frame by frame with no clock, so
 *    audio cannot leak wall-clock behaviour into a file.
 * 2. **Evaluation never touches this file.** Bindings read the feature grid, which is baked
 *    once; the decoded samples and the `AudioContext` are for the human listening, not for the
 *    renderer.
 * 3. **The decision is pure.** `planPlayback` is a function of numbers, so the interesting
 *    behaviour (tolerances, resync, clamping) is unit-tested without an audio device. Only the
 *    imperative calls need a browser.
 *
 * ## OQ-5, decided: preview mixes, because export mixes
 *
 * This file used to play **one clip at a time** — `activeClip` returned the first clip covering
 * the playhead and a single `AudioBufferSourceNode` was started. Export summed every clip (see
 * `app/audio-mixdown.ts`). The author therefore heard one thing in the preview and shipped
 * another, which is the worst class of bug this product can have: it is not visible, it is not
 * reported, and it is discovered by someone else after delivery.
 *
 * The decision taken (owner-approved, 2026-11-02) is that **preview matches export**. The
 * adapter now maintains one source node per sounding clip, each with its own gain, and sums them
 * through the destination exactly as `mixdown` sums samples.
 *
 * The clock discipline does not change: each clip is individually planned against the *same*
 * transport frame, so a clip whose drift exceeds tolerance is resynced on its own without
 * disturbing the others. `planPlayback` is unchanged and still pure.
 *
 * ### Muting and gain
 *
 * A muted clip contributes nothing and is not started — matching `mixdown`, which skips muted
 * clips entirely rather than mixing them at zero. `gain` is applied per clip on its own
 * `GainNode`, so the mix is a sum of independently scaled sources, which is what the export
 * computes sample-by-sample.
 *
 * ### What is deliberately absent
 *
 * **No limiter.** `mixdown` does not limit either — it sums and leaves clipping to the encoder
 * path, because a limiter would be a claim about loudness this build cannot make. Adding one
 * here would mean preview and export differ again in the opposite direction. The honest
 * consequence is that several loud overlapping clips can clip the device output; that is stated
 * in the export report and in the mixdown's own comment.
 */

/** A decoded clip, in the form the adapter needs. */
export interface PlaybackSource {
  readonly assetId: string;
  readonly channels: readonly Float32Array[];
  readonly sampleRate: number;
}

/** Where a bound clip sits in the project, and how loud. */
export interface PlaybackClip {
  readonly assetId: string;
  readonly startFrame: number;
  readonly gain: number;
  /**
   * `true` when the clip is silenced. Optional so existing callers that predate mixing keep
   * compiling, and defaulted to `false` at the single place that reads it.
   *
   * A muted clip is not started at all, matching `mixdown`, which skips rather than mixing at
   * zero gain: "muted" and "gain 0" would otherwise be two different things in the file.
   */
  readonly muted?: boolean;
  /**
   * The frames the clip may sound in, `[fromFrame, toFrame)` — set for a clip heard through a
   * precomp (R7.7), which is cut to the placement. Absent: no limit.
   */
  readonly fromFrame?: number;
  readonly toFrame?: number;
}

export interface PlaybackRequest {
  readonly clips: readonly PlaybackClip[];
  readonly sources: ReadonlyMap<string, PlaybackSource>;
  readonly fps: number;
  readonly frame: number;
  readonly playing: boolean;
  /** Timeline frames the composition covers; frames past this are silence. */
  readonly durationFrames: number;
}

/**
 * What the adapter should do for **one clip** this frame.
 *
 * `silent` carries a reason rather than nothing, because "the audio stopped and the UI did not
 * say why" is the failure mode that costs an hour of debugging.
 */
export type PlaybackPlan =
  | { readonly kind: 'silent'; readonly reason: string }
  | { readonly kind: 'start'; readonly offsetSeconds: number; readonly gain: number }
  | { readonly kind: 'rate'; readonly rate: number }
  | { readonly kind: 'resync'; readonly offsetSeconds: number };

export interface PlaybackState {
  /** Where the transport says we are, in source seconds. */
  readonly targetSeconds: number;
  /** Where the running source actually is, in source seconds; `null` when not started. */
  readonly runningSeconds: number | null;
  /** Error small enough to ignore, in seconds. ~1.5 frames at 60 fps. */
  readonly driftToleranceSeconds: number;
  /** Error large enough that a rate nudge would be audible; restart instead. */
  readonly resyncSeconds: number;
}

export const DEFAULT_DRIFT_TOLERANCE_SECONDS = 0.025;
export const DEFAULT_RESYNC_SECONDS = 0.12;
/** Rate correction gain: a 25 ms error asks for a 2.5% speed change, decaying as it closes. */
const RATE_GAIN = 1;
const RATE_LIMIT = 0.06;

/**
 * Choose between nudging the rate and restarting the source.
 *
 * Drift is `target - running`: positive means the audio is *behind* the transport and must run
 * faster. Clamping matters — an unclamped nudge on a one-second stall would ask for a 10×
 * playback rate, which is a stutter, not a correction.
 */
export function planPlayback(state: PlaybackState): PlaybackPlan {
  const { targetSeconds, runningSeconds, driftToleranceSeconds, resyncSeconds } = state;
  if (!Number.isFinite(targetSeconds) || targetSeconds < 0) {
    return { kind: 'silent', reason: 'the playhead is not on a playable frame' };
  }
  if (runningSeconds === null || !Number.isFinite(runningSeconds)) {
    return { kind: 'start', offsetSeconds: targetSeconds, gain: 1 };
  }
  const drift = targetSeconds - runningSeconds;
  if (Math.abs(drift) > resyncSeconds) {
    return { kind: 'resync', offsetSeconds: targetSeconds };
  }
  if (Math.abs(drift) <= driftToleranceSeconds) return { kind: 'rate', rate: 1 };
  const rate = Math.min(1 + RATE_LIMIT, Math.max(1 - RATE_LIMIT, 1 + drift * RATE_GAIN));
  return { kind: 'rate', rate };
}

/** Where inside the clip the playhead is, in source seconds, or `null` when outside it. */
export function clipLocalSeconds(
  clip: PlaybackClip,
  source: PlaybackSource,
  frame: number,
  fps: number,
): number | null {
  const lengthSeconds = source.channels[0] ? source.channels[0].length / source.sampleRate : 0;
  if (lengthSeconds <= 0 || fps <= 0) return null;
  if (clip.fromFrame !== undefined && frame < clip.fromFrame) return null;
  if (clip.toFrame !== undefined && frame >= clip.toFrame) return null;
  const seconds = (frame - clip.startFrame) / fps;
  if (seconds < 0 || seconds >= lengthSeconds) return null;
  return seconds;
}

export interface SoundingClip {
  readonly clip: PlaybackClip;
  readonly source: PlaybackSource;
  readonly offsetSeconds: number;
}

/**
 * Every clip that should be sounding at this frame, in document order.
 *
 * **This replaced a first-match `activeClip`.** Overlapping clips are now *mixed* rather than
 * one being chosen, because export mixes them: summing is what the file will contain, so
 * summing is what the preview must play. See the OQ-5 note at the top of this file.
 *
 * A clip is included when it covers the playhead, its samples are still decoded, and it is not
 * muted. Clips whose samples were evicted are excluded rather than contributing silence, so a
 * missing decode cannot masquerade as a quiet passage.
 */
export function soundingClips(request: PlaybackRequest): readonly SoundingClip[] {
  const out: SoundingClip[] = [];
  for (const clip of request.clips) {
    if (clip.muted === true) continue;
    const source = request.sources.get(clip.assetId);
    if (!source) continue;
    const offsetSeconds = clipLocalSeconds(clip, source, request.frame, request.fps);
    if (offsetSeconds === null) continue;
    out.push({ clip, source, offsetSeconds });
  }
  return out;
}

/**
 * The single clip that should be sounding at this frame, or `null`.
 *
 * **Retained only for callers and tests that ask the old question** ("which one clip is
 * playing"). It is no longer what the adapter uses. With overlapping clips this returns the
 * first in document order, which is precisely the behaviour that made preview and export
 * disagree, so nothing in the product should call it.
 *
 * @deprecated Preview mixes now — use {@link soundingClips}.
 */
export function activeClip(request: PlaybackRequest): SoundingClip | null {
  const all = soundingClips(request);
  return all[0] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Web Audio implementation
// ---------------------------------------------------------------------------------------------

interface Running {
  readonly assetId: string;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  /** `ctx.currentTime` when the source started. */
  readonly startedAt: number;
  /** Source offset at that moment, in source seconds. */
  readonly offsetSeconds: number;
  readonly rate: number;
}

export interface AudioPlayback {
  /** Make the audio agree with the transport for this frame. Safe to call every frame. */
  sync(request: PlaybackRequest): void;
  /** Stop and release the device. */
  dispose(): void;
  /** For the panel and for tests: what the adapter decided last, for the loudest clip. */
  readonly lastPlan: () => PlaybackPlan;
  /**
   * For the panel: how many clips are sounding right now.
   *
   * This exists because "is the preview mixing?" was unanswerable from outside the adapter,
   * which is how the single-clip behaviour survived two stages and a UI audit.
   */
  readonly soundingCount: () => number;
}

/** Key a running node by asset *and* start frame, so two clips of one asset stay distinct. */
function voiceKey(clip: PlaybackClip): string {
  return `${clip.assetId}@${String(clip.startFrame)}/${String(clip.fromFrame ?? '')}`;
}

/**
 * Build the adapter.
 *
 * `AudioContext` is created **on first play attempt**, not at import and not at mount. Browsers
 * refuse to start a context before a user gesture, so a context made at boot lands in
 * `suspended` and the first sound is silent — a bug that only shows up in a real browser. The
 * same rule the decoder follows: the device is a resource, opened when needed, closed on
 * dispose.
 */
export function createAudioPlayback(): AudioPlayback {
  let context: AudioContext | null = null;
  /** One node per sounding clip. Empty when paused or when nothing covers the playhead. */
  const running = new Map<string, Running>();
  let last: PlaybackPlan = { kind: 'silent', reason: 'nothing requested yet' };
  /** Buffers are expensive; one per asset per session is enough. */
  const buffers = new Map<string, AudioBuffer>();

  const ensureContext = (): AudioContext | null => {
    if (context) return context;
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctor) return null;
    try {
      context = new Ctor();
    } catch {
      return null;
    }
    return context;
  };

  const stopVoice = (voice: Running): void => {
    try {
      voice.source.stop();
    } catch {
      /* Already stopped; stopping twice throws and is harmless. */
    }
    voice.source.disconnect();
    voice.gain.disconnect();
  };

  const stopAll = (): void => {
    for (const voice of running.values()) stopVoice(voice);
    running.clear();
  };

  const bufferFor = (ctx: AudioContext, source: PlaybackSource): AudioBuffer | null => {
    const cached = buffers.get(source.assetId);
    if (cached) return cached;
    if (source.channels.length === 0 || source.sampleRate <= 0) return null;
    const length = source.channels[0]!.length;
    const buffer = ctx.createBuffer(source.channels.length, length, source.sampleRate);
    for (let c = 0; c < source.channels.length; c += 1) {
      buffer.copyToChannel(source.channels[c]!, c);
    }
    buffers.set(source.assetId, buffer);
    return buffer;
  };

  return {
    sync(request: PlaybackRequest): void {
      if (!request.playing) {
        stopAll();
        last = { kind: 'silent', reason: 'paused' };
        return;
      }
      const sounding = soundingClips(request);
      if (sounding.length === 0) {
        stopAll();
        last = { kind: 'silent', reason: 'no clip covers the playhead' };
        return;
      }
      const ctx = ensureContext();
      if (!ctx) {
        last = { kind: 'silent', reason: 'this browser has no Web Audio' };
        return;
      }
      /** A suspended context produces no sound; `resume` needs the gesture that started play. */
      if (ctx.state === 'suspended') void ctx.resume();

      const now = ctx.currentTime;
      /** Keys still sounding after this pass; anything left over is stopped below. */
      const keep = new Set<string>();
      /** The plan for the most-drifted clip, surfaced through `lastPlan` for the panel. */
      let worst: PlaybackPlan | null = null;
      let worstDrift = -1;

      for (const entry of sounding) {
        const key = voiceKey(entry.clip);
        keep.add(key);
        const existing = running.get(key) ?? null;

        /**
         * Each clip is planned against its own running position, using the same pure function
         * and the same tolerances as before. Mixing does not change the clock contract: every
         * voice follows the one transport, independently.
         */
        const runningSeconds =
          existing === null
            ? null
            : existing.offsetSeconds + (now - existing.startedAt) * existing.rate;
        const plan = planPlayback({
          targetSeconds: entry.offsetSeconds,
          runningSeconds,
          driftToleranceSeconds: DEFAULT_DRIFT_TOLERANCE_SECONDS,
          resyncSeconds: DEFAULT_RESYNC_SECONDS,
        });

        const drift = Math.abs(entry.offsetSeconds - (runningSeconds ?? entry.offsetSeconds));
        if (drift >= worstDrift) {
          worstDrift = drift;
          worst = plan;
        }

        if (plan.kind === 'rate' && existing) {
          existing.source.playbackRate.setValueAtTime(plan.rate, now);
          continue;
        }
        if (plan.kind === 'start' || plan.kind === 'resync' || (plan.kind === 'rate' && !existing)) {
          const offset = plan.kind === 'rate' ? entry.offsetSeconds : plan.offsetSeconds;
          if (existing) {
            stopVoice(existing);
            running.delete(key);
          }
          const buffer = bufferFor(ctx, entry.source);
          if (!buffer) continue;
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          const gain = ctx.createGain();
          /**
           * Per-voice gain, summed at the destination by the graph. This is the mixing
           * decision: a quieter clip is a quieter *source*, not a scaled output, so two clips
           * at 0.5 gain sum to the same level the export computes for the same samples.
           */
          gain.gain.value = Math.max(0, entry.clip.gain);
          source.connect(gain);
          gain.connect(ctx.destination);
          source.start(now, Math.max(0, Math.min(buffer.duration, offset)));
          running.set(key, {
            assetId: entry.clip.assetId,
            source,
            gain,
            startedAt: now,
            offsetSeconds: offset,
            rate: 1,
          });
        }
      }

      /**
       * A clip that stopped covering the playhead must stop sounding.
       *
       * This is the part a single-voice adapter got for free and a mixer has to do explicitly.
       * Left out, every clip that ever sounded would keep playing until dispose.
       */
      for (const [key, voice] of running) {
        if (keep.has(key)) continue;
        stopVoice(voice);
        running.delete(key);
      }

      last = worst ?? { kind: 'silent', reason: 'no clip covers the playhead' };
    },
    dispose(): void {
      stopAll();
      buffers.clear();
      if (context) {
        void context.close();
        context = null;
      }
    },
    lastPlan: () => last,
    soundingCount: () => running.size,
  };
}
