import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { bech32 } from "@scure/base";
import {
  Decrypter,
  Encrypter,
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import * as cctv from "cctv-age";

import {
  decryptAge,
  encryptAge,
  parseAgeRecipient,
} from "../src/helpers/age.ts";
import { decodeBech32 } from "../src/helpers/bech32.ts";
import { decryptHostTar } from "../src/helpers/hostBackup.ts";
import classicAndPostQuantum from "./fixtures/age/classic-and-post-quantum.json";

/** The chunk is 65,536 bytes: around one, two, and a file of many. */
const SIZES = [0, 1, 65_535, 65_536, 65_537, 131_072, 1_000_000];

const KINDS = {
  X25519: generateX25519Identity,
  "post-quantum": generateHybridIdentity,
};

const content = (size: number) =>
  Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 8)) & 0xff);

const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

const failure = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a failure");
};

const byLibrary = {
  encrypt: (data: Uint8Array, recipient: string) => {
    const encrypter = new Encrypter();
    encrypter.addRecipient(recipient);
    return encrypter.encrypt(data);
  },
  decrypt: (file: Uint8Array, identity: string) => {
    const decrypter = new Decrypter();
    decrypter.addIdentity(identity);
    return decrypter.decrypt(file, "uint8array");
  },
};

describe("age files", () => {
  for (const [kind, generate] of Object.entries(KINDS)) {
    it(`exchanges ${kind} files with the age-encryption library, both ways`, async () => {
      for (const size of SIZES) {
        const identity = await generate();
        const recipient = await identityToRecipient(identity);
        const data = content(size);
        const ours = await encryptAge(data, recipient);
        const theirs = await byLibrary.encrypt(data, recipient);
        expect(ours.length).toBe(theirs.length);
        expect(same(await byLibrary.decrypt(ours, identity), data)).toBe(true);
        expect(same(await decryptAge(theirs, [identity]), data)).toBe(true);
        expect(same(await decryptAge(ours, [identity]), data)).toBe(true);
      }
    });

    it(`refuses a ${kind} file altered anywhere, cut short, or for another key`, async () => {
      const identity = await generate();
      const other = await generate();
      const file = await encryptAge(
        content(65_537),
        await identityToRecipient(identity),
      );
      const payload = file.indexOf(
        0x0a,
        Buffer.from(file).indexOf("\n---") + 1,
      );
      const spots = [
        0,
        24,
        40,
        80,
        payload - 10,
        payload + 1,
        payload + 17,
        payload + 500,
        file.length - 20,
        file.length - 1,
      ];
      for (const at of spots) {
        const altered = file.slice();
        altered[at]! ^= 1;
        await failure(() => decryptAge(altered, [identity]));
      }
      for (const cut of [0, 10, 60, payload, payload + 8, payload + 17])
        await failure(() => decryptAge(file.slice(0, cut), [identity]));
      // The last chunk dropped: every chunk left is authentic.
      expect(
        await failure(() =>
          decryptAge(file.slice(0, payload + 17 + 65_552), [identity]),
        ),
      ).toContain("cut short");
      expect(await failure(() => decryptAge(file, [other]))).toContain(
        "does not open this file",
      );
      expect(
        same(await decryptAge(file, [other, identity]), content(65_537)),
      ).toBe(true);
    });
  }

  for (const [kind, generate] of Object.entries(KINDS)) {
    it(`opens a file of several ${kind} recipients with either of its keys`, async () => {
      const identities = [await generate(), await generate()];
      const encrypter = new Encrypter();
      for (const identity of identities)
        encrypter.addRecipient(await identityToRecipient(identity));
      const file = await encrypter.encrypt(content(100));
      for (const identity of identities)
        expect(same(await decryptAge(file, [identity]), content(100))).toBe(
          true,
        );
    });
  }

  // Written by age-encryption 0.3.1: since age 1.4 no tool makes such a file,
  // and those made before still have to open.
  it("opens a file of a classic and a post-quantum recipient with either of its keys", async () => {
    const file = Uint8Array.fromBase64(classicAndPostQuantum.file);
    for (const identity of [
      classicAndPostQuantum.x25519,
      classicAndPostQuantum.hybrid,
    ])
      expect(new TextDecoder().decode(await decryptAge(file, [identity]))).toBe(
        "opened by either key\n",
      );
  });

  it("reads an identity file as age-keygen writes it, comments included", async () => {
    const identity = await generateHybridIdentity();
    const recipient = await identityToRecipient(identity);
    const file = await encryptAge(content(10), recipient);
    const text = `# created: 2026-12-27\r\n# public key: ${recipient}\r\n${identity}\r\n`;
    expect(same(await decryptHostTar(file, text), content(10))).toBe(true);
    expect(await failure(() => decryptHostTar(file, "# nothing\n"))).toContain(
      "no age secret key",
    );
    // A secret of another kind never reaches the message.
    expect(await failure(() => decryptAge(file, ["hunter2"]))).not.toContain(
      "hunter2",
    );
  });

  /**
   * The CLI is not on every machine this runs on: nothing is installed for it.
   */
  it.skipIf(!Bun.which("age"))(
    "exchanges files with the age command line, both ways",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "bay-age-"));
      const age = (...args: string[]) => {
        const run = Bun.spawnSync(["age", ...args], { cwd: dir });
        if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      };
      try {
        for (const generate of Object.values(KINDS))
          for (const size of SIZES) {
            const identity = await generate();
            const recipient = await identityToRecipient(identity);
            const data = content(size);
            writeFileSync(join(dir, "key"), `${identity}\n`);
            writeFileSync(join(dir, "plain"), data);
            writeFileSync(join(dir, "ours"), await encryptAge(data, recipient));
            age("-d", "-i", "key", "-o", "opened", "ours");
            expect(same(readFileSync(join(dir, "opened")), data)).toBe(true);
            age("-r", recipient, "-o", "theirs", "plain");
            expect(
              same(
                await decryptAge(readFileSync(join(dir, "theirs")), [identity]),
                data,
              ),
            ).toBe(true);
          }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

/**
 * age's public test vectors (C2SP CCTV): each one a file, and what decrypting
 * it must answer. Armor and passphrases are left out, as Bay reads neither.
 */
describe("age's test vectors", () => {
  const files = (cctv as { default?: object }).default ?? cctv;
  const vectors = Object.entries(files as Record<string, Uint8Array>)
    .filter(([, bytes]) => bytes instanceof Uint8Array)
    .map(([name, bytes]) => {
      const raw = Buffer.from(bytes);
      const split = raw.indexOf("\n\n");
      const head = raw.subarray(0, split).toString("utf8");
      const all = (key: string) =>
        head
          .split("\n")
          .filter((line) => line.startsWith(`${key}: `))
          .map((line) => line.slice(key.length + 2));
      const body = raw.subarray(split + 2);
      return {
        name,
        expected: all("expect")[0],
        payload: all("payload")[0],
        identities: all("identity"),
        skipped: all("armored").length > 0 || all("passphrase").length > 0,
        file: all("compressed")[0] === "zlib" ? inflateSync(body) : body,
      };
    })
    .filter((vector) => !vector.skipped && vector.identities.length > 0);

  /** What each failure of a vector reads as here. */
  const REASONS: Record<string, RegExp> = {
    "header failure": /age header|not an age file/,
    "HMAC failure": /MAC does not match/,
    "no match": /does not open this file/,
    "payload failure": /cut short/,
  };

  it("covers both kinds of key, and every way to fail", () => {
    expect(vectors.length).toBeGreaterThan(70);
    expect(
      vectors.filter((it) => it.name.startsWith("hybrid")).length,
    ).toBeGreaterThan(15);
    expect([...new Set(vectors.map((it) => it.expected))].sort()).toEqual(
      ["success", ...Object.keys(REASONS)].sort(),
    );
  });

  for (const { name, expected, payload, identities, file } of vectors)
    it(`${name}: ${expected}`, async () => {
      if (expected === "success") {
        const opened = await decryptAge(file, identities);
        expect(createHash("sha256").update(opened).digest("hex")).toBe(
          payload!,
        );
        return;
      }
      expect(await failure(() => decryptAge(file, identities))).toMatch(
        REASONS[expected!]!,
      );
    });
});

describe("age public keys", () => {
  it("accepts the two kinds age-keygen makes, and says why it refuses another", async () => {
    const x25519 = await identityToRecipient(await generateX25519Identity());
    const hybrid = await identityToRecipient(await generateHybridIdentity());
    expect(() => parseAgeRecipient(x25519)).not.toThrow();
    expect(() => parseAgeRecipient(hybrid)).not.toThrow();

    const reason = (key: string) => failure(() => parseAgeRecipient(key));
    for (const key of ["age1tag1qqqq", "age1tagpq1qqqq", "age1yubikey1qqqq"])
      expect(await reason(key)).toContain("are not supported");
    const secret = await generateHybridIdentity();
    expect(await reason(secret)).toContain("secret key");
    expect(await reason(secret)).not.toContain(secret);
    expect(await reason("ssh-ed25519 AAAA")).toContain("not an age public key");
    expect(await reason("")).toContain("not an age public key");
    for (const key of [x25519, hybrid]) {
      expect(await reason(key.slice(0, -1))).toContain("checksum");
      expect(
        await reason(`${key.slice(0, -1)}${key.endsWith("q") ? "p" : "q"}`),
      ).toContain("checksum");
      expect(
        await reason(`${key.slice(0, 20)}${key.slice(20).toUpperCase()}`),
      ).toContain("mixes");
    }
  });

  it("refuses a well-formed key no file can be encrypted to", async () => {
    const good = bech32.decodeToBytes(
      await identityToRecipient(await generateX25519Identity()),
    ).bytes;
    const hybrid = bech32.fromWords(
      bech32.decode(
        (await identityToRecipient(
          await generateHybridIdentity(),
        )) as `${string}1${string}`,
        false,
      ).words,
    );
    const pq = (bytes: Uint8Array) =>
      bech32.encode("age1pq", bech32.toWords(bytes), false);
    const reason = (key: string) => failure(() => parseAgeRecipient(key));

    expect(() =>
      parseAgeRecipient(bech32.encodeFromBytes("age", good)),
    ).not.toThrow();
    expect(() => parseAgeRecipient(pq(hybrid))).not.toThrow();
    // Points of low order: the secret is the same for everybody.
    for (const first of [0, 1]) {
      const low = new Uint8Array(32);
      low[0] = first;
      expect(await reason(bech32.encodeFromBytes("age", low))).toContain(
        "open to anybody",
      );
      const half = hybrid.slice();
      half.set(low, 1184);
      expect(await reason(pq(half))).toContain("open to anybody");
    }
    // A coefficient of 3329 or more, in either place of a pair, first or last.
    for (const [at, bytes] of [
      [0, [0x01, 0x0d]],
      [1, [0x10, 0xd0]],
      [1150, [0x10, 0xd0]],
    ] as const) {
      const broken = hybrid.slice();
      broken.set(bytes, at);
      expect(await reason(pq(broken))).toContain("ML-KEM-768");
    }
  });

  it("decodes Bech32 as BIP 173 says", () => {
    for (const valid of [
      "A12UEL5L",
      "abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw",
      "split1checkupstagehandshakeupstreamerranterredcaperred2y9e3w",
    ])
      expect(() => decodeBech32(valid)).not.toThrow();
    for (const invalid of [
      "pzry9x0s0muk",
      "1pzry9x0s0muk",
      "x1b4n0q5v",
      "li1dgmt3",
      "A1G7SGD8",
      "10a06t8",
      "1qzzfhee",
    ])
      expect(() => decodeBech32(invalid)).toThrow();
  });
});
