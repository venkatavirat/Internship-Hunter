import { JobListing, MatchResult, Profile } from '../models/index.js';
import { ALGORITHM_VERSION, computeMatch, jobFingerprint, maybeEnhanceWithAi, profileFingerprint, type MatchResult as MatchPayload } from './matchingService.js';

function serializeMatch(doc: Record<string, any>, cached: boolean) {
  const result = (doc.result || {}) as Record<string, unknown>;
  return {
    job_id: String(doc.job_id),
    profile_fingerprint: doc.profile_fingerprint,
    job_fingerprint: doc.job_fingerprint,
    method: doc.algorithm_version || ALGORITHM_VERSION,
    algorithm_version: doc.algorithm_version,
    matched_at: doc.updated_at || doc.created_at,
    computed_at: doc.updated_at,
    cached,
    ai_used: Boolean(doc.ai_used),
    ai_status: doc.ai_status || 'not_requested',
    ...result,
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
    if (existing) {
      if (options.useAi && existing.ai_status === 'skipped') {
        const base = { ...(existing.result as MatchPayload) };
        if (base && typeof base === 'object' && 'overall_score' in base) {
          const enhanced = await maybeEnhanceWithAi(base, { profile, job: job as Record<string, unknown> });
          await MatchResult.updateOne(
            { _id: existing._id },
            {
              $set: {
                overall_score: enhanced.overall_score, match_category: enhanced.match_category,
                confidence_label: enhanced.confidence.label, confidence_overall: enhanced.confidence.overall,
                ai_used: Boolean(enhanced.ai_used), ai_status: String(enhanced.ai_status || 'not_requested'),
                result: enhanced,
              },
            },
          );
          return serializeMatch({
            ...existing,
            overall_score: enhanced.overall_score, match_category: enhanced.match_category,
            ai_used: Boolean(enhanced.ai_used), ai_status: String(enhanced.ai_status || 'not_requested'),
            result: enhanced,
          }, false);
        }
      }
      return serializeMatch(existing as Record<string, any>, true);
    }
  }

  const base: MatchPayload = { ...computeMatch(profile, job as Record<string, unknown>), job_id: options.jobId };
  let payload: MatchPayload;
  if (options.useAi) {
    payload = await maybeEnhanceWithAi(base, { profile, job: job as Record<string, unknown> });
  } else {
    payload = {
      ...base,
      ai_used: false,
      ai_status: 'skipped',
      ai_note: 'Deterministic score shown (AI explanation not requested).',
    };
  }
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
  return serializeMatch(saved as Record<string, any>, false);
}

export async function matchJobs(options: { userId: string; jobIds: string[]; forceRefresh?: boolean; useAi?: boolean }) {
  const profile = await getProfileData(options.userId);
  const pFp = profileFingerprint(profile);
  const warnings: string[] = [];
  if (!['skills', 'resume_text', 'projects', 'experience', 'education'].some((key) => String(profile[key] || '').trim())) {
    warnings.push('Candidate profile is mostly empty. Add skills, education, projects, or resume text for meaningful match scores.');
  }
  const results: Array<ReturnType<typeof serializeMatch>> = [];
  const seen = new Set<string>();
  for (const jid of options.jobIds) {
    if (seen.has(jid)) continue;
    seen.add(jid);
    try {
      results.push(await matchJob({ userId: options.userId, jobId: jid, forceRefresh: options.forceRefresh, useAi: options.useAi }));
    } catch {
      warnings.push(`Job ${jid} could not be matched.`);
    }
  }
  return { profile_fingerprint: pFp, results, warnings };
}
