import crypto from 'node:crypto';
import {
  Application, AutomationLog, AutomationQueueItem, AutomationRun, AutomationSettings, JobListing, JobLock,
  Profile, type AutomationSettingsDoc,
} from '../models/index.js';
import { analyzeJob } from './analysisService.js';
import { addApplicationEvent } from './applicationService.js';
import { fetchNormalized, filterAndRank, jobDedupeKey, upsertJobs } from './jobService.js';
import { normalizeUrl } from './jobSources.js';
import { computeMatch } from './matchingService.js';
import { emitToUser } from './realtime.js';

const SCHEDULE_INTERVALS: Record<string, number | null> = {
  manual: null, every_6h: 6 * 3600, every_12h: 12 * 3600, daily: 24 * 3600, weekly: 7 * 24 * 3600,
};

function norm(text: unknown): string { return String(text || '').trim().toLowerCase().replace(/\s+/g, ' '); }

export function validateTimezone(tzName?: string | null): string {
  const cleaned = (tzName || '').trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: cleaned }).format(new Date());
    return cleaned;
  } catch {
    throw new Error(`Unknown timezone: ${cleaned}`);
  }
}

function todayStartUtc(tzName?: string): Date {
  try {
    const tz = (tzName || 'UTC').trim() || 'UTC';
    const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const parts = formatter.formatToParts(new Date());
    const year = Number(parts.find((p) => p.type === 'year')?.value || new Date().getUTCFullYear());
    const month = Number(parts.find((p) => p.type === 'month')?.value || 1);
    const day = Number(parts.find((p) => p.type === 'day')?.value || 1);
    // Approximate local midnight in UTC using the current timezone offset.
    const localNoonGuess = new Date(Date.UTC(year, month - 1, day, 12));
    const tzOffset = new Date(localNoonGuess.toLocaleString('en-US', { timeZone: tz })).getTime() - localNoonGuess.getTime();
    return new Date(Date.UTC(year, month - 1, day) - tzOffset);
  } catch {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
}

export async function getOrCreateSettings(userId: string) {
  const existing = await AutomationSettings.findOne({ user_id: userId });
  if (existing) return existing;
  return AutomationSettings.create({ user_id: userId });
}

export async function getOrCreateProfile(userId: string) {
  const existing = await Profile.findOne({ user_id: userId });
  if (existing) return existing;
  return Profile.create({ user_id: userId });
}

export async function logEvent(input: {
  userId?: string | null; runId?: unknown; level: string; event: string; message: string; jobKey?: string;
}) {
  try {
    await AutomationLog.create({
      user_id: input.userId || null, run_id: input.runId || null, level: input.level,
      event: input.event, message: String(input.message || '').slice(0, 4000),
      job_key: String(input.jobKey || '').slice(0, 300),
    });
  } catch {
    // Logging must not fail a run.
  }
}

export function serializeRun(run: Record<string, any>) {
  return {
    id: String(run._id), user_id: run.user_id ? String(run.user_id) : null,
    kind: run.kind, status: run.status, discovered: run.discovered || 0, evaluated: run.evaluated || 0,
    queued: run.queued || 0, submitted: run.submitted || 0, failed: run.failed || 0,
    message: run.message || '', created_at: run.created_at, finished_at: run.finished_at || null,
  };
}

export function serializeSettings(settings: Record<string, any>) {
  const { _id, __v, user_id, created_at, updated_at, legacy_id, ...rest } = settings;
  return { id: String(_id), ...rest, created_at, updated_at };
}

export function serializeQueueItem(item: Record<string, any>) {
  return {
    id: String(item._id), run_id: item.run_id ? String(item.run_id) : null,
    external_id: item.external_id || '', source: item.source || '', title: item.title || '',
    company: item.company || '', location: item.location || '', url: item.url || '',
    description: item.description || '', match_score: item.match_score ?? null,
    analysis_mode: item.analysis_mode || 'rule_based', selection_reason: item.selection_reason || '',
    matched_skills: Array.isArray(item.matched_skills) ? item.matched_skills : [],
    missing_skills: Array.isArray(item.missing_skills) ? item.missing_skills : [],
    status: item.status, application_id: item.application_id ? String(item.application_id) : null,
    created_at: item.created_at, updated_at: item.updated_at,
  };
}

function containsAnyCsv(haystack: string, csv: string): boolean {
  const items = String(csv || '').split(',').map(norm).filter(Boolean);
  return items.some((item) => haystack.includes(item));
}

function passesPreferences(listing: Record<string, any>, settings: Record<string, any>): [boolean, string] {
  const hay = norm([listing.title, listing.company, listing.location, listing.description, (listing.tags || []).join(' ')].join(' '));
  if (settings.allowed_locations && !containsAnyCsv(hay, settings.allowed_locations)) return [false, 'Location not in allowed locations'];
  if (settings.allowed_roles && !containsAnyCsv(hay, settings.allowed_roles)) return [false, 'Role not in allowed roles'];
  if (settings.excluded_companies && containsAnyCsv(norm(listing.company), settings.excluded_companies)) return [false, 'Company is excluded'];
  return [true, ''];
}

function resolveQuery(rawQuery: string, settings: Record<string, any>, profile: Record<string, any>): string {
  const q = String(rawQuery || '').trim();
  if (q) return q;
  const defaultQ = String(settings.default_query || '').trim();
  if (defaultQ) return defaultQ;
  for (const token of String(profile.interests || '').split(/[,\n;]+/)) {
    if (token.trim()) return token.trim().slice(0, 100);
  }
  return 'software engineering intern';
}

async function runGate(settings: Record<string, any>, kind: string): Promise<[string, string] | null> {
  if (settings.emergency_stop) return ['stopped', 'Emergency stop is enabled.'];
  if (settings.paused) return ['skipped', 'Automation is paused.'];
  if (kind === 'scheduled' && !settings.enabled) return ['skipped', 'Automation is disabled; scheduled discovery was not run.'];
  const freq = String(settings.schedule_frequency || 'daily').trim();
  if (kind === 'scheduled' && freq === 'manual') return ['skipped', 'Scheduled runs are disabled while schedule frequency is set to manual.'];
  return null;
}

async function cooldownGate(settings: Record<string, any>, kind: string, userId: string): Promise<[string, string] | null> {
  if (kind !== 'scheduled') return null;
  const freq = String(settings.schedule_frequency || 'daily').trim();
  const interval = SCHEDULE_INTERVALS[freq];
  if (!interval) return null;
  const previous = await AutomationRun.findOne({ user_id: userId, kind: 'scheduled', status: 'completed', finished_at: { $ne: null } }).sort({ created_at: -1 }).lean();
  if (!previous?.finished_at) return null;
  const elapsed = (Date.now() - new Date(previous.finished_at).getTime()) / 1000;
  const cooldown = Math.max(interval - 1800, 0);
  if (elapsed < cooldown) return ['skipped', `Scheduled interval (${freq}) not yet elapsed since last completed scheduled run.`];
  return null;
}

async function findDuplicateTrackerOrQueue(userId: string, url: string, title: string, company: string): Promise<[boolean, string]> {
  const normU = url ? normalizeUrl(url) : '';
  const normTitle = norm(title);
  const normCompany = norm(company);
  const apps = await Application.find({ user_id: userId }).select('url title company status').lean();
  for (const app of apps) {
    const appUrl = app.url ? normalizeUrl(app.url) : '';
    if (normU && appUrl && appUrl === normU) return [true, `Already in tracker (${app.status})`];
    if (!normU && normTitle && normCompany && norm(app.title) === normTitle && norm(app.company) === normCompany) return [true, `Already in tracker (${app.status})`];
  }
  const queue = await AutomationQueueItem.find({ user_id: userId }).select('url title company status').lean();
  for (const item of queue) {
    const qUrl = item.url ? normalizeUrl(item.url) : '';
    if (normU && qUrl && qUrl === normU) return [true, `Already in review queue (${item.status})`];
    if (!normU && normTitle && normCompany && norm(item.title) === normTitle && norm(item.company) === normCompany) return [true, `Already in review queue (${item.status})`];
  }
  return [false, ''];
}

async function acquireUserLock(userId: string): Promise<(() => Promise<void>) | null> {
  const lockKey = `automation:${userId}`;
  const owner = crypto.randomUUID();
  try {
    await JobLock.create({ lock_key: lockKey, owner, expires_at: new Date(Date.now() + 15 * 60 * 1000) });
  } catch {
    return null;
  }
  return async () => { await JobLock.deleteOne({ lock_key: lockKey, owner }); };
}

async function evaluateListing(listing: Record<string, any>, profile: Record<string, any>) {
  const profileContext = {
    resume_text: profile.resume_text || '', skills: profile.skills || '', interests: profile.interests || '',
    education: profile.education || '', location: profile.location || '', projects: profile.projects || '',
    experience: profile.experience || '', certifications: profile.certifications || '',
  };
  try {
    const analysis = await analyzeJob({
      job_description: `Title: ${listing.title}\nCompany: ${listing.company}\nLocation: ${listing.location}\n\n${listing.description}`,
      ...profileContext,
    });
    const score = Math.max(0, Math.min(100, Math.round(Number(analysis.suitability.score) || 0)));
    const matched: string[] = [];
    const missing: string[] = [];
    for (const item of analysis.suitability.skill_gap_analysis || []) {
      if (item.status === 'matched') matched.push(item.skill);
      else if (['missing', 'partial'].includes(item.status)) missing.push(item.skill);
    }
    return {
      score, verdict: String(analysis.suitability.verdict || ''), gaps: [...(analysis.suitability.gaps || []), ...(analysis.eligibility_concerns || [])],
      matched, missing, analysisMode: analysis.analysis_mode === 'ai' ? 'ai' : 'rule_based', evaluation: analysis,
    };
  } catch {
    const det = computeMatch(profileContext, listing);
    return {
      score: Math.round(Number(det.overall_score) || 0),
      verdict: String(det.match_category || 'partial_match').replace(/_/g, ' '),
      gaps: det.eligibility_concerns || [],
      matched: det.matching_skills || [],
      missing: [...(det.missing_required_skills || []), ...(det.missing_preferred_skills || [])],
      analysisMode: 'rule_based', evaluation: det,
    };
  }
}

function buildSelectionReason(input: { score: number; minScore: number; verdict: string; matched: string[]; location: string; analysisMode: string }): string {
  const parts = [`Score ${input.score}/100 (min ${input.minScore})`];
  if (input.verdict) parts.push(input.verdict);
  if (input.matched.length) parts.push(`Matched skills: ${input.matched.slice(0, 5).join(', ')}`);
  if (input.location) parts.push(`Location: ${input.location}`);
  parts.push(input.analysisMode === 'ai' ? 'AI + rules' : 'Rule-based match');
  return parts.join(' · ');
}

export async function runDiscoveryAndAutomation(input: {
  userId: string; query: string; limit: number; kind?: string;
}): Promise<Record<string, any>> {
  const kind = input.kind || 'manual';
  const settings = await getOrCreateSettings(input.userId);
  const release = await acquireUserLock(input.userId);
  if (!release) {
    const dup = await AutomationRun.create({
      user_id: input.userId, kind, status: 'skipped',
      message: 'Skipped duplicate run: another run is already in progress.', finished_at: new Date(),
    });
    await logEvent({ userId: input.userId, runId: dup._id, level: 'warning', event: 'duplicate_run_skipped', message: dup.message });
    return serializeRun(dup.toObject());
  }
  const run = await AutomationRun.create({ user_id: input.userId, kind, status: 'running' });
  const stats = { discovered: 0, evaluated: 0, queued: 0, submitted: 0, failed: 0 };
  emitToUser(input.userId, 'automation:started', { run_id: String(run._id), kind, status: 'running' });
  try {
    // Recent active run guard (in addition to the distributed lock).
    const recentActive = await AutomationRun.findOne({
      user_id: input.userId, status: 'running', _id: { $ne: run._id },
      created_at: { $gte: new Date(Date.now() - 5 * 60 * 1000) },
    }).lean();
    if (recentActive) {
      await AutomationRun.updateOne({ _id: run._id }, { $set: { status: 'skipped', message: 'Skipped duplicate run: another run is already in progress.', finished_at: new Date() } });
      const dup = await AutomationRun.findById(run._id).lean();
      return serializeRun(dup as Record<string, any>);
    }
    const gate = await runGate(settings, kind) || await cooldownGate(settings, kind, input.userId);
    if (gate) {
      await AutomationRun.updateOne({ _id: run._id }, { $set: { status: gate[0], message: gate[1], finished_at: new Date() } });
      await logEvent({ userId: input.userId, runId: run._id, level: 'warning', event: gate[0], message: gate[1] });
      return serializeRun((await AutomationRun.findById(run._id).lean()) as Record<string, any>);
    }

    const profile = await getOrCreateProfile(input.userId);
    const effectiveQuery = resolveQuery(input.query, settings, profile);
    const fetched = await fetchNormalized({ query: effectiveQuery, limit: input.limit, useCache: false });
    const ranked = filterAndRank(fetched.jobs, effectiveQuery, input.limit);
    stats.discovered = ranked.length;
    for (const warning of fetched.warnings) {
      await logEvent({ userId: input.userId, runId: run._id, level: 'warning', event: 'source_warning', message: warning });
    }
    const appearance = new Date();
    await upsertJobs(ranked);
    const keys = ranked.map((job) => jobDedupeKey(job.source, job.title, job.company, job.url));
    const listings = await JobListing.find({ dedupe_key: { $in: keys } }).lean();
    const listingByKey = new Map(listings.map((l) => [l.dedupe_key, l]));
    const todayStart = todayStartUtc(settings.schedule_timezone);
    let interrupted: [string, string] | null = null;
    const seen = new Set<string>();

    for (const job of ranked) {
      const freshSettings = await AutomationSettings.findById(settings._id).lean();
      interrupted = freshSettings ? await runGate(freshSettings, kind) : null;
      if (interrupted) break;
      const dedupe = jobDedupeKey(job.source, job.title, job.company, job.url);
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const listing = listingByKey.get(dedupe) as Record<string, any> | undefined;
      if (!listing) continue;

      const [ok, prefReason] = passesPreferences(listing, freshSettings || settings);
      if (!ok) {
        await logEvent({ userId: input.userId, runId: run._id, level: 'info', event: 'skipped_preference', message: `${listing.title}: ${prefReason}`, jobKey: dedupe });
        continue;
      }
      const [isDup, dupReason] = await findDuplicateTrackerOrQueue(input.userId, listing.url || '', listing.title || '', listing.company || '');
      if (isDup) {
        await logEvent({ userId: input.userId, runId: run._id, level: 'info', event: 'duplicate_skipped', message: `${listing.title}: ${dupReason}`, jobKey: dedupe });
        continue;
      }
      let evaluation;
      try {
        evaluation = await evaluateListing(listing, profile);
      } catch (error) {
        stats.failed += 1;
        await logEvent({ userId: input.userId, runId: run._id, level: 'warning', event: 'ai_eval_failed', message: `Evaluation failed for ${listing.title}: ${error instanceof Error ? error.name : 'Error'}`, jobKey: dedupe });
        continue;
      }
      stats.evaluated += 1;
      if (evaluation.analysisMode !== 'ai') {
        await logEvent({ userId: input.userId, runId: run._id, level: 'warning', event: 'eval_fallback', message: `Used deterministic match fallback for ${listing.title}.`, jobKey: dedupe });
      }
      const currentSettings = (await AutomationSettings.findById(settings._id).lean()) || settings;
      const gapsLower = evaluation.gaps.join(' ').toLowerCase();
      let isEligible = false;
      if (evaluation.score < currentSettings.min_match_score) {
        await logEvent({ userId: input.userId, runId: run._id, level: 'info', event: 'below_threshold', message: `${listing.title} scored ${evaluation.score}/100 (below minimum ${currentSettings.min_match_score}).`, jobKey: dedupe });
      } else if (['not eligible', 'work authorization', 'graduation', 'visa required'].some((w) => gapsLower.includes(w))) {
        await logEvent({ userId: input.userId, runId: run._id, level: 'warning', event: 'eligibility_flagged', message: `${listing.title}: potential eligibility/authorization mismatch.`, jobKey: dedupe });
      } else {
        isEligible = true;
      }
      interrupted = await runGate(currentSettings, kind);
      if (interrupted) break;
      if (currentSettings.enabled && !currentSettings.paused && isEligible) {
        const queuedToday = await AutomationQueueItem.countDocuments({ user_id: input.userId, created_at: { $gte: todayStart } });
        if (queuedToday >= currentSettings.daily_limit) {
          await logEvent({ userId: input.userId, runId: run._id, level: 'warning', event: 'daily_limit', message: `Daily limit (${currentSettings.daily_limit}) reached; remaining jobs left unqueued.` });
          break;
        }
        const selectionReason = buildSelectionReason({
          score: evaluation.score, minScore: currentSettings.min_match_score, verdict: evaluation.verdict,
          matched: evaluation.matched, location: listing.location || '', analysisMode: evaluation.analysisMode,
        });
        const appRow = await Application.create({
          user_id: input.userId, job_id: listing.external_id || '', source: listing.source || '',
          origin: 'automation', title: listing.title || '', company: listing.company || '',
          location: listing.location || '', url: listing.url || '',
          status: currentSettings.mode === 'manual_review_only' ? 'queued' : 'manual_review',
          notes: `Queued by automation. ${selectionReason}`, job_description: listing.description || '',
          match_score: evaluation.score,
        });
        await addApplicationEvent({
          userId: input.userId, applicationId: appRow._id, eventType: 'created', previousStatus: '',
          newStatus: appRow.status, source: 'automation', note: 'Queued for human review by automation.',
        });
        await AutomationQueueItem.create({
          user_id: input.userId, job_listing_id: listing._id, run_id: run._id,
          external_id: listing.external_id || '', source: listing.source || '', title: listing.title || '',
          company: listing.company || '', location: listing.location || '', url: listing.url || '',
          description: listing.description || '', match_score: evaluation.score,
          analysis_mode: evaluation.analysisMode, selection_reason: selectionReason,
          matched_skills: evaluation.matched.slice(0, 12), missing_skills: evaluation.missing.slice(0, 12),
          status: 'pending', application_id: appRow._id,
        });
        stats.queued += 1;
        await logEvent({ userId: input.userId, runId: run._id, level: 'info', event: 'queued', message: `Queued for review: ${listing.title} at ${listing.company} (${evaluation.score}/100).`, jobKey: dedupe });
        emitToUser(input.userId, 'automation:progress', { run_id: String(run._id), discovered: stats.discovered, evaluated: stats.evaluated, queued: stats.queued });
      }
    }

    const finalUpdate = {
      status: interrupted ? interrupted[0] : 'completed',
      ...stats,
      message: interrupted ? interrupted[1] : `Discovery/evaluation run completed for '${effectiveQuery}'.`,
      finished_at: new Date(),
    };
    await AutomationRun.updateOne({ _id: run._id }, { $set: finalUpdate });
    await logEvent({ userId: input.userId, runId: run._id, level: interrupted ? 'warning' : 'info', event: finalUpdate.status, message: finalUpdate.message });
    const finished = await AutomationRun.findById(run._id).lean();
    emitToUser(input.userId, 'automation:completed', { run_id: String(run._id), status: finalUpdate.status, discovered: stats.discovered, evaluated: stats.evaluated, queued: stats.queued });
    return serializeRun(finished as Record<string, any>);
  } catch (error) {
    const update = {
      status: 'failed', ...stats, failed: stats.failed + 1,
      message: `Run failed: ${error instanceof Error ? error.name : 'Error'}`, finished_at: new Date(),
    };
    await AutomationRun.updateOne({ _id: run._id }, { $set: update });
    await logEvent({ userId: input.userId, runId: run._id, level: 'error', event: 'failed', message: update.message });
    emitToUser(input.userId, 'automation:failed', { run_id: String(run._id), message: update.message });
    return serializeRun((await AutomationRun.findById(run._id).lean()) as Record<string, any>);
  } finally {
    await release();
  }
}

export async function runScheduledDiscoveryForAllUsers(input: { query: string; limit: number }) {
  let settingsRows = await AutomationSettings.find({ enabled: true, paused: false, emergency_stop: false }).sort({ created_at: 1 }).lean();
  if (!settingsRows.length) {
    const latest = await AutomationSettings.findOne().sort({ updated_at: -1 }).lean();
    if (latest) settingsRows = [latest];
  }
  const runs: Array<Record<string, any>> = [];
  if (!settingsRows.length) {
    const skipped = await AutomationRun.create({ kind: 'scheduled', status: 'skipped', message: 'No users have automation settings yet.' , finished_at: new Date() });
    return [serializeRun(skipped.toObject())];
  }
  for (const settings of settingsRows) {
    if (!settings.user_id) continue;
    try {
      runs.push(await runDiscoveryAndAutomation({
        userId: String(settings.user_id), query: input.query, limit: input.limit, kind: 'scheduled',
      }));
    } catch (error) {
      const failed = await AutomationRun.create({
        user_id: settings.user_id, kind: 'scheduled', status: 'failed', failed: 1,
        message: `Run failed: ${error instanceof Error ? error.name : 'Error'}`, finished_at: new Date(),
      });
      runs.push(serializeRun(failed.toObject()));
    }
  }
  return runs;
}

export function summarizeScheduledRuns(runs: Array<Record<string, any>>) {
  if (runs.length === 1) return runs[0];
  const statuses = runs.map((r) => r.status);
  let summaryStatus = 'completed';
  if (statuses.every((s) => s === 'failed')) summaryStatus = 'failed';
  else if (statuses.every((s) => s === 'skipped')) summaryStatus = 'skipped';
  else if (statuses.every((s) => ['skipped', 'stopped'].includes(s))) summaryStatus = statuses.includes('stopped') ? 'stopped' : 'skipped';
  const completed = statuses.filter((s) => s === 'completed').length;
  const failed = statuses.filter((s) => s === 'failed').length;
  const skipped = statuses.length - completed - failed;
  const last = runs[runs.length - 1];
  return {
    id: last.id, kind: 'scheduled', status: summaryStatus,
    discovered: runs.reduce((sum, r) => sum + (r.discovered || 0), 0),
    evaluated: runs.reduce((sum, r) => sum + (r.evaluated || 0), 0),
    queued: runs.reduce((sum, r) => sum + (r.queued || 0), 0),
    submitted: 0, failed: runs.reduce((sum, r) => sum + (r.failed || 0), 0),
    message: `Processed ${runs.length} users: ${completed} completed, ${failed} failed, ${skipped} skipped/stopped.`,
    created_at: runs[0].created_at, finished_at: last.finished_at,
  };
}

export async function approveQueueItem(userId: string, itemId: string, targetStatus = 'interested', notes = '') {
  if (!/^[a-f0-9]{24}$/i.test(itemId)) return null;
  const item = await AutomationQueueItem.findOne({ _id: itemId, user_id: userId });
  if (!item) return null;
  let app: any = null;
  if (item.application_id) app = await Application.findOne({ _id: item.application_id, user_id: userId });
  if (!app && item.url) {
    const normU = normalizeUrl(item.url) || item.url;
    const candidates = await Application.find({ user_id: userId });
    app = candidates.find((c) => c.url && normalizeUrl(c.url) === normU) || null;
  }
  const approvalNote = notes.trim();
  if (app) {
    const previous = app.status;
    if (['queued', 'manual_review', 'saved'].includes(app.status) || targetStatus === 'applied') app.status = targetStatus;
    if (targetStatus === 'applied' && !app.applied_date) app.applied_date = new Date().toISOString().slice(0, 10);
    app.origin = app.origin || 'automation';
    if (approvalNote) app.notes = app.notes?.trim() ? `${app.notes}\n\n${approvalNote}` : approvalNote;
    await app.save();
    if (previous !== app.status) {
      await addApplicationEvent({ userId, applicationId: app._id, eventType: 'status_changed', previousStatus: previous, newStatus: app.status, source: 'automation', note: 'Approved from automation review queue.' });
    }
  } else {
    let combinedNote = `Queued by automation. ${item.selection_reason}`.trim();
    if (approvalNote) combinedNote = `${combinedNote}\n\n${approvalNote}`;
    app = await Application.create({
      user_id: userId, job_id: item.external_id, source: item.source, origin: 'automation',
      title: item.title, company: item.company, location: item.location, url: item.url,
      status: targetStatus, notes: combinedNote, job_description: item.description,
      match_score: item.match_score, applied_date: targetStatus === 'applied' ? new Date().toISOString().slice(0, 10) : '',
    });
    await addApplicationEvent({ userId, applicationId: app._id, eventType: 'created', previousStatus: '', newStatus: app.status, source: 'automation', note: 'Approved from automation review queue.' });
  }
  item.status = 'approved';
  item.application_id = app._id;
  await item.save();
  await logEvent({ userId, runId: item.run_id, level: 'info', event: 'queue_approved', message: `Approved ${item.title} at ${item.company} -> tracker (${app.status}).`, jobKey: item.url || item.title });
  return serializeQueueItem(item.toObject());
}

export async function dismissQueueItem(userId: string, itemId: string) {
  if (!/^[a-f0-9]{24}$/i.test(itemId)) return null;
  const item = await AutomationQueueItem.findOne({ _id: itemId, user_id: userId });
  if (!item) return null;
  item.status = 'dismissed';
  await item.save();
  if (item.application_id) {
    await Application.deleteOne({ _id: item.application_id, user_id: userId, origin: 'automation', status: { $in: ['queued', 'manual_review'] } });
  }
  await logEvent({ userId, runId: item.run_id, level: 'info', event: 'queue_dismissed', message: `Dismissed ${item.title} at ${item.company} from review queue.`, jobKey: item.url || item.title });
  return serializeQueueItem(item.toObject());
}

export async function buildStatus(userId?: string | null) {
  const settings = userId ? await getOrCreateSettings(userId) : (await AutomationSettings.findOne().sort({ updated_at: -1 })) || await AutomationSettings.create({ user_id: null });
  const filter: Record<string, unknown> = userId ? { user_id: userId } : {};
  const [recentRunsRaw, pendingItemsRaw, pendingReviewCount, newCount, countsRaw, recentLogsRaw] = await Promise.all([
    AutomationRun.find(filter).sort({ created_at: -1 }).limit(10).lean(),
    AutomationQueueItem.find({ ...filter, status: 'pending' }).sort({ match_score: -1, created_at: -1 }).limit(30).lean(),
    AutomationQueueItem.countDocuments({ ...filter, status: 'pending' }),
    AutomationQueueItem.countDocuments({ ...filter, status: 'pending', created_at: { $gte: new Date(Date.now() - 24 * 3600 * 1000) } }),
    Application.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    AutomationLog.find(filter).sort({ created_at: -1 }).limit(25).lean(),
  ]);
  const statusMap = new Map(countsRaw.map((c) => [String(c._id), Number(c.count)]));
  const recentRuns = recentRunsRaw.map(serializeRun);
  const counts = {
    saved: statusMap.get('saved') || 0, interested: statusMap.get('interested') || 0,
    queued: statusMap.get('queued') || 0, manual_review: statusMap.get('manual_review') || 0,
    applied: statusMap.get('applied') || 0, failed: statusMap.get('failed') || 0,
    pending_review: pendingReviewCount,
  };
  const s = settings.toObject ? settings.toObject() : settings;
  return {
    settings: serializeSettings(s as Record<string, any>),
    last_run: recentRuns[0] || null,
    recent_runs: recentRuns,
    counts,
    queue_size: pendingReviewCount,
    pending_review_count: pendingReviewCount,
    new_opportunities_count: newCount,
    review_queue: pendingItemsRaw.map(serializeQueueItem),
    recent_logs: recentLogsRaw.map((log) => ({
      id: String(log._id), run_id: log.run_id ? String(log.run_id) : null, level: log.level,
      event: log.event, message: log.message, job_key: log.job_key, created_at: log.created_at,
    })),
    worker_note: 'Discovery & evaluation automation finds and scores opportunities against your profile. Nothing is submitted automatically—human review is required in the queue to approve and add roles to your tracker.',
  };
}
