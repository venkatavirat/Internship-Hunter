import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function str(name: string, fallback = ''): string {
  const value = process.env[name];
  return value === undefined ? fallback : String(value).trim();
}

function num(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function bool(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function csv(name: string, fallback: string[] = []): string[] {
  const value = str(name);
  if (!value) return fallback;
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

export const config = {
  appName: 'AI Internship Hunter (MERN)',
  nodeEnv: str('NODE_ENV', 'development'),
  port: num('PORT', 4100),
  mongodbUri: str('MONGODB_URI', 'mongodb://127.0.0.1:27017/internship_hunter_mern_dev'),
  mongodbTestUri: str('MONGODB_TEST_URI', 'mongodb://127.0.0.1:27017/internship_hunter_mern_test'),
  redisUrl: str('REDIS_URL', ''),
  frontendOrigins: csv('FRONTEND_ORIGINS', ['http://localhost:5174', 'http://127.0.0.1:5174']),
  frontendOrigin: str('FRONTEND_ORIGIN', 'http://localhost:5174'),
  sessionCookieName: str('SESSION_COOKIE_NAME', 'ih_mern_session'),
  sessionTtlDays: num('SESSION_TTL_DAYS', 14),
  sessionCookieSecure: bool('SESSION_COOKIE_SECURE', false),
  sessionCookieSameSite: str('SESSION_COOKIE_SAMESITE', 'lax'),
  csrfCookieName: str('CSRF_COOKIE_NAME', 'ih_mern_csrf'),
  csrfHeaderName: str('CSRF_HEADER_NAME', 'x-csrf-token'),
  automationSecret: str('AUTOMATION_SECRET', ''),
  appAccessUser: str('APP_ACCESS_USER', ''),
  appAccessPassword: str('APP_ACCESS_PASSWORD', ''),
  authDemoEnabled: bool('AUTH_DEMO_ENABLED', false),
  authDemoEmail: str('AUTH_DEMO_EMAIL', 'demo@internshiphunter.local'),
  authDemoPassword: str('AUTH_DEMO_PASSWORD', ''),
  loginMaxFailures: num('LOGIN_MAX_FAILURES', 8),
  loginWindowSeconds: num('LOGIN_WINDOW_SECONDS', 900),
  registerMaxAttempts: num('REGISTER_MAX_ATTEMPTS', 30),
  registerWindowSeconds: num('REGISTER_WINDOW_SECONDS', 3600),

  ai: {
    paidCeilingInr: num('AI_PAID_USAGE_CEILING_INR', 0),
    dailyRequestLimit: num('AI_DAILY_REQUEST_LIMIT', 200),
    providerDailyRequestLimit: num('AI_PROVIDER_DAILY_REQUEST_LIMIT', 100),
    openrouterDailyRequestLimit: num('AI_OPENROUTER_DAILY_REQUEST_LIMIT', 50),
    dailyTokenLimit: num('AI_DAILY_TOKEN_LIMIT', 2_000_000),
    cacheEnabled: bool('AI_CACHE_ENABLED', true),
    cacheTtlSeconds: num('AI_CACHE_TTL_SECONDS', 3600),
    circuitFailureThreshold: num('AI_CIRCUIT_FAILURE_THRESHOLD', 3),
    circuitCooldownSeconds: num('AI_CIRCUIT_COOLDOWN_SECONDS', 300),
    openrouterCatalogTtlSeconds: num('AI_OPENROUTER_CATALOG_TTL_SECONDS', 3600),
    timeoutSeconds: num('AI_TIMEOUT_SECONDS', 20),
    maxRetries: num('AI_MAX_RETRIES', 2),
    retryDelaySeconds: num('AI_RETRY_DELAY_SECONDS', 1),
    totalBudgetSeconds: num('AI_TOTAL_BUDGET_SECONDS', 25),
    temperature: num('AI_TEMPERATURE', 0.2),
    promptVersion: str('AI_PROMPT_VERSION', '2026-12-15-v1'),
    geminiApiKey: str('GEMINI_API_KEY', ''),
    geminiModel: str('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
    geminiFallbackModels: csv('GEMINI_FALLBACK_MODELS', ['gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite']),
    geminiFreeModels: csv('GEMINI_FREE_MODELS', ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite']),
    geminiTimeoutSeconds: num('GEMINI_TIMEOUT_SECONDS', 20),
    openrouterEnabled: bool('OPENROUTER_ENABLED', false),
    openrouterApiKey: str('OPENROUTER_API_KEY', ''),
    openrouterModel: str('OPENROUTER_MODEL', ''),
    openrouterBaseUrl: str('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1'),
    openrouterFreeModels: csv('OPENROUTER_FREE_MODELS', [
      'meta/muse-ember-1.1:free', 'nvidia/nemotron-3.5-super-vl:free',
      'liquid/lfm-3-1.7b:free', 'z-ai/glm-5.3:free',
    ]),
    openrouterTimeoutSeconds: num('OPENROUTER_TIMEOUT_SECONDS', 20),
    nvidiaEnabled: bool('NVIDIA_ENABLED', false),
    nvidiaFreeTierConfirmed: bool('NVIDIA_FREE_TIER_CONFIRMED', false),
    nvidiaApiKey: str('NVIDIA_API_KEY', ''),
    nvidiaModel: str('NVIDIA_MODEL', 'meta/llama-3.1-8b-instruct'),
    nvidiaFallbackModels: csv('NVIDIA_FALLBACK_MODELS', ['meta/llama-3.3-70b-instruct', 'mistralai/mistral-nemotron']),
    nvidiaFreeModels: csv('NVIDIA_FREE_MODELS', ['meta/llama-3.1-8b-instruct', 'meta/llama-3.3-70b-instruct', 'mistralai/mistral-nemotron']),
    nvidiaBaseUrl: str('NVIDIA_BASE_URL', 'https://integrate.api.nvidia.com/v1'),
    nvidiaTimeoutSeconds: num('NVIDIA_TIMEOUT_SECONDS', 15),
    ollamaEnabled: bool('OLLAMA_ENABLED', false),
    ollamaBaseUrl: str('OLLAMA_BASE_URL', 'http://127.0.0.1:11434'),
    ollamaModel: str('OLLAMA_MODEL', ''),
    ollamaFreeModels: csv('OLLAMA_FREE_MODELS', []),
    ollamaTimeoutSeconds: num('OLLAMA_TIMEOUT_SECONDS', 30),
    litellmEnabled: bool('LITELLM_ENABLED', false),
    litellmBaseUrl: str('LITELLM_BASE_URL', 'http://127.0.0.1:4000'),
    litellmModel: str('LITELLM_MODEL', 'internship-hunter'),
    litellmMasterKey: str('LITELLM_MASTER_KEY', ''),
    litellmFreeModels: csv('LITELLM_FREE_MODELS', []),
    litellmTimeoutSeconds: num('LITELLM_TIMEOUT_SECONDS', 20),
    taskRoutesJson: str('AI_TASK_ROUTES_JSON', ''),
  },

  email: {
    gmailClientId: str('GMAIL_CLIENT_ID', ''),
    gmailClientSecret: str('GMAIL_CLIENT_SECRET', ''),
    outlookClientId: str('OUTLOOK_CLIENT_ID', ''),
    outlookClientSecret: str('OUTLOOK_CLIENT_SECRET', ''),
    outlookTenant: str('OUTLOOK_TENANT', 'common'),
    oauthRedirectBase: str('OAUTH_REDIRECT_BASE', ''),
    tokenEncryptionKey: str('EMAIL_TOKEN_ENCRYPTION_KEY', ''),
    syncMaxMessages: num('EMAIL_SYNC_MAX_MESSAGES', 50),
  },

  socketIoEnabled: bool('SOCKET_IO_ENABLED', true),
  workerEnabled: bool('WORKER_ENABLED', false),
  isProduction: str('NODE_ENV', 'development') === 'production',
};

export function allowedOrigins(): string[] {
  const set = new Set(config.frontendOrigins);
  if (config.frontendOrigin) set.add(config.frontendOrigin);
  return [...set];
}

export function demoLoginEnabled(): boolean {
  return config.authDemoEnabled && !config.isProduction;
}
