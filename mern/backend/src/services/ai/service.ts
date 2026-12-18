import crypto from 'node:crypto';
import { config } from '../../config/env.js';
import { AICacheEntry, AIProviderState, AIUsageDaily, AIUsageEvent } from '../../models/index.js';
import { SUPPORTED_PROVIDERS, anyProviderConfigured, enforcePaidCeiling, freeModelSnapshot, normalizeTask, parseCandidate, providerConfigured, resolveRoutes, validateCandidate, verifyOpenRouterModel, type ProviderName } from './policy.js';
import { PROVIDER_CALLS } from './providers.js';
import { AIServiceError, extractJson, redact } from './utils.js';

export interface AIResult {
  data: Record<string, unknown>;
  model_used: string;
  provider: string;
  task: string;
  cached: boolean;
  tokens: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function secrets(): string[] {
  return [
    config.ai.geminiApiKey, config.ai.openrouterApiKey, config.ai.litellmMasterKey,
    config.email.gmailClientSecret, config.email.outlookClientSecret, config.automationSecret,
  ].filter(Boolean);
}

function cacheKey(task: string, system: string, user: string, routes: string[]): string {
  const fingerprint = JSON.stringify({
    task, system, user, routes,
    prompt_version: config.ai.promptVersion,
    free_models: freeModelSnapshot(),
  });
  return crypto.createHash('sha256').update(fingerprint).digest('hex');
}

async function quotaAvailable(provider: string): Promise<{ allowed: boolean; reason: string }> {
  const day = today();
  const rows = await AIUsageDaily.find({ day, provider: { $in: ['*', provider] } }).lean();
  const total = rows.filter((r) => r.provider === '*').reduce((sum, r) => sum + r.request_count, 0);
  const providerTotal = rows.filter((r) => r.provider === provider).reduce((sum, r) => sum + r.request_count, 0);
  const tokens = rows.reduce((sum, r) => sum + r.total_tokens, 0);
  if (total >= config.ai.dailyRequestLimit) return { allowed: false, reason: `daily request limit (${config.ai.dailyRequestLimit}) reached` };
  if (providerTotal >= config.ai.providerDailyRequestLimit) return { allowed: false, reason: `provider daily request limit (${config.ai.providerDailyRequestLimit}) reached` };
  if (tokens >= config.ai.dailyTokenLimit) return { allowed: false, reason: `daily token limit (${config.ai.dailyTokenLimit}) reached` };
  return { allowed: true, reason: '' };
}

async function recordUsage(input: {
  task: string; provider: string; model: string; outcome: string; latencyMs?: number;
  tokens?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  statusCode?: number; detail?: string;
}) {
  const day = today();
  const tokens = input.tokens || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const success = input.outcome === 'success' || input.outcome === 'cache_hit';
  const increment: Record<string, number> = {
    request_count: input.outcome === 'cache_hit' ? 0 : 1,
    failed_count: input.outcome === 'failure' || input.outcome === 'policy' || input.outcome === 'quota_exceeded' ? 1 : 0,
    rate_limited_count: input.statusCode === 429 ? 1 : 0,
    prompt_tokens: tokens.prompt_tokens || 0,
    completion_tokens: tokens.completion_tokens || 0,
    total_tokens: tokens.total_tokens || 0,
  };
  for (const provider of ['*', input.provider]) {
    await AIUsageDaily.updateOne(
      { day, provider, model: provider === '*' ? '*' : input.model },
      { $inc: increment, $setOnInsert: { day, provider, model: provider === '*' ? '*' : input.model } },
      { upsert: true },
    );
  }
  await AIUsageEvent.create({
    task: input.task, provider: input.provider, model: input.model, outcome: input.outcome,
    status_code: input.statusCode ?? null, latency_ms: input.latencyMs || 0,
    prompt_tokens: tokens.prompt_tokens || 0, completion_tokens: tokens.completion_tokens || 0,
    total_tokens: tokens.total_tokens || 0, estimated_cost_inr: 0,
    detail: redact(input.detail || '', secrets()),
  });
  if (input.provider && input.provider !== '*') {
    if (success) {
      await AIProviderState.updateOne(
        { provider: input.provider },
        {
          $set: {
            verified: true, last_success_at: new Date(), last_success_model: input.model,
            last_success_task: input.task, last_latency_ms: input.latencyMs || 0,
            last_tokens: tokens.total_tokens || 0, consecutive_failures: 0,
            circuit_open_until: null,
          },
          $setOnInsert: { provider: input.provider },
        },
        { upsert: true },
      );
    } else if (input.outcome === 'failure' || input.outcome === 'policy') {
      const state = await AIProviderState.findOne({ provider: input.provider }).lean();
      const failures = (state?.consecutive_failures || 0) + 1;
      const circuitOpen = failures >= 3 ? new Date(Date.now() + 5 * 60 * 1000) : null;
      await AIProviderState.updateOne(
        { provider: input.provider },
        {
          $set: {
            consecutive_failures: failures,
            last_error_at: new Date(),
            last_error: redact(input.detail || input.outcome, secrets()).slice(0, 500),
            ...(circuitOpen ? { circuit_open_until: circuitOpen } : {}),
            ...(input.statusCode === 429 ? { rate_limited_until: new Date(Date.now() + 60_000) } : {}),
          },
          $setOnInsert: { provider: input.provider },
        },
        { upsert: true },
      );
    }
  }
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
  const versionedSystem = `${system}\n\nPrompt version: ${config.ai.promptVersion}`;
  const messages = [{ role: 'system', content: versionedSystem }, { role: 'user', content: user }];
  const key = cacheKey(task, versionedSystem, user, candidates);

  if (config.ai.cacheEnabled) {
    const cached = await AICacheEntry.findOne({ cache_key: key, expires_at: { $gt: new Date() } }).lean();
    if (cached?.payload && typeof cached.payload === 'object') {
      try {
        options.validator?.(cached.payload);
        await AICacheEntry.updateOne({ cache_key: key }, { $inc: { hit_count: 1 } });
        await recordUsage({ task, provider: cached.provider || 'unknown', model: cached.model || 'unknown', outcome: 'cache_hit' });
        return { data: cached.payload, model_used: `${cached.model || 'cached'} (cached)`, provider: cached.provider || '', task, cached: true, tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
      } catch {
        await AICacheEntry.deleteOne({ cache_key: key });
      }
    }
  }

  if (!anyProviderConfigured()) {
    throw new AIServiceError('AI is not configured. Set GEMINI_API_KEY, or configure an approved free provider.');
  }

  const failures: string[] = [];
  const deadline = Date.now() + Math.max(1, config.ai.totalBudgetSeconds) * 1000;
  for (const candidate of candidates) {
    if (Date.now() >= deadline) throw new AIServiceError('AI request budget exceeded before a free provider responded');
    let provider: ProviderName;
    let model: string;
    try {
      [provider, model] = parseCandidate(candidate);
      validateCandidate(provider, model);
    } catch (error) {
      failures.push(redact(String(error instanceof Error ? error.message : error), secrets()));
      continue;
    }
    if (!providerConfigured(provider)) continue;
    if (provider === 'openrouter') {
      const [ok, reason] = await verifyOpenRouterModel(model);
      if (!ok) {
        failures.push(`openrouter: ${reason}`);
        await recordUsage({ task, provider, model, outcome: 'policy', detail: reason });
        continue;
      }
    }
    const state = await AIProviderState.findOne({ provider }).lean();
    const now = Date.now();
    if (state?.circuit_open_until && new Date(state.circuit_open_until).getTime() > now) {
      failures.push(`${provider}: circuit open after repeated failures`);
      continue;
    }
    if (state?.rate_limited_until && new Date(state.rate_limited_until).getTime() > now) {
      failures.push(`${provider}: temporarily rate-limited`);
      continue;
    }
    const quota = await quotaAvailable(provider);
    if (!quota.allowed) {
      failures.push(`${provider}: ${quota.reason}`);
      await recordUsage({ task, provider, model, outcome: 'quota_exceeded', detail: quota.reason });
      continue;
    }
    const started = Date.now();
    try {
      const response = await PROVIDER_CALLS[provider](messages, model, deadline);
      const data = extractJson(response.text);
      if (options.validator) {
        try { options.validator(data); } catch (error) { throw new AIServiceError(`AI response schema validation failed: ${error instanceof Error ? error.message : 'invalid'}`); }
      }
      await recordUsage({ task, provider, model, outcome: 'success', latencyMs: Date.now() - started, tokens: response.tokens });
      if (config.ai.cacheEnabled) {
        await AICacheEntry.updateOne(
          { cache_key: key },
          {
            $set: {
              task, provider, model: response.model_used, payload: data,
              expires_at: new Date(Date.now() + config.ai.cacheTtlSeconds * 1000),
            },
            $setOnInsert: { cache_key: key },
          },
          { upsert: true },
        );
      }
      return { data, model_used: response.model_used, provider, task, cached: false, tokens: response.tokens };
    } catch (error) {
      const statusCode = error instanceof AIServiceError ? error.statusCode : undefined;
      const detail = redact(error instanceof Error ? error.message : String(error), secrets());
      await recordUsage({ task, provider, model, outcome: statusCode === 429 ? 'failure' : 'failure', latencyMs: Date.now() - started, statusCode, detail });
      failures.push(`${provider}: ${detail}`);
      console.warn(`AI provider ${provider} model ${model} failed (${error instanceof Error ? error.name : 'Error'}); trying next free candidate`);
    }
  }
  throw new AIServiceError(redact(`No eligible free AI provider is available.${failures.length ? ' ' + failures.join(' | ') : ''}`, secrets()));
}

export async function getAiStatus(): Promise<Record<string, unknown>> {
  const day = today();
  const now = Date.now();
  let policyError = '';
  let routes: Record<string, string[]> = {};
  try { routes = resolveRoutes(); } catch (error) { policyError = error instanceof Error ? error.message : 'AI policy error'; }
  let freeModels: Record<string, string[]> = {};
  try { freeModels = freeModelSnapshot(); } catch { freeModels = {}; }
  const [states, usageRows, recentEvents] = await Promise.all([
    AIProviderState.find().lean(),
    AIUsageDaily.find({ day }).lean(),
    AIUsageEvent.find({ outcome: { $nin: ['success', 'cache_hit'] } }).sort({ created_at: -1 }).limit(15).lean(),
  ]);
  const stateMap = new Map(states.map((s) => [s.provider, s]));
  const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);
  const providers: Record<string, Record<string, unknown>> = {};
  for (const provider of SUPPORTED_PROVIDERS) {
    const state = stateMap.get(provider);
    const configured = providerConfigured(provider);
    const enabled = configured;
    const providerRows = usageRows.filter((u) => u.provider === provider);
    const used = providerRows.reduce((sum, u) => sum + (u.request_count || 0), 0);
    const failed = providerRows.reduce((sum, u) => sum + (u.failed_count || 0), 0);
    const limit = config.ai.providerDailyRequestLimit;
    const remaining = Math.max(0, limit - used);
    const circuitUntil = state?.circuit_open_until ? new Date(state.circuit_open_until) : null;
    const rateUntil = state?.rate_limited_until ? new Date(state.rate_limited_until) : null;
    const circuitOpen = Boolean(circuitUntil && circuitUntil.getTime() > now);
    const rateLimited = Boolean(rateUntil && rateUntil.getTime() > now);
    const verified = Boolean(state?.verified);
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
  const successes = states.filter((s) => s.last_success_at).sort((a, b) => new Date(b.last_success_at as Date).getTime() - new Date(a.last_success_at as Date).getTime());
  const latest = successes[0];
  const lastSuccess = latest ? {
    provider: latest.provider, model: latest.last_success_model, task: latest.last_success_task,
    at: iso(latest.last_success_at), latency_ms: latest.last_latency_ms || 0, tokens: latest.last_tokens || 0,
  } : null;
  const globalRows = usageRows.filter((u) => u.provider === '*');
  const sum = (key: 'request_count' | 'failed_count' | 'rate_limited_count' | 'fallback_count' | 'prompt_tokens' | 'completion_tokens' | 'total_tokens') =>
    globalRows.reduce((total, row) => total + (row[key] || 0), 0);
  const limit = config.ai.dailyRequestLimit;
  const requests = sum('request_count');
  return {
    primary_provider: primary || 'none',
    fallback_provider: fallback || 'none',
    last_successful_request: lastSuccess,
    recent_errors: recentEvents.map((event) => ({
      provider: event.provider, model: event.model, task: event.task, outcome: event.outcome,
      status_code: event.status_code ?? null, detail: event.detail, at: iso(event.created_at),
    })),
    usage: {
      day, requests, failed: sum('failed_count'), rate_limited: sum('rate_limited_count'),
      fallbacks: sum('fallback_count'), prompt_tokens: sum('prompt_tokens'),
      completion_tokens: sum('completion_tokens'), total_tokens: sum('total_tokens'),
      estimated_cost_inr: 0, local_daily_limit: limit, local_daily_remaining: Math.max(0, limit - requests),
    },
    providers, routes, free_models: freeModels, paid_usage_ceiling_inr: 0,
    prompt_version: config.ai.promptVersion, cache_enabled: config.ai.cacheEnabled,
    policy_error: policyError, usage_error: '',
    notes: 'Free-only policy: paid models are rejected and the paid spend ceiling is INR 0. A provider is marked available only after a verified successful request. Provider quotas are not claimed where the provider does not expose them.',
  };
}
