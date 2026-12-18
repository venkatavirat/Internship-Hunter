/**
 * Pure PostgreSQL -> MongoDB transformation functions.
 * No database I/O happens here, so every rule is unit-testable and auditable.
 * References are kept as legacy numeric ids in the plan; the writer resolves
 * them to MongoDB ObjectIds after upserting users/listings/applications.
 */
export type Row = Record<string, any>;

export interface SourceData {
  users: Row[];
  profiles: Row[];
  profile_extras: Row[];
  resume_versions: Row[];
  applications: Row[];
  application_events: Row[];
  email_accounts: Row[];
  email_messages: Row[];
  email_sync_runs: Row[];
  job_listings: Row[];
  job_source_states: Row[];
  saved_searches: Row[];
  automation_settings: Row[];
  automation_runs: Row[];
  automation_logs: Row[];
  automation_queue_items: Row[];
  match_results: Row[];
  ai_usage_daily: Row[];
  ai_usage_events: Row[];
  ai_provider_states: Row[];
  ai_cache_entries: Row[];
}

export const SOURCE_TABLES: Array<keyof SourceData> = [
  'users', 'profiles', 'profile_extras', 'resume_versions', 'applications', 'application_events',
  'email_accounts', 'email_messages', 'email_sync_runs', 'job_listings', 'job_source_states',
  'saved_searches', 'automation_settings', 'automation_runs', 'automation_logs',
  'automation_queue_items', 'match_results', 'ai_usage_daily', 'ai_usage_events',
  'ai_provider_states', 'ai_cache_entries',
];

export interface MigrationContext {
  /** Legacy user id that owns pre-auth global rows (user_id IS NULL). */
  ownerLegacyId: number | null;
}

export interface MigrationPlan {
  collections: Record<string, Array<Record<string, any>>>;
  sourceCounts: Record<string, number>;
  planCounts: Record<string, number>;
  skipped: Record<string, number>;
  warnings: string[];
  orphanCounts: Record<string, number>;
  naturalKeys: Record<string, string[]>;
}

export function emptySourceData(): SourceData {
  return Object.fromEntries(SOURCE_TABLES.map((table) => [table, []])) as unknown as SourceData;
}

export function parseJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'object') return raw as T;
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function splitList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  return String(raw ?? '').split(/[\n,;]+/).map((v) => v.trim()).filter(Boolean);
}

export function toDate(value: unknown, fallback: Date | null = null): Date | null {
  if (value === null || value === undefined || value === '') return fallback;
  const date = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

export function toDateOrNow(value: unknown): Date {
  return toDate(value, new Date()) as Date;
}

function text(value: unknown): string { return value === null || value === undefined ? '' : String(value); }
function num(value: unknown, fallback = 0): number { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function bool(value: unknown): boolean { return value === true || value === 1 || value === '1' || value === 'true'; }
function idNum(value: unknown): number | null { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : null; }

export function buildMigrationPlan(source: SourceData, ctx: MigrationContext): MigrationPlan {
  const skipped: Record<string, number> = {};
  const warnings: string[] = [];
  const collections: Record<string, Array<Record<string, any>>> = {};
  const naturalKeys: Record<string, string[]> = {};
  const skip = (collection: string) => { skipped[collection] = (skipped[collection] ?? 0) + 1; };

  const resolveOwner = (legacyUserId: unknown): number | null => idNum(legacyUserId) ?? ctx.ownerLegacyId;

  // Users: de-duplicate by normalized email, keeping the oldest id.
  const seenEmails = new Set<string>();
  const users: Array<Record<string, any>> = [];
  const validUserIds = new Set<number>();
  for (const row of [...source.users].sort((a, b) => num(a.id) - num(b.id))) {
    const legacyId = idNum(row.id);
    const email = text(row.email).trim().toLowerCase();
    if (legacyId === null || !email) { skip('users'); warnings.push('Skipped user without id/email.'); continue; }
    if (seenEmails.has(email)) { skip('users'); warnings.push(`Duplicate user email skipped: ${email}`); continue; }
    seenEmails.add(email);
    validUserIds.add(legacyId);
    users.push({
      legacy_id: legacyId, email,
      password_hash: text(row.password_hash), password_salt: text(row.password_salt),
      role: row.role === 'admin' ? 'admin' : 'user', is_active: row.is_active === false ? false : true,
      last_login_at: toDate(row.last_login_at), created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.users = users;
  const ownerLegacyId = ctx.ownerLegacyId && validUserIds.has(ctx.ownerLegacyId) ? ctx.ownerLegacyId : null;
  const resolveUser = (legacyUserId: unknown): number | null => {
    const raw = idNum(legacyUserId) ?? ownerLegacyId;
    return raw !== null && validUserIds.has(raw) ? raw : null;
  };
  if (ctx.ownerLegacyId && !validUserIds.has(ctx.ownerLegacyId)) warnings.push(`Configured owner legacy user ${ctx.ownerLegacyId} does not exist; orphan rows will be skipped.`);

  // Profiles: merge profile_extras, one profile per resolved user (keep the latest updated row).
  const extrasByProfile = new Map<number, Row>();
  for (const extra of source.profile_extras) { const pid = idNum(extra.profile_id); if (pid !== null) extrasByProfile.set(pid, extra); }
  const profileCandidates = new Map<number, Row>();
  const orphanCounts: Record<string, number> = {};
  for (const row of source.profiles) {
    const legacyId = idNum(row.id);
    const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null) { skip('profiles'); continue; }
    if (userLegacyId === null) { skip('profiles'); orphanCounts.profiles = (orphanCounts.profiles ?? 0) + 1; warnings.push(`Orphan profile legacy_id=${legacyId} (no user) skipped; pass --owner-email to assign.`); continue; }
    const extra = extrasByProfile.get(legacyId) ?? {};
    const doc = {
      legacy_id: legacyId, user_legacy_id: userLegacyId,
      name: text(row.name).slice(0, 200), email: text(row.email).slice(0, 200), location: text(row.location).slice(0, 200),
      education: text(row.education), skills: text(row.skills), interests: text(row.interests), resume_text: text(row.resume_text),
      phone: text(extra.phone).slice(0, 100), links: text(extra.links), projects: text(extra.projects),
      experience: text(extra.experience), certifications: text(extra.certifications),
      created_at: toDateOrNow(row.updated_at), updated_at: toDateOrNow(row.updated_at),
    };
    const previous = profileCandidates.get(userLegacyId);
    if (previous) {
      skip('profiles');
      warnings.push(`User legacy_id=${userLegacyId} has multiple profiles; kept the most recently updated one.`);
      if (toDate(previous.updated_at)!.getTime() >= toDate(doc.updated_at)!.getTime()) continue;
    }
    profileCandidates.set(userLegacyId, doc);
  }
  collections.profiles = [...profileCandidates.values()];

  const resumeVersions: Array<Record<string, any>> = [];
  for (const row of source.resume_versions) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null || userLegacyId === null) { skip('resume_versions'); if (legacyId !== null) orphanCounts.resume_versions = (orphanCounts.resume_versions ?? 0) + 1; continue; }
    resumeVersions.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, kind: text(row.kind) || 'uploaded',
      label: text(row.label).slice(0, 300), source_filename: text(row.source_filename).slice(0, 300),
      target_role: text(row.target_role).slice(0, 200), job_description: text(row.job_description),
      resume_text: text(row.resume_text), structured: parseJson(row.structured_json, {} as Record<string, unknown>),
      tailored_summary: text(row.tailored_summary), suggested_bullets: parseJson<string[]>(row.suggested_bullets_json, []),
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.created_at),
    });
  }
  collections.resume_versions = resumeVersions;

  // Jobs: preserve unique dedupe_key; split CSV columns into arrays.
  const seenJobKeys = new Set<string>();
  const validJobIds = new Set<number>();
  const jobListings: Array<Record<string, any>> = [];
  for (const row of source.job_listings) {
    const legacyId = idNum(row.id);
    if (legacyId === null) { skip('job_listings'); continue; }
    const dedupeKey = (text(row.dedupe_key) || `legacy-${legacyId}`).slice(0, 300);
    if (seenJobKeys.has(dedupeKey)) { skip('job_listings'); warnings.push(`Duplicate job dedupe_key skipped: ${dedupeKey}`); continue; }
    seenJobKeys.add(dedupeKey); validJobIds.add(legacyId);
    const evaluation = parseJson<Record<string, unknown> | null>(row.evaluation_json, null);
    jobListings.push({
      legacy_id: legacyId, dedupe_key: dedupeKey, external_id: text(row.external_id).slice(0, 200),
      source: text(row.source).slice(0, 100), title: text(row.title).slice(0, 300), company: text(row.company).slice(0, 300),
      location: text(row.location).slice(0, 200), country: text(row.country).slice(0, 120),
      work_mode: text(row.work_mode) || 'unknown', url: text(row.url), application_url: text(row.application_url),
      description: text(row.description), tags: splitList(row.tags), required_skills: splitList(row.required_skills),
      preferred_skills: [], salary_text: text(row.salary_text).slice(0, 300), posted_at: text(row.posted_at).slice(0, 100),
      discovered_at: toDateOrNow(row.discovered_at), last_seen_at: toDateOrNow(row.last_seen_at),
      expires_at: toDate(row.expires_at), is_expired: bool(row.is_expired), job_type: text(row.job_type).slice(0, 100),
      category: text(row.category).slice(0, 100), status: text(row.status) || 'discovered',
      match_score: row.match_score === null || row.match_score === undefined ? null : num(row.match_score),
      eligibility: text(row.eligibility).slice(0, 50), evaluation,
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.job_listings = jobListings;

  const jobSourceStates = source.job_source_states.map((row) => ({
    source: text(row.source),
    last_attempt_at: toDate(row.last_attempt_at), last_success_at: toDate(row.last_success_at),
    status: text(row.status) || 'unknown', result_count: num(row.result_count),
    warning: text(row.warning).slice(0, 1000), created_at: new Date(), updated_at: new Date(),
  })).filter((row) => row.source);
  collections.job_source_states = jobSourceStates;
  naturalKeys.job_source_states = ['source'];

  // Applications
  const map: Record<string, Record<string, number>> = {};
  const validAppIds = new Set<number>();
  const applications: Array<Record<string, any>> = [];
  for (const row of source.applications) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null) { skip('applications'); continue; }
    if (userLegacyId === null) { skip('applications'); orphanCounts.applications = (orphanCounts.applications ?? 0) + 1; warnings.push(`Orphan application legacy_id=${legacyId} skipped; pass --owner-email to assign.`); continue; }
    validAppIds.add(legacyId);
    applications.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, job_id: text(row.job_id).slice(0, 200),
      source: text(row.source).slice(0, 100), title: text(row.title).slice(0, 300), company: text(row.company).slice(0, 300),
      location: text(row.location).slice(0, 200), url: text(row.url), status: text(row.status) || 'saved',
      notes: text(row.notes), origin: text(row.origin) || 'manual', job_description: text(row.job_description),
      match_score: row.match_score === null || row.match_score === undefined ? null : num(row.match_score),
      applied_date: text(row.applied_date), deadline_date: text(row.deadline_date), follow_up_date: text(row.follow_up_date),
      employment_type: text(row.employment_type), salary_text: text(row.salary_text), resume_used: text(row.resume_used),
      cover_letter: text(row.cover_letter), recruiter_name: text(row.recruiter_name), recruiter_email: text(row.recruiter_email),
      next_action: text(row.next_action), interview_date: text(row.interview_date), assessment_deadline: text(row.assessment_deadline),
      follow_up_done: bool(row.follow_up_done), created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.applications = applications;

  // Saved searches
  const savedSearches: Array<Record<string, any>> = [];
  for (const row of source.saved_searches) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null || userLegacyId === null) { if (legacyId !== null) orphanCounts.saved_searches = (orphanCounts.saved_searches ?? 0) + 1; skip('saved_searches'); continue; }
    savedSearches.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, name: text(row.name).slice(0, 200),
      query: text(row.query).slice(0, 200), filters: parseJson(row.filters_json, {} as Record<string, unknown>),
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.saved_searches = savedSearches;

  // Email accounts: tokens are intentionally cleared because Fernet tokens cannot be read by the AES-256-GCM MERN runtime. Users reconnect OAuth.
  const validAccountIds = new Set<number>();
  const accounts: Array<Record<string, any>> = [];
  const seenAccountKeys = new Set<string>();
  for (const row of source.email_accounts) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    const provider = text(row.provider).toLowerCase();
    if (legacyId === null || userLegacyId === null || !['gmail', 'outlook'].includes(provider)) {
      skip('email_accounts'); if (legacyId !== null) orphanCounts.email_accounts = (orphanCounts.email_accounts ?? 0) + 1; continue;
    }
    const key = `${userLegacyId}:${provider}:${text(row.email_address).toLowerCase()}`;
    if (seenAccountKeys.has(key)) { skip('email_accounts'); warnings.push(`Duplicate email account skipped: ${key}`); continue; }
    seenAccountKeys.add(key); validAccountIds.add(legacyId);
    accounts.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, provider, email_address: text(row.email_address).toLowerCase().slice(0, 320),
      encrypted_access_token: '', encrypted_refresh_token: '', token_expires_at: null,
      scopes: text(row.scopes), status: 'disconnected',
      connected_at: toDateOrNow(row.connected_at), last_sync_at: toDate(row.last_sync_at), last_attempt_at: toDate(row.last_attempt_at),
      last_error: 'Reconnect required after MERN migration: OAuth tokens are not migrated across encryption formats.',
      sync_cursor: text(row.sync_cursor), sync_cursor_type: text(row.sync_cursor_type),
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.email_accounts = accounts;
  validAccountIds.add(0); validAccountIds.delete(0);

  const validMessageIds = new Set<number>();
  const messages: Array<Record<string, any>> = [];
  const seenMessageKeys = new Set<string>();
  for (const row of source.email_messages) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id); const accountLegacyId = idNum(row.account_id);
    if (legacyId === null || userLegacyId === null || accountLegacyId === null || !validAccountIds.has(accountLegacyId)) {
      skip('email_messages'); orphanCounts.email_messages = (orphanCounts.email_messages ?? 0) + 1; continue;
    }
    const providerMessageId = text(row.provider_message_id);
    const msgKey = `${accountLegacyId}:${providerMessageId}`;
    if (seenMessageKeys.has(msgKey)) { skip('email_messages'); warnings.push(`Duplicate email message skipped: ${msgKey}`); continue; }
    seenMessageKeys.add(msgKey); validMessageIds.add(legacyId);
    messages.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, account_legacy_id: accountLegacyId,
      provider: text(row.provider), provider_message_id: providerMessageId.slice(0, 300),
      internet_message_id: text(row.internet_message_id).slice(0, 500), thread_id: text(row.thread_id).slice(0, 300),
      dedupe_hash: text(row.dedupe_hash), sender: text(row.sender).slice(0, 500),
      sender_name: text(row.sender_name).slice(0, 300), subject: text(row.subject).slice(0, 500),
      received_at: toDate(row.received_at), snippet: text(row.snippet), body_text: text(row.body_text),
      platform: text(row.platform).slice(0, 80), classification: text(row.classification) || 'unrelated',
      confidence: num(row.confidence), confidence_band: text(row.confidence_band) || 'low',
      status: text(row.status) || 'ignored', reason: text(row.reason),
      extracted: parseJson(row.extracted_json, {} as Record<string, unknown>),
      application_legacy_id: idNum(row.application_id) !== null && validAppIds.has(idNum(row.application_id) as number) ? idNum(row.application_id) : null,
      duplicate_of_legacy_id: idNum(row.duplicate_of_id),
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.email_messages = messages;
  // Only keep duplicate_of references that point at migrated messages.
  for (const message of messages) {
    if (message.duplicate_of_legacy_id !== null && !validMessageIds.has(message.duplicate_of_legacy_id)) message.duplicate_of_legacy_id = null;
  }

  const events: Array<Record<string, any>> = [];
  for (const row of source.application_events) {
    const legacyId = idNum(row.id); const appLegacyId = idNum(row.application_id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null || appLegacyId === null || !validAppIds.has(appLegacyId)) { skip('application_events'); continue; }
    const emailLegacyId = idNum(row.email_message_id);
    events.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, application_legacy_id: appLegacyId,
      event_type: text(row.event_type) || 'updated', previous_status: text(row.previous_status),
      new_status: text(row.new_status), source: text(row.source) || 'manual',
      email_message_legacy_id: emailLegacyId !== null && validMessageIds.has(emailLegacyId) ? emailLegacyId : null,
      note: text(row.note), occurred_at: toDateOrNow(row.occurred_at), created_at: toDateOrNow(row.created_at),
      updated_at: toDateOrNow(row.created_at),
    });
  }
  collections.application_events = events;

  const syncRuns: Array<Record<string, any>> = [];
  for (const row of source.email_sync_runs) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null || userLegacyId === null) { skip('email_sync_runs'); continue; }
    const accountLegacyId = idNum(row.account_id);
    syncRuns.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId,
      account_legacy_id: accountLegacyId !== null && validAccountIds.has(accountLegacyId) ? accountLegacyId : null,
      kind: text(row.kind) || 'manual', status: text(row.status) || 'running',
      fetched: num(row.fetched), processed: num(row.processed), created_apps: num(row.created_apps),
      updated_apps: num(row.updated_apps), review_items: num(row.review_items), duplicates: num(row.duplicates),
      ignored: num(row.ignored), failed: num(row.failed), message: text(row.message),
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.created_at), finished_at: toDate(row.finished_at),
    });
  }
  collections.email_sync_runs = syncRuns;

  // Automation settings: one per user (keep latest updated).
  const settingsByUser = new Map<number, Row>();
  for (const row of source.automation_settings) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null || userLegacyId === null) { skip('automation_settings'); continue; }
    const doc = {
      legacy_id: legacyId, user_legacy_id: userLegacyId, enabled: bool(row.enabled), paused: bool(row.paused),
      emergency_stop: bool(row.emergency_stop), daily_limit: Math.max(1, Math.min(100, num(row.daily_limit, 5))),
      min_match_score: Math.max(0, Math.min(100, num(row.min_match_score, 70))),
      allowed_locations: text(row.allowed_locations), allowed_roles: text(row.allowed_roles),
      excluded_companies: text(row.excluded_companies), mode: text(row.mode) === 'mock' ? 'mock' : 'manual_review_only',
      default_query: text(row.default_query).slice(0, 120) || 'software engineering intern',
      schedule_frequency: text(row.schedule_frequency) || 'daily', schedule_timezone: text(row.schedule_timezone) || 'UTC',
      email_sync_enabled: bool(row.email_sync_enabled), email_sync_frequency: text(row.email_sync_frequency) || 'every_6h',
      updated_at: toDateOrNow(row.updated_at), created_at: toDateOrNow(row.updated_at),
    };
    const previous = settingsByUser.get(userLegacyId);
    if (previous) {
      skip('automation_settings'); warnings.push(`User legacy_id=${userLegacyId} has multiple automation settings rows; kept latest.`);
      if (toDate(previous.updated_at)!.getTime() >= toDate(doc.updated_at)!.getTime()) continue;
    }
    settingsByUser.set(userLegacyId, doc);
  }
  collections.automation_settings = [...settingsByUser.values()];

  const runs: Array<Record<string, any>> = [];
  const validRunIds = new Set<number>();
  for (const row of source.automation_runs) {
    const legacyId = idNum(row.id);
    if (legacyId === null) { skip('automation_runs'); continue; }
    const userLegacyId = idNum(row.user_id) !== null && validUserIds.has(idNum(row.user_id) as number) ? idNum(row.user_id) : null;
    validRunIds.add(legacyId);
    runs.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, kind: text(row.kind) || 'manual',
      status: text(row.status) || 'running', discovered: num(row.discovered), evaluated: num(row.evaluated),
      queued: num(row.queued), submitted: num(row.submitted), failed: num(row.failed),
      message: text(row.message), created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.finished_at ?? row.created_at),
      finished_at: toDate(row.finished_at),
    });
  }
  collections.automation_runs = runs;

  const logs: Array<Record<string, any>> = [];
  for (const row of source.automation_logs) {
    const legacyId = idNum(row.id);
    if (legacyId === null) { skip('automation_logs'); continue; }
    const userLegacyId = idNum(row.user_id) !== null && validUserIds.has(idNum(row.user_id) as number) ? idNum(row.user_id) : null;
    const runLegacyId = idNum(row.run_id);
    logs.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId,
      run_legacy_id: runLegacyId !== null && validRunIds.has(runLegacyId) ? runLegacyId : null,
      level: text(row.level) || 'info', event: text(row.event), message: text(row.message),
      job_key: text(row.job_key).slice(0, 300), created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.created_at),
    });
  }
  collections.automation_logs = logs;

  const queueItems: Array<Record<string, any>> = [];
  for (const row of source.automation_queue_items) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id);
    if (legacyId === null || userLegacyId === null) { skip('automation_queue_items'); if (legacyId !== null) orphanCounts.automation_queue_items = (orphanCounts.automation_queue_items ?? 0) + 1; continue; }
    const jobLegacyId = idNum(row.job_listing_id);
    const runLegacyId = idNum(row.run_id);
    const appLegacyId = idNum(row.application_id);
    queueItems.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId,
      job_listing_legacy_id: jobLegacyId !== null && validJobIds.has(jobLegacyId) ? jobLegacyId : null,
      run_legacy_id: runLegacyId !== null && validRunIds.has(runLegacyId) ? runLegacyId : null,
      external_id: text(row.external_id).slice(0, 200), source: text(row.source).slice(0, 100),
      title: text(row.title).slice(0, 300), company: text(row.company).slice(0, 300),
      location: text(row.location).slice(0, 200), url: text(row.url), description: text(row.description),
      match_score: row.match_score === null || row.match_score === undefined ? null : num(row.match_score),
      analysis_mode: text(row.analysis_mode) || 'rule_based', selection_reason: text(row.selection_reason),
      matched_skills: parseJson<string[]>(row.matched_skills_json, []), missing_skills: parseJson<string[]>(row.missing_skills_json, []),
      status: text(row.status) || 'pending',
      application_legacy_id: appLegacyId !== null && validAppIds.has(appLegacyId) ? appLegacyId : null,
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.automation_queue_items = queueItems;

  const matchResults: Array<Record<string, any>> = [];
  for (const row of source.match_results) {
    const legacyId = idNum(row.id); const userLegacyId = resolveUser(row.user_id); const jobLegacyId = idNum(row.job_id);
    if (legacyId === null || userLegacyId === null || jobLegacyId === null || !validJobIds.has(jobLegacyId)) { skip('match_results'); continue; }
    matchResults.push({
      legacy_id: legacyId, user_legacy_id: userLegacyId, job_legacy_id: jobLegacyId,
      profile_fingerprint: text(row.profile_fingerprint), job_fingerprint: text(row.job_fingerprint),
      overall_score: num(row.overall_score), match_category: text(row.match_category),
      confidence_label: text(row.confidence_label), confidence_overall: num(row.confidence_overall),
      ai_used: bool(row.ai_used), ai_status: text(row.ai_status) || 'not_requested',
      algorithm_version: text(row.algorithm_version) || 'deterministic_v1',
      result: parseJson(row.result_json, {} as Record<string, unknown>),
      created_at: toDateOrNow(row.created_at), updated_at: toDateOrNow(row.updated_at),
    });
  }
  collections.match_results = matchResults;

  collections.ai_usage_daily = source.ai_usage_daily.map((row) => ({
    day: text(row.day), provider: text(row.provider), model: text(row.model),
    request_count: num(row.request_count), failed_count: num(row.failed_count),
    rate_limited_count: num(row.rate_limited_count), fallback_count: num(row.fallback_count),
    prompt_tokens: num(row.prompt_tokens), completion_tokens: num(row.completion_tokens),
    total_tokens: num(row.total_tokens), estimated_cost_inr: num(row.estimated_cost_inr),
    created_at: toDateOrNow(row.updated_at), updated_at: toDateOrNow(row.updated_at),
  })).filter((row) => row.day && row.provider && row.model);
  naturalKeys.ai_usage_daily = ['day', 'provider', 'model'];

  collections.ai_usage_events = source.ai_usage_events.map((row) => ({
    legacy_id: idNum(row.id), task: text(row.task).slice(0, 80), provider: text(row.provider).slice(0, 50),
    model: text(row.model).slice(0, 200), outcome: text(row.outcome) || 'failure',
    status_code: row.status_code === null || row.status_code === undefined ? null : num(row.status_code),
    latency_ms: num(row.latency_ms), prompt_tokens: num(row.prompt_tokens),
    completion_tokens: num(row.completion_tokens), total_tokens: num(row.total_tokens),
    estimated_cost_inr: num(row.estimated_cost_inr), detail: text(row.detail), created_at: toDateOrNow(row.created_at),
  })).filter((row) => row.legacy_id !== null);

  collections.ai_provider_states = source.ai_provider_states.map((row) => ({
    provider: text(row.provider), verified: bool(row.verified), last_success_at: toDate(row.last_success_at),
    last_success_model: text(row.last_success_model).slice(0, 200), last_success_task: text(row.last_success_task).slice(0, 80),
    last_latency_ms: num(row.last_latency_ms), last_tokens: num(row.last_tokens),
    last_error_at: toDate(row.last_error_at), last_error: text(row.last_error),
    consecutive_failures: num(row.consecutive_failures), circuit_open_until: toDate(row.circuit_open_until),
    rate_limited_until: toDate(row.rate_limited_until), created_at: toDateOrNow(row.updated_at), updated_at: toDateOrNow(row.updated_at),
  })).filter((row) => row.provider);
  naturalKeys.ai_provider_states = ['provider'];

  const now = new Date();
  collections.ai_cache_entries = source.ai_cache_entries.map((row) => ({
    cache_key: text(row.cache_key), task: text(row.task).slice(0, 80), provider: text(row.provider).slice(0, 50),
    model: text(row.model).slice(0, 200), payload: parseJson(row.payload_json, {} as Record<string, unknown>),
    hit_count: num(row.hit_count), created_at: toDateOrNow(row.created_at), expires_at: toDateOrNow(row.expires_at),
  })).filter((row) => row.cache_key && toDate(row.expires_at, now)!.getTime() > Date.now());
  naturalKeys.ai_cache_entries = ['cache_key'];

  // Remove helper maps not emitted.
  void map;

  const sourceCounts = Object.fromEntries(SOURCE_TABLES.map((table) => [table, source[table].length]));
  const planCounts = Object.fromEntries(Object.entries(collections).map(([name, docs]) => [name, docs.length]));
  return { collections, sourceCounts, planCounts, skipped, warnings, orphanCounts, naturalKeys };
}
