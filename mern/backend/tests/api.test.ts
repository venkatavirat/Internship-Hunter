import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Express } from 'express';
import type TestAgent from 'supertest/lib/agent.js';
import { createApp } from '../src/app.js';
import {
  Application, ApplicationEvent, EmailAccount, EmailMessage, AutomationQueueItem, AutomationSettings, Profile, RateLimitBucket, JobListing, User,
} from '../src/models/index.js';

let mongod: MongoMemoryServer;
let app: Express;

const CSRF_HEADER = 'x-csrf-token';
const CSRF_COOKIE = 'ih_mern_csrf';

function getCsrf(res: request.Response): string {
  const raw = (res.headers['set-cookie'] as unknown as string[]) || [];
  const cookie = raw.find((c) => c.startsWith(`${CSRF_COOKIE}=`));
  if (!cookie) throw new Error('CSRF cookie missing');
  return decodeURIComponent(cookie.split(';')[0].slice(CSRF_COOKIE.length + 1));
}

async function registerUser(email: string, password = 'Password123!') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/register').send({ email, password });
  expect(res.status).toBe(200);
  return { agent, csrf: getCsrf(res), user: res.body.user as { id: string; email: string } };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = createApp();
});

afterEach(async () => {
  const collections = await mongoose.connection.db!.collections();
  for (const c of collections) await c.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe('health and authentication', () => {
  it('health is public and reports database', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.database_connected).toBe(true);
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
  });

  it('registers, sets secure cookie attributes, reads /auth/me, logs out', async () => {
    const { agent, csrf, user } = await registerUser('alice@example.com');
    expect(user.email).toBe('alice@example.com');
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('alice@example.com');
    expect(JSON.stringify(me.body)).not.toContain('password_hash');
    const logout = await agent.post('/api/auth/logout').set(CSRF_HEADER, csrf);
    expect(logout.status).toBe(200);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('rejects duplicate registration, wrong password, and validates input', async () => {
    await registerUser('bob@example.com');
    expect((await request(app).post('/api/auth/register').send({ email: 'BOB@example.com', password: 'Password123!' })).status).toBe(409);
    expect((await request(app).post('/api/auth/register').send({ email: 'not-an-email', password: 'Password123!' })).status).toBe(422);
    expect((await request(app).post('/api/auth/register').send({ email: 'c@example.com', password: 'short' })).status).toBe(422);
    expect((await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'WrongPass1!' })).status).toBe(401);
    const login = await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'Password123!' });
    expect(login.status).toBe(200);
    const setCookie = ((login.headers['set-cookie'] as unknown as string[]) || []).find((c) => c.startsWith('ih_mern_session='));
    expect(setCookie).toBeTruthy();
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
  });

  it('rate limits repeated failed logins', async () => {
    await registerUser('ratelimit@example.com');
    for (let i = 0; i < 4; i += 1) {
      const res = await request(app).post('/api/auth/login').send({ email: 'ratelimit@example.com', password: 'NopeNope1!' });
      expect(res.status).toBe(401);
    }
    const locked = await request(app).post('/api/auth/login').send({ email: 'ratelimit@example.com', password: 'Password123!' });
    expect(locked.status).toBe(429);
    expect(locked.headers['retry-after']).toBeTruthy();
    expect(await RateLimitBucket.countDocuments()).toBeGreaterThan(0);
  });

  it('requires auth and CSRF for protected mutations', async () => {
    expect((await request(app).get('/api/applications')).status).toBe(401);
    expect((await request(app).get('/api/automation/status')).status).toBe(401);
    expect((await request(app).get('/api/emails/overview')).status).toBe(401);
    expect((await request(app).post('/api/applications').send({ title: 'x' })).status).toBe(401);
    const { agent } = await registerUser('csrf@example.com');
    const missing = await agent.post('/api/applications').send({ title: 'No CSRF' });
    expect(missing.status).toBe(403);
    const wrong = await agent.post('/api/applications').set(CSRF_HEADER, 'wrong-token').send({ title: 'Bad CSRF' });
    expect(wrong.status).toBe(403);
  });
});

describe('application tracker and isolation', () => {
  it('supports CRUD, duplicate URL backfill, status history, stats and isolation', async () => {
    const a = await registerUser('owner@example.com');
    const b = await registerUser('other@example.com');

    const created = await a.agent.post('/api/applications').set(CSRF_HEADER, a.csrf).send({
      title: 'Software Engineer Intern', company: 'Acme', url: 'https://acme.test/jobs/1?utm_source=x', status: 'interested', location: 'Remote',
    });
    expect(created.status).toBe(200);
    const appId = created.body.id as string;

    const dup = await a.agent.post('/api/applications').set(CSRF_HEADER, a.csrf).send({
      title: 'Software Engineer Intern', company: 'Acme', url: 'https://acme.test/jobs/1', notes: 'Referred by friend',
    });
    expect(dup.status).toBe(200);
    expect(dup.body.id).toBe(appId);
    expect(dup.body.duplicate_existing).toBe(true);
    expect(dup.body.notes).toBe('Referred by friend');
    expect(await Application.countDocuments()).toBe(1);

    const patched = await a.agent.patch(`/api/applications/${appId}`).set(CSRF_HEADER, a.csrf).send({ status: 'applied', follow_up_date: '2026-01-15', next_action: 'Check portal' });
    expect(patched.status).toBe(200);
    expect(patched.body.status).toBe('applied');
    expect(patched.body.applied_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const history = await a.agent.get(`/api/applications/${appId}/history`);
    expect(history.body.length).toBe(2);
    expect(history.body[1].previous_status).toBe('interested');
    expect(history.body[1].new_status).toBe('applied');

    const detail = await a.agent.get(`/api/applications/${appId}`);
    expect(detail.body.history.length).toBe(2);
    const stats = await a.agent.get('/api/applications/stats');
    expect(stats.body.total).toBe(1);

    const list = await a.agent.get('/api/applications?q=acme&sort=match_desc');
    expect(list.body.length).toBe(1);

    // Invalid date validation
    const badDate = await a.agent.patch(`/api/applications/${appId}`).set(CSRF_HEADER, a.csrf).send({ deadline_date: '2025-02-30' });
    expect(badDate.status).toBe(422);

    // User isolation
    expect((await b.agent.get('/api/applications')).body).toEqual([]);
    expect((await b.agent.get(`/api/applications/${appId}`)).status).toBe(404);
    expect((await b.agent.patch(`/api/applications/${appId}`).set(CSRF_HEADER, b.csrf).send({ status: 'rejected' })).status).toBe(404);
    expect((await b.agent.delete(`/api/applications/${appId}`).set(CSRF_HEADER, b.csrf)).status).toBe(404);
    expect((await b.agent.get(`/api/applications/${appId}/history`)).status).toBe(404);

    // Delete unlinks email messages and removes events
    await EmailMessage.create({ user_id: a.user.id, provider: 'gmail', account_id: new mongoose.Types.ObjectId(), provider_message_id: 'm-1', subject: 'Interview', sender: 'hr@acme.test', application_id: appId, status: 'processed', classification: 'interview' });
    const deleted = await a.agent.delete(`/api/applications/${appId}`).set(CSRF_HEADER, a.csrf);
    expect(deleted.status).toBe(200);
    expect(await Application.countDocuments()).toBe(0);
    expect(await ApplicationEvent.countDocuments()).toBe(0);
    const message = await EmailMessage.findOne({ provider_message_id: 'm-1' }).lean();
    expect(message?.application_id).toBeNull();
  });

  it('imports CSV with dry run preview, validation, duplicate detection and commit', async () => {
    const u = await registerUser('csv@example.com');
    const csv = [
      'title,company,location,url,status,notes',
      'Data Analyst Intern,Beta,Remote,https://beta.test/jobs/1,interested,First',
      ',Broken,,notaurl,bogus,',
      'Data Analyst Intern,Beta,Remote,https://beta.test/jobs/1,interested,Dup',
    ].join('\n');
    const preview = await u.agent.post('/api/applications/import?dry_run=true').set(CSRF_HEADER, u.csrf).attach('file', Buffer.from(csv), 'apps.csv');
    expect(preview.status).toBe(200);
    expect(preview.body.dry_run).toBe(true);
    expect(preview.body.valid_count).toBe(1);
    expect(preview.body.duplicate_count).toBe(1);
    expect(preview.body.error_count).toBe(1);
    expect(preview.body.imported_count).toBe(0);
    expect(await Application.countDocuments()).toBe(0);

    const commit = await u.agent.post('/api/applications/import?dry_run=false').set(CSRF_HEADER, u.csrf).attach('file', Buffer.from(csv), 'apps.csv');
    expect(commit.status).toBe(200);
    expect(commit.body.imported_count).toBe(1);
    expect(await Application.countDocuments({ user_id: u.user.id })).toBe(1);

    const again = await u.agent.post('/api/applications/import?dry_run=false').set(CSRF_HEADER, u.csrf).attach('file', Buffer.from(csv), 'apps.csv');
    expect(again.body.imported_count).toBe(0);
    expect(again.body.duplicate_count).toBe(2);
    expect(await Application.countDocuments()).toBe(1);
  });
});

describe('automation and review queue', () => {
  it('updates settings with timezone validation, pauses/resumes/stops, and handles queue items', async () => {
    const u = await registerUser('auto@example.com');
    const invalidTz = await u.agent.put('/api/automation/settings').set(CSRF_HEADER, u.csrf).send({ enabled: true, schedule_timezone: 'Not/AZone' });
    expect(invalidTz.status).toBe(422);
    const valid = await u.agent.put('/api/automation/settings').set(CSRF_HEADER, u.csrf).send({ enabled: true, schedule_timezone: 'Asia/Kolkata', daily_limit: 3, min_match_score: 65 });
    expect(valid.status).toBe(200);
    expect(valid.body.schedule_timezone).toBe('Asia/Kolkata');
    expect(valid.body.daily_limit).toBe(3);

    const paused = await u.agent.post('/api/automation/pause').set(CSRF_HEADER, u.csrf);
    expect(paused.body.paused).toBe(true);
    const resumed = await u.agent.post('/api/automation/resume').set(CSRF_HEADER, u.csrf);
    expect(resumed.body.paused).toBe(false);
    const stopped = await u.agent.post('/api/automation/stop').set(CSRF_HEADER, u.csrf);
    expect(stopped.body.emergency_stop).toBe(true);
    expect(stopped.body.enabled).toBe(false);

    const item = await AutomationQueueItem.create({
      user_id: u.user.id, source: 'remotive', external_id: 'ext-1', title: 'Backend Intern', company: 'Gamma',
      location: 'Remote', url: 'https://gamma.test/jobs/1', description: 'Node.js intern', match_score: 88, status: 'pending',
    });
    const status = await u.agent.get('/api/automation/status');
    expect(status.body.queue_size).toBe(1);
    expect(status.body.review_queue.length).toBe(1);

    const approved = await u.agent.post(`/api/automation/queue/${item._id}/approve`).set(CSRF_HEADER, u.csrf).send({ target_status: 'applied', notes: 'Looks great' });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('approved');
    expect(approved.body.application_id).toBeTruthy();
    const trackedApp = await Application.findById(approved.body.application_id).lean();
    expect(trackedApp?.status).toBe('applied');
    expect(trackedApp?.origin).toBe('automation');

    // Cross-user isolation of queue actions
    const other = await registerUser('auto2@example.com');
    const second = await AutomationQueueItem.create({ user_id: u.user.id, title: 'Second', company: 'Delta', status: 'pending' });
    expect((await other.agent.post(`/api/automation/queue/${second._id}/dismiss`).set(CSRF_HEADER, other.csrf)).status).toBe(404);
    const dismissed = await u.agent.post(`/api/automation/queue/${second._id}/dismiss`).set(CSRF_HEADER, u.csrf);
    expect(dismissed.body.status).toBe('dismissed');
  });

  it('requires scheduler secret or session for /automation/run and rejects missing secret', async () => {
    expect((await request(app).post('/api/automation/run').send({})).status).toBe(401);
    expect((await request(app).post('/api/automation/run').set('x-automation-secret', 'wrong').send({})).status).toBe(401);
    // Scheduled run with no enabled users must not hit external job APIs and returns an empty summary.
    const res = await request(app).post('/api/automation/run').set('x-automation-secret', 'test-automation-secret').send({});
    expect(res.status).toBe(200);
    expect(res.body.runs.length).toBe(1);
    expect(res.body.run.status).toBe('skipped');
  });
});

describe('email integration endpoints (mocked/no provider credentials)', () => {
  it('reports provider status without leaking secrets and rejects unconfigured connect', async () => {
    const u = await registerUser('mail@example.com');
    const status = await u.agent.get('/api/emails/status');
    expect(status.status).toBe(200);
    expect(status.body.token_encryption_configured).toBe(true);
    const gmailInfo = (status.body.providers as Array<Record<string, any>>).find((p) => p.provider === 'gmail');
    expect(gmailInfo?.configured).toBe(false);
    expect(JSON.stringify(status.body)).not.toContain('0123456789abcdef');
    const connect = await u.agent.post('/api/emails/connect/gmail').set(CSRF_HEADER, u.csrf);
    expect(connect.status).toBe(400);
    const invalidCallback = await request(app).get('/api/emails/oauth/gmail/callback?state=bad&code=abc');
    expect(invalidCallback.status).toBe(302);
    expect(invalidCallback.headers.location).toContain('email_error=');
  });

  it('returns overview shape, updates sync settings, handles scheduled sync with secret, and resolves message actions', async () => {
    const u = await registerUser('mail2@example.com');
    const overview = await u.agent.get('/api/emails/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.counts.accounts).toBe(0);
    expect(Array.isArray(overview.body.review_queue)).toBe(true);

    const settings = await u.agent.put('/api/emails/settings').set(CSRF_HEADER, u.csrf).send({ enabled: true, frequency: 'daily' });
    expect(settings.status).toBe(200);
    expect(settings.body.email_sync_enabled).toBe(true);
    expect((await AutomationSettings.findOne({ user_id: u.user.id }).lean())?.email_sync_enabled).toBe(true);

    const scheduled = await request(app).post('/api/emails/sync-scheduled').set('x-automation-secret', 'test-automation-secret').send({});
    expect(scheduled.status).toBe(200);
    expect(scheduled.body.kind).toBe('scheduled');
    expect(scheduled.body.count).toBe(0);
    expect((await request(app).post('/api/emails/sync-scheduled').send({})).status).toBe(401);

    const msg = await EmailMessage.create({
      user_id: u.user.id, provider: 'gmail', account_id: new mongoose.Types.ObjectId(), provider_message_id: 'msg-100',
      sender: 'recruiter@acme.test', sender_name: 'Recruiter', subject: 'Interview invitation for Software Engineer Intern',
      snippet: 'We would like to schedule an interview.', body_text: 'We would like to schedule a phone interview for the Software Engineer Intern role at Acme.',
      classification: 'interview', confidence_band: 'high', status: 'needs_review',
      received_at: new Date(), extracted: { company: 'Acme', role: 'Software Engineer Intern', platform: 'direct' },
    });
    const action = await u.agent.post(`/api/emails/messages/${msg._id}/action`).set(CSRF_HEADER, u.csrf).send({ action: 'accept', apply_status: true });
    expect(action.status).toBe(200);
    expect(action.body.status).toBe('processed');
    expect(action.body.application_id).toBeTruthy();
    const tracked = await Application.findById(action.body.application_id).lean();
    expect(tracked?.title).toBeTruthy();
    expect(tracked?.source).toBeTruthy();
    expect(tracked?.user_id?.toString()).toBe(u.user.id);

    const other = await registerUser('mail3@example.com');
    expect((await other.agent.post(`/api/emails/messages/${msg._id}/action`).set(CSRF_HEADER, other.csrf).send({ action: 'dismiss' })).status).toBe(404);
    expect((await other.agent.get('/api/emails/messages')).body).toEqual([]);
  });
});

describe('profile and jobs endpoints', () => {
  it('gets/updates profile and rejects unauthenticated access', async () => {
    const u = await registerUser('profile@example.com');
    const profile = await u.agent.get('/api/profile');
    expect(profile.status).toBe(200);
    expect(profile.body.name).toBe('');
    const updated = await u.agent.put('/api/profile').set(CSRF_HEADER, u.csrf).send({
      name: 'Test User', skills: 'Python, React', interests: 'software engineering internship, remote',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.skills).toBe('Python, React');
    expect(updated.body.name).toBe('Test User');
    expect(await Profile.countDocuments({ user_id: u.user.id })).toBe(1);
    expect((await request(app).get('/api/profile')).status).toBe(401);
  });

  it('serves job search with discovery disabled without external calls and supports matching endpoint', async () => {
    const u = await registerUser('jobs@example.com');
    const prof = await u.agent.put('/api/profile').set(CSRF_HEADER, u.csrf).send({ name: 'Test', skills: 'Python, React', interests: 'software engineer intern, remote', projects: 'React dashboard', experience: 'Built APIs', education: 'B.Tech CS' });
    expect(prof.status).toBe(200);
    const search = await u.agent.get('/api/jobs/search?discover=false&q=engineer');
    expect(search.status).toBe(200);
    expect(search.body.results).toEqual([]);
    expect(search.body.total).toBe(0);

    const analyzed = await u.agent.post('/api/analyze').set(CSRF_HEADER, u.csrf).send({
      job_description: ['Software Engineer Intern at Acme.', 'Requirements:', '- Python', '- React', '- SQL', 'Location: Remote'].join(String.fromCharCode(10)),
    });
    expect(analyzed.status).toBe(200);
    expect(analyzed.body.suitability?.score ?? analyzed.body.score).toBeGreaterThan(0);

    const seeded = await JobListing.create({
      dedupe_key: 'test-job-1', external_id: 'test-job-1', source: 'manual', title: 'Software Engineer Intern',
      company: 'Acme', location: 'Remote', work_mode: 'remote', url: 'https://acme.test/jobs/99',
      description: ['Requirements:', '- Python', '- React', '- SQL'].join(String.fromCharCode(10)), tags: ['python', 'react'],
    });
    const match = await u.agent.get(`/api/jobs/${seeded._id}/match?use_ai=false`);
    expect(match.status).toBe(200);
    expect(match.body.overall_score ?? match.body.match_score).toBeGreaterThan(0);
    expect(match.body.method).toBe('deterministic_v3');

    const listAfter = await u.agent.get('/api/jobs/search?discover=false&q=engineer');
    expect(listAfter.status).toBe(200);
    expect(listAfter.body.total).toBeGreaterThan(0);
  });
});

describe('resume workspace and saved searches', () => {
  it('extracts TXT resumes, saves and compares versions, previews, and isolates users', async () => {
    const u = await registerUser('resume@example.com');
    const extracted = await u.agent.post('/api/resume/extract').set(CSRF_HEADER, u.csrf).attach('file', Buffer.from('Jane Doe\nEmail: jane@example.com\nSkills: Python, React, SQL\nEducation: B.Tech Computer Science\nProjects: Built a React dashboard'), 'resume.txt');
    expect(extracted.status).toBe(200);
    expect(extracted.body.text).toContain('Jane Doe');
    expect(extracted.body.structured).toBeTruthy();

    const v1 = await u.agent.post('/api/resume/versions').set(CSRF_HEADER, u.csrf).send({ kind: 'master', label: 'Master resume', resume_text: 'Jane Doe\nSkills: Python, React', structured: { skills: ['Python', 'React'] } });
    expect(v1.status).toBe(200);
    const v2 = await u.agent.post('/api/resume/versions').set(CSRF_HEADER, u.csrf).send({ kind: 'tailored', label: 'Tailored SWE', resume_text: 'Jane Doe\nSkills: Python, React, SQL, TypeScript', tailored_summary: 'Focused on backend', suggested_bullets: ['Built APIs with Python'] });
    expect(v2.status).toBe(200);
    const list = await u.agent.get('/api/resume/versions');
    expect(list.body.length).toBe(2);
    const compare = await u.agent.get(`/api/resume/versions/compare?left_id=${v1.body.id}&right_id=${v2.body.id}`);
    expect(compare.status).toBe(200);
    expect(compare.body).toBeTruthy();
    const preview = await u.agent.post('/api/resume/preview').set(CSRF_HEADER, u.csrf).send({ target_role: 'Software Engineer Intern' });
    expect(preview.status).toBe(200);
    expect(preview.body.sections || preview.body).toBeTruthy();

    const other = await registerUser('resume2@example.com');
    expect((await other.agent.get('/api/resume/versions')).body).toEqual([]);
    expect((await other.agent.get(`/api/resume/versions/${v1.body.id}`)).status).toBe(404);
  });

  it('saves, updates and deletes per-user saved searches securely', async () => {
    const u = await registerUser('search@example.com');
    const created = await u.agent.post('/api/saved-searches').set(CSRF_HEADER, u.csrf).send({ name: 'Remote intern', query: 'software intern', filters: { work_mode: 'remote', sort: 'recent' } });
    expect(created.status).toBe(200);
    const list = await u.agent.get('/api/saved-searches');
    expect(list.body.length).toBe(1);
    expect(list.body[0].filters.work_mode).toBe('remote');
    const updated = await u.agent.put(`/api/saved-searches/${created.body.id}`).set(CSRF_HEADER, u.csrf).send({ name: 'Updated', query: 'data intern', filters: { sort: 'recent' } });
    expect(updated.status).toBe(200);
    const other = await registerUser('search2@example.com');
    expect((await other.agent.put(`/api/saved-searches/${created.body.id}`).set(CSRF_HEADER, other.csrf).send({ name: 'Hijack', query: 'x', filters: {} })).status).toBe(404);
    expect((await u.agent.delete(`/api/saved-searches/${created.body.id}`).set(CSRF_HEADER, u.csrf)).status).toBe(200);
    expect((await u.agent.get('/api/saved-searches')).body).toEqual([]);
  });
});
