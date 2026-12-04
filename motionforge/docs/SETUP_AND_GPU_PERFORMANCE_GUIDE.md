# Setup and GPU performance guide

This guide has two parts:

- **Part A** covers getting MotionForge from GitHub, installing it and opening it in your browser. It
  is written for someone who has never built a JavaScript project before.
- **Part B** covers running the profiling harness on a **real graphics card**. This is owner item
  **D11** in the renovation plan (§15).

Every command was checked against this repository: `package.json`, `.nvmrc`,
`apps/motionforge/vite.config.ts`, `playwright.perf.config.ts`, `tests/perf-browser/profile.spec.ts`
and `tools/perf/`. Browser support facts are as of November 2026 and are sourced at the end
(["Sources"](#sources)).

**Contents**

- [Part A: from GitHub to a running app](#part-a-from-github-to-a-running-app)
  - [A1. What you need](#a1-what-you-need)
  - [A2. Install the tools](#a2-install-the-tools)
  - [A3. Download MotionForge](#a3-download-motionforge)
  - [A4. Install the dependencies](#a4-install-the-dependencies)
  - [A5. Launch it](#a5-launch-it)
  - [A6. First launch: checking WebGPU](#a6-first-launch-checking-webgpu)
  - [A7. Where your projects are saved](#a7-where-your-projects-are-saved)
  - [A8. Updating, checking, stopping](#a8-updating-checking-stopping)
- [Part B: performance on a hardware GPU (D11)](#part-b-performance-on-a-hardware-gpu-d11)
  - [B1. What the harness measures](#b1-what-the-harness-measures)
  - [B2. Prepare the machine](#b2-prepare-the-machine)
  - [B3. Run it](#b3-run-it)
  - [B4. Read the result](#b4-read-the-result)
  - [B5. Record it (closing D11)](#b5-record-it-closing-d11)
  - [B6. Options reference](#b6-options-reference)
- [Troubleshooting](#troubleshooting)
- [Sources](#sources)

---

## Part A: from GitHub to a running app

### A1. What you need

| Item | Requirement | Why |
|---|---|---|
| Computer | Windows 10/11, macOS or Linux desktop | MotionForge is a desktop web app. Mobile is not supported (plan §13). |
| Browser | **Google Chrome or Microsoft Edge**, current release, with WebGPU working | All rendering uses WebGPU and there is no fallback renderer. Firefox and Safari are not supported in this release (ADR-0009/0010, plan §13). |
| Graphics | A GPU and driver the browser accepts for WebGPU (see the table below) | Without a WebGPU adapter the viewport shows "GPU unavailable" and nothing draws. |
| Git | Any recent version | To download (clone) the code. You can use a ZIP download instead (A3). |
| Node.js | **Version 20** (`motionforge/.nvmrc`; CI uses the same) | Builds and serves the app. |
| pnpm | **9.15.9**, provided by Corepack (`packageManager` in `package.json`) | Installs the exact dependency versions in `pnpm-lock.yaml`. You do not install pnpm yourself. |
| Disk and network | About 1 GB free; internet for the first install | Dependencies, plus about 150 MB more for Playwright's browser in Part B. |

**Where Chrome and Edge turn WebGPU on by default** (November 2026):

| System | WebGPU on by default |
|---|---|
| Windows, macOS, ChromeOS | Since Chrome 113 (2023), on supported GPUs and drivers |
| Linux, Intel Gen12+ graphics (Mesa 22.0+) | Since Chrome 144 (January 2026) |
| Linux, NVIDIA with driver 535.183.01+, Wayland session | Since Chrome 147 (April 2026) |
| Linux, anything else (AMD, older Intel, NVIDIA on X11) | **Not by default.** A flag can enable it as a test; see [Troubleshooting](#troubleshooting) |
| Windows on ARM | Behind the `--enable-unsafe-webgpu` flag |

Edge is built on Chromium and usually follows Chrome's support. If unsure, check `edge://gpu`.

**About Node 20.** Node 20 reached end of life upstream on 30 April 2026. It is still the
version this project pins and tests on CI, so it is the version to use. The unit suite also passed
on Node 22 in R1 (`docs/renovation/R1_BASELINE.md`), but newer versions are not tested here.
Node 25 and later no longer include Corepack. If you use one of those anyway, first run
`npm install --global corepack`.

### A2. Install the tools

You install three things: **Git**, **Node 20** and (later, in Part B only) a browser for Playwright.
Corepack comes with Node 20.

#### Windows

Open **PowerShell** from the Start menu. The `winget` package manager ships with Windows 10 and 11.

```powershell
winget install --id Git.Git -e
winget install --id CoreyButler.NVMforWindows -e
```

Close PowerShell and open it again **as Administrator**, which nvm-windows needs to switch versions:

```powershell
nvm install 20
nvm use 20
node --version        # should print v20.x.x
```

Alternatively, install Node 20 directly from <https://nodejs.org> ("Previous releases" → v20 →
Windows Installer `.msi`) and skip nvm.

#### macOS

Install Apple's command-line tools, which include Git:

```bash
xcode-select --install
```

Install **nvm** (Node Version Manager) by following <https://github.com/nvm-sh/nvm#installing-and-updating>,
then open a new Terminal window:

```bash
nvm install 20
nvm use 20
node --version        # v20.x.x
```

If you use Homebrew, `brew install node@20` works too. Follow the `PATH` hint it prints.

#### Linux (Debian or Ubuntu; other distributions are similar)

```bash
sudo apt update
sudo apt install -y git curl
# Install nvm by following https://github.com/nvm-sh/nvm#installing-and-updating, then open a new terminal:
nvm install 20
nvm use 20
node --version        # v20.x.x
```

#### Check

```bash
git --version
node --version        # v20.x.x
corepack --version    # any version; it comes with Node 20
```

### A3. Download MotionForge

The repository is public: <https://github.com/lord007bit/-MOTIONFORGE>.

**The repository name starts with a hyphen (`-MOTIONFORGE`).** Most shells read a leading `-` as
an option. For example, `cd -MOTIONFORGE` fails, and `cd -` means "go back to the previous folder".
The easiest way around this is to give the folder a different name when you clone.

#### Option 1: Git (recommended, because updating is one command)

```bash
cd ~                      # or any folder you keep projects in, e.g.  cd $HOME\Projects  on Windows
git clone https://github.com/lord007bit/-MOTIONFORGE.git motionforge-repo
cd motionforge-repo
```

**Which branch?** `main` is the default. Until the renovation pull request (#7) is merged, the
newest code is on the working branch. To run that code:

```bash
git fetch origin
git switch arena/97d7295c-motionforge
```

After PR #7 is merged, stay on `main`. If the owner tags the release candidate (D13), you can
use it with `git switch --detach v1.0.0-rc.1`.

#### Option 2: ZIP download (no Git)

1. On the GitHub page, choose the branch from the branch menu (top left of the file list).
2. Select **Code** → **Download ZIP**.
3. Unzip it. On Windows, right-click → **Extract All**. Then rename the extracted folder to
   something without a leading hyphen, for example `motionforge-repo`.

A ZIP copy cannot be updated with `git pull`. You download it again instead.

#### What you downloaded

```text
motionforge-repo/
├── README.md                                  overview
├── MotionForge - Audit and Renovation Plan.md the renovation plan
└── motionforge/                               ← the application; every command below runs here
    ├── package.json, pnpm-lock.yaml, .nvmrc
    ├── apps/motionforge/                      the React app (Vite)
    ├── packages/                              engine, renderer, document model, …
    ├── tests/                                 unit, end-to-end, GPU and performance tests
    └── docs/                                  user guide, architecture, this guide
```

### A4. Install the dependencies

```bash
cd motionforge                 # the application folder inside the repository
nvm use                        # reads .nvmrc → Node 20 (skip if you installed Node 20 without nvm)
corepack enable                # once per machine; makes `pnpm` available. Windows: run as Administrator
corepack pnpm install --frozen-lockfile
```

- `--frozen-lockfile` installs exactly the versions in `pnpm-lock.yaml`. If the lockfile and
  `package.json` disagree, it stops instead of quietly upgrading anything. This is what CI does.
- The first time, Corepack may ask to download pnpm 9.15.9. Answer `Y`. To skip the question,
  set `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`.
- If `corepack enable` fails with a permissions error (EPERM or EACCES), you can skip it. Typing
  `corepack pnpm …` as shown throughout this guide works without it.

### A5. Launch it

There are two ways to run it. Both are run from `motionforge/`.

#### Development server (fast start, reloads as you edit code)

```bash
corepack pnpm run dev
```

Vite prints a `Local:` address. Open **<http://localhost:5173>** in Chrome or Edge. If port 5173 is
busy, Vite takes the next free port and prints it.

#### Production build (what users get; faster in the browser)

```bash
corepack pnpm run build        # writes apps/motionforge/dist/
corepack pnpm run preview      # serves that build
```

Open **<http://localhost:4173>**.

**About your network.** Both servers listen on all network interfaces (`host: '0.0.0.0'` in
`vite.config.ts`, because the project's cloud preview needs it). That means other devices on the
same network can open the app at your computer's address. On a network you do not trust, stop
the server when you are not using it, or add `--host 127.0.0.1` to the command, for example
`corepack pnpm run preview --host 127.0.0.1`.

### A6. First launch: checking WebGPU

1. In the browser, open `chrome://gpu` (or `edge://gpu`). Under *Graphics Feature Status* the
   **WebGPU** line should read **Hardware accelerated**.
   - **Software only, hardware acceleration unavailable**: update the graphics driver.
   - **Disabled**: see [Troubleshooting](#troubleshooting).
2. Open the app. The workspace appears with a new project, and the viewport draws the composition.
3. If the viewport says **"GPU unavailable"**, it also gives the reason. Rendering needs WebGPU,
   and there is no fallback. Editing and packaging projects still work.

From here, [`USER_GUIDE.md`](USER_GUIDE.md) explains the workspace and walks through a first
composition. **Help → Keyboard shortcuts** (`Shift+?`) lists every shortcut.

### A7. Where your projects are saved

- Projects are saved **in the browser** (IndexedDB), separately for each address. So
  `localhost:5173` (dev) and `localhost:4173` (preview) have **separate** project lists, and so do
  Chrome and Edge.
- Clearing the browser's site data deletes the projects saved for that address.
- To move a project between addresses, browsers or computers, write a file: **Project** (tool
  rail) → **Package project…** writes a portable `.mfproj`. Use **Import a project file…** in the
  same panel to open it.

### A8. Updating, checking, stopping

```bash
# update (Git download only)
cd motionforge-repo
git pull
cd motionforge
corepack pnpm install --frozen-lockfile    # always re-run after pulling: dependencies may have changed

# optional: the checks CI runs (types, unit and integration tests, layer rules, build)
corepack pnpm run verify
```

To stop a running server, press **Ctrl+C** in its terminal.

---

## Part B: performance on a hardware GPU (D11)

Every performance number recorded so far was measured with **SwiftShader**. SwiftShader is
Chromium's software (CPU) imitation of a GPU, and it runs on CI machines that have no graphics
card. Those numbers guard against regressions, but they say nothing about how fast MotionForge is on
a real GPU. Plan §11.3 asks for at least one hardware-adapter measurement, and D11 asks the
owner to make it. This part shows how.

### B1. What the harness measures

`corepack pnpm run perf:profile` runs three steps. Output goes to `test-results/perf/`, which git
ignores:

1. **CPU stage** (Vitest, in Node, no GPU). Builds the eight reference scenes from
   `tests/perf/scenes.ts`: `a-solids-shapes`, `b-text`, `c-graph`, `c2-graph-animated`,
   `d-particles`, `e-3d-shadows`, `f-mixed` and `g-effects-mattes`. It times graph execution,
   evaluation and compilation.
2. **Browser stage** (Playwright, the GPU part). Builds the app in production mode, serves it on
   `127.0.0.1:4175` and opens each scene with profiling switched on (`?mfprofile=1`). It waits for
   frame 0, then steps the playhead 30 frames with the keyboard and waits until each frame is drawn.
   It records each phase (evaluate, compile, graph, 3D render, worker round-trip), the latency of
   each step, peak JS heap, idle 3D-viewport behaviour and the **WebGPU adapter**.
3. **Summary.** `tools/perf/summarise.mjs` writes `test-results/perf/summary.json` and prints a
   Markdown table: median / p95 in milliseconds for each scene and phase, preceded by the CPU and
   adapter.

Playwright starts its own browser with a temporary profile. Your normal Chrome profile,
bookmarks and projects are not touched.

**Hardware mode** (`perf:profile:hardware`, added for D11) changes three things:

- It removes the SwiftShader switches (`--use-vulkan=swiftshader`, `--use-angle=swiftshader`) and
  launches Chromium with `--enable-unsafe-webgpu`. On Linux it also adds Vulkan, which is Chromium's
  WebGPU backend there. On a system Chrome already supports, the flag changes nothing.
- It can use your installed Chrome or Edge instead of Playwright's Chromium, and it can show the
  window.
- It **fails if WebGPU hands the page a software or missing adapter.** A run that quietly falls
  back to SwiftShader therefore cannot be recorded as a hardware figure.

### B2. Prepare the machine

1. Complete Part A up to A4, and check that `chrome://gpu` shows **WebGPU: Hardware accelerated**
   in the browser you will use.
2. Install Playwright's browser once. You need it only if you run without `--chrome` or
   `--edge`, but it does no harm to have it:

   ```bash
   cd motionforge
   corepack pnpm exec playwright install chromium
   ```

   On Linux, if Chromium complains about missing system libraries, run
   `sudo env "PATH=$PATH" corepack pnpm exec playwright install-deps chromium` (Debian/Ubuntu).
3. For numbers you can compare between runs:
   - **Laptops: plug in the charger.** On battery, Chrome may choose the integrated GPU and the
     operating system may throttle.
   - **Laptops with two GPUs:** decide which one you are measuring.
     - On Windows: **Settings → System → Display → Graphics**, add Chrome or Edge, and choose
       **High performance**.
     - On Linux with NVIDIA PRIME: use your distribution's "run on discrete GPU" option.
   - Close heavy programs: games, video calls, other browsers with many tabs, and running builds.
   - Do not use the computer during the run. The browser stage presses keys in its own window, and
     covering or minimising that window can slow headed runs.
   - Keep port **4175** free. The harness starts its own server there and stops if the port is taken.

### B3. Run it

From `motionforge/`. The recommended command uses your **installed Chrome** with a **visible
window**. That is the configuration closest to a real user, and the most reliable way to get the
hardware adapter:

```bash
corepack pnpm run perf:profile:hardware -- --chrome --headed
```

Variants:

```bash
corepack pnpm run perf:profile:hardware -- --edge --headed   # installed Microsoft Edge
corepack pnpm run perf:profile:hardware -- --chrome          # installed Chrome, no window
corepack pnpm run perf:profile:hardware                      # Playwright's Chromium (131), no window
```

The command works the same in bash, PowerShell and cmd. `tools/perf/run-hardware.mjs` sets the
environment variables for you.

**Timing.** No hardware run has been timed yet, so treat this as a rough guide. The run has
three parts: the CPU stage, a production build, and the browser stage, which scrubs 30 frames in
each of the eight scenes. On a desktop with a GPU, expect minutes rather than hours. The
SwiftShader runs on a 2-vCPU sandbox took much longer, because 3D
frames cost 1.5–3.6 s there (`PROFILING.md`). Each scene has a 10-minute ceiling.

**Run it twice.** Plan §11.5 judges regressions over **two consecutive runs**, and one run on a
desktop can be disturbed by background work. Copy `test-results/perf/summary.json` to a safe place
between runs, because the second run overwrites it:

```bash
cp test-results/perf/summary.json ~/motionforge-hw-run1.json      # PowerShell: Copy-Item … $HOME\motionforge-hw-run1.json
corepack pnpm run perf:profile:hardware -- --chrome --headed
cp test-results/perf/summary.json ~/motionforge-hw-run2.json
```

### B4. Read the result

At the end the summary step prints something like this (the numbers are illustrative):

```text
Values are median / p95 in ms.
CPU: AMD Ryzen 7 7840HS … (node v20.x.x)
Adapter: {"vendor":"nvidia","architecture":"ada-lovelace","device":"","description":""}

| Scene | CPU graph | CPU evaluate | CPU compile | Browser graph | Browser graph (cold, open) | Browser evaluate | Browser compile | Browser 3D | Worker round-trip | Scrub step |
|---|---|---|---|---|---|---|---|---|---|---|
| a-solids-shapes | — | 0.4 / 0.9 | 1.1 / 2.0 | — | — | … | … | — | … | … |
…
```

1. **Check the `Adapter:` line first.** It must name your GPU's vendor (for example `nvidia`, `amd`,
   `intel` or `apple`). If it says `google` or mentions `swiftshader`, the run was software rendering.
   Hardware mode stops with an error in that case, so a run that finished in hardware mode has
   already passed this check. Browsers deliberately keep `device` and `description` empty or vague
   for privacy, so write down the GPU model yourself (B5).
2. **Columns:**
   - *CPU …* columns come from Node, with no browser involved.
   - *Browser evaluate / compile* is main-thread work for each frame.
   - *Browser 3D* is the 3D render.
   - *Browser graph* is node-graph execution on the GPU.
   - *Scrub step* is the time from key press until the canvas reports that frame drawn. It includes
     Playwright's own overhead, so it is an upper bound.
   - "—" means the phase does not occur in that scene. For example, scene (a) has no 3D layer.
3. **Compare with the budgets** (plan §11.5; set on SwiftShader, so hardware should beat them
   easily):
   - Scrub step p95 ≤ 150 ms for 2D scenes (a)–(d).
   - Evaluate and compile, each p95 ≤ 16 ms.
4. **Per-scene details** are in `test-results/perf/browser/<scene>.json`. These include the user
   agent (browser version), warm-up samples, peak heap, console errors and, for 3D scenes, how many
   frames the idle 3D viewport drew. That number should be 0.

### B5. Record it (closing D11)

1. Gather the machine details. The browser does not report all of them:

   | Field | Where to find it |
   |---|---|
   | GPU model | Windows: Task Manager → Performance → GPU. macOS: Apple menu → About This Mac. Linux: `lspci \| grep -i vga` |
   | Driver version | `chrome://gpu` → *Driver Information* |
   | Browser and version | `chrome://version` (also in `browser/<scene>.json` → `environment.userAgent`) |
   | Operating system, CPU, RAM | system settings (the CPU is also on the summary's `CPU:` line) |
   | Power | on charger or on battery |

2. In [`renovation/PERFORMANCE_REPORT.md`](renovation/PERFORMANCE_REPORT.md), under **"Owner item D11:
   a hardware adapter"**, add a heading naming the GPU, for example
   `### NVIDIA GeForce RTX 4060 Laptop, driver 566.36, Chrome 150, Windows 11`. Under it, paste the
   table from both runs and the details above.
3. Optionally, keep the raw files for later comparison. Create
   `docs/evidence/renovation/d11-hardware/` and copy both `summary.json` files into it as
   `run1.json` and `run2.json`.
4. **Set hardware targets** from the numbers (plan §11.5: targets are set "when a hardware adapter is
   measured"). A common approach is about 1.25 × the slower run's p95 for each phase, matching the
   plan's 25 % regression threshold. Record them in the same section and in
   [`renovation/PROFILING.md`](renovation/PROFILING.md) next to the SwiftShader budgets.
5. Mark D11 resolved in plan §15.

### B6. Options reference

| Option | Effect |
|---|---|
| `perf:profile:hardware -- --chrome` | Uses the installed Google Chrome (`MF_PERF_CHANNEL=chrome`) |
| `perf:profile:hardware -- --edge` | Uses the installed Microsoft Edge (`MF_PERF_CHANNEL=msedge`) |
| `perf:profile:hardware -- --headed` | Shows the browser window (`MF_PERF_HEADED=1`) |
| `MF_PERF_ADAPTER=hardware` | What `perf:profile:hardware` sets: no SwiftShader flags, and a software adapter fails the run |
| `MF_PERF_SCRUB_FRAMES=60` | Scrub more frames per scene (default 30), for steadier p95 values |
| `MF_PERF_ITERATIONS=10` | More passes in the CPU stage (default 5) |
| `corepack pnpm run perf:profile` | The default SwiftShader run, the one CI-style environments use |

Environment variables are set like this:

- bash or zsh: `MF_PERF_SCRUB_FRAMES=60 corepack pnpm run perf:profile:hardware -- --chrome --headed`
- PowerShell: `$env:MF_PERF_SCRUB_FRAMES=60; corepack pnpm run perf:profile:hardware -- --chrome --headed`
- cmd: run `set MF_PERF_SCRUB_FRAMES=60` first, then `corepack pnpm run perf:profile:hardware -- --chrome --headed`

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `cd: -M: invalid option` or similar | The folder name starts with a hyphen. Use `cd ./-MOTIONFORGE`, or clone into another name (A3). |
| `nvm use` says "You need to run `nvm install`" in `motionforge/` | Run `nvm install`, which reads `.nvmrc` (20). Before R8 the file said `node 20`, which nvm could not read (BUG-72). Pull the latest code. |
| `corepack: command not found` | Your Node is 25 or later, or was installed without Corepack. Run `npm install --global corepack`, or switch to Node 20. |
| `ERR_PNPM_OUTDATED_LOCKFILE` / `frozen-lockfile` error | `package.json` was edited without updating the lockfile. Use the repository as committed (`git status` shows local edits). Do not drop `--frozen-lockfile`. |
| The viewport says "GPU unavailable" | `chrome://gpu` explains why. Check, in order: (1) `chrome://settings/system` → **Use graphics acceleration when available** is on; (2) the browser is up to date; (3) the graphics driver is up to date; (4) fully quit and reopen the browser, because Chrome stops offering WebGPU after repeated GPU-process crashes. |
| Linux: WebGPU "Disabled" or no adapter | Your GPU is outside Chrome's Linux allow-list (A1 table). As a **test only**, enable `chrome://flags/#enable-unsafe-webgpu` and `chrome://flags/#enable-vulkan`, then relaunch. The allow-list exists because other drivers are untested, so do not leave the flags on for everyday browsing. The hardware perf run already passes the equivalent switches to its own browser. |
| Hardware run fails: "MF_PERF_ADAPTER=hardware, but WebGPU gave this page … a software or missing adapter" | The browser fell back to software or found no GPU. Add `--headed` (some drivers give no adapter to a browser without a window), try `--chrome` (Playwright's bundled Chromium 131 predates Chrome's Linux WebGPU support), check `chrome://gpu` in that same browser, and on dual-GPU laptops set it to High performance (B2). |
| `Executable doesn't exist at …ms-playwright…` | Run `corepack pnpm exec playwright install chromium`. |
| `--chrome` says Chrome is not found | Install Google Chrome stable from <https://www.google.com/chrome/> in its default location, or use `--edge` or no channel option. |
| `http://127.0.0.1:4175 is already used` | Another server, or an earlier run that did not exit, holds the port. Close it (Linux/macOS: `lsof -i :4175`; Windows: `netstat -ano \| findstr 4175`, then end that PID). |
| Very slow, or numbers vary a lot between runs | Background load, battery power or the integrated GPU (B2). Run twice and compare medians, not single maxima. |
| Projects disappeared after switching between `dev` and `preview` | They are stored per address (A7). Package them with **Package project…** to move them. |

---

## Sources

Browser support facts, checked November 2026:

- Chrome for Developers, *What's New in WebGPU (Chrome 144)*: WebGPU rolling out on Linux,
  starting with Intel Gen12+. <https://developer.chrome.com/blog/new-in-webgpu-144>
- gpuweb implementation status, as summarised by Contrast 3D (September 2026): Chrome 113 on
  Windows/macOS/ChromeOS; Linux Intel Gen12+ since 144 and NVIDIA (Wayland, driver ≥ 535.183.01)
  since 147; Windows ARM64 behind `--enable-unsafe-webgpu`; Firefox 141 Windows and 147 Apple
  Silicon only. <https://www.contrast3d.com/blog/webgpu-tres-navegadores-plan-b/>
- BrowserGaming, *WebGPU not supported? How to enable it* (November 2026): `chrome://gpu` status
  lines, the graphics-acceleration setting, and the unsafe-WebGPU and Vulkan flags for Linux.
  <https://browsergaming.com/guides/webgpu-not-working/>

Repository facts: `motionforge/package.json` (scripts, `packageManager`, `engines`),
`motionforge/.nvmrc`, `apps/motionforge/vite.config.ts` (ports 5173 and 4173, `host: '0.0.0.0'`),
`playwright.perf.config.ts` (port 4175, the flag sets, channel and headed options),
`tests/perf-browser/profile.spec.ts` (adapter capture and the hardware guard),
`tools/perf/summarise.mjs` and `tools/perf/run-hardware.mjs`, and plan §11.
