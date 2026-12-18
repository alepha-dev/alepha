/**
 * A MIME type without its parameters, lowercased: `application/json;
 * charset=utf-8` is `application/json`. A storage lists types, and a
 * client (Bun's `File` from a string, a browser) may add a charset.
 */
export const mimeEssence = (mimeType: string): string =>
  mimeType.split(";")[0]!.trim().toLowerCase();
