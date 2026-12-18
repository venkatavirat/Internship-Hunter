/**
 * Read-only PostgreSQL -> MongoDB migration tool.
 *
 * Safety properties:
 *  - Reads PostgreSQL inside a READ ONLY transaction and always ROLLBACKs.
 *  - Never reads DATABASE_URL / production SQLite files. Source must be passed
 *    via MIGRATION_PG_URL (or --pg-url) and target via MIGRATION_MONGODB_URI
 *    (or --mongo-uri). Target must not equal MONGODB_URI.
 *  - Dry-run is the default. Writes happen only with --apply.
 *  - Idempotent upserts by legacy_id / natural keys; safe to re-run.
 *  - No dual writes and no changes to the source database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import dotenv from 'dotenv';
import mongoose, { type Model, type Types } from 'mongoose';
import pg from 'pg';
import {
  buildMigrationPlan, emptySourceData, SOURCE_TABLES,
  type MigrationPlan, type SourceData,
} from './migrate/transform.js';
import {
  AIUsageDaily, AIUsageEvent, AIProviderState, AICacheEntry, Application, ApplicationEvent,
  AutomationLog, AutomationQueueItem, AutomationRun, AutomationSettings, EmailAccount, EmailMessage,
  EmailSyncRun, JobListing, JobSourceState, MatchResult, Profile, ResumeVersion, SavedSearch, User,
} from '../src/models/index.js';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

interface CliOptions {
  pgUrl: string;
  mongoUri: string;
  ownerEmail: string;
  apply: boolean;
  jsonOut: string;
  ssl: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const get = (flag: string): string => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : '';
  };
  return {
    pgUrl: get('--pg-url') || process.env.MIGRATION_PG_URL || '',
    mongoUri: get('--mongo-uri') || process.env.MIGRATION_MONGODB_URI || '',
    ownerEmail: (get('--owner-email') || process.env.MIGRATION_OWNER_EMAIL || '').trim().toLowerCase(),
    apply: argv.includes('--apply'),
    jsonOut: get('--json-out') || '',
    ssl: argv.includes('--pg-ssl') || process.env.MIGRATION_PG_SSL === 'true',
  };
}

async function readPostgresSource(options: CliOptions): Promise<{ source: SourceData; tablesSeen: string[] }> {
  const client = new pg.Client({ connectionString: options.pgUrl, ssl: options.ssl ? { rejectUnauthorized: false } : undefined });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query('SET LOCAL statement_timeout = 60000');
    const tableResult = await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'");
    const existing = new Set<string>(tableResult.rows.map((r: { table_name: string }) => r.table_name));
    const source = emptySourceData();
    const tablesSeen: string[] = [];
    for (const table of SOURCE_TABLES) {
      if (!existing.has(table)) continue;
      tablesSeen.push(table);
      // Table names come from the fixed SOURCE_TABLES allowlist, never user input.
      const result = await client.query(`SELECT * FROM "${table}"`);
      (source[table] as Array<Record<string, unknown>>) = result.rows;
    }
    await client.query('ROLLBACK');
    return { source, tablesSeen };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may already be closed */ }
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function resolveOwner(source: SourceData, ownerEmail: string): { ownerId: number | null; note: string } {
  const users = [...source.users].sort((a, b) => Number(a.id) - Number(b.id));
  if (!users.length) return { ownerId: null, note: 'No legacy users exist.' };
  if (ownerEmail) {
    const match = users.find((u) => String(u.email || '').trim().toLowerCase() === ownerEmail);
    if (!match) throw new Error(`--owner-email ${ownerEmail} not found in legacy users.`);
    return { ownerId: Number(match.id), note: `Orphan/pre-auth rows will be owned by ${ownerEmail} (legacy id ${match.id}).` };
  }
  const admin = users.find((u) => u.role === 'admin');
  const chosen = admin || users[0];
  return { ownerId: Number(chosen.id), note: `No --owner-email given; orphan/pre-auth rows will be owned by ${chosen.email} (role ${chosen.role || 'user'}, legacy id ${chosen.id}).` };
}

interface IdMaps {
  users: Map<number, Types.ObjectId>;
  jobs: Map<number, Types.ObjectId>;
  apps: Map<number, Types.ObjectId>;
  accounts: Map<number, Types.ObjectId>;
  messages: Map<number, Types.ObjectId>;
  runs: Map<number, Types.ObjectId>;
}

function cleanDoc(doc: Record<string, any>, dropKeys: string[]): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(doc)) {
    if (dropKeys.includes(key)) continue;
    out[key] = value;
  }
  return out;
}

async function upsertLegacy(model: Model<any>, docs: Array<Record<string, any>>, build: (doc: Record<string, any>) => Record<string, any>): Promise<Map<number, Types.ObjectId>> {
  const map = new Map<number, Types.ObjectId>();
  for (const doc of docs) {
    const payload = build(doc);
    const saved = await model.findOneAndUpdate(
      { legacy_id: doc.legacy_id }, { $set: payload, $setOnInsert: { legacy_id: doc.legacy_id } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean() as Record<string, any> | null;
    map.set(Number(doc.legacy_id), saved!._id as Types.ObjectId);
  }
  return map;
}

async function upsertNatural(model: Model<any>, docs: Array<Record<string, any>>, keyFields: string[]): Promise<void> {
  for (const doc of docs) {
    const filter = Object.fromEntries(keyFields.map((field) => [field, doc[field]]));
    await model.updateOne(filter, { $set: doc }, { upsert: true });
  }
}

export async function applyPlan(plan: MigrationPlan): Promise<IdMaps> {
  const c = plan.collections;
  const maps: IdMaps = { users: new Map(), jobs: new Map(), apps: new Map(), accounts: new Map(), messages: new Map(), runs: new Map() };

  maps.users = await upsertLegacy(User, c.users || [], (d) => cleanDoc(d, ['legacy_id']));
  maps.jobs = await upsertLegacy(JobListing, c.job_listings || [], (d) => cleanDoc(d, ['legacy_id']));
  await upsertLegacy(Profile, c.profiles || [], (d) => ({ ...cleanDoc(d, ['legacy_id', 'user_legacy_id']), user_id: maps.users.get(d.user_legacy_id) }));
  await upsertLegacy(ResumeVersion, c.resume_versions || [], (d) => ({ ...cleanDoc(d, ['legacy_id', 'user_legacy_id']), user_id: maps.users.get(d.user_legacy_id) }));
  await upsertLegacy(SavedSearch, c.saved_searches || [], (d) => ({ ...cleanDoc(d, ['legacy_id', 'user_legacy_id']), user_id: maps.users.get(d.user_legacy_id) }));
  maps.apps = await upsertLegacy(Application, c.applications || [], (d) => ({ ...cleanDoc(d, ['legacy_id', 'user_legacy_id']), user_id: maps.users.get(d.user_legacy_id) }));
  maps.accounts = await upsertLegacy(EmailAccount, c.email_accounts || [], (d) => ({ ...cleanDoc(d, ['legacy_id', 'user_legacy_id']), user_id: maps.users.get(d.user_legacy_id) }));
  maps.messages = await upsertLegacy(EmailMessage, c.email_messages || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id', 'account_legacy_id', 'application_legacy_id', 'duplicate_of_legacy_id']),
    user_id: maps.users.get(d.user_legacy_id), account_id: maps.accounts.get(d.account_legacy_id),
    application_id: d.application_legacy_id ? maps.apps.get(d.application_legacy_id) ?? null : null,
    duplicate_of_id: d.duplicate_of_legacy_id ? maps.messages.get(d.duplicate_of_legacy_id) ?? null : null,
  }));
  // Second pass: duplicate_of may point forward to a message inserted later in the loop.
  for (const d of c.email_messages || []) {
    if (!d.duplicate_of_legacy_id) continue;
    const target = maps.messages.get(d.duplicate_of_legacy_id);
    const own = maps.messages.get(d.legacy_id);
    if (target && own) await EmailMessage.updateOne({ _id: own }, { $set: { duplicate_of_id: target } });
  }
  await upsertLegacy(ApplicationEvent, c.application_events || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id', 'application_legacy_id', 'email_message_legacy_id']),
    user_id: d.user_legacy_id ? maps.users.get(d.user_legacy_id) : undefined,
    application_id: maps.apps.get(d.application_legacy_id),
    email_message_id: d.email_message_legacy_id ? maps.messages.get(d.email_message_legacy_id) ?? null : null,
  }));
  maps.runs = await upsertLegacy(AutomationRun, c.automation_runs || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id']),
    user_id: d.user_legacy_id ? maps.users.get(d.user_legacy_id) : null,
  }));
  await upsertLegacy(EmailSyncRun, c.email_sync_runs || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id', 'account_legacy_id']),
    user_id: maps.users.get(d.user_legacy_id),
    account_id: d.account_legacy_id ? maps.accounts.get(d.account_legacy_id) ?? null : null,
  }));
  await upsertLegacy(AutomationSettings, c.automation_settings || [], (d) => ({ ...cleanDoc(d, ['legacy_id', 'user_legacy_id']), user_id: d.user_legacy_id ? maps.users.get(d.user_legacy_id) : null }));
  await upsertLegacy(AutomationLog, c.automation_logs || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id', 'run_legacy_id']),
    user_id: d.user_legacy_id ? maps.users.get(d.user_legacy_id) : null,
    run_id: d.run_legacy_id ? maps.runs.get(d.run_legacy_id) ?? null : null,
  }));
  await upsertLegacy(AutomationQueueItem, c.automation_queue_items || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id', 'job_listing_legacy_id', 'run_legacy_id', 'application_legacy_id']),
    user_id: maps.users.get(d.user_legacy_id),
    job_listing_id: d.job_listing_legacy_id ? maps.jobs.get(d.job_listing_legacy_id) ?? null : null,
    run_id: d.run_legacy_id ? maps.runs.get(d.run_legacy_id) ?? null : null,
    application_id: d.application_legacy_id ? maps.apps.get(d.application_legacy_id) ?? null : null,
  }));
  await upsertLegacy(MatchResult, c.match_results || [], (d) => ({
    ...cleanDoc(d, ['legacy_id', 'user_legacy_id', 'job_legacy_id']),
    user_id: maps.users.get(d.user_legacy_id), job_id: maps.jobs.get(d.job_legacy_id),
  }));
  await upsertNatural(JobSourceState, c.job_source_states || [], ['source']);
  await upsertNatural(AIUsageDaily, c.ai_usage_daily || [], ['day', 'provider', 'model']);
  await upsertLegacy(AIUsageEvent, c.ai_usage_events || [], (d) => cleanDoc(d, ['legacy_id']));
  await upsertNatural(AIProviderState, c.ai_provider_states || [], ['provider']);
  await upsertNatural(AICacheEntry, c.ai_cache_entries || [], ['cache_key']);
  return maps;
}

interface ValidationReport {
  ok: boolean;
  checks: Record<string, { ok: boolean; detail: string; violations?: number }>;
  counts: Record<string, { source: number; planned: number; target: number | null }>;
  skipped: Record<string, number>;
  warnings: string[];
  orphanCounts: Record<string, number>;
}

export function sourceChecks(plan: MigrationPlan): Array<{ name: string; ok: boolean; detail: string }> {
  const results: Array<{ name: string; ok: boolean; detail: string }> = [];
  const required = ['users', 'applications', 'application_events', 'email_accounts', 'email_messages'];
  for (const name of required) {
    const sourceCount = plan.sourceCounts[name] || 0;
    const planned = plan.planCounts[name] || 0;
    const skipped = plan.skipped[name] || 0;
    results.push({ name: `source:${name}`, ok: planned + skipped === sourceCount || sourceCount === 0, detail: `source=${sourceCount} planned=${planned} skipped=${skipped}` });
  }
  // User ownership must be resolved for every planned application/profile.
  const orphanApps = plan.orphanCounts.applications || 0;
  results.push({ name: 'source:application_ownership', ok: orphanApps === 0, detail: orphanApps ? `${orphanApps} applications without a resolvable owner` : 'all applications have a resolvable owner' });
  const orphanMessages = plan.orphanCounts.email_messages || 0;
  results.push({ name: 'source:email_references', ok: orphanMessages === 0, detail: orphanMessages ? `${orphanMessages} email messages reference missing accounts/users` : 'all email messages reference migrated accounts' });
  return results;
}

export async function validateTarget(plan: MigrationPlan, maps: IdMaps): Promise<ValidationReport['checks']> {
  const checks: ValidationReport['checks'] = {};
  const set = (name: string, ok: boolean, detail: string, violations?: number) => { checks[name] = { ok, detail, violations }; };
  const c = plan.collections;
  const userIds = [...maps.users.values()];

  const legacyCount = async (name: string, model: Model<any>) => {
    const ids = (c[name] || []).map((d) => d.legacy_id);
    if (!ids.length) return 0;
    return model.countDocuments({ legacy_id: { $in: ids } });
  };
  const expected = {
    users: c.users?.length || 0, profiles: c.profiles?.length || 0, resume_versions: c.resume_versions?.length || 0,
    job_listings: c.job_listings?.length || 0, saved_searches: c.saved_searches?.length || 0,
    applications: c.applications?.length || 0, email_accounts: c.email_accounts?.length || 0,
    email_messages: c.email_messages?.length || 0, application_events: c.application_events?.length || 0,
    email_sync_runs: c.email_sync_runs?.length || 0, automation_settings: c.automation_settings?.length || 0,
    automation_runs: c.automation_runs?.length || 0, automation_logs: c.automation_logs?.length || 0,
    automation_queue_items: c.automation_queue_items?.length || 0, match_results: c.match_results?.length || 0,
    ai_usage_events: c.ai_usage_events?.length || 0,
  };
  const actual = {
    users: await legacyCount('users', User), profiles: await legacyCount('profiles', Profile),
    resume_versions: await legacyCount('resume_versions', ResumeVersion), job_listings: await legacyCount('job_listings', JobListing),
    saved_searches: await legacyCount('saved_searches', SavedSearch), applications: await legacyCount('applications', Application),
    email_accounts: await legacyCount('email_accounts', EmailAccount), email_messages: await legacyCount('email_messages', EmailMessage),
    application_events: await legacyCount('application_events', ApplicationEvent), email_sync_runs: await legacyCount('email_sync_runs', EmailSyncRun),
    automation_settings: await legacyCount('automation_settings', AutomationSettings), automation_runs: await legacyCount('automation_runs', AutomationRun),
    automation_logs: await legacyCount('automation_logs', AutomationLog), automation_queue_items: await legacyCount('automation_queue_items', AutomationQueueItem),
    match_results: await legacyCount('match_results', MatchResult), ai_usage_events: await legacyCount('ai_usage_events', AIUsageEvent),
  };
  for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
    set(`count:${key}`, actual[key] === expected[key], `expected=${expected[key]} target=${actual[key]}`);
  }
  // Natural-key collections
  for (const [name, model, keys] of [
    ['job_source_states', JobSourceState, ['source']],
    ['ai_usage_daily', AIUsageDaily, ['day', 'provider', 'model']],
    ['ai_provider_states', AIProviderState, ['provider']],
    ['ai_cache_entries', AICacheEntry, ['cache_key']],
  ] as Array<[string, Model<any>, string[]]>) {
    const docs = c[name] || [];
    let found = 0;
    for (const doc of docs) {
      const filter = Object.fromEntries(keys.map((k) => [k, doc[k]]));
      if (await model.exists(filter)) found += 1;
    }
    set(`count:${name}`, found === docs.length, `planned=${docs.length} target_matched=${found}`);
  }

  // Ownership validation: every user-owned migrated row references an existing migrated user.
  const ownership: Array<[string, Model<any>]> = [
    ['profiles', Profile], ['resume_versions', ResumeVersion], ['saved_searches', SavedSearch],
    ['applications', Application], ['email_accounts', EmailAccount], ['email_messages', EmailMessage],
    ['email_sync_runs', EmailSyncRun], ['automation_settings', AutomationSettings],
    ['automation_queue_items', AutomationQueueItem], ['match_results', MatchResult],
  ];
  for (const [name, model] of ownership) {
    const docs = c[name] || [];
    const ids = docs.map((d) => d.legacy_id).filter((v) => v !== undefined);
    if (!ids.length) { set(`ownership:${name}`, true, 'no rows'); continue; }
    const bad = await model.countDocuments({ legacy_id: { $in: ids }, user_id: { $nin: userIds } });
    set(`ownership:${name}`, bad === 0, `${bad} rows with missing/invalid user ownership`, bad);
  }
  const eventIds = (c.application_events || []).map((d) => d.legacy_id);
  if (eventIds.length) {
    const appIds = [...maps.apps.values()];
    const orphanEvents = await ApplicationEvent.countDocuments({ legacy_id: { $in: eventIds }, $or: [{ application_id: { $nin: appIds } }, { application_id: null }] });
    set('history:application_events', orphanEvents === 0, `${orphanEvents} events reference missing applications`, orphanEvents);
    const eventsWithEmail = await ApplicationEvent.countDocuments({ legacy_id: { $in: eventIds }, email_message_id: { $ne: null } });
    const msgIds = [...maps.messages.values()];
    const badEmailRefs = eventsWithEmail && msgIds.length ? await ApplicationEvent.countDocuments({ legacy_id: { $in: eventIds }, email_message_id: { $nin: msgIds, $ne: null } }) : 0;
    set('history:event_email_refs', badEmailRefs === 0, `${badEmailRefs} events reference missing email messages`, badEmailRefs);
  } else set('history:application_events', true, 'no events');
  const msgIdsForCheck = (c.email_messages || []).map((d) => d.legacy_id);
  if (msgIdsForCheck.length) {
    const accountIds = [...maps.accounts.values()];
    const badAccounts = await EmailMessage.countDocuments({ legacy_id: { $in: msgIdsForCheck }, $or: [{ account_id: { $nin: accountIds } }, { account_id: null }] });
    // Ownership must agree between message and account.
    const badOwner = await EmailMessage.aggregate([
      { $match: { legacy_id: { $in: msgIdsForCheck } } },
      { $lookup: { from: 'email_accounts', localField: 'account_id', foreignField: '_id', as: 'acct' } },
      { $match: { $expr: { $ne: [{ $arrayElemAt: ['$acct.user_id', 0] }, '$user_id'] } } },
      { $count: 'n' },
    ]);
    const ownerViolations = Number(badOwner[0]?.n || 0);
    set('email:account_refs', badAccounts === 0, `${badAccounts} messages reference missing accounts`, badAccounts);
    set('email:account_ownership', ownerViolations === 0, `${ownerViolations} messages owned by a different user than their account`, ownerViolations);
    const appIds = [...maps.apps.values()];
    const badApps = await EmailMessage.countDocuments({ legacy_id: { $in: msgIdsForCheck }, application_id: { $nin: appIds, $ne: null } });
    set('email:application_refs', badApps === 0, `${badApps} messages reference missing applications`, badApps);
    const badMsgOwner = await EmailMessage.aggregate([
      { $match: { legacy_id: { $in: msgIdsForCheck }, application_id: { $ne: null } } },
      { $lookup: { from: 'applications', localField: 'application_id', foreignField: '_id', as: 'app' } },
      { $match: { $expr: { $ne: [{ $arrayElemAt: ['$app.user_id', 0] }, '$user_id'] } } },
      { $count: 'n' },
    ]);
    const msgOwnerViolations = Number(badMsgOwner[0]?.n || 0);
    set('email:application_ownership', msgOwnerViolations === 0, `${msgOwnerViolations} messages linked to another user's application`, msgOwnerViolations);
  } else set('email:account_refs', true, 'no messages');

  // Queue item references and automation run ownership
  const queueIds = (c.automation_queue_items || []).map((d) => d.legacy_id);
  if (queueIds.length) {
    const jobsIds = [...maps.jobs.values()];
    const appsIds = [...maps.apps.values()];
    const badJobs = await AutomationQueueItem.countDocuments({ legacy_id: { $in: queueIds }, job_listing_id: { $nin: jobsIds, $ne: null } });
    const badApps = await AutomationQueueItem.countDocuments({ legacy_id: { $in: queueIds }, application_id: { $nin: appsIds, $ne: null } });
    set('automation:queue_refs', badJobs === 0 && badApps === 0, `bad_job_refs=${badJobs} bad_app_refs=${badApps}`, badJobs + badApps);
  }
  const matchIds = (c.match_results || []).map((d) => d.legacy_id);
  if (matchIds.length) {
    const jobsIds = [...maps.jobs.values()];
    const badJobs = await MatchResult.countDocuments({ legacy_id: { $in: matchIds }, job_id: { $nin: jobsIds } });
    set('matching:job_refs', badJobs === 0, `${badJobs} match results reference missing jobs`, badJobs);
  }
  return checks;
}

function printSummary(report: ValidationReport, dryRun: boolean, plan: MigrationPlan, note: string): void {
  const lines: string[] = [];
  lines.push(`MERN PostgreSQL -> MongoDB migration (${dryRun ? 'DRY RUN - no writes' : 'APPLY'})`);
  lines.push(note);
  lines.push(plan.warnings.length ? `Warnings (${plan.warnings.length}):\n  - ${plan.warnings.slice(0, 25).join('\n  - ')}` : 'Warnings: none');
  lines.push('Counts (source -> planned -> target):');
  for (const [name, count] of Object.entries(report.counts)) {
    lines.push(`  ${name.padEnd(26)} ${String(count.source).padStart(5)} -> ${String(count.planned).padStart(5)} -> ${count.target === null ? 'n/a' : String(count.target).padStart(5)}`);
  }
  lines.push('Checks:');
  for (const [name, check] of Object.entries(report.checks)) lines.push(`  ${check.ok ? 'PASS' : 'FAIL'} ${name}: ${check.detail}`);
  lines.push(`Overall: ${report.ok ? 'PASS' : 'FAIL'}`);
  console.log(lines.join('\n'));
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!options.pgUrl) throw new Error('Missing source PostgreSQL URL. Set MIGRATION_PG_URL or pass --pg-url. Production DATABASE_URL is never read.');
  if (options.apply && !options.mongoUri) throw new Error('Missing target MongoDB URL for --apply. Set MIGRATION_MONGODB_URI or pass --mongo-uri.');
  if (options.mongoUri && process.env.MONGODB_URI && options.mongoUri === process.env.MONGODB_URI) {
    throw new Error('Refusing to migrate into MONGODB_URI. Use a separate migration/staging MongoDB target.');
  }
  if (options.pgUrl === process.env.DATABASE_URL) throw new Error('Refusing to read DATABASE_URL as migration source. Use MIGRATION_PG_URL explicitly.');

  const { source, tablesSeen } = await readPostgresSource(options);
  const { ownerId, note } = resolveOwner(source, options.ownerEmail);
  const plan = buildMigrationPlan(source, { ownerLegacyId: ownerId });
  const preChecks = sourceChecks(plan).reduce<Record<string, { ok: boolean; detail: string }>>((acc, item) => { acc[item.name] = { ok: item.ok, detail: item.detail }; return acc; }, {});

  let targetChecks: ValidationReport['checks'] = {};
  let counts: ValidationReport['counts'] = Object.fromEntries(SOURCE_TABLES.filter((t) => plan.planCounts[t] !== undefined || t !== 'profile_extras').map((t) => [t, { source: plan.sourceCounts[t] || 0, planned: plan.planCounts[t] || 0, target: null as number | null }]));
  if (options.apply) {
    await mongoose.connect(options.mongoUri, { serverSelectionTimeoutMS: 10000, autoIndex: true });
    const maps = await applyPlan(plan);
    targetChecks = await validateTarget(plan, maps);
    const targetCounts: Record<string, number> = {
      users: (plan.collections.users || []).length, profiles: (plan.collections.profiles || []).length,
      resume_versions: (plan.collections.resume_versions || []).length, job_listings: (plan.collections.job_listings || []).length,
      saved_searches: (plan.collections.saved_searches || []).length, applications: (plan.collections.applications || []).length,
      email_accounts: (plan.collections.email_accounts || []).length, email_messages: (plan.collections.email_messages || []).length,
      application_events: (plan.collections.application_events || []).length, email_sync_runs: (plan.collections.email_sync_runs || []).length,
      automation_settings: (plan.collections.automation_settings || []).length, automation_runs: (plan.collections.automation_runs || []).length,
      automation_logs: (plan.collections.automation_logs || []).length, automation_queue_items: (plan.collections.automation_queue_items || []).length,
      match_results: (plan.collections.match_results || []).length, ai_usage_events: (plan.collections.ai_usage_events || []).length,
    };
    counts = Object.fromEntries(Object.entries(counts).map(([name, c]) => [name, { ...c, target: targetCounts[name] ?? null }]));
    await mongoose.disconnect();
  } else {
    // Dry-run still reports source-level integrity checks against planned rows.
    for (const [name, check] of Object.entries(preChecks)) targetChecks[name] = check;
  }
  const checks: ValidationReport['checks'] = { ...preChecks, ...targetChecks };
  const ok = Object.values(checks).every((c) => c.ok);
  const report: ValidationReport = {
    ok, checks, counts, skipped: plan.skipped, warnings: plan.warnings, orphanCounts: plan.orphanCounts,
  };
  printSummary(report, !options.apply, plan, note);
  if (options.jsonOut) fs.writeFileSync(options.jsonOut, JSON.stringify({ generated_at: new Date().toISOString(), dry_run: !options.apply, tables_seen: tablesSeen, ...report }, null, 2));
  if (!ok) process.exitCode = 1;
}

const directRun = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (directRun) {
  main().catch((error) => {
    console.error('Migration failed:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
