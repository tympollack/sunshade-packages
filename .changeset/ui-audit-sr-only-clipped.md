---
"@digitalcanopy/ui": patch
---

Exclude intentional visually hidden (`sr-only` / `clip: rect(0, 0, 0, 0)` / `clip-path: inset(50%)` 1×1px positioned) accessibility elements from `clipped-scroll-container` findings in `sunshade-ui-audit` while preserving detection of genuinely clipped containers.
