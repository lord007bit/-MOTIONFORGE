# MotionForge licence guide (owner item D12)

MotionForge does not have a licence yet. This guide explains the choice in plain words:

- what a licence does, and what having none means;
- the licence families and how each one would work for MotionForge;
- which licences fit together with the code and fonts MotionForge already ships;
- a recommendation, with its reasons and the alternatives;
- step by step, how to apply whichever licence you choose.

> **This is not legal advice.** It is a careful reading of the licence texts, the licence
> stewards' own FAQs and, for India, the Copyright Act. Every source is listed at the end. For a
> commercial plan, or before you accept outside contributions on special terms, talk to a lawyer
> who works with software licences. Indian law on open-source licences has not been tested in
> court (§6.6).

**Contents**

1. [The short answer](#1-the-short-answer)
2. [What a licence is, and where MotionForge stands today](#2-what-a-licence-is-and-where-motionforge-stands-today)
3. [What MotionForge already contains (verified)](#3-what-motionforge-already-contains-verified)
4. [The licence families, explained](#4-the-licence-families-explained)
5. [Compatibility](#5-compatibility)
6. [Things specific to MotionForge](#6-things-specific-to-motionforge)
7. [Choosing by goal](#7-choosing-by-goal)
8. [Recommendation](#8-recommendation)
9. [How to apply the licence, step by step](#9-how-to-apply-the-licence-step-by-step)
10. [Questions people usually ask](#10-questions-people-usually-ask)
11. [Glossary](#11-glossary)
12. [Sources](#12-sources)

---

## 1. The short answer

- **Every common licence works with what MotionForge ships**, with one exception: **GPL-2.0-only**.
  The Draco decoder is Apache-2.0, and the FSF considers Apache-2.0 incompatible with GPLv2.
  Everything else MotionForge ships is permissive (MIT and its variants, Unicode-3.0) or a font
  licence (OFL-1.1) that allows bundling with any software. Nothing in the dependency tree is GPL,
  LGPL or AGPL, so no shipped component forces a licence on you.
- **Recommendation: Apache License 2.0** (§8), if your goal is for MotionForge to be widely used,
  studied and contributed to. It is as permissive as MIT, and it adds:
  - an explicit **patent licence** from every contributor;
  - an explicit statement that it is **perpetual and worldwide**, which also helps under Indian law
    (§6.6);
  - a clause saying it grants **no trademark rights**, so the name "MotionForge" stays yours.

  It already matches the strictest licence in the build (Draco's).
- **Choose differently if your goal is different:**
  - **MPL-2.0** if you want changes to MotionForge's own files to stay open while still allowing
    it to be embedded in anything.
  - **AGPL-3.0**, usually with a commercial licence alongside, if you want nobody to ship a closed
    fork.
  - **A source-available licence such as FSL-1.1** if you plan to sell MotionForge and want to stop
    competitors in the meantime.
  - **No licence at all** (stay "all rights reserved") if you want to keep every right for now.
    Table in §7.
- **Whatever you choose:** keep the third-party notices that now ship in `dist/licenses/`, add a
  `LICENSE` file, and set `"license"` in `package.json` (§9).

---

## 2. What a licence is, and where MotionForge stands today

Code is protected by copyright automatically, the moment it is written. In India it is a
"literary work" under §2(o) of the Copyright Act, 1957, and §14(b) gives the owner the exclusive
right to copy, adapt and distribute it. A **licence** is the owner's written permission for
others to do some of those things, usually with conditions attached.

**Today MotionForge has no licence.** There is no `LICENSE` file, no `license` field in any
`package.json`, and `gh repo view` reports none. The README says so honestly (*"does not yet declare a
licence for MotionForge itself"*). This is what that means:

- **All rights are reserved.** GitHub's documentation says that without a licence "no one may
  reproduce, distribute, or create derivative works from your work."
- Because the repository is **public**, GitHub's Terms of Service (§D.5) still let other GitHub
  users **view and fork** it on GitHub. That does **not** give them permission to use, change or
  share the code elsewhere.
- Companies, Linux distributions and most serious contributors will not touch code without a
  licence, because they cannot know what they are allowed to do.
- **You can still choose anything.** The history has a single human author: 173 commits by
  `lord007bit`, and 2 by "Arena Agent" made on your behalf in this renovation. No outside
  contributor holds copyright in the code, so you need nobody's permission. That changes once you
  accept outside contributions (§6.5).

---

## 3. What MotionForge already contains (verified)

A licence for MotionForge has to sit alongside the licences of everything it ships. These were
checked on 2026-12-04 against the installed packages (`node_modules/*/package.json` and `LICENSE`
files), the font files' own metadata, and `THIRD_PARTY_NOTICES.md`.

### 3.1 Shipped in the production build

| Component | Licence (SPDX) | Kind | Obligation when you distribute it |
|---|---|---|---|
| React 18.3.1, React DOM, scheduler 0.23.2 | MIT | permissive | Keep the copyright and permission notice |
| three.js 0.187.0 | MIT | permissive | Same |
| meshoptimizer decoder (inside three.js) | MIT | permissive | Same |
| harfbuzzjs 1.6.4 | MIT | permissive | Same |
| HarfBuzz, compiled into harfbuzzjs's WebAssembly | MIT-style ("Old MIT", SPDX `MIT-Modern-Variant`) | permissive | Keep the notice |
| Unicode character data in HarfBuzz | Unicode-3.0 | permissive | Keep the notice |
| **Draco decoder** (Google, inside three.js) | **Apache-2.0** | permissive with a patent clause | Give recipients a copy of the licence, keep the notices, and mark any files you change |
| Noto Sans, Sans Mono, Serif, Sans Arabic, Devanagari, Hebrew | **OFL-1.1** | font licence | Ship the copyright and licence with the fonts; do not sell the fonts on their own. No Reserved Font Name is declared |

**A gap was found and closed while writing this guide (BUG-73).** The production build carried
none of these licence texts. Minification kept the React and three.js banners, but the MIT,
Apache and OFL conditions on harfbuzzjs, HarfBuzz, meshoptimizer and Draco were not met in
`dist/`. Now `vite build` writes every text into `dist/licenses/`, and **Help → About MOTIONFORGE**
links to it. Anyone who hosts the app must keep that folder. The same fix updated the About
dialog, which still described "Stage 1".

### 3.2 Development only (not shipped, so they do not affect the product's licence)

A scan of the installed packages found 175 entries:

| Count | Licence | Examples |
|---|---|---|
| 148 | MIT | Vite, Vitest, React Testing Library |
| 11 | ISC | (MIT-equivalent) |
| 8 | Apache-2.0 | TypeScript, Playwright, fake-indexeddb |
| 3 | BSD-3-Clause | source-map-js, tough-cookie, fast-uri |
| 2 | BSD-2-Clause | entities, webidl-conversions |
| 1 | MPL-2.0 | axe-core (accessibility checks in tests) |
| 1 | CC-BY-4.0 | caniuse-lite (browser data used by the build tools) |

**None is GPL, LGPL or AGPL.** These tools build and test MotionForge but are not part of what users
receive, so their licences do not pass on to it. The one copyleft tool, axe-core (MPL-2.0), would
matter only if you shipped modified copies of its own files.

The single third-party test fixture, Poly Haven's *Studio Small 03* HDRI, is **CC0** (public
domain) and is not shipped.

---

## 4. The licence families, explained

There are six families. Within each, the licences behave alike.

### 4.1 Permissive: MIT, BSD-2/3-Clause, ISC, Apache-2.0

**In one line:** do almost anything, including closed-source commercial use; just keep the notice.

| | MIT / ISC / BSD-2 | BSD-3 | Apache-2.0 |
|---|---|---|---|
| Use, change, sell, sublicense | yes | yes | yes |
| Must keep the copyright notice and licence | yes | yes | yes, plus a `NOTICE` file if the project has one |
| Must mark changed files | no | no | **yes** ("prominent notices") |
| Patent licence from contributors | not explicit | not explicit | **explicit**. It ends for anyone who sues claiming the work infringes a patent |
| Trademark | silent | forbids using the authors' names for endorsement | **expressly not granted** (§6) |
| Duration and territory stated | no | no | **"perpetual, worldwide"** |
| Length | a few paragraphs | a few paragraphs | about 11,000 characters (9 sections) |

- **Good for:** maximum adoption, and use inside companies and other projects.
- **Weakness:** anyone can take MotionForge, improve it and sell or host a closed version without
  giving anything back.
- **For MotionForge:** a natural fit, because all its dependencies are already in this family.
  Apache-2.0's patent and trademark clauses matter for a media tool with a brand (§6.3, §6.4).

### 4.2 Weak copyleft: MPL-2.0, LGPL-2.1 and LGPL-3.0

**In one line:** changes to *our* code must stay open; your own code next to it can be anything.

- **MPL-2.0 works file by file.** If someone modifies a MotionForge file and distributes it, that
  file's source must be available under MPL. New files they add can be under any licence, closed
  ones included. Mozilla's FAQ says this allows "programs using MPL-licensed code to be statically
  linked to and distributed as part of a larger proprietary piece of software." It has an explicit
  patent licence. By default it is also GPL-compatible through its "Secondary License" clause
  (§3.3), unless the author adds Exhibit B.
- **LGPL works library by library.** It was written for compiled libraries that other programs link
  against. It requires that users can swap in a modified version of the library. In a bundled,
  minified web app that is awkward to honour and to explain, so the LGPL suits a reusable library
  better than an application like MotionForge.
- **For MotionForge:** MPL-2.0 is a sensible middle way. Improvements to MotionForge's own
  renderer, timeline and so on must be shared when distributed, but anyone can still build a
  product on top. Because a web app sends its JavaScript to every user, a host who modifies
  MotionForge's files would have to offer that source.

### 4.3 Strong copyleft: GPL-2.0 and GPL-3.0

**In one line:** anything built from GPL code and distributed must be GPL as a whole, with source.

- **GPL-3.0** has a patent licence and anti-"tivoisation" rules, and it is compatible with
  Apache-2.0.
- **GPL-2.0-only is *not* compatible with Apache-2.0**, according to the FSF; the Apache Software
  Foundation agrees that the FSF holds this view. MotionForge ships the Apache-2.0 Draco decoder,
  so under GPL-2.0-only you would have to remove Draco support. "GPL-2.0-or-later" avoids this,
  because the combination can be distributed under GPL-3.0.
- **Private use is never restricted.** The GPL FAQ: "You are free to make modifications and use
  them privately, without ever releasing them."
- **For MotionForge:** it keeps every distributed version open. But companies wanting to embed
  MotionForge's engine packages in a product will avoid it, and one-way compatibility means GPL
  code cannot flow back into permissive projects.

### 4.4 Network copyleft: AGPL-3.0

**In one line:** the GPL, plus anyone who lets users interact with a modified version **over a
network** must offer them its source (§13).

- It was written for server software, to close the "SaaS loophole". A company running a modified
  GPL program on its servers never "distributes" it, so the GPL alone does not reach them.
- **MotionForge is a client-side app, so the gap is smaller than usual.** Its code runs in the
  user's browser, and serving it is generally treated as distributing it. Plain GPL therefore
  already reaches someone who hosts a modified MotionForge. The AGPL adds coverage for server-side
  uses, for example someone wrapping MotionForge's engine in a cloud rendering service.
- **For MotionForge:** the strongest "nobody closes it" option. It is often paired with a paid
  commercial licence (dual licensing), and that needs a CLA (§6.5). Many companies ban AGPL code
  outright, which reduces adoption.

### 4.5 Source-available: BUSL-1.1, FSL-1.1, PolyForm, Elastic-2.0, SSPL

**In one line:** you can read the code, and often use it, but some uses (usually competing
commercially) are forbidden. **These are not open-source licences.** The OSI has approved none of
them.

| Licence | Restriction | Converts to open source? |
|---|---|---|
| **FSL-1.1** (Functional Source License, Sentry, 2023) | No "Competing Use": no commercial product that substitutes for yours | **Yes. Each version becomes Apache-2.0 or MIT two years after release** (irrevocable) |
| **BUSL-1.1** (Business Source License, MariaDB, 2013) | No production use beyond an "Additional Use Grant" that you write yourself | Yes, on a "Change Date" up to 4 years after release, to a GPL-compatible licence you name |
| **PolyForm** family (Noncommercial, Small Business, Shield, …) | Depends on the variant, for example no commercial use | No |
| **Elastic-2.0**, **SSPL** | No offering it as a managed service | No |

- **Good for:** a company that sells the software and wants its newest code protected while still
  being visible.
- **For MotionForge:** only if you plan to build a business on it. FSL is the simplest and most
  predictable of these. Contributors and distributions treat source-available code as proprietary.

### 4.6 Proprietary, public domain, and non-software licences

- **Proprietary / all rights reserved** is today's state, written down. Add a `LICENSE` that says
  "Copyright © 2026 <name>. All rights reserved." and optionally your own terms (an EULA). The
  permissive dependencies allow this, provided you keep their notices.
- **Public domain dedications** (CC0-1.0, Unlicense, 0BSD) give everything away. CC0 does *not*
  grant patent rights (it says so in §4(a)).
- **Creative Commons** (CC-BY, CC-BY-SA, …) is for documents, images and media, **not software**;
  Creative Commons itself advises against using it for code. It is fine for MotionForge's
  documentation or sample media, if you want them under separate terms.
- **OFL-1.1** is for fonts. MotionForge only *uses* it (Noto).

---

## 5. Compatibility

"Compatible" means you can distribute the combination while meeting every licence at once.

### 5.1 Can MotionForge use each candidate licence with what it ships?

| MotionForge licence → / shipped component ↓ | MIT, ISC, BSD | Apache-2.0 | MPL-2.0 | LGPL-3.0 | GPL-2.0-only | GPL-3.0 | AGPL-3.0 | FSL / BUSL / proprietary |
|---|---|---|---|---|---|---|---|---|
| React, three.js, meshopt, harfbuzzjs (MIT) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| HarfBuzz (Old MIT), Unicode-3.0 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| **Draco (Apache-2.0)** | ✓ | ✓ | ✓ | ✓ | **✗** (FSF) | ✓ | ✓ | ✓ |
| Noto fonts (OFL-1.1, *aggregated*, not merged) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

Notes:

- **Permissive components fit under anything**, because they ask only that their notices stay
  with them. That is exactly what `dist/licenses/` does.
- **The fonts.** The OFL FAQ: "Only the portions based on the Font Software are required to be
  released under the OFL. The intent of the license is to allow aggregation or bundling with
  software under restricted licensing as well." The fonts stay OFL whatever MotionForge's licence
  is, and they must never be sold on their own.
- **Apache-2.0 under GPL-3.0** works one way: Apache code can go into a GPL-3.0 work, which is
  then distributed as GPL-3.0.

### 5.2 Where can MotionForge's code go afterwards? (others reusing it)

| If MotionForge is… | …its code can be used in |
|---|---|
| MIT / BSD | Anything: proprietary, Apache, MPL, GPL-2.0, GPL-3.0, AGPL |
| **Apache-2.0** | Proprietary, Apache, MPL, GPL-3.0, AGPL. **Not GPL-2.0-only projects** |
| MPL-2.0 | Proprietary larger works (MPL files stay MPL), GPL-2.0+/LGPL/AGPL through §3.3 |
| GPL-3.0 | GPL-3.0 and AGPL-3.0 projects only |
| AGPL-3.0 | AGPL-3.0 projects only |
| FSL-1.1 | Non-competing uses now; anything Apache or MIT allows, two years after each release |
| Proprietary | Only with your permission |

---

## 6. Things specific to MotionForge

### 6.1 It is a web app

When MotionForge is hosted, its JavaScript, WebAssembly and fonts are **downloaded into each
user's browser**. Hosting it is therefore a form of distribution. Two consequences:

- The third-party notices must travel with the files. That is why they are now emitted into
  `dist/licenses/` (§3.1).
- With a copyleft licence for MotionForge, a host serving a modified build must make the
  corresponding source available in its "preferred form for modification", not just the minified
  bundle. The usual way is a link to the exact repository tag.

### 6.2 Users' work is theirs

The licence on MotionForge's code does **not** cover what people make with it: projects, renders,
exported WebM, MP4 or PNG files. The GPL FAQ states the general rule: "the output of a program is
not, in general, covered by the copyright on the code of the program", and "the copyright on the
output belongs to her, not you." The OFL likewise exempts "any document created using the Font
Software." This holds for every licence in §4. You may still want one sentence in the README
saying so, because users ask.

### 6.3 Patents

Motion graphics, video export and 3D are patent-heavy fields.

- **Apache-2.0, MPL-2.0, GPL-3.0 and AGPL-3.0** include an explicit patent licence from
  contributors. **MIT and BSD** do not say anything about patents, and CC0 expressly withholds
  patent rights.
- **Codecs.** MotionForge does not contain a video codec. It asks the browser's WebCodecs encoder
  for H.264, AV1, VP9 or VP8 (`packages/engine/export/src/capabilities.ts`) and writes the WebM or
  MP4 container itself. The encoder belongs to the browser or operating system. Codec patent
  licensing for commercial distribution of encoded content is a separate question from
  MotionForge's licence. Ask counsel if you plan a commercial service around H.264 output.

### 6.4 The name "MotionForge"

**Copyright licences do not cover names and logos.** Apache-2.0 §6 says so explicitly: "This License
does not grant permission to use the trade names, trademarks, service marks, or product names of
the Licensor." With MIT, protection comes only from trademark law. If the name matters to you:

- search it before a public release, in the IP India public search, the WIPO Global Brand Database,
  and the USPTO or EUIPO if you will be active there. This guide did not check for conflicting uses
  of the name;
- consider registering it;
- add a short trademark note to the README, for example: "MotionForge and its logo are trademarks of
  <owner>; forks must use a different name."

### 6.5 Contributions: DCO or CLA

When outside developers contribute, **they keep the copyright in their contributions** unless they
agree otherwise. On GitHub, contributions to a repository with a licence are licensed to you
under that same licence ("inbound = outbound", GitHub Terms §D.6). Pick one approach before you
merge outside contributions:

| | DCO (Developer Certificate of Origin) | CLA (Contributor Licence Agreement) |
|---|---|---|
| How | Contributors add `Signed-off-by:` to each commit (`git commit -s`) | Each contributor signs an agreement once |
| Effort for contributors | Low | Higher; some will not contribute |
| You can later relicense or sell a commercial edition | **No**, not without asking every contributor | **Yes**, if the CLA grants it |
| Suits | Apache, MIT, MPL or GPL projects meant to stay that way | Dual licensing (AGPL plus commercial), open core, possible future relicensing |

- With **Apache-2.0**, §5 already says contributions are under the licence's terms unless stated
  otherwise. A DCO line in `CONTRIBUTING.md` is usually enough.
- With **AGPL plus a commercial edition**, or **FSL**, you need a CLA.

**AI-assisted code.** Parts of MotionForge were written with AI assistance under your direction.
In several countries, copyright in material produced purely by AI, without human creative
input, is unsettled. This does not stop you from licensing MotionForge: the licence covers
whatever rights you hold. If ownership will be audited (investors, acquisition, enterprise
customers), ask counsel how to document authorship.

### 6.6 India-specific notes (you are the licensor, in Maharashtra)

These points come from one detailed commentary on the statute (Arya, November 2026) and from the
Act's current text. **No Indian court has yet ruled on a GPL or Apache dispute**, so treat this as
a reading of the statute, not settled law.

- **§30, a licence "in writing".** The current text reads: "may grant any interest in the right by
  licence in writing by him or by his duly authorised agent." The commentary notes that the 2012
  amendment removed "signed", and that §4 of the IT Act, 2000 treats an accessible electronic
  record as writing. A `LICENSE` file fits that.
- **§30A applies §19's defaults to licences.** If a licence says nothing about **duration**, it
  is presumed to last **five years** (§19(5)). If it says nothing about **territory**, it is
  presumed to cover **India only** (§19(6)).
  - **Apache-2.0** says "perpetual, worldwide", so neither default applies.
  - **GPL-3.0** says "for the term of copyright" but does not state a territory for copyright.
  - **MIT and BSD** state neither.

  Courts may well not apply assignment-style defaults to public, royalty-free licences. Still, a
  licence that states both removes the question. This is one more reason for Apache-2.0 if you
  publish from India. MPL-2.0 says "world-wide" but states no duration.
- **Running software needs no licence in India.** The Supreme Court held in *Engineering Analysis
  Centre of Excellence v. CIT* (2021) that a licence permitting only use transfers no interest in
  copyright. §52(1)(aa) also lets a lawful possessor make the copies needed to use a program. A
  licence's conditions bite on copying, adapting and distributing.

---

## 7. Choosing by goal

Pick the row that matches what you want MotionForge to be.

| Your main goal | Licence | What you give up |
|---|---|---|
| As many people and companies as possible use, embed and improve it; patent clarity | **Apache-2.0** | Others may make closed forks and hosted services |
| The same, with the shortest licence, and patents do not worry you | MIT | Patent and trademark clarity; no stated duration or territory (§6.6) |
| Improvements to MotionForge's own files stay open, but anyone can build products on it | **MPL-2.0** | Some company adoption; slightly more compliance work for users |
| No one may distribute a closed version; the whole thing stays free software | GPL-3.0 | Much company adoption; GPL-2.0-only projects cannot use it |
| The same, and also cover server-side/SaaS uses; possibly sell commercial licences | **AGPL-3.0** (+ CLA, + a commercial licence) | Many companies ban AGPL; you must run the commercial side |
| A business: competitors cannot sell it, but the code is visible and opens up later | **FSL-1.1-ALv2** (or BUSL-1.1) | It is not open source; contributors and distributions treat it as proprietary |
| Keep every right for now and decide later | No licence / "All rights reserved" | Nobody can legally build on it; no outside contributions |

**You can change your mind later, but only going forward.** A version already released under a
licence stays available under it. Changing the licence of future versions is simple while you own
all the copyright (§2). After outside contributions, you need their consent or a CLA.

---

## 8. Recommendation

**Apache License 2.0**, together with a DCO for contributions and a trademark note for the name,
unless you intend to sell MotionForge or to stop closed forks. If you do, read §7's AGPL and FSL
rows.

The reasons, in order of weight:

1. **It matches what MotionForge already is.** Every shipped component is permissive, and the
   strictest of them, Draco, is itself Apache-2.0. Adopting it adds no new kind of obligation for
   anyone who uses MotionForge. The notices are already in `dist/licenses/`.
2. **Patents.** Video export, compositing and 3D are patent-heavy fields. Apache-2.0 gives users an
   explicit patent licence from every contributor, and ends it for anyone who brings a patent suit
   over the work. MIT and BSD are silent on patents. The FSF itself "recommends it over other
   non-copyleft licenses" for this reason.
3. **The name stays yours.** §6 expressly grants no trademark rights. Forks can reuse the code but
   not the name "MotionForge".
4. **It states "perpetual, worldwide".** This keeps the licence clear of the Copyright Act's
   five-year and India-only defaults (§6.6). MIT does not.
5. **Adoption.** Companies' legal teams approve Apache-2.0 routinely. The plan's own reference
   projects (three.js under MIT; the Theatre.js core under Apache-2.0) sit in the same family, so
   MotionForge's packages could be reused by, or reuse, that ecosystem.
6. **It is GPL-3.0-compatible**, so GPL projects can still use MotionForge.

**What you accept with it:** someone can take MotionForge, change it and sell or host a closed
version, provided they keep your notices and mark their changes. If that matters more to you than
reach, the next choices are:

- **MPL-2.0** if you want changes to MotionForge's files shared but products on top allowed;
- **AGPL-3.0 plus a CLA and a commercial licence** if you want no closed versions at all and
  possibly revenue;
- **FSL-1.1-ALv2** if you are building a business and can accept "source-available" for two years
  per release.

Avoid **GPL-2.0-only**, because of Draco. Avoid **Creative Commons licences for the code**.

---

## 9. How to apply the licence, step by step

Examples use Apache-2.0. The other licences differ only where noted.

1. **Decide the copyright holder's name.** Use your legal name, or a company's name if a company
   will own MotionForge. The line reads `Copyright 2026 <name>`.
2. **Add the licence text** as `LICENSE` at the **repository root**. The root is where GitHub
   detects it and shows the licence badge.
   - On GitHub: **Add file → Create new file**, type `LICENSE`, then select **Choose a license
     template** and pick the licence. Or download the official text: Apache
     <https://www.apache.org/licenses/LICENSE-2.0.txt>, MPL <https://www.mozilla.org/MPL/2.0/>,
     GNU <https://www.gnu.org/licenses/>, FSL <https://fsl.software/>.
   - Do not edit the licence text, apart from filling in the name and year where the template
     asks for them.
   - Optionally, put a copy in `motionforge/LICENSE` too, so the application folder is
     self-contained.
3. **Apache only: add a `NOTICE` file** (optional but customary) at the root:

   ```text
   MotionForge
   Copyright 2026 <name>

   This product includes third-party software and fonts; see motionforge/THIRD_PARTY_NOTICES.md.
   ```

4. **Declare it in every `package.json`.** That means `motionforge/package.json`,
   `apps/motionforge/package.json` and the 19 under `packages/`. All are currently
   `"private": true` with no `license` field. Add the SPDX identifier, for example
   `"license": "Apache-2.0"`. Other identifiers: `MIT`, `MPL-2.0`, `GPL-3.0-only`,
   `GPL-3.0-or-later`, `AGPL-3.0-only`. For a licence with no SPDX id, use
   `"license": "SEE LICENSE IN LICENSE"`; for none, use `"UNLICENSED"`.
5. **Optional: SPDX headers** at the top of each source file, for example
   `// SPDX-License-Identifier: Apache-2.0`. They make each file's licence clear when it is copied
   on its own. MPL-2.0 asks for its Exhibit A header in each file.
6. **Update the README.** Replace the sentence in `motionforge/README.md` → "Licence and provenance"
   that says no licence is declared. Add the trademark note (§6.4) and the "your output is yours"
   sentence (§6.2).
7. **Contributions.** Add `CONTRIBUTING.md` with the DCO, for example "By contributing you certify
   the Developer Certificate of Origin 1.1 (<https://developercertificate.org/>); sign off commits
   with `git commit -s`". Use a CLA instead if you chose AGPL with a commercial licence, or FSL.
8. **Keep the third-party notices.** `THIRD_PARTY_NOTICES.md` and `dist/licenses/` stay as they
   are whatever you choose. If you add a dependency, add its row and licence file (the unit test
   `licence-notices.test.ts` checks that the index and the files agree).
9. **Copyleft only (GPL or AGPL):** add a **"Source code"** link to the About dialog pointing at the
   exact repository and tag of the build, so users of a hosted copy can get the corresponding source.
10. **Record the decision.** Mark D12 resolved in plan §15, and note the licence in `CHANGELOG.md`
    under the release that first carries it.

---

## 10. Questions people usually ask

**Can I still sell MotionForge, or a hosted version of it, under an open-source licence?**
Yes. Every licence in §4.1–4.4 allows selling. Copyleft licences only require that buyers get the
source and the same freedoms.

**Can others sell it?**
Under Apache, MIT or BSD, yes, including closed versions. Under MPL, yes, but they must share
changes to MotionForge's files. Under GPL or AGPL, yes, but with source and the same licence.
Under FSL, not as a competing product until each version's second anniversary.

**Do users' videos or projects fall under my licence?**
No (§6.2).

**Can I use two licences?**
Yes. Dual licensing is common: for example AGPL for everyone, plus a paid commercial licence for
companies that cannot accept the AGPL. It needs you to hold all the rights, which means a CLA once
others contribute.

**Must the fonts change licence?**
No. They stay OFL-1.1 under any MotionForge licence. Just never sell the font files on their own.

**Does choosing Apache-2.0 stop me from closing MotionForge later?**
No, for future versions you own entirely. Versions already released under Apache-2.0 stay
Apache-2.0 for everyone who has them.

**Do the test tools' licences (axe-core MPL, caniuse-lite CC-BY) affect MotionForge?**
No. They are not shipped (§3.2).

---

## 11. Glossary

| Term | Meaning |
|---|---|
| **Permissive** | Allows nearly any use, including closed source; asks you to keep the notices |
| **Copyleft** | Requires that distributed changes (weak) or whole derived works (strong) stay under the same licence, with source |
| **Distribute / convey** | Giving copies to others. For a web app this includes serving its JavaScript to users |
| **SPDX identifier** | The standard short name for a licence, e.g. `Apache-2.0`, used in `package.json` and file headers |
| **OSI-approved** | Meets the Open Source Initiative's definition of open source |
| **Source-available** | The code is visible but use is restricted; not open source |
| **CLA / DCO** | Contributor terms: a signed agreement giving the project broad rights / a per-commit statement of origin |
| **NOTICE file** | Apache-2.0's file of attributions that redistributors must carry along |
| **Reserved Font Name** | An OFL font name that modified versions may not use (the bundled Noto fonts declare none) |

---

## 12. Sources

Licence texts and their stewards:

- Apache Software Foundation, *Apache License v2.0 and GPL Compatibility*. Apache-2.0 is
  GPLv3-compatible one way; the FSF considers it incompatible with GPLv2.
  <https://www.apache.org/licenses/GPL-compatibility.html>
- Mozilla, *MPL 2.0 FAQ* (file-level copyleft, Larger Works, Secondary Licenses) and the MPL 2.0
  text. <https://www.mozilla.org/en-US/MPL/2.0/FAQ/>, <https://www.mozilla.org/en-US/MPL/2.0/>
- Free Software Foundation, *Frequently Asked Questions about the GNU Licenses*: private
  modification, output of programs, AGPL §13. <https://www.gnu.org/licenses/gpl-faq.html>
- SIL / Open Font License, *OFL-FAQ* (bundling with any software, no sale on its own) and the
  OFL-1.1 text at SPDX. <https://openfontlicense.org/ofl-faq/>,
  <https://spdx.org/licenses/OFL-1.1.html>
- Functional Source License: <https://fsl.software/>. Sentry's announcement, reported by TechCrunch
  (20 November 2023): two years, then Apache-2.0 or MIT; replaces BUSL's four-year default.
  <https://techcrunch.com/2023/11/20/with-functional-source-license-sentry-wants-to-grant-developers-freedom-without-harmful-free-riding/>
- Comparison of BUSL, FSL, PolyForm, Elastic and SSPL, none OSI-approved (Mi&Bee, July 2026).
  <https://blog.mickeyzzc.tech/en/posts/architecture/source-available-ai-license/>
- Open Source Initiative, *How to choose a license*.
  <https://opensource.org/education/how-to-choose-a-license>

GitHub:

- GitHub Terms of Service §D.5 (public repositories may be viewed and forked) and §D.6 (inbound =
  outbound). <https://docs.github.com/en/site-policy/github-terms/github-terms-of-service>

Contributions:

- *DCO vs CLA* (Hypertext Dispatches, April 2026).
  <https://tenthirtyam.org/dispatches/2026/04/08/dco-vs-cla-managing-contribution-agreements-in-open-source/>
- Kate Downing, *Should I Use a Developer's Certificate of Origin or a Contributor Agreement?*
  <https://katedowninglaw.com/2019/02/15/should-i-use-a-developers-certificate-of-origin-or-a-contributor-agreement/>

India:

- Copyright Act, 1957, §30 (current text), on Indian Kanoon.
  <https://indiankanoon.org/doc/291394/>
- S. Arya, *Open Source in India: GPL, Apache 2.0 and the Copyright Act, 1957* (November 2026):
  the 2012 amendment, IT Act §4, §30A/§19 defaults, and *Engineering Analysis* (2021).
  <https://suhaviarya.substack.com/p/open-source-in-india-gpl-apache-20>

Repository facts (checked 2026-12-04):

- `motionforge/THIRD_PARTY_NOTICES.md`
- the installed packages' `package.json` and `LICENSE` files
- the Noto fonts' `name` table (copyright and licence notice; no Reserved Font Name)
- `packages/engine/export/src/capabilities.ts` (codecs come from WebCodecs)
- `git log` (authorship)
- `motionforge/licenses/` (licence texts no package ships)
