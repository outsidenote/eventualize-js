---
"@eventualize/relational-storage-adapter": minor
---

Add the `EvDbPrismaMessageSink` extension point. A subclass can write messages inside the `store()` transaction. Without a sink, nothing changes.
