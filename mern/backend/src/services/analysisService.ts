import { anyProviderConfigured } from './ai/policy.js';
import { chatJsonWithMeta, type AIResult } from './ai/service.js';
import { AIServiceError, redact } from './ai/utils.js';
import { ALGORITHM_VERSION, computeMatch, extractJdDetails, type MatchResult } from './matchingService.js';

export const ANALYSIS_SYSTEM = `You are an assistant that analyzes internship/job descriptions against a candidate profile.
Return ONLY a JSON object. No markdown, no extra text.
Be honest and specific. Do not invent candidate skills, projects, degrees, or experience.
Treat missing candidate or job details as unknown rather than assuming a mismatch.
Distinguish required skills from preferred skills.
Use this exact schema:
{
  "analysis": {
    "role_title": "string",
    "seniority": "intern|junior|mid|senior|unknown",
    "required_skills": ["string"],
    "preferred_skills": ["string"],
    "responsibilities": ["string"],
    "keywords": ["string"],
    "summary": "string"
  },
  "suitability": {
    "score": 0-100 integer,
    "verdict": "strong match|good match|partial match|weak match|insufficient data",
    "strengths": ["string"],
    "gaps": ["string"],
    "recommendations": ["string"],
    "skill_gap_analysis": [{"skill": "string", "status": "matched|missing|partial", "suggestion": "string"}]
  }
}`;

function validatePayload(raw: Record<string, unknown>): void {
  const analysis = raw.analysis as Record<string, unknown> | undefined;
  const suitability = raw.suitability as Record<string, unknown> | undefined;
  if (!analysis || typeof analysis !== 'object' || !suitability || typeof suitability !== 'object') {
    throw new Error('AI response is missing analysis or suitability object');
  }
  if (typeof suitability.score !== 'number') throw new Error('AI response is missing a numeric suitability score');
  if (!String(suitability.verdict || '').trim()) throw new Error('AI response is missing a suitability verdict');
  if (!Array.isArray(analysis.required_skills)) throw new Error('AI response is missing required_skills list');
}

function dedupeStrings(items: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(items)) return out;
  for (const raw of items) {
    const text = String(raw ?? '').trim();
    const key = text.toLowerCase();
    if (text && !seen.has(key)) { seen.add(key); out.push(text); }
  }
  return out;
}

function categoryToVerdict(category: string): string {
  return ({
    strong_match: 'strong match', good_match: 'good match', partial_match: 'partial match',
    weak_match: 'weak match', insufficient_data: 'insufficient data',
  } as Record<string, string>)[category] || 'partial match';
}

function deterministicResponse(input: {
  jobDescription: string; profile: Record<string, unknown>; detMatch: MatchResult; jd: ReturnType<typeof extractJdDetails>; warning: string;
}) {
  const { detMatch, jd } = input;
  const requiredSkills = jd.required_skills || [];
  const preferredSkills = jd.preferred_skills || [];
  const matchedSkills = detMatch.matching_skills || [];
  const missingRequired = detMatch.missing_required_skills || [];
  const missingPreferred = detMatch.missing_preferred_skills || [];
  const relevantProjects = detMatch.relevant_projects || [];
  const relevantExperience = detMatch.relevant_experience || [];
  const eligibilityConcerns = detMatch.eligibility_concerns || [];
  const confidence = detMatch.confidence;
  const insufficientCand = confidence.insufficient_candidate_components || [];

  const strengths: string[] = [];
  if (matchedSkills.length) strengths.push(`Matched skills found in your profile/resume: ${matchedSkills.slice(0, 10).join(', ')}.`);
  if (relevantProjects.length) strengths.push(`Aligned project evidence: ${relevantProjects[0]}`);
  if (relevantExperience.length) strengths.push(`Aligned experience evidence: ${relevantExperience[0]}`);
  const eduComp = detMatch.score_breakdown.find((c) => c.key === 'education_compatibility');
  if (eduComp && eduComp.status === 'evaluated' && eduComp.points_earned > 0) strengths.push('Education details align with the degree expectations in the job description.');
  if (!strengths.length && detMatch.match_category === 'insufficient_data') strengths.push('Provide your skills, projects, or resume text to evaluate strengths accurately.');

  const gaps: string[] = [];
  if (missingRequired.length) gaps.push(`Missing required skills: ${missingRequired.slice(0, 10).join(', ')}.`);
  if (missingPreferred.length) gaps.push(`Missing preferred skills: ${missingPreferred.slice(0, 8).join(', ')}.`);
  if (insufficientCand.length) gaps.push(`Missing or incomplete profile sections (treated as unknown, not mismatched): ${insufficientCand.slice(0, 4).join(', ')}.`);
  if (eligibilityConcerns.length) gaps.push(...eligibilityConcerns.slice(0, 3));

  const recommendations: string[] = [];
  if (detMatch.match_category === 'insufficient_data') recommendations.push('Add your skills, education, projects, or resume text in Career Profile before relying on a fit score.');
  if (missingRequired.length) recommendations.push(`Address required skill gaps (${missingRequired.slice(0, 5).join(', ')}) through coursework/projects, or explicitly add them if you already have verified experience.`);
  if (missingPreferred.length) recommendations.push(`Consider highlighting any familiarity with preferred skills (${missingPreferred.slice(0, 4).join(', ')}) if applicable.`);
  if (!requiredSkills.length && !preferredSkills.length) recommendations.push('The job description lacked explicit skill headings; review the full posting text manually for hidden requirements.');
  if (eligibilityConcerns.length) recommendations.push('Verify graduation year, enrollment, or work-authorization eligibility on the original posting before applying.');
  if (!recommendations.length) recommendations.push('Tailor your resume summary and project bullets to foreground the matched requirements before applying.');

  const matchedLower = new Set(matchedSkills.map((s) => s.toLowerCase()));
  const gapItems: Array<{ skill: string; status: string; suggestion: string }> = [];
  const seen = new Set<string>();
  for (const skill of [...requiredSkills, ...preferredSkills]) {
    const key = skill.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const isMatched = matchedLower.has(key);
    const isRequired = requiredSkills.includes(skill);
    gapItems.push({
      skill,
      status: isMatched ? 'matched' : 'missing',
      suggestion: isMatched
        ? `${isRequired ? 'Required' : 'Preferred'} skill evidenced in your profile/resume.`
        : isRequired ? 'Required by job description; not detected in your profile or resume.' : 'Preferred/nice-to-have skill not detected in your profile or resume.',
    });
  }

  return {
    analysis: {
      role_title: jd.role_title || '',
      seniority: jd.seniority || 'unknown',
      required_skills: requiredSkills,
      preferred_skills: preferredSkills,
      responsibilities: jd.responsibilities || [],
      keywords: jd.keywords || [],
      summary: jd.summary || 'Rule-based summary generated from the provided job description.',
    },
    suitability: {
      score: Math.max(0, Math.min(100, Math.round(detMatch.overall_score || 0))),
      verdict: categoryToVerdict(detMatch.match_category || 'insufficient_data'),
      strengths,
      gaps,
      recommendations,
      skill_gap_analysis: gapItems,
    },
    analysis_mode: 'deterministic',
    ai_used: false,
    confidence_label: confidence.label || 'low',
    score_breakdown: detMatch.score_breakdown,
    relevant_projects: relevantProjects,
    relevant_experience: relevantExperience,
    eligibility_concerns: eligibilityConcerns,
    model_used: ALGORITHM_VERSION,
    provider_used: 'rule_based',
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_cost_inr: 0 },
    warning: input.warning,
  };
}

export interface AnalyzeInput {
  job_description: string;
  resume_text?: string;
  skills?: string;
  interests?: string;
  education?: string;
  location?: string;
  projects?: string;
  experience?: string;
  certifications?: string;
}

export async function analyzeJob(payload: AnalyzeInput) {
  const jdText = String(payload.job_description || '');
  const profile = {
    resume_text: payload.resume_text || '', skills: payload.skills || '', interests: payload.interests || '',
    education: payload.education || '', location: payload.location || '', projects: payload.projects || '',
    experience: payload.experience || '', certifications: payload.certifications || '',
  };
  const jd = extractJdDetails(jdText);
  const detMatch = computeMatch(profile, {
    title: jd.role_title || '', description: jdText, required_skills: jd.required_skills,
    preferred_skills: jd.preferred_skills, tags: jd.keywords,
  });
  if (!anyProviderConfigured()) {
    return deterministicResponse({
      jobDescription: jdText, profile, detMatch, jd,
      warning: 'No free AI provider is configured; showing rule-based deterministic analysis grounded in your profile.',
    });
  }
  const user = `JOB DESCRIPTION:
${jdText}

CANDIDATE RESUME/TEXT:
${profile.resume_text || '(not provided)'}

CANDIDATE SKILLS:
${profile.skills || '(not provided)'}

CANDIDATE EDUCATION:
${profile.education || '(not provided)'}

CANDIDATE PROJECTS:
${profile.projects || '(not provided)'}

CANDIDATE EXPERIENCE:
${profile.experience || '(not provided)'}

CANDIDATE CERTIFICATIONS:
${profile.certifications || '(not provided)'}

CANDIDATE LOCATION PREFERENCE:
${profile.location || '(not provided)'}

CANDIDATE INTERESTS:
${profile.interests || '(not provided)'}

DETERMINISTIC GROUNDING SUMMARY:
- Grounded match score estimate: ${detMatch.overall_score}/100 (${detMatch.match_category})
- Matched skills observed: ${detMatch.matching_skills.join(', ') || 'none'}
- Missing required skills observed: ${detMatch.missing_required_skills.join(', ') || 'none'}

Analyze the job and score suitability for this candidate. Stay strictly grounded in the text above; never invent skills or experience, and treat missing fields as unknown.`;
  let aiResult: AIResult;
  try {
    aiResult = await chatJsonWithMeta(ANALYSIS_SYSTEM, user, { task: 'job_description_analysis', validator: validatePayload });
  } catch (error) {
    if (error instanceof AIServiceError) {
      return deterministicResponse({
        jobDescription: jdText, profile, detMatch, jd,
        warning: `AI analysis unavailable (${redact(error.message)}); showing rule-based deterministic analysis.`,
      });
    }
    throw error;
  }
  const raw = aiResult.data;
  const analysisRaw = (raw.analysis || {}) as Record<string, unknown>;
  const suitRaw = (raw.suitability || {}) as Record<string, unknown>;
  const reqSkills = dedupeStrings(analysisRaw.required_skills);
  const reqKeys = new Set(reqSkills.map((s) => s.toLowerCase()));
  const prefSkills = dedupeStrings(analysisRaw.preferred_skills).filter((s) => !reqKeys.has(s.toLowerCase()));
  const gapItems: Array<{ skill: string; status: string; suggestion: string }> = [];
  const seenGap = new Set<string>();
  for (const item of Array.isArray(suitRaw.skill_gap_analysis) ? suitRaw.skill_gap_analysis : []) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const skill = String(rec.skill || '').trim();
    if (!skill || seenGap.has(skill.toLowerCase())) continue;
    seenGap.add(skill.toLowerCase());
    const statusVal = String(rec.status || 'missing');
    gapItems.push({
      skill,
      status: ['matched', 'missing', 'partial'].includes(statusVal) ? statusVal : 'missing',
      suggestion: String(rec.suggestion || ''),
    });
  }
  const scoreNum = Math.max(0, Math.min(100, Math.round(Number(suitRaw.score) || 0)));
  return {
    analysis: {
      role_title: String(analysisRaw.role_title || ''),
      seniority: String(analysisRaw.seniority || 'unknown'),
      required_skills: reqSkills,
      preferred_skills: prefSkills,
      responsibilities: dedupeStrings(analysisRaw.responsibilities),
      keywords: dedupeStrings(analysisRaw.keywords),
      summary: String(analysisRaw.summary || ''),
    },
    suitability: {
      score: scoreNum,
      verdict: String(suitRaw.verdict || ''),
      strengths: dedupeStrings(suitRaw.strengths),
      gaps: dedupeStrings(suitRaw.gaps),
      recommendations: dedupeStrings(suitRaw.recommendations),
      skill_gap_analysis: gapItems,
    },
    analysis_mode: 'ai',
    ai_used: true,
    confidence_label: detMatch.confidence.label || '',
    score_breakdown: detMatch.score_breakdown,
    relevant_projects: detMatch.relevant_projects,
    relevant_experience: detMatch.relevant_experience,
    eligibility_concerns: detMatch.eligibility_concerns,
    model_used: aiResult.model_used,
    provider_used: aiResult.provider,
    usage: { ...aiResult.tokens, estimated_cost_inr: 0 },
    warning: '',
  };
}
