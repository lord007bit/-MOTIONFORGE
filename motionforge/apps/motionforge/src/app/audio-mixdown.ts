/**
 * Mixing a project's audio clips into the sample bed a video export encodes.
 *
 * ## Why this is a pure function in its own file
 *
 * The preview's audio adapter (`platform/audio-playback.ts`) answers "what should be playing *right
 * now*", following the transport. An export asks a different question: "give me every sample of the
 * exported range, at exactly the composition's rate, with no clock involved". Those are different
 * enough that reusing the playback path would have meant an export whose output depended on how fast
 * the machine ran — the one thing the brief forbids outright.
 *
 * So this is a function of `(clips, decoded sources, fps, frameCount, sampleRate)`. Same inputs,
 * same samples, every time.
 *
 * ## Three decisions worth stating
 *
 * **1. Clips are summed.** This was once a *difference* from the preview, which played one clip at a
 * time; that divergence was corrected on 2026-11-02 by making the adapter mix too (see the OQ-5 note
 * at the top of `platform/audio-playback.ts`). Preview and export now answer the same question with
 * the same arithmetic: per-clip gain, summed, muted clips excluded rather than scaled to zero.
 *
 * The result is clamped by the encoder path rather than by a limiter here, because a limiter would
 * be a claim about loudness this build cannot make.
 *
 * **2. Negative start frames and overruns are clipped, not wrapped.** A clip that starts before the
 * exported range contributes its middle, not its beginning. A six-second clip in a four-second export
 * is truncated. Wrapping either would produce audio that does not match what the timeline shows.
 *
 * **3. Gaps are silence, not padding with whatever came before.** The output is exactly
 * `frameCount / fps` seconds long, zero-filled and overwritten region by region.
 */
export interface MixdownClip {
  readonly assetId: string;
  readonly startFrame: number;
  /** `0..1`, applied to the samples exactly as the analysis input was. */
  readonly gain: number;
  readonly muted: boolean;
  /**
   * Heard only in `[fromFrame, toFrame)` of the bed (R7.7: a clip arriving through a precomp is cut
   * to the placement). Absent: no limit. Fractional frames are allowed.
   */
  readonly fromFrame?: number;
  readonly toFrame?: number;
}

export interface MixdownSource {
  readonly sampleRate: number;
  readonly channels: readonly Float32Array[];
}

export interface MixdownRequest {
  readonly clips: readonly MixdownClip[];
  readonly sources: ReadonlyMap<string, MixdownSource>;
  readonly fps: number;
  readonly frameCount: number;
  /** Output rate. The encoders in this build are configured for 48 kHz. */
  readonly sampleRate: number;
  readonly channels: number;
}

export interface MixdownResult {
  /** Interleaved float samples, `frames * channels` long. */
  readonly samples: Float32Array;
  readonly frames: number;
  readonly peak: number;
  /** Clips skipped entirely, with a reason — a silent export must be explainable. */
  readonly skipped: readonly { readonly assetId: string; readonly reason: string }[];
}

/**
 * Linear-interpolating resampling of one channel.
 *
 * This was nearest-neighbour, with a comment arguing that "unfiltered linear is not obviously better
 * than nearest". **That argument was wrong**, and it was the kind of wrong that sounds prudent:
 * nearest-neighbour is a zero-order hold, so it introduces up to half a sample of timing error on
 * *every* output sample regardless of rate ratio, and that error is audible as a grainy, slightly
 * metallic quality on anything with tonal content — not just at extreme ratios. Linear interpolation
 * bounds the error at a quarter of a sample and costs one multiply-add.
 *
 * What the old comment was right about is the *ceiling*: linear interpolation is not a proper
 * band-limited resampler. Passing 44.1 kHz → 48 kHz through it leaves some imaging above the source
 * Nyquist. Fixing that needs a windowed-sinc kernel with a decimation filter, which is a mastering
 * concern and not what this function is for — it produces an export preview. So the honest statement
 * is "linear, not band-limited", which is a smaller limitation than "nearest", and one this code now
 * states instead of arguing for the worse option.
 *
 * If a future change needs true band-limited resampling, replace this function; do not widen it.
 */
function sampleChannel(channel: Float32Array, sourceRate: number, targetRate: number, targetIndex: number): number {
  if (sourceRate === targetRate) return channel[targetIndex] ?? 0;
  if (targetRate <= 0 || sourceRate <= 0) return 0;

  /* Position in the source, in samples. `ratio` is source-samples per target-sample. */
  const position = (targetIndex * sourceRate) / targetRate;
  const lower = Math.floor(position);
  const frac = position - lower;

  /**
   * The neighbour on each side, clamped to silence outside the buffer.
   *
   * Clamping to *silence* rather than to the edge sample is deliberate: holding the last sample
   * forever adds a DC tail, which is the same reasoning the previous implementation used and it was
   * correct. The final sample before the end therefore fades toward zero rather than stepping.
   */
  const a = lower >= 0 && lower < channel.length ? (channel[lower] ?? 0) : 0;
  const b = lower + 1 >= 0 && lower + 1 < channel.length ? (channel[lower + 1] ?? 0) : 0;
  return a + (b - a) * frac;
}

export function mixdown(request: MixdownRequest): MixdownResult {
  const { clips, sources, fps, frameCount, sampleRate } = request;
  const channels = Math.max(1, Math.floor(request.channels));
  const frames = Math.max(0, Math.round((frameCount / Math.max(fps, Number.EPSILON)) * sampleRate));
  const samples = new Float32Array(frames * channels);
  const skipped: { assetId: string; reason: string }[] = [];

  if (frames === 0) {
    return { samples, frames: 0, peak: 0, skipped };
  }

  for (const clip of clips) {
    if (clip.muted) {
      /**
       * A muted clip contributes nothing, and says so. The alternative — mixing it and relying on
       * `gain` — would make "muted" and "gain 0" two different things in the file, which is the kind
       * of ambiguity that shows up later as "the export has a track that is silent".
       */
      skipped.push({ assetId: clip.assetId, reason: 'the clip is muted, so it contributes no samples' });
      continue;
    }
    const source = sources.get(clip.assetId);
    if (!source || source.channels.length === 0) {
      skipped.push({ assetId: clip.assetId, reason: 'the clip is placed but its audio could not be decoded' });
      continue;
    }

    /**
     * The clip's first sample lands on `startFrame`, converted at the composition's own rate — the
     * same conversion the timeline uses to place it. Doing this in seconds via the target rate would
     * shift every clip by a frame or two, which is exactly the lip-sync drift that is hardest to
     * attribute to anything.
     */
    const startSample = Math.round((clip.startFrame / Math.max(fps, Number.EPSILON)) * sampleRate);
    const clipFrames = source.channels[0]?.length ?? 0;
    const clipOutFrames = Math.round((clipFrames / source.sampleRate) * sampleRate);
    const fromSample = clip.fromFrame === undefined ? 0 : Math.max(0, Math.round((clip.fromFrame / Math.max(fps, Number.EPSILON)) * sampleRate));
    const toSample = clip.toFrame === undefined ? frames : Math.min(frames, Math.round((clip.toFrame / Math.max(fps, Number.EPSILON)) * sampleRate));

    for (let i = 0; i < clipOutFrames; i += 1) {
      const outFrame = startSample + i;
      if (outFrame < fromSample) continue;
      if (outFrame >= toSample) break;
      for (let c = 0; c < channels; c += 1) {
        const channel = source.channels[Math.min(c, source.channels.length - 1)];
        if (!channel) continue;
        /**
         * Monotonic sources feed every output channel rather than leaving the right channel silent.
         * A mono file exported as a left-only stereo track sounds like a bug to everyone who plays
         * it, and it is not what the preview does either.
         */
        samples[outFrame * channels + c]! += sampleChannel(channel, source.sampleRate, sampleRate, i) * clip.gain;
      }
    }
  }

  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const magnitude = Math.abs(samples[i] ?? 0);
    if (magnitude > peak) peak = magnitude;
  }
  return { samples, frames, peak, skipped };
}
