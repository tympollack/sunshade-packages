---
'@digitalcanopy/ui': patch
---

Migrate off `StyleSheet.absoluteFillObject` (removed in react-native 0.87+ types) to explicit position literals in EventsCarousel and ModalShell.native. Version-independent; unblocks consumers taking reanimated 4.9 / react-native 0.87+.
