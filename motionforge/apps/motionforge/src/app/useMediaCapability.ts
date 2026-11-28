/**
 * Media capability, probed once and described in the user's terms.
 *
 * The probe is asynchronous (`VideoDecoder.isConfigSupported` returns a promise), so
 * the first render shows "checking" rather than guessing. A capability panel that
 * says "unsupported" before the answer arrives is worse than one that says nothing.
 */
import { useEffect, useState } from 'react';
import { probeVideoCapability } from '@mf/project-store';

export interface MediaCapability {
  readonly checking: boolean;
  /** One sentence for the media panel: what this browser can and cannot import. */
  readonly summary: string;
}

export function useMediaCapability(): MediaCapability {
  const [state, setState] = useState<MediaCapability>({ checking: true, summary: 'Checking video support…' });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const capability = await probeVideoCapability();
      if (cancelled) return;
      if (!capability.webCodecs) {
        setState({
          checking: false,
          summary:
            'Video: this browser has no WebCodecs decoder, so video cannot be imported. Still images import normally.',
        });
        return;
      }
      const supported = capability.codecs.filter((codec) => codec.supported).map((codec) => codec.label);
      setState({
        checking: false,
        summary:
          supported.length === 0
            ? 'Video: WebCodecs is present but no testable codec is supported here. Still images import normally.'
            : `Video: ${supported.join(', ')} can be read for duration and dimensions. Frame extraction is not part of this build.`,
      });
    })();
    return () => { cancelled = true; };
  }, []);

  return state;
}
