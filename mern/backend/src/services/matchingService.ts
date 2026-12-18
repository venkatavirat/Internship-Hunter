import crypto from 'node:crypto';
import { config } from '../config/env.js';
import { AIServiceError } from './ai/utils.js';
import { chatJsonWithMeta } from './ai/service.js';

export const WEIGHTS = {
  required_technical_skills: 35,
  preferred_skills: 10,
  relevant_projects: 15,
  relevant_experience: 15,
  education_compatibility: 10,
  internship_eligibility: 5,
  location_work_mode: 10,
} as const;

export const ALGORITHM_VERSION = 'deterministic_v3';

const STOPWORDS = new Set([
  'a', 'an', 'and', 'the', 'to', 'for', 'with', 'in', 'of', 'on', 'at', 'by', 'or', 'as', 'is', 'are', 'be',
  'you', 'we', 'our', 'your', 'will', 'role', 'job', 'intern', 'internship', 'candidate', 'looking',
  'required', 'preferred', 'plus', 'nice', 'have', 'good', 'knowledge', 'ability', 'skills', 'skill',
  'experience', 'work', 'team', 'using', 'use', 'from', 'this', 'that', 'etc', 'responsibilities',
]);

const KNOWN_SKILLS = new Set([
  'python', 'java', 'javascript', 'typescript', 'react', 'node', 'node.js', 'next.js', 'sql', 'postgres', 'postgresql',
  'mysql', 'mongodb', 'fastapi', 'django', 'flask', 'aws', 'gcp', 'azure', 'docker', 'kubernetes', 'git', 'linux',
  'html', 'css', 'rest', 'api', 'apis', 'pandas', 'numpy', 'scikit-learn', 'machine learning', 'ml', 'ai',
  'data analysis', 'excel', 'tableau', 'power bi', 'c++', 'c#', 'go', 'rust', 'php', 'ruby', 'spring',
  'graphql', 'redis', 'kafka', 'spark', 'hadoop', 'figma', 'ui', 'ux', 'testing', 'pytest', 'jest', 'tailwind',
  'vue', 'angular', 'svelte', 'ci/cd', 'terraform',
]);

const DEGREE_TOKENS = ['b.tech', 'btech', 'b.e', 'be', 'bsc', 'b.sc', 'bachelor', 'm.tech', 'mtech', 'msc', 'm.sc', 'master', 'phd', 'mba', 'bca', 'mca', 'degree', 'computer science', 'engineering'];
const ELIGIBILITY_PATTERNS = [
  /work authorization/, /authorized to work/, /visa/, /sponsorship/, /citizen/, /citizenship/,
  /graduat(?:e|ion) (?:year|date)?/, /pass(?:ing)? out/, /final year/, /currently enrolled/,
  /must be/, /only .* students/, /no sponsorship/, /security clearance/,
] as const;

const PREF_HINTS_REMOTE = ['remote', 'work from home', 'wfh', 'anywhere'];
const PREF_HINTS_ONSITE = ['onsite', 'on-site', 'office', 'in-person'];
const PREF_HINTS_HYBRID = ['hybrid'];

function norm(text: unknown): string {
  return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokens(text: string): string[] {
  const raw = (text || '').toLowerCase().match(/[a-zA-Z][a-zA-Z0-9+.#/-]{1,}/g) || [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (let token of raw) {
    token = token.replace(/^[.\-/]+|[.\-/]+$/g, '');
    if (token.length < 2 || STOPWORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

function splitCsvish(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of String(text || '').split(/[\n,;|/•]+/)) {
    const s = part.replace(/\s+/g, ' ').trim().replace(/^[-\t]+|[-\t]+$/g, '');
    const key = s.toLowerCase();
    if (!s || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function extractKnownSkills(text: string): string[] {
  const low = norm(text);
  const found: string[] = [];
  const seen = new Set<string>();
  for (const skill of KNOWN_SKILLS) {
    const pattern = skill.length <= 3 || skill.includes('.')
      ? new RegExp(`(?<![a-z0-9])${escapeRegex(skill)}(?![a-z0-9])`)
      : new RegExp(`\\b${escapeRegex(skill)}\\b`);
    if (pattern.test(low) && !seen.has(skill)) { seen.add(skill); found.push(skill); }
  }
  for (const tok of tokens(text)) {
    if (['sql', 'aws', 'gcp', 'git', 'api', 'ml', 'ai', 'ui', 'ux'].includes(tok) && !seen.has(tok)) {
      seen.add(tok); found.push(tok);
    }
  }
  return found;
}

function hasPhrase(hay: string, needle: string): boolean {
  const n = norm(needle);
  if (!n) return false;
  return new RegExp(`(?<![a-z0-9])${escapeRegex(n)}(?![a-z0-9])`).test(hay);
}

interface Candidate {
  _raw?: Record<string, unknown>;
  skills: string[];
  skill_tokens: Set<string>;
  combined_text: string;
  skill_evidence: string;
  blobs: Record<string, string>;
  has_skills: boolean;
  has_projects: boolean;
  has_experience: boolean;
  has_education: boolean;
  has_location_pref: boolean;
  preferred_modes: Set<string>;
  location_text: string;
}

function collectCandidate(profile: Record<string, unknown>): Candidate {
  const skills = splitCsvish(String(profile.skills || ''));
  const textBlobs: Record<string, string> = {
    resume: String(profile.resume_text || ''),
    projects: String(profile.projects || ''),
    experience: String(profile.experience || ''),
    education: String(profile.education || ''),
    interests: String(profile.interests || ''),
    certifications: String(profile.certifications || ''),
    location: String(profile.location || ''),
  };
  const skillEvidence = ['skills', 'resume_text', 'projects', 'experience', 'education', 'certifications']
    .map((key) => String(profile[key] || '')).join('\n');
  const combined = [skillEvidence, textBlobs.interests, textBlobs.location].join('\n');
  const skillTokens = new Set([...tokens(skillEvidence), ...extractKnownSkills(skillEvidence)]);
  const prefBlob = textBlobs.interests.toLowerCase();
  const preferredModes = new Set<string>();
  if (PREF_HINTS_REMOTE.some((h) => prefBlob.includes(h))) preferredModes.add('remote');
  if (PREF_HINTS_HYBRID.some((h) => prefBlob.includes(h))) preferredModes.add('hybrid');
  if (PREF_HINTS_ONSITE.some((h) => prefBlob.includes(h))) preferredModes.add('onsite');
  const blobs: Record<string, string> = {};
  for (const [k, v] of Object.entries(textBlobs)) blobs[k] = norm(v);
  return {
    skills,
    skill_tokens: skillTokens,
    combined_text: norm(combined),
    skill_evidence: norm(skillEvidence),
    blobs,
    has_skills: Boolean(norm(skillEvidence)),
    has_projects: Boolean(norm(textBlobs.projects)),
    has_experience: Boolean(norm(textBlobs.experience)),
    has_education: Boolean(norm(textBlobs.education)),
    has_location_pref: Boolean(norm(textBlobs.location) || preferredModes.size),
    preferred_modes: preferredModes,
    location_text: norm(textBlobs.location),
  };
}

const REQ_INLINE_RE = /\b(?:required(?:\s+(?:technical\s+)?skills?)?|must[- ]have|requirements?|minimum\s+qualifications?|qualifications?)\s*(?:[:\-]\s*|\n\s*)([^.!?\n;]{1,300})/gi;
const PREF_INLINE_RE = /\b(?:preferred(?:\s+(?:technical\s+)?skills?)?|nice[- ]to[- ]have|bonus(?:\s+skills?)?|desirable|preferred\s+qualifications?)\s*(?:[:\-]\s*|\n\s*)([^.!?\n;]{1,300})/gi;
const REQ_HEADERS = new Set(['required', 'required skills', 'required technical skills', 'requirements', 'must have', 'must-have', 'qualifications', 'minimum qualifications', 'what you bring']);
const PREF_HEADERS = new Set(['preferred', 'preferred skills', 'preferred qualifications', 'nice to have', 'nice-to-have', 'bonus', 'bonus skills', 'desirable']);
const RESP_HEADERS = new Set(['responsibilities', 'key responsibilities', 'what you will do', "what you'll do", 'duties', 'role overview', 'the role']);
const OTHER_HEADERS = new Set(['about us', 'about the role', 'benefits', 'compensation', 'perks', 'how to apply', 'overview', 'summary']);

function decodeHtml(text: string): string {
  return String(text || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'");
}

function extractMultilineBlocks(plainDesc: string, targetHeaders: Set<string>): string[] {
  const lines = plainDesc.split(/\r?\n/);
  const blocks: string[] = [];
  let collecting = false;
  let current: string[] = [];
  for (const raw of lines) {
    const stripped = raw.trim();
    if (!stripped) {
      if (collecting && current.length) { blocks.push(current.join(' ')); current = []; }
      collecting = false;
      continue;
    }
    const headerCandidate = stripped.replace(/:$/, '').trim().toLowerCase();
    if ((stripped.endsWith(':') || stripped.split(/\s+/).length <= 5) && (REQ_HEADERS.has(headerCandidate) || PREF_HEADERS.has(headerCandidate) || RESP_HEADERS.has(headerCandidate) || OTHER_HEADERS.has(headerCandidate))) {
      if (collecting && current.length) { blocks.push(current.join(' ')); current = []; }
      collecting = targetHeaders.has(headerCandidate);
      continue;
    }
    if (collecting) current.push(stripped.replace(/^[-*•\s]+/, ''));
  }
  if (collecting && current.length) blocks.push(current.join(' '));
  return blocks;
}

export interface JdDetails {
  role_title: string;
  seniority: string;
  required_skills: string[];
  preferred_skills: string[];
  responsibilities: string[];
  keywords: string[];
  summary: string;
}

export function extractJdDetails(jobDescription: string, titleHint = ''): JdDetails {
  const plain = decodeHtml(String(jobDescription || '').replace(/<[^>]+>/g, '\n'));
  const lines = plain.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').replace(/^[\s\t\-*•]+|[\s\t\-*•]+$/g, ''));
  const nonEmpty = lines.filter(Boolean);
  let roleTitle = titleHint.trim();
  if (!roleTitle) {
    for (const line of nonEmpty.slice(0, 5)) {
      if (line.toLowerCase().startsWith('title:')) { roleTitle = line.split(':').slice(1).join(':').trim().slice(0, 150); break; }
    }
  }
  if (!roleTitle && nonEmpty.length) {
    const first = nonEmpty[0];
    if (first.length <= 90 && !/^(https?:\/\/|we are |about )/i.test(first)) roleTitle = first.slice(0, 120);
  }
  const lowAll = plain.toLowerCase();
  let seniority = 'unknown';
  if (['intern', 'internship', 'co-op', 'coop'].some((tok) => lowAll.includes(tok))) seniority = 'intern';
  else if (['junior', 'entry level', 'entry-level', 'new grad', 'graduate'].some((tok) => lowAll.includes(tok))) seniority = 'junior';
  else if (['senior', 'staff ', 'principal', 'lead '].some((tok) => lowAll.includes(tok))) seniority = 'senior';
  else if (['mid-level', 'mid level', '3+ years', '4+ years'].some((tok) => lowAll.includes(tok))) seniority = 'mid';

  const reqBlocks = [...(plain.match(REQ_INLINE_RE) || []), ...extractMultilineBlocks(plain, REQ_HEADERS)];
  const prefBlocks = [...(plain.match(PREF_INLINE_RE) || []), ...extractMultilineBlocks(plain, PREF_HEADERS)];
  const requiredSkills: string[] = [];
  const seenReq = new Set<string>();
  for (const block of reqBlocks) {
    for (const skill of extractKnownSkills(block)) {
      if (!seenReq.has(skill.toLowerCase())) { seenReq.add(skill.toLowerCase()); requiredSkills.push(skill); }
    }
  }
  const preferredSkills: string[] = [];
  const seenPref = new Set<string>();
  for (const block of prefBlocks) {
    for (const skill of extractKnownSkills(block)) {
      if (!seenReq.has(skill.toLowerCase()) && !seenPref.has(skill.toLowerCase())) { seenPref.add(skill.toLowerCase()); preferredSkills.push(skill); }
    }
  }

  const respLines: string[] = [];
  let inResp = false;
  for (const raw of plain.split(/\r?\n/)) {
    const stripped = raw.trim();
    if (!stripped) { inResp = false; continue; }
    const headerCandidate = stripped.replace(/:$/, '').trim().toLowerCase();
    if ((stripped.endsWith(':') || stripped.split(/\s+/).length <= 5) && (RESP_HEADERS.has(headerCandidate) || REQ_HEADERS.has(headerCandidate) || PREF_HEADERS.has(headerCandidate))) {
      inResp = RESP_HEADERS.has(headerCandidate);
      continue;
    }
    if (inResp) {
      const cleaned = stripped.replace(/^[-*•\s]+/, '').replace(/\s+/g, ' ').trim();
      if (cleaned && !respLines.includes(cleaned)) {
        respLines.push(cleaned.slice(0, 220));
        if (respLines.length >= 6) break;
      }
    }
  }

  const allKeywords = [...new Set([...requiredSkills, ...preferredSkills, ...extractKnownSkills(plain)])].slice(0, 18);
  const summaryParts: string[] = [];
  if (roleTitle) summaryParts.push(`Role: ${roleTitle}${seniority !== 'unknown' ? ` (${seniority})` : ''}.`);
  if (requiredSkills.length) summaryParts.push(`Explicitly listed required skills: ${requiredSkills.slice(0, 8).join(', ')}.`);
  else summaryParts.push('No explicit required-skill list was detected in the job description.');
  if (preferredSkills.length) summaryParts.push(`Preferred skills mentioned: ${preferredSkills.slice(0, 6).join(', ')}.`);

  return {
    role_title: roleTitle,
    seniority,
    required_skills: requiredSkills.slice(0, 12),
    preferred_skills: preferredSkills.slice(0, 10),
    responsibilities: respLines,
    keywords: allKeywords,
    summary: summaryParts.join(' ').trim(),
  };
}

interface JobContext {
  title: string;
  description: string;
  required: string[];
  preferred: string[];
  required_text: string;
  combined_text: string;
  tokens: Set<string>;
  role_tokens: Set<string>;
  work_mode: string;
  location: string;
  country: string;
  category: string;
  eligibility_constraints: string[];
  has_requirements: boolean;
}

function collectJob(job: Record<string, unknown>): JobContext {
  const title = String(job.title || '');
  const desc = String(job.description || '');
  let tags: unknown = job.tags || [];
  if (typeof tags === 'string') tags = splitCsvish(tags);
  let reqSkills: unknown = job.required_skills || [];
  if (typeof reqSkills === 'string') reqSkills = splitCsvish(reqSkills);
  let explicitRequired = (Array.isArray(reqSkills) ? reqSkills : []).map((s) => String(s).trim()).filter(Boolean);
  let explicitPreferred = (Array.isArray(job.preferred_skills) ? job.preferred_skills : []).map((s) => String(s).trim()).filter(Boolean);
  const plainDesc = decodeHtml(desc.replace(/<[^>]+>/g, '\n'));
  const requiredSections = [...(plainDesc.match(REQ_INLINE_RE) || []), ...extractMultilineBlocks(plainDesc, REQ_HEADERS)];
  const preferredSections = [...(plainDesc.match(PREF_INLINE_RE) || []), ...extractMultilineBlocks(plainDesc, PREF_HEADERS)];
  const tagList = (Array.isArray(tags) ? tags : []).map(String);

  const skillsFromSections = (sections: string[], candidates: string[]) => {
    const found: string[] = [];
    const seen = new Set<string>();
    for (const section of sections) {
      for (const candidateSkill of candidates) {
        const skill = String(candidateSkill).trim();
        if (skill && hasPhrase(norm(section), skill) && !seen.has(skill.toLowerCase())) { found.push(skill); seen.add(skill.toLowerCase()); }
      }
      for (const skill of extractKnownSkills(section)) {
        if (!seen.has(skill.toLowerCase())) { found.push(skill); seen.add(skill.toLowerCase()); }
      }
    }
    return found;
  };

  explicitRequired = skillsFromSections(requiredSections, [...explicitRequired, ...tagList]);
  explicitPreferred = [...new Set(skillsFromSections(preferredSections, [...explicitPreferred, ...tagList]))];
  const reqKeys = new Set(explicitRequired.map((s) => s.toLowerCase()));
  explicitPreferred = explicitPreferred.filter((s) => !reqKeys.has(s.toLowerCase()));
  explicitRequired = explicitRequired.slice(0, 12);
  explicitPreferred = explicitPreferred.filter((s) => !explicitRequired.some((r) => r.toLowerCase() === s.toLowerCase())).slice(0, 10);

  const combined = norm([title, desc, tagList.join(' '), String(job.location || ''), String(job.country || ''), String(job.work_mode || '')].join('\n'));
  const eligibility: string[] = [];
  for (const pattern of ELIGIBILITY_PATTERNS) {
    const match = combined.match(pattern);
    if (match) {
      const value = match[0];
      if (!eligibility.some((c) => c.toLowerCase() === value.toLowerCase())) eligibility.push(value);
    }
  }
  const roleTokens = new Set(tokens(`${title} ${explicitRequired.slice(0, 5).join(' ')}`));
  return {
    title, description: desc, required: explicitRequired, preferred: explicitPreferred,
    required_text: norm(requiredSections.join(' ')), combined_text: combined,
    tokens: new Set(tokens(combined)), role_tokens: roleTokens,
    work_mode: norm(String(job.work_mode || 'unknown')),
    location: norm(String(job.location || '')),
    country: norm(String(job.country || '')),
    category: norm(String(job.category || '')),
    eligibility_constraints: eligibility.slice(0, 8),
    has_requirements: Boolean(explicitRequired.length || explicitPreferred.length || norm(desc)),
  };
}

export interface MatchComponent {
  key: string;
  label: string;
  weight: number;
  status: string;
  points_earned: number;
  points_possible: number;
  matched: string[];
  missing: string[];
  concerns?: string[];
  notes: string[];
}

function skillMatch(candidate: Candidate, skill: string): boolean {
  if (hasPhrase(candidate.skill_evidence, skill)) return true;
  const toks = tokens(skill);
  if (!toks.length) return false;
  if (toks.length === 1) return candidate.skill_tokens.has(toks[0]);
  return toks.every((tok) => candidate.skill_tokens.has(tok));
}

function requiredSkillsComponent(candidate: Candidate, job: JobContext): MatchComponent {
  const weight = WEIGHTS.required_technical_skills;
  const base = { key: 'required_technical_skills', label: 'Required technical skills', weight, matched: [], missing: [] };
  if (!job.required.length) return { ...base, status: 'insufficient_job_data', points_earned: 0, points_possible: 0, notes: ['Job listing did not provide explicit required skills; this component was not treated as failed.'] };
  if (!candidate.has_skills) return { ...base, status: 'insufficient_candidate_data', points_earned: 0, points_possible: 0, notes: ['Candidate profile/resume has no skill evidence to verify required skills.'] };
  const matched = job.required.filter((s) => skillMatch(candidate, s));
  const missing = job.required.filter((s) => !matched.includes(s));
  const ratio = matched.length / Math.max(1, job.required.length);
  return {
    ...base, status: 'evaluated', points_earned: Math.round(weight * ratio * 100) / 100,
    points_possible: weight, matched, missing,
    notes: [`Matched ${matched.length} of ${job.required.length} explicit/identified required skills.`],
  };
}

function preferredSkillsComponent(candidate: Candidate, job: JobContext): MatchComponent {
  const weight = WEIGHTS.preferred_skills;
  const base = { key: 'preferred_skills', label: 'Preferred skills', weight, matched: [], missing: [] };
  if (!job.preferred.length) return { ...base, status: 'insufficient_job_data', points_earned: 0, points_possible: 0, notes: ['No preferred skills were identified in the job listing; not treated as a failure.'] };
  if (!candidate.has_skills) return { ...base, status: 'insufficient_candidate_data', points_earned: 0, points_possible: 0, notes: ['Candidate profile is empty; preferred skills cannot be verified.'] };
  const matched = job.preferred.filter((s) => skillMatch(candidate, s));
  const missing = job.preferred.filter((s) => !matched.includes(s));
  const ratio = matched.length / Math.max(1, job.preferred.length);
  return {
    ...base, status: 'evaluated', points_earned: Math.round(weight * ratio * 100) / 100,
    points_possible: weight, matched, missing, notes: [`Matched ${matched.length} of ${job.preferred.length} preferred skills.`],
  };
}

function evidenceLines(text: string, roleTokens: Set<string>, limit = 3): string[] {
  const lines = (text || '').split(/[\n\r]+|(?<=[.!?])\s+/).map((l) => l.replace(/\s+/g, ' ').trim().replace(/^[-\t]+|[-\t]+$/g, '')).filter(Boolean);
  const scored: Array<[number, string]> = [];
  for (const line of lines) {
    const overlap = tokens(line.toLowerCase()).filter((t) => roleTokens.has(t)).length;
    if (overlap > 0) scored.push([overlap, line.slice(0, 180)]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].toLowerCase().localeCompare(b[1].toLowerCase()));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [, line] of scored) {
    if (seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase()); out.push(line);
    if (out.length >= limit) break;
  }
  return out;
}

function projectsComponent(candidate: Candidate, job: JobContext): MatchComponent {
  const weight = WEIGHTS.relevant_projects;
  const roleTokens = job.role_tokens.size ? job.role_tokens : job.tokens;
  const base = { key: 'relevant_projects', label: 'Relevant projects', weight, matched: [], missing: [] };
  if (!job.has_requirements) return { ...base, status: 'insufficient_job_data', points_earned: 0, points_possible: 0, notes: ['Job description lacks enough detail to evaluate project relevance.'] };
  if (!candidate.has_projects) return { ...base, status: 'insufficient_candidate_data', points_earned: 0, points_possible: 0, notes: ['No projects found in profile/resume; cannot verify project relevance.'] };
  const evidence = evidenceLines(`${candidate.blobs.projects}\n${candidate.blobs.resume}`, roleTokens);
  const overlap = tokens(candidate.blobs.projects).filter((t) => roleTokens.has(t)).length;
  if (!evidence.length && overlap === 0) return { ...base, status: 'evaluated', points_earned: 0, points_possible: weight, notes: ['Projects were provided but no clear alignment to the role keywords was found.'] };
  const ratio = Math.min(1, (evidence.length ? 0.5 : 0) + Math.min(0.5, overlap / 6));
  return { ...base, status: 'evaluated', points_earned: Math.round(weight * ratio * 100) / 100, points_possible: weight, matched: evidence, notes: [`Found ${evidence.length} project/portfolio evidence line(s) aligned to role keywords.`] };
}

function experienceComponent(candidate: Candidate, job: JobContext): MatchComponent {
  const weight = WEIGHTS.relevant_experience;
  const roleTokens = job.role_tokens.size ? job.role_tokens : job.tokens;
  const base = { key: 'relevant_experience', label: 'Relevant experience', weight, matched: [], missing: [] };
  if (!job.has_requirements) return { ...base, status: 'insufficient_job_data', points_earned: 0, points_possible: 0, notes: ['Job description lacks enough detail to evaluate experience relevance.'] };
  if (!candidate.has_experience) {
    const resumeEv = evidenceLines(candidate.blobs.resume || '', roleTokens);
    if (!resumeEv.length) return { ...base, status: 'insufficient_candidate_data', points_earned: 0, points_possible: 0, notes: ['No experience entries found in profile/resume; cannot verify relevant experience.'] };
    return { ...base, status: 'evaluated', points_earned: Math.round(weight * 0.35 * 100) / 100, points_possible: weight, matched: resumeEv.slice(0, 2), notes: ['No dedicated experience section, but resume text contains some role-aligned evidence (low confidence).'] };
  }
  const evidence = evidenceLines(`${candidate.blobs.experience}\n${candidate.blobs.resume}`, roleTokens);
  const overlap = tokens(candidate.blobs.experience).filter((t) => roleTokens.has(t)).length;
  if (!evidence.length && overlap === 0) return { ...base, status: 'evaluated', points_earned: 0, points_possible: weight, notes: ['Experience was provided but no clear alignment to the role keywords was found.'] };
  const ratio = Math.min(1, (evidence.length ? 0.55 : 0) + Math.min(0.45, overlap / 6));
  return { ...base, status: 'evaluated', points_earned: Math.round(weight * ratio * 100) / 100, points_possible: weight, matched: evidence, notes: [`Found ${evidence.length} experience evidence line(s) aligned to role keywords.`] };
}

function educationComponent(candidate: Candidate, job: JobContext): MatchComponent {
  const weight = WEIGHTS.education_compatibility;
  const jobText = job.required_text;
  const jobRequiresDegree = ['bachelor', 'master', 'degree', 'b.tech', 'bsc', 'computer science', 'engineering', 'pursuing'].some((tok) => jobText.includes(tok));
  const base = { key: 'education_compatibility', label: 'Education compatibility', weight, matched: [], missing: [] };
  if (!candidate.has_education) {
    if (jobRequiresDegree) return { ...base, status: 'insufficient_candidate_data', points_earned: 0, points_possible: 0, notes: ['Job mentions education/degree expectations but candidate education is missing.'] };
    return { ...base, status: 'insufficient_job_data', points_earned: 0, points_possible: 0, notes: ['The job does not state an explicit education requirement; no education score was inferred.'] };
  }
  const edu = candidate.blobs.education;
  if (!jobRequiresDegree) return { ...base, status: 'insufficient_job_data', points_earned: 0, points_possible: 0, notes: ['The job does not state an explicit education requirement; no education score was inferred.'] };
  const hasDegree = DEGREE_TOKENS.some((tok) => edu.includes(tok));
  const overlap = tokens(edu).filter((t) => (job.role_tokens.size ? job.role_tokens : job.tokens).has(t)).length;
  let ratio = hasDegree ? 0.4 : 0.2;
  ratio += Math.min(0.6, overlap / 6);
  const notes = ['Education present and compared to job education cues.'];
  if (!hasDegree) notes.push('Degree/level token not clearly detected; verify manually.');
  return { ...base, status: 'evaluated', points_earned: Math.round(weight * Math.min(1, ratio) * 100) / 100, points_possible: weight, matched: [edu.slice(0, 140)], missing: hasDegree ? [] : ['Clear degree/level not detected'], notes };
}

function eligibilityComponent(job: JobContext): MatchComponent {
  const weight = WEIGHTS.internship_eligibility;
  const base = { key: 'internship_eligibility', label: 'Internship eligibility / constraints', weight, matched: [], missing: [] };
  if (!job.eligibility_constraints.length) {
    return { ...base, status: 'not_stated', points_earned: 0, points_possible: 0, concerns: [], notes: ['No explicit eligibility constraints were detected; no eligibility points were inferred. Verify the original posting.'] };
  }
  const concerns = job.eligibility_constraints.map((c) => `Job mentions '${c}'; verify this condition against the candidate's confirmed details and the original posting.`);
  return { ...base, status: 'insufficient_candidate_data', points_earned: 0, points_possible: 0, concerns, notes: ['Eligibility is not inferred from the saved profile; verify on the original posting.'] };
}

function locationModeComponent(candidate: Candidate, job: JobContext): MatchComponent {
  const weight = WEIGHTS.location_work_mode;
  const jobMode = job.work_mode;
  let jobLoc = `${job.location} ${job.country}`.trim();
  if (['remote', 'anywhere', 'worldwide', 'global'].includes(jobLoc)) jobLoc = '';
  const notes: string[] = [];
  const scoreParts: number[] = [];
  if (candidate.preferred_modes.size && !['', 'unknown'].includes(jobMode)) {
    if (candidate.preferred_modes.has(jobMode)) { scoreParts.push(1); notes.push(`Work mode '${jobMode}' matches stated candidate preference.`); }
    else { scoreParts.push(0); notes.push(`Work mode '${jobMode}' differs from stated candidate preference (${[...candidate.preferred_modes].sort().join(', ')}).`); }
  }
  if (candidate.location_text && jobLoc) {
    const candLoc = candidate.location_text;
    const candTokens = tokens(candLoc).filter((t) => t.length > 2);
    const jobTokens = tokens(jobLoc).filter((t) => t.length > 2);
    if (candTokens.some((t) => jobLoc.includes(t)) || jobTokens.some((t) => candLoc.includes(t))) { scoreParts.push(1); notes.push('Candidate location overlaps with job location.'); }
    else { scoreParts.push(0); notes.push('Candidate location does not overlap with the stated job location.'); }
  }
  const base = { key: 'location_work_mode', label: 'Location & work-mode preferences', weight, matched: [], missing: [] };
  if (!scoreParts.length) {
    const hasCandidate = Boolean(candidate.location_text || candidate.preferred_modes.size);
    const hasJob = Boolean(jobLoc || !['', 'unknown'].includes(jobMode));
    const missingSide = hasJob && !hasCandidate ? 'candidate' : 'job';
    return { ...base, status: `insufficient_${missingSide}_data`, points_earned: 0, points_possible: 0, notes: ['Candidate preference or comparable job location/work mode is missing; no compatibility points were inferred.'] };
  }
  const ratio = scoreParts.reduce((a, b) => a + b, 0) / scoreParts.length;
  return { ...base, status: 'evaluated', points_earned: Math.round(weight * ratio * 100) / 100, points_possible: weight, matched: notes.filter((n) => /matches|overlaps/i.test(n)), notes };
}

function computeConfidence(candidate: Candidate, rawProfile: Record<string, unknown>, job: JobContext, jobRaw: Record<string, unknown>, components: MatchComponent[]) {
  const candidateFields = ['skills', 'resume_text', 'projects', 'experience', 'education', 'location', 'interests'];
  let present = candidateFields.filter((f) => norm(rawProfile[f])).length;
  if (!present) {
    present = [
      candidate.has_skills, Boolean(norm(candidate.blobs.resume)), candidate.has_projects,
      candidate.has_experience, candidate.has_education, candidate.has_location_pref, Boolean(norm(candidate.blobs.interests)),
    ].filter(Boolean).length;
  }
  const profileCompleteness = Math.round((present / candidateFields.length) * 100) / 100;
  let jobSignal = 0;
  if (norm(jobRaw.title)) jobSignal += 1;
  if (norm(jobRaw.description).length > 40) jobSignal += 1;
  if (job.required.length) jobSignal += 1;
  if (job.preferred.length) jobSignal += 1;
  if (job.location || !['', 'unknown'].includes(job.work_mode)) jobSignal += 1;
  const jobCompleteness = Math.round((jobSignal / 5) * 100) / 100;
  const insufficientCandidate = components.filter((c) => c.status.startsWith('insufficient_candidate')).map((c) => c.label);
  const insufficientJob = components.filter((c) => c.status.startsWith('insufficient_job') || c.status === 'not_stated').map((c) => c.label);
  const overall = Math.round((profileCompleteness * 0.6 + jobCompleteness * 0.4) * 100) / 100;
  const label = overall >= 0.75 ? 'high' : overall >= 0.45 ? 'medium' : 'low';
  return {
    label, overall,
    profile_completeness: profileCompleteness,
    job_completeness: jobCompleteness,
    insufficient_candidate_components: insufficientCandidate,
    insufficient_job_components: insufficientJob,
  };
}

function matchCategory(score: number, confidence: ReturnType<typeof computeConfidence>, hasGenuineGaps: boolean): string {
  if (confidence.profile_completeness < 0.25) return 'insufficient_data';
  if (score >= 75) return 'strong_match';
  if (score >= 55) return 'good_match';
  if (score >= 35) return 'partial_match';
  return hasGenuineGaps || confidence.profile_completeness >= 0.25 ? 'weak_match' : 'insufficient_data';
}

function buildExplanation(score: number, category: string, components: MatchComponent[], confidence: ReturnType<typeof computeConfidence>, eligibilityConcerns: string[]): string {
  const earned = components.reduce((sum, c) => sum + Number(c.points_earned), 0);
  const possible = components.reduce((sum, c) => sum + Number(c.points_possible), 0);
  const req = components.find((c) => c.key === 'required_technical_skills');
  const parts = [`Overall deterministic match score: ${score}/100 (${category.replace(/_/g, ' ')}).`];
  parts.push(`Score calculation: ${earned} earned of ${possible} assessable weighted points, scaled to 100; job components without explicit evidence are excluded, while missing candidate evidence earns no points.`);
  if (req) {
    if (req.status === 'evaluated') parts.push(`Required skills matched ${req.matched.length}/${req.matched.length + req.missing.length}.`);
    else if (req.status === 'insufficient_job_data') parts.push('Required skills were not explicitly listed by the job; no penalty applied.');
    else if (req.status === 'insufficient_candidate_data') parts.push('Candidate skill evidence is missing, so required skills could not be verified.');
  }
  if (confidence.insufficient_candidate_components.length) parts.push(`Missing candidate data limited: ${confidence.insufficient_candidate_components.slice(0, 3).join(', ')}.`);
  if (eligibilityConcerns.length) parts.push(`Eligibility concerns require manual verification (${eligibilityConcerns.length}).`);
  parts.push('This score is an explainable estimate, not a guarantee of selection.');
  return parts.join(' ');
}

export interface MatchResult {
  overall_score: number;
  match_category: string;
  score_breakdown: MatchComponent[];
  matching_skills: string[];
  missing_required_skills: string[];
  missing_preferred_skills: string[];
  relevant_projects: string[];
  relevant_experience: string[];
  eligibility_concerns: string[];
  evidence: Array<{ type: string; label: string; value: string; source: string }>;
  explanation: string;
  confidence: ReturnType<typeof computeConfidence>;
  method: string;
  weights: typeof WEIGHTS;
  insufficient_data: { candidate: string[]; job: string[] };
  ai_used: boolean;
  ai_provider: string;
  ai_model: string;
  [key: string]: unknown;
}

export function computeMatch(profile: Record<string, unknown>, job: Record<string, unknown>): MatchResult {
  const candidate = collectCandidate(profile);
  candidate._raw = profile;
  const jobc = collectJob(job);
  const components: MatchComponent[] = [
    requiredSkillsComponent(candidate, jobc),
    preferredSkillsComponent(candidate, jobc),
    projectsComponent(candidate, jobc),
    experienceComponent(candidate, jobc),
    educationComponent(candidate, jobc),
    eligibilityComponent(jobc),
    locationModeComponent(candidate, jobc),
  ];
  const totalPossible = components.reduce((sum, c) => sum + c.points_possible, 0);
  const earned = components.reduce((sum, c) => sum + c.points_earned, 0);
  let score = totalPossible > 0 ? Math.round((earned / totalPossible) * 100) : 0;
  score = Math.max(0, Math.min(100, score));

  const matchingSkills: string[] = [];
  let missingRequired: string[] = [];
  let missingPreferred: string[] = [];
  for (const c of components) {
    if (['required_technical_skills', 'preferred_skills'].includes(c.key)) {
      for (const skill of c.matched) if (!matchingSkills.includes(skill)) matchingSkills.push(skill);
    }
    if (c.key === 'required_technical_skills') missingRequired = c.missing;
    if (c.key === 'preferred_skills') missingPreferred = c.missing;
  }
  const relevantProjects = components.filter((c) => c.key === 'relevant_projects').flatMap((c) => c.matched);
  const relevantExperience = components.filter((c) => c.key === 'relevant_experience').flatMap((c) => c.matched);
  const eligibilityConcerns = components.find((c) => c.key === 'internship_eligibility')?.concerns || [];
  const confidence = computeConfidence(candidate, profile, jobc, job, components);
  const hasGenuineGaps = missingRequired.length > 0 || components.some((c) => c.status === 'evaluated' && c.points_earned === 0 && c.points_possible > 0);
  const category = matchCategory(score, confidence, hasGenuineGaps);
  const explanation = buildExplanation(score, category, components, confidence, eligibilityConcerns);

  const evidence: MatchResult['evidence'] = [];
  if (matchingSkills.length) evidence.push({ type: 'skill', label: 'Matched skills', value: matchingSkills.slice(0, 10).join(', '), source: 'candidate_profile_or_resume' });
  for (const p of relevantProjects.slice(0, 2)) evidence.push({ type: 'project', label: 'Relevant project evidence', value: p, source: 'candidate_projects_or_resume' });
  for (const e of relevantExperience.slice(0, 2)) evidence.push({ type: 'experience', label: 'Relevant experience evidence', value: e, source: 'candidate_experience_or_resume' });
  if (missingRequired.length) evidence.push({ type: 'gap', label: 'Missing required skills', value: missingRequired.slice(0, 10).join(', '), source: 'job_requirements_vs_candidate' });
  if (missingPreferred.length) evidence.push({ type: 'gap', label: 'Missing preferred skills', value: missingPreferred.slice(0, 10).join(', '), source: 'job_preferences_vs_candidate' });
  if (eligibilityConcerns.length) evidence.push({ type: 'eligibility', label: 'Eligibility concern', value: eligibilityConcerns[0], source: 'job_description' });

  return {
    overall_score: score,
    match_category: category,
    score_breakdown: components.map((c) => ({
      key: c.key, label: c.label, weight: c.weight, points_earned: c.points_earned,
      points_possible: c.points_possible, status: c.status, notes: c.notes,
      matched: c.matched, missing: c.missing, concerns: c.concerns || [],
    })),
    matching_skills: matchingSkills,
    missing_required_skills: missingRequired,
    missing_preferred_skills: missingPreferred,
    relevant_projects: relevantProjects,
    relevant_experience: relevantExperience,
    eligibility_concerns: eligibilityConcerns,
    evidence,
    explanation,
    confidence,
    method: ALGORITHM_VERSION,
    weights: WEIGHTS,
    insufficient_data: { candidate: confidence.insufficient_candidate_components, job: confidence.insufficient_job_components },
    ai_used: false, ai_provider: '', ai_model: '',
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function profileFingerprint(profile: Record<string, unknown>): string {
  const keys = ['name', 'location', 'education', 'skills', 'interests', 'resume_text', 'phone', 'links', 'projects', 'experience', 'certifications'];
  const relevant: Record<string, string> = {};
  for (const key of keys) relevant[key] = norm(profile[key]);
  return crypto.createHash('sha256').update(stableJson(relevant)).digest('hex');
}

export function jobFingerprint(job: Record<string, unknown>): string {
  const toList = (v: unknown) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => norm(x)).filter(Boolean);
  const relevant = {
    title: norm(job.title), company: norm(job.company), location: norm(job.location),
    country: norm(job.country), work_mode: norm(job.work_mode), description: norm(job.description),
    required_skills: toList(job.required_skills), preferred_skills: toList(job.preferred_skills),
    tags: toList(job.tags), category: norm(job.category), url: norm(job.url), source: norm(job.source),
  };
  return crypto.createHash('sha256').update(stableJson(relevant)).digest('hex');
}

export function mergeAiExplanation(base: MatchResult, ai: Record<string, unknown> | null): MatchResult {
  if (!ai) return { ...base, ai_used: false };
  validateAiExplanation(ai);
  const out: MatchResult = { ...base };
  const aiExplanation = ai.explanation as string | undefined;
  const aiEvidence = ai.evidence as Array<{ label?: string; value?: string }> | undefined;
  if (typeof aiExplanation === 'string' && aiExplanation.trim()) {
    out.explanation = `${base.explanation} AI context: ${aiExplanation.replace(/\s+/g, ' ').trim().slice(0, 500)}`;
  }
  const evidence = [...(out.evidence || [])];
  if (Array.isArray(aiEvidence)) {
    for (const item of aiEvidence.slice(0, 3)) {
      const label = String(item?.label || 'AI note').trim().slice(0, 80);
      const value = String(item?.value || '').trim().slice(0, 220);
      if (value) evidence.push({ type: 'ai_note', label, value, source: 'ai_explanation_non_authoritative' });
    }
  }
  out.evidence = evidence.slice(0, 12);
  out.ai_used = true;
  return out;
}

export const AI_MATCH_SYSTEM = `You are assisting an internship matching engine.
Return ONLY JSON. Do not invent candidate qualifications or job requirements.
You may ONLY:
- rewrite explanation clearly based on provided evidence
- suggest eligibility concerns phrased as "Verify..." when evidence is uncertain
- add short non-authoritative evidence notes
You MUST NOT change scores, categories, weights, matched/missing skills, or claim facts not present.
Schema:
{
  "explanation": "string",
  "eligibility_concerns": ["string"],
  "evidence": [{"label":"string","value":"string"}]
}`;

function validateAiExplanation(data: Record<string, unknown>): void {
  const explanation = data.explanation;
  const concerns = data.eligibility_concerns;
  const evidence = data.evidence;
  if (typeof explanation !== 'string' || explanation.length > 500) {
    throw new AIServiceError('AI explanation response did not match the expected schema.');
  }
  if (!Array.isArray(concerns) || concerns.length > 5 || concerns.some((item) => typeof item !== 'string')) {
    throw new AIServiceError('AI explanation response did not match the expected schema.');
  }
  if (!Array.isArray(evidence) || evidence.length > 3 || evidence.some((item) => (
    !item || typeof item !== 'object'
    || typeof (item as Record<string, unknown>).label !== 'string'
    || typeof (item as Record<string, unknown>).value !== 'string'
  ))) {
    throw new AIServiceError('AI explanation response did not match the expected schema.');
  }
}

/** Serialize like Python json.dumps(value, ensure_ascii=False) so prompts match the legacy service byte-for-byte. */
export function pythonJsonDumps(value: unknown, path = ''): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    // Python stores these fields as floats; float repr includes ".0" for whole numbers.
    const pointsPath = path.endsWith('["points_earned"]');
    if (pointsPath) {
      if (value === 0) return '0';
      return Number.isInteger(value) ? `${value}.0` : String(value);
    }
    if (/\["(overall|profile_completeness|job_completeness)"\]$/.test(path)) {
      return Number.isInteger(value) ? `${value}.0` : String(value);
    }
    return String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item, index) => pythonJsonDumps(item, `${path}[${index}]`)).join(', ')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${pythonJsonDumps(v, `${path}[${JSON.stringify(k)}]`)}`);
    return `{${entries.join(', ')}}`;
  }
  return JSON.stringify(String(value));
}

/** Best-effort AI explanation enhancement. Never fabricates scores; fails open to deterministic. */
export async function maybeEnhanceWithAi(base: MatchResult, options: { profile: Record<string, unknown>; job: Record<string, unknown> }): Promise<MatchResult> {
  const { profile, job } = options;
  const hasAnyKey = Boolean(
    config.ai.geminiApiKey
    || (config.ai.openrouterApiKey && config.ai.openrouterEnabled)
    || (config.ai.nvidiaApiKey && config.ai.nvidiaEnabled && config.ai.nvidiaFreeTierConfirmed)
    || config.ai.ollamaEnabled
    || (config.ai.litellmEnabled && config.ai.litellmMasterKey),
  );
  if (!hasAnyKey) {
    return {
      ...base,
      ai_used: false,
      ai_status: 'not_configured',
      ai_note: 'Deterministic score shown. No free AI provider configured for explanation enhancement.',
    };
  }
  const payload = {
    deterministic_result: {
      overall_score: base.overall_score,
      match_category: base.match_category,
      matching_skills: base.matching_skills,
      missing_required_skills: base.missing_required_skills,
      missing_preferred_skills: base.missing_preferred_skills,
      relevant_projects: base.relevant_projects.slice(0, 3),
      relevant_experience: base.relevant_experience.slice(0, 3),
      eligibility_concerns: base.eligibility_concerns,
      confidence: base.confidence,
      score_breakdown: base.score_breakdown,
    },
    candidate_evidence: {
      skills: profile.skills ?? '',
      education: profile.education ?? '',
      projects: profile.projects ?? '',
      experience: profile.experience ?? '',
      certifications: profile.certifications ?? '',
      location_preference: profile.location ?? '',
      interests: profile.interests ?? '',
      resume_excerpt: String(profile.resume_text || '').slice(0, 2000),
    },
    job_evidence: {
      title: job.title ?? '',
      company: job.company ?? '',
      location: job.location ?? '',
      work_mode: job.work_mode ?? '',
      required_skills: job.required_skills ?? [],
      tags: job.tags ?? [],
      description_excerpt: String(job.description || '').slice(0, 2500),
    },
    instruction: 'Do not invent facts. Keep explanation grounded in evidence above.',
  };
  try {
    const result = await chatJsonWithMeta(AI_MATCH_SYSTEM, pythonJsonDumps(payload), {
      task: 'job_candidate_matching',
      validator: validateAiExplanation,
    });
    if (!result.data || typeof result.data !== 'object') {
      throw new AIServiceError('AI explanation response did not match the expected schema.');
    }
    const ai = result.data as { explanation?: string; evidence?: Array<{ label?: string; value?: string }> };
    const merged = mergeAiExplanation(base, ai);
    merged.ai_provider = result.provider;
    merged.ai_model = result.model_used;
    merged.ai_status = 'used';
    return merged;
  } catch (error) {
    if (error instanceof AIServiceError) {
      return {
        ...base,
        ai_used: false,
        ai_status: 'unavailable',
        ai_note: `Deterministic score shown. AI explanation unavailable: ${error.message.slice(0, 180)}`,
      };
    }
    return {
      ...base,
      ai_used: false,
      ai_status: 'unavailable',
      ai_note: `Deterministic score shown. AI explanation unavailable (${error instanceof Error ? error.name : 'Error'}).`,
    };
  }
}

