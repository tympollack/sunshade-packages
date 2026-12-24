---
"@digitalcanopy/ui": patch
---

Account for working horizontal and vertical scroll containers in `sunshade-ui-audit` (`evaluateDomGuardrails`) before flagging outer `overflow: hidden|clip` ancestors as `clipped-control` violations. Controls reachable via scrolling inside an `overflow-hidden` workspace canvas now pass, while controls clipped inside non-scrolling ancestors or inside a scroll container whose own box is clipped by an outer container still fail.
