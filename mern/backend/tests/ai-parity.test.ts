import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import { config } from '../src/config/env.js';
import { AIProviderState, AIUsageDaily, AIUsageEvent } from '../src/models/index.js';
import { analyzeJob } from '../src/services/analysisService.js';
import { assistResume } from '../src/services/resumeService.js';
import {
  AI_MATCH_SYSTEM, computeMatch, extractJdDetails, jobFingerprint, maybeEnhanceWithAi,
  mergeAiExplanation, profileFingerprint, pythonJsonDumps,
} from '../src/services/matchingService.js';
import {
  CANONICAL_TASKS, SUPPORTED_PROVIDERS, freeModelSnapshot, isFreeCandidate, normalizeTask,
  providerConfigured, resolveRoutes,
} from '../src/services/ai/policy.js';
import { PROVIDER_CALLS } from '../src/services/ai/providers.js';
import { chatJsonWithMeta } from '../src/services/ai/service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const legacy = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/legacy-ai-parity.json'), 'utf-8'));

const originalAi = JSON.parse(JSON.stringify(config.ai)) as typeof config.ai;
let mongod: MongoMemoryServer;

function resetConfig() {
  Object.assign(config.ai, JSON.parse(JSON.stringify(originalAi)));
  config.ai.retryDelaySeconds = 0;
}

function noProviders() {
  config.ai.geminiApiKey = '';
  config.ai.openrouterApiKey = '';
  config.ai.openrouterEnabled = false;
  config.ai.nvidiaApiKey = '';
  config.ai.nvidiaEnabled = false;
  config.ai.nvidiaFreeTierConfirmed = false;
  config.ai.ollamaEnabled = false;
  config.ai.litellmEnabled = false;
  config.ai.litellmMasterKey = '';
}

const fetchCalls: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];

function stubFetch(handler: (url: string, init: RequestInit | undefined, body: any, callIndex: number) => { status: number; body: unknown }) {
  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
    const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers || {}) as Record<string, string>)) headers[key] = String(value);
    fetchCalls.push({ url: String(url), method: init?.method || 'GET', headers, body: rawBody });
    const result = handler(String(url), init, rawBody, fetchCalls.length - 1);
    return {
      status: result.status,
      ok: result.status >= 200 && result.status < 300,
      headers: new Headers(),
      text: async () => (typeof result.body === 'string' ? result.body : JSON.stringify(result.body)),
      json: async () => result.body,
    };
  });
}

function stubGeminiSuccess(content: unknown, tokens = { prompt: 12, completion: 8, total: 20 }) {
  stubFetch(() => ({
    status: 200,
    body: {
      candidates: [{ content: { parts: [{ text: typeof content === 'string' ? content : JSON.stringify(content) }] } }],
      usageMetadata: { promptTokenCount: tokens.prompt, candidatesTokenCount: tokens.completion, totalTokenCount: tokens.total },
    },
  }));
}

function expectedGeminiPrompt(system: string, user: string): string {
  return `[system]\n${system}\n\nPrompt version: ${config.ai.promptVersion}\n\n[user]\n${user}`;
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  resetConfig();
  fetchCalls.length = 0;
  const collections = await mongoose.connection.db!.collections();
  for (const collection of collections) await collection.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});


const UNORDERED_KEYS = new Set([
  'required_skills', 'preferred_skills', 'keywords', 'matched', 'missing', 'matching_skills',
]);
function canonicalString(value: string): string {
  const sortList = (list: string) => list.split(', ').map((item) => item.trim()).filter(Boolean).sort().join(', ');
  return value
    .replace(/(Explicitly listed required skills: )([^.]*)\./g, (_m, prefix, list) => `${prefix}${sortList(list)}.`)
    .replace(/(Preferred skills mentioned: )([^.]*)\./g, (_m, prefix, list) => `${prefix}${sortList(list)}.`)
    .replace(/(Matched skills found in your profile\/resume: )([^.]*)\./g, (_m, prefix, list) => `${prefix}${sortList(list)}.`)
    .replace(/(- Matched skills observed: )([^\n]*)/g, (_m, prefix, list) => `${prefix}${sortList(list)}`)
    .replace(/(with demonstrated experience in )(.+?) evidenced/g, (_m, prefix, list) => `${prefix}${sortList(list)} evidenced`);
}
/** Python set iteration order is not stable; normalize only known unordered collections before comparing. */
function canonical(value: any, key = ''): any {
  if (typeof value === 'string') return canonicalString(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => canonical(item));
    if (UNORDERED_KEYS.has(key)) return [...items].sort();
    if (key === 'skill_gap_analysis') {
      return [...items].sort((a, b) => String(a?.skill || '').toLowerCase().localeCompare(String(b?.skill || '').toLowerCase()));
    }
    return items;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) out[k] = canonical(v, k);
    return out;
  }
  return value;
}

describe('legacy vs MERN AI policy parity (golden fixtures from Python)', () => {
  it('matches canonical tasks, aliases, providers, defaults, routes and candidate rules', () => {
    expect([...SUPPORTED_PROVIDERS]).toEqual(legacy.policy.supported_providers);
    expect([...CANONICAL_TASKS]).toEqual(legacy.policy.canonical_tasks);
    for (const [alias, canonical] of Object.entries(legacy.policy.normalized_tasks as Record<string, string>)) {
      expect(normalizeTask(alias)).toBe(canonical);
    }
    expect(() => normalizeTask('unknown-task')).toThrow(/Unknown AI task/);
    expect(freeModelSnapshot()).toEqual(legacy.policy.free_model_snapshot_default);
    expect(resolveRoutes()).toEqual(legacy.policy.resolved_routes_default);

    expect(isFreeCandidate('gemini', 'gemini-3.5-flash-lite')).toBe(legacy.policy.candidate_checks.gemini_free);
    expect(isFreeCandidate('gemini', 'gemini-2.5-pro')).toBe(legacy.policy.candidate_checks.gemini_paid_rejected);
    expect(isFreeCandidate('openrouter', 'z-ai/glm-5.3:free')).toBe(legacy.policy.candidate_checks.openrouter_free);
    expect(isFreeCandidate('openrouter', 'z-ai/glm-5.3')).toBe(legacy.policy.candidate_checks.openrouter_no_suffix_rejected);
    expect(isFreeCandidate('nvidia', 'meta/llama-3.1-8b-instruct')).toBe(legacy.policy.candidate_checks.nvidia_disabled_rejected);
    config.ai.nvidiaEnabled = true;
    config.ai.nvidiaFreeTierConfirmed = true;
    expect(isFreeCandidate('nvidia', 'meta/llama-3.1-8b-instruct')).toBe(legacy.policy.candidate_checks.nvidia_enabled_confirmed);
    config.ai.nvidiaFreeTierConfirmed = false;
    expect(isFreeCandidate('nvidia', 'meta/llama-3.1-8b-instruct')).toBe(legacy.policy.candidate_checks.nvidia_enabled_unconfirmed_rejected);
    resetConfig();
    config.ai.ollamaEnabled = true;
    config.ai.ollamaFreeModels = ['llama3.2:latest'];
    expect(isFreeCandidate('ollama', 'llama3.2:latest')).toBe(legacy.policy.candidate_checks.ollama_custom_model_enabled);
    resetConfig();
    config.ai.litellmEnabled = true;
    expect(isFreeCandidate('litellm', 'internship-hunter')).toBe(legacy.policy.candidate_checks.litellm_empty_models_rejected);
    config.ai.litellmFreeModels = ['internship-hunter'];
    expect(isFreeCandidate('litellm', 'internship-hunter')).toBe(legacy.policy.candidate_checks.litellm_listed_model);
    resetConfig();

    config.ai.geminiApiKey = 'k';
    config.ai.openrouterApiKey = 'k';
    config.ai.openrouterEnabled = true;
    config.ai.nvidiaApiKey = 'nvapi-testkey123456';
    config.ai.nvidiaEnabled = true;
    config.ai.nvidiaFreeTierConfirmed = true;
    config.ai.ollamaEnabled = true;
    config.ai.litellmEnabled = true;
    for (const provider of legacy.policy.supported_providers as string[]) {
      expect(providerConfigured(provider)).toBe(legacy.policy.provider_configured[provider]);
    }
    resetConfig();
    config.ai.taskRoutesJson = JSON.stringify({
      job_description_analysis: ['gemini/gemini-3.5-flash-lite', 'gemini/paid-model', 'openrouter/z-ai/glm-5.3:free'],
      unknown_task: ['gemini/gemini-3.5-flash-lite'],
    });
    expect(resolveRoutes()).toEqual(legacy.policy.override_routes);
  });
});

describe('legacy vs MERN deterministic matching and AI prompts/outputs', () => {
  it('matches deterministic scoring, JD extraction, fingerprints and explanation merge', () => {
    const profile = legacy.matching.input.profile;
    const job = legacy.matching.input.job;
    expect(canonical(computeMatch(profile, job))).toEqual(canonical(legacy.matching.compute_match));
    expect(canonical(extractJdDetails(legacy.analysis.input.job_description))).toEqual(canonical(legacy.matching.extract_jd_details));
    expect(profileFingerprint(profile)).toBe(legacy.matching.profile_fingerprint);
    expect(jobFingerprint(job)).toBe(legacy.matching.job_fingerprint);
    expect(mergeAiExplanation(legacy.matching.compute_match, {
      explanation: 'Strong alignment with core requirements.\nFocus on the React dashboard.',
      eligibility_concerns: ['Verify graduation year.'],
      evidence: [{ label: 'Python project', value: 'Built REST APIs in Python' }],
    })).toEqual(legacy.matching.merge_ai_explanation);
    expect(AI_MATCH_SYSTEM).toBe(legacy.matching.deterministic_match_system);
  });

  it('analysis: identical deterministic output, exact prompt, AI output and provider-failure fallback', async () => {
    noProviders();
    const input = legacy.analysis.input;
    expect(canonical(await analyzeJob(input))).toEqual(canonical(legacy.analysis.deterministic_output));

    config.ai.geminiApiKey = 'test-gemini-key';
    stubGeminiSuccess(legacy.analysis.ai.response);
    const aiOutput = await analyzeJob(input);
    expect(canonical(aiOutput)).toEqual(canonical(legacy.analysis.ai.output));
    expect(canonicalString(fetchCalls[0].body.contents[0].parts[0].text)).toBe(canonicalString(expectedGeminiPrompt(legacy.analysis.system, legacy.analysis.ai.prompt.user)));

    fetchCalls.length = 0;
    config.ai.cacheEnabled = false;
    config.ai.geminiFallbackModels = [];
    stubFetch(() => ({ status: 500, body: { error: { message: '' } } }));
    const failed = await analyzeJob(input);
    expect(failed.warning).toBe(legacy.provider_failure_chain.analysis_warning);
    expect(failed.ai_used).toBe(false);
    expect(failed.analysis_mode).toBe('deterministic');
    expect(fetchCalls.length).toBe(2);
  });

  it('resume assist: identical deterministic output, exact prompt, AI output and provider-failure fallback', async () => {
    noProviders();
    const input = legacy.resume.input;
    expect(canonical(await assistResume(input))).toEqual(canonical(legacy.resume.deterministic_output));

    config.ai.geminiApiKey = 'test-gemini-key';
    stubGeminiSuccess(legacy.resume.ai.response);
    const aiOutput = await assistResume(input);
    expect(canonical(aiOutput)).toEqual(canonical(legacy.resume.ai.output));
    expect(canonicalString(fetchCalls[0].body.contents[0].parts[0].text)).toBe(canonicalString(expectedGeminiPrompt(legacy.resume.system, legacy.resume.ai.prompt.user)));

    fetchCalls.length = 0;
    config.ai.cacheEnabled = false;
    config.ai.geminiFallbackModels = [];
    stubFetch(() => ({ status: 500, body: { error: { message: '' } } }));
    const failed = await assistResume(input);
    expect(failed.warning).toBe(legacy.provider_failure_chain.resume_warning);
    expect(failed.ai_used).toBe(false);
  });

  it('match explanation: not-configured output, exact prompt, AI merge and provider-failure fallback', async () => {
    const profile = legacy.matching.input.profile;
    const job = legacy.matching.input.job;
    const base = computeMatch(profile, job);
    noProviders();
    expect(canonical(await maybeEnhanceWithAi(base, { profile, job }))).toEqual(canonical(legacy.match_ai.no_provider_output));

    config.ai.geminiApiKey = 'test-gemini-key';
    stubGeminiSuccess(legacy.match_ai.ai.response);
    const enhanced = await maybeEnhanceWithAi(base, { profile, job });
    expect(canonical(enhanced)).toEqual(canonical(legacy.match_ai.ai.output));
    expect(pythonJsonDumps({ a: 1, b: [true, null, 'x'] })).toBe('{"a": 1, "b": [true, null, "x"]}');
    expect(fetchCalls[0].body.contents[0].parts[0].text).toBe(expectedGeminiPrompt(AI_MATCH_SYSTEM, legacy.match_ai.ai.prompt.user));
    expect(enhanced.overall_score).toBe(base.overall_score);
    expect(enhanced.score_breakdown).toEqual(base.score_breakdown);

    fetchCalls.length = 0;
    config.ai.cacheEnabled = false;
    config.ai.geminiFallbackModels = [];
    stubFetch(() => ({ status: 500, body: { error: { message: '' } } }));
    const failed = await maybeEnhanceWithAi(base, { profile, job });
    expect(failed.ai_note).toBe(legacy.provider_failure_chain.match_note);
    expect(failed.ai_used).toBe(false);
    expect(failed.ai_status).toBe('unavailable');
  });
});

describe('legacy vs MERN provider request/response parity (golden fixtures)', () => {
  it('sends identical headers/bodies and returns identical results for all providers', async () => {
    const geminiPayload = {
      candidates: [{ content: { parts: [{ text: '{"ok": true}' }] } }],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
    };
    for (const testCase of legacy.providers as any[]) {
      resetConfig();
      noProviders();
      const s = testCase.settings;
      config.ai.geminiApiKey = s.gemini_api_key;
      config.ai.openrouterApiKey = s.openrouter_api_key;
      config.ai.openrouterEnabled = s.openrouter_enabled;
      config.ai.openrouterBaseUrl = s.openrouter_base_url;
      config.ai.nvidiaApiKey = s.nvidia_api_key;
      config.ai.nvidiaEnabled = s.nvidia_enabled;
      config.ai.nvidiaFreeTierConfirmed = s.nvidia_free_tier_confirmed;
      config.ai.nvidiaBaseUrl = s.nvidia_base_url;
      config.ai.ollamaEnabled = s.ollama_enabled;
      config.ai.ollamaBaseUrl = s.ollama_base_url;
      config.ai.ollamaFreeModels = s.ollama_free_models ? s.ollama_free_models.split(',').filter(Boolean) : [];
      config.ai.litellmEnabled = s.litellm_enabled;
      config.ai.litellmBaseUrl = s.litellm_base_url;
      config.ai.litellmMasterKey = s.litellm_master_key;
      config.ai.litellmFreeModels = s.litellm_free_models ? s.litellm_free_models.split(',').filter(Boolean) : [];
      config.ai.temperature = s.temperature;
      config.ai.maxRetries = s.max_retries;
      config.ai.retryDelaySeconds = 0;
      fetchCalls.length = 0;

      stubFetch((_url, _init, body, callIndex) => {
        if (testCase.name === 'gemini_429_then_success_retry' && callIndex === 0) {
          return { status: 429, body: { error: { message: 'rate limited' } } };
        }
        if (testCase.provider === 'gemini') return { status: 200, body: geminiPayload };
        return {
          status: 200,
          body: {
            model: body.model,
            choices: [{ message: { content: '{"ok": true}' } }],
            usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
          },
        };
      });

      const result = await PROVIDER_CALLS[testCase.provider as keyof typeof PROVIDER_CALLS](testCase.messages, testCase.model);
      expect(result).toEqual(testCase.result);
      expect(fetchCalls.length).toBe(testCase.requests.length);
      for (let i = 0; i < testCase.requests.length; i += 1) {
        const expectedRequest = testCase.requests[i];
        const actualRequest = fetchCalls[i];
        expect(actualRequest.method).toBe(expectedRequest.method);
        expect(actualRequest.url).toBe(expectedRequest.url);
        expect(actualRequest.body).toEqual(expectedRequest.body);
        const lower = (value: Record<string, string>) => Object.fromEntries(
          Object.entries(value).map(([key, val]) => [key.toLowerCase(), String(val)]),
        );
        expect(lower(actualRequest.headers)).toEqual(lower(expectedRequest.headers));
      }
    }
  });
});

describe('legacy AI usage, cache and rate-limit safeguards parity', () => {
  it('reserves request counters, records usage rows/events, and serves validated cache hits', async () => {
    noProviders();
    config.ai.geminiApiKey = 'test-gemini-key';
    config.ai.taskRoutesJson = JSON.stringify({ job_description_analysis: ['gemini/gemini-3.5-flash-lite'] });
    stubGeminiSuccess({ ok: true }, { prompt: 3, completion: 2, total: 5 });

    const first = await chatJsonWithMeta('system prompt', 'user prompt');
    expect(first.cached).toBe(false);
    expect(first.provider).toBe('gemini');
    expect(first.model_used).toBe('gemini/gemini-3.5-flash-lite(direct)');
    expect(first.tokens).toEqual({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });

    const rows = await AIUsageDaily.find({ day: new Date().toISOString().slice(0, 10) }).lean();
    const row = (provider: string, model: string) => rows.find((r) => r.provider === provider && r.model === model);
    expect(row('*', '*')?.request_count).toBe(1);
    expect(row('gemini', '*')?.request_count).toBe(1);
    expect(row('gemini', 'gemini-3.5-flash-lite')?.request_count).toBe(1);
    expect(row('*', '*')?.total_tokens).toBe(5);
    expect(row('gemini', '*')?.prompt_tokens).toBe(3);
    const state = await AIProviderState.findOne({ provider: 'gemini' }).lean();
    expect(state?.verified).toBe(true);
    expect(state?.consecutive_failures).toBe(0);

    const second = await chatJsonWithMeta('system prompt', 'user prompt');
    expect(second.cached).toBe(true);
    expect(second.model_used).toBe('gemini/gemini-3.5-flash-lite(direct) (cached)');
    expect(fetchCalls.length).toBe(1);
    const after = await AIUsageDaily.findOne({ provider: '*', model: '*' }).lean();
    expect(after?.request_count).toBe(1);
    const events = await AIUsageEvent.find().sort({ created_at: 1 }).lean();
    expect(events.map((e) => e.outcome)).toEqual(['success', 'cache_hit']);
    expect(events[0].detail).toBe('verified free-model response');
    expect(events[1].detail).toBe('cache hit');
  });

  it('handles HTTP 429 with retries, rate-limit cooldown state, counters and fallback_count support', async () => {
    noProviders();
    config.ai.geminiApiKey = 'test-gemini-key';
    config.ai.taskRoutesJson = JSON.stringify({ job_description_analysis: ['gemini/gemini-3.5-flash-lite'] });
    stubFetch(() => ({ status: 429, body: { error: { message: 'rate limited' } } }));

    await expect(chatJsonWithMeta('system prompt', 'user prompt')).rejects.toThrow(/No eligible free AI provider is available/);
    expect(fetchCalls.length).toBe(2);
    const state = await AIProviderState.findOne({ provider: 'gemini' }).lean();
    expect(state?.rate_limited_until).toBeTruthy();
    expect(new Date(state!.rate_limited_until as Date).getTime()).toBeGreaterThan(Date.now());
    const global = await AIUsageDaily.findOne({ provider: '*', model: '*' }).lean();
    expect(global?.request_count).toBe(1);
    expect(global?.failed_count).toBe(1);
    expect(global?.rate_limited_count).toBe(1);
    expect(global?.fallback_count).toBe(0);

    await expect(chatJsonWithMeta('system prompt', 'another prompt')).rejects.toThrow(/rate-limit cooldown active/);
    expect(fetchCalls.length).toBe(2);
  });

  it('records fallback_count when a failed provider has a configured fallback candidate', async () => {
    noProviders();
    config.ai.geminiApiKey = 'test-gemini-key';
    config.ai.maxRetries = 1;
    config.ai.openrouterEnabled = true;
    config.ai.openrouterApiKey = 'test-openrouter-key';
    config.ai.taskRoutesJson = JSON.stringify({
      job_description_analysis: ['gemini/gemini-3.5-flash-lite', 'openrouter/z-ai/glm-5.3:free'],
    });
    stubFetch((url, _init, body) => {
      if (url.endsWith('/models')) {
        return { status: 200, body: { data: [{ id: 'z-ai/glm-5.3:free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['structured_outputs'] }] } };
      }
      if (url.includes('generativelanguage.googleapis.com')) return { status: 500, body: { error: { message: 'down' } } };
      return {
        status: 200,
        body: { model: body.model, choices: [{ message: { content: '{"ok": true}' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
      };
    });
    const result = await chatJsonWithMeta('system prompt', 'fallback prompt');
    expect(result.provider).toBe('openrouter');
    expect(result.data).toEqual({ ok: true });
    const global = await AIUsageDaily.findOne({ provider: '*', model: '*' }).lean();
    expect(global?.fallback_count).toBe(1);
    expect(global?.requests ?? global?.request_count).toBe(2);
  });
});
