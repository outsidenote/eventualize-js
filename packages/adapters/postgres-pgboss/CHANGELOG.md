# @eventualize/postgres-pgboss

## 9.2.0

### Minor Changes

- 94803ab: Fix the root import. `import { EvDbPgBossQueues, EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss"` now works. Before, it failed because `dist/index.js` was not in the package. Deep imports still work.

### Patch Changes

- @eventualize/postgres-storage-adapter@9.2.0
  - @eventualize/relational-storage-adapter@9.2.0
  - @eventualize/types@9.2.0

## 9.1.0

Starts at 9.1.0 to share the version of the other `@eventualize/*` packages. 0.1.0 was never published.

### Minor Changes

- a0d41ff: First release. A native pg-boss sink for the Postgres adapter: a typed queue map (`EvDbPgBossQueues`), `EvDbPgBossMessageSink`, `EvDbPgBossJobData` and two error types. `pg-boss` `^12.38.0` is a peer dependency: install it in your app.

### Patch Changes

- Updated dependencies [a0d41ff]
- Updated dependencies [a0d41ff]
  - @eventualize/postgres-storage-adapter@9.1.0
  - @eventualize/relational-storage-adapter@9.1.0
