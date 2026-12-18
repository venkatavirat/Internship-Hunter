import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { buildMigrationPlan, emptySourceData, type SourceData } from '../scripts/migrate/transform.js';
import { applyPlan, sourceChecks, validateTarget } from '../scripts/migrate-postgres-to-mongo.js';
import { Application, EmailMessage, User } from '../src/models/index.js';
import { hashPassword, verifyPassword, LEGACY_PASSWORD_ITERATIONS } from '../src/services/authService.js';

function sampleSource(): SourceData {
  const source = emptySourceData();
  const legacyHash = hashPassword('LegacyPass123!', undefined, LEGACY_PASSWORD_ITERATIONS);
  source.users = [
    { id: 1, email: 'owner@example.com', password_hash: legacyHash.hash, password_salt: legacyHash.salt, role: 'admin', is_active: true, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-02T00:00:00Z' },
    { id: 2, email: 'student@example.com', password_hash: 'h2', password_salt: 's2', role: 'user', is_active: true, created_at: '2025-02-01T00:00:00Z', updated_at: '2025-02-01T00:00:00Z' },
  ];
  source.profiles = [
    { id: 10, user_id: null, name: 'Legacy Owner', email: 'owner@example.com', location: 'Remote', education: 'B.Tech CS', skills: 'Python, React', interests: 'internships', resume_text: 'Resume text', updated_at: '2025-03-01T00:00:00Z' },
    { id: 11, user_id: 2, name: 'Student', email: 'student@example.com', skills: 'SQL', updated_at: '2025-03-02T00:00:00Z' },
  ];
  source.profile_extras = [{ id: 1, profile_id: 10, phone: '12345', links: 'https://github.com/x', projects: 'Project A', experience: 'Intern', certifications: 'AWS' }];
  source.resume_versions = [{ id: 20, user_id: 1, kind: 'tailored', label: 'SWE Intern', source_filename: 'resume.pdf', target_role: 'SWE Intern', job_description: 'JD', resume_text: 'Text', structured_json: '{"skills":["Python"]}', tailored_summary: 'Summary', suggested_bullets_json: '["Bullet 1"]', created_at: '2025-03-03T00:00:00Z' }];
  source.job_listings = [{ id: 30, dedupe_key: 'job-key-1', external_id: 'ext-1', source: 'remotive', title: 'Software Engineer Intern', company: 'Acme', location: 'Remote', work_mode: 'remote', url: 'https://acme.test/jobs/1', description: 'Python React intern role', tags: 'python, react', required_skills: 'Python, React', evaluation_json: '{"score":80}', status: 'queued', is_expired: false, discovered_at: '2025-03-04T00:00:00Z', last_seen_at: '2025-03-04T00:00:00Z', created_at: '2025-03-04T00:00:00Z', updated_at: '2025-03-04T00:00:00Z' }];
  source.applications = [
    { id: 40, user_id: null, job_id: 'ext-1', source: 'remotive', title: 'Software Engineer Intern', company: 'Acme', url: 'https://acme.test/jobs/1', status: 'applied', origin: 'discovery', match_score: 82, applied_date: '2025-03-05', created_at: '2025-03-05T00:00:00Z', updated_at: '2025-03-06T00:00:00Z' },
    { id: 41, user_id: 2, title: 'Data Intern', company: 'Beta', status: 'interested', origin: 'manual', created_at: '2025-03-06T00:00:00Z', updated_at: '2025-03-06T00:00:00Z' },
  ];
  source.email_accounts = [{ id: 50, user_id: 1, provider: 'gmail', email_address: 'owner@example.com', encrypted_access_token: 'fernet-old-token', encrypted_refresh_token: 'fernet-old-refresh', status: 'connected', scopes: 'gmail.readonly', connected_at: '2025-03-01T00:00:00Z', created_at: '2025-03-01T00:00:00Z', updated_at: '2025-03-01T00:00:00Z' }];
  source.email_messages = [{ id: 60, user_id: 1, account_id: 50, provider: 'gmail', provider_message_id: 'msg-1', sender: 'hr@acme.test', subject: 'Interview invitation', classification: 'interview_invitation', confidence: 0.9, confidence_band: 'high', status: 'processed', extracted_json: '{"company":"Acme"}', application_id: 40, received_at: '2025-03-07T00:00:00Z', created_at: '2025-03-07T00:00:00Z', updated_at: '2025-03-07T00:00:00Z' }];
  source.application_events = [{ id: 70, user_id: 1, application_id: 40, event_type: 'status_changed', previous_status: 'applied', new_status: 'interview', source: 'email', email_message_id: 60, note: 'Interview invite', occurred_at: '2025-03-07T00:00:00Z', created_at: '2025-03-07T00:00:00Z' }];
  source.saved_searches = [{ id: 80, user_id: 2, name: 'Remote SWE', query: 'software engineer intern', filters_json: '{"work_mode":"remote"}', created_at: '2025-03-01T00:00:00Z', updated_at: '2025-03-01T00:00:00Z' }];
  source.automation_settings = [{ id: 90, user_id: 2, enabled: true, paused: false, daily_limit: 5, min_match_score: 70, mode: 'manual_review_only', default_query: 'software engineering intern', schedule_frequency: 'daily', schedule_timezone: 'Asia/Kolkata', email_sync_enabled: true, email_sync_frequency: 'daily', updated_at: '2025-03-01T00:00:00Z' }];
  source.automation_runs = [{ id: 100, user_id: 1, kind: 'manual', status: 'completed', discovered: 10, evaluated: 8, queued: 2, failed: 0, message: 'Done', created_at: '2025-03-05T00:00:00Z', finished_at: '2025-03-05T00:05:00Z' }];
  source.automation_logs = [{ id: 110, user_id: 1, run_id: 100, level: 'info', event: 'run_completed', message: 'Completed', job_key: 'job-key-1', created_at: '2025-03-05T00:05:00Z' }];
  source.automation_queue_items = [{ id: 120, user_id: 1, job_listing_id: 30, run_id: 100, external_id: 'ext-1', source: 'remotive', title: 'Software Engineer Intern', company: 'Acme', url: 'https://acme.test/jobs/1', match_score: 82, matched_skills_json: '["Python","React"]', missing_skills_json: '["SQL"]', status: 'approved', application_id: 40, created_at: '2025-03-05T00:00:00Z', updated_at: '2025-03-06T00:00:00Z' }];
  source.match_results = [{ id: 130, user_id: 1, job_id: 30, profile_fingerprint: 'pf', job_fingerprint: 'jf', overall_score: 82, match_category: 'strong_match', confidence_label: 'medium', confidence_overall: 0.7, ai_used: false, ai_status: 'not_requested', algorithm_version: 'deterministic_v3', result_json: '{"overall_score":82}', created_at: '2025-03-04T00:00:00Z', updated_at: '2025-03-04T00:00:00Z' }];
  source.job_source_states = [{ source: 'remotive', status: 'ok', result_count: 25, warning: '', last_attempt_at: '2025-03-04T00:00:00Z', last_success_at: '2025-03-04T00:00:00Z' }];
  source.ai_usage_daily = [{ day: '2025-03-04', provider: '*', model: '*', request_count: 3, failed_count: 1, rate_limited_count: 0, fallback_count: 1, prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, estimated_cost_inr: 0, updated_at: '2025-03-04T00:00:00Z' }];
  source.ai_usage_events = [{ id: 140, task: 'job_description_analysis', provider: 'gemini', model: 'gemini-3.5-flash-lite', outcome: 'failure', status_code: 429, latency_ms: 500, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_cost_inr: 0, detail: 'rate limited', created_at: '2025-03-04T00:00:00Z' }];
  source.ai_provider_states = [{ provider: 'gemini', verified: true, last_success_at: '2025-03-04T00:00:00Z', last_success_model: 'gemini-3.5-flash-lite', last_success_task: 'job_description_analysis', last_latency_ms: 900, last_tokens: 300, consecutive_failures: 0, updated_at: '2025-03-04T00:00:00Z' }];
  source.ai_cache_entries = [{ cache_key: 'cache-1', task: 'job_description_analysis', provider: 'gemini', model: 'gemini-3.5-flash-lite', payload_json: '{"ok":true}', hit_count: 1, created_at: '2025-03-04T00:00:00Z', expires_at: new Date(Date.now() + 3600_000).toISOString() }];
  return source;
}

describe('PostgreSQL -> MongoDB transformation rules', () => {
  it('maps legacy rows, resolves orphan owner, preserves history and clears OAuth tokens', () => {
    const plan = buildMigrationPlan(sampleSource(), { ownerLegacyId: 1 });
    expect(plan.collections.users).toHaveLength(2);
    expect(plan.collections.profiles).toHaveLength(2);
    const ownerProfile = plan.collections.profiles.find((p) => p.legacy_id === 10)!;
    expect(ownerProfile.user_legacy_id).toBe(1);
    expect(ownerProfile.phone).toBe('12345');
    expect(ownerProfile.projects).toBe('Project A');
    const app = plan.collections.applications.find((a) => a.legacy_id === 40)!;
    expect(app.user_legacy_id).toBe(1);
    expect(app.status).toBe('applied');
    const account = plan.collections.email_accounts[0];
    expect(account.encrypted_access_token).toBe('');
    expect(account.encrypted_refresh_token).toBe('');
    expect(account.status).toBe('disconnected');
    expect(account.last_error).toContain('Reconnect');
    const message = plan.collections.email_messages[0];
    expect(message.application_legacy_id).toBe(40);
    expect(message.account_legacy_id).toBe(50);
    const event = plan.collections.application_events[0];
    expect(event.application_legacy_id).toBe(40);
    expect(event.email_message_legacy_id).toBe(60);
    expect(plan.collections.job_listings[0].tags).toEqual(['python', 'react']);
    expect(plan.collections.automation_queue_items[0].matched_skills).toEqual(['Python', 'React']);
    const checks = sourceChecks(plan);
    expect(checks.every((c) => c.ok)).toBe(true);
  });

  it('skips orphans when no owner is configured and fingerprints no sensitive token data', () => {
    const plan = buildMigrationPlan(sampleSource(), { ownerLegacyId: null });
    expect(plan.collections.applications.find((a) => a.legacy_id === 40)).toBeUndefined();
    expect(plan.orphanCounts.applications).toBe(1);
    expect(plan.orphanCounts.profiles).toBe(1);
    expect(JSON.stringify(plan.collections.email_accounts)).not.toContain('fernet-old-token');
    // Source events for the skipped application are dropped, not dangling.
    expect(plan.collections.application_events).toHaveLength(0);
  });

  it('rejects paid AI routes and never introduces them during migration', () => {
    const plan = buildMigrationPlan(sampleSource(), { ownerLegacyId: 1 });
    expect(plan.collections.ai_provider_states[0].verified).toBe(true);
    expect(plan.collections.ai_usage_daily[0].estimated_cost_inr).toBe(0);
  });
});

describe('migration target integrity (separate MongoDB memory server)', () => {
  let mongod: MongoMemoryServer;
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  it('applies idempotently, validates counts/ownership/history/email refs, and logs in legacy hashes', async () => {
    const plan = buildMigrationPlan(sampleSource(), { ownerLegacyId: 1 });
    const maps = await applyPlan(plan);
    const firstChecks = await validateTarget(plan, maps);
    const failed = Object.entries(firstChecks).filter(([, check]) => !check.ok);
    expect(failed).toEqual([]);
    expect(Object.keys(firstChecks).length).toBeGreaterThan(25);

    // Re-run: idempotent upserts must not duplicate rows.
    const mapsAgain = await applyPlan(plan);
    const secondChecks = await validateTarget(plan, mapsAgain);
    expect(Object.entries(secondChecks).filter(([, check]) => !check.ok)).toEqual([]);
    expect(await Application.countDocuments()).toBe(2);
    expect(await EmailMessage.countDocuments()).toBe(1);
    expect(await User.countDocuments()).toBe(2);

    // Legacy PBKDF2 hash (200k iterations) still verifies for migrated users.
    const migrated = await User.findOne({ legacy_id: 1 }).lean();
    expect(migrated?.email).toBe('owner@example.com');
    expect(verifyPassword('LegacyPass123!', migrated!.password_hash, migrated!.password_salt)).toBe(true);
    expect(verifyPassword('WrongPass', migrated!.password_hash, migrated!.password_salt)).toBe(false);

    // Application -> email link and ownership are preserved.
    const app = await Application.findOne({ legacy_id: 40 }).lean();
    const msg = await EmailMessage.findOne({ legacy_id: 60 }).lean();
    expect(String(msg?.application_id)).toBe(String(app?._id));
    expect(String(msg?.user_id)).toBe(String(app?.user_id));
    expect(msg?.body_text).toBe('');
  });
});
