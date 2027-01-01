import type { CardActionsBlock } from "./cardActionsBlockSchema.ts";
import type { CardBlock } from "./cardBlockSchema.ts";
import type { CardChoiceBlock } from "./cardChoiceBlockSchema.ts";
import {
  CardFormat,
  type NarrowCard,
  type UnknownCardBlock,
} from "./CardFormat.ts";
import type { CardSource } from "./cardSourceSchema.ts";
import type { StoredCard } from "./storedCardSchema.ts";

/**
 * The text fallback of a card (#E249): what the CLI prints, what
 * `chat_message_list` answers, and what the next bot reads of an answer in
 * the room's history. Generated from the blocks, never stored. Pure,
 * `alepha` only, like the schemas.
 */
export class CardText {
  /**
   * The line a block this version cannot draw reads as.
   */
  public static readonly UNKNOWN = "(a block this version cannot show)";

  /**
   * The widest a table cell is printed, in characters.
   */
  protected static readonly CELL = 40;

  /**
   * Every card of a message, one after the other, or "" when there is none.
   */
  public static all(cards: ReadonlyArray<StoredCard> | undefined): string {
    return (cards ?? []).map((card) => CardText.of(card)).join("\n\n");
  }

  /**
   * One card as plain text: its title, each block, and once answered, the
   * answer taken.
   */
  public static of(card: StoredCard): string {
    return CardText.ofNarrow(CardFormat.narrow(card));
  }

  /**
   * A card already narrowed, as {@link of} prints it.
   */
  public static ofNarrow(narrow: NarrowCard): string {
    const lines: string[] = [];
    if (narrow.title) lines.push(`[${narrow.title}]`);
    for (const block of narrow.blocks) {
      lines.push(CardText.block(block));
    }
    if (narrow.answer) {
      lines.push(
        `Answered${narrow.answer.byName ? ` by ${narrow.answer.byName}` : ""}: ${CardText.answer(
          narrow.answer.value,
          narrow.blocks.find(
            (it) =>
              it.type !== "unknown" && CardFormat.INPUT_TYPES.has(it.type),
          ),
        )}`,
      );
    }
    return lines.join("\n\n");
  }

  /**
   * What an answer's value reads as: the posted text, the choices taken,
   * the form's values (by their labels when `block` is given), or the
   * member's own words.
   */
  public static answer(
    value: Record<string, unknown>,
    block?: CardBlock | UnknownCardBlock,
  ): string {
    if (typeof value.posts === "string") return value.posts;
    if (Array.isArray(value.choice)) return value.choice.join(", ");
    if (typeof value.text === "string") return value.text;
    if (value.values && typeof value.values === "object") {
      return Object.entries(value.values as Record<string, unknown>)
        .map(([key, it]) => `${CardText.labelOf(block, key)}: ${String(it)}`)
        .join("; ");
    }
    return "";
  }

  /**
   * A field's label by its name, in a field or a form block; the name when
   * there is no such field.
   */
  protected static labelOf(
    block: CardBlock | UnknownCardBlock | undefined,
    name: string,
  ): string {
    if (block?.type === "field")
      return block.name === name ? block.label : name;
    if (block?.type === "form") {
      return block.fields.find((it) => it.name === name)?.label ?? name;
    }
    return name;
  }

  /**
   * What an input block asks, in a few words (#E249): the card's title,
   * else the block's own label, else its buttons or fields.
   */
  public static question(block: CardBlock, title?: string): string {
    if (title) return title;
    if (block.type === "choice" || block.type === "field") return block.label;
    if (block.type === "actions") {
      return block.buttons.map((it) => it.label).join(" / ");
    }
    if (block.type === "form") {
      return block.fields.map((it) => it.label).join(", ");
    }
    return "";
  }

  /**
   * One block as text.
   */
  public static block(block: CardBlock | UnknownCardBlock): string {
    switch (block.type) {
      case "text":
        return block.text;
      case "stat":
        return CardText.withSource(
          `${block.label}: ${block.value}${block.unit ? ` ${block.unit}` : ""}${block.hint ? ` (${block.hint})` : ""}`,
          block.source,
        );
      case "table":
        return CardText.withSource(
          CardText.table(block.columns, block.rows),
          block.source,
        );
      case "chart":
        return CardText.withSource(
          [
            `Chart (${block.kind})${block.title ? `: ${block.title}` : ""}${block.unit ? ` [${block.unit}]` : ""}`,
            CardText.table(
              ["", ...block.series.map((it) => it.name)],
              block.labels.map((label, index) => [
                label,
                ...block.series.map((it) => it.values[index] ?? ""),
              ]),
            ),
          ].join("\n"),
          block.source,
        );
      case "progress": {
        const max = block.max ?? 100;
        const percent = max > 0 ? Math.round((block.value / max) * 100) : 0;
        return `${block.label}: ${block.value}/${max} (${percent}%)`;
      }
      case "ref":
        return block.kind === "job"
          ? `job ${block.id}`
          : `#${CardFormat.refLetter(block.kind)}${block.id}`;
      case "diff":
        return CardText.fenced(
          "diff",
          `${block.path ? `# ${block.path}\n` : ""}${block.patch}`,
        );
      case "code":
        return CardText.fenced(block.language ?? "", block.code);
      case "design":
        // Never the markup (#Q5989): its title, and where the page is.
        return `Mockup "${block.title}": /api/files/${block.file}`;
      case "actions":
        return block.buttons
          .map(
            (it, index) =>
              `${index + 1}. ${it.posts}${CardText.recommended(block, index)}`,
          )
          .join("\n");
      case "choice":
        return [
          `${block.label}${block.multiple ? " (one or several)" : ""}`,
          ...block.options.map(
            (it, index) =>
              `${index + 1}. ${it.label}${CardText.recommended(block, index)}`,
          ),
        ].join("\n");
      case "field":
        return `${block.label}: (your answer)`;
      case "form":
        return [
          "Fill in:",
          ...block.fields.map(
            (it) => `- ${it.label}${it.required ? " (required)" : ""}`,
          ),
        ].join("\n");
      default:
        return CardText.UNKNOWN;
    }
  }

  /**
   * Rows as aligned plain text, a rule under the headings.
   */
  public static table(
    columns: ReadonlyArray<string>,
    rows: ReadonlyArray<ReadonlyArray<string | number>>,
  ): string {
    const cell = (value: string | number | undefined) => {
      const text = String(value ?? "").replace(/\s+/g, " ");
      return text.length > CardText.CELL
        ? `${text.slice(0, CardText.CELL - 1)}…`
        : text;
    };
    const all = [
      columns.map(cell),
      ...rows.map((row) => columns.map((_, i) => cell(row[i]))),
    ];
    const widths = columns.map((_, i) =>
      Math.max(...all.map((row) => row[i]!.length)),
    );
    const line = (row: string[]) =>
      row
        .map((it, i) => it.padEnd(widths[i]!))
        .join(" | ")
        .trimEnd();
    return [
      line(all[0]!),
      widths.map((it) => "-".repeat(Math.max(it, 1))).join("-|-"),
      ...all.slice(1).map(line),
    ].join("\n");
  }

  /**
   * `text` in a fenced block one backtick longer than any run of backticks
   * it holds, so a fence inside the code never closes the block early.
   */
  public static fenced(language: string, text: string): string {
    const longest = Math.max(
      0,
      ...[...text.matchAll(/`+/g)].map((it) => it[0].length),
    );
    const fence = "`".repeat(Math.max(3, longest + 1));
    return `${fence}${language.replace(/[^\w+#.-]/g, "")}\n${text.replace(/\n$/, "")}\n${fence}`;
  }

  /**
   * What follows the option the bot recommends (#Q6838), and nothing else.
   */
  protected static recommended(
    block: CardActionsBlock | CardChoiceBlock,
    index: number,
  ): string {
    return CardFormat.recommendedIndex(block) === index ? " (recommended)" : "";
  }

  protected static withSource(text: string, source?: CardSource): string {
    if (!source) return text;
    return "tool" in source
      ? `${text}\n(from ${source.tool})`
      : `${text}\n(from ${source.unverified}, not verified by Lore)`;
  }
}
