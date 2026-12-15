# Usage Counter v2: implementation rules

`reference/*.html` is the design. Port it exactly; do not redesign.

## Behavior (these were broken in v1, fix them)
1. One component, three placements (header / sidebar / above composer). The SAME data and the SAME controls appear in all three.
2. The glance strip is always visible: PEAK badge, Session % + bar + time left, Weekly % + bar + time left. The user must never have to click to see PEAK or the percentages.
3. The gear (settings) and refresh buttons are visible in EVERY placement. Settings must open from every placement.
4. Expanding (chevron) opens INLINE and pushes content. Do not use a floating popover that covers chat text or the sidebar. In the header placement, a dropdown anchored under the pill is allowed, but it must not cover the pill or the gear.
5. Settings is a compact 400px panel anchored next to the widget, never a full-height modal that hides the widget. Changing Placement applies instantly (no reload) and the widget visibly moves behind/beside the panel.
6. Never overlap or hide claude.ai controls (model picker, share, panel toggle). If the chosen placement would collide, shift the widget; do not cover them.
7. Do not show the same data twice (v1 showed a chip AND the bars in the sidebar).

## Technical
- Render inside a Shadow DOM root (`attachShadow({mode:'open'})`); load Inter and JetBrains Mono inside it.
- Copy markup and every style value from `reference/*.html` exactly (px, hex, radius, weight). Only data-bound values change: percentages, bar widths, times, PEAK visibility, toggle state.
- Keep element types and aria attributes (`role="switch"`, `aria-pressed`, `aria-expanded`).

## Verify before saying done
`npm i -D playwright pixelmatch pngjs && npx playwright install chromium`
`node scripts/visual-diff.mjs reference/glance-strip.html build/glance-strip.html 680 380` (same for placements 720x300, settings 400x640). Must pass (<0.5% pixels). Then manually test: switch all 3 placements, open settings from each, expand/collapse, confirm nothing covers claude.ai UI.

## Tokens
bg #0E0E10 · surface #16161A · card #1A1A1E · border #2C2C32 · text #ECECEE · muted #A3A3AD/#8E8E98 · session #E8875F · weekly #7FA3FF · switch #5B7FE0 · peak #FFB08F on #3A2218
