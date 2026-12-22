import { textLinkUnderlineClassName } from "../core/TextLink.tsx";

/**
 * The classes a link in rendered markdown wears: medium text in the theme's
 * link blue (`--link`), with the house text link underline. Hover keeps the
 * blue and only makes the underline solid and thicker, since the underline
 * takes `currentColor`.
 */
export const markdownLinkClassName = `text-link font-medium ${textLinkUnderlineClassName}`;
