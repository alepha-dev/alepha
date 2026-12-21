import type { CardAnswer } from "./cardAnswerSchema.ts";
import { type CardBlock, cardBlockSchema } from "./cardBlockSchema.ts";
import { type Card, cardSchema } from "./cardSchema.ts";
import type { StoredCard } from "./storedCardSchema.ts";

/**
 * A block a reader could not narrow (#E249): a type this version does not
 * know, a newer `v`, or a stored block that no longer parses. `was` keeps
 * the type it claimed, when it named one.
 */
export interface UnknownCardBlock {
  type: "unknown";
  was?: string;
}

/**
 * A stored card as a reader uses it: every block narrowed or unknown.
 */
export interface NarrowCard {
  v: number;
  title?: string;
  blocks: Array<CardBlock | UnknownCardBlock>;
  answer?: CardAnswer;
}

/**
 * The rules of the card format (#E249) that a schema cannot say: how many
 * cards an answer holds, how big they are, which blocks take input, and
 * the narrowing of a stored card back to typed blocks. Pure, `alepha` only,
 * so it moves to the framework with the schemas.
 */
export class CardFormat {
  public static readonly VERSION = 1;
  public static readonly MAX_CARDS = 4;
  public static readonly MAX_BLOCKS = 20;
  public static readonly MAX_FIELDS = 10;
  public static readonly MAX_SERIES = 6;
  public static readonly MAX_POINTS = 500;
  public static readonly MAX_CARD_BYTES = 16 * 1024;
  public static readonly MAX_ANSWER_BYTES = 48 * 1024;

  /**
   * The blocks that take the member's input: a card holding one ends the
   * bot's turn and waits for the answer.
   */
  public static readonly INPUT_TYPES: ReadonlySet<string> = new Set([
    "actions",
    "choice",
    "field",
    "form",
  ]);

  /**
   * Whether a card (sent or stored) holds an input block.
   */
  public static hasInput(card: { blocks: Array<{ type?: unknown }> }): boolean {
    return card.blocks.some(
      (block) =>
        typeof block.type === "string" &&
        CardFormat.INPUT_TYPES.has(block.type),
    );
  }

  /**
   * The input block of a card, with its index, or undefined.
   */
  public static inputOf(
    card: NarrowCard,
  ): { block: CardBlock; index: number } | undefined {
    const index = card.blocks.findIndex((block) =>
      CardFormat.INPUT_TYPES.has(block.type),
    );
    if (index < 0) return undefined;
    return { block: card.blocks[index] as CardBlock, index };
  }

  /**
   * Bytes of a value serialized as JSON, as stored.
   */
  public static bytesOf(value: unknown): number {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  }

  /**
   * Why `card` may not join an answer already holding `existing`, or
   * undefined when it may. Each refusal names the path and the rule, so a
   * model can fix its call. The schema has checked the shape already.
   */
  public static refusalOf(
    card: Card,
    existing: ReadonlyArray<{ blocks: Array<{ type?: unknown }> }> = [],
  ): string | undefined {
    if (existing.length >= CardFormat.MAX_CARDS) {
      return `An answer holds at most ${CardFormat.MAX_CARDS} cards, and this one has ${existing.length} already: say the rest in text.`;
    }
    const inputs = card.blocks.filter((block) =>
      CardFormat.INPUT_TYPES.has(block.type),
    );
    if (inputs.length > 1) {
      return `blocks: a card holds at most one input block (actions, choice, field or form), and this one has ${inputs.length}.`;
    }
    if (inputs.length > 0 && existing.some((it) => CardFormat.hasInput(it))) {
      return "An answer carries at most one card with input, and this one has one already: wait for the member's answer.";
    }
    for (const [index, block] of card.blocks.entries()) {
      const refusal = CardFormat.blockRefusal(block);
      if (refusal) return `blocks[${index}]${refusal}`;
    }
    const bytes = CardFormat.bytesOf(card);
    if (bytes > CardFormat.MAX_CARD_BYTES) {
      return `The card is ${bytes} bytes serialized, over the ${CardFormat.MAX_CARD_BYTES} a card may hold: shorten it or split it.`;
    }
    const total =
      bytes + existing.reduce((sum, it) => sum + CardFormat.bytesOf(it), 0);
    if (total > CardFormat.MAX_ANSWER_BYTES) {
      return `The answer's cards would be ${total} bytes serialized, over the ${CardFormat.MAX_ANSWER_BYTES} an answer may hold.`;
    }
    return undefined;
  }

  /**
   * A block's own rules, as a path suffix and the rule, or undefined.
   */
  protected static blockRefusal(block: CardBlock): string | undefined {
    switch (block.type) {
      case "table": {
        const row = block.rows.findIndex(
          (it) => it.length > block.columns.length,
        );
        return row >= 0
          ? `.rows[${row}]: a row has at most as many cells as the table has columns (${block.columns.length}).`
          : undefined;
      }
      case "chart": {
        const points = block.series.reduce(
          (sum, it) => sum + it.values.length,
          0,
        );
        if (points > CardFormat.MAX_POINTS) {
          return `.series: a chart has at most ${CardFormat.MAX_POINTS} points, all series together, and this one has ${points}.`;
        }
        const long = block.series.findIndex(
          (it) => it.values.length > block.labels.length,
        );
        return long >= 0
          ? `.series[${long}].values: a series has at most one value per label (${block.labels.length}).`
          : undefined;
      }
      case "progress":
        return block.value > (block.max ?? 100)
          ? `.value: ${block.value} is over the bar's max (${block.max ?? 100}).`
          : undefined;
      case "ref":
        if (block.kind === "job") {
          return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            block.id,
          )
            ? undefined
            : ".id: a job is named by its id, a uuid.";
        }
        return /^\d+$/.test(block.id)
          ? undefined
          : `.id: a ${block.kind} is named by its number, digits only (12 for #${CardFormat.refLetter(block.kind)}12).`;
      case "form": {
        const names = new Set<string>();
        for (const [index, field] of block.fields.entries()) {
          if (names.has(field.name)) {
            return `.fields[${index}].name: "${field.name}" names two fields of the form.`;
          }
          names.add(field.name);
        }
        return undefined;
      }
      default:
        return undefined;
    }
  }

  /**
   * The letter Lore writes a reference of `kind` with: `Q12`, `E3`, `F7`.
   */
  public static refLetter(kind: "quest" | "epic" | "folio" | "job"): string {
    return kind === "quest"
      ? "Q"
      : kind === "epic"
        ? "E"
        : kind === "folio"
          ? "F"
          : "";
  }

  /**
   * A stored card's blocks, each parsed with the strict schema (#E249): a
   * block that does not parse, or every block of a version this reader
   * does not know, becomes `{ type: "unknown" }`, which readers draw as text.
   */
  public static narrow(stored: StoredCard): NarrowCard {
    const known = stored.v === CardFormat.VERSION;
    return {
      v: stored.v,
      ...(stored.title ? { title: stored.title } : {}),
      blocks: stored.blocks.map((raw) => {
        const was = typeof raw.type === "string" ? raw.type : undefined;
        if (known) {
          const parsed = cardBlockSchema.safeParse(raw);
          if (parsed.success) return parsed.data;
        }
        return { type: "unknown" as const, ...(was ? { was } : {}) };
      }),
      ...(stored.answer ? { answer: stored.answer } : {}),
    };
  }

  /**
   * A sent card as stored: the same JSON, its blocks loose records.
   */
  public static toStored(card: Card): StoredCard {
    return {
      v: card.v,
      ...(card.title ? { title: card.title } : {}),
      blocks: card.blocks as unknown as Array<Record<string, unknown>>,
    };
  }

  /**
   * Whether a value parses as a card (for specs and tools that take one).
   */
  public static isCard(value: unknown): value is Card {
    return cardSchema.safeParse(value).success;
  }
}
