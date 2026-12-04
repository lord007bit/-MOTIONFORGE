# MotionForge

A browser-based motion graphics, compositing and 3D environment, built on WebGPU (Chromium desktop).

| Where | What |
|---|---|
| [`motionforge/`](motionforge/) | The application: a pnpm monorepo (React app plus 19 packages). Start with [`motionforge/README.md`](motionforge/README.md). |
| [`MotionForge - Audit and Renovation Plan.md`](MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) | **The authoritative renovation plan** (audit findings, decisions, stages R1–R8, acceptance criteria). |
| [`motionforge/docs/renovation/`](motionforge/docs/renovation/) | Per-stage renovation reports and baselines (R1 onwards). |
| [`motionforge/docs/archive/root-history/`](motionforge/docs/archive/root-history/) | Historical root-level documents (including the original Phase-0 brief that used to be this file), cited logs and screenshots. |

## Quick start

```bash
cd motionforge
corepack pnpm install --frozen-lockfile
corepack pnpm run dev        # http://localhost:5173
corepack pnpm run verify     # typecheck, unit/integration tests, layer lint, build
```

Requirements: Node 20 (see `motionforge/.nvmrc`), corepack, and a Chromium-based browser with WebGPU.
Step-by-step setup from GitHub to a running app, and running the performance harness on a real GPU:
[`motionforge/docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md`](motionforge/docs/SETUP_AND_GPU_PERFORMANCE_GUIDE.md).
Licence status and choices: [`motionforge/docs/LICENSE_GUIDE.md`](motionforge/docs/LICENSE_GUIDE.md).
