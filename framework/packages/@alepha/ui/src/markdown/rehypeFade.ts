import type { MarkdownFade } from "./MarkdownFade.ts";

/**
 * The element a fading word is wrapped in, drawn by `FadeIn`.
 */
export const FADE_WORD = "fade-word";

/**
 * The same, around an inline piece. Under a name of its own: React tells an
 * element from its like by counting the ones of its name, and the words
 * around it are unwrapped once they are in.
 */
export const FADE_PIECE = "fade-piece";

/**
 * Drawn as one piece: a block that appears word by word is hard to read, and
 * a link's or a code span's own renderer is handed what it always is.
 */
const BLOCKS = new Set(["pre", "table"]);
const INLINES = new Set(["a", "code", "img"]);

/**
 * The subset of a hast node this walk touches.
 */
interface FadeNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: FadeNode[];
}

const isInlinePiece = (node: FadeNode): boolean =>
  INLINES.has(node.tagName ?? "") || Boolean(node.properties?.dataSpoiler);

const countOf = (node: FadeNode): number => {
  if (node.type === "text") return node.value?.match(/\S+/g)?.length ?? 0;
  if (BLOCKS.has(node.tagName ?? "") || isInlinePiece(node)) return 1;
  let count = 0;
  for (const child of node.children ?? []) count += countOf(child);
  return count;
};

/**
 * Wraps the words of a text being written so the new ones fade in, each by
 * the age `MarkdownFade` keeps for its place in the text.
 *
 * Only spaces separate two wrapped words, so the lines break where they do
 * without the wrapping. A block whose words have all faded in goes back to
 * plain text.
 */
export const rehypeFade = (options: { fade: MarkdownFade }) => {
  const { fade } = options;

  return (tree: FadeNode) => {
    let index = 0;
    const word = (children: FadeNode[], tagName = FADE_WORD): FadeNode => {
      const age = fade.age(index);
      index += 1;
      return {
        type: "element",
        tagName,
        properties: age === undefined ? {} : { dataAge: age },
        children,
      };
    };

    const walk = (node: FadeNode, fading: boolean): FadeNode[] => {
      if (node.type === "text") {
        const words = countOf(node);
        if (!fading || words === 0) {
          index += words;
          return [node];
        }
        return (node.value ?? "")
          .split(/(\s+)/)
          .filter(Boolean)
          .map((value) => {
            const text: FadeNode = { type: "text", value };
            return /\S/.test(value) ? word([text]) : text;
          });
      }
      if (BLOCKS.has(node.tagName ?? "")) {
        const age = fade.age(index);
        index += 1;
        if (age !== undefined) {
          node.properties = { ...node.properties, dataAge: age };
        }
        return [node];
      }
      // Wrapped for good: unwrapped, a link would be drawn again from
      // nothing, and lose its hover card.
      if (isInlinePiece(node)) return [word([node], FADE_PIECE)];
      if (node.children) {
        node.children = node.children.flatMap((it) => walk(it, fading));
      }
      return [node];
    };

    const blocks = tree.children ?? [];

    fade.reach(countOf(tree));
    tree.children = blocks.flatMap((block) => {
      const words = countOf(block);
      const fading = words > 0 && fade.age(index + words - 1) !== undefined;
      return walk(block, fading);
    });
  };
};
