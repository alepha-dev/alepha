/**
 * Protected-envelope JSON/hex helpers shared by folio unlock, revert, and
 * protection hooks (#Q5479).
 */
export const parseProtectedEnvelope = (
  raw: string,
): { salt: string; iterations: number } | null => {
  try {
    const parsed = JSON.parse(raw) as {
      salt?: string;
      kdf?: { iterations?: number };
    };
    if (!parsed.salt) return null;
    return {
      salt: parsed.salt,
      iterations: parsed.kdf?.iterations ?? 600_000,
    };
  } catch {
    return null;
  }
};

export const hexToBytes = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    out[i / 2] = Number.parseInt(hex.substring(i, i + 2), 16);
  }
  return out;
};

export const decryptEnvelopeWithKey = async (
  key: CryptoKey,
  envelopeRaw: string,
): Promise<string> => {
  const env = JSON.parse(envelopeRaw) as { iv: string; ciphertext: string };
  const ivBytes = hexToBytes(env.iv);
  const ctBytes = hexToBytes(env.ciphertext);
  const decrypted = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes.buffer as ArrayBuffer },
    key,
    ctBytes.buffer as ArrayBuffer,
  );
  return new TextDecoder().decode(decrypted);
};
