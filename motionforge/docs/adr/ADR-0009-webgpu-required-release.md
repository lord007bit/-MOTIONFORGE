# ADR-0009 — WebGPU required; no production rendering fallback

Status: **Accepted by owner, 2026-11-04**.

Source: owner explicitly approved “requiring WebGPU with no rendering fallback for this release”. This resolves D-1 / the production-backend aspect of Flag F. The conflicting WebGL2 completion text in the submitted Stage 12 prompt is superseded only where necessary; original, reconciled prompt and exact diff are retained under `docs/stage12`.

## Decision

- Rendering requires a usable WebGPU adapter/device, supported attachment formats, workers and OffscreenCanvas in a secure context. API presence alone is not proof of usability.
- No WebGL2 or CPU rendering fallback is selected or shipped. Retain access to project management, local persistence and project packaging when rendering cannot run; those are not rendering fallbacks.
- Missing/failed capability must state why and explain that rendering/media export is unavailable, without pretending the rest of the editor is a working renderer.
- `render-ref` stays independent of `@mf/gpu` and is an oracle for a declared subset, not a full-fidelity production renderer. `render-soft` remains test-only/not shipped.
- Browser evidence currently establishes Chromium software-WebGPU correctness, not universal browser support or hardware performance. Support claims remain capability- and evidence-based.

## Preserved decisions

Flag E remains E-a: one authoritative selection slice with derived views (owner reconfirmed in the Stage 12 prompt). ADR-0005 retains two documented GPU devices under one owner; do not reopen consolidation. ADR-0007 retains CPU particles; no GPU parity tolerance or snapshots change. ADR-0008's agreed correction scope remains closed. No new feature, video layer, modifier stack or Stage 13 work is authorized by this decision.

## Implementation acceptance

Capability reporting and the user-visible unavailable state must agree with this policy; encoding support alone must not imply a usable renderer. No backend switch is offered. Production dependency boundaries must exclude both test renderers. Device/worker lifecycle tests remain required; injected fault tests must not be described as real driver resets. Stage 12 is not complete until its reconciled nine gates are verified.
