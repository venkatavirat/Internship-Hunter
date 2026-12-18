import { config } from '../../config/env.js';
import { isFreeCandidate, providerConfigured, validateCandidate, type ProviderName } from './policy.js';
import { AIFreePolicyError, AIServiceError, AITransientError, redact, safeHttpError, withRetries } from './utils.js';

export interface ProviderResponse {
  text: string;
  model_used: string;
  tokens: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

function timeoutMs(): number {
  return Math.max(1, config.ai.timeoutSeconds) * 1000;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; data: Record<string, unknown> | null; text: string; retryAfter?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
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
    if (error instanceof Error && error.name === 'AbortError') throw new AITransientError('AI provider timed out');
    throw new AITransientError('Could not reach AI provider');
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

async function withProviderRetries<T>(fn: () => Promise<T>, label: string, deadline?: number): Promise<T> {
  return withRetries(fn, {
    attempts: Math.max(1, Math.floor(config.ai.maxRetries) + 1),
    delaySeconds: config.ai.retryDelaySeconds,
    deadline,
    isRetryable: (error) => error instanceof AITransientError || (error instanceof AIServiceError && (!error.statusCode || error.statusCode === 429 || error.statusCode >= 500)),
  });
}

export async function callGemini(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  if (!isFreeCandidate('gemini', model)) throw new AIFreePolicyError(`Gemini model '${model}' is not an approved free model.`);
  if (!providerConfigured('gemini')) throw new AIServiceError('GEMINI_API_KEY is not configured');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const promptParts = messages.map((m) => `[${m.role || 'user'}]\n${m.content || ''}`);
  return withProviderRetries(async () => {
    const { status, data, retryAfter } = await postJson(url, { 'x-goog-api-key': config.ai.geminiApiKey }, {
      contents: [{ parts: [{ text: promptParts.join('\n\n') }] }],
      generationConfig: { temperature: config.ai.temperature, responseMimeType: 'application/json' },
    });
    if (status >= 400) {
      const err = safeHttpError(status, '', `Gemini (${model})`);
      if (status === 429 && retryAfter) err.message += ` Retry after ${retryAfter}.`;
      throw err;
    }
    const candidates = Array.isArray(data?.candidates) ? data!.candidates as Array<Record<string, unknown>> : [];
    if (!candidates.length) {
      const feedback = (data?.promptFeedback || {}) as Record<string, unknown>;
      if (feedback.blockReason) throw new AIServiceError(`Gemini blocked the request (${redact(String(feedback.blockReason))})`);
      throw new AITransientError('Gemini returned no candidates');
    }
    const content = (candidates[0].content || {}) as Record<string, unknown>;
    const parts = Array.isArray(content.parts) ? content.parts as Array<Record<string, unknown>> : [];
    const text = parts.map((p) => String(p.text || '')).join('');
    if (!text.trim()) throw new AITransientError('Gemini returned empty content');
    return { text, model_used: `gemini/${model}(direct)`, tokens: geminiTokens(data || {}) };
  }, `Gemini ${model}`, deadline);
}

async function callOpenAiCompatible(input: {
  url: string; headers: Record<string, string>; model: string; label: string;
  modelUsed: string; messages: Array<{ role: string; content: string }>; deadline?: number;
}): Promise<ProviderResponse> {
  return withProviderRetries(async () => {
    const { status, data } = await postJson(input.url, input.headers, {
      model: input.model,
      messages: input.messages,
      temperature: config.ai.temperature,
      response_format: { type: 'json_object' },
    });
    if (status >= 400) throw safeHttpError(status, '', input.label);
    let content: unknown = null;
    try {
      const choices = data?.choices as Array<Record<string, unknown>>;
      const message = choices[0].message as Record<string, unknown>;
      content = message.content;
    } catch { throw new AITransientError(`${input.label} response missing message content`); }
    if (Array.isArray(content)) content = content.map((part) => String((part as Record<string, unknown>).text || '')).join('');
    if (typeof content !== 'string' || !content.trim()) throw new AITransientError(`${input.label} returned empty content`);
    const reportedModel = String(data?.model || input.model);
    if (reportedModel !== input.model && input.label.startsWith('OpenRouter')) {
      throw new AIFreePolicyError(`${input.label} substituted model '${reportedModel}' for approved free model '${input.model}'.`);
    }
    return { text: content, model_used: input.modelUsed, tokens: openaiTokens(data || {}) };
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
  });
}

export async function callOllama(messages: Array<{ role: string; content: string }>, model: string, deadline?: number): Promise<ProviderResponse> {
  validateCandidate('ollama', model);
  if (!providerConfigured('ollama')) throw new AIServiceError('Ollama is not configured');
  const base = config.ai.ollamaBaseUrl.replace(/\/$/, '');
  return callOpenAiCompatible({
    url: `${base}/v1/chat/completions`, headers: {},
    model, label: `Ollama (${model})`, modelUsed: `ollama/${model}(local)`, messages, deadline,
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
  });
}

export const PROVIDER_CALLS: Record<ProviderName, (messages: Array<{ role: string; content: string }>, model: string, deadline?: number) => Promise<ProviderResponse>> = {
  gemini: callGemini,
  openrouter: callOpenRouter,
  ollama: callOllama,
  litellm: callLiteLlm,
};
