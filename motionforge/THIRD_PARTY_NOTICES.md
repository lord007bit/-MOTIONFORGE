# Third-party notices

MotionForge ships the following third-party code and assets in its production build. Each is used
under the licence named; versions are the ones pinned in `pnpm-lock.yaml`. Development-only tools
(Vite, Vitest, Playwright, TypeScript, axe-core, dependency-cruiser) are not shipped and are not
listed.

| Component | Version | Licence | What it is used for | Where |
|---|---|---|---|---|
| React, React DOM, scheduler | 18.3.1 / 18.3.1 / 0.23.2 | MIT | The user interface | `node_modules/react*`, `node_modules/scheduler` |
| three.js | 0.187.0 | MIT | 3D rendering in the 3D layer and viewport, glTF parsing | `node_modules/three` |
| Draco decoder (Google), the glTF build bundled with three.js | as bundled with three 0.187.0 | **Apache-2.0** | Decoding Draco-compressed models (ADR-0024). Emitted as two static files and fetched only when a Draco model is first imported | `three/examples/jsm/libs/draco/gltf/` |
| meshoptimizer decoder (Arseny Kapoulkine), bundled with three.js | meshoptimizer 1.1 | MIT | Decoding meshopt-compressed models (ADR-0024) | `three/examples/jsm/libs/meshopt_decoder.module.js` |
| harfbuzzjs, with HarfBuzz compiled to WebAssembly | 1.6.4 | MIT (harfbuzzjs); HarfBuzz is under the "Old MIT" licence | Text shaping | `node_modules/harfbuzzjs` |
| Noto Sans, Noto Sans Mono, Noto Serif, Noto Sans Arabic, Noto Sans Devanagari, Noto Sans Hebrew (variable fonts) | as committed | **SIL Open Font License 1.1** | Bundled text faces; Noto Sans is the deterministic fallback for a missing font (R8.3) | `packages/foundation/text/fonts/`, licence text in [`OFL.txt`](packages/foundation/text/fonts/OFL.txt) |

Test fixtures are not shipped. The one third-party fixture is Poly Haven's `studio_small_03` HDRI
(CC0), reduced, used by the GPU tests (`tools/make-hdri-fixture.mjs`).

## Apache License 2.0 notice (Draco)

The Draco decoder is Copyright Google LLC and licensed under the Apache License, Version 2.0. You
may obtain a copy of the licence at https://www.apache.org/licenses/LICENSE-2.0. It is distributed
on an "AS IS" basis, without warranties or conditions of any kind. MotionForge ships it unmodified.

## MIT licence

React, three.js, meshoptimizer and harfbuzzjs are distributed under the MIT licence:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions: The above copyright notice and this
> permission notice shall be included in all copies or substantial portions of the Software.
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.

The copyright lines are in each package's `LICENSE` file: React and scheduler (Meta Platforms,
Inc. and affiliates), three.js (three.js authors), meshoptimizer (Arseny Kapoulkine), harfbuzzjs
(its authors; HarfBuzz: Behdad Esfahbod and others).
