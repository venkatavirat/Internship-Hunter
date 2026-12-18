# AI Implementation Preservation and Regression Parity

This document records the inspection of the legacy Python AI implementation and how `mern/backend` preserves it. The rule for this migration: **no AI capability is removed, simplified, or replaced with a mock in the application runtime.** Controlled HTTP mocks are used only in automated tests when provider credentials are absent.

## Legacy implementation inspected

| Legacy file | Responsibility | MERN counterpart |
| --- | --- | --- |
| `backend/app/services/ai_policy.py` | Free-only allowlist, task routes, provider/model parsing, OpenRouter live price verification | `mern/backend/src/services/ai/policy.ts` |
| `backend/app/services/ai_providers.py` | Gemini, OpenRouter, NVIDIA NIM, Ollama, LiteLLM HTTP adapters | `mern/backend/src/services/ai/providers.ts` |
| `backend/app/services/ai_service.py` | Task routing, provider fallback, single-flight cache, execution budget, status payload | `mern/backend/src/services/ai/service.ts` |
| `backend/app/services/ai_utils.py` | JSON extraction, secret redaction, HTTP error sanitization, retry/backoff | `mern/backend/src/services/ai/utils.ts` |
| `backend/app/services/ai_usage.py` | Daily global/provider/model counters, provider circuit/rate-limit state, cache, usage events, `/api/ai/status` | Usage manager in `mern/backend/src/services/ai/service.ts` + Mongoose models |
| `backend/app/services/analysis_service.py` | Job description analysis prompt, deterministic fallback, response normalization | `mern/backend/src/services/analysisService.ts` |
| `backend/app/services/resume_service.py` | Resume assistance prompt, deterministic resume fallback, profile extraction | `mern/backend/src/services/resumeService.ts` |
| `backend/app/services/matching_service.py` | Deterministic `compute_match` v3, JD extraction, fingerprints, AI explanation merge/validation/prompt | `mern/backend/src/services/matchingService.ts` |
| `backend/app/services/match_service.py` | Match result caching and AI-completion retry logic | `mern/backend/src/services/matchService.ts` |

## Preserved AI behaviour

### Providers, models, and configuration identifiers

- **Providers:** `gemini`, `openrouter`, `nvidia`, `ollama`, `litellm` (same order in status payload).
- **Default free models:**
  - Gemini: `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-flash-lite`.
  - OpenRouter: `meta/muse-ember-1.1:free`, `nvidia/nemotron-3.5-super-vl:free`, `liquid/lfm-3-1.7b:free`, `z-ai/glm-5.3:free`.
  - NVIDIA: `meta/llama-3.1-8b-instruct`, `meta/llama-3.3-70b-instruct`, `mistralai/mistral-nemotron` (requires `NVIDIA_ENABLED=true` **and** `NVIDIA_FREE_TIER_CONFIRMED=true` and an API key).
  - Ollama and LiteLLM: only models listed in `OLLAMA_FREE_MODELS` / `LITELLM_FREE_MODELS` when enabled.
- **Env names and defaults** copied from legacy `config.py`: `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`, `GEMINI_FREE_MODELS`, `GEMINI_TIMEOUT_SECONDS`, `OPENROUTER_*`, `NVIDIA_*`, `OLLAMA_*`, `LITELLM_*`, `AI_TASK_ROUTES_JSON`, `AI_MAX_RETRIES` (total attempt count, default 2), `AI_RETRY_DELAY_SECONDS`, `AI_TOTAL_BUDGET_SECONDS`, `AI_TEMPERATURE`, `AI_PROMPT_VERSION` (default `2026-12-15-v1`), `AI_CIRCUIT_FAILURE_THRESHOLD`, `AI_CIRCUIT_COOLDOWN_SECONDS`, `AI_OPENROUTER_CATALOG_TTL_SECONDS`, `AI_OPENROUTER_DAILY_REQUEST_LIMIT`.
- **Endpoints/URLs and request bodies** match legacy: Gemini `v1beta/models/{model}:generateContent` with `x-goog-api-key`, joined `[role]\ncontent` prompt parts, `responseMimeType: application/json`; OpenRouter/NVIDIA/Ollama/LiteLLM OpenAI-compatible `chat/completions` with `temperature`, `response_format: {type: json_object}`, `X-Title: Internship Hunter` for OpenRouter, Bearer auth where configured.
- **Model substitution protection:** any OpenAI-compatible provider returning a model name other than the requested approved free model is rejected (`AIFreePolicyError`).

### Task routing and free-only policy

All canonical tasks and aliases are unchanged: `resume_parsing`, `job_description_analysis`, `job_candidate_matching`, `skill_gap_analysis`, `resume_tailoring`, `cover_letter_generation`, `application_answers`, `career_assistance` (aliases `analyze`, `job_analysis`, `job`, `matching`, `match`, `skills`, `gaps`, `resume`, `tailor`, `resume_assist`, `cover_letter`, `answers`, `career`, `chat`).

Default task routes, Gemini preference merging, `AI_TASK_ROUTES_JSON` override handling (unknown tasks ignored, ineligible models rejected with warning), paid-model rejection, paid ceiling `₹0`, OpenRouter `:free` suffix requirement and live zero-price + `structured_outputs` catalog check are identical.

### Prompts and prompt behaviour

System prompts are copied verbatim from legacy:

- `analysisService.ts` — `ANALYSIS_SYSTEM` (JSON schema for `analysis` and `suitability`).
- `resumeService.ts` — `RESUME_SYSTEM` (truthful resume assistance JSON schema).
- `matchingService.ts` — `AI_MATCH_SYSTEM` (explanation-only JSON schema; scores/skills must not change).

User prompts:

- Job analysis uses the legacy section layout (`JOB DESCRIPTION`, `CANDIDATE RESUME/TEXT`, `CANDIDATE SKILLS`, `CANDIDATE EDUCATION`, `CANDIDATE PROJECTS`, `CANDIDATE EXPERIENCE`, `CANDIDATE CERTIFICATIONS`, `CANDIDATE LOCATION PREFERENCE`, `CANDIDATE INTERESTS`, `DETERMINISTIC GROUNDING SUMMARY`, closing grounding instruction).
- Resume assistance uses the legacy `TARGET ROLE` / `JOB DESCRIPTION` / `CANDIDATE RESUME` layout and closing truthfulness instruction.
- Match enhancement sends the same deterministic result, candidate evidence, job evidence and instruction object, serialized with Python-compatible `json.dumps` spacing and float formatting.
- Prompt version is appended as `Prompt version: <AI_PROMPT_VERSION>` by the orchestration layer, as in legacy `chat_json_with_meta`.

Structured outputs are validated with the same rules (missing `analysis`/`suitability`, numeric score, verdict, `required_skills` list; resume summary/bullets/keywords fields; match explanation ≤500 chars, ≤5 string concerns, ≤3 label/value evidence entries). Schema validation failure triggers the same fallback path to deterministic output.

### Fallback, retries, rate limits, and budgets

- **Deterministic fallbacks:** rule-based job analysis, resume suggestions, and match explanation when providers are unconfigured or unavailable, with the legacy warning/note text formats. `ai_used`, `analysis_mode`, `model_used` (`deterministic_v3`), `provider_used` (`rule_based`), confidence, and score breakdown are preserved.
- **Provider fallback:** tries routes in order, skips unconfigured/blocked/quota-exhausted providers, verifies OpenRouter models against the live catalog (cached by base URL/TTL), rejects paid models, and records `fallback_count` when a failed provider has another configured candidate later in the route.
- **Retries:** total attempts = `AI_MAX_RETRIES` (legacy semantics), retry only transient errors (408/409/425/429/500/502/503/504, timeouts, network errors, invalid/empty model JSON), exponential backoff `delay * 2^attempt`, bounded by the overall `AI_TOTAL_BUDGET_SECONDS` deadline. Final messages use legacy wording (`<label> failed after N attempt(s): ...`, budget messages).
- **Rate limits / circuit breaker:** HTTP 429 sets `rate_limited_until` (60 s); consecutive failures open the circuit for `AI_CIRCUIT_COOLDOWN_SECONDS`; blocked providers are skipped with `rate-limit cooldown active` / `circuit breaker open`. MERN preserves the HTTP status code through retry exhaustion so 429 cooldown is reliably recorded (legacy retry wrapper dropped it).
- **Budgets/counters:** atomic up-front reservation for global daily request limit, provider daily limit (OpenRouter has its own `AI_OPENROUTER_DAILY_REQUEST_LIMIT`, default 50), and model-level counters; success adds prompt/completion/total tokens across global, provider, and model rows; failures add failed/rate-limited/fallback counts. MERN also enforces `AI_DAILY_TOKEN_LIMIT` before reserving (the setting existed in legacy config; legacy did not check it).
- **Cache:** SHA-256 cache key over task, system prompt, user prompt, routes, prompt version, and free-model snapshot; TTL entries; cached payloads are validator-checked; cache hits return `<model> (cached)`, increment hit count, record a `cache_hit` event, and do not add a new request reservation. In-flight duplicate requests share one execution promise (legacy single-flight).
- **Usage audit/status:** `AIUsageEvent` outcomes (`success`, `cache_hit`, `failure`, `rate_limit`, `fallback`, `policy`, `quota_exceeded`), provider state (`verified`, `last_success_*`, `last_error*`, circuit/rate-limit timestamps), and `/api/ai/status` provider map, local daily limits, usage summary, primary/fallback provider, recent errors, notes, prompt version, and free-model snapshot follow legacy shape.
- **Redaction:** configured provider keys, `AIza...`, `nvapi-...`, `sk-...`, and `Bearer ...` values are redacted; detail length capped like legacy.

## Regression tests: old vs new on identical inputs

- Generator: `mern/backend/scripts/generate-legacy-ai-fixtures.py` loads the actual legacy Python services with stubbed infrastructure-only dependencies and writes golden fixtures to `mern/backend/tests/fixtures/legacy-ai-parity.json`. It is an audit tool only; the MERN runtime never imports Python.
- Test suite: `mern/backend/tests/ai-parity.test.ts` compares the MERN implementation against those legacy goldens:
  - Policy constants, aliases, defaults, routes, override filtering, candidate and provider checks.
  - Deterministic `compute_match`, JD extraction, profile/job fingerprints, AI explanation merge and system prompt.
  - Job analysis: deterministic output, exact provider prompt (system + version + user), AI-normalized output, provider-failure fallback warning.
  - Resume assist: deterministic output, exact prompt, AI output, failure fallback warning.
  - Match explanation: not-configured output, exact prompt, merge result (scores unchanged), failure fallback note.
  - Provider adapters for all five providers: URL, headers, JSON body, response parsing/token accounting, and identical results; includes Gemini 429-then-success retry case with 2 requests.
  - Usage accounting, cache hit behaviour, 429 cooldown, and `fallback_count`.

Commands:

```bash
cd mern/backend
python scripts/generate-legacy-ai-fixtures.py   # optional: regenerate legacy goldens
npx tsc --noEmit && npx vitest run
```

Latest result: **40 backend tests passed** across 5 files, including **9 legacy-vs-MERN AI parity tests**.

### Ordering note

Legacy Python returns several skill/keyword arrays from `set` objects, so their order changes with Python hash randomization. The MERN implementation uses deterministic input/occurrence order. The regression suite normalizes only those known unordered lists (and matching summary phrases built from them) before comparing; scores, skills, evidence, prompts, and fallback text are otherwise compared exactly.

## Limitations / blockers

- **No live provider calls were executed** in this environment: no Gemini, OpenRouter, NVIDIA, Ollama, or LiteLLM credentials/service were available. Provider equivalence is verified with controlled HTTP mocks and legacy-generated golden request/response fixtures. A staged live smoke call for each configured provider remains a pre-cutover gate.
- **NVIDIA live free-tier access** was already flagged in legacy comments as unverified/prototyping-only; it remains disabled by default and requires explicit operator confirmation. This is a legacy limitation, not a migration blocker.
- **Prompt output variance:** real model responses are probabilistic; parity tests verify prompts, routing, validation, merging, and fallback behaviour, not identical LLM prose.
- No AI functionality was removed or simplified. If a future change cannot preserve a legacy behaviour, record it here as a blocker instead of dropping it.
