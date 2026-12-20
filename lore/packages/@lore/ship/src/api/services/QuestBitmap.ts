import { AlephaError } from "alepha";

/**
 * A set of quest numbers as a base64 bitmap, bit `n` meaning `#Q<n>` (#E154):
 * the storage format of `commit_quest_sets.quests`.
 *
 * Byte `n >> 3`, bit `n & 7`, least significant first, trailing zero bytes
 * trimmed so that two equal sets encode to one string. About 630 bytes for a
 * project of 5,000 quests, against 8 KB for a JSON array.
 */
export class QuestBitmap {
  /**
   * The highest number a set may hold: the column's 65,536 characters of
   * base64 carry 49,152 bytes, eight numbers each.
   */
  public static readonly MAX_NUMBER = 49_152 * 8 - 1;

  protected static readonly EMPTY = new Uint8Array(0);

  public static encode(numbers: Iterable<number>): string {
    let highest = -1;
    const valid: number[] = [];
    for (const n of numbers) {
      if (!Number.isInteger(n) || n < 1 || n > QuestBitmap.MAX_NUMBER) {
        throw new AlephaError(`Quest number out of range: ${n}`);
      }
      valid.push(n);
      if (n > highest) {
        highest = n;
      }
    }
    if (highest < 0) {
      return "";
    }
    const bytes = new Uint8Array((highest >> 3) + 1);
    for (const n of valid) {
      bytes[n >> 3] = (bytes[n >> 3] ?? 0) | (1 << (n & 7));
    }
    return Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).toString("base64");
  }

  /**
   * Decodes a base64 bitmap into raw bytes without materializing a
   * `Set<number>`. Pair with {@link has} and {@link diff} on hot paths
   * (#Q5737).
   */
  public static decodeBytes(encoded: string): Uint8Array {
    if (!encoded) {
      return QuestBitmap.EMPTY;
    }
    return Buffer.from(encoded, "base64");
  }

  /**
   * Tests whether `number` is present in raw bitmap bytes in O(1) time.
   */
  public static has(bytes: Uint8Array, number: number): boolean {
    if (
      !Number.isInteger(number) ||
      number < 1 ||
      number > QuestBitmap.MAX_NUMBER
    ) {
      return false;
    }
    const index = number >> 3;
    if (index >= bytes.length) {
      return false;
    }
    return ((bytes[index] ?? 0) & (1 << (number & 7))) !== 0;
  }

  /**
   * Byte-wise diff between two raw bitmaps, returning strictly ascending
   * arrays of quest numbers present only in `after` (`added`) and only in
   * `before` (`removed`) without materializing either full set.
   */
  public static diff(
    after: Uint8Array,
    before: Uint8Array,
  ): { added: number[]; removed: number[] } {
    const added: number[] = [];
    const removed: number[] = [];
    const maxLen = Math.max(after.length, before.length);
    for (let i = 0; i < maxLen; i++) {
      let a = i < after.length ? (after[i] ?? 0) : 0;
      let b = i < before.length ? (before[i] ?? 0) : 0;
      if (i === 0) {
        a &= ~1;
        b &= ~1;
      }
      if (a === b) {
        continue;
      }
      const onlyA = a & ~b;
      if (onlyA !== 0) {
        for (let bit = 0; bit < 8; bit++) {
          if (onlyA & (1 << bit)) {
            added.push(i * 8 + bit);
          }
        }
      }
      const onlyB = b & ~a;
      if (onlyB !== 0) {
        for (let bit = 0; bit < 8; bit++) {
          if (onlyB & (1 << bit)) {
            removed.push(i * 8 + bit);
          }
        }
      }
    }
    return { added, removed };
  }

  /**
   * Materializes a `Set<number>` from raw bitmap bytes.
   */
  public static toSet(bytes: Uint8Array): Set<number> {
    const numbers = new Set<number>();
    for (let i = 0; i < bytes.length; i++) {
      const byte = i === 0 ? (bytes[0] ?? 0) & ~1 : (bytes[i] ?? 0);
      if (byte === 0) {
        continue;
      }
      for (let bit = 0; bit < 8; bit++) {
        if (byte & (1 << bit)) {
          numbers.add(i * 8 + bit);
        }
      }
    }
    return numbers;
  }

  public static decode(encoded: string): Set<number> {
    if (!encoded) {
      return new Set<number>();
    }
    return QuestBitmap.toSet(QuestBitmap.decodeBytes(encoded));
  }
}
