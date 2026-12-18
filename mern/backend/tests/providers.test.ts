import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { config } from '../src/config/env.js';
import { AIProviderState, AIUsageDaily, Application, EmailAccount, EmailMessage, EmailSyncRun, User } from '../src/models/index.js';
import { chatJsonWithMeta } from '../src/services/ai/service.js';
import { syncAccount } from '../src/services/emailService.js';
import { encryptSecret } from '../src/services/tokenCrypto.js';
import { hashPassword } from '../src/services/authService.js';

function jsonResponse(status: number, body: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  };
}

let mongod: MongoMemoryServer;
const originalAi = { ...config.ai };
const originalEmail = { ...config.email };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  Object.assign(config.ai, originalAi);
  Object.assign(config.email, originalEmail);
  const collections = await mongoose.connection.db!.collections();
  for (const collection of collections) await collection.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('AI free-only routing with mocked providers', () => {
  it('falls back to another approved free model, records usage, and serves cache hits', async () => {
    config.ai.geminiApiKey = 'test-gemini-key';
    config.ai.openrouterEnabled = true;
    config.ai.openrouterApiKey = 'test-openrouter-key';
    config.ai.maxRetries = 0;
    config.ai.retryDelaySeconds = 0;
    let openRouterCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: any) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return jsonResponse(500, { error: { message: 'temporary provider outage' } });
      }
      if (String(url).endsWith('/models')) {
        return jsonResponse(200, { data: config.ai.openrouterFreeModels.map((id) => ({ id, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs'] })) });
      }
      if (String(url).includes('openrouter.ai')) {
        openRouterCalls += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        return jsonResponse(200, {
          model: body.model,
          choices: [{ message: { content: '{"summary":"Mocked free-model analysis","score":77}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await chatJsonWithMeta('system prompt', 'unique user prompt for fallback test', { task: 'job_description_analysis' });
    expect(result.provider).toBe('openrouter');
    expect(result.data.summary).toBe('Mocked free-model analysis');
    expect(result.cached).toBe(false);
    expect(openRouterCalls).toBe(1);
    // Gemini was attempted first and failed; the approved free fallback succeeded.
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('generativelanguage'))).toBe(true);

    const usage = await AIUsageDaily.find({ provider: 'openrouter' }).lean();
    expect(usage.some((row) => row.request_count === 1)).toBe(true);
    const state = await AIProviderState.findOne({ provider: 'openrouter' }).lean();
    expect(state?.verified).toBe(true);

    const cached = await chatJsonWithMeta('system prompt', 'unique user prompt for fallback test', { task: 'job_description_analysis' });
    expect(cached.cached).toBe(true);
    expect(cached.provider).toBe('openrouter');
    expect(openRouterCalls).toBe(1);
  });

  it('rejects non-free OpenRouter model substitution', async () => {
    config.ai.openrouterEnabled = true;
    config.ai.openrouterApiKey = 'test-openrouter-key';
    config.ai.maxRetries = 0;
    config.ai.retryDelaySeconds = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
      if (String(url).includes('generativelanguage.googleapis.com')) return jsonResponse(500, { error: { message: 'down' } });
      if (String(url).endsWith('/models')) {
        return jsonResponse(200, { data: config.ai.openrouterFreeModels.map((id) => ({ id, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs'] })) });
      }
      const body = JSON.parse(String(init?.body || '{}'));
      return jsonResponse(200, {
        model: 'openai/gpt-4o-paid-model',
        choices: [{ message: { content: '{"summary":"paid model attempt"}' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }));
    await expect(chatJsonWithMeta('system', 'paid substitution test prompt', { task: 'job_description_analysis' })).rejects.toThrow();
    const paidEvents = await AIProviderState.find({ provider: 'openrouter' }).lean();
    expect(paidEvents.every((row) => row.verified === false)).toBe(true);
  });
});

describe('Gmail sync with mocked Gmail API', () => {
  async function seedAccount() {
    const { hash, salt } = hashPassword('Password123!');
    const user = await User.create({ email: 'mailtest@example.com', password_hash: hash, password_salt: salt });
    const account = await EmailAccount.create({
      user_id: user._id, provider: 'gmail', email_address: 'mailtest@example.com',
      encrypted_access_token: encryptSecret('mock-access-token'),
      encrypted_refresh_token: encryptSecret('mock-refresh-token'),
      token_expires_at: new Date(Date.now() + 3600_000), scopes: 'gmail.readonly', status: 'connected',
    });
    return { user, account };
  }

  it('fetches, classifies, links an application, and deduplicates a repeated message', async () => {
    const { user, account } = await seedAccount();
    const bodyText = 'We would like to invite you for an interview for the Software Engineer Intern role at Acme. Please share your availability.';
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/messages?')) return jsonResponse(200, { messages: [{ id: 'm-1' }] });
      if (url.includes('/messages/m-1')) {
        return jsonResponse(200, {
          id: 'm-1', threadId: 't-1', snippet: 'Interview invitation',
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'Acme Recruiter <recruiter@acme.test>' },
              { name: 'Subject', value: 'Interview invitation for Software Engineer Intern' },
              { name: 'Date', value: new Date().toUTCString() },
              { name: 'Message-ID', value: '<mock-1@acme.test>' },
            ],
            body: { data: Buffer.from(bodyText, 'utf8').toString('base64url') },
          },
        });
      }
      throw new Error(`Unexpected Gmail URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await syncAccount(account, 'manual');
    expect(first.status).toBe('completed');
    expect(first.fetched).toBe(1);
    expect(first.created_apps + first.updated_apps).toBeGreaterThanOrEqual(1);
    const message = await EmailMessage.findOne({ provider_message_id: 'm-1' }).lean();
    expect(message?.status).toBe('processed');
    expect(message?.classification).toBe('interview_invitation');
    expect(message?.application_id).toBeTruthy();
    const app = await Application.findById(message?.application_id).lean();
    expect(String(app?.user_id)).toBe(String(user._id));
    expect(app?.status).toBe('interview');
    expect(await EmailSyncRun.countDocuments({ user_id: user._id })).toBe(1);
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes('gmail.googleapis.com'))).toBe(true);

    // Repeated sync must not create a duplicate message or application.
    const second = await syncAccount(account, 'manual');
    expect(second.status).toBe('completed');
    expect(await EmailMessage.countDocuments({ provider_message_id: 'm-1' })).toBe(1);
    expect(await Application.countDocuments({ user_id: user._id })).toBe(1);
    expect(second.duplicates >= 1 || second.processed === 0).toBe(true);
  });

  it('marks the account for reconnect on expired credentials without crashing', async () => {
    const { account } = await seedAccount();
    account.token_expires_at = new Date(Date.now() - 3600_000);
    account.encrypted_refresh_token = encryptSecret('mock-refresh-token');
    await account.save();
    config.email.gmailClientId = 'test-client-id';
    config.email.gmailClientSecret = 'test-client-secret';
    config.ai.maxRetries = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('oauth2.googleapis.com/token')) return jsonResponse(400, { error: 'invalid_grant' });
      throw new Error(`Unexpected URL during token refresh: ${url}`);
    }));
    const run = await syncAccount(account, 'manual');
    expect(run.status).toBe('failed');
    const updated = await EmailAccount.findById(account._id).lean();
    expect(updated?.status).toBe('error');
    expect(updated?.last_error.toLowerCase()).toContain('authorization');
  });
});
