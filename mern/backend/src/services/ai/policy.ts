import { config } from '../../config/env.js';
import { AIFreePolicyError, redact } from './utils.js';

export const SUPPORTED_PROVIDERS = ['gemini', 'openrouter', 'nvidia', 'ollama', 'litellm'] as const;
export type ProviderName = (typeof SUPPORTED_PROVIDERS)[number];

export const CANONICAL_TASKS = [
  'resume_parsing', 'job_description_analysis', 'job_candidate_matching', 'skill_gap_analysis',
  'resume_tailoring', 'cover_letter_generation', 'application_answers', 'career_assistance',
] as const;

const TASK_ALIASES: Record<string, string> = {
  analyze: 'job_description_analysis', job_analysis: 'job_description_analysis', job: 'job_description_analysis',
  matching: 'job_candidate_matching', match: 'job_candidate_matching', skills: 'skill_gap_analysis',
  gaps: 'skill_gap_analysis', resume: 'resume_tailoring', tailor: 'resume_tailoring',
  resume_assist: 'resume_tailoring', cover_letter: 'cover_letter_generation', answers: 'application_answers',
  career: 'career_assistance', chat: 'career_assistance',
};

const DEFAULT_TASK_ROUTES: Record<string, string[]> = {
  resume_parsing: ['gemini/gemini-3.5-flash-lite', 'openrouter/liquid/lfm-3-1.7b:free', 'openrouter/z-ai/glm-5.3:free'],
  job_description_analysis: ['gemini/gemini-3.5-flash-lite', 'openrouter/liquid/lfm-3-1.7b:free', 'openrouter/z-ai/glm-5.3:free'],
  job_candidate_matching: ['gemini/gemini-3.5-flash-lite', 'openrouter/z-ai/glm-5.3:free', 'openrouter/nvidia/nemotron-3.5-super-vl:free'],
  skill_gap_analysis: ['gemini/gemini-3.5-flash-lite', 'openrouter/z-ai/glm-5.3:free', 'openrouter/meta/muse-ember-1.1:free'],
  resume_tailoring: ['gemini/gemini-3.5-flash-lite', 'openrouter/meta/muse-ember-1.1:free', 'openrouter/z-ai/glm-5.3:free'],
  cover_letter_generation: ['openrouter/z-ai/glm-5.3:free', 'gemini/gemini-3.5-flash-lite', 'openrouter/meta/muse-ember-1.1:free'],
  application_answers: ['gemini/gemini-3.5-flash-lite', 'openrouter/meta/muse-ember-1.1:free', 'openrouter/liquid/lfm-3-1.7b:free'],
  career_assistance: ['openrouter/z-ai/glm-5.3:free', 'gemini/gemini-3.5-flash-lite', 'openrouter/nvidia/nemotron-3.5-super-vl:free'],
};

const DEFAULT_FREE_MODELS: Record<string, string[]> = {
  gemini: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite'],
  openrouter: ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free', 'liquid/lfm-3-1.7b:free', 'z-ai/glm-5.3:free'],
  nvidia: ['meta/llama-3.1-8b-instruct', 'meta/llama-3.3-70b-instruct', 'mistralai/mistral-nemotron'],
  ollama: [],
  litellm: [],
};

let catalogCache: { key: string; fetchedAt: number; qualified: Set<string>; error: string } | null = null;

export function enforcePaidCeiling(): void {
  if (config.ai.paidCeilingInr !== 0) {
    throw new AIFreePolicyError('Paid AI usage is disabled. The application-wide paid ceiling must remain ₹0.');
  }
}

export function normalizeTask(task: string): string {
  const key = String(task || '').trim().toLowerCase().replace(/-/g, '_').replace(/ /g, '_');
  const normalized = TASK_ALIASES[key] || key;
  if (!(CANONICAL_TASKS as readonly string[]).includes(normalized)) {
    throw new AIFreePolicyError(`Unknown AI task. Expected one of: ${CANONICAL_TASKS.join(', ')}`);
  }
  return normalized;
}

export function parseCandidate(candidate: string): [ProviderName, string] {
  const idx = String(candidate).indexOf('/');
  if (idx <= 0) throw new AIFreePolicyError('Invalid model route. Use provider/model identifiers.');
  const provider = candidate.slice(0, idx).trim();
  const model = candidate.slice(idx + 1).trim();
  if (!model || !(SUPPORTED_PROVIDERS as readonly string[]).includes(provider)) {
    throw new AIFreePolicyError(`Provider '${provider}' is not supported.`);
  }
  return [provider as ProviderName, model];
}

export function freeModelsFor(provider: string): string[] {
  switch (provider) {
    case 'gemini': return config.ai.geminiFreeModels.length ? config.ai.geminiFreeModels : DEFAULT_FREE_MODELS.gemini;
    case 'openrouter': return config.ai.openrouterFreeModels.length ? config.ai.openrouterFreeModels : DEFAULT_FREE_MODELS.openrouter;
    case 'nvidia': return config.ai.nvidiaFreeModels.length ? config.ai.nvidiaFreeModels : DEFAULT_FREE_MODELS.nvidia;
    case 'ollama': return config.ai.ollamaFreeModels;
    case 'litellm': return config.ai.litellmFreeModels;
    default: return [];
  }
}

export function isFreeCandidate(provider: ProviderName, model: string): boolean {
  enforcePaidCeiling();
  if (!freeModelsFor(provider).includes(model)) return false;
  if (provider === 'openrouter') return model.endsWith(':free');
  if (provider === 'nvidia') return config.ai.nvidiaEnabled && config.ai.nvidiaFreeTierConfirmed;
  if (provider === 'ollama') return config.ai.ollamaEnabled;
  if (provider === 'litellm') return config.ai.litellmEnabled;
  return true;
}

export function validateCandidate(provider: ProviderName, model: string): void {
  if (!isFreeCandidate(provider, model)) {
    throw new AIFreePolicyError(`Model '${provider}/${model}' is not an approved free model. Paid and unknown model identifiers are rejected.`);
  }
}

export function providerConfigured(provider: string): boolean {
  switch (provider) {
    case 'gemini': return Boolean(config.ai.geminiApiKey);
    case 'openrouter': return Boolean(config.ai.openrouterApiKey && config.ai.openrouterEnabled);
    case 'nvidia': return Boolean(config.ai.nvidiaApiKey && config.ai.nvidiaEnabled && config.ai.nvidiaFreeTierConfirmed);
    case 'ollama': return config.ai.ollamaEnabled;
    case 'litellm': return config.ai.litellmEnabled;
    default: return false;
  }
}

export function anyProviderConfigured(): boolean {
  return SUPPORTED_PROVIDERS.some((provider) => providerConfigured(provider));
}

export function resolveRoutes(): Record<string, string[]> {
  enforcePaidCeiling();
  const routes: Record<string, string[]> = Object.fromEntries(
    Object.entries(DEFAULT_TASK_ROUTES).map(([task, candidates]) => [task, [...candidates]]),
  );
  const raw = config.ai.taskRoutesJson.trim();
  if (!raw) {
    const geminiCandidates = [config.ai.geminiModel, ...config.ai.geminiFallbackModels].filter(Boolean);
    const validGemini = [...new Set(geminiCandidates)]
      .filter((model) => isFreeCandidate('gemini', model))
      .map((model) => `gemini/${model}`);
    if (validGemini.length) {
      for (const [task, candidates] of Object.entries(routes)) {
        const merged: string[] = [];
        let inserted = false;
        for (const candidate of candidates) {
          if (candidate.startsWith('gemini/')) {
            if (!inserted) { merged.push(...validGemini); inserted = true; }
          } else merged.push(candidate);
        }
        if (!inserted) merged.unshift(...validGemini);
        routes[task] = [...new Set(merged)];
      }
    }
    return routes;
  }
  let override: unknown;
  try { override = JSON.parse(raw); } catch { throw new AIFreePolicyError('AI_TASK_ROUTES_JSON must be a valid JSON object.'); }
  if (!override || typeof override !== 'object' || Array.isArray(override)) throw new AIFreePolicyError('AI_TASK_ROUTES_JSON must be a JSON object.');
  for (const [task, candidates] of Object.entries(override as Record<string, unknown>)) {
    let normalized: string;
    try { normalized = normalizeTask(task); } catch { continue; }
    if (!Array.isArray(candidates)) throw new AIFreePolicyError(`Routes for '${normalized}' must be a JSON list.`);
    const accepted: string[] = [];
    for (const candidate of candidates) {
      try {
        const [provider, model] = parseCandidate(String(candidate));
        validateCandidate(provider, model);
        accepted.push(`${provider}/${model}`);
      } catch (error) {
        console.warn(`Ignoring ineligible free-model route for ${normalized}: ${redact(String(error))}`);
      }
    }
    if (accepted.length) routes[normalized] = [...new Set(accepted)];
  }
  return routes;
}

export async function verifyOpenRouterModel(model: string): Promise<[boolean, string]> {
  if (!model.endsWith(':free')) return [false, 'not an OpenRouter :free variant'];
  if (!freeModelsFor('openrouter').includes(model)) return [false, 'not in the configured free-model allowlist'];
  const baseUrl = config.ai.openrouterBaseUrl.replace(/\/$/, '');
  const now = Date.now();
  const ttlMs = Math.max(60, config.ai.openrouterCatalogTtlSeconds) * 1000;
  if (catalogCache && catalogCache.key === baseUrl && now - catalogCache.fetchedAt < ttlMs) {
    return catalogCache.qualified.has(model) ? [true, 'verified zero-priced :free model'] : [false, catalogCache.error];
  }
  try {
    const timeoutMs = Math.max(1, config.ai.openrouterTimeoutSeconds || config.ai.timeoutSeconds) * 1000;
    const response = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return [false, `OpenRouter catalog unavailable (HTTP ${response.status})`];
    const payload = await response.json() as { data?: unknown[] };
    const qualified = new Set<string>();
    for (const row of Array.isArray(payload.data) ? payload.data : []) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const id = String(r.id || '');
      if (!id.endsWith(':free')) continue;
      const pricing = (r.pricing || {}) as Record<string, unknown>;
      const supported = Array.isArray(r.supported_parameters) ? r.supported_parameters.map(String) : [];
      if (Number(pricing.prompt) === 0 && Number(pricing.completion) === 0 && supported.includes('structured_outputs')) qualified.add(id);
    }
    const error = 'not listed as a zero-priced structured-output free model';
    catalogCache = { key: baseUrl, fetchedAt: now, qualified, error };
    return qualified.has(model) ? [true, 'verified zero-priced :free model'] : [false, error];
  } catch (error) {
    return [false, `OpenRouter catalog unavailable (${error instanceof Error ? error.name : 'Error'})`];
  }
}

export function freeModelSnapshot(): Record<string, string[]> {
  return Object.fromEntries(SUPPORTED_PROVIDERS.map((p) => [p, [...freeModelsFor(p)].sort()]));
}
