import { createHmac, timingSafeEqual } from "crypto";

const TOKEN_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

function sign(payload: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is required for account sessions.");
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createAuthToken(userId: number): string {
  const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_SECONDS;
  const payload = `${userId}.${expiresAt}`;
  return `${payload}.${sign(payload)}`;
}

export function verifyAuthToken(token: string): number | null {
  const [idPart, expiryPart, signature, extra] = token.split(".");
  if (!idPart || !expiryPart || !signature || extra !== undefined) return null;
  const userId = Number(idPart);
  const expiresAt = Number(expiryPart);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(expiresAt)) return null;
  if (expiresAt <= Math.floor(Date.now() / 1000)) return null;
  try {
    const expected = Buffer.from(sign(`${idPart}.${expiryPart}`), "base64url");
    const actual = Buffer.from(signature, "base64url");
    return actual.length === expected.length && timingSafeEqual(actual, expected) ? userId : null;
  } catch {
    return null;
  }
}
