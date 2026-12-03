> **Historical record (renovation R1, 2026-11-30).** This document is retained for traceability. Current scope, priorities and status are governed by [`MotionForge - Audit and Renovation Plan.md`](../../../MotionForge%20-%20Audit%20and%20Renovation%20Plan.md) (ADR-0013). Where they disagree, the plan wins.

# Stage 12 accessibility review — tested scope and limits

This is an implementer accessibility review, not an independent WCAG certification. It combines real Chromium axe scans, keyboard-driven browser scenarios, contrast/geometry measurements, and source review. No simulated screen reader or physical assistive-technology session is claimed.

## Real browser evidence

- Pinned @axe-core/playwright 4.10.2, tags wcag2a/wcag2aa/wcag21aa/wcag22aa. Seven states in each theme: first run, workspace, selected-text inspector, export, empty node graph, populated graph, add-node dialog. No rules disabled and no elements excluded. Raw `axe-dark.json` / `axe-light.json` retain violations, incomplete checks and passed rule identifiers. Incomplete checks are not counted as automated passes.
- Real keyboard tests: empty/populated graph Tab exit in both directions; keyboard connection/disconnection of graph ports; equivalent two-click connection without dragging; focus visibility; existing save/undo, number-field arrows, layer-visibility buttons, drawer Escape, splitter arrows and focus-order checks. A newly reproduced timeline Enter-selection defect is fixed and mutation-checked; keyboard selection and Delete are now tested.
- Existing desktop viewport suite: 1600×1000, 1440×900, 1280×800, 1100×700, 1024×768. Drawer checks at 900×700. Added **320×256 CSS viewport** test exercises the 400%-zoom-equivalent reflow condition, without pretending to measure native browser zoom itself. Project navigation, sample opening, inspector reachability and horizontal document overflow measured. Raw measurements include controls offscreen vertically after focus-induced scrolling; this is not proof that every menu/control remains usable at every zoom.
- Contrast thresholds corrected from points to CSS pixels. New axe findings fixed: active create-menu item and light-theme warning text. Light warning changed from #a8720f (reported 4.13:1 on white) to #895b08. Numeric token and rendered-DOM checks remain separate.

## Applicability review

| Criteria | Review and evidence | Qualification |
|---|---|---|
| 1.1.1 non-text content | Named toolbar/rail controls; canvas accessible names; icon glyphs decorative; browser names test and axe | Authored images/text inside a creative composition are user content; automatic descriptions of arbitrary art are not implemented |
| 1.2.1–1.2.5 media alternatives/captions | Application chrome contains no instructional prerecorded or live media; imported audio and authored/exported compositions are user-created content | No caption-generation feature or certification of authored media is claimed |
| 1.3.1 relationships / 1.3.2 sequence | Layers corrected to grid/row/gridcell; timeline selection and disclosure are independent controls; named docks; DOM order test | Grid replaces invalid nested listbox options; test selectors changed to the new semantics, not weaker assertions |
| 1.3.3 sensory instructions | Controls expose text names, state and labelled properties rather than relying only on colour/position | Graph ports have explicit input/output and node labels |
| 1.3.4 orientation | No orientation lock; narrow layout switches to drawers | Desktop-first product; not a mobile-product design claim |
| 1.3.5 input purpose | Editor fields describe project properties, not personal data/autofill purposes | Personal-data fields not present |
| 1.4.1 colour use | Selection/focus, labelled graph ports, warning text, visibility pressed state and labels | Colour is supplemented by programmatic/text state |
| 1.4.2 audio control | No automatic user-audio playback on load; transport controls and mute/volume paths | Audible real-device listening remains outside this headless environment |
| 1.4.3 contrast | Both themes: rendered text scan plus axe; stricter font thresholds; newly found warning/menu failures repaired | Gradients/canvas/generated preview text may appear in axe incomplete results; no blanket claim about arbitrary authored content |
| 1.4.4 text resize / 1.4.10 reflow | Responsive desktop/drawer checks and 320 CSS-px scenario | Timeline, graph and artwork are intrinsically two-dimensional work areas; they retain navigation rather than being reformatted as prose. Native 200% text-only scaling across every panel is not fully verified |
| 1.4.5 images of text | Application labels are DOM text, not raster screenshots | Rasterized authored typography is the product's output, not UI text |
| 1.4.11 non-text contrast | Theme tokens and selected/focus borders inspected; icons/ports have names and focus states | Exhaustive measured 3:1 coverage of every non-text state remains outstanding |
| 1.4.12 text spacing | CSS text labels use normal flow in panels; no image-based text | Complete text-spacing override testing across all panels remains outstanding |
| 1.4.13 hover/focus content | Tooltips/title text supplement persistent names; create menu is explicitly invoked and Escape-dismissable | All hover-popover combinations have not been exhaustively exercised |
| 2.1.1 keyboard | Tested authoring workflow, fields, transport, splitters, visibility and graph wiring; native controls used | Complete keyboard equivalence for all curve-handle and multi-key timing gestures needs further verification |
| 2.1.2 no keyboard trap | Reproduced and fixed empty/nonempty node graph Tab trap; drawers close by Escape | New tests fail when old wrapping behaviour returns |
| 2.1.4 character shortcuts | Editor key handlers scoped to focused surfaces and avoid text fields | Global command shortcuts use modifiers |
| 2.2.1 timing / 2.2.2 pause | No user-input countdown; playback is explicitly started and has pause; worker timeout ends work, not an input session | Browser suspension remains an environmental constraint |
| 2.3.1 flashing | No flashing application chrome in reviewed states | No automatic flash safety analysis of arbitrary user-authored playback is implemented |
| 2.4.1 bypass / 2.4.2 title | Skip link, main landmark, page title, named panels | Browser landmark checks |
| 2.4.3 focus order / 2.4.6 labels / 2.4.7 visible focus | DOM dock-order test, native fields/buttons, focus styles, keyboard scenarios | Full focus traversal with every popup/nested editor state still merits independent review |
| 2.4.4 link purpose / 2.4.5 multiple ways | Named application navigation; no multi-page content site | Editor commands and panel navigation provide the in-app routes |
| 2.4.11 focus not obscured | Dock clipping, drawer visibility and measured control reachability checked | Exhaustive popup/zoom overlap coverage is incomplete |
| 2.5.1 gestures / 2.5.2 cancellation | Pointer-up commits and Escape/cancel paths; typed numeric alternatives | Existing pointer-based gestures retain regression coverage |
| 2.5.3 label in name | Accessible names include visible action words; axe and names checks | Product-specific icon-only names are explicit |
| 2.5.4 motion activation | No device-motion activation | Not applicable |
| 2.5.7 dragging | Numeric fields and splitter arrows; graph wiring now supports keyboard and two clicks | Complete alternatives for every timeline/curve gesture still need verification |
| 2.5.8 target size | Axe WCAG22 checks without suppression; transform tools, timeline controls, key hitboxes, visibility buttons and menu targets enlarged where failures were observed | Dense spatial content and unvisited states are not blanket-certified |
| 3.1.1/3.1.2 language | Document language declared; application chrome is English | User-authored text may use any script; automatic language detection is absent |
| 3.2.1/3.2.2 predictable input | Focus does not execute commands; changes follow explicit controls; no navigation on focus | Existing command/undo tests |
| 3.2.3/3.2.4 consistency | Preserved design tokens, panel navigation, creation path and labels | No redesign |
| 3.2.6 consistent help | Help menu location preserved | No authentication/help-chat workflow |
| 3.3.1–3.3.4 errors/instructions/prevention | Labelled inputs, validation, undo, failed export notices, local save state; no financial/legal submissions | Save/reopen and fail-closed export tests |
| 3.3.7 redundant entry / 3.3.8 authentication | No authentication and no multi-step personal-data entry | Not applicable |
| 4.1.2 name/role/value / 4.1.3 status | Real browser axe, DOM roles, pressed/selected/expanded state; job/notice status regions | No physical screen-reader session claimed |

## Acceptance consequence

The listed automated checks pass in their tested states, but the outstanding text-spacing, non-text contrast, focus/zoom combinations and complete keyboard/drag alternatives prevent an honest declaration of **complete applicable WCAG 2.2 AA verification**. Stage 12 gate 5 must remain partial until those checks are completed or a demonstrated issue is fixed with evidence. No owner decision in this session waived this gate.

## Continuation update (supersedes corresponding outstanding-check descriptions above)

See `STAGE12_CONTINUATION_REPORT.md` and `../evidence/stage12/continuation/`:
- Curve values/timing/interpolation/tangent coordinates now have a real numeric alternative, including grouped movement, refusal checks and undo/redo.
- Six measured spacing/focus scenarios cover both themes at 1600×1000, 640×480 and 320×256.
- Previously failing curve/port/wire/seam non-text contrast is repaired with measured DOM colours and mutants.
- Menus now focus and activate real enabled items, restore/exit focus and stay within small viewports; shortcut contrast corrected from 3.99:1.
- Dense key targets retain raw axe findings and a narrowly verified SC 2.5.8 Equivalent-control review, not an invented clean automatic result.
- Remaining navigation/drag-alternative and popup/panel state review still prevents complete gate-5 acceptance. Existing criterion statements about arbitrary authored content, physical assistive technology and software-only rendering limits remain unchanged.

## R8.2 update (supersedes the outstanding items above)

The renovation's R8.2 closes the checks this review left open, with measured browser tests. The
criterion-by-criterion checklist is in
[`../renovation/R8_RESULTS.md`](../renovation/R8_RESULTS.md#r82--wcag-22-aa-checklist):
- **1.4.12 text spacing**: measured with the criterion's overrides; no text is clipped (one defect
  found and fixed: an inspector value cut by an ellipsis).
- **1.4.11 non-text contrast** of focus indicators and **2.4.7 focus visible**: measured on every
  one of the editor's tab stops in both themes (≥ 3:1, one colour).
- **2.4.11 focus not obscured**: measured over the whole tab order at 1440 and 320 px.
- **1.4.10 reflow**: every control reachable at 320 px (BUG-61, BUG-62, BUG-65).
- **2.5.8 target size**: measured on every visible target at 1440 and 320 px (BUG-66); the dense
  timeline targets use the criterion's "equivalent" exception, each equivalent tested.
- **Popup and panel states** added since Stage 12 (effects, 3D, model animation, audio, key
  properties, still export, composition settings, the command palette): axe in both themes.
- **2.1.1 / 2.5.7 keyboard and drag alternatives**: every pointer workflow is listed with its
  keyboard and single-pointer paths (BUG-63, BUG-65). Four SC 2.5.7 exceptions (free 2D pan, free
  3D orbit, node positions, exact dock sizes) await the owner's decision; each has a keyboard path.

What stays as stated above: no physical screen-reader session is claimed, and arbitrary authored
content (art, typography, audio) is the user's.
