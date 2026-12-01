> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# MOTIONFORGE — UPDATED STAGE 12 IMPLEMENTATION PROMPT
## Production Hardening, WebGL2 Completion & Release Readiness

Execute **Stage 12 only**, using the latest approved architecture, requirements ledger, Correction Stage 1 report, Correction Stage 2 report, Correction Stage 2 report, ADRs, defect register and current repository state as authoritative inputs.

The correction stages have already addressed requirements alignment and UI/UX reconstruction. Do not repeat that work unnecessarily. Verify their results and focus on the remaining Stage 12 responsibilities.

### 1. Preflight and decision reconciliation

Before implementation:

- Verify all correction stages are complete and their acceptance evidence is available.
- Reconcile the requirements ledger, ADRs and owner decisions with the actual implementation.
- Preserve the owner's existing approvals:
  - **Flag E:** E-a, one authoritative selection slice with derived per-surface views.
  - **Flag F:** `render-ref` is a full-fidelity test oracle independent of `@mf/gpu`; `render-soft` is test-only and must not ship as a production fallback.
- Production rendering tiers are WebGPU and WebGL2, with capability-based selection and explicitly disclosed limitations.
- Do not reopen already-approved decisions. Identify only genuinely unresolved decisions that block Stage 12.

If a prerequisite is missing or a material owner decision remains unresolved, report the exact blocker rather than silently choosing an interpretation.

### 2. WebGL2 production backend

Complete and integrate the WebGL2 backend as a genuine production rendering path.

- Implement capability detection and backend selection.
- Establish explicit feature-parity and feature-degradation rules between WebGPU and WebGL2.
- Ensure unsupported operations are reported clearly rather than silently ignored or rendered incorrectly.
- Verify rendering of the supported compositor operations, effects, masks, blend modes and scene outputs.
- Test backend switching, resource ownership, disposal, context loss and recovery.
- Keep `render-ref` independent and `render-soft` test-only.

Do not claim full feature parity unless verified through tests and evidence.

### 3. Rendering reliability and performance

Harden the complete rendering lifecycle:

- WebGPU device-loss handling and WebGL2 context-loss handling.
- Resource recreation, cleanup and recovery without stale GPU resources.
- Memory and resource budgets, including large projects and high-resolution frames.
- Render scheduling, cancellation and error propagation.
- Performance profiling with clearly identified hardware/software environments.
- Correctly classify hardware GPU measurements versus SwiftShader/software results.

Do not introduce arbitrary performance claims or thresholds. Use the approved project budgets and report any unmet targets.

### 4. Accessibility and workspace quality

Validate the corrected interface rather than redesigning it again.

- Verify applicable WCAG 2.2 AA requirements.
- Check keyboard navigation, focus visibility, accessible labels, contrast and interaction states.
- Run automated contrast and accessibility checks where supported.
- Verify the corrected docks, inspector, timeline, graph editor and viewport across the approved viewport sizes.
- Check clipping, overlap, overflow, focus order and responsive behaviour.
- Fix regressions introduced by the correction work.

Preserve the approved design system and existing creative workflows.

### 5. Full regression and integration verification

Run a complete regression across the actual implemented product:

- Project creation, loading and saving.
- Layer management and 2D composition.
- Keyframes, curves and deterministic frame evaluation.
- Node graph and supported effects.
- Typography and particle workflows.
- Audio playback, analysis and supported audio-reactive behaviour.
- 3D scene creation and 3D-to-2D composition.
- Export formats and workflows supported by the approved capability matrix.
- WebGPU and WebGL2 backend paths.
- Error handling, resource cleanup and recovery.

Use the requirements traceability ledger to verify that previously corrected defects have not returned. Do not mark unimplemented or unsupported requirements complete.

### 6. Documentation and evidence

Update the authoritative documentation to reflect the actual repository state:

- Architecture and backend documentation.
- Requirements traceability and implementation status.
- Browser and hardware capability matrix.
- Known limitations and unsupported features.
- Test results and environment details.
- Performance and memory measurements.
- Accessibility and responsive verification.
- Updated screenshots and visual evidence.

Remove stale figures and contradictory claims. Every reported result must correspond to a test or measurement actually performed.

### 7. Stage 12 acceptance gates

Stage 12 is complete only when:

1. WebGPU and WebGL2 production paths are integrated and verified within their declared capabilities.
2. `render-ref` remains an independent test oracle; `render-soft` is not shipped.
3. Device/context loss and resource lifecycle behaviour are tested to the extent supported by the environment.
4. No known critical rendering, data-integrity or export regression remains.
5. Applicable accessibility and responsive checks pass.
6. Functional quality and visual quality are scored separately, with evidence, and each reaches **at least 85/100**.
7. Required automated tests, type checks, dependency checks and production build pass.
8. Requirements and documentation accurately reflect implementation status.
9. No unresolved Stage 12 P0/P1 defect remains.

If a gate cannot be verified because of environment limitations, identify it explicitly. Do not substitute a simulated test for real verification or claim success without evidence.

### 8. Boundaries

- Do not begin Stage 13.
- Do not introduce new product features or expand the approved architecture.
- Do not rewrite stable subsystems without demonstrated necessity.
- Do not weaken acceptance criteria to obtain a passing result.
- Do not conceal unsupported functionality or environmental limitations.
- Keep all changes within approved Stage 12 scope.

### Final deliverables

Provide:
1. Stage 12 implementation report.
2. WebGPU/WebGL2 capability and parity matrix.
3. Device/context recovery and resource-lifecycle evidence.
4. Performance and memory report with environment details.
5. Accessibility and responsive verification report.
6. Full regression results.
7. Updated requirements ledger and documentation.
8. Functional and visual scorecards with evidence.
9. Remaining defects, limitations and Stage 13 handoff list.

**Completion rule:** Stage 12 must leave the product in a verified, production-hardened state ready for an independent Stage 13 final audit. Do not declare the project complete; Stage 13 remains mandatory.
