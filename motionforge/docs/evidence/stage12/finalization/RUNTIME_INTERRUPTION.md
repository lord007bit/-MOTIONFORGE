# Interrupted long run

The background full run ended without a test-runner summary after 33 pass lines. Its process handle subsequently returned not_found; the generated dist directory, browser binary cache and dependency installation were absent. A surviving preview process served 404 because its dist files were gone. No OOM events were recorded in the subsequently inspected /sys/fs/cgroup/user/memory.events (all zero). The precise cause of the interruption is not established. This is NOT a full-suite pass and NOT a proven product regression.

The first replacement batch could not launch Chromium at all because its executable was absent. Its log is kept as e2e-batch1-browser-missing.log. Tool installation was restored using the pinned pnpm lock and pinned Playwright version. One unpinned npx invocation attempted Vitest 4.1.12 and failed import resolution; sink-red.log records that tooling failure, not a regression proof. sink-red-valid.log is the actual observed regression under pinned Vitest 2.1.8.

Test-server commands now use corepack pnpm exec rather than npx, preventing automatic fallback to a different package version. Complete coverage is collected in explicit, freshly rebuilt batches; inventories and per-batch results are retained. Do not count interrupted or browser-launch-failed runs toward acceptance.
