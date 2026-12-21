/**
 * A bot's pixel sprite (#Q5811): eight rows of an 8x8 creature drawn on a
 * tinted tile. A row of 4 characters is mirrored into 8 (`"1211"` draws
 * `12111121`), a row of 8 is drawn as written. Codes: `.` empty, `1` body,
 * `2` ink, `3` accent, `4` white.
 */
export interface BotSprite {
  /**
   * The hue of the body and of the tile.
   */
  hue: number;
  /**
   * The hue of the accent: `hue + 40` when absent.
   */
  acc?: number;
  rows: readonly string[];
}

/**
 * Every sprite a bot is drawn with: the built-in bots' own, fixed, and the
 * gallery a project bot picks from. Browser-safe data, read by the API to
 * check a bot's `sprite` and by `BotSprite` to draw it.
 */
export class BotSprites {
  /**
   * The built-in bots' sprites, by handle. Not offered to a project bot.
   */
  public static readonly BUILTIN: Readonly<Record<string, BotSprite>> = {
    lore: {
      hue: 265,
      rows: ["...3", "..11", ".111", "1211", "1111", "1111", "1111", "1.1."],
    },
    runner: {
      hue: 36,
      rows: ["...3", "...1", "1111", "1222", "1111", "11.3", "1111", ".1.."],
    },
    reviewer: {
      hue: 205,
      rows: ["..11", ".111", "1444", "1442", "1442", "1444", ".111", ".1.."],
    },
    lander: {
      hue: 152,
      acc: 30,
      rows: ["...1", "..11", "..14", "..11", ".311", "3311", "..33", "...3"],
    },
    triager: {
      hue: 345,
      rows: [".1..", ".11.", "1111", "1211", "1111", ".133", ".111", ".1.1"],
    },
    worker: {
      hue: 95,
      acc: 48,
      rows: ["..33", ".333", "3333", "1241", "1111", ".111", "1111", ".1.."],
    },
  };

  /**
   * What a project bot picks from, in the picker's order.
   */
  public static readonly GALLERY: Readonly<Record<string, BotSprite>> = {
    inky: {
      hue: 290,
      rows: ["...1", "..11", ".111", "1121", "1111", "1111", ".1.1", "1.1."],
    },
    hoot: {
      hue: 28,
      acc: 45,
      rows: ["1...", "1111", "1441", "1421", "1113", "1144", "1144", ".3.."],
    },
    whisk: {
      hue: 220,
      acc: 340,
      rows: [".1..", ".11.", ".111", "1211", "1113", ".111", "1111", ".1.1"],
    },
    pinch: {
      hue: 8,
      rows: ["....", "11..", "1...", "1111", "1121", "1111", "1.1.", "...."],
    },
    spore: {
      hue: 0,
      rows: ["..11", ".141", "1114", "1111", ".424", ".444", "..44", "...."],
    },
    goo: {
      hue: 120,
      rows: ["....", "....", "..11", ".141", "1121", "1111", "1111", "1111"],
    },
    hop: {
      hue: 100,
      rows: ["....", ".44.", "1421", "1111", "1122", "1111", ".111", "11.."],
    },
    echo: {
      hue: 255,
      rows: ["....", "..1.", "1.11", "1121", "1111", ".114", "..11", "...."],
    },
    prick: {
      hue: 140,
      acc: 18,
      rows: [
        "..1111..",
        "..1111.1",
        "1.2112.1",
        "1.1111.1",
        "1111111.",
        "..1111..",
        ".333333.",
        "..3333..",
      ],
    },
    probe: {
      hue: 180,
      acc: 60,
      rows: ["....", "..44", ".424", "1111", "1313", ".111", "..3.", ".3.."],
    },
    quack: {
      hue: 50,
      acc: 25,
      rows: [
        "..111...",
        ".11121..",
        ".1111133",
        "..111...",
        ".11111..",
        "1111111.",
        ".11111..",
        "..3.3...",
      ],
    },
    kit: {
      hue: 22,
      rows: ["1...", "11..", "1111", "1211", "4411", "..42", "..44", "...."],
    },
    drift: {
      hue: 315,
      acc: 280,
      rows: ["..11", ".141", "1211", "1111", "3.3.", ".3.3", "3.3.", ".3.."],
    },
    buzz: {
      hue: 46,
      acc: 200,
      rows: ["3...", "3.11", "1211", "1111", "2222", "1111", ".222", "...2"],
    },
    pip: {
      hue: 230,
      acc: 35,
      rows: ["..11", ".111", ".421", ".113", "1144", "1144", ".144", ".3.."],
    },
  };

  /**
   * The gallery's names, in order: what a project bot's `sprite` may be.
   */
  public static readonly NAMES: readonly string[] = Object.keys(
    BotSprites.GALLERY,
  );

  public static isGallery(name: string): boolean {
    return Object.hasOwn(BotSprites.GALLERY, name);
  }

  /**
   * The gallery sprite a bot gets when it picks none: its seed (the handle)
   * hashed, modulo the gallery's size. The hash is the sum of each
   * character's code point times its 1-based position, which the migration
   * that filled `sprite` for the existing bots computes in SQL too: change
   * one, change the other.
   */
  public static fromSeed(seed: string): string {
    let sum = 0;
    let position = 0;
    for (const char of seed) {
      position += 1;
      sum += (char.codePointAt(0) ?? 0) * position;
    }
    return BotSprites.NAMES[sum % BotSprites.NAMES.length];
  }

  /**
   * A project bot's sprite: its row's, or, on a row that has none, the one
   * its handle (its name once deleted) hashes to.
   */
  public static ofRow(row: {
    sprite?: string | null;
    handle?: string | null;
    name: string;
  }): string {
    if (row.sprite && BotSprites.isGallery(row.sprite)) return row.sprite;
    return BotSprites.fromSeed(row.handle ?? row.name);
  }

  /**
   * A sprite by name, built-in first: an unknown name, which no write lets
   * through, draws the gallery's first.
   */
  public static of(name: string | undefined): BotSprite {
    if (name && Object.hasOwn(BotSprites.BUILTIN, name)) {
      return BotSprites.BUILTIN[name];
    }
    if (name && BotSprites.isGallery(name)) return BotSprites.GALLERY[name];
    return BotSprites.GALLERY[BotSprites.NAMES[0]];
  }
}
