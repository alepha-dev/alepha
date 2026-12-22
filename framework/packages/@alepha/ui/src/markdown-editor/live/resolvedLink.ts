import { defaultUrlTransform } from "react-markdown";

/**
 * One markdown link or image, read apart.
 */
export interface ResolvedLink {
  image: boolean;
  label: string;
  href: string;
}

const LINK = /^(!?)\[((?:\\.|[^\]\\])*)\]\(<?([^)\s>]*)>?(?:\s+"[^"]*")?\)/;

/**
 * Reads the markdown link or image `markdown` starts with, and what is left
 * after it. The URL goes through the same filter as `MarkdownView`'s, so a
 * `javascript:` one is dropped in both faces.
 */
export const parseResolvedLink = (
  markdown: string,
): { link: ResolvedLink; rest: string } | undefined => {
  const match = LINK.exec(markdown);
  if (!match) return undefined;
  return {
    link: {
      image: match[1] === "!",
      label: match[2].replace(/\\([\\[\]])/g, "$1"),
      href: defaultUrlTransform(match[3]),
    },
    rest: markdown.slice(match[0].length),
  };
};
