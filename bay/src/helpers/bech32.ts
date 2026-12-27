import { AlephaError } from "alepha";

const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const CHECKSUM_LENGTH = 6;

const polymod = (values: number[]): number => {
  let sum = 1;
  for (const value of values) {
    const top = sum >>> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < GENERATORS.length; i++)
      if ((top >>> i) & 1) sum ^= GENERATORS[i]!;
  }
  return sum >>> 0;
};

/**
 * Decode a Bech32 string (BIP 173) into its prefix, in lower case, and its
 * bytes. As age does, without BIP 173's limit of 90 characters: a
 * post-quantum key is about 2,000. The checksum catches a mistyped or a
 * truncated key.
 */
export const decodeBech32 = (
  text: string,
): { prefix: string; bytes: Uint8Array } => {
  const lower = text.toLowerCase();
  if (text !== lower && text !== text.toUpperCase())
    throw new AlephaError("it mixes upper and lower case");
  const split = lower.lastIndexOf("1");
  const prefix = lower.slice(0, Math.max(split, 0));
  if (!prefix || !/^[\x21-\x7e]+$/.test(prefix))
    throw new AlephaError("it is not a Bech32 string");
  const words = Array.from(lower.slice(split + 1), (c) => ALPHABET.indexOf(c));
  if (words.length < CHECKSUM_LENGTH || words.includes(-1))
    throw new AlephaError("it is not a Bech32 string");
  const codes = Array.from(prefix, (c) => c.charCodeAt(0));
  const expanded = [
    ...codes.map((c) => c >>> 5),
    0,
    ...codes.map((c) => c & 31),
  ];
  if (polymod([...expanded, ...words]) !== 1)
    throw new AlephaError(
      "its checksum is wrong: a character is off, or missing",
    );

  const bytes: number[] = [];
  let bits = 0;
  let buffer = 0;
  for (const word of words.slice(0, -CHECKSUM_LENGTH)) {
    buffer = (buffer << 5) | word;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(buffer >>> bits);
      buffer &= (1 << bits) - 1;
    }
  }
  // What is left is padding: less than a word of it, and all zero.
  if (bits >= 5 || buffer !== 0)
    throw new AlephaError("it is not a canonical Bech32 string");
  return { prefix, bytes: new Uint8Array(bytes) };
};
