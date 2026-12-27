import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;
const DIGITS = 6;

export function decodeBase32(value: string): Buffer {
  const normalized = value.toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  let accumulator = 0;
  let bits = 0;
  const output: number[] = [];
  for (const char of normalized) {
    const digit = BASE32_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error("Invalid base32 value");
    accumulator = (accumulator << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((accumulator >>> bits) & 255);
    }
  }
  if (output.length < 20) throw new Error("TOTP secret must contain at least 160 bits");
  return Buffer.from(output);
}

export function totpCodeAtStep(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

export function matchingTotpStep(secret: string, code: string, nowMs = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const currentStep = Math.floor(nowMs / 1000 / STEP_SECONDS);
  const supplied = Buffer.from(code, "ascii");
  for (const step of [currentStep, currentStep - 1, currentStep + 1]) {
    if (step < 0) continue;
    if (timingSafeEqual(Buffer.from(totpCodeAtStep(secret, step), "ascii"), supplied)) return step;
  }
  return null;
}

export function encryptTotpSecret(
  secret: string,
  key: Buffer,
): { ciphertext: Buffer; nonce: Buffer; tag: Buffer } {
  decodeBase32(secret);
  if (key.length !== 32) throw new Error("AUTH_ENCRYPTION_KEY must decode to 32 bytes");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(secret.toUpperCase().replace(/\s/g, ""), "utf8"),
    cipher.final(),
  ]);
  return { ciphertext, nonce, tag: cipher.getAuthTag() };
}

export function decryptTotpSecret(encrypted: string, key: Buffer): string {
  if (key.length !== 32) throw new Error("AUTH_ENCRYPTION_KEY must decode to 32 bytes");
  const parts = encrypted.split(".");
  if (parts.length !== 3) throw new Error("Invalid encrypted TOTP secret");
  const [nonceText, tagText, ciphertextText] = parts;
  if (!nonceText || !tagText || !ciphertextText) throw new Error("Invalid encrypted TOTP secret");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonceText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  decodeBase32(plaintext);
  return plaintext;
}

export function encryptionKeyFromEnv(value: string | undefined): Buffer {
  if (!value) throw new Error("AUTH_ENCRYPTION_KEY is required");
  const normalized = value.trim();
  const key = Buffer.from(normalized, "base64");
  if (
    key.length !== 32 ||
    key.toString("base64").replace(/=+$/, "") !== normalized.replace(/=+$/, "")
  )
    throw new Error("AUTH_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  return key;
}
