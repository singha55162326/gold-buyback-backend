import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const VERSION_PREFIX = 'v1';
const IV_BYTES = 12;

/**
 * Derive a 32-byte AES-256 key for reversible password storage.
 *
 * Uses `PASSWORD_VAULT_KEY` when configured, otherwise falls back to a
 * domain-separated derivation from `JWT_ACCESS_SECRET` so existing
 * deployments continue working without extra env setup.
 */
function resolveKey(): Buffer {
  const secret =
    process.env.PASSWORD_VAULT_KEY?.trim() ||
    process.env.JWT_ACCESS_SECRET?.trim();
  if (!secret) {
    throw new Error(
      'Missing PASSWORD_VAULT_KEY or JWT_ACCESS_SECRET for password vault encryption.',
    );
  }
  return createHash('sha256')
    .update(`kpv-password-vault:${secret}`, 'utf8')
    .digest();
}

/** Encrypt a plaintext password using AES-256-GCM. */
export function encryptPassword(plaintext: string): string {
  const key = resolveKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION_PREFIX,
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

/**
 * Decrypt a value produced by `encryptPassword`.
 * Returns `null` when missing, malformed, or encrypted with a different key.
 */
export function decryptPassword(
  encrypted: string | null | undefined,
): string | null {
  if (!encrypted) return null;
  const parts = encrypted.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) return null;

  try {
    const [, ivB64, tagB64, dataB64] = parts;
    const key = resolveKey();
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const data = Buffer.from(dataB64, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
    return plaintext.toString('utf8');
  } catch {
    return null;
  }
}
