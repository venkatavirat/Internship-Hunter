import { normalizeUrl } from './jobSources.js';

export const MAX_CSV_BYTES = 1_000_000;
export const MAX_CSV_ROWS = 1000;

const CSV_HEADER_ALIASES: Record<string, string> = {
  title: 'title', role: 'title', position: 'title', job_title: 'title',
  company: 'company', company_name: 'company', employer: 'company',
  location: 'location',
  url: 'url', job_url: 'url', link: 'url', posting_url: 'url',
  status: 'status', stage: 'status',
  source: 'source', platform: 'source', origin: 'origin',
  applied_date: 'applied_date', application_date: 'applied_date', date_applied: 'applied_date',
  deadline_date: 'deadline_date', deadline: 'deadline_date',
  follow_up_date: 'follow_up_date', followup_date: 'follow_up_date', follow_up: 'follow_up_date',
  notes: 'notes', description: 'job_description', job_description: 'job_description',
  employment_type: 'employment_type', type: 'employment_type',
  salary_text: 'salary_text', salary: 'salary_text', stipend: 'salary_text',
  resume_used: 'resume_used', resume: 'resume_used', cover_letter: 'cover_letter',
  recruiter_name: 'recruiter_name', contact_name: 'recruiter_name',
  recruiter_email: 'recruiter_email', contact_email: 'recruiter_email',
  next_action: 'next_action', interview_date: 'interview_date',
  assessment_deadline: 'assessment_deadline', match_score: 'match_score', job_id: 'job_id',
};

const STATUS_ALIASES: Record<string, string> = {
  interested: 'interested', preparing: 'preparing', saved: 'saved', queued: 'queued',
  'manual review': 'manual_review', manual_review: 'manual_review', applied: 'applied',
  'application received': 'application_received', application_received: 'application_received', received: 'application_received',
  assessment: 'assessment', interview: 'interview', shortlisted: 'shortlisted', shortlist: 'shortlisted',
  offer: 'offer', offered: 'offer', rejected: 'rejected', withdrawn: 'withdrawn',
  'no response': 'no_response', no_response: 'no_response', failed: 'failed',
};

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const input = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function mapHeader(header: string): string | null {
  const key = header.trim().toLowerCase().replace(/\s+/g, '_');
  return CSV_HEADER_ALIASES[key] || null;
}

function cleanDate(value: string): { value: string; error?: string } {
  const raw = (value || '').trim();
  if (!raw) return { value: '' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { value: '', error: 'Dates must use YYYY-MM-DD format.' };
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return { value: '', error: 'Invalid calendar date.' };
  return { value: raw };
}

export interface CsvRowResult {
  row: number;
  status: 'valid' | 'duplicate' | 'error';
  message: string;
  data?: Record<string, unknown>;
}

export function validateCsvRows(text: string, existing: Array<{ url: string; title: string; company: string }>) {
  const table = parseCsv(text);
  if (table.length < 2) throw new Error('CSV must include a header row and at least one data row.');
  if (table.length - 1 > MAX_CSV_ROWS) throw new Error(`CSV has too many rows (max ${MAX_CSV_ROWS}).`);
  const headers = table[0].map(mapHeader);
  if (!headers.some((h) => h === 'title' || h === 'company' || h === 'url')) {
    throw new Error('CSV header must include at least one of: title, company, url.');
  }
  const existingUrls = new Set(existing.map((e) => normalizeUrl(e.url)).filter(Boolean));
  const existingTc = new Set(existing.map((e) => `${e.title.trim().toLowerCase()}::${e.company.trim().toLowerCase()}`).filter((k) => !k.startsWith('::')));
  const seenUrls = new Set<string>();
  const seenTc = new Set<string>();
  const results: CsvRowResult[] = [];

  for (let i = 1; i < table.length; i += 1) {
    const values = table[i];
    const record: Record<string, string> = {};
    headers.forEach((key, idx) => {
      if (key) record[key] = (values[idx] || '').trim();
    });
    const rowNumber = i + 1;
    const title = record.title || '';
    const company = record.company || '';
    const url = normalizeUrl(record.url || '') || (record.url || '');
    if (!title && !company && !url) {
      results.push({ row: rowNumber, status: 'error', message: 'Row has no title, company, or URL.' });
      continue;
    }
    const errors: string[] = [];
    const applied = cleanDate(record.applied_date || '');
    const deadline = cleanDate(record.deadline_date || '');
    const followUp = cleanDate(record.follow_up_date || '');
    for (const [label, parsed] of [['applied_date', applied], ['deadline_date', deadline], ['follow_up_date', followUp]] as const) {
      if (parsed.error) errors.push(`${label}: ${parsed.error}`);
    }
    const rawStatus = (record.status || '').trim().toLowerCase();
    let status = 'interested';
    if (rawStatus) {
      const mapped = STATUS_ALIASES[rawStatus];
      if (!mapped) errors.push(`Unsupported status '${record.status}'.`);
      else status = mapped;
    }
    let matchScore: number | null = null;
    if (record.match_score) {
      const n = Number(record.match_score);
      if (!Number.isFinite(n) || n < 0 || n > 100) errors.push('match_score must be a number between 0 and 100.');
      else matchScore = Math.round(n);
    }
    if (record.recruiter_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(record.recruiter_email)) {
      errors.push('recruiter_email is not a valid email address.');
    }
    if (errors.length) {
      results.push({ row: rowNumber, status: 'error', message: errors.join(' ') });
      continue;
    }
    const tc = `${title.toLowerCase()}::${company.toLowerCase()}`;
    const hasTc = Boolean(title && company);
    if ((url && (existingUrls.has(url) || seenUrls.has(url))) || (hasTc && (existingTc.has(tc) || seenTc.has(tc)))) {
      results.push({ row: rowNumber, status: 'duplicate', message: 'Duplicate of an existing application or an earlier CSV row.' });
      if (url) seenUrls.add(url);
      if (hasTc) seenTc.add(tc);
      continue;
    }
    if (url) seenUrls.add(url);
    if (hasTc) seenTc.add(tc);
    results.push({
      row: rowNumber,
      status: 'valid',
      message: 'Ready to import.',
      data: {
        title, company, location: record.location || '', url,
        status, source: record.source || '', origin: 'csv',
        applied_date: applied.value, deadline_date: deadline.value, follow_up_date: followUp.value,
        notes: record.notes || '', job_description: record.job_description || '',
        employment_type: record.employment_type || '', salary_text: record.salary_text || '',
        resume_used: record.resume_used || '', cover_letter: record.cover_letter || '',
        recruiter_name: record.recruiter_name || '', recruiter_email: record.recruiter_email || '',
        next_action: record.next_action || '', interview_date: record.interview_date || '',
        assessment_deadline: record.assessment_deadline || '', match_score: matchScore,
        job_id: record.job_id || '',
      },
    });
  }
  return {
    total_rows: results.length,
    valid_count: results.filter((r) => r.status === 'valid').length,
    duplicate_count: results.filter((r) => r.status === 'duplicate').length,
    error_count: results.filter((r) => r.status === 'error').length,
    rows: results,
  };
}
