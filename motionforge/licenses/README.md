# Licence texts shipped with the build

Licence texts that MotionForge's production build must carry but that no installed package
provides as a file. `apps/motionforge/vite-plugins/licenceNotices.ts` copies them, with each shipped
package's own `LICENSE`, into `dist/licenses/`; the About dialog links to
`licenses/THIRD_PARTY_NOTICES.txt` (BUG-73, R8).

| File | What | Source |
|---|---|---|
| `Apache-2.0.txt` | Apache License 2.0, for the Draco decoder (three.js does not ship Draco's licence file) | GitHub licences API, `licenses/apache-2.0` (the canonical text) |
| `HarfBuzz-COPYING.txt` | HarfBuzz's "Old MIT" licence; harfbuzzjs's package carries only its own MIT licence | `harfbuzz/harfbuzz`, `COPYING`, fetched 2026-12-04 |
| `Unicode-3.0.txt` | Unicode License v3, for the Unicode character data compiled into HarfBuzz | `harfbuzz/harfbuzz`, `COPYING.unicode`, fetched 2026-12-04 |

This folder is not MotionForge's own licence; the repository does not declare one yet (owner item
D12, see [`docs/LICENSE_GUIDE.md`](../docs/LICENSE_GUIDE.md)).
