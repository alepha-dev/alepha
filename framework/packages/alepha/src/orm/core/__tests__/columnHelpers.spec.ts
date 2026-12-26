import { z } from "alepha";
import { describe, expect, it } from "vitest";

import {
  PG_CREATED_AT,
  PG_DEFAULT,
  PG_DELETED_AT,
  PG_IDENTITY,
  PG_PRIMARY_KEY,
  PG_REF,
  PG_UPDATED_AT,
  PG_VERSION,
} from "../constants/PG_SYMBOLS.ts";
import { getAttr, hasAttr } from "../helpers/pgAttr.ts";
import { db } from "../index.ts";

/**
 * Count the zod schema nodes `build` constructs. zod calls
 * `__zod_globalConfig.postProcessor` after building every instance; a schema
 * has `_zod.def.type`, a check does not.
 */
const countNodes = (build: () => unknown): number => {
  const cfg = ((globalThis as any).__zod_globalConfig ??= {});
  const previous = cfg.postProcessor;
  let n = 0;
  cfg.postProcessor = (inst: any) => {
    if (inst?._zod?.def?.type) n++;
    previous?.(inst);
  };
  try {
    build();
  } finally {
    cfg.postProcessor = previous;
  }
  return n;
};

describe("db column helpers", () => {
  it("column helpers keep their attributes", () => {
    const pk = db.primaryKey();
    expect(hasAttr(pk, PG_PRIMARY_KEY)).toBe(true);
    expect(hasAttr(pk, PG_DEFAULT)).toBe(true);

    const identity = { mode: "always" as const };
    const intPk = db.primaryKey(z.integer(), undefined, identity);
    expect(hasAttr(intPk, PG_PRIMARY_KEY)).toBe(true);
    expect(hasAttr(intPk, PG_DEFAULT)).toBe(true);
    expect(getAttr(intPk, PG_IDENTITY)).toEqual(identity);

    const version = db.version();
    expect(hasAttr(version, PG_VERSION)).toBe(true);
    expect(hasAttr(version, PG_DEFAULT)).toBe(true);
    expect(z.schema.defaultValue(version)).toBe(0);

    const createdAt = db.createdAt();
    expect(hasAttr(createdAt, PG_CREATED_AT)).toBe(true);
    expect(hasAttr(createdAt, PG_DEFAULT)).toBe(true);
    const updatedAt = db.updatedAt();
    expect(hasAttr(updatedAt, PG_UPDATED_AT)).toBe(true);
    expect(hasAttr(updatedAt, PG_DEFAULT)).toBe(true);
    expect(z.toJSONSchema(createdAt)).toEqual(z.toJSONSchema(updatedAt));
    expect(z.toJSONSchema(createdAt)).toMatchObject({
      type: "string",
      format: "date-time",
    });

    const deletedAt = db.deletedAt();
    expect(hasAttr(deletedAt, PG_DELETED_AT)).toBe(true);
    expect(z.schema.isOptional(deletedAt)).toBe(true);
  });

  it("caller schemas stay untouched", () => {
    const shared = z.uuid();
    const ref = db.ref(shared, () => ({}));
    expect(ref).not.toBe(shared);
    expect(hasAttr(ref, PG_REF)).toBe(true);
    expect(hasAttr(shared, PG_REF)).toBe(false);

    const slug = z.text();
    const pk = db.primaryKey(slug);
    expect(pk).not.toBe(slug);
    expect(hasAttr(pk, PG_PRIMARY_KEY)).toBe(true);
    expect(hasAttr(slug, PG_PRIMARY_KEY)).toBe(false);

    const withDefault = db.default(shared, "x");
    expect(withDefault).not.toBe(shared);
    expect(hasAttr(shared, PG_DEFAULT)).toBe(false);
  });

  it("keep their attributes through every method that builds a new schema (#Q6399)", () => {
    const chains: Record<string, (column: any) => any> = {
      describe: (it) => it.describe("a column"),
      meta: (it) => it.meta({ secret: true }),
      refine: (it) => it.refine(() => true),
      superRefine: (it) => it.superRefine(() => {}),
      min: (it) => it.min(1),
      max: (it) => it.max(40),
      "describe, then min": (it) => it.describe("a column").min(1),
      "min, then optional": (it) => it.min(1).optional(),
    };
    const columns: Record<string, [column: any, attrs: any[]]> = {
      primaryKey: [db.primaryKey(), [PG_PRIMARY_KEY, PG_DEFAULT]],
      "integer primaryKey": [
        db.primaryKey(z.integer()),
        [PG_PRIMARY_KEY, PG_IDENTITY, PG_DEFAULT],
      ],
      "text primaryKey": [db.primaryKey(z.text()), [PG_PRIMARY_KEY]],
      version: [db.version(), [PG_VERSION, PG_DEFAULT]],
      createdAt: [db.createdAt(), [PG_CREATED_AT, PG_DEFAULT]],
      updatedAt: [db.updatedAt(), [PG_UPDATED_AT, PG_DEFAULT]],
      deletedAt: [db.deletedAt(), [PG_DELETED_AT]],
      ref: [db.ref(z.uuid(), () => ({})), [PG_REF]],
      default: [db.default(z.text(), "x"), [PG_DEFAULT]],
      "ref of a default": [
        db.ref(db.default(z.text(), "x"), () => ({})),
        [PG_REF, PG_DEFAULT],
      ],
    };
    for (const [helper, [column, attrs]] of Object.entries(columns)) {
      for (const [chain, apply] of Object.entries(chains)) {
        const chained = apply(column);
        for (const attr of attrs) {
          expect(
            getAttr(chained, attr),
            `${helper} through ${chain}: ${attr.description}`,
          ).toBe(getAttr(column, attr));
          expect(getAttr(chained, attr)).toBeDefined();
        }
        expect(z.schema.defaultValue(chained), `${helper}, ${chain}`).toBe(
          z.schema.defaultValue(column),
        );
      }
    }
  });

  it("keep the metadata of the schema they are given, and share no definition with it", () => {
    const shared = z.text().meta({ secret: true }).describe("a token");
    const ref = db.ref(shared, () => ({}));
    expect((ref as any).meta()).toMatchObject({
      secret: true,
      description: "a token",
    });

    // A chained schema shares its definition with the one it came from.
    const described = shared.describe("another");
    expect(hasAttr(db.default(described, "x"), PG_DEFAULT)).toBe(true);
    expect(hasAttr(described, PG_DEFAULT)).toBe(false);
    expect(hasAttr(shared, PG_DEFAULT)).toBe(false);
    expect(hasAttr(shared, PG_REF)).toBe(false);
    expect(z.schema.defaultValue(shared)).toBeUndefined();

    // An object column's shape is read once, lazily.
    const json = z.object({ a: z.text() });
    expect(db.default(json, { a: "b" }).parse({ a: "c" })).toEqual({ a: "c" });
  });

  it("column helpers build each type once", () => {
    expect(countNodes(() => db.primaryKey())).toBe(1);
    expect(countNodes(() => db.uuidPrimaryKey())).toBe(1);
    expect(countNodes(() => db.identityPrimaryKey())).toBe(1);
    expect(countNodes(() => db.createdAt())).toBe(1);
    expect(countNodes(() => db.updatedAt())).toBe(1);
    expect(countNodes(() => db.version())).toBe(1);
    expect(countNodes(() => db.deletedAt())).toBe(2);
  });
});
