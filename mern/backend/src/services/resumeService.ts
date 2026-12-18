import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import {
  AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun,
} from 'docx';
import mammoth from 'mammoth';
import { anyProviderConfigured } from './ai/policy.js';
import { chatJsonWithMeta } from './ai/service.js';
import { AIServiceError, redact } from './ai/utils.js';
import { ALGORITHM_VERSION, computeMatch, extractJdDetails } from './matchingService.js';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse') as (data: Buffer) => Promise<{ text: string; numpages: number }>;

export const MAX_RESUME_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_DOCX_XML_BYTES = 10 * 1024 * 1024;

export class ScannedPDFError extends Error {
  constructor() {
    super('No selectable text was found in this PDF (it appears to be a scanned or image-based PDF). Built-in OCR is unavailable; paste your resume text manually or upload a text-based PDF, DOCX, or TXT file.');
    this.name = 'ScannedPDFError';
  }
}

export async function extractTextFromPdf(data: Buffer): Promise<string> {
  if (!data.length) return '';
  const parsed = await pdfParse(data);
  const text = String(parsed.text || '')
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join('\n');
  if (!text && (parsed.numpages || 0) > 0) throw new ScannedPDFError();
  return text;
}

export async function extractTextFromDocx(data: Buffer): Promise<string> {
  if (!data.length) return '';
  // Basic zip-bomb guard: reject absurd compressed payloads before parsing.
  if (data.length > MAX_RESUME_UPLOAD_BYTES) throw new Error('DOCX file is too large');
  try {
    const result = await mammoth.extractRawText({ buffer: data });
    return String(result.value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join('\n');
  } catch (error) {
    throw new Error(`Invalid DOCX: ${error instanceof Error ? error.name : 'Error'}`);
  }
}

const SECTION_HINTS: Record<string, string[]> = {
  education: ['education', 'academic', 'academic background', 'university', 'college', 'degree'],
  skills: ['skills', 'technical skills', 'technologies', 'stack', 'core competencies', 'tools'],
  projects: ['projects', 'project experience', 'academic projects', 'personal projects'],
  experience: ['experience', 'work experience', 'employment', 'internship', 'internships', 'work history', 'relevant experience'],
  certifications: ['certifications', 'certificates', 'licenses', 'licenses & certifications', 'courses'],
};

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const URL_RE = /https?:\/\/[^\s)]+|(?:www\.)[^\s)]+|(?:github\.com\/[^\s)]+)|(?:linkedin\.com\/[^\s)]+)/gi;

function lines(text: string): string[] {
  return String(text || '').replace(/\r/g, '\n').split('\n').map((line) => line.replace(/\s+/g, ' ').trim().replace(/^[\s\t\-?*]+|[\s\t\-?*]+$/g, ''));
}

function sectionName(line: string): string | null {
  const low = line.toLowerCase().trim().replace(/:$/, '');
  for (const [name, hints] of Object.entries(SECTION_HINTS)) {
    if (low === name || hints.includes(low) || hints.some((h) => low.startsWith(`${h}:`))) return name;
  }
  return null;
}

function uniq(items: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.toLowerCase();
    if (key && !seen.has(key)) { seen.add(key); out.push(item.slice(0, 300)); }
  }
  return out.slice(0, 40);
}

export function extractStructuredProfile(text: string) {
  const rawLines = lines(text);
  const nonEmpty = rawLines.filter(Boolean);
  const warnings: string[] = [];
  if (!nonEmpty.length) {
    return { name: '', email: '', phone: '', location: '', education: [], skills: [], projects: [], experience: [], certifications: [], links: [], warnings: ['No text found to extract.'] };
  }
  let name = '';
  for (const line of nonEmpty.slice(0, 5)) {
    if (EMAIL_RE.test(line) || PHONE_RE.test(line)) { EMAIL_RE.lastIndex = 0; PHONE_RE.lastIndex = 0; continue; }
    EMAIL_RE.lastIndex = 0; PHONE_RE.lastIndex = 0;
    if (line.length <= 60 && line.split(/\s+/).length >= 1 && line.split(/\s+/).length <= 6 && !/\d/.test(line)) { name = line; break; }
  }
  if (!name) { name = nonEmpty[0].slice(0, 80); warnings.push('Name was guessed from the first line; please verify.'); }
  const emails = String(text || '').match(EMAIL_RE) || [];
  const phones = (String(text || '').match(PHONE_RE) || []).filter((p) => p.replace(/\D/g, '').length >= 8);
  const links: string[] = [];
  const seenLinks = new Set<string>();
  for (const raw of String(text || '').match(URL_RE) || []) {
    const link = raw.replace(/[.,;]+$/, '');
    if (!seenLinks.has(link.toLowerCase())) { seenLinks.add(link.toLowerCase()); links.push(link); }
  }
  const sections: Record<string, string[]> = Object.fromEntries(Object.keys(SECTION_HINTS).map((k) => [k, []]));
  let current: string | null = null;
  for (const line of rawLines) {
    if (!line) continue;
    const sec = sectionName(line);
    if (sec) { current = sec; continue; }
    if (current) sections[current].push(line);
  }
  if (!sections.skills.length) {
    for (const line of nonEmpty) {
      const low = line.toLowerCase();
      if (low.startsWith('skills') && line.includes(':')) {
        sections.skills = line.split(':').slice(1).join(':').split(/[,|/?]/).map((s) => s.trim()).filter(Boolean);
        break;
      }
    }
  } else {
    const parsed: string[] = [];
    for (const entry of sections.skills) {
      const cleaned = entry.includes(':') && entry.split(':')[0].length <= 24 ? entry.split(':').slice(1).join(':') : entry;
      const parts = cleaned.split(/[,|•·]+/).map((s) => s.trim()).filter(Boolean);
      parsed.push(...(parts.length ? parts : [cleaned.trim()]));
    }
    sections.skills = parsed;
  }
  if (!sections.education.length) warnings.push('No education section detected; please fill manually.');
  if (!sections.skills.length) warnings.push('No skills section detected; please fill manually.');
  return {
    name,
    email: emails[0] || '',
    phone: phones[0]?.trim() || '',
    location: '',
    education: uniq(sections.education),
    skills: uniq(sections.skills),
    projects: uniq(sections.projects),
    experience: uniq(sections.experience),
    certifications: uniq(sections.certifications),
    links: uniq(links),
    warnings,
  };
}

/** Simple LCS-based line diff preserving order for added/removed lines. */
export function compareResumeTexts(left: string, right: string): { added_lines: string[]; removed_lines: string[] } {
  const a = lines(left).filter(Boolean);
  const b = lines(right).filter(Boolean);
  const m = a.length; const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const added: string[] = [];
  const removed: string[] = [];
  let i = 0; let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { removed.push(a[i]); i += 1; }
    else { added.push(b[j]); j += 1; }
  }
  while (i < m) { removed.push(a[i]); i += 1; }
  while (j < n) { added.push(b[j]); j += 1; }
  return { added_lines: added.slice(0, 80), removed_lines: removed.slice(0, 80) };
}

export function prioritizeVerifiedProfileSections(sections: Array<[string, string]>, targetText: string): Array<[string, string]> {
  const stopWords = new Set(['and', 'are', 'for', 'from', 'has', 'have', 'into', 'our', 'the', 'their', 'this', 'that', 'with', 'you', 'your', 'will', 'who', 'what', 'when']);
  const terms = new Set((String(targetText || '').toLowerCase().match(/[a-z0-9+#.]{2,}/g) || []).filter((w) => !stopWords.has(w)));
  const indexed = sections.map(([title, content], index) => ({ index, title, content: content.trim() })).filter((s) => s.content);
  if (!terms.size) return indexed.map((s) => [s.title, s.content]);
  indexed.sort((x, y) => {
    const xWords = new Set((x.content.toLowerCase().match(/[a-z0-9+#.]{2,}/g) || []));
    const yWords = new Set((y.content.toLowerCase().match(/[a-z0-9+#.]{2,}/g) || []));
    const xOverlap = [...xWords].filter((w) => terms.has(w)).length;
    const yOverlap = [...yWords].filter((w) => terms.has(w)).length;
    return yOverlap - xOverlap || x.index - y.index;
  });
  return indexed.map((s) => [s.title, s.content]);
}

const RESUME_SYSTEM = `You are a resume assistant for internship applications.
Return ONLY a JSON object. No markdown.
Be truthful: never invent experience, degrees, metrics, employers, or technologies the candidate did not provide.
Only rephrase or emphasize existing content and suggest gaps as TODOs.
Schema:
{
  "tailored_summary": "string",
  "suggested_bullets": ["string"],
  "keywords_to_add": ["string"],
  "formatting_tips": ["string"]
}`;

function deterministicResumeAssist(payload: { resume_text: string; job_description: string; target_role?: string }, warning: string) {
  const jd = extractJdDetails(payload.job_description, payload.target_role || '');
  const structured = extractStructuredProfile(payload.resume_text);
  const profileData = {
    skills: structured.skills.join(', '), resume_text: payload.resume_text,
    education: structured.education.join('\n'), projects: structured.projects.join('\n'),
    experience: structured.experience.join('\n'), certifications: structured.certifications.join('\n'),
  };
  const jobData = {
    title: jd.role_title || payload.target_role || '', description: payload.job_description,
    required_skills: jd.required_skills || [], preferred_skills: jd.preferred_skills || [], tags: jd.keywords || [],
  };
  const match = computeMatch(profileData, jobData);
  const matched = match.matching_skills || [];
  const missingReq = match.missing_required_skills || [];
  const missingPref = match.missing_preferred_skills || [];
  const roleLabel = jd.role_title || payload.target_role || 'this role';
  const summary = matched.length
    ? `Candidate targeting ${roleLabel} with demonstrated experience in ${matched.slice(0, 6).join(', ')} evidenced in the provided resume.`
    : `Candidate targeting ${roleLabel}. Review your resume to highlight relevant coursework, projects, or tools that match the posting.`;
  const bullets: string[] = [];
  for (const ev of (match.relevant_projects || []).slice(0, 2)) bullets.push(`Emphasize verified project evidence: ${ev}`);
  for (const ev of (match.relevant_experience || []).slice(0, 2)) bullets.push(`Emphasize verified experience: ${ev}`);
  if (!bullets.length && matched.length) bullets.push(`Lead your top bullets with concrete outcomes using ${matched.slice(0, 4).join(', ')}.`);
  if (missingReq.length) bullets.push(`TODO (only if true): add verified projects or coursework demonstrating ${missingReq.slice(0, 5).join(', ')}.`);
  if (!bullets.length) bullets.push('Start each bullet with an action verb, what you built, tools used, and measurable outcome.');
  const keywordsToAdd = [...new Set([...missingReq, ...missingPref])].slice(0, 10);
  const formattingTips = [
    'Keep the resume to 1 page for internship applications with clear Education, Skills, Projects, and Experience headings.',
    "Only add keywords from 'Keywords to add' if you have verifiable coursework, project, or work evidence for them.",
  ];
  if (!structured.skills.length) formattingTips.push('Add an explicit Technical Skills section so automated screeners and match scoring can verify your stack.');
  return {
    tailored_summary: summary, suggested_bullets: bullets, keywords_to_add: keywordsToAdd,
    formatting_tips: formattingTips,
    analysis_mode: 'deterministic', ai_used: false, model_used: ALGORITHM_VERSION,
    provider_used: 'rule_based',
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_cost_inr: 0 },
    caution: 'Review every suggestion. Do not add claims you cannot defend.',
    warning,
  };
}

function validateResumePayload(raw: Record<string, unknown>): void {
  const summary = String(raw.tailored_summary || '').trim();
  const bullets = raw.suggested_bullets;
  if (!summary && (!Array.isArray(bullets) || !bullets.length)) throw new Error('AI response contained no usable resume suggestions');
  if ('suggested_bullets' in raw && !Array.isArray(raw.suggested_bullets)) throw new Error('AI response has an invalid suggested_bullets field');
  if ('keywords_to_add' in raw && !Array.isArray(raw.keywords_to_add)) throw new Error('AI response has an invalid keywords_to_add field');
}

export async function assistResume(payload: { resume_text: string; job_description: string; target_role?: string }) {
  if (!anyProviderConfigured()) {
    return deterministicResumeAssist(payload, 'No free AI provider is configured; showing rule-based resume tailoring suggestions grounded in your resume.');
  }
  const user = `TARGET ROLE:\n${payload.target_role || '(not specified)'}\n\nJOB DESCRIPTION:\n${payload.job_description}\n\nCANDIDATE RESUME:\n${payload.resume_text}\n\nProduce tailored, truthful resume assistance. If the resume lacks evidence for a requirement, suggest how to frame existing related experience or mark it as a gap/TODO; do not fabricate.`;
  try {
    const result = await chatJsonWithMeta(RESUME_SYSTEM, user, { task: 'resume_tailoring', validator: validateResumePayload });
    const raw = result.data;
    return {
      tailored_summary: String(raw.tailored_summary || ''),
      suggested_bullets: (Array.isArray(raw.suggested_bullets) ? raw.suggested_bullets : []).map(String).filter((s) => s.trim()),
      keywords_to_add: (Array.isArray(raw.keywords_to_add) ? raw.keywords_to_add : []).map(String).filter((s) => s.trim()),
      formatting_tips: (Array.isArray(raw.formatting_tips) ? raw.formatting_tips : []).map(String).filter((s) => s.trim()),
      analysis_mode: 'ai', ai_used: true, model_used: result.model_used, provider_used: result.provider,
      usage: { ...result.tokens, estimated_cost_inr: 0 },
      caution: 'Review every suggestion. Do not add claims you cannot defend.', warning: '',
    };
  } catch (error) {
    // Only fall back deterministically on AI errors, not unexpected programming errors.
    if (error instanceof AIServiceError) {
      return deterministicResumeAssist(payload, `AI resume assistant unavailable (${redact(error.message)}); showing rule-based suggestions grounded in your resume.`);
    }
    throw error;
  }
}

export function buildResumePdf(input: {
  name: string; email: string; phone: string; location: string;
  sections: Array<[string, string]>; targetRole: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 50 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.fontSize(20).text(input.name || 'Candidate');
      const contact = [input.email, input.phone, input.location].filter(Boolean).join(' | ');
      if (contact) doc.fontSize(10).text(contact);
      if (input.targetRole) doc.fontSize(11).text(`Target role: ${input.targetRole}`);
      doc.moveDown();
      for (const [title, content] of input.sections) {
        doc.fontSize(13).text(title);
        doc.fontSize(10).text(content);
        doc.moveDown();
      }
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

export async function buildResumeDocx(input: {
  name: string; email: string; phone: string; location: string;
  sections: Array<[string, string]>; targetRole: string;
}): Promise<Buffer> {
  const children = [
    new Paragraph({ text: input.name || 'Candidate', heading: HeadingLevel.HEADING_1 }),
    new Paragraph({
      children: [new TextRun([input.email, input.phone, input.location].filter(Boolean).join(' | '))],
      alignment: AlignmentType.LEFT,
    }),
  ];
  if (input.targetRole) children.push(new Paragraph({ children: [new TextRun(`Target role: ${input.targetRole}`)] }));
  for (const [title, content] of input.sections) {
    children.push(new Paragraph({ text: title, heading: HeadingLevel.HEADING_2 }));
    for (const line of content.split(/\r?\n/).filter(Boolean)) {
      children.push(new Paragraph({ text: line }));
    }
  }
  const doc = new Document({ sections: [{ children }] });
  const buffer = await Packer.toBuffer(doc);
  return Buffer.from(buffer);
}
