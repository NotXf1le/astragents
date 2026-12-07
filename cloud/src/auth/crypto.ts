const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8(value: string): Uint8Array {
  return encoder.encode(value);
}

export function decodeUtf8(value: Uint8Array): string {
  return decoder.decode(value);
}

function ownedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function base64UrlEncode(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

export function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) {
    throw new Error("Invalid base64url value");
  }
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + padding);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    ownedArrayBuffer(utf8(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function hmacSha256(secret: string, value: string): Promise<string> {
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, ownedArrayBuffer(utf8(value)));
  return base64UrlEncode(new Uint8Array(signature));
}

export async function verifyHmacSha256(secret: string, value: string, signature: string): Promise<boolean> {
  let decoded: Uint8Array;
  try {
    decoded = base64UrlDecode(signature);
  } catch {
    return false;
  }
  const key = await importHmacKey(secret);
  return crypto.subtle.verify(
    "HMAC",
    key,
    ownedArrayBuffer(decoded),
    ownedArrayBuffer(utf8(value)),
  );
}

export async function sha256(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? utf8(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", ownedArrayBuffer(bytes));
  return base64UrlEncode(new Uint8Array(digest));
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? utf8(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", ownedArrayBuffer(bytes));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

const HUMAN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomHumanCode(characterCount = 8): string {
  const result: string[] = [];
  const rejectionLimit = Math.floor(256 / HUMAN_ALPHABET.length) * HUMAN_ALPHABET.length;

  while (result.length < characterCount) {
    const bytes = new Uint8Array(characterCount);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= rejectionLimit) {
        continue;
      }
      const character = HUMAN_ALPHABET[byte % HUMAN_ALPHABET.length];
      if (character) {
        result.push(character);
      }
      if (result.length === characterCount) {
        break;
      }
    }
  }

  return result.join("");
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = utf8(left);
  const rightBytes = utf8(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let difference = leftBytes.length ^ rightBytes.length;

  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }

  return difference === 0;
}
