import { createHash, randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 32;

/** PIN（4桁）をソルト付き scrypt で保存する。平文は保存しない。 */
export async function hashPin(pin: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scrypt(pin, salt, KEY_LENGTH)) as Buffer;
  return { salt, hash: derived.toString('hex') };
}

export function hashPinSync(pin: string): { salt: string; hash: string } {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, KEY_LENGTH) as Buffer;
  return { salt, hash: derived.toString('hex') };
}

export async function verifyPin(pin: string, salt: string, expectedHex: string): Promise<boolean> {
  const derived = (await scrypt(pin, salt, KEY_LENGTH)) as Buffer;
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(derived, expected);
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function newLeaseKey(): string {
  return `ahk_${randomBytes(24).toString('hex')}`;
}

/** キー順を固定した JSON。監査ログのハッシュを安定させるために使う。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(',')}}`;
}
