import { ApplicationEvent } from '../models/index.js';

export const STATUS_RANK: Record<string, number> = {
  interested: 0, preparing: 0, saved: 0, queued: 0, manual_review: 0,
  applied: 1, no_response: 1, application_received: 2, assessment: 3, interview: 4,
  shortlisted: 5, offer: 6, rejected: 7, withdrawn: 7, failed: 7,
};
export const TERMINAL_STATUSES = new Set(['rejected', 'withdrawn', 'failed']);
export const INTERESTED_STATUSES = new Set(['interested', 'preparing', 'saved', 'queued', 'manual_review']);
export const SUBMITTED_STATUSES = new Set(['applied', 'application_received', 'assessment', 'interview', 'shortlisted', 'offer', 'rejected', 'withdrawn', 'no_response']);
export const RESPONDED_STATUSES = new Set(['application_received', 'assessment', 'interview', 'shortlisted', 'offer', 'rejected']);
export const PENDING_RESPONSE_STATUSES = new Set(['applied', 'no_response']);
export const INACTIVE_STATUSES = new Set(['rejected', 'withdrawn', 'failed']);

export function statusRank(status?: string | null): number {
  return STATUS_RANK[(status || '').trim().toLowerCase()] ?? 0;
}

export function shouldAdvanceStatus(currentStatus: string, newStatus: string): boolean {
  const current = (currentStatus || '').trim().toLowerCase();
  const next = (newStatus || '').trim().toLowerCase();
  if (!next || next === current) return false;
  if (TERMINAL_STATUSES.has(current)) return false;
  return statusRank(next) > statusRank(current);
}

export async function addApplicationEvent(input: {
  userId: unknown; applicationId: unknown; eventType: string; previousStatus?: string;
  newStatus?: string; source?: string; emailMessageId?: unknown; note?: string; occurredAt?: Date;
}) {
  return ApplicationEvent.create({
    user_id: input.userId,
    application_id: input.applicationId,
    event_type: input.eventType,
    previous_status: input.previousStatus || '',
    new_status: input.newStatus || '',
    source: input.source || 'manual',
    email_message_id: input.emailMessageId || null,
    note: (input.note || '').slice(0, 4000),
    occurred_at: input.occurredAt || new Date(),
  });
}

export function serializeEvent(event: Record<string, any>) {
  return {
    id: String(event._id ?? event.id),
    application_id: String(event.application_id),
    event_type: event.event_type || 'updated',
    previous_status: event.previous_status || '',
    new_status: event.new_status || '',
    source: event.source || 'manual',
    email_message_id: event.email_message_id ? String(event.email_message_id) : null,
    note: event.note || '',
    occurred_at: event.occurred_at,
    created_at: event.created_at,
  };
}

export function serializeApplication(app: Record<string, any>, extra: Record<string, unknown> = {}) {
  const { _id, __v, user_id, legacy_id, ...rest } = app;
  return { id: String(_id), ...rest, ...extra };
}

function parseDateOnly(value?: string | null): Date | null {
  if (!value) return null;
  const match = String(value).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

function recordDate(row: Record<string, any>): Date | null {
  const applied = parseDateOnly(row.applied_date);
  if (applied) return applied;
  if (row.created_at) {
    const c = new Date(row.created_at);
    return new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate()));
  }
  return null;
}

export function computeApplicationStats(rows: Array<Record<string, any>>, events: Array<Record<string, any>> = []) {
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = today.getUTCDay() || 7;
  const weekStart = new Date(today.getTime() - (day - 1) * 86400000);
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const statusOf = (r: Record<string, any>) => String(r.status || '');
  const countStatus = (s: string) => rows.filter((r) => statusOf(r) === s).length;

  const eventsByApp = new Map<string, Set<string>>();
  for (const event of events) {
    if (!event.new_status) continue;
    const key = String(event.application_id);
    if (!eventsByApp.has(key)) eventsByApp.set(key, new Set());
    eventsByApp.get(key)!.add(String(event.new_status));
  }
  const anyStatus = (r: Record<string, any>, set: Set<string>) => set.has(statusOf(r)) || [...(eventsByApp.get(String(r._id)) || [])].some((s) => set.has(s));
  const submittedTotal = rows.filter((r) => anyStatus(r, SUBMITTED_STATUSES)).length;
  const respondedTotal = rows.filter((r) => anyStatus(r, RESPONDED_STATUSES)).length;
  const responseRate = submittedTotal > 0 ? Math.round((respondedTotal / submittedTotal) * 1000) / 10 : 0;
  const interviewReached = rows.filter((r) => statusOf(r) in ['interview', 'shortlisted', 'offer'] || ['interview', 'shortlisted', 'offer'].some((s) => eventsByApp.get(String(r._id))?.has(s))).length;
  const offerReached = rows.filter((r) => statusOf(r) === 'offer' || eventsByApp.get(String(r._id))?.has('offer')).length;
  const interviewConversion = submittedTotal > 0 ? Math.round((interviewReached / submittedTotal) * 1000) / 10 : 0;
  const offerConversion = submittedTotal > 0 ? Math.round((offerReached / submittedTotal) * 1000) / 10 : 0;

  let weekCount = 0; let monthCount = 0; let upcoming = 0; let overdue = 0;
  for (const row of rows) {
    const rec = recordDate(row);
    if (rec && rec >= weekStart) weekCount += 1;
    if (rec && rec >= monthStart) monthCount += 1;
    if (!row.follow_up_date || row.follow_up_done || INACTIVE_STATUSES.has(statusOf(row))) continue;
    const due = parseDateOnly(row.follow_up_date);
    if (!due) continue;
    if (due < today) overdue += 1; else upcoming += 1;
  }
  return {
    total: rows.length,
    active: rows.filter((r) => !INACTIVE_STATUSES.has(statusOf(r))).length,
    interested: rows.filter((r) => INTERESTED_STATUSES.has(statusOf(r))).length,
    preparing: countStatus('preparing'),
    applied: countStatus('applied'),
    application_received: countStatus('application_received'),
    assessment: countStatus('assessment'),
    interviews: countStatus('interview'),
    shortlisted: countStatus('shortlisted'),
    offers: countStatus('offer'),
    rejected: countStatus('rejected'),
    withdrawn: countStatus('withdrawn'),
    no_response: countStatus('no_response'),
    submitted_total: submittedTotal,
    responded_total: respondedTotal,
    response_rate: responseRate,
    applied_this_week: weekCount,
    applied_this_month: monthCount,
    pending_responses: rows.filter((r) => PENDING_RESPONSE_STATUSES.has(statusOf(r))).length,
    interview_conversion_rate: interviewConversion,
    offer_conversion_rate: offerConversion,
    upcoming_follow_ups: upcoming,
    overdue_follow_ups: overdue,
  };
}
