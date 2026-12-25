import { $hook, Alepha, z } from "alepha";
import { describe, expect, it } from "vitest";

import { $entity, $relations, $repository, db } from "../core/index.ts";

const teams = $entity({
  name: "test_rqb_scope_teams",
  schema: z.object({
    id: db.primaryKey(z.integer(), {}, { mode: "byDefault" }),
    name: z.text(),
    deletedAt: db.deletedAt(),
  }),
});

const players = $entity({
  name: "test_rqb_scope_players",
  schema: z.object({
    id: db.primaryKey(z.integer(), {}, { mode: "byDefault" }),
    name: z.text(),
    teamId: db.ref(z.integer(), () => teams.cols.id),
    deletedAt: db.deletedAt(),
  }),
});

const cups = $entity({
  name: "test_rqb_scope_cups",
  schema: z.object({
    id: db.primaryKey(z.integer(), {}, { mode: "byDefault" }),
    title: z.text(),
  }),
});

const entries = $entity({
  name: "test_rqb_scope_entries",
  schema: z.object({
    id: db.primaryKey(z.integer(), {}, { mode: "byDefault" }),
    teamId: db.ref(z.integer(), () => teams.cols.id),
    cupId: db.ref(z.integer(), () => cups.cols.id),
  }),
});

const relations = $relations({ teams, players, cups, entries }, (r) => ({
  teams: {
    players: r.many.players({ from: r.teams.id, to: r.players.teamId }),
    cups: r.many.cups({
      from: r.teams.id.through(r.entries.teamId),
      to: r.cups.id.through(r.entries.cupId),
    }),
  },
  players: {
    team: r.one.teams({ from: r.players.teamId, to: r.teams.id }),
  },
}));

class App {
  teams = $repository(relations, "teams");
  players = $repository(relations, "players");
  cups = $repository(cups);
  entries = $repository(entries);

  public readonly read: string[] = [];

  onRead = $hook({
    on: "repository:read:before",
    handler: ({ tableName }) => {
      this.read.push(tableName);
    },
  });
}

const boot = async () => {
  const alepha = Alepha.create({
    env: { DATABASE_URL: "sqlite://:memory:" },
  });
  const app = alepha.inject(App);
  await alepha.start();

  await app.teams.create({
    data: {
      name: "Rovers",
      players: { create: [{ name: "Ana" }, { name: "Bo" }] },
      cups: { create: [{ title: "Spring Cup" }] },
    },
  });
  app.read.length = 0;
  return app;
};

describe("the tables a relational read announces", () => {
  it("names the table a relation filter reaches", async () => {
    const app = await boot();

    const rows = await app.teams.findMany({
      where: { name: { eq: "Rovers" }, players: { name: { eq: "Ana" } } },
    });

    expect(rows).toHaveLength(1);
    expect(app.read).toEqual([teams.name, players.name]);
  });

  it("names every table of a nested filter, each once", async () => {
    const app = await boot();

    const rows = await app.players.findMany({
      where: { team: { cups: { title: { eq: "Spring Cup" } }, players: {} } },
    });

    expect(rows).toHaveLength(2);
    expect(app.read).toEqual([
      players.name,
      teams.name,
      entries.name,
      cups.name,
    ]);
  });

  it("names the junction of a many-to-many include", async () => {
    const app = await boot();

    const [team] = await app.teams.findMany({ include: { cups: true } });

    expect(team.cups.map((it) => it.title)).toEqual(["Spring Cup"]);
    expect(app.read).toEqual([teams.name, entries.name, cups.name]);
  });

  it("names the tables of a filter inside an include", async () => {
    const app = await boot();

    await app.players.findMany({
      include: { team: { where: { cups: {} } } },
    });

    expect(app.read).toEqual([
      players.name,
      teams.name,
      entries.name,
      cups.name,
    ]);
  });
});

describe("force on a relational read", () => {
  it("un-hides the root rows and not the rows of its relation filters", async () => {
    const app = await boot();
    await app.players.deleteMany({ where: { name: { eq: "Ana" } } });
    const filter = (name: string) => ({
      where: { players: { name: { eq: name } } },
    });

    // Ana is soft-deleted: the team does not match through her.
    expect(await app.teams.findMany(filter("Ana"))).toHaveLength(0);
    expect(
      await app.teams.findMany(filter("Ana"), { force: true }),
    ).toHaveLength(0);

    await app.teams.deleteMany({ where: { name: { eq: "Rovers" } } });

    // The team is too: `force` still reaches it, through a player who is not.
    expect(await app.teams.findMany(filter("Bo"))).toHaveLength(0);
    expect(
      await app.teams.findMany(filter("Bo"), { force: true }),
    ).toHaveLength(1);
  });
});
