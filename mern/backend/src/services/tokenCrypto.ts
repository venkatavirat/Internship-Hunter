import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/env.js';

/**
 * AES-256-GCM encryption for OAuth tokens stored at rest.
 * EMAIL_TOKEN_ENCRYPTION_KEY should be a 32-byte key encoded as base64 or hex.
 * In local development only, a gitignored key file is generated.
 */
let cachedKey: Buffer | null = null;

function loadKey(): Buffer {
  if (cachedKey) return cachedKey;
  const configured = config.email.tokenEncryptionKey;
  if (configured) {
    let raw: Buffer;
    try {
      raw = Buffer.from(configured, 'base64');
      if (raw.length !== 32) raw = Buffer.from(configured, 'hex');
    } catch {
      raw = Buffer.from(configured, 'utf8');
    }
    if (raw.length !== 32) {
      raw = crypto.createHash('sha256').update(configured).digest();
    }
    cachedKey = raw;
    return raw;
  }
  if (config.isProduction) {
    throw new Error('EMAIL_TOKEN_ENCRYPTION_KEY is required to store OAuth tokens in production.');
  }
  const keyPath = path.resolve(process.cwd(), 'data', '.mern_email_token_key');
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  if (fs.existsSync(keyPath)) {
    const value = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64');
    if (value.length === 32) {
      cachedKey = value;
      return value;
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('base64'), { encoding: 'utf8', mode: 0o600 });
  cachedKey = key;
  return key;
}

export function encryptionConfigured(): boolean {
  try {
    loadKey();
    return true;
  } catch {
    return false;
  }
}

export function encryptSecret(value: string | null | undefined): string {
  if (!value) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', loadKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(value: string | null | undefined): string {
  if (!value) return '';
  const parts = value.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored email token format is invalid. Reconnect the account.');
  }
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const encrypted = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', loadKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Stored email token could not be decrypted. Reconnect the account.');
  }
}

export function resetCryptoCache(): void {
  cachedKey = null;
}
