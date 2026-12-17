import { Alepha } from "alepha";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { describe, it } from "vitest";

import { DatabaseProvider } from "../core/index.ts";
import {
  testAfterCommitDiscardedOnRollback,
  testAfterCommitIsolation,
  testAfterCommitWaitsForOutermostCommit,
  testAfterCommitWithoutTransaction,
  testBypassImplicitTx,
  testComposeWithMiddleware,
  testConcurrentTransactionals,
  testDatabaseProviderTransactional,
  testDrainAfterCommitRunsAllCallbacksOnError,
  testInTransactionAndBestEffortAfterCommit,
  testNesting,
  testRepositoryTransactionAsyncRollback,
  testRawQueryRollsBack,
  testRollbackOnError,
  testSecondWriteThrows,
  testWrapsInTransaction,
} from "./$transactional-tests.ts";

describe("$transactional", () => {
  it("should wrap handler in a database transaction (sqlite)", async () => {
    await testWrapsInTransaction(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("should wrap handler in a database transaction (postgres)", async () => {
    await testWrapsInTransaction(Alepha.create().with(AlephaOrmTestPostgres));
  });

  it("should rollback all operations on error (sqlite)", async () => {
    await testRollbackOnError(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("should rollback all operations on error (postgres)", async () => {
    await testRollbackOnError(Alepha.create().with(AlephaOrmTestPostgres));
  });

  describe("DATABASE_TRANSACTIONS=false", () => {
    it("keeps the first write when the second throws, as D1 does (sqlite)", async ({
      expect,
    }) => {
      const names = await testSecondWriteThrows(
        Alepha.create({
          env: {
            DATABASE_URL: "sqlite://:memory:",
            DATABASE_TRANSACTIONS: false,
          },
        }),
      );
      expect(names.sort()).toEqual(["first", "second"]);
    });

    it("keeps nothing with transactions on (sqlite)", async ({ expect }) => {
      const names = await testSecondWriteThrows(
        Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
      );
      expect(names).toEqual([]);
    });

    it("runs the body bare and afterCommit at once", async ({ expect }) => {
      const alepha = Alepha.create({
        env: {
          DATABASE_URL: "sqlite://:memory:",
          DATABASE_TRANSACTIONS: false,
        },
      });
      const provider = alepha.inject(DatabaseProvider);
      await alepha.start();

      const ran: string[] = [];
      await provider.transactional(async () => {
        await provider.afterCommit(() => {
          ran.push("after");
        });
        ran.push("body");
      });

      expect(provider.supportsTransactions).toBe(false);
      expect(ran).toEqual(["after", "body"]);
    });

    it("is ignored outside a test run", ({ expect }) => {
      const alepha = Alepha.create({
        env: {
          NODE_ENV: "production",
          DATABASE_URL: "sqlite://:memory:",
          DATABASE_TRANSACTIONS: false,
        },
      });

      expect(alepha.inject(DatabaseProvider).supportsTransactions).toBe(true);
    });
  });

  it("rolls back a raw query() UPDATE with the block (sqlite)", async () => {
    await testRawQueryRollsBack(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("rolls back a raw query() UPDATE with the block (postgres)", async () => {
    await testRawQueryRollsBack(Alepha.create().with(AlephaOrmTestPostgres));
  });

  it("should support nesting / reuse outer tx (sqlite)", async () => {
    await testNesting(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("should support nesting / reuse outer tx (postgres)", async () => {
    await testNesting(Alepha.create().with(AlephaOrmTestPostgres));
  });

  it("should compose with other middleware (sqlite)", async () => {
    await testComposeWithMiddleware(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("should compose with other middleware (postgres)", async () => {
    await testComposeWithMiddleware(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  // A single SQLite connection keeps both writes inside the active transaction.
  it("tx: null participates in the active SQLite transaction", async () => {
    await testBypassImplicitTx(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
      false,
    );
  });
  it("should bypass implicit tx with tx: null (postgres)", async () => {
    await testBypassImplicitTx(Alepha.create().with(AlephaOrmTestPostgres));
  });

  it("Repository.transaction rolls back async work (sqlite)", async () => {
    await testRepositoryTransactionAsyncRollback(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("Repository.transaction rolls back async work (postgres)", async () => {
    await testRepositoryTransactionAsyncRollback(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  it("concurrent transactional blocks are serialized (sqlite)", async () => {
    await testConcurrentTransactionals(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("concurrent transactional blocks are serialized (postgres)", async () => {
    await testConcurrentTransactionals(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  it("should work with DatabaseProvider.transactional() directly (sqlite)", async () => {
    await testDatabaseProviderTransactional(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("should work with DatabaseProvider.transactional() directly (postgres)", async () => {
    await testDatabaseProviderTransactional(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  it("afterCommit waits for the outermost commit (sqlite)", async () => {
    await testAfterCommitWaitsForOutermostCommit(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("afterCommit waits for the outermost commit (postgres)", async () => {
    await testAfterCommitWaitsForOutermostCommit(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  it("afterCommit is discarded on rollback (sqlite)", async () => {
    await testAfterCommitDiscardedOnRollback(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("afterCommit is discarded on rollback (postgres)", async () => {
    await testAfterCommitDiscardedOnRollback(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  // Postgres only: on the single sqlite connection, transaction B queues on
  // the mutex behind the deliberately-held-open A, which this test's promise
  // gating would turn into a deadlock. Queue isolation is context-based, not
  // driver-based, so one driver proves it.
  it("afterCommit queues are isolated across concurrent transactions (postgres)", async () => {
    await testAfterCommitIsolation(Alepha.create().with(AlephaOrmTestPostgres));
  });

  it("afterCommit runs immediately outside a transaction (sqlite)", async () => {
    await testAfterCommitWithoutTransaction(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("afterCommit runs immediately outside a transaction (postgres)", async () => {
    await testAfterCommitWithoutTransaction(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  it("inTransaction and bestEffort afterCommit work inside and outside tx (sqlite)", async () => {
    await testInTransactionAndBestEffortAfterCommit(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("inTransaction and bestEffort afterCommit work inside and outside tx (postgres)", async () => {
    await testInTransactionAndBestEffortAfterCommit(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });

  it("drainAfterCommit runs all callbacks and cache invalidation even when one throws (sqlite)", async () => {
    await testDrainAfterCommitRunsAllCallbacksOnError(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("drainAfterCommit runs all callbacks and cache invalidation even when one throws (postgres)", async () => {
    await testDrainAfterCommitRunsAllCallbacksOnError(
      Alepha.create().with(AlephaOrmTestPostgres),
    );
  });
});
