import type { CardActionsBlock } from "./cardActionsBlockSchema.ts";
import type { CardAnswer } from "./cardAnswerSchema.ts";
import { type CardBlock, cardBlockSchema } from "./cardBlockSchema.ts";
import type { CardChoiceBlock } from "./cardChoiceBlockSchema.ts";
import type { CardField } from "./cardFieldSchema.ts";
import { type Card, cardSchema } from "./cardSchema.ts";
import type { SentCard } from "./cardSentSchema.ts";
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
 * What a member sends to answer a card's input block (#E249): a button's
 * `posts`, the labels of a choice, or a field's or form's values by name.
 */
export interface CardAnswerInput {
  posts?: string;
  choice?: string[];
  values?: Record<string, unknown>;
}

/**
 * An answer checked against its block: what is stored on the card, and
 * the text the member's message to the bot says.
 */
export interface CheckedCardAnswer {
  value: Record<string, unknown>;
  posted: string;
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
   * What a card's `design` pages may weigh, together (#Q5989): apart from
   * {@link MAX_CARD_BYTES}, since they are files, not part of the message.
   */
  public static readonly MAX_DESIGN_BYTES = 200 * 1024;

  /**
   * The theme a mockup is drawn with (#Q5989): Lore's own CSS variables,
   * without their `--`, set in the mockup's document to their values in the
   * reader's theme, light or dark. `card_show` names them to the bot.
   */
  public static readonly DESIGN_TOKENS: readonly string[] = [
    "background",
    "foreground",
    "card",
    "card-foreground",
    "primary",
    "primary-foreground",
    "secondary",
    "secondary-foreground",
    "muted",
    "muted-foreground",
    "accent",
    "accent-foreground",
    "success",
    "success-foreground",
    "warning",
    "warning-foreground",
    "danger",
    "danger-foreground",
    "border",
    "input",
    "ring",
    "link",
    "radius",
    "font-sans",
    "font-heading",
    "font-mono",
  ];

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
   * The blocks a card shows beside its input, none when it only asks. An
   * answered card is drawn with these alone (#Q6603): the answer is the
   * member's own message.
   */
  public static shownBlocks<T extends { type?: unknown }>(card: {
    blocks: ReadonlyArray<T>;
  }): T[] {
    return card.blocks.filter(
      (block) =>
        typeof block.type !== "string" ||
        !CardFormat.INPUT_TYPES.has(block.type),
    );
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
    card: { blocks: CardBlock[] },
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
   * Why a sent card asks nothing a member can read (#Q6654), or undefined:
   * buttons alone do not say what is confirmed. The other inputs carry their
   * own label. Only for a card being sent: one stored without a title still
   * draws.
   */
  public static questionRefusal(card: SentCard): string | undefined {
    return card.title?.trim() ||
      !card.blocks.some((block) => block.type === "actions")
      ? undefined
      : 'title: a card with buttons asks a question, and this one has none. Write the question in `title` ("Create the quest Fix the login?"), and what the member needs to answer it in your answer, before the card.';
  }

  /**
   * Why the pages of a sent card's `design` blocks are refused (#Q5989), or
   * undefined when they fit.
   */
  public static designRefusal(card: SentCard): string | undefined {
    const encoder = new TextEncoder();
    const bytes = card.blocks.reduce(
      (sum, block) =>
        block.type === "design" ? sum + encoder.encode(block.html).length : sum,
      0,
    );
    return bytes > CardFormat.MAX_DESIGN_BYTES
      ? `blocks: the html of a card's design blocks is ${CardFormat.MAX_DESIGN_BYTES} bytes at most, all together, and this is ${bytes}: simplify the mockup or shrink its images.`
      : undefined;
  }

  /**
   * A sent card with each `design` page replaced by the file `files` names
   * for it (#Q5989), in the order of the blocks: the card a message keeps.
   */
  public static withFiles(
    card: SentCard,
    files: readonly string[],
  ): { v: 1; title?: string; blocks: CardBlock[] } {
    let next = 0;
    return {
      ...card,
      blocks: card.blocks.map((block) => {
        if (block.type !== "design") return block;
        const { html: _html, ...rest } = block;
        return { ...rest, file: files[next++]! };
      }),
    };
  }

  /**
   * The files the `design` blocks of stored cards keep their pages in
   * (#Q5989).
   */
  public static designFiles(
    cards: ReadonlyArray<StoredCard> | undefined,
  ): string[] {
    return (cards ?? []).flatMap((card) =>
      card.blocks.flatMap((block) =>
        block.type === "design" && typeof block.file === "string"
          ? [block.file]
          : [],
      ),
    );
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
      case "actions":
      case "choice": {
        const labels = CardFormat.optionsOf(block).map((it) => it.label);
        return block.recommended === undefined ||
          labels.includes(block.recommended)
          ? undefined
          : `.recommended: "${block.recommended}" is the label of none of this block's ${block.type === "actions" ? "buttons" : "options"} (${labels.join(", ")}).`;
      }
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
   * What a member picks among in an `actions` or a `choice` block.
   */
  public static optionsOf(
    block: CardActionsBlock | CardChoiceBlock,
  ): Array<{ label: string; description?: string }> {
    return block.type === "actions" ? block.buttons : block.options;
  }

  /**
   * The place of the option the bot recommends (#Q6838), or undefined when it
   * recommends none: the first is not assumed.
   */
  public static recommendedIndex(
    block: CardActionsBlock | CardChoiceBlock,
  ): number | undefined {
    if (block.recommended === undefined) return undefined;
    const index = CardFormat.optionsOf(block).findIndex(
      (it) => it.label === block.recommended,
    );
    return index < 0 ? undefined : index;
  }

  /**
   * Whether options are the rows of a list, each called by its letter
   * (#Q6838), rather than short buttons on a line.
   */
  public static areRows(
    options: ReadonlyArray<{ description?: string }>,
  ): boolean {
    return options.some((it) => Boolean(it.description));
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
  public static toStored(card: {
    v: number;
    title?: string;
    blocks: CardBlock[];
  }): StoredCard {
    return {
      v: card.v,
      ...(card.title ? { title: card.title } : {}),
      blocks: card.blocks as unknown as Array<Record<string, unknown>>,
    };
  }

  /**
   * Checks a member's answer against the input block it answers (#E249),
   * and answers what to store and what to post, or the reason it is
   * refused.
   */
  public static checkAnswer(
    block: CardBlock,
    input: CardAnswerInput,
  ): CheckedCardAnswer | string {
    switch (block.type) {
      case "actions": {
        const button = block.buttons.find((it) => it.posts === input.posts);
        if (!button) return "Pick one of the card's buttons.";
        return { value: { posts: button.posts }, posted: button.posts };
      }
      case "choice": {
        const labels = block.options.map((it) => it.label);
        const chosen = [...new Set(input.choice ?? [])];
        if (chosen.length === 0) return "Pick an option.";
        if (!block.multiple && chosen.length > 1) {
          return "Pick one option only.";
        }
        if (chosen.some((it) => !labels.includes(it))) {
          return "Pick among the card's options.";
        }
        const ordered = labels.filter((it) => chosen.includes(it));
        return { value: { choice: ordered }, posted: ordered.join(", ") };
      }
      case "field":
      case "form": {
        const fields: CardField[] =
          block.type === "field" ? [block] : block.fields;
        const values: Record<string, string | number> = {};
        for (const field of fields) {
          const raw = input.values?.[field.name];
          const text =
            typeof raw === "string"
              ? raw.trim()
              : typeof raw === "number" && Number.isFinite(raw)
                ? String(raw)
                : "";
          if (!text) {
            if (field.required) return `${field.label} is required.`;
            continue;
          }
          if (text.length > 2000) {
            return `${field.label} is 2000 characters at most.`;
          }
          if (field.input === "number") {
            const number = Number(text);
            if (!Number.isFinite(number)) {
              return `${field.label} is a number.`;
            }
            values[field.name] = number;
          } else {
            values[field.name] = text;
          }
        }
        if (Object.keys(values).length === 0) return "Fill in the card.";
        const posted =
          block.type === "field"
            ? String(values[block.name])
            : fields
                .filter((it) => values[it.name] !== undefined)
                .map((it) => `${it.label}: ${values[it.name]}`)
                .join("\n");
        return { value: { values }, posted };
      }
      default:
        return "This block takes no answer.";
    }
  }

  /**
   * What a typed reply answers an input block with (#E249): a button or a
   * choice's option whose posted text or label it equals (trimmed, any
   * case), whose number it is, or whose letter it is where the card shows
   * letters (#Q6838), else the member's own words.
   */
  public static typedAnswer(
    block: CardBlock,
    text: string,
  ): Record<string, unknown> {
    const typed = text.trim();
    const same = (a: string) => a.trim().toLowerCase() === typed.toLowerCase();
    const index = /^\d+$/.test(typed) ? Number(typed) - 1 : -1;
    const letter = (
      options: ReadonlyArray<{ description?: string }>,
      multiple?: boolean,
    ) =>
      /^[a-z]$/i.test(typed) && !multiple && CardFormat.areRows(options)
        ? typed.toUpperCase().charCodeAt(0) - 65
        : -1;
    if (block.type === "actions") {
      const button =
        block.buttons[index] ??
        block.buttons.find((it) => same(it.posts) || same(it.label)) ??
        block.buttons[letter(block.buttons)];
      if (button) return { posts: button.posts };
    }
    if (block.type === "choice") {
      const option =
        block.options[index] ??
        block.options.find((it) => same(it.label)) ??
        block.options[letter(block.options, block.multiple)];
      if (option) return { choice: [option.label] };
    }
    return { text: typed };
  }

  /**
   * Whether a value parses as a card (for specs and tools that take one).
   */
  public static isCard(value: unknown): value is Card {
    return cardSchema.safeParse(value).success;
  }
}
