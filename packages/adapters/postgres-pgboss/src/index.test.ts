import { describe, test } from "node:test";
import assert from "node:assert/strict";
// Import by package name, not "./index.js", so the test covers the "exports" map in package.json.
import * as root from "@eventualize/postgres-pgboss";
import type {
  EvDbPgBossJobData,
  EvDbPgBossMessageSinkOptions,
  EvDbPgBossOrderBy,
  EvDbPgBossQueueConfig,
} from "@eventualize/postgres-pgboss";
import { EvDbPgBossJobNotInsertedError } from "@eventualize/postgres-pgboss/EvDbPgBossJobNotInsertedError";
import { EvDbPgBossMessageSink } from "@eventualize/postgres-pgboss/EvDbPgBossMessageSink";
import { EvDbPgBossQueues } from "@eventualize/postgres-pgboss/EvDbPgBossQueues";
import { EvDbPgBossUnroutedChannelError } from "@eventualize/postgres-pgboss/EvDbPgBossUnroutedChannelError";

describe("package root import", () => {
  test("Given the package root, When imported, Then it exposes only the public classes, identical to the deep imports", () => {
    assert.deepEqual(
      { ...root },
      {
        EvDbPgBossJobNotInsertedError,
        EvDbPgBossMessageSink,
        EvDbPgBossQueues,
        EvDbPgBossUnroutedChannelError,
      },
    );
  });

  test("Given the package root, When its types are used, Then they describe the public options and job data", () => {
    const orderBy: EvDbPgBossOrderBy = "stream";
    const config: EvDbPgBossQueueConfig = { policy: "key_strict_fifo", orderBy };
    const options: EvDbPgBossMessageSinkOptions = { outboxChannels: ["risk"] };
    const messageType: EvDbPgBossJobData<"Deposit">["messageType"] = "Deposit";

    assert.equal(root.EvDbPgBossQueues.define({ funds: config }).orderByOf("funds"), "stream");
    assert.deepEqual(options.outboxChannels, ["risk"]);
    assert.equal(messageType, "Deposit");
  });
});
