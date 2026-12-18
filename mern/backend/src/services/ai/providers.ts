import { config } from '../../config/env.js';
import { isFreeCandidate, providerConfigured, validateCandidate, type ProviderName } from './policy.js';
import { AIFreePolicyError, AIServiceError, AITransientError, redact, safeHttpError, withRetries } from './utils.js';

export interface ProviderResponse {
  text: string;
  model_used: string;
  tokens: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

function providerTimeoutMs(providerSpecific: number): number {
  const seconds = providerSpecific || config.ai.timeoutSeconds || 20;
  return Math.max(1, seconds) * 1000;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<{ status: number; data: Record<string, unknown> | null; text: string; retryAfter?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    let data: Record<string, unknown> | null = null;
    try { data = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { data = null; }
    return { status: response.status, data, text, retryAfter: response.headers.get('retry-after') || undefined };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new AITransientError('timeout (AbortError)');
    throw new AITransientError(`network error (${error instanceof Error ? error.name : 'Error'})`);
  } finally {
    clearTimeout(timer);
  }
}

function openaiTokens(data: Record<string, unknown>) {
  const usage = (data.usage || {}) as Record<string, unknown>;
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  const total = Number(usage.total_tokens ?? prompt + completion) || 0;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total };
}

function geminiTokens(data: Record<string, unknown>) {
  const usage = (data.usageMetadata || {}) as Record<string, unknown>;
  const prompt = Number(usage.promptTokenCount ?? 0) || 0;
  const completion = Number(usage.candidatesTokenCount ?? 0) || 0;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: Number(usage.totalTokenCount ?? prompt + completion) || 0 };
}

function providerRetries<T>(fn: () => Promise<T>, label: string, deadline?: number): Promise<T> {
  // Legacy AI_MAX_RETRIES is the total attempt count (default 2 attempts).
  return withRetries(fn, {
    attempts: Math.max(1, Math.floor(config.ai.maxRetries || 1)),
    delaySeconds: config.ai.retryDelaySeconds,
    label,
    deadline,
  });
}

export async function callGemini(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  if (!isFreeCandidate('gemini', model)) throw new AIFreePolicyError(`Gemini model '${model}' is not an approved free model.`);
  if (!providerConfigured('gemini')) throw new AIServiceError('GEMINI_API_KEY is not configured');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const promptParts = messages.map((m) => `[${m.role || 'user'}]\n${m.content || ''}`);
  return providerRetries(async () => {
    const { status, data, text, retryAfter } = await postJson(
      url,
      { 'x-goog-api-key': config.ai.geminiApiKey },
      {
        contents: [{ parts: [{ text: promptParts.join('\n\n') }] }],
        generationConfig: { temperature: config.ai.temperature, responseMimeType: 'application/json' },
      },
      providerTimeoutMs(config.ai.geminiTimeoutSeconds),
    );
    if (status >= 400) {
      const err = safeHttpError(status, text, `Gemini (${model})`);
      if (status === 429 && retryAfter) err.message += ` Retry after ${retryAfter}.`;
      throw err;
    }
    if (!data) throw new AITransientError('Gemini returned non-JSON response');
    const candidates = Array.isArray(data.candidates) ? data.candidates as Array<Record<string, unknown>> : [];
    if (!candidates.length) {
      const feedback = (data.promptFeedback || {}) as Record<string, unknown>;
      if (feedback.blockReason) throw new AIServiceError(`Gemini blocked the request (${redact(String(feedback.blockReason))})`);
      throw new AITransientError('Gemini returned no candidates');
    }
    const content = (candidates[0].content || {}) as Record<string, unknown>;
    const parts = Array.isArray(content.parts) ? content.parts as Array<Record<string, unknown>> : [];
    const resultText = parts.map((p) => String(p.text || '')).join('');
    if (!resultText.trim()) throw new AITransientError('Gemini returned empty content');
    return { text: resultText, model_used: `gemini/${model}(direct)`, tokens: geminiTokens(data) };
  }, `Gemini ${model}`, deadline);
}

async function callOpenAiCompatible(input: {
  url: string; headers: Record<string, string>; model: string; label: string;
  modelUsed: string; messages: Array<{ role: string; content: string }>; deadline?: number; timeoutMs: number;
}): Promise<ProviderResponse> {
  return providerRetries(async () => {
    const { status, data, text } = await postJson(input.url, input.headers, {
      model: input.model,
      messages: input.messages,
      temperature: config.ai.temperature,
      response_format: { type: 'json_object' },
    }, input.timeoutMs);
    if (status >= 400) throw safeHttpError(status, text, input.label);
    if (!data) throw new AITransientError(`${input.label} returned non-JSON response`);
    if (typeof data !== 'object' || Array.isArray(data)) throw new AITransientError(`${input.label} returned an unexpected response`);
    let content: unknown = null;
    try {
      const choices = data.choices as Array<Record<string, unknown>>;
      const message = choices[0].message as Record<string, unknown>;
      content = message.content;
    } catch {
      throw new AITransientError(`${input.label} response missing message content`);
    }
    if (Array.isArray(content)) content = content.map((part) => String((part as Record<string, unknown>).text || '')).join('');
    if (typeof content !== 'string' || !content.trim()) throw new AITransientError(`${input.label} returned empty content`);
    const reportedModel = String(data.model || input.model);
    if (reportedModel !== input.model) {
      // Never let an upstream router silently substitute a paid or different model.
      throw new AIFreePolicyError(`${input.label} substituted model '${reportedModel}' for approved free model '${input.model}'.`);
    }
    return { text: content, model_used: input.modelUsed, tokens: openaiTokens(data) };
  }, input.label, input.deadline);
}

export async function callOpenRouter(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  validateCandidate('openrouter', model);
  if (!providerConfigured('openrouter')) throw new AIServiceError('OpenRouter is not configured');
  const base = config.ai.openrouterBaseUrl.replace(/\/$/, '');
  return callOpenAiCompatible({
    url: `${base}/chat/completions`,
    headers: { Authorization: `Bearer ${config.ai.openrouterApiKey}`, 'X-Title': 'Internship Hunter' },
    model, label: `OpenRouter (${model})`, modelUsed: `openrouter/${model}`, messages, deadline,
    timeoutMs: providerTimeoutMs(config.ai.openrouterTimeoutSeconds),
  });
}

export async function callNvidia(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  validateCandidate('nvidia', model);
  if (!providerConfigured('nvidia')) throw new AIServiceError('NVIDIA free-tier access is not verified or not configured');
  const base = config.ai.nvidiaBaseUrl.replace(/\/$/, '');
  return callOpenAiCompatible({
    url: `${base}/chat/completions`,
    headers: { Authorization: `Bearer ${config.ai.nvidiaApiKey}` },
    model, label: `NVIDIA (${model})`, modelUsed: `nvidia/${model}(direct)`, messages, deadline,
    timeoutMs: providerTimeoutMs(config.ai.nvidiaTimeoutSeconds),
  });
}

export async function callOllama(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  validateCandidate('ollama', model);
  if (!providerConfigured('ollama')) throw new AIServiceError('Ollama is not configured');
  const base = config.ai.ollamaBaseUrl.replace(/\/$/, '');
  return callOpenAiCompatible({
    url: `${base}/v1/chat/completions`, headers: {},
    model, label: `Ollama (${model})`, modelUsed: `ollama/${model}(local)`, messages, deadline,
    timeoutMs: providerTimeoutMs(config.ai.ollamaTimeoutSeconds),
  });
}

export async function callLiteLlm(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  validateCandidate('litellm', model);
  if (!providerConfigured('litellm')) throw new AIServiceError('LiteLLM proxy is not configured');
  const base = config.ai.litellmBaseUrl.replace(/\/$/, '');
  const headers: Record<string, string> = {};
  if (config.ai.litellmMasterKey) headers.Authorization = `Bearer ${config.ai.litellmMasterKey}`;
  return callOpenAiCompatible({
    url: `${base}/v1/chat/completions`, headers,
    model, label: `LiteLLM (${model})`, modelUsed: `litellm/${model}(proxy)`, messages, deadline,
    timeoutMs: providerTimeoutMs(config.ai.litellmTimeoutSeconds),
  });
}

export const PROVIDER_CALLS: Record<ProviderName, (messages: Array<{ role: string; content: string }>, model: string, deadline?: number) => Promise<ProviderResponse>> = {
  gemini: callGemini,
  openrouter: callOpenRouter,
  nvidia: callNvidia,
  ollama: callOllama,
  litellm: callLiteLlm,
};
