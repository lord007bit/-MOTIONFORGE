# Canonical project numbering

**Active work uses Stage numbers only.** Correction Stage numbers form a separate, explicitly prefixed audit namespace. There is not a one-to-one correspondence between historical Wave and Stage numbering.

| Canonical Stage | Scope | Canonical report |
|---|---|---|
| 1 | Project foundation and persistence | STAGE_1_REPORT.md |
| 2 | Composition / GPU preview foundation | STAGE_2_REPORT.md; closure and remediation supplements |
| 3 | Animation, timeline, curves and coordination | STAGE_3_REPORT.md |
| 4 | Composition, blends, masks and effects | STAGE_4_REPORT.md |
| 5 | Projects, portability and recovery | STAGE_5_REPORT.md |
| 6 | Executable node graphs | STAGE_6_REPORT.md |
| 7 | Typography | STAGE_7_REPORT.md |
| 8 | Simulation/particles | STAGE_8_SIMULATION.md |
| 9 | Audio | STAGE_9_AUDIO.md |
| 10 | 3D universe | STAGE_10_3D_UNIVERSE.md |
| 11 | Export engine | STAGE_11_EXPORT_ENGINE.md |
| 12 | Current production hardening | ../stage12/STAGE12_IMPLEMENTATION_REPORT.md; continuation report |
| Stage 13 | Independent final audit, not yet authorised/started | No completion report exists |

`REPORT_INDEX.json` is the machine-checked directory of historical reports. Top-level legacy report names are forwarding files; canonical content lives here. Stage 12 has a dedicated live-work directory, not an alternative location for Stage 1–11 reports.

## Legacy Wave references

- **Wave 0** means the proposal's P1–P9 feasibility probes, not “Stage 0 implemented.” Probes were scheduled against their earliest dependent feature stages; `../architecture/ARCHITECTURE_REVIEW_FLAGS.md` documents the provisional assignments.
- The historical **Wave 12** fallback reference in the Stage 2 report is superseded by ADR-0009 (WebGPU required, no fallback). It is not an instruction to add WebGL2 during current Stage 12.
- Other Wave labels remain **unmapped** where the original authoritative wave plan is unavailable in this repository. No numerical equivalence is invented. They are retired references, not active work identifiers.
- **Correction Stage 1–3** are audit/correction passes, not feature Stage 1–3. U-2–U-5 carry the owner-approved ADR-0008 definitions.
- The owner has authorised post-Stage-12 video/GPU-particle and other feature work. That work does not automatically become Stage 13; the independent audit remains separately gated.
