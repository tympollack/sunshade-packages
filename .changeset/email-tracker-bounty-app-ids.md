---
'@digitalcanopy/email': minor
---

Add `tracker` and `bounty` to the supported `SunshadeAppId` sender identities. The tracker owns user-facing bounty and mint lifecycle notifications, and the bounty engine owns operator alerting (reconcile drift, outbox backlog) — both require mandatory `app_id` tagging before adoption.
