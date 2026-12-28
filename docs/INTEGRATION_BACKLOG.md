# External Integration Backlog (Next Phase)

External provider connections and live API verification were intentionally excluded from the 2026-12-28 stabilization pass. Internal defects around the existing integration boundaries were fixed, but the items below remain for the next phase.

## AI providers

- **Gemini:** verify live credentials, free-tier model allowlist, structured JSON output, retry/budget behavior, and fallback ordering against the real API.
- **OpenRouter:** verify `:free` model catalog check, zero-price guarantee, rate-limit headers, and failure fallback.
- **NVIDIA NIM:** confirm free-tier eligibility before enabling; verify model allowlist and timeout handling live.
- **Ollama (local):** verify local endpoint connectivity and model selection in a machine that runs Ollama.
- **LiteLLM proxy:** verify proxy authentication, allowlisted free-model routing, and timeout behavior.
- **Cross-provider:** test circuit breaker, daily quota counters, and single-flight behavior with real concurrent traffic and live 429 responses.

## Job discovery sources

- **Remotive:** verify live search payload normalization, pagination, rate-limit responses, and outage handling.
- **Arbeitnow:** verify live payload fields, country/category inference, and expiry handling.
- **Jobicy:** verify live field mapping, pagination, and error payloads.
- **Cross-source:** verify deduplication and freshness status with real overlapping listings. No new providers were added in this phase.

## Email integrations

- **Gmail:** create/test OAuth client credentials, register callback URI, verify read-only scope consent, incremental sync cursor behavior, token refresh, and disconnect/revoke.
- **Outlook / Microsoft Graph:** create Entra app registration, add `Mail.Read`, `User.Read`, `offline_access`, register callback URI, and verify sync and token refresh.
- **Cross-provider:** verify duplicate message handling across accounts, classification accuracy on real application emails, and scheduled sync via GitHub Actions with real mailboxes.
- **Operational:** confirm `EMAIL_TOKEN_ENCRYPTION_KEY` rotation procedure and production callback origin (`OAUTH_REDIRECT_BASE`).

## Infrastructure

- **PostgreSQL:** run `init_db()` and the full backend test suite against a disposable PostgreSQL instance, including the `user_sessions.csrf_token` migration and concurrent startup.
- **Redis:** load-test shared rate limiting across multiple instances against a managed Redis endpoint. Local single-instance Redis behavior is verified; production cross-instance behavior is not.
- **Deployment:** re-verify production health and protected routes after the next deployment. No deployment was performed in this pass.
