/**
 * Deterministic, read-only classification of application-related emails.
 * Email bodies are untrusted data. No AI provider is called and no instructions
 * contained in an email are executed.
 */
const PLATFORM_PATTERNS: Array<[string, string]> = [
  ['linkedin', 'LinkedIn'], ['internshala', 'Internshala'], ['wellfound', 'Wellfound'], ['angel.co', 'Wellfound'],
  ['indeed', 'Indeed'], ['unstop', 'Unstop'], ['naukri', 'Naukri'], ['greenhouse', 'Greenhouse'],
  ['lever.co', 'Lever'], ['myworkdayjobs', 'Workday'], ['workday', 'Workday'], ['smartrecruiters', 'SmartRecruiters'],
  ['ashbyhq', 'Ashby'], ['taleo', 'Taleo'], ['icims', 'iCIMS'],
];
const ALERT_SUBJECTS = ['job alert', 'jobs for you', 'recommended jobs', 'new jobs', 'job recommendations', 'similar jobs', 'weekly digest', 'daily digest', 'newsletter', 'jobs matching', 'top job picks', 'hiring now', 'open roles near you'];
const PROMO_TERMS = ['unsubscribe from job alerts', 'manage job alerts', 'upgrade to premium', 'limited time offer', 'special discount', 'webinar', 'newsletter'];
const CONTEXT_TERMS = ['application', 'applied', 'applying', 'candidacy', 'candidate', 'recruitment', 'hiring process', 'interview', 'assessment', 'shortlist', 'offer', 'position', 'internship'];

function norm(value: string): string { return String(value || '').replace(/\s+/g, ' ').trim(); }
function lower(value: string): string { return norm(value).toLowerCase(); }
function containsAny(text: string, terms: readonly string[]): boolean { return terms.some((t) => text.includes(t)); }
function sourceText(parts: string[]): string { return parts.filter(Boolean).join('\n').slice(0, 30000); }

export function detectPlatform(sender: string, body: string): string {
  const hay = `${sender} ${body}`.toLowerCase();
  for (const [needle, label] of PLATFORM_PATTERNS) if (hay.includes(needle)) return label;
  const parts = sender.toLowerCase().split('@');
  const dom = parts.length > 1 ? parts[1] : '';
  if (dom && !['gmail.com', 'outlook.com', 'yahoo.com', 'hotmail.com'].some((x) => dom.endsWith(x))) {
    const base = dom.split('.')[0];
    if (base) return base.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return '';
}

function extractCompany(subject: string, body: string, sender: string, platform: string): string {
  const combined = `${subject}\n${body}`;
  const patterns = [
    /(?:thank you|thanks) for applying (?:to|at) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| for |$)/i,
    /(?:application|applied) (?:to|at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| for |$)/i,
    /(?:position|role|opportunity|internship) (?:at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| has | was | is | for |$)/i,
    /([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,60}?) (?:has received|received) your application/i,
    /your application (?:to|at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]| for |$)/i,
    /application (?:for|to) [^.\n]{1,80}? (?:at|with) ([A-Za-z0-9][A-Za-z0-9&.\-' ]{1,80}?)(?:[.,!\n]|$)/i,
  ];
  for (const source of [subject, combined]) {
    for (const pattern of patterns) {
      const match = source.match(pattern);
      if (match) {
        const candidate = norm(match[1]).replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '');
        const banned = ['you', 'your', 'us', 'our team', 'the team', 'the role', 'this role'];
        if (candidate && !banned.includes(candidate.toLowerCase()) && candidate.length <= 80 && !/\b(application|position|role|internship|email|team|received|submitted|has|was)\b/i.test(candidate)) return candidate;
      }
    }
  }
  const display = sender.split('<')[0].trim().replace(/^"|"$/g, '');
  if (display && !display.includes('@')) {
    const cleaned = norm(display.replace(/\b(careers?|recruiting|recruitment|talent|hr|jobs?|notifications?|team|no[- ]?reply)\b/gi, '')).replace(/^[-–—,\s]+|[-–—,\s]+$/g, '');
    if (cleaned.length >= 2 && cleaned.length <= 80) return cleaned;
  }
  return '';
}

function extractTitle(subject: string, body: string): string {
  const combined = `${subject}\n${body}`;
  const patterns = [
    /(?:for|regarding|about) the ([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90}?) (?:position|role|internship|opening|opportunity)\b/i,
    /application for (?:the )?([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90}?)(?: at | with |[.,!\n]|$)/i,
    /(?:position|role|title)\s*:\s*([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90})/i,
    /your application for ([A-Za-z0-9][A-Za-z0-9 /+.#&()\-]{1,90}?)(?: at | with | has | was |[.,!\n]|$)/i,
  ];
  for (const source of [subject, combined]) {
    for (const pattern of patterns) {
      const match = source.match(pattern);
      if (match) {
        const candidate = norm(match[1]).replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '');
        if (candidate.length >= 2 && candidate.length <= 100 && !/\b(application|company|team)\b/i.test(candidate)) return candidate;
      }
    }
  }
  return '';
}

function extractUrls(body: string): string[] {
  const urls: string[] = [];
  for (const raw of String(body || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || []) {
    const url = raw.replace(/[.,;:!?)]+$/, '');
    const low = url.toLowerCase();
    if (['unsubscribe', 'email-preference', 'privacy-policy', 'list-manage', 'tracking', 'pixel'].some((s) => low.includes(s))) continue;
    if (!urls.includes(url)) urls.push(url.slice(0, 1500));
    if (urls.length >= 5) break;
  }
  return urls;
}

function normalizeExtractedDate(value: string): string {
  const raw = norm(value);
  if (!raw) return '';
  const cleaned = raw.replace(/^[A-Za-z]+day,?\s*/i, '').replace(/\bSept\b/i, 'Sep');
  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  const iso = raw.match(/\d{4}-\d{2}-\d{2}/);
  return iso ? iso[0] : raw.slice(0, 64);
}

function extractDateNear(text: string, keywordPattern: RegExp): string {
  const datePattern = /((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?[a-z]*day?,?\s*)?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?)|(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})|(\d{4}-\d{2}-\d{2})/i;
  const global = new RegExp(keywordPattern.source, 'gi');
  for (const match of String(text || '').matchAll(global)) {
    const windowText = text.slice(match.index || 0, (match.index || 0) + 220);
    const dateMatch = windowText.match(datePattern);
    if (dateMatch) {
      const value = dateMatch[0];
      if (/\d/.test(value)) return normalizeExtractedDate(value);
    }
  }
  return '';
}

export interface EmailClassification {
  classification: string;
  confidence: number;
  confidence_band: 'high' | 'medium' | 'low';
  suggested_status: string;
  application_related: boolean;
  reason: string;
  platform: string;
  extracted: {
    company: string; title: string; platform: string; job_url: string; application_date: string;
    assessment_date: string; interview_date: string; deadline: string; sender: string; sender_name: string; subject: string;
  };
}

export function classifyEmail(input: { subject?: string; body?: string; sender?: string; sender_name?: string; received_at?: Date | null }): EmailClassification {
  const subject = norm(input.subject || '').slice(0, 500);
  const body = String(input.body || '').slice(0, 30000);
  const sender = norm(input.sender || '').slice(0, 320);
  const senderName = norm(input.sender_name || '').slice(0, 200);
  const text = sourceText([subject, body]);
  const low = lower(text);
  const subjectLow = subject.toLowerCase();
  const platform = detectPlatform(`${sender} ${body}`, body);
  const hasContext = containsAny(low, CONTEXT_TERMS);
  const isAlert = containsAny(subjectLow, ALERT_SUBJECTS) || containsAny(low.slice(0, 1200), PROMO_TERMS);
  const confirmationLike = containsAny(low, ['thank you for applying', 'application received', 'received your application', 'application submitted', 'successfully applied', 'application confirmation', 'we have received your application']);

  let classification = 'unrelated';
  let confidence = 0.15;
  let suggestedStatus = '';
  let reason = 'No application-related evidence found.';
  let applicationRelated = false;
  const setResult = (cls: string, conf: number, status: string, why: string) => {
    classification = cls; confidence = conf; suggestedStatus = status; reason = why; applicationRelated = true;
  };

  const rejectionTerms = ['regret to inform', 'not moving forward', 'will not be moving forward', 'unfortunately, we', 'application was unsuccessful', 'not selected', 'decided to move forward with other candidates', 'not shortlisted', 'cannot offer you', 'application has been rejected', 'unsuccessful application'];
  const offerTerms = ['offer letter', 'job offer', 'offer of employment', 'pleased to offer', 'delighted to offer', 'offer for the position', 'we are offering you', 'congratulations, you have been selected', 'congratulations! you have been selected'];
  const assessmentTerms = ['online assessment', 'coding assessment', 'assessment invitation', 'aptitude test', 'coding challenge', 'online test', 'take-home assignment', 'hackerrank', 'assessment link', 'invite you to complete the assessment', 'schedule your assessment', 'assessment round', 'technical assessment'];
  const interviewTerms = ['interview invitation', 'invite you for an interview', 'invited for an interview', 'schedule your interview', 'interview scheduled', 'reschedule your interview', 'interview round', 'technical interview', 'phone screen', 'zoom interview', 'interview call', 'interview availability', 'invitation to interview'];
  const shortlistTerms = ['shortlisted', 'shortlist', 'selected for the next round', 'selected for next round', 'moved to the next round', 'advance to the next round'];
  const receivedTerms = ['application received', 'received your application', 'have received your application', 'acknowledge receipt of your application', 'application has been received', 'receipt of your application', 'thanks for applying', 'thank you for your application'];
  const confirmationTerms = ['thank you for applying', 'thanks for applying', 'application submitted', 'successfully applied', 'application confirmation', 'your application was submitted', 'we have received your application for', 'application sent'];
  const infoTerms = ['additional information', 'provide additional documents', 'upload your transcript', 'request for information', 'clarification regarding your application', 'complete your application', 'submit the following documents'];

  if (containsAny(low, offerTerms) && hasContext) setResult('offer', 0.96, 'offer', 'Detected offer language.');
  else if (containsAny(low, rejectionTerms) && (hasContext || low.includes('application') || low.includes('candidate'))) setResult('rejection', 0.92, 'rejected', 'Detected rejection language.');
  else if (containsAny(low, assessmentTerms) && hasContext) setResult('assessment_invitation', 0.9, 'assessment', 'Detected assessment invitation.');
  else if (containsAny(low, interviewTerms) && hasContext) setResult('interview_invitation', 0.9, 'interview', 'Detected interview invitation or scheduling message.');
  else if (containsAny(low, shortlistTerms) && hasContext) setResult('shortlisted', 0.88, 'shortlisted', 'Detected shortlisting language.');
  else if (containsAny(low, infoTerms) && hasContext) setResult('information_request', 0.82, 'application_received', 'Detected a request for more information.');
  else if (containsAny(low, receivedTerms) && hasContext) setResult('application_received', 0.9, 'application_received', 'Detected an application acknowledgement.');
  else if (containsAny(low, confirmationTerms) && hasContext) setResult('application_confirmation', 0.88, 'applied', 'Detected an application submission confirmation.');
  else if (hasContext && !isAlert) setResult('application_update', 0.6, '', 'Mentions an application or hiring process without a clear status.');

  if (isAlert && !confirmationLike) {
    const alertCls = containsAny(subjectLow, ALERT_SUBJECTS) || low.includes('job alert') ? 'job_alert' : 'promotion';
    classification = alertCls; confidence = alertCls === 'job_alert' ? 0.12 : 0.2;
    suggestedStatus = ''; applicationRelated = false;
    reason = 'Job alert, newsletter, or promotional message ignored.';
  }
  if (classification === 'unrelated' && !hasContext && !isAlert) { confidence = 0.1; reason = 'No application-related evidence found.'; }
  const band: 'high' | 'medium' | 'low' = confidence >= 0.8 ? 'high' : confidence >= 0.5 ? 'medium' : 'low';

  const company = applicationRelated ? extractCompany(subject, body, sender, platform) : '';
  const title = applicationRelated ? extractTitle(subject, body) : '';
  const urls = applicationRelated ? extractUrls(body) : [];
  const jobUrl = urls.find((u) => ['job', 'career', 'apply', 'position', 'role', 'intern', 'greenhouse', 'lever', 'workday'].some((k) => u.toLowerCase().includes(k))) || urls[0] || '';
  const interviewDate = classification === 'interview_invitation' ? extractDateNear(body, /interview/i) : '';
  const assessmentDate = classification === 'assessment_invitation' ? extractDateNear(body, /assessment|online test|coding challenge|deadline/i) : '';
  const deadline = applicationRelated ? extractDateNear(body, /deadline|due by|complete by|submit by|before/i) : '';
  let applicationDate = '';
  if (['application_confirmation', 'application_received'].includes(classification)) {
    const match = body.match(/(?:applied on|application date|submitted on)\s*:?\s*([A-Za-z0-9, /\-]{6,30})/i);
    if (match) applicationDate = normalizeExtractedDate(match[1]);
    if (!applicationDate && input.received_at) applicationDate = new Date(input.received_at).toISOString().slice(0, 10);
  }
  return {
    classification,
    confidence: Math.round(confidence * 100) / 100,
    confidence_band: band,
    suggested_status: suggestedStatus,
    application_related: applicationRelated,
    reason,
    platform,
    extracted: {
      company, title, platform, job_url: jobUrl, application_date: applicationDate,
      assessment_date: assessmentDate, interview_date: interviewDate, deadline,
      sender, sender_name: senderName, subject,
    },
  };
}
