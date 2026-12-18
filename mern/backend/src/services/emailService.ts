import crypto from 'node:crypto';
import { config } from '../config/env.js';
import {
  Application, ApplicationEvent, AutomationSettings, EmailAccount, EmailMessage, EmailOAuthState,
  EmailSyncRun, JobLock, User, type EmailAccountDoc, type EmailMessageDoc,
} from '../models/index.js';
import { addApplicationEvent, shouldAdvanceStatus } from './applicationService.js';
import { classifyEmail, type EmailClassification } from './emailClassifier.js';
import { normalizeUrl } from './jobSources.js';
import { emitToUser } from './realtime.js';
import { decryptSecret, encryptSecret, encryptionConfigured } from './tokenCrypto.js';

export const GMAIL_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'];
export const OUTLOOK_SCOPES = ['offline_access', 'User.Read', 'Mail.Read'];
const GMAIL_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GMAIL_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const OUTLOOK_AUTH_URL = 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize';
const OUTLOOK_TOKEN_URL = 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token';
const GRAPH_API = 'https://graph.microsoft.com/v1.0';

const FREQUENCY_INTERVALS: Record<string, number | null> = {
  manual: null, every_6h: 6 * 3600, every_12h: 12 * 3600, daily: 24 * 3600, weekly: 7 * 24 * 3600,
};

export class EmailIntegrationError extends Error {
  constructor(message: string) { super(message); this.name = 'EmailIntegrationError'; }
}
export class EmailConfigError extends EmailIntegrationError {}
export class EmailAuthError extends EmailIntegrationError {}
export class EmailRateLimitError extends EmailIntegrationError {
  retryAfter: number | null;
  constructor(message = 'Provider rate limit reached. Try again later.', retryAfter: number | null = null) {
    super(message); this.name = 'EmailRateLimitError'; this.retryAfter = retryAfter;
  }
}
export class EmailTransientError extends EmailIntegrationError {}
export class EmailProviderError extends EmailIntegrationError {
  statusCode?: number;
  constructor(message: string, statusCode?: number) { super(message); this.name = 'EmailProviderError'; this.statusCode = statusCode; }
}

function requireProvider(provider: string): 'gmail' | 'outlook' {
  const normalized = String(provider || '').trim().toLowerCase();
  if (!['gmail', 'outlook'].includes(normalized)) throw new EmailConfigError('Unsupported email provider.');
  return normalized as 'gmail' | 'outlook';
}

function providerConfigured(provider: 'gmail' | 'outlook'): boolean {
  if (provider === 'gmail') return Boolean(config.email.gmailClientId && config.email.gmailClientSecret);
  return Boolean(config.email.outlookClientId && config.email.outlookClientSecret);
}

function tenant(): string {
  return (config.email.outlookTenant || 'common').replace(/[^A-Za-z0-9.\-]/g, '') || 'common';
}

function redirectBase(req?: { protocol?: string; get?: (name: string) => string | undefined }): string {
  const configured = config.email.oauthRedirectBase.replace(/\/$/, '');
  if (configured) return configured;
  const host = req?.get?.('host');
  if (req?.protocol && host) return `${req.protocol}://${host}`;
  return 'http://127.0.0.1:4100';
}

export function buildRedirectUri(provider: 'gmail' | 'outlook', req?: { protocol?: string; get?: (name: string) => string | undefined }): string {
  return `${redirectBase(req)}/api/emails/oauth/${provider}/callback`;
}

export function frontendRedirectUrl(connected: boolean, message = ''): string {
  const base = (config.frontendOrigins[0] || config.frontendOrigin || 'http://localhost:5174').replace(/\/$/, '');
  const params = new URLSearchParams({ tab: 'emails' });
  if (connected) params.set('email_connected', '1');
  else params.set('email_error', (message || 'Could not connect the email account.').slice(0, 200));
  return `${base}/app?${params.toString()}`;
}

export function providerInfo() {
  const ready = encryptionConfigured();
  return [
    {
      provider: 'gmail', label: 'Gmail', configured: providerConfigured('gmail'), encryption_ready: ready,
      scopes: GMAIL_SCOPES, read_only: true,
      permissions_explanation: 'Read-only access to your Gmail messages so Internship Hunter can find application confirmations, assessments, interviews, and offers. It cannot send, delete, or modify email.',
      setup_hint: 'Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET on the backend and add the callback URI in Google Cloud OAuth credentials.',
    },
    {
      provider: 'outlook', label: 'Outlook / Microsoft 365', configured: providerConfigured('outlook'), encryption_ready: ready,
      scopes: OUTLOOK_SCOPES, read_only: true,
      permissions_explanation: 'Read-only access to your Outlook mailbox (Mail.Read) and basic profile email. It cannot send, delete, or modify email.',
      setup_hint: 'Set OUTLOOK_CLIENT_ID and OUTLOOK_CLIENT_SECRET on the backend and add the callback URI in Microsoft Entra app registration.',
    },
  ];
}

function hashState(state: string): string {
  return crypto.createHash('sha256').update(state).digest('hex');
}

export async function createConnectUrl(userId: string, providerInput: string, req?: { protocol?: string; get?: (name: string) => string | undefined }) {
  const provider = requireProvider(providerInput);
  if (!providerConfigured(provider)) throw new EmailConfigError(`${provider === 'gmail' ? 'Gmail' : 'Outlook'} OAuth is not configured on this server. Add backend client credentials first.`);
  if (!encryptionConfigured()) throw new EmailConfigError('Token encryption is not configured on this server. Set EMAIL_TOKEN_ENCRYPTION_KEY first.');
  const redirectUri = buildRedirectUri(provider, req);
  const state = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  await EmailOAuthState.deleteMany({ user_id: userId, expires_at: { $lt: new Date(now.getTime() - 3600_000) } });
  await EmailOAuthState.create({
    state_hash: hashState(state), user_id: userId, provider, redirect_uri: redirectUri,
    expires_at: new Date(now.getTime() + 10 * 60 * 1000), created_at: now,
  });
  let authorizationUrl: string;
  let explanation: string;
  if (provider === 'gmail') {
    const params = new URLSearchParams({
      client_id: config.email.gmailClientId, redirect_uri: redirectUri, response_type: 'code',
      scope: GMAIL_SCOPES.join(' '), access_type: 'offline', prompt: 'consent',
      include_granted_scopes: 'true', state,
    });
    authorizationUrl = `${GMAIL_AUTH_URL}?${params.toString()}`;
    explanation = 'Read-only access to Gmail. Internship Hunter cannot send, delete, or modify email.';
  } else {
    const params = new URLSearchParams({
      client_id: config.email.outlookClientId, response_type: 'code', redirect_uri: redirectUri,
      response_mode: 'query', scope: OUTLOOK_SCOPES.join(' '), state,
    });
    authorizationUrl = `${OUTLOOK_AUTH_URL.replace('{tenant}', tenant())}?${params.toString()}`;
    explanation = 'Read-only access to Outlook mail (Mail.Read). Internship Hunter cannot send, delete, or modify email.';
  }
  return {
    provider, authorization_url: authorizationUrl, state, redirect_uri: redirectUri,
    scopes: provider === 'gmail' ? GMAIL_SCOPES : OUTLOOK_SCOPES, permissions_explanation: explanation,
  };
}

function tokenExpiry(expiresIn: unknown): Date | null {
  const seconds = Number(expiresIn);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(Date.now() + Math.max(seconds - 60, 0) * 1000);
}

async function exchangeCode(provider: 'gmail' | 'outlook', code: string, redirectUri: string): Promise<Record<string, unknown>> {
  let url: string; let body: URLSearchParams;
  if (provider === 'gmail') {
    url = GMAIL_TOKEN_URL;
    body = new URLSearchParams({
      client_id: config.email.gmailClientId, client_secret: config.email.gmailClientSecret,
      code, grant_type: 'authorization_code', redirect_uri: redirectUri,
    });
  } else {
    url = OUTLOOK_TOKEN_URL.replace('{tenant}', tenant());
    body = new URLSearchParams({
      client_id: config.email.outlookClientId, client_secret: config.email.outlookClientSecret,
      code, grant_type: 'authorization_code', redirect_uri: redirectUri, scope: OUTLOOK_SCOPES.join(' '),
    });
  }
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new EmailTransientError('Email provider timed out while completing sign-in.');
    throw new EmailTransientError('Could not reach the email provider while completing sign-in.');
  }
  if (!response.ok) throw new EmailAuthError(`${provider === 'gmail' ? 'Gmail' : 'Outlook'} rejected the sign-in request (HTTP ${response.status}). Try again.`);
  let payload: Record<string, unknown>;
  try { payload = await response.json() as Record<string, unknown>; } catch { throw new EmailProviderError('Email provider returned an invalid token response.'); }
  if (!payload.access_token) throw new EmailAuthError('Email provider did not return an access token.');
  return payload;
}

async function fetchAccountEmail(provider: 'gmail' | 'outlook', accessToken: string): Promise<string> {
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  const url = provider === 'gmail' ? `${GMAIL_API}/profile` : `${GRAPH_API}/me?$select=mail,userPrincipalName`;
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new EmailTransientError('Email provider timed out while reading the account profile.');
    throw new EmailTransientError('Could not reach the email provider while reading the account profile.');
  }
  if (response.status === 401) throw new EmailAuthError('Email provider rejected the access token.');
  if (!response.ok) throw new EmailProviderError(`Could not read the email account profile (HTTP ${response.status}).`, response.status);
  let data: Record<string, unknown>;
  try { data = await response.json() as Record<string, unknown>; } catch { throw new EmailProviderError('Email provider returned an invalid profile response.'); }
  const email = String(data.emailAddress || data.mail || data.userPrincipalName || '').trim().toLowerCase();
  if (!email || !email.includes('@')) throw new EmailProviderError('Email provider did not return an account email address.');
  return email.slice(0, 320);
}

export async function completeOauthCallback(providerInput: string, state: string, code: string, error = '') {
  const provider = requireProvider(providerInput);
  if (error) throw new EmailAuthError('Email sign-in was cancelled or denied.');
  if (!state || !code) throw new EmailAuthError('Missing OAuth state or authorization code.');
  const row = await EmailOAuthState.findOne({ state_hash: hashState(state) });
  if (!row || row.provider !== provider || row.used_at) throw new EmailAuthError('OAuth state is invalid or was already used.');
  if (new Date(row.expires_at).getTime() < Date.now()) throw new EmailAuthError('OAuth sign-in expired. Start the connection again.');
  row.used_at = new Date();
  await row.save();

  const tokenPayload = await exchangeCode(provider, code, row.redirect_uri);
  const accessToken = String(tokenPayload.access_token || '');
  const refreshToken = String(tokenPayload.refresh_token || '');
  const emailAddress = await fetchAccountEmail(provider, accessToken);
  const scopes = String(tokenPayload.scope || (provider === 'gmail' ? GMAIL_SCOPES : OUTLOOK_SCOPES).join(' ')).slice(0, 1000);
  const now = new Date();
  const update = {
    encrypted_access_token: encryptSecret(accessToken),
    ...(refreshToken ? { encrypted_refresh_token: encryptSecret(refreshToken) } : {}),
    token_expires_at: tokenExpiry(tokenPayload.expires_in),
    scopes, status: 'connected', last_error: '', sync_cursor: '', sync_cursor_type: '',
    connected_at: now,
  };
  const account = await EmailAccount.findOneAndUpdate(
    { user_id: row.user_id, provider, email_address: emailAddress },
    { $set: update, $setOnInsert: { user_id: row.user_id, provider, email_address: emailAddress } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return account;
}

export function serializeAccount(account: Record<string, any>) {
  return {
    id: String(account._id), provider: account.provider, email_address: account.email_address,
    status: account.status, scopes: account.scopes || '', connected_at: account.connected_at,
    last_sync_at: account.last_sync_at || null, last_attempt_at: account.last_attempt_at || null,
    last_error: account.last_error || '', token_expires_at: account.token_expires_at || null,
    sync_cursor_present: Boolean(account.sync_cursor),
  };
}

export function serializeMessage(message: Record<string, any>) {
  return {
    id: String(message._id), account_id: String(message.account_id), provider: message.provider || '',
    sender: message.sender || '', sender_name: message.sender_name || '', subject: message.subject || '',
    received_at: message.received_at || null, snippet: (message.snippet || '').slice(0, 500),
    platform: message.platform || '', classification: message.classification || 'unrelated',
    confidence: message.confidence || 0, confidence_band: message.confidence_band || 'low',
    status: message.status || 'ignored', reason: message.reason || '',
    extracted: message.extracted || {}, application_id: message.application_id ? String(message.application_id) : null,
    duplicate_of_id: message.duplicate_of_id ? String(message.duplicate_of_id) : null,
    created_at: message.created_at, updated_at: message.updated_at,
  };
}

export function serializeSyncRun(run: Record<string, any>) {
  return {
    id: String(run._id), account_id: run.account_id ? String(run.account_id) : null,
    kind: run.kind, status: run.status, fetched: run.fetched, processed: run.processed,
    created_apps: run.created_apps, updated_apps: run.updated_apps, review_items: run.review_items,
    duplicates: run.duplicates, ignored: run.ignored, failed: run.failed, message: run.message || '',
    created_at: run.created_at, finished_at: run.finished_at || null,
  };
}

async function refreshAccessToken(account: any, force = false): Promise<string> {
  if (account.status === 'disconnected') throw new EmailAuthError('This email account is disconnected. Reconnect it to resume synchronization.');
  const expires = account.token_expires_at ? new Date(account.token_expires_at).getTime() : null;
  if (!force && account.encrypted_access_token && (expires === null || expires > Date.now() + 60_000)) {
    return decryptSecret(account.encrypted_access_token);
  }
  const refreshToken = account.encrypted_refresh_token ? decryptSecret(account.encrypted_refresh_token) : '';
  if (!refreshToken) {
    account.status = 'error';
    account.last_error = 'Authorization expired and no refresh token is available. Reconnect the account.';
    await account.save?.();
    await EmailAccount.updateOne({ _id: account._id }, { $set: { status: 'error', last_error: account.last_error } });
    throw new EmailAuthError(account.last_error);
  }
  let url: string; let body: URLSearchParams;
  if (account.provider === 'gmail') {
    url = GMAIL_TOKEN_URL;
    body = new URLSearchParams({ client_id: config.email.gmailClientId, client_secret: config.email.gmailClientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
  } else {
    url = OUTLOOK_TOKEN_URL.replace('{tenant}', tenant());
    body = new URLSearchParams({ client_id: config.email.outlookClientId, client_secret: config.email.outlookClientSecret, refresh_token: refreshToken, grant_type: 'refresh_token', scope: OUTLOOK_SCOPES.join(' ') });
  }
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new EmailTransientError('Email provider timed out while refreshing authorization.');
    throw new EmailTransientError('Could not reach the email provider while refreshing authorization.');
  }
  if ([400, 401].includes(response.status)) {
    const msg = 'Email authorization expired or was revoked. Reconnect the account.';
    await EmailAccount.updateOne({ _id: account._id }, { $set: { status: 'error', last_error: msg } });
    throw new EmailAuthError(msg);
  }
  if (response.status === 429) {
    const retry = Number(response.headers.get('retry-after')) || null;
    throw new EmailRateLimitError('Email provider rate-limited token refresh. Try again later.', retry);
  }
  if (!response.ok) throw new EmailProviderError(`Email token refresh failed (HTTP ${response.status}).`);
  let payload: Record<string, unknown>;
  try { payload = await response.json() as Record<string, unknown>; } catch { throw new EmailProviderError('Email provider returned an invalid token refresh response.'); }
  const accessToken = String(payload.access_token || '');
  if (!accessToken) throw new EmailAuthError('Email provider did not return a refreshed access token.');
  const set: Record<string, unknown> = {
    encrypted_access_token: encryptSecret(accessToken),
    token_expires_at: tokenExpiry(payload.expires_in), status: 'connected', last_error: '',
  };
  if (payload.refresh_token) set.encrypted_refresh_token = encryptSecret(String(payload.refresh_token));
  await EmailAccount.updateOne({ _id: account._id }, { $set: set });
  account.encrypted_access_token = set.encrypted_access_token;
  account.status = 'connected';
  account.last_error = '';
  return accessToken;
}

export async function disconnectAccount(account: any) {
  let token = '';
  try {
    if (account.encrypted_refresh_token) token = decryptSecret(account.encrypted_refresh_token);
    else if (account.encrypted_access_token) token = decryptSecret(account.encrypted_access_token);
  } catch { token = ''; }
  if (token && account.provider === 'gmail') {
    try {
      await fetch(GMAIL_REVOKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000) });
    } catch { /* Local token removal still proceeds. */ }
  }
  const updated = await EmailAccount.findByIdAndUpdate(account._id, {
    $set: {
      status: 'disconnected', encrypted_access_token: '', encrypted_refresh_token: '',
      token_expires_at: null, sync_cursor: '', sync_cursor_type: '', last_error: '',
    },
  }, { new: true }).lean();
  return updated;
}

/* ----------------------------- Provider payloads ----------------------------- */

function stripHtml(value: string): string {
  return String(value || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split(/\r?\n/).map((line) => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, 30000);
}

function cleanHeader(value: unknown, maxLen = 500): string {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

export interface FetchedEmail {
  provider_message_id: string;
  internet_message_id: string;
  thread_id: string;
  sender: string;
  sender_name: string;
  subject: string;
  received_at: Date | null;
  snippet: string;
  body_text: string;
}

function decodeBase64Url(data: string): string {
  try {
    return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch { return ''; }
}

function gmailBody(payload: Record<string, any> | undefined): string {
  if (!payload) return '';
  const mime = String(payload.mimeType || '').toLowerCase();
  if (mime === 'text/plain' && payload.body?.data) return decodeBase64Url(payload.body.data);
  if (mime === 'text/html' && payload.body?.data) return stripHtml(decodeBase64Url(payload.body.data));
  if (Array.isArray(payload.parts)) {
    const plainPart = payload.parts.find((p: any) => String(p.mimeType || '').toLowerCase() === 'text/plain');
    if (plainPart) return gmailBody(plainPart);
    const htmlPart = payload.parts.find((p: any) => String(p.mimeType || '').toLowerCase() === 'text/html');
    if (htmlPart) return gmailBody(htmlPart);
    for (const part of payload.parts) { const text = gmailBody(part); if (text) return text; }
  }
  return '';
}

function parseGmailMessage(message: Record<string, any>): FetchedEmail {
  const payload = message.payload || {};
  const headers: Array<{ name?: string; value?: string }> = Array.isArray(payload.headers) ? payload.headers : [];
  const header = (name: string) => cleanHeader(headers.find((h) => String(h.name || '').toLowerCase() === name.toLowerCase())?.value || '');
  const fromRaw = header('from');
  const emailMatch = fromRaw.match(/<([^>]+)>/);
  const sender = cleanHeader(emailMatch ? emailMatch[1] : fromRaw, 320);
  const senderName = cleanHeader(emailMatch ? fromRaw.split('<')[0].replace(/^"|"$/g, '').trim() : '', 300);
  const dateHeader = header('date');
  const received = dateHeader ? new Date(dateHeader) : null;
  const snippet = cleanHeader(message.snippet || '', 500);
  const body = gmailBody(payload).slice(0, 30000) || snippet;
  return {
    provider_message_id: String(message.id || ''),
    internet_message_id: header('message-id').slice(0, 500),
    thread_id: String(message.threadId || '').slice(0, 300),
    sender, sender_name: senderName,
    subject: header('subject').slice(0, 500),
    received_at: received && !Number.isNaN(received.getTime()) ? received : null,
    snippet, body_text: body,
  };
}

function parseOutlookMessage(message: Record<string, any>): FetchedEmail {
  const from = message.from?.emailAddress || {};
  const sender = cleanHeader(from.address || '', 320);
  const senderName = cleanHeader(from.name || '', 300);
  const bodyObj = message.body || {};
  const contentType = String(bodyObj.contentType || '').toLowerCase();
  const rawBody = String(bodyObj.content || '');
  const body = (contentType === 'html' ? stripHtml(rawBody) : rawBody.replace(/[\r\n]+/g, '\n')).slice(0, 30000);
  const received = message.receivedDateTime ? new Date(message.receivedDateTime) : null;
  return {
    provider_message_id: String(message.id || ''),
    internet_message_id: cleanHeader(message.internetMessageId || '', 500),
    thread_id: String(message.conversationId || '').slice(0, 300),
    sender, sender_name: senderName,
    subject: cleanHeader(message.subject || '', 500),
    received_at: received && !Number.isNaN(received.getTime()) ? received : null,
    snippet: cleanHeader(message.bodyPreview || '', 500) || body.replace(/\s+/g, ' ').slice(0, 500),
    body_text: body,
  };
}

async function providerFetch(url: string, accessToken: string): Promise<Record<string, any>> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new EmailTransientError('Email provider timed out while reading messages.');
    throw new EmailTransientError('Could not reach the email provider while reading messages.');
  }
  if (response.status === 401) throw new EmailAuthError('Email authorization expired or was revoked. Reconnect the account.');
  if (response.status === 429) {
    const retry = Number(response.headers.get('retry-after')) || null;
    throw new EmailRateLimitError('Email provider rate limit reached. Try again later.', retry);
  }
  if (!response.ok) throw new EmailProviderError(`Email provider request failed (HTTP ${response.status}).`, response.status);
  try { return await response.json() as Record<string, any>; } catch { throw new EmailProviderError('Email provider returned an invalid response.'); }
}

async function fetchGmailMessages(account: any, accessToken: string): Promise<FetchedEmail[]> {
  const max = Math.max(1, Math.min(100, config.email.syncMaxMessages));
  const params = new URLSearchParams({ maxResults: String(max) });
  if (account.sync_cursor) {
    // Cursor stores epoch seconds of last successful sync; Gmail `after:` gives incremental fetch.
    params.set('q', `after:${account.sync_cursor}`);
  }
  const list = await providerFetch(`${GMAIL_API}/messages?${params.toString()}`, accessToken);
  const ids: string[] = (Array.isArray(list.messages) ? list.messages : []).map((m: any) => String(m.id)).filter(Boolean).slice(0, max);
  const out: FetchedEmail[] = [];
  for (const id of ids) {
    const detail = await providerFetch(`${GMAIL_API}/messages/${encodeURIComponent(id)}?format=full`, accessToken);
    const parsed = parseGmailMessage(detail);
    if (parsed.provider_message_id) out.push(parsed);
  }
  return out;
}

async function fetchOutlookMessages(account: any, accessToken: string): Promise<FetchedEmail[]> {
  const max = Math.max(1, Math.min(100, config.email.syncMaxMessages));
  let url: string;
  if (account.sync_cursor_type === 'next_link' && account.sync_cursor) {
    url = account.sync_cursor;
  } else {
    const params = new URLSearchParams({
      $top: String(max), $orderby: 'receivedDateTime desc',
      $select: 'id,internetMessageId,conversationId,from,subject,receivedDateTime,bodyPreview,body',
    });
    if (account.sync_cursor) {
      const since = new Date(Number(account.sync_cursor) * 1000).toISOString();
      params.set('$filter', `receivedDateTime ge ${since}`);
    }
    url = `${GRAPH_API}/me/mailFolders/inbox/messages?${params.toString()}`;
  }
  const data = await providerFetch(url, accessToken);
  const rows = Array.isArray(data.value) ? data.value : [];
  return rows.slice(0, max).map(parseOutlookMessage).filter((m) => m.provider_message_id);
}

/* ----------------------------- Sync logic ----------------------------- */

async function acquireAccountLock(accountId: string): Promise<{ release: () => Promise<void> } | null> {
  const lockKey = `email-sync:${accountId}`;
  const owner = crypto.randomUUID();
  const expires = new Date(Date.now() + 5 * 60 * 1000);
  try {
    await JobLock.create({ lock_key: lockKey, owner, expires_at: expires });
  } catch {
    return null;
  }
  return { release: async () => { await JobLock.deleteOne({ lock_key: lockKey, owner }); } };
}

async function findOrCreateApplicationForEmail(input: {
  userId: string; classification: EmailClassification; message: FetchedEmail; providerMessageId: string;
}) {
  const { userId, classification, message } = input;
  const extracted = classification.extracted;
  const candidates = await Application.find({ user_id: userId }).sort({ updated_at: -1 }).limit(300).lean();
  const normUrl = extracted.job_url ? normalizeUrl(extracted.job_url) : '';
  let app: any = null;
  if (normUrl) {
    app = candidates.find((a: any) => a.url && normalizeUrl(a.url) === normUrl) || null;
  }
  if (!app && extracted.company) {
    const company = extracted.company.trim().toLowerCase();
    app = candidates.find((a: any) => String(a.company || '').trim().toLowerCase() === company && (!extracted.title || String(a.title || '').trim().toLowerCase().includes(extracted.title.trim().toLowerCase()) || extracted.title.trim().toLowerCase().includes(String(a.title || '').trim().toLowerCase()))) || null;
  }
  if (!app && extracted.company) {
    app = candidates.find((a: any) => String(a.company || '').trim().toLowerCase() === extracted.company.trim().toLowerCase() && String(a.origin || '') === 'email') || null;
  }
  const suggested = classification.suggested_status;
  if (!app) {
    if (!extracted.company && !extracted.title && !normUrl) return { app: null, created: false };
    const title = extracted.title || `${message.subject || 'Application'} `.trim().slice(0, 300);
    const created = await Application.create({
      user_id: userId,
      job_id: '',
      source: extracted.platform || 'email',
      origin: 'email',
      title: title || 'Application',
      company: extracted.company || '',
      location: '',
      url: extracted.job_url || '',
      status: suggested || 'application_received',
      notes: `Created from email: ${message.subject || '(no subject)'}`.slice(0, 4000),
      job_description: '',
      match_score: null,
      applied_date: extracted.application_date || '',
      interview_date: extracted.interview_date || '',
      assessment_deadline: extracted.assessment_date || extracted.deadline || '',
    });
    await addApplicationEvent({
      userId, applicationId: created._id, eventType: 'created', previousStatus: '', newStatus: created.status,
      source: 'email', note: `Created from email classification ${classification.classification}.`,
    });
    return { app: created, created: true };
  }
  let updated = false;
  const previous = String(app.status || '');
  if (suggested && shouldAdvanceStatus(previous, suggested)) {
    app.status = suggested;
    updated = true;
    await addApplicationEvent({
      userId, applicationId: app._id, eventType: 'status_changed', previousStatus: previous, newStatus: suggested,
      source: 'email', note: `Email classified as ${classification.classification}.`,
    });
  }
  if (!app.interview_date && extracted.interview_date) { app.interview_date = extracted.interview_date; updated = true; }
  if (!app.assessment_deadline && (extracted.assessment_date || extracted.deadline)) { app.assessment_deadline = extracted.assessment_date || extracted.deadline; updated = true; }
  if (!app.applied_date && extracted.application_date && ['applied', 'application_received', 'assessment', 'interview', 'shortlisted', 'offer'].includes(suggested)) { app.applied_date = extracted.application_date; updated = true; }
  if (!app.url && extracted.job_url) { app.url = extracted.job_url; updated = true; }
  if (updated) await Application.updateOne({ _id: app._id }, { $set: {
    status: app.status, interview_date: app.interview_date, assessment_deadline: app.assessment_deadline,
    applied_date: app.applied_date, url: app.url,
  } });
  return { app, created: false, updated };
}

async function processFetchedMessage(account: Record<string, any>, fetched: FetchedEmail, stats: Record<string, number>) {
  if (!fetched.provider_message_id) return;
  const existing = await EmailMessage.findOne({ account_id: account._id, provider_message_id: fetched.provider_message_id }).lean();
  if (existing) { stats.duplicates += 1; return; }
  const classification = classifyEmail({
    subject: fetched.subject, body: fetched.body_text, sender: fetched.sender, sender_name: fetched.sender_name, received_at: fetched.received_at,
  });
  const dedupeHash = crypto.createHash('sha256').update([fetched.internet_message_id || '', fetched.sender.toLowerCase(), fetched.subject.toLowerCase(), (fetched.body_text || '').slice(0, 2000)].join('|')).digest('hex');

  let status = 'ignored';
  let applicationId: unknown = null;
  if (classification.application_related && classification.confidence_band === 'high') {
    status = 'processed';
    const linked = await findOrCreateApplicationForEmail({ userId: String(account.user_id), classification, message: fetched, providerMessageId: fetched.provider_message_id });
    if (linked.app) {
      applicationId = linked.app._id;
      if (linked.created) stats.created_apps += 1;
      else if (linked.updated) stats.updated_apps += 1;
    }
  } else if (classification.application_related && classification.confidence_band === 'medium') {
    status = 'needs_review';
    stats.review_items += 1;
  } else {
    stats.ignored += 1;
  }

  try {
    await EmailMessage.create({
      user_id: account.user_id, account_id: account._id, provider: account.provider,
      provider_message_id: fetched.provider_message_id, internet_message_id: fetched.internet_message_id,
      thread_id: fetched.thread_id, dedupe_hash: dedupeHash, sender: fetched.sender,
      sender_name: fetched.sender_name, subject: fetched.subject, received_at: fetched.received_at,
      snippet: fetched.snippet, body_text: fetched.body_text, platform: classification.platform,
      classification: classification.classification, confidence: classification.confidence,
      confidence_band: classification.confidence_band, status, reason: classification.reason,
      extracted: classification.extracted, application_id: applicationId,
    });
    stats.processed += 1;
  } catch (error) {
    if (error instanceof Error && (error as { code?: number }).code === 11000) { stats.duplicates += 1; return; }
    throw error;
  }
}

export async function syncAccount(accountDoc: any, kind = 'manual', userIdForRun?: string) {
  const account = accountDoc.toObject ? accountDoc.toObject() : { ...accountDoc };
  const run = await EmailSyncRun.create({
    user_id: account.user_id, account_id: account._id, kind, status: 'running',
  });
  const lock = await acquireAccountLock(String(account._id));
  if (!lock) {
    await EmailSyncRun.updateOne({ _id: run._id }, { $set: { status: 'skipped', message: 'Sync skipped: another sync is already running for this account.', finished_at: new Date() } });
    return (await EmailSyncRun.findById(run._id).lean()) as Record<string, any>;
  }
  const stats = { fetched: 0, processed: 0, created_apps: 0, updated_apps: 0, review_items: 0, duplicates: 0, ignored: 0, failed: 0 };
  try {
    await EmailAccount.updateOne({ _id: account._id }, { $set: { last_attempt_at: new Date() } });
    const token = await refreshAccessToken(account);
    const fetched = account.provider === 'gmail' ? await fetchGmailMessages(account, token) : await fetchOutlookMessages(account, token);
    stats.fetched = fetched.length;
    for (const message of fetched) {
      try {
        await processFetchedMessage(account, message, stats);
      } catch {
        stats.failed += 1;
      }
    }
    const now = new Date();
    const cursor = String(Math.floor(now.getTime() / 1000));
    await EmailAccount.updateOne({ _id: account._id }, {
      $set: {
        last_sync_at: now, last_error: '', status: 'connected',
        sync_cursor: account.provider === 'gmail' ? cursor : cursor,
        sync_cursor_type: 'timestamp',
      },
    });
    await EmailSyncRun.updateOne({ _id: run._id }, {
      $set: { status: 'completed', ...stats, message: `Fetched ${stats.fetched}, processed ${stats.processed}.`, finished_at: now },
    });
  } catch (error) {
    const safe = error instanceof EmailIntegrationError ? error.message : 'Email sync failed due to a provider error.';
    const status = error instanceof EmailRateLimitError ? 'skipped' : 'failed';
    await EmailSyncRun.updateOne({ _id: run._id }, {
      $set: { status, ...stats, failed: stats.failed + (status === 'failed' ? 1 : 0), message: safe, finished_at: new Date() },
    });
    await EmailAccount.updateOne({ _id: account._id }, {
      $set: {
        last_error: safe.slice(0, 1000),
        ...(error instanceof EmailAuthError ? { status: 'error' } : {}),
      },
    });
  } finally {
    await lock.release();
  }
  const finished = await EmailSyncRun.findById(run._id).lean();
  if (finished && account.user_id) {
    emitToUser(String(account.user_id), 'email:sync_completed', {
      run_id: String(finished._id), account_id: String(account._id), status: finished.status,
      fetched: finished.fetched, review_items: finished.review_items,
    });
  }
  return finished as Record<string, any>;
}

export async function buildEmailOverview(userId: string) {
  const [accounts, messages, runs, pendingCount, settings] = await Promise.all([
    EmailAccount.find({ user_id: userId }).sort({ connected_at: -1 }).lean(),
    EmailMessage.find({ user_id: userId }).sort({ received_at: -1, _id: -1 }).limit(100).lean(),
    EmailSyncRun.find({ user_id: userId }).sort({ created_at: -1 }).limit(10).lean(),
    EmailMessage.countDocuments({ user_id: userId, status: 'needs_review' }),
    AutomationSettings.findOne({ user_id: userId }).lean(),
  ]);
  const review = messages.filter((m) => m.status === 'needs_review');
  const linked = messages.filter((m) => m.application_id).length;
  return {
    providers: providerInfo(),
    token_encryption_configured: encryptionConfigured(),
    accounts: accounts.map(serializeAccount),
    messages: messages.map(serializeMessage),
    review_queue: review.map(serializeMessage),
    recent_messages: messages.filter((m) => m.application_id && m.status === 'processed').slice(0, 15).map(serializeMessage),
    recent_runs: runs.map(serializeSyncRun),
    counts: {
      accounts: accounts.length,
      messages: messages.length,
      processed: messages.filter((m) => m.status === 'processed').length,
      needs_review: pendingCount,
      ignored: messages.filter((m) => m.status === 'ignored').length,
      duplicates: messages.filter((m) => m.status === 'duplicate').length,
      linked_applications: linked,
    },
    needs_review_count: pendingCount,
    email_sync_enabled: Boolean(settings?.email_sync_enabled),
    email_sync_frequency: settings?.email_sync_frequency || 'every_6h',
    settings: {
      email_sync_enabled: Boolean(settings?.email_sync_enabled),
      email_sync_frequency: settings?.email_sync_frequency || 'every_6h',
    },
  };
}

export async function updateSyncSettings(userId: string, enabled: boolean, frequency: string) {
  const settings = await AutomationSettings.findOneAndUpdate(
    { user_id: userId },
    { $set: { email_sync_enabled: enabled, email_sync_frequency: frequency }, $setOnInsert: { user_id: userId } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return settings as Record<string, any>;
}

export async function resolveMessageAction(input: {
  userId: string; messageId: string; action: string; applicationId?: string | null;
  applyStatus?: boolean; overrideClassification?: string; overrideStatus?: string; note?: string;
}) {
  if (!/^[a-f0-9]{24}$/i.test(input.messageId)) return null;
  const message = await EmailMessage.findOne({ _id: input.messageId, user_id: input.userId });
  if (!message) return null;
  const action = String(input.action || '').toLowerCase();
  const allowedActions = ['accept', 'dismiss', 'reassign', 'correct'];
  if (!allowedActions.includes(action)) throw new EmailIntegrationError('Unsupported email review action.');

  if (action === 'dismiss') {
    message.status = 'ignored';
    message.reason = input.note ? `Dismissed by user: ${input.note.slice(0, 300)}` : 'Dismissed by user.';
    await message.save();
    return message.toObject();
  }

  const classification = classifyEmail({
    subject: message.subject, body: message.body_text, sender: message.sender,
    sender_name: message.sender_name, received_at: message.received_at,
  });
  const extractedSuggested = String((message.extracted as Record<string, unknown> | undefined)?.suggested_status || '');
  const suggested: string = input.overrideStatus || classification.suggested_status || extractedSuggested || 'application_received';
  const finalClassification = input.overrideClassification || classification.classification;
  const finalStatus = input.overrideStatus || suggested;

  let applicationDoc: any = null;
  if (input.applicationId) {
    if (!/^[a-f0-9]{24}$/i.test(input.applicationId)) throw new EmailIntegrationError('Invalid application reference.');
    applicationDoc = await Application.findOne({ _id: input.applicationId, user_id: input.userId }).lean();
    if (!applicationDoc) throw new EmailIntegrationError('Linked application was not found.');
  } else if (message.application_id) {
    applicationDoc = await Application.findOne({ _id: message.application_id, user_id: input.userId }).lean();
  }
  if (!applicationDoc) {
    const linked = await findOrCreateApplicationForEmail({
      userId: input.userId,
      classification: { ...classification, suggested_status: finalStatus },
      message: {
        provider_message_id: message.provider_message_id, internet_message_id: message.internet_message_id,
        thread_id: message.thread_id, sender: message.sender, sender_name: message.sender_name,
        subject: message.subject, received_at: message.received_at ?? null, snippet: message.snippet, body_text: message.body_text,
      },
      providerMessageId: message.provider_message_id,
    });
    applicationDoc = linked.app;
  } else if ((action === 'correct' || action === 'accept') && finalStatus) {
    const prev = String(applicationDoc.status || '');
    if (shouldAdvanceStatus(prev, finalStatus) || action === 'correct') {
      await Application.updateOne({ _id: applicationDoc._id }, { $set: { status: finalStatus } });
      await addApplicationEvent({
        userId: input.userId, applicationId: applicationDoc._id, eventType: 'status_changed',
        previousStatus: prev, newStatus: finalStatus, source: 'email',
        note: input.note ? `Email review: ${input.note.slice(0, 300)}` : 'Email review action.',
      });
    }
  }
  message.status = 'processed';
  message.classification = finalClassification || message.classification;
  if (input.overrideStatus) {
    message.extracted = { ...(message.extracted || {}), confirmed_status: input.overrideStatus };
  }
  if (applicationDoc) message.application_id = applicationDoc._id;
  if (input.note) message.reason = `${message.reason || ''} Note: ${input.note.slice(0, 300)}`.trim();
  if (action === 'correct' && input.overrideClassification) {
    message.confidence_band = 'high';
  }
  await message.save();
  return message.toObject();
}

export async function syncDueAccounts(userId?: string) {
  const query: Record<string, unknown> = { status: { $in: ['connected', 'error'] } };
  if (userId) query.user_id = userId;
  const accounts = await EmailAccount.find(query).sort({ connected_at: 1 }).lean();
  const runs: Array<Record<string, any>> = [];
  for (const account of accounts) {
    if (!userId) {
      const settings = await AutomationSettings.findOne({ user_id: account.user_id }).lean();
      if (!settings || !settings.email_sync_enabled || settings.paused || settings.emergency_stop) continue;
      const interval = FREQUENCY_INTERVALS[settings.email_sync_frequency || 'every_6h'];
      if (!interval) continue;
      if (account.status !== 'connected') continue;
      if (account.last_sync_at && Date.now() - new Date(account.last_sync_at).getTime() < interval * 1000 - 30 * 60 * 1000) continue;
    }
    const run = await syncAccount(account, userId ? 'manual' : 'scheduled');
    runs.push(run);
  }
  return runs;
}
