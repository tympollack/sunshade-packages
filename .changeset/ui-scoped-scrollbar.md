---
"@digitalcanopy/ui": minor
---

Add strictly scoped scrollbar utilities (`.scrollbar-thin`, `.scrollbar-none`, and `scrollbar-thumb-*`, `scrollbar-thumb-hover-*`, `scrollbar-track-*` color helpers) to the Tailwind preset plugin (`tailwind.preset.js` and `src/tailwind/preset.ts`) and export `@digitalcanopy/ui/styles/scrollbar.css` for Tailwind v4 and plain CSS consumers. Activates the scrollbar classes already used by `ModalShell` without global `::-webkit-scrollbar` leakage.
