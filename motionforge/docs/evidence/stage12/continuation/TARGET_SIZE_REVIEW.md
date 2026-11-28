# Dense timeline target-size review

A full-page axe scan of the new two-key fixture reports the first key's unobscured width as 20px when neighbouring keys are five frames apart. The raw finding is retained, not labelled a clean automatic scan.

WCAG 2.5.8 explicitly permits **Equivalent**: the function is achievable by a different same-page control meeting the size criterion. Official reference consulted: https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html (2026-11-04).

The new Key properties panel supplies a named Animation key selector for every composition track/key, plus numeric timing, interpolation and tangent controls. The test measures this alternative at >=24×24 CSS px and selects the exact flagged key by its document ID, asserting that shared timeline selection changes. Only target-size findings on actual timeline key controls with a working measured equivalent are accepted for this fixture. Other rule violations or other targets fail. No axe rule is disabled; no general-purpose exclusion is introduced; no size/contrast tolerance is widened.

This is a reviewed criterion exception with tested equivalence, not a claim that crowded timeline targets themselves became 24px unobscured. The earlier panel-only scan is narrower evidence and is superseded by this full-page scan plus explicit exception review.
