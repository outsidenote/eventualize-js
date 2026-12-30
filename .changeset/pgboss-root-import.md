---
"@eventualize/postgres-pgboss": minor
---

Fix the root import. `import { EvDbPgBossQueues, EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss"` now works. Before, it failed because `dist/index.js` was not in the package. Deep imports still work.
