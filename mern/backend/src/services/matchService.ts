import { JobListing, MatchResult, Profile } from '../models/index.js';
import { chatJsonWithMeta } from './ai/service.js';
import { AIServiceError, redact } from './ai/utils.js';
import {
  ALGORITHM_VERSION, computeMatch, jobFingerprint, mergeAiExplanation, profileFingerprint,
  type MatchResult as MatchPayload,
} from './matchingService.js';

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
  if (typeof data.explanation !== 'string' || data.explanation.length > 500) throw new Error('AI explanation response did not match the expected schema.');
  if (!Array.isArray(data.eligibility_concerns) || data.eligibility_concerns.length > 5 || data.eligibility_concerns.some((x) => typeof x !== 'string')) throw new Error('AI explanation response did not match the expected schema.');
  if (!Array.isArray(data.evidence) || data.evidence.length > 3 || data.evidence.some((item) => !item || typeof item !== 'object' || typeof (item as Record<string, unknown>).label !== 'string' || typeof (item as Record<string, unknown>).value !== 'string')) {
    throw new Error('AI explanation response did not match the expected schema.');
  }
}

async function maybeEnhance(base: MatchPayload, profile: Record<string, unknown>, job: Record<string, unknown>): Promise<MatchPayload> {
  const payload = {
    deterministic_result: {
      overall_score: base.overall_score, match_category: base.match_category,
      matching_skills: base.matching_skills, missing_required_skills: base.missing_required_skills,
      missing_preferred_skills: base.missing_preferred_skills,
      relevant_projects: base.relevant_projects.slice(0, 3), relevant_experience: base.relevant_experience.slice(0, 3),
      eligibility_concerns: base.eligibility_concerns, confidence: base.confidence, score_breakdown: base.score_breakdown,
    },
    candidate_evidence: {
      skills: profile.skills || '', education: profile.education || '', projects: profile.projects || '',
      experience: profile.experience || '', certifications: profile.certifications || '',
      location_preference: profile.location || '', interests: profile.interests || '',
      resume_excerpt: String(profile.resume_text || '').slice(0, 2000),
    },
    job_evidence: {
      title: job.title || '', company: job.company || '', location: job.location || '',
      work_mode: job.work_mode || '', required_skills: job.required_skills || [], tags: job.tags || [],
      description_excerpt: String(job.description || '').slice(0, 2500),
    },
    instruction: 'Do not invent facts. Keep explanation grounded in evidence above.',
  };
  try {
    const result = await chatJsonWithMeta(AI_MATCH_SYSTEM, JSON.stringify(payload), { task: 'job_candidate_matching', validator: validateAiExplanation });
    if (result.data.explanation) {
      // AI may only refine explanation/evidence wording; deterministic scores are never replaced.
      const merged = mergeAiExplanation(base, {
        explanation: String(result.data.explanation),
        evidence: Array.isArray(result.data.evidence) ? result.data.evidence as Array<{ label?: string; value?: string }> : [],
      });
      merged.ai_provider = result.provider;
      merged.ai_model = result.model_used;
      merged.ai_status = 'used';
      return merged;
    }
  } catch (error) {
    // Fails open to deterministic result; never fabricates AI success.
    const note = error instanceof AIServiceError ? redact(error.message).slice(0, 180) : 'Error';
    return { ...base, ai_used: false, ai_status: 'unavailable', ai_note: `Deterministic score shown. AI explanation unavailable: ${note}` };
  }
  return { ...base, ai_used: false, ai_status: 'unavailable', ai_note: 'Deterministic score shown. AI explanation unavailable.' };
}

function serializeMatch(doc: Record<string, any>) {
  return {
    job_id: String(doc.job_id),
    profile_fingerprint: doc.profile_fingerprint,
    job_fingerprint: doc.job_fingerprint,
    algorithm_version: doc.algorithm_version,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    ...(doc.result || {}),
  };
}

export async function getProfileData(userId: string): Promise<Record<string, unknown>> {
  const profile = await Profile.findOne({ user_id: userId }).lean();
  if (!profile) return {};
  const raw = profile as Record<string, unknown>;
  return {
    name: raw.name || '', email: raw.email || '', location: raw.location || '', education: raw.education || '',
    skills: raw.skills || '', interests: raw.interests || '', resume_text: raw.resume_text || '',
    phone: raw.phone || '', links: raw.links || '', projects: raw.projects || '',
    experience: raw.experience || '', certifications: raw.certifications || '',
  };
}

export async function matchJob(options: { userId: string; jobId: string; forceRefresh?: boolean; useAi?: boolean }) {
  if (!/^[a-f0-9]{24}$/i.test(options.jobId)) throw new Error('JOB_NOT_FOUND');
  const job = await JobListing.findById(options.jobId).lean();
  if (!job) throw new Error('JOB_NOT_FOUND');
  const profile = await getProfileData(options.userId);
  const pFp = profileFingerprint(profile);
  const jFp = jobFingerprint(job as Record<string, unknown>);
  if (!options.forceRefresh) {
    const existing = await MatchResult.findOne({
      user_id: options.userId, job_id: job._id, profile_fingerprint: pFp,
      job_fingerprint: jFp, algorithm_version: ALGORITHM_VERSION,
    }).lean();
    if (existing && (!options.useAi || !existing.ai_used === false || existing.ai_used || existing.ai_status === 'used')) {
      // Re-run AI enhancement only when explicitly requested and not cached as AI-used.
      if (!options.useAi || existing.ai_used) return serializeMatch(existing as Record<string, any>);
    }
  }
  let payload = computeMatch(profile, job as Record<string, unknown>);
  payload.ai_status = 'not_requested';
  if (options.useAi) payload = await maybeEnhance(payload, profile, job as Record<string, unknown>);
  const update = {
    profile_fingerprint: pFp, job_fingerprint: jFp,
    overall_score: payload.overall_score, match_category: payload.match_category,
    confidence_label: payload.confidence.label, confidence_overall: payload.confidence.overall,
    ai_used: Boolean(payload.ai_used), ai_status: String(payload.ai_status || 'not_requested'),
    algorithm_version: ALGORITHM_VERSION, result: payload,
  };
  const saved = await MatchResult.findOneAndUpdate(
    { user_id: options.userId, job_id: job._id, profile_fingerprint: pFp, job_fingerprint: jFp, algorithm_version: ALGORITHM_VERSION },
    { $set: update, $setOnInsert: { user_id: options.userId, job_id: job._id } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return serializeMatch(saved as Record<string, any>);
}

export async function matchJobs(options: { userId: string; jobIds: string[]; forceRefresh?: boolean; useAi?: boolean }) {
  const profile = await getProfileData(options.userId);
  const pFp = profileFingerprint(profile);
  const results: Array<ReturnType<typeof serializeMatch>> = [];
  const warnings: string[] = [];
  const validIds = [...new Set(options.jobIds)].filter((id) => /^[a-f0-9]{24}$/i.test(id));
  if (validIds.length !== options.jobIds.length) warnings.push('Some job identifiers were invalid and were skipped.');
  const jobs = await JobListing.find({ _id: { $in: validIds } }).lean();
  const foundIds = new Set(jobs.map((j) => String(j._id)));
  const missing = validIds.filter((id) => !foundIds.has(id));
  if (missing.length) warnings.push(`${missing.length} job(s) were not found.`);
  if (validIds.length > 100) throw new Error('Too many jobs requested in one batch (max 100).');
  for (const job of jobs) {
    try {
      results.push(await matchJob({ userId: options.userId, jobId: String(job._id), forceRefresh: options.forceRefresh, useAi: options.useAi }));
    } catch (error) {
      warnings.push(`Could not match job ${String(job._id)}: ${error instanceof Error ? error.message : 'error'}`);
    }
  }
  return { profile_fingerprint: pFp, results, warnings };
}
