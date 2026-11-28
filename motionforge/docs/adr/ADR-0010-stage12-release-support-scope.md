# ADR-0010 — Release scope and tested browser policy

Accepted 2026-11-04 during Stage 12 finalization.

## Owner input

The owner explicitly chose **Chromium-only tested support**, without waiving accessibility or known defects. For video-layer scope the owner delegated selection: “Choose and do the best option accordingly.”

## Delegated choice

Defer video-layer import/editing for this release. This respects the established Stage 12 boundary against adding product features and avoids claiming that a schema discriminator implements decoding, seeking, audio synchronization or frame evaluation. Video **export** remains supported where browser codec probes succeed. S-6 is absent in implementation and deferred by release decision, not implemented or fixed. Implementing it later requires a decode/seek/cache architecture decision, authored controls, deterministic frame tests, round trips and supported browser/device verification.

Desktop Chromium with usable WebGPU is the supported browser family. Evidence is limited to the exact Chromium/software-WebGPU environment reported in Stage 12. Other browsers, mobile-product usability, physical-driver recovery and hardware performance are not certified. Capability checks remain fail-closed rather than user-agent blocking; untested browsers may work but are not promised support.

This decision changes no pixel tolerances, particle snapshots, lifecycle requirements, accessibility criteria or Stage 12 defect gates. Stage 13 remains mandatory and is not authorized to start by this ADR.

## Additional owner approval — retained-export memory

Owner explicitly approved a **128 MiB retained encoded-file cap** during this turn. The new job fails with instructions to save/clear finished jobs when the cap is exceeded. Existing retained files are not silently discarded. This cap excludes encoder temporaries, decoder surfaces, GPU allocations and download Blob copies; it is not a process-memory ceiling. OPFS streaming remains unimplemented. Sink failures must propagate as `io-failed`, never success without delivered bytes.
