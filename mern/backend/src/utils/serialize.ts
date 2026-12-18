import mongoose from 'mongoose';
import type { Types } from 'mongoose';

export function idOf(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (value instanceof mongoose.Types.ObjectId) return value.toString();
  if (typeof value === 'object' && '_id' in value) return String((value as { _id: unknown })._id);
  return String(value);
}

export function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function serializeUser(user: {
  _id: Types.ObjectId | string;
  email: string;
  role: string;
  is_active: boolean;
  created_at?: Date;
  last_login_at?: Date | null;
}) {
  return {
    id: idOf(user._id),
    email: user.email,
    role: user.role === 'admin' ? 'admin' : 'user',
    is_active: Boolean(user.is_active),
    created_at: iso(user.created_at),
    last_login_at: iso(user.last_login_at),
  };
}

export function publicDoc<T extends Record<string, unknown>>(doc: T, extra: Record<string, unknown> = {}) {
  const candidate = doc as unknown as { toObject?: () => Record<string, unknown> };
  const raw = typeof candidate.toObject === 'function' ? candidate.toObject() : doc;
  const { _id, __v, ...rest } = raw as Record<string, unknown>;
  return { id: String(_id), ...rest, ...extra };
}
