import { type Alepha, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { expect } from "vitest";

import {
  $entity,
  $repository,
  DbEntityNotFoundError,
  DbForeignKeyError,
  db,
} from "../core/index.ts";

const entity = $entity({
  name: "test_entity",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    deletedAt: db.deletedAt(),
    name: z.text().optional(),
  }),
});

class App {
  repository = $repository(entity);
}

const setup = async (alepha: Alepha) => {
  const app = alepha.inject(App);
  await alepha.start();
  const now = alepha.inject(DateTimeProvider).pause();
  return {
    repository: app.repository,
    now: now.toISOString(),
  };
};

export const testSoftDeleteUpdatesInsteadOfDelete = async (alepha: Alepha) => {
  const { repository, now } = await setup(alepha);

  await repository.createMany([{}, {}]);
  const entities = await repository.findMany();
  expect(entities.length).toEqual(2);
  expect(await repository.count()).toEqual(2);

  await repository.deleteById(entities[0].id);
  expect(await repository.count()).toEqual(1);
  expect(await repository.findMany()).toEqual([{ id: entities[1].id }]);

  expect(await repository.count({}, { force: true })).toEqual(2);
  const all = await repository.findMany({}, { force: true });
  expect(all).toEqual(
    expect.arrayContaining([
      { id: entities[1].id },
      { id: entities[0].id, deletedAt: now },
    ]),
  );
};

const chainedOwners = $entity({
  name: "test_chained_owners",
  schema: z.object({ id: db.primaryKey(z.integer()).describe("the key") }),
});

const chained = $entity({
  name: "test_chained",
  schema: z.object({
    id: db.primaryKey(z.integer()).describe("the key"),
    version: db.version().describe("moves at each save"),
    ownerId: db
      .ref(z.integer(), () => chainedOwners.cols.id)
      .min(1)
      .describe("who owns it"),
    label: db.default(z.text(), "none").min(1).describe("a label"),
    deletedAt: db.deletedAt().describe("when it was deleted"),
  }),
});

class ChainedApp {
  owners = $repository(chainedOwners);
  rows = $repository(chained);
}

/**
 * What the columns do in the database once `.describe()` or `.min()` follows
 * the helper: the key is generated, the reference refuses an orphan, the
 * default fills in, the version moves and a delete only marks the row.
 */
export const testChainedColumnsKeepTheirRole = async (alepha: Alepha) => {
  const app = alepha.inject(ChainedApp);
  await alepha.start();
  const now = alepha.inject(DateTimeProvider).pause().toISOString();

  const owner = await app.owners.create({});
  const row = await app.rows.create({ ownerId: owner.id });
  expect(row).toMatchObject({ label: "none", version: 0 });
  await expect(app.rows.create({ ownerId: 999 })).rejects.toThrow(
    DbForeignKeyError,
  );

  row.label = "changed";
  await app.rows.save(row);
  expect((await app.rows.getById(row.id)).version).toBe(1);

  await app.rows.deleteById(row.id);
  expect(await app.rows.count()).toBe(0);
  expect(await app.rows.findMany({}, { force: true })).toMatchObject([
    { id: row.id, deletedAt: now },
  ]);
};

export const testNoUpdateIfAlreadyDeleted = async (alepha: Alepha) => {
  const { repository, now } = await setup(alepha);
  await repository.createMany([{}, {}]);
  const entities = await repository.findMany();
  const it = entities[0];
  await repository.destroy(it);
  it.name = "Toby";
  await expect(() => repository.save(it)).rejects.toThrow(
    DbEntityNotFoundError,
  );
  await repository.save(it, { force: true });
  expect(await repository.getById(it.id, { force: true })).toEqual({
    id: it.id,
    deletedAt: now,
    name: "Toby",
  });
};

export const testAggregateExcludesSoftDeleted = async (alepha: Alepha) => {
  const { repository } = await setup(alepha);
  await repository.createMany([{}, {}]);
  const entities = await repository.findMany();
  await repository.deleteById(entities[0].id);

  // An aggregate with NO where clause must still exclude soft-deleted rows.
  const result = await repository.aggregate({
    select: { id: { count: true } },
  });
  expect(Number(result[0].id.count)).toEqual(1);

  // ...unless force is set.
  const forced = await repository.aggregate(
    { select: { id: { count: true } } },
    { force: true },
  );
  expect(Number(forced[0].id.count)).toEqual(2);
};

export const testForceDelete = async (alepha: Alepha) => {
  const { repository } = await setup(alepha);
  await repository.createMany([{}, {}]);
  const entities = await repository.findMany();
  const it = entities[0];
  await repository.destroy(it);
  expect(await repository.count()).toEqual(1);
  expect(await repository.count({}, { force: true })).toEqual(2);
  await repository.destroy(it, { force: true });
  expect(await repository.count()).toEqual(1);
  expect(await repository.count({}, { force: true })).toEqual(1);
};
