import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
export const SESSION_DAYS = 400;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, 32);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':').map((s) => Buffer.from(s, 'hex'));
  return timingSafeEqual(await scryptAsync(password.normalize('NFKC'), salt, 32), key);
}

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const nameKey = (name) => name.normalize('NFKC').toLocaleLowerCase('de');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newGroupCode() {
  // 248 = 8 * 31: größere Bytes verwerfen, damit alle Zeichen gleich wahrscheinlich sind
  let code = '';
  while (code.length < 8) {
    const byte = randomBytes(1)[0];
    if (byte < 248) code += ALPHABET[byte % 31];
  }
  return code;
}

/** Einfaches Limit im Speicher: höchstens `max` Versuche pro Schlüssel und Zeitfenster. */
export function createLimiter({ max, windowMs, now }) {
  const hits = new Map();
  return (key) => {
    const t = now();
    if (hits.size > 5000) for (const [k, h] of hits) if (h.until < t) hits.delete(k);
    let hit = hits.get(key);
    if (!hit || hit.until < t) hits.set(key, (hit = { n: 0, until: t + windowMs }));
    return ++hit.n <= max;
  };
}
