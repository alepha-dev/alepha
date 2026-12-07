import { Alepha, z } from "alepha";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { describe, expect, it } from "vitest";

import {
  $entity,
  $repository,
  DatabaseProvider,
  DbColumnNotFoundError,
  DbConflictError,
  DbConnectionError,
  DbDeadlockError,
  DbErrorParser,
  DbError,
  DbForeignKeyError,
  DbNotNullError,
  DbTableNotFoundError,
  DbTooManyParametersError,
  db,
  sql,
} from "../core/index.ts";
import {
  NodeSqliteProvider,
  nodeSqliteOptions,
} from "../core/providers/drivers/NodeSqliteProvider.ts";

/**
 * Database Error Tests
 *
 * The errors a repository raises in place of a driver's own: a conflict, a
 * foreign key, a not-null, a deadlock, a connection, a missing table or
 * column, a version mismatch and a statement binding too many parameters,
 * with the message and the properties a caller reads.
 *
 * Both PostgreSQL and SQLite are tested.
 */
describe("Database Error Tests", () => {
  // Parent entity (referenced by child)
  const parents = $entity({
    name: "error_test_parents",
    schema: z.object({
      id: db.primaryKey(z.integer()),
      name: z.text(),
      email: z.text(),
    }),
    indexes: [{ column: "email", unique: true }],
  });

  // Child entity (references parent) - using RESTRICT (no cascade) to test FK errors
  const children = $entity({
    name: "error_test_children",
    schema: z.object({
      id: db.primaryKey(z.integer()),
      parentId: z.integer(), // Plain integer, no db.ref() to avoid cascade
      name: z.text(),
    }),
    foreignKeys: [
      {
        columns: ["parentId"],
        foreignColumns: [() => parents.cols.id],
      },
    ],
  });

  // Entity with required fields for NOT NULL tests
  const requiredFields = $entity({
    name: "error_test_required",
    schema: z.object({
      id: db.primaryKey(z.integer()),
      requiredName: z.text(), // NOT NULL by default
      optionalNote: z.text().optional(), // Nullable
    }),
  });

  class App {
    parents = $repository(parents);
    children = $repository(children);
    required = $repository(requiredFields);
  }

  describe("PostgreSQL", () => {
    describe("DbConflictError", () => {
      it("should throw DbConflictError on unique constraint violation", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        // Create first entity
        await app.parents.create({
          name: "Alice",
          email: "alice@example.com",
        });

        // Try to create duplicate
        try {
          await app.parents.create({
            name: "Alice Clone",
            email: "alice@example.com", // Same email - should conflict
          });
          expect.fail("Should have thrown DbConflictError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbConflictError);
          expect((error as DbConflictError).status).toBe(409);
          expect((error as DbConflictError).name).toBe("DB_CONFLICT");
        }
      });

      it("should throw DbConflictError on update causing unique violation", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        // Create two entities
        const alice = await app.parents.create({
          name: "Alice",
          email: "alice@example.com",
        });

        await app.parents.create({
          name: "Bob",
          email: "bob@example.com",
        });

        // Try to update Alice's email to Bob's email
        try {
          await app.parents.updateById(alice.id, {
            email: "bob@example.com",
          });
          expect.fail("Should have thrown DbConflictError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbConflictError);
          expect((error as DbConflictError).status).toBe(409);
        }
      });
    });

    describe("DbForeignKeyError", () => {
      it("should throw DbForeignKeyError when deleting referenced entity", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        // Create parent
        const parent = await app.parents.create({
          name: "Parent",
          email: "parent@example.com",
        });

        // Create child referencing parent
        await app.children.create({
          parentId: parent.id,
          name: "Child",
        });

        // Try to delete parent (should fail due to FK constraint)
        try {
          await app.parents.deleteById(parent.id);
          expect.fail("Should have thrown DbForeignKeyError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbForeignKeyError);
          expect((error as DbForeignKeyError).status).toBe(409);
          expect((error as DbForeignKeyError).name).toBe("DB_FOREIGN_KEY");
          expect((error as DbForeignKeyError).message).toContain(
            "Cannot delete",
          );
          expect((error as DbForeignKeyError).message).toContain(
            "error_test_parents",
          );
          // PostgreSQL provides the referencing table name
          expect((error as DbForeignKeyError).data.referencingTable).toBe(
            "error_test_children",
          );
        }
      });

      it("should include constraint name in DbForeignKeyError", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        const parent = await app.parents.create({
          name: "Parent2",
          email: "parent2@example.com",
        });

        await app.children.create({
          parentId: parent.id,
          name: "Child2",
        });

        try {
          await app.parents.deleteById(parent.id);
          expect.fail("Should have thrown DbForeignKeyError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbForeignKeyError);
          // PostgreSQL provides the constraint name
          expect(
            (error as DbForeignKeyError).data.constraintName,
          ).toBeDefined();
          expect((error as DbForeignKeyError).data.constraintName).toContain(
            "parent_id",
          );
        }
      });

      it("should allow delete after removing referencing entities", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        const parent = await app.parents.create({
          name: "Parent3",
          email: "parent3@example.com",
        });

        const child = await app.children.create({
          parentId: parent.id,
          name: "Child3",
        });

        // Delete child first
        await app.children.deleteById(child.id);

        // Now parent can be deleted
        const deleted = await app.parents.deleteById(parent.id);
        expect(deleted).toContain(parent.id);
      });
    });

    describe("DbNotNullError", () => {
      it("should throw DbNotNullError when inserting null into required field via raw SQL", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        // Use raw SQL to bypass ORM validation and trigger actual NOT NULL constraint
        try {
          await app.required.query(
            sql`INSERT INTO ${app.required.table} (required_name) VALUES (${sql.raw("NULL")})`,
          );
          expect.fail("Should have thrown DbNotNullError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbNotNullError);
          expect((error as DbNotNullError).status).toBe(400);
          expect((error as DbNotNullError).name).toBe("DB_NOT_NULL");
          expect((error as DbNotNullError).data.column).toBe("required_name");
          expect((error as DbNotNullError).message).toContain("cannot be null");
        }
      });
    });

    describe("DbTableNotFoundError", () => {
      it("should throw DbTableNotFoundError for non-existent table", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        try {
          await app.parents.query(sql`SELECT * FROM non_existent_table_xyz`);
          expect.fail("Should have thrown DbTableNotFoundError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbTableNotFoundError);
          expect((error as DbTableNotFoundError).status).toBe(500);
          expect((error as DbTableNotFoundError).data.table).toBe(
            "non_existent_table_xyz",
          );
          expect((error as DbTableNotFoundError).message).toContain(
            "does not exist",
          );
        }
      });
    });

    /**
     * `count()` and `paginate()`'s count half were the two statements in
     * `Repository` with no `handleError` around them.
     *
     * Errors #325 and #326 are the same incident through two routes, in the
     * same millisecond: #325 came through `findMany`, classified and
     * scrubbed; #326 came through the count as a raw
     * `DrizzleQueryError: Failed query: select count(*) from "quests"
     * where ... params: 1,1`. On a filtered query those bound values are
     * whatever the caller filtered on, and they were published into the
     * error inbox verbatim.
     */
    describe("the count paths are wrapped like every sibling statement", () => {
      const withDroppedTable = async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        // The statement has to fail at the DRIVER, so the table goes out from
        // under the repository. Children first: it holds the foreign key.
        await app.parents.query(
          sql`DROP TABLE ${sql.raw("error_test_children")}`,
        );
        await app.parents.query(
          sql`DROP TABLE ${sql.raw("error_test_parents")}`,
        );
        return app;
      };

      it("count() raises a classified DbError carrying no SQL or parameters", async () => {
        const app = await withDroppedTable();

        try {
          await app.parents.count({ email: "someone@example.com" });
          expect.fail("Should have thrown");
        } catch (error) {
          // Classified, which is the half `handleError` adds beyond
          // scrubbing: it runs `DbTimeoutError.from` first because drizzle
          // demotes the driver error to `cause`, so an unwrapped count
          // reported a retryable timeout as an unclassified 500.
          expect(error).toBeInstanceOf(DbError);
          expect(error).toBeInstanceOf(DbTableNotFoundError);

          // And scrubbed. `message` is what reporting publishes: the raw
          // error's text is still reachable through `cause` for a debugger.
          const message = (error as Error).message;
          expect(message).not.toMatch(/params:/i);
          expect(message).not.toMatch(/select /i);
          expect(message).not.toContain("someone@example.com");
        }
      });

      it("paginate()'s count half behaves like the findMany half beside it", async () => {
        // Both tasks sit in one `Promise.all`; only one of them was wrapped,
        // so the same failure reported in two different shapes depending on
        // which task lost the race.
        const app = await withDroppedTable();

        await expect(
          app.parents.paginate({}, {}, { count: true }),
        ).rejects.toBeInstanceOf(DbError);
      });
    });

    describe("DbColumnNotFoundError", () => {
      it("should throw DbColumnNotFoundError for non-existent column", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        try {
          await app.parents.query(
            sql`SELECT ${sql.raw("non_existent_column_xyz")} FROM ${app.parents.table}`,
          );
          expect.fail("Should have thrown DbColumnNotFoundError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbColumnNotFoundError);
          expect((error as DbColumnNotFoundError).status).toBe(500);
          expect((error as DbColumnNotFoundError).data.column).toBe(
            "non_existent_column_xyz",
          );
        }
      });

      it("should throw DbColumnNotFoundError when the message also names a relation", async () => {
        const alepha = Alepha.create().with(AlephaOrmTestPostgres);
        const app = alepha.inject(App);
        await alepha.start();

        try {
          // On a write, postgres says `column "x" of relation "y" does not
          // exist`, which contains both "does not exist" and "relation", so
          // it matched the table branch first and was reported as a missing
          // TABLE. The one message that names the column was the one that
          // hid it.
          await app.parents.query(
            sql`INSERT INTO ${app.parents.table} (${sql.raw("non_existent_column_xyz")}) VALUES ('x')`,
          );
          expect.fail("Should have thrown DbColumnNotFoundError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbColumnNotFoundError);
          expect((error as DbColumnNotFoundError).data.column).toBe(
            "non_existent_column_xyz",
          );
        }
      });
    });
  });

  describe("SQLite", () => {
    describe("DbConflictError", () => {
      it("should throw DbConflictError on unique constraint violation", async () => {
        const alepha = Alepha.create().with({
          provide: DatabaseProvider,
          use: NodeSqliteProvider,
        });

        alepha.store.mut(nodeSqliteOptions, (old) => ({
          ...old,
          path: "sqlite://:memory:",
        }));

        const app = alepha.inject(App);
        await alepha.start();

        // Create first entity
        await app.parents.create({
          name: "SQLite Alice",
          email: "sqlite_alice@example.com",
        });

        // Try to create duplicate
        try {
          await app.parents.create({
            name: "SQLite Alice Clone",
            email: "sqlite_alice@example.com",
          });
          expect.fail("Should have thrown DbConflictError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbConflictError);
          expect((error as DbConflictError).status).toBe(409);
        }
      });
    });

    describe("DbForeignKeyError", () => {
      it("should throw DbForeignKeyError when deleting referenced entity", async () => {
        const alepha = Alepha.create().with({
          provide: DatabaseProvider,
          use: NodeSqliteProvider,
        });

        alepha.store.mut(nodeSqliteOptions, (old) => ({
          ...old,
          path: "sqlite://:memory:",
        }));

        const app = alepha.inject(App);
        await alepha.start();

        // Create parent
        const parent = await app.parents.create({
          name: "SQLite Parent",
          email: "sqlite_parent@example.com",
        });

        // Create child referencing parent
        await app.children.create({
          parentId: parent.id,
          name: "SQLite Child",
        });

        // Try to delete parent (should fail due to FK constraint)
        try {
          await app.parents.deleteById(parent.id);
          expect.fail("Should have thrown DbForeignKeyError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbForeignKeyError);
          expect((error as DbForeignKeyError).status).toBe(409);
          expect((error as DbForeignKeyError).name).toBe("DB_FOREIGN_KEY");
          // SQLite reports a bare "FOREIGN KEY constraint failed" with no
          // direction, so the message names both possibilities rather than
          // asserting a DELETE that may not have happened.
          expect((error as DbForeignKeyError).message).toContain(
            "Foreign key constraint failed",
          );
          // SQLite doesn't provide the referencing table name in error
          expect((error as DbForeignKeyError).message).toContain(
            "error_test_parents",
          );
        }
      });

      it("should have generic message for SQLite (no table name available)", async () => {
        const alepha = Alepha.create().with({
          provide: DatabaseProvider,
          use: NodeSqliteProvider,
        });

        alepha.store.mut(nodeSqliteOptions, (old) => ({
          ...old,
          path: "sqlite://:memory:",
        }));

        const app = alepha.inject(App);
        await alepha.start();

        const parent = await app.parents.create({
          name: "SQLite Parent2",
          email: "sqlite_parent2@example.com",
        });

        await app.children.create({
          parentId: parent.id,
          name: "SQLite Child2",
        });

        try {
          await app.parents.deleteById(parent.id);
          expect.fail("Should have thrown DbForeignKeyError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbForeignKeyError);
          // SQLite doesn't provide constraint name or referencing table
          expect(
            (error as DbForeignKeyError).data.referencingTable,
          ).toBeUndefined();
          expect(
            (error as DbForeignKeyError).data.constraintName,
          ).toBeUndefined();
          // Message should mention "another entity" since table name is unknown
          expect((error as DbForeignKeyError).message).toContain(
            "another entity",
          );
        }
      });
    });

    describe("DbNotNullError", () => {
      it("should throw DbNotNullError when inserting null into required field via raw SQL", async () => {
        const alepha = Alepha.create().with({
          provide: DatabaseProvider,
          use: NodeSqliteProvider,
        });

        alepha.store.mut(nodeSqliteOptions, (old) => ({
          ...old,
          path: "sqlite://:memory:",
        }));

        const app = alepha.inject(App);
        await alepha.start();

        // Use raw SQL to bypass ORM validation and trigger actual NOT NULL constraint
        try {
          await app.required.query(
            sql`INSERT INTO ${app.required.table} (required_name) VALUES (${sql.raw("NULL")})`,
          );
          expect.fail("Should have thrown DbNotNullError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbNotNullError);
          expect((error as DbNotNullError).status).toBe(400);
          // SQLite includes table.column format
          expect((error as DbNotNullError).data.column).toBe("required_name");
          expect((error as DbNotNullError).message).toContain("cannot be null");
        }
      });
    });

    describe("DbTableNotFoundError", () => {
      it("should throw DbTableNotFoundError for non-existent table", async () => {
        const alepha = Alepha.create().with({
          provide: DatabaseProvider,
          use: NodeSqliteProvider,
        });

        alepha.store.mut(nodeSqliteOptions, (old) => ({
          ...old,
          path: "sqlite://:memory:",
        }));

        const app = alepha.inject(App);
        await alepha.start();

        try {
          await app.parents.query(sql`SELECT * FROM non_existent_table_xyz`);
          expect.fail("Should have thrown DbTableNotFoundError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbTableNotFoundError);
          expect((error as DbTableNotFoundError).data.table).toBe(
            "non_existent_table_xyz",
          );
        }
      });
    });

    describe("DbColumnNotFoundError", () => {
      it("should throw DbColumnNotFoundError for non-existent column", async () => {
        const alepha = Alepha.create().with({
          provide: DatabaseProvider,
          use: NodeSqliteProvider,
        });

        alepha.store.mut(nodeSqliteOptions, (old) => ({
          ...old,
          path: "sqlite://:memory:",
        }));

        const app = alepha.inject(App);
        await alepha.start();

        try {
          await app.parents.query(
            sql`SELECT ${sql.raw("non_existent_column_xyz")} FROM ${app.parents.table}`,
          );
          expect.fail("Should have thrown DbColumnNotFoundError");
        } catch (error) {
          expect(error).toBeInstanceOf(DbColumnNotFoundError);
          expect((error as DbColumnNotFoundError).data.column).toBe(
            "non_existent_column_xyz",
          );
        }
      });
    });
  });

  describe("Error Properties", () => {
    it("DbConflictError should have correct properties", async () => {
      const error = new DbConflictError("Test conflict");
      expect(error.name).toBe("DB_CONFLICT");
      expect(error.status).toBe(409);
      expect(error.message).toBe("Test conflict");
    });

    it("DbForeignKeyError should have correct properties", async ({
      expect,
    }) => {
      const error = new DbForeignKeyError(
        {
          referencingTable: "child_table",
          constraintName: "child_parent_id_fk",
        },
        { message: "Test FK error" },
      );
      expect(error.name).toBe("DB_FOREIGN_KEY");
      expect(error.status).toBe(409);
      expect(error.message).toBe("Test FK error");
      expect(error.data.referencingTable).toBe("child_table");
      expect(error.data.constraintName).toBe("child_parent_id_fk");
    });

    it("DbErrorParser.foreignKey should parse PostgreSQL error", async ({
      expect,
    }) => {
      const dbError = new Error(
        'update or delete on table "query_item" violates foreign key constraint "reporting_alert_query_id_fk" on table "reporting_alert"',
      );

      const error = new DbErrorParser().foreignKey(dbError, "query_item");

      expect(error.message).toBe(
        "Cannot delete query_item: it is referenced by reporting_alert",
      );
      expect(error.data.referencingTable).toBe("reporting_alert");
      expect(error.data.constraintName).toBe("reporting_alert_query_id_fk");
    });

    it("DbErrorParser.foreignKey reports a dangling reference as a write, not a delete", async ({
      expect,
    }) => {
      // An INSERT/UPDATE naming a row that does not exist is the other
      // direction of the same constraint; calling it "Cannot delete" sent
      // readers looking for a delete that never happened.
      const dbError = new Error(
        'insert or update on table "reporting_alert" violates foreign key constraint "reporting_alert_query_id_fk" on table "query_item"' +
          ': Key (query_id)=(42) is not present in table "query_item".',
      );

      const error = new DbErrorParser().foreignKey(dbError, "reporting_alert");

      expect(error.message).toBe(
        "Cannot write reporting_alert: it references a row that does not exist in query_item",
      );
    });

    it("DbErrorParser.foreignKey should handle SQLite error", async ({
      expect,
    }) => {
      const sqliteError = new Error("FOREIGN KEY constraint failed");

      const error = new DbErrorParser().foreignKey(sqliteError, "parent_table");

      expect(error.message).toBe(
        "Foreign key constraint failed on parent_table: it either references a missing row, or is still referenced by another entity",
      );
      expect(error.data.referencingTable).toBeUndefined();
      expect(error.data.constraintName).toBeUndefined();
    });

    // DbNotNullError tests
    it("DbNotNullError should have correct properties", async () => {
      const error = new DbNotNullError(
        {
          column: "email",
          table: "users",
        },
        { message: "Test not null" },
      );
      expect(error.name).toBe("DB_NOT_NULL");
      expect(error.status).toBe(400);
      expect(error.data.column).toBe("email");
      expect(error.data.table).toBe("users");
    });

    it("DbErrorParser.notNull should parse PostgreSQL error", async ({
      expect,
    }) => {
      const dbError = new Error(
        'null value in column "email" of relation "users" violates not-null constraint',
      );

      const error = new DbErrorParser().notNull(dbError, "users");

      expect(error.message).toBe("Column 'email' in 'users' cannot be null");
      expect(error.data.column).toBe("email");
      expect(error.data.table).toBe("users");
    });

    it("DbErrorParser.notNull should parse SQLite error", async ({
      expect,
    }) => {
      const sqliteError = new Error("NOT NULL constraint failed: users.email");

      const error = new DbErrorParser().notNull(sqliteError, "users");

      expect(error.message).toBe("Column 'email' in 'users' cannot be null");
      expect(error.data.column).toBe("email");
      expect(error.data.table).toBe("users");
    });

    // DbDeadlockError tests
    it("DbDeadlockError should have correct properties", async () => {
      const error = new DbDeadlockError("Deadlock detected");
      expect(error.name).toBe("DB_DEADLOCK");
      expect(error.status).toBe(409);
      expect(error.data.retryable).toBe(true);
    });

    it("DbErrorParser.deadlock should create error", async ({ expect }) => {
      const dbError = new Error("deadlock detected");

      const error = new DbErrorParser().deadlock(dbError);

      expect(error.message).toContain("deadlock");
      expect(error.data.retryable).toBe(true);
    });

    // DbConnectionError tests
    it("DbConnectionError should have correct properties", async ({
      expect,
    }) => {
      const error = new DbConnectionError(
        {
          errorType: "refused",
          retryable: true,
        },
        { message: "Connection failed" },
      );
      expect(error.name).toBe("DB_CONNECTION");
      expect(error.status).toBe(503);
      expect(error.data.errorType).toBe("refused");
      expect(error.data.retryable).toBe(true);
    });

    it("DbErrorParser.connection should detect connection refused", async ({
      expect,
    }) => {
      const error = new DbErrorParser().connection(
        new Error("connection refused"),
      );
      expect(error.data.errorType).toBe("refused");
      expect(error.data.retryable).toBe(true);
    });

    it("DbErrorParser.connection should detect timeout", async ({ expect }) => {
      const error = new DbErrorParser().connection(
        new Error("connection timed out"),
      );
      expect(error.data.errorType).toBe("timeout");
      expect(error.data.retryable).toBe(true);
    });

    it("DbErrorParser.connection should detect auth failure", async ({
      expect,
    }) => {
      const error = new DbErrorParser().connection(
        new Error("password authentication failed for user"),
      );
      expect(error.data.errorType).toBe("auth");
      expect(error.data.retryable).toBe(false);
    });

    it("DbErrorParser.connection should detect SQLite locked", async ({
      expect,
    }) => {
      const error = new DbErrorParser().connection(
        new Error("database is locked"),
      );
      expect(error.data.errorType).toBe("locked");
      expect(error.data.retryable).toBe(true);
    });

    // DbTableNotFoundError tests
    it("DbTableNotFoundError should have correct properties", async ({
      expect,
    }) => {
      const error = new DbTableNotFoundError(
        {
          table: "users",
        },
        { message: "Table not found" },
      );
      expect(error.name).toBe("DB_TABLE_NOT_FOUND");
      expect(error.status).toBe(500);
      expect(error.data.table).toBe("users");
    });

    it("DbErrorParser.tableNotFound should parse PostgreSQL error", async ({
      expect,
    }) => {
      const dbError = new Error('relation "users" does not exist');

      const error = new DbErrorParser().tableNotFound(dbError);

      expect(error.data.table).toBe("users");
      expect(error.message).toContain("does not exist");
    });

    it("DbErrorParser.tableNotFound should parse SQLite error", async ({
      expect,
    }) => {
      const sqliteError = new Error("no such table: users");

      const error = new DbErrorParser().tableNotFound(sqliteError);

      expect(error.data.table).toBe("users");
      expect(error.message).toContain("does not exist");
    });

    // DbColumnNotFoundError tests
    it("DbColumnNotFoundError should have correct properties", async ({
      expect,
    }) => {
      const error = new DbColumnNotFoundError(
        {
          column: "email",
          table: "users",
        },
        { message: "Column not found" },
      );
      expect(error.name).toBe("DB_COLUMN_NOT_FOUND");
      expect(error.status).toBe(500);
      expect(error.data.column).toBe("email");
      expect(error.data.table).toBe("users");
    });

    it("DbErrorParser.columnNotFound should parse PostgreSQL error", async ({
      expect,
    }) => {
      const dbError = new Error('column "email" does not exist');

      const error = new DbErrorParser().columnNotFound(dbError);

      expect(error.data.column).toBe("email");
    });

    it("DbErrorParser.columnNotFound should parse PostgreSQL error with table", async ({
      expect,
    }) => {
      const dbError = new Error(
        'column "email" of relation "users" does not exist',
      );

      const error = new DbErrorParser().columnNotFound(dbError);

      expect(error.data.column).toBe("email");
      expect(error.data.table).toBe("users");
    });

    it("DbErrorParser.columnNotFound should parse SQLite error", async ({
      expect,
    }) => {
      const sqliteError = new Error("no such column: email");

      const error = new DbErrorParser().columnNotFound(sqliteError);

      expect(error.data.column).toBe("email");
    });

    it("DbErrorParser.columnNotFound should parse SQLite error with table", async ({
      expect,
    }) => {
      const sqliteError = new Error("no such column: users.email");

      const error = new DbErrorParser().columnNotFound(sqliteError);

      expect(error.data.column).toBe("email");
      expect(error.data.table).toBe("users");
    });
  });

  /**
   * The driver ceiling on bound parameters. Classified rather than reproduced:
   * the limit is 100 on Cloudflare D1 and 32766 on the SQLite build these
   * tests run against, so a statement that fails in production runs fine here.
   * `wrapError` is the same entry point every statement's failure takes.
   */
  describe("DbTooManyParametersError", () => {
    const wrap = async (message: string) => {
      const alepha = Alepha.create().with({
        provide: DatabaseProvider,
        use: NodeSqliteProvider,
      });
      alepha.store.mut(nodeSqliteOptions, (old) => ({
        ...old,
        path: "sqlite://:memory:",
      }));
      const app = alepha.inject(App);
      await alepha.start();
      return app.parents.wrapError(new Error(message), "Query select failed");
    };

    it("classifies D1's refusal, which used to read `Query select has failed`", async ({
      expect,
    }) => {
      // Verbatim from error #529, the production incident this exists for.
      const error = await wrap(
        "too many SQL variables at offset 266: SQLITE_ERROR",
      );

      expect(error).toBeInstanceOf(DbTooManyParametersError);
      expect(error).toBeInstanceOf(DbError);
      // The fix is always the same, so the message names it rather than
      // leaving the reader with the generic wrapper's silence.
      expect(error.message).toMatch(/chunk/i);
    });

    it("classifies PostgreSQL's refusal", async ({ expect }) => {
      expect(
        await wrap("extended query has too many parameters"),
      ).toBeInstanceOf(DbTooManyParametersError);
    });

    it("is not retryable: the same statement binds the same count", async ({
      expect,
    }) => {
      const error = await wrap("too many SQL variables");
      expect((error as DbTooManyParametersError).data.retryable).toBe(false);
    });

    it("is a 500: the statement is the code's fault, not the caller's", async ({
      expect,
    }) => {
      const error = await wrap("too many SQL variables");
      expect((error as DbTooManyParametersError).status).toBe(500);
    });

    it("leaves a plain column error alone", async ({ expect }) => {
      const error = await wrap('column "email" does not exist');
      expect(error).not.toBeInstanceOf(DbTooManyParametersError);
      expect(error).toBeInstanceOf(DbColumnNotFoundError);
    });
  });
});
