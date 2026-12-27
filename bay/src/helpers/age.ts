import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  webcrypto,
} from "node:crypto";

import { AlephaError } from "alepha";

import { decodeBech32 } from "./bech32.ts";

/**
 * The age v1 file format (https://age-encryption.org/v1), for the two kinds of
 * key `age-keygen` makes (#Q6383): X25519 (`age1...`) and post-quantum
 * (`age1pq1...`, ML-KEM-768 with X25519). Host backups are such files, so the
 * `age` command line opens them.
 *
 * Every primitive is Bun's own; only the format is written here. As strict as
 * age: whatever is not the one canonical encoding is refused, and no byte of
 * the payload is given back before the whole file has been authenticated.
 *
 * Not supported: passphrases, ASCII armor, plugins and hardware keys.
 */

type Bytes = Uint8Array<ArrayBuffer>;

/** A line `-> <type> <arg>...` of the header, and the bytes under it. */
interface Stanza {
  args: string[];
  body: Bytes;
}

/** A public key: it wraps a file's key in a stanza only its identity opens. */
export interface AgeRecipient {
  wrap(fileKey: Bytes): Promise<Stanza>;
}

/** A private key: it answers the file's key, or undefined when none is for it. */
interface AgeIdentity {
  unwrap(stanzas: Stanza[]): Promise<Bytes | undefined>;
}

const VERSION = "age-encryption.org/v1";
const FILE_KEY_LENGTH = 16;
const NONCE_LENGTH = 16;
const MAC_LENGTH = 32;
const TAG_LENGTH = 16;
const CHUNK = 64 * 1024;
const BODY_LINE = 48;

const X25519 = "X25519";
const X25519_LABEL = "age-encryption.org/v1/X25519";
const X25519_LENGTH = 32;

const HYBRID = "mlkem768x25519";
const HYBRID_LABEL = "age-encryption.org/mlkem768x25519";
const MLKEM_PUBLIC_LENGTH = 1184;
const MLKEM_CIPHERTEXT_LENGTH = 1088;
const MLKEM_SEED_LENGTH = 64;
const MLKEM_MODULUS = 3329;

const { subtle } = webcrypto;
const text = new TextEncoder();
const concat = (...parts: Uint8Array[]): Bytes =>
  new Uint8Array(Buffer.concat(parts));

// -- Primitives, all Bun's ---------------------------------------------------

const hkdf = (key: Uint8Array, salt: Uint8Array, label: string): Bytes =>
  new Uint8Array(hkdfSync("sha256", key, salt, label, 32));

const hmac = (key: Uint8Array, ...parts: Uint8Array[]): Bytes => {
  const mac = createHmac("sha256", key);
  for (const part of parts) mac.update(part);
  return new Uint8Array(mac.digest());
};

const chachaKey = (key: Bytes) =>
  subtle.importKey("raw-secret", key, "ChaCha20-Poly1305", false, [
    "encrypt",
    "decrypt",
  ]);

const seal = async (key: webcrypto.CryptoKey, nonce: Bytes, data: Bytes) =>
  new Uint8Array(
    await subtle.encrypt({ name: "ChaCha20-Poly1305", iv: nonce }, key, data),
  );

/** The plaintext, or undefined when the tag does not match. */
const open = async (
  key: webcrypto.CryptoKey,
  nonce: Bytes,
  data: Bytes,
): Promise<Bytes | undefined> => {
  try {
    return new Uint8Array(
      await subtle.decrypt({ name: "ChaCha20-Poly1305", iv: nonce }, key, data),
    );
  } catch (error) {
    if ((error as Error).name === "OperationError") return undefined;
    throw error;
  }
};

/** The ASN.1 in front of an X25519 key: `node:crypto` takes no bare one. */
const X25519_PKCS8 = Uint8Array.fromHex("302e020100300506032b656e04220420");
const X25519_SPKI = Uint8Array.fromHex("302a300506032b656e032100");
const X25519_BASE = new Uint8Array(X25519_LENGTH);
X25519_BASE[0] = 9;

/**
 * The shared secret, or undefined for a low-order point, which gives every key
 * the same one: anybody could then open the file.
 */
const x25519 = (secret: Uint8Array, point: Uint8Array): Bytes | undefined => {
  const privateKey = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8, secret]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI, point]),
    format: "der",
    type: "spki",
  });
  try {
    const shared = diffieHellman({ privateKey, publicKey });
    return shared.some((byte) => byte !== 0)
      ? new Uint8Array(shared)
      : undefined;
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_CRYPTO_OPERATION_FAILED")
      return undefined;
    throw error;
  }
};

const x25519Public = (secret: Uint8Array): Bytes =>
  x25519(secret, X25519_BASE)!;

/** A share read from a file, with this identity's half. */
const openShare = (secret: Uint8Array, share: Uint8Array): Bytes => {
  const shared = x25519(secret, share);
  if (!shared)
    throw new AlephaError("the age header has an invalid X25519 share");
  return shared;
};

/** A fresh share for a public key, which `parseAgeRecipient` has checked. */
const newShare = (recipient: Uint8Array) => {
  const ephemeral = randomBytes(X25519_LENGTH);
  return {
    share: x25519Public(ephemeral),
    secret: x25519(ephemeral, recipient)!,
  };
};

// -- Encoding ----------------------------------------------------------------

const toBase64 = (data: Uint8Array): string =>
  Buffer.from(data).toString("base64").replace(/=+$/, "");

/** Base64 with no padding, in its one canonical spelling. */
const fromBase64 = (value: string): Bytes => {
  const data = new Uint8Array(Buffer.from(value, "base64"));
  if (toBase64(data) !== value)
    throw new AlephaError("the age header has invalid base64");
  return data;
};

/** The header up to `---`, which is what its MAC covers. */
const encodeHeader = (stanzas: Stanza[]): Bytes => {
  const lines = [VERSION];
  for (const { args, body } of stanzas) {
    lines.push(`-> ${args.join(" ")}`);
    const encoded = toBase64(body);
    // 48 bytes are 64 characters. The last line is always a short one, empty
    // when the body ends on a full line.
    for (let i = 0; i <= encoded.length; i += 64)
      lines.push(encoded.slice(i, i + 64));
  }
  return text.encode(`${lines.join("\n")}\n---`);
};

interface Header {
  stanzas: Stanza[];
  /** The bytes the MAC covers. */
  covered: Bytes;
  mac: Bytes;
  /** Where the payload starts. */
  end: number;
}

const parseHeader = (file: Bytes): Header => {
  let at = 0;
  const readLine = (): string => {
    const end = file.indexOf(0x0a, at);
    if (end < 0) throw new AlephaError("the age header is cut short");
    const line = Buffer.from(file.subarray(at, end)).toString("latin1");
    at = end + 1;
    return line;
  };
  if (readLine() !== VERSION)
    throw new AlephaError(`it is not an age file (${VERSION})`);
  const stanzas: Stanza[] = [];
  for (;;) {
    const start = at;
    const line = readLine();
    if (line.startsWith("--- ")) {
      const mac = fromBase64(line.slice(4));
      if (mac.length !== MAC_LENGTH)
        throw new AlephaError("the age header has an invalid MAC");
      return {
        stanzas,
        covered: file.slice(0, start + 3),
        mac,
        end: at,
      };
    }
    const [arrow, ...args] = line.split(" ");
    if (
      arrow !== "->" ||
      !args.length ||
      args.some((arg) => !/^[\x21-\x7e]+$/.test(arg))
    )
      throw new AlephaError("the age header has an invalid stanza");
    const body: Bytes[] = [];
    for (;;) {
      const part = fromBase64(readLine());
      if (part.length > BODY_LINE)
        throw new AlephaError("the age header has an invalid stanza");
      body.push(part);
      if (part.length < BODY_LINE) break;
    }
    stanzas.push({ args, body: concat(...body) });
  }
};

/** The stanzas of one type, each checked to have one share and a file key. */
const stanzasOf = (stanzas: Stanza[], type: string, shareLength: number) =>
  stanzas
    .filter((stanza) => stanza.args[0] === type)
    .map(({ args, body }) => {
      const share = args.length === 2 ? fromBase64(args[1]!) : undefined;
      if (
        share?.length !== shareLength ||
        body.length !== FILE_KEY_LENGTH + TAG_LENGTH
      )
        throw new AlephaError(`the age header has an invalid ${type} stanza`);
      return { share, body };
    });

// -- X25519 keys -------------------------------------------------------------

const x25519Wrap = (secret: Bytes, share: Bytes, recipient: Bytes) =>
  chachaKey(hkdf(secret, concat(share, recipient), X25519_LABEL));

/** The one use of a wrapping key, so its nonce is zero. */
const ZERO_NONCE = new Uint8Array(12);

const x25519Recipient = (recipient: Bytes): AgeRecipient => ({
  wrap: async (fileKey) => {
    const { share, secret } = newShare(recipient);
    const key = await x25519Wrap(secret, share, recipient);
    return {
      args: [X25519, toBase64(share)],
      body: await seal(key, ZERO_NONCE, fileKey),
    };
  },
});

const x25519Identity = (identity: Bytes): AgeIdentity => ({
  unwrap: async (stanzas) => {
    for (const { share, body } of stanzasOf(stanzas, X25519, X25519_LENGTH)) {
      const secret = openShare(identity, share);
      const recipient = x25519Public(identity);
      const key = await x25519Wrap(secret, share, recipient);
      const fileKey = await open(key, ZERO_NONCE, body);
      if (fileKey) return fileKey;
    }
    return undefined;
  },
});

// -- Post-quantum keys: X-Wing (ML-KEM-768 with X25519), then HPKE ------------

/** X-Wing's combiner (draft-connolly-cfrg-xwing-kem), its label included. */
const xwingSecret = (
  mlkemSecret: Uint8Array,
  x25519Secret: Uint8Array,
  share: Uint8Array,
  recipient: Uint8Array,
): Bytes =>
  new Uint8Array(
    createHash("sha3-256")
      .update(mlkemSecret)
      .update(x25519Secret)
      .update(share)
      .update(recipient)
      .update("\\.//^\\")
      .digest(),
  );

/** KEM X-Wing (0x647a), KDF HKDF-SHA256 (1), AEAD ChaCha20-Poly1305 (3). */
const HPKE_SUITE = concat(
  text.encode("HPKE"),
  Uint8Array.of(0x64, 0x7a, 0x00, 0x01, 0x00, 0x03),
);

/**
 * HPKE's key schedule in base mode (RFC 9180, section 5.1). Its labelled
 * extract and expand are the two halves of HKDF, which no API gives apart:
 * both are one HMAC, as nothing here is longer than one block.
 */
const hpkeContext = async (secret: Bytes) => {
  const label = (name: string) =>
    concat(text.encode("HPKE-v1"), HPKE_SUITE, text.encode(name));
  const none = new Uint8Array(0);
  const extract = (salt: Bytes, name: string, input: Uint8Array) =>
    hmac(salt, label(name), input);
  const context = concat(
    Uint8Array.of(0),
    extract(none, "psk_id_hash", none),
    extract(none, "info_hash", text.encode(HYBRID_LABEL)),
  );
  const prk = extract(secret, "secret", none);
  const expand = (name: string, length: number) =>
    hmac(
      prk,
      Uint8Array.of(0, length),
      label(name),
      context,
      Uint8Array.of(1),
    ).slice(0, length);
  return {
    key: await chachaKey(expand("key", 32)),
    nonce: expand("base_nonce", 12),
  };
};

const hybridRecipient = (recipient: Bytes): AgeRecipient => ({
  wrap: async (fileKey) => {
    const mlkemPublic = await subtle.importKey(
      "raw-public",
      recipient.slice(0, MLKEM_PUBLIC_LENGTH),
      "ML-KEM-768",
      false,
      ["encapsulateBits"],
    );
    const point = recipient.slice(MLKEM_PUBLIC_LENGTH);
    const { sharedKey, ciphertext } = await subtle.encapsulateBits(
      "ML-KEM-768",
      mlkemPublic,
    );
    const { share, secret: x25519Secret } = newShare(point);
    const secret = xwingSecret(
      new Uint8Array(sharedKey),
      x25519Secret,
      share,
      point,
    );
    const { key, nonce } = await hpkeContext(secret);
    return {
      args: [HYBRID, toBase64(concat(new Uint8Array(ciphertext), share))],
      body: await seal(key, nonce, fileKey),
    };
  },
});

const hybridIdentity = (identity: Bytes): AgeIdentity => ({
  unwrap: async (stanzas) => {
    const length = MLKEM_CIPHERTEXT_LENGTH + X25519_LENGTH;
    const mine = stanzasOf(stanzas, HYBRID, length);
    if (!mine.length) return undefined;
    // X-Wing keeps one seed: both private keys are read out of it.
    const seed = new Uint8Array(
      createHash("shake256", {
        outputLength: MLKEM_SEED_LENGTH + X25519_LENGTH,
      })
        .update(identity)
        .digest(),
    );
    const mlkemSecret = await subtle.importKey(
      "raw-seed",
      seed.slice(0, MLKEM_SEED_LENGTH),
      "ML-KEM-768",
      false,
      ["decapsulateBits"],
    );
    const x25519Secret = seed.slice(MLKEM_SEED_LENGTH);
    const recipient = x25519Public(x25519Secret);
    for (const { share: encapsulated, body } of mine) {
      const share = encapsulated.slice(MLKEM_CIPHERTEXT_LENGTH);
      const shared = await subtle.decapsulateBits(
        "ML-KEM-768",
        mlkemSecret,
        encapsulated.slice(0, MLKEM_CIPHERTEXT_LENGTH),
      );
      const secret = xwingSecret(
        new Uint8Array(shared),
        openShare(x25519Secret, share),
        share,
        recipient,
      );
      const { key, nonce } = await hpkeContext(secret);
      const fileKey = await open(key, nonce, body);
      if (fileKey) return fileKey;
    }
    return undefined;
  },
});

// -- Keys as text ------------------------------------------------------------

const decodeKey = (
  key: string,
  what: string,
  prefix: string,
  length: number,
): Bytes => {
  let decoded: ReturnType<typeof decodeBech32>;
  try {
    decoded = decodeBech32(key);
  } catch (error) {
    throw new AlephaError(
      `the age ${what} is not valid: ${(error as Error).message}`,
    );
  }
  if (decoded.prefix !== prefix || decoded.bytes.length !== length)
    throw new AlephaError(
      `the age ${what} is not valid: it has the wrong length`,
    );
  return new Uint8Array(decoded.bytes);
};

/** An X25519 public key anybody could stand in for. */
const checkPoint = (point: Uint8Array): void => {
  if (!x25519(randomBytes(X25519_LENGTH), point))
    throw new AlephaError(
      "the age public key is not valid: files encrypted to it would be open to anybody",
    );
};

/**
 * FIPS 203's check of an ML-KEM public key: its coefficients, 12 bits each
 * before a 32-byte seed, are all below the modulus. Bun checks it too, but
 * only once a backup encrypts to the key.
 */
const checkMlkemKey = (key: Uint8Array): void => {
  for (let i = 0; i < MLKEM_PUBLIC_LENGTH - 32; i += 3) {
    const pair = key[i]! | (key[i + 1]! << 8) | (key[i + 2]! << 16);
    if ((pair & 0xfff) >= MLKEM_MODULUS || pair >>> 12 >= MLKEM_MODULUS)
      throw new AlephaError(
        "the age public key is not valid: its ML-KEM-768 half is not a key",
      );
  }
};

/**
 * Read a public key (`age1...` or `age1pq1...`). Throws, saying why, on any
 * other and on one no file can be encrypted to: a host backup must not be
 * the first to find out.
 */
export const parseAgeRecipient = (recipient: string): AgeRecipient => {
  const what = "public key";
  if (/^AGE-SECRET-KEY-/i.test(recipient))
    throw new AlephaError(
      "this is an age secret key, which stays off the host: give the public key age-keygen prints (age1pq1... or age1...)",
    );
  if (recipient.startsWith("age1pq1")) {
    const key = decodeKey(
      recipient,
      what,
      "age1pq",
      MLKEM_PUBLIC_LENGTH + X25519_LENGTH,
    );
    checkMlkemKey(key);
    checkPoint(key.subarray(MLKEM_PUBLIC_LENGTH));
    return hybridRecipient(key);
  }
  // `age1tag1...`, `age1tagpq1...` and a plugin's `age1<name>1...`: a native
  // key has no other `1`, which is not a Bech32 character.
  if (/^age1[^1]+1/.test(recipient))
    throw new AlephaError(
      `hardware and plugin age keys (${recipient.slice(0, recipient.indexOf("1", 4) + 1)}...) are not supported: use a key age-keygen makes (age1pq1... or age1...)`,
    );
  if (recipient.startsWith("age1")) {
    const key = decodeKey(recipient, what, "age", X25519_LENGTH);
    checkPoint(key);
    return x25519Recipient(key);
  }
  throw new AlephaError(
    "it is not an age public key: age-keygen prints one starting with age1pq1 or age1",
  );
};

const parseIdentity = (identity: string): AgeIdentity => {
  const what = "secret key";
  if (identity.startsWith("AGE-SECRET-KEY-PQ-1"))
    return hybridIdentity(decodeKey(identity, what, "age-secret-key-pq-", 32));
  if (identity.startsWith("AGE-SECRET-KEY-1"))
    return x25519Identity(
      decodeKey(identity, what, "age-secret-key-", X25519_LENGTH),
    );
  // Never the text itself: it may be a secret of another kind.
  throw new AlephaError(
    "it is not an age secret key Bay reads: one starts with AGE-SECRET-KEY-PQ-1 or AGE-SECRET-KEY-1",
  );
};

// -- Files -------------------------------------------------------------------

/** A chunk's nonce: its number on 11 bytes, then 1 for the last chunk. */
const chunkNonce = (index: number, last: boolean): Bytes => {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(3, BigInt(index));
  nonce[11] = last ? 1 : 0;
  return nonce;
};

const payloadKey = (fileKey: Bytes, nonce: Bytes) =>
  chachaKey(hkdf(fileKey, nonce, "payload"));

const headerMac = (fileKey: Bytes, covered: Bytes) =>
  hmac(hkdf(fileKey, new Uint8Array(0), "header"), covered);

/** Encrypt `data` to one public key, as a binary age file. */
export const encryptAge = async (
  data: Uint8Array,
  recipient: string,
): Promise<Uint8Array> => {
  const fileKey = new Uint8Array(randomBytes(FILE_KEY_LENGTH));
  const covered = encodeHeader([
    await parseAgeRecipient(recipient).wrap(fileKey),
  ]);
  const nonce = new Uint8Array(randomBytes(NONCE_LENGTH));
  const parts: Uint8Array[] = [
    covered,
    text.encode(` ${toBase64(headerMac(fileKey, covered))}\n`),
    nonce,
  ];
  const key = await payloadKey(fileKey, nonce);
  // An empty file is one empty chunk; no other file ends on one.
  const chunks = Math.max(1, Math.ceil(data.length / CHUNK));
  for (let i = 0; i < chunks; i++)
    parts.push(
      await seal(
        key,
        chunkNonce(i, i === chunks - 1),
        new Uint8Array(data.subarray(i * CHUNK, (i + 1) * CHUNK)),
      ),
    );
  return concat(...parts);
};

/**
 * Decrypt a binary age file with the first of `identities` it was encrypted
 * to. Throws on a file altered anywhere, or cut short, and then gives none of
 * its content.
 */
export const decryptAge = async (
  file: Uint8Array,
  identities: string[],
): Promise<Uint8Array> => {
  const keys = identities.map(parseIdentity);
  const bytes = new Uint8Array(file);
  const { stanzas, covered, mac, end } = parseHeader(bytes);
  // A passphrase stanza next to a key's would let its author be mistaken.
  if (stanzas.length > 1 && stanzas.some((it) => it.args[0] === "scrypt"))
    throw new AlephaError("the age header has an invalid scrypt stanza");

  let fileKey: Bytes | undefined;
  for (const key of keys) {
    fileKey = await key.unwrap(stanzas);
    if (fileKey) break;
  }
  if (!fileKey)
    throw new AlephaError("this age secret key does not open this file");
  if (!timingSafeEqual(mac, headerMac(fileKey, covered)))
    throw new AlephaError("the age header was altered: its MAC does not match");

  const nonce = bytes.slice(end, end + NONCE_LENGTH);
  if (nonce.length !== NONCE_LENGTH)
    throw new AlephaError("the age header is cut short");
  const payload = bytes.subarray(end + NONCE_LENGTH);
  const key = await payloadKey(fileKey, nonce);
  const size = CHUNK + TAG_LENGTH;
  const chunks = Math.max(1, Math.ceil(payload.length / size));
  const parts: Uint8Array[] = [];
  for (let i = 0; i < chunks; i++) {
    const last = i === chunks - 1;
    const chunk = await open(
      key,
      chunkNonce(i, last),
      payload.slice(i * size, (i + 1) * size),
    );
    if (!chunk || (last && i > 0 && chunk.length === 0))
      throw new AlephaError("the age file was altered, or is cut short");
    parts.push(chunk);
  }
  return concat(...parts);
};
