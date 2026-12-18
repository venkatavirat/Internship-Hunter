import crypto from 'node:crypto';
import { config } from '../../config/env.js';
import { AICacheEntry, AIProviderState, AIUsageDaily, AIUsageEvent } from '../../models/index.js';
import {
  SUPPORTED_PROVIDERS, enforcePaidCeiling, freeModelSnapshot, normalizeTask,
  parseCandidate, providerConfigured, resolveRoutes, validateCandidate, verifyOpenRouterModel, type ProviderName,
} from './policy.js';
import { PROVIDER_CALLS } from './providers.js';
import { AIServiceError, AITransientError, configuredSecrets, extractJson, redact } from './utils.js';

export interface AIResult {
  data: Record<string, unknown>;
  model_used: string;
  provider: string;
  task: string;
  cached: boolean;
  tokens: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

const LARGE_LIMIT = 1_000_000_000;
const inflight = new Map<string, Promise<AIResult>>();

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function providerLimit(provider: string): number {
  return provider === 'openrouter' ? config.ai.openrouterDailyRequestLimit : config.ai.providerDailyRequestLimit;
}

function cacheKey(task: string, system: string, user: string, routes: string[]): string {
  const fingerprint = JSON.stringify({
    task, system, user, routes,
    prompt_version: config.ai.promptVersion,
    free_models: freeModelSnapshot(),
  });
  return crypto.createHash('sha256').update(fingerprint).digest('hex');
}

function counterKeys(provider: string, model: string): Array<[string, string]> {
  return [['*', '*'], [provider, '*'], [provider, model]];
}

async function incrementWithLimit(day: string, provider: string, model: string, limit: number, inc: Record<string, number>): Promise<boolean> {
  try {
    await AIUsageDaily.updateOne(
      { day, provider, model, request_count: { $lt: Math.max(0, limit) } },
      { $inc: inc, $setOnInsert: { day, provider, model } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) return false;
    throw error;
  }
}

async function incrementCounters(day: string, provider: string, model: string, inc: Record<string, number>): Promise<void> {
  for (const [keyProvider, keyModel] of counterKeys(provider, model)) {
    await AIUsageDaily.updateOne(
      { day, provider: keyProvider, model: keyModel },
      { $inc: inc, $setOnInsert: { day, provider: keyProvider, model: keyModel } },
      { upsert: true },
    );
  }
}

/** Reserve request capacity up front (atomic increments, rollback on partial failure). */
async function reserve(provider: string): Promise<{ allowed: boolean; reason: string }> {
  const day = today();
  try {
    const globalRow = await AIUsageDaily.findOne({ day, provider: '*', model: '*' }).lean();
    if (globalRow && (globalRow.total_tokens || 0) >= config.ai.dailyTokenLimit) {
      return { allowed: false, reason: 'Daily AI token limit reached' };
    }
    const globalOk = await incrementWithLimit(day, '*', '*', config.ai.dailyRequestLimit, { request_count: 1 });
    if (!globalOk) return { allowed: false, reason: 'Daily AI request limit reached' };
    const providerOk = await incrementWithLimit(day, provider, '*', providerLimit(provider), { request_count: 1 });
    if (!providerOk) {
      await AIUsageDaily.updateOne({ day, provider: '*', model: '*' }, { $inc: { request_count: -1 } });
      return { allowed: false, reason: `${provider} daily request limit reached` };
    }
    return { allowed: true, reason: '' };
  } catch {
    return { allowed: false, reason: 'Usage tracking unavailable' };
  }
}

async function reserveModelCounter(day: string, provider: string, model: string): Promise<void> {
  await incrementWithLimit(day, provider, model, LARGE_LIMIT, { request_count: 1 });
}

async function recordSuccess(input: {
  task: string; provider: string; model: string; latencyMs: number;
  tokens?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  outcome?: 'success' | 'cache_hit';
}) {
  const day = today();
  const tokens = input.tokens || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const outcome = input.outcome || 'success';
  try {
    await incrementCounters(day, input.provider, input.model, {
      prompt_tokens: tokens.prompt_tokens || 0,
      completion_tokens: tokens.completion_tokens || 0,
      total_tokens: tokens.total_tokens || 0,
    });
    await AIProviderState.updateOne(
      { provider: input.provider },
      {
        $set: {
          verified: true,
          last_success_at: new Date(),
          last_success_model: input.model,
          last_success_task: input.task,
          last_latency_ms: Math.max(0, Math.floor(input.latencyMs || 0)),
          last_tokens: tokens.total_tokens || 0,
          last_error: '',
          last_error_at: null,
          consecutive_failures: 0,
          circuit_open_until: null,
          rate_limited_until: null,
        },
        $setOnInsert: { provider: input.provider },
      },
      { upsert: true },
    );
    await AIUsageEvent.create({
      task: input.task, provider: input.provider, model: input.model, outcome,
      status_code: outcome === 'success' ? 200 : null,
      latency_ms: Math.max(0, Math.floor(input.latencyMs || 0)),
      prompt_tokens: tokens.prompt_tokens || 0, completion_tokens: tokens.completion_tokens || 0,
      total_tokens: tokens.total_tokens || 0, estimated_cost_inr: 0,
      detail: outcome === 'success' ? 'verified free-model response' : 'cache hit',
    });
  } catch {
    // Usage recording must never break a successful AI request.
  }
}

async function recordFailure(input: {
  task: string; provider: string; model: string; detail: string;
  statusCode?: number; fallback?: boolean; outcome?: string; latencyMs?: number;
}) {
  const day = today();
  const rateLimited = input.statusCode === 429;
  const outcome = input.outcome || (rateLimited ? 'rate_limit' : input.fallback ? 'fallback' : 'failure');
  const safeDetail = redact(input.detail || '');
  try {
    await incrementCounters(day, input.provider, input.model, {
      failed_count: 1,
      rate_limited_count: rateLimited ? 1 : 0,
      fallback_count: input.fallback ? 1 : 0,
    });
    const state = await AIProviderState.findOne({ provider: input.provider }).lean();
    const failures = (state?.consecutive_failures || 0) + 1;
    const threshold = Math.max(1, config.ai.circuitFailureThreshold || 3);
    const update: Record<string, unknown> = {
      consecutive_failures: failures,
      last_error_at: new Date(),
      last_error: safeDetail,
    };
    if (rateLimited) update.rate_limited_until = new Date(Date.now() + 60_000);
    if (failures >= threshold) {
      const cooldown = Math.max(30, config.ai.circuitCooldownSeconds || 300);
      update.circuit_open_until = new Date(Date.now() + cooldown * 1000);
    }
    await AIProviderState.updateOne(
      { provider: input.provider },
      { $set: update, $setOnInsert: { provider: input.provider } },
      { upsert: true },
    );
    await AIUsageEvent.create({
      task: input.task, provider: input.provider, model: input.model, outcome,
      status_code: input.statusCode ?? null, latency_ms: Math.max(0, Math.floor(input.latencyMs || 0)),
      estimated_cost_inr: 0, detail: safeDetail,
    });
  } catch {
    // Never mask the original provider failure.
  }
}

async function providerUnavailableReason(provider: string): Promise<string | null> {
  const state = await AIProviderState.findOne({ provider }).lean();
  if (!state) return null;
  const now = Date.now();
  if (state.rate_limited_until && new Date(state.rate_limited_until).getTime() > now) return 'rate-limit cooldown active';
  if (state.circuit_open_until && new Date(state.circuit_open_until).getTime() > now) return 'circuit breaker open';
  return null;
}

function failuresMessage(failures: string[]): string {
  const base = 'No eligible free AI provider is available.';
  return redact(failures.length ? `${base} ${failures.join(' | ')}` : base);
}

async function execute(input: {
  messages: Array<{ role: string; content: string }>; task: string; candidates: string[];
  deadline: number; validator?: (data: Record<string, unknown>) => void;
}): Promise<AIResult> {
  const { messages, task, candidates, deadline, validator } = input;
  const failures: string[] = [];

  let configuredCandidates = 0;
  for (const candidate of candidates) {
    try {
      const [provider] = parseCandidate(candidate);
      if (providerConfigured(provider)) configuredCandidates += 1;
    } catch {
      // ignore malformed route
    }
  }
  if (configuredCandidates === 0) {
    throw new AIServiceError('AI is not configured. Set GEMINI_API_KEY, or configure an approved free provider.');
  }

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (Date.now() >= deadline) throw new AIServiceError('AI request budget exceeded before a free provider responded');
    let provider: ProviderName;
    let model: string;
    try {
      [provider, model] = parseCandidate(candidate);
      validateCandidate(provider, model);
    } catch (error) {
      failures.push(redact(error instanceof Error ? error.message : String(error)));
      continue;
    }
    if (!providerConfigured(provider)) continue;

    let hasFallback = false;
    for (const later of candidates.slice(index + 1)) {
      try {
        const [otherProvider] = parseCandidate(later);
        if (providerConfigured(otherProvider)) { hasFallback = true; break; }
      } catch {
        // skip malformed candidate
      }
    }

    if (provider === 'openrouter') {
      const [verified, reason] = await verifyOpenRouterModel(model);
      if (!verified) {
        const safeReason = redact(reason);
        failures.push(`openrouter: ${safeReason}`);
        await recordFailure({ task, provider, model, detail: safeReason, fallback: hasFallback, outcome: 'policy' });
        continue;
      }
    }

    const blockedReason = await providerUnavailableReason(provider);
    if (blockedReason) {
      failures.push(`${provider}: ${blockedReason}`);
      continue;
    }

    const reservation = await reserve(provider);
    if (!reservation.allowed) {
      failures.push(`${provider}: ${reservation.reason}`);
      await recordFailure({ task, provider, model, detail: reservation.reason, fallback: hasFallback, outcome: 'quota_exceeded' });
      continue;
    }
    try { await reserveModelCounter(today(), provider, model); } catch { /* non-fatal model counter */ }

    const started = Date.now();
    try {
      const response = await PROVIDER_CALLS[provider](messages, model, deadline);
      const data = extractJson(response.text);
      if (validator) {
        try {
          validator(data);
        } catch (error) {
          throw new AITransientError(`schema validation failed: ${error instanceof Error ? error.message : 'invalid'}`);
        }
      }
      const latencyMs = Date.now() - started;
      await recordSuccess({ task, provider, model, latencyMs, tokens: response.tokens });
      return { data, model_used: response.model_used, provider, task, cached: false, tokens: response.tokens };
    } catch (error) {
      const statusCode = error instanceof AIServiceError ? error.statusCode : undefined;
      await recordFailure({
        task, provider, model, detail: error instanceof Error ? error.message : String(error),
        statusCode, fallback: hasFallback, latencyMs: Date.now() - started,
      });
      failures.push(`${provider}: ${error instanceof Error ? error.message : String(error)}`);
      console.warn(`AI provider ${provider} model ${model} failed (${error instanceof Error ? error.name : 'Error'}); trying next free candidate`);
    }
  }
  throw new AIServiceError(failuresMessage(failures));
}

export async function chatJsonWithMeta(
  system: string,
  user: string,
  options: { task?: string; validator?: (data: Record<string, unknown>) => void } = {},
): Promise<AIResult> {
  enforcePaidCeiling();
  const task = normalizeTask(options.task || 'job_description_analysis');
  const routes = resolveRoutes();
  const candidates = routes[task] || routes.job_description_analysis || [];
  if (!routes[task] && !routes.job_description_analysis) throw new AIServiceError(failuresMessage([]));
  const version = config.ai.promptVersion || '';
  const versionedSystem = version ? `${system}\n\nPrompt version: ${version}` : system;
  const messages = [{ role: 'system', content: versionedSystem }, { role: 'user', content: user }];
  const key = cacheKey(task, versionedSystem, user, candidates);

  if (config.ai.cacheEnabled) {
    const cached = await AICacheEntry.findOne({ cache_key: key, expires_at: { $gt: new Date() } }).lean();
    if (cached?.payload && typeof cached.payload === 'object') {
      const payload = cached.payload as Record<string, unknown>;
      try {
        options.validator?.(payload);
        await AICacheEntry.updateOne({ cache_key: key }, { $inc: { hit_count: 1 } });
        await recordSuccess({ task, provider: cached.provider || 'unknown', model: cached.model || 'unknown', latencyMs: 0, tokens: {}, outcome: 'cache_hit' });
        return {
          data: payload, model_used: `${cached.model || 'cached'} (cached)`, provider: cached.provider || '',
          task, cached: true, tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        };
      } catch {
        // Invalid cached payload: ignore it and run the request normally.
      }
    }
  }

  const existing = inflight.get(key);
  if (existing) return existing;

  const run = (async (): Promise<AIResult> => {
    const deadline = Date.now() + Math.max(1, config.ai.totalBudgetSeconds) * 1000;
    const result = await execute({ messages, task, candidates, deadline, validator: options.validator });
    if (config.ai.cacheEnabled && config.ai.cacheTtlSeconds > 0) {
      await AICacheEntry.updateOne(
        { cache_key: key },
        {
          $set: {
            task, provider: result.provider, model: result.model_used, payload: result.data,
            expires_at: new Date(Date.now() + config.ai.cacheTtlSeconds * 1000),
          },
          $setOnInsert: { cache_key: key, hit_count: 0 },
        },
        { upsert: true },
      );
    }
    return result;
  })();
  inflight.set(key, run);
  try {
    return await run;
  } finally {
    if (inflight.get(key) === run) inflight.delete(key);
  }
}

/** Backward-compatible facade returning (parsed_json, model_used). */
export async function chatJson(
  system: string, user: string,
  options: { task?: string; validator?: (data: Record<string, unknown>) => void } = {},
): Promise<[Record<string, unknown>, string]> {
  const result = await chatJsonWithMeta(system, user, options);
  return [result.data, result.model_used];
}

export async function getAiStatus(): Promise<Record<string, unknown>> {
  const day = today();
  const now = Date.now();
  let policyError = '';
  let routes: Record<string, string[]> = {};
  try {
    enforcePaidCeiling();
    routes = resolveRoutes();
  } catch (error) {
    policyError = error instanceof Error ? error.message : 'AI policy error';
  }
  let freeModels: Record<string, string[]> = {};
  try { freeModels = freeModelSnapshot(); } catch { freeModels = {}; }
  const [states, usageRows, recentEvents] = await Promise.all([
    AIProviderState.find().lean(),
    AIUsageDaily.find({ day }).lean(),
    AIUsageEvent.find({ outcome: { $in: ['failure', 'rate_limit', 'policy', 'quota_exceeded'] } })
      .sort({ created_at: -1 }).limit(8).lean(),
  ]);
  const stateMap = new Map(states.map((s) => [s.provider, s]));
  const rowFor = (provider: string, model: string) => usageRows.find((u) => u.provider === provider && u.model === model);
  const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);
  const providers: Record<string, Record<string, unknown>> = {};
  for (const provider of SUPPORTED_PROVIDERS) {
    const state = stateMap.get(provider);
    const configured = providerConfigured(provider);
    const enabled = configured;
    const verified = Boolean(state?.verified);
    const providerRow = rowFor(provider, '*');
    const used = Number(providerRow?.request_count || 0);
    const failed = Number(providerRow?.failed_count || 0);
    const limit = providerLimit(provider);
    const remaining = Math.max(0, limit - used);
    const circuitUntil = state?.circuit_open_until ? new Date(state.circuit_open_until) : null;
    const rateUntil = state?.rate_limited_until ? new Date(state.rate_limited_until) : null;
    const circuitOpen = Boolean(circuitUntil && circuitUntil.getTime() > now);
    const rateLimited = Boolean(rateUntil && rateUntil.getTime() > now);
    let label = 'available';
    if (!configured) label = 'unconfigured';
    else if (!enabled) label = 'disabled';
    else if (rateLimited) label = 'rate_limited';
    else if (circuitOpen) label = 'circuit_open';
    else if (remaining <= 0) label = 'quota_exceeded';
    else if (!verified) label = 'unverified';
    providers[provider] = {
      configured, enabled, verified, available: label === 'available', state: label,
      models: freeModels[provider] || [],
      local_daily: { requests: used, failed, remaining, limit },
      provider_quota: 'not exposed by provider; local safeguard shown',
      last_success_at: iso(state?.last_success_at), last_success_model: state?.last_success_model || '',
      last_success_task: state?.last_success_task || '', last_error_at: iso(state?.last_error_at),
      last_error: state?.last_error || '', circuit_open_until: iso(circuitUntil), rate_limited_until: iso(rateUntil),
    };
  }
  let primary = '';
  let fallback = '';
  for (const candidate of routes.job_description_analysis || []) {
    try {
      const [provider] = parseCandidate(candidate);
      if (providers[provider]?.available) {
        if (!primary) primary = provider;
        else if (!fallback) { fallback = provider; break; }
      }
    } catch { /* skip ineligible route */ }
  }
  const successes = states.filter((s) => s.last_success_at)
    .sort((a, b) => new Date(b.last_success_at as Date).getTime() - new Date(a.last_success_at as Date).getTime());
  const latest = successes[0];
  const lastSuccess = latest ? {
    provider: latest.provider, model: latest.last_success_model, task: latest.last_success_task,
    at: iso(latest.last_success_at), latency_ms: latest.last_latency_ms || 0, tokens: latest.last_tokens || 0,
  } : null;
  const globalRow = rowFor('*', '*');
  const limit = config.ai.dailyRequestLimit;
  const requests = Number(globalRow?.request_count || 0);
  return {
    primary_provider: primary || 'none',
    fallback_provider: fallback || 'none',
    last_successful_request: lastSuccess,
    recent_errors: recentEvents.map((event) => ({
      provider: event.provider, model: event.model, task: event.task, outcome: event.outcome,
      status_code: event.status_code ?? null, detail: event.detail, at: iso(event.created_at),
    })),
    usage: {
      day,
      requests,
      failed: Number(globalRow?.failed_count || 0),
      rate_limited: Number(globalRow?.rate_limited_count || 0),
      fallbacks: Number(globalRow?.fallback_count || 0),
      prompt_tokens: Number(globalRow?.prompt_tokens || 0),
      completion_tokens: Number(globalRow?.completion_tokens || 0),
      total_tokens: Number(globalRow?.total_tokens || 0),
      estimated_cost_inr: 0,
      local_daily_limit: limit,
      local_daily_remaining: Math.max(0, limit - requests),
    },
    providers, routes, free_models: freeModels, paid_usage_ceiling_inr: 0,
    prompt_version: config.ai.promptVersion, cache_enabled: config.ai.cacheEnabled,
    policy_error: policyError, usage_error: '',
    notes: 'OpenCode Zen free-tier chat models are restricted to OpenCode clients and are not integrated. Provider quotas are not claimed where the provider does not expose them.',
  };
}
