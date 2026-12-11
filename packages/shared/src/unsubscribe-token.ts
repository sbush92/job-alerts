// Signed per-watch unsubscribe tokens (docs/specs/alert-email.md, AC-14, AC-15).
// Format: `<watchId>.<base64url HMAC-SHA256(watchId, secret)>`. Tokens don't expire
// (spec Decision 3). Web Crypto only, so this runs in Node and the browser.

const encoder = new TextEncoder();

export async function createUnsubscribeToken(watchId: string, secret: string): Promise<string> {
  const key = await hmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(watchId));
  return `${watchId}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Returns the watch id when the token is valid for `secret`, otherwise `null`. */
export async function verifyUnsubscribeToken(
  token: string,
  secret: string,
): Promise<string | null> {
  const separator = token.lastIndexOf('.');
  if (separator <= 0 || separator === token.length - 1) return null;

  const watchId = token.slice(0, separator);
  const signature = fromBase64Url(token.slice(separator + 1));
  if (signature === null) return null;

  const key = await hmacKey(secret);
  // crypto.subtle.verify compares the signatures without leaking timing.
  const valid = await crypto.subtle.verify('HMAC', key, signature, encoder.encode(watchId));
  return valid ? watchId : null;
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Decodes canonical unpadded base64url, or returns `null`. */
function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  let binary: string;
  try {
    binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  // Reject non-canonical encodings (unused trailing bits set), so one token has one spelling.
  return toBase64Url(bytes) === value ? bytes : null;
}
