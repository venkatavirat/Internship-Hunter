import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/services/authService.js';
import { encryptSecret, decryptSecret } from '../src/services/tokenCrypto.js';
import { classifyEmail, detectPlatform } from '../src/services/emailClassifier.js';
import { parseCsv, validateCsvRows } from '../src/services/csvService.js';
import { ALGORITHM_VERSION, computeMatch, jobFingerprint, mergeAiExplanation, profileFingerprint } from '../src/services/matchingService.js';
import { freeModelsFor, isFreeCandidate, normalizeTask, parseCandidate, validateCandidate } from '../src/services/ai/policy.js';

describe('auth password hashing', () => {
  it('hashes with salting and verifies', () => {
    const a = hashPassword('CorrectHorseBattery1!');
    const b = hashPassword('CorrectHorseBattery1!');
    expect(a.hash).not.toBe(b.hash);
    expect(a.salt).not.toBe(b.salt);
    expect(verifyPassword('CorrectHorseBattery1!', a.hash, a.salt)).toBe(true);
    expect(verifyPassword('wrong-password', a.hash, a.salt)).toBe(false);
  });
});

describe('token encryption', () => {
  it('round-trips with random iv and rejects tampering', () => {
    const encrypted = encryptSecret('refresh-token-value');
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain('refresh-token-value');
    expect(decryptSecret(encrypted)).toBe('refresh-token-value');
    const parts = encrypted.split(':');
    const tampered = [parts[0], parts[1], parts[2], parts[3].slice(0, -2) + 'AA'].join(':');
    expect(() => decryptSecret(tampered)).toThrow();
  });
});

describe('email classifier', () => {
  it('detects platforms from sender and body', () => {
    expect(detectPlatform('no-reply@greenhouse.io', '')).toBe('Greenhouse');
    expect(detectPlatform('jobs@lever.co', '')).toBe('Lever');
    expect(detectPlatform('x@unknown.test', 'Apply on linkedin.com')).toBe('LinkedIn');
  });
  it('classifies application received, assessment, interview, offer, rejection', () => {
    expect(classifyEmail({ subject: 'Thanks for applying to Acme', body: 'We have received your application for Software Engineer Intern.', sender: 'no-reply@greenhouse.io' }).classification).toBe('application_received');
    expect(classifyEmail({ subject: 'Online assessment invitation', body: 'Please complete the HackerRank coding assessment within 5 days.', sender: 'jobs@company.com' }).classification).toBe('assessment_invitation');
    expect(classifyEmail({ subject: 'Interview invitation', body: 'We would like to schedule a phone interview next week.', sender: 'recruiter@company.com' }).classification).toBe('interview_invitation');
    expect(classifyEmail({ subject: 'Offer letter', body: 'We are delighted to offer you the internship position.', sender: 'hr@company.com' }).classification).toBe('offer');
    expect(classifyEmail({ subject: 'Update on your application', body: 'Unfortunately we will not be moving forward with your application.', sender: 'hr@company.com' }).classification).toBe('rejection');
    expect(classifyEmail({ subject: 'Lunch tomorrow?', body: 'See you at noon.', sender: 'friend@example.com' }).classification).toBe('unrelated');
  });
});

describe('CSV import validation', () => {
  it('parses quoted cells and validates rows with duplicates', () => {
    const csv = 'title,company,url,status,notes\n"Software Engineer, Intern",Acme,https://acme.test/jobs/1,applied,"Applied, referred"\nBad Row,,not-a-url,bogus,\n';
    expect(parseCsv('a,"b,c"\n1,2')[0]).toEqual(['a', 'b,c']);
    const result = validateCsvRows(csv, [{ url: 'https://acme.test/jobs/1', title: 'Software Engineer, Intern', company: 'Acme' }]);
    expect(result.total_rows).toBe(2);
    expect(result.rows[0].status).toBe('duplicate');
    expect(result.rows[1].status).toBe('error');
    expect(result.valid_count).toBe(0);
    const fresh = validateCsvRows('title,company,url\nSoftware Engineer Intern,Acme,https://acme.test/jobs/2\n', []);
    expect(fresh.valid_count).toBe(1);
  });
});

describe('deterministic matching (deterministic_v3)', () => {
  const profile = {
    full_name: 'Test User', headline: 'CS student', location: 'Remote', skills: 'Python, JavaScript, React, SQL',
    interests: 'software engineering internship remote', experience: 'Built web apps with React and Node', projects: 'Built a React dashboard and Python API',
    education: 'B.Tech Computer Science', preferred_roles: 'Software Engineer Intern', work_mode: 'remote',
  };
  const job = {
    title: 'Software Engineer Intern', company: 'Acme', location: 'Remote',
    description: 'Software Engineer Intern at Acme.\nRequirements:\n- Python\n- JavaScript\n- React\nPreferred: SQL\nEducation: B.Tech Computer Science or related degree.',
    tags: ['python', 'react', 'internship'], work_mode: 'remote', source: 'remotive',
  };

  it('returns deterministic scores and fingerprints', () => {
    expect(ALGORITHM_VERSION).toBe('deterministic_v3');
    const a = computeMatch(profile, job);
    const b = computeMatch(profile, job);
    expect(a).toEqual(b);
    expect(a.overall_score).toBeGreaterThan(50);
    expect(a.method).toBe('deterministic_v3');
    expect(Array.isArray(a.score_breakdown)).toBe(true);
    expect(profileFingerprint(profile)).toBe(profileFingerprint({ ...profile }));
    expect(profileFingerprint(profile)).not.toBe(profileFingerprint({ ...profile, skills: 'Cooking' }));
    expect(jobFingerprint(job)).not.toBe(jobFingerprint({ ...job, description: 'Chef role' }));
  });

  it('AI explanation can never change deterministic score', () => {
    const base = computeMatch(profile, job);
    const merged = mergeAiExplanation(base, { explanation: 'AI explanation text', eligibility_concerns: [], evidence: [{ label: 'Skill', value: 'Python' }] });
    expect(merged.overall_score).toBe(base.overall_score);
    expect(merged.score_breakdown).toEqual(base.score_breakdown);
  });
});

describe('AI free-only policy', () => {
  it('rejects paid models and accepts free catalog models', () => {
    expect(normalizeTask('job_analysis')).toBe('job_description_analysis');
    expect(normalizeTask('job_candidate_matching')).toBe('job_candidate_matching');
    expect(parseCandidate('gemini/gemini-3.5-flash-lite')).toEqual(['gemini', 'gemini-3.5-flash-lite']);
    expect(freeModelsFor('openrouter').length).toBeGreaterThan(0);
    expect(isFreeCandidate('openrouter', 'z-ai/glm-5.3:free')).toBe(true);
    expect(isFreeCandidate('openrouter', 'openai/gpt-4o')).toBe(false);
    expect(() => validateCandidate('gemini', 'gemini-3.5-flash-lite')).not.toThrow();
    expect(() => validateCandidate('openrouter', 'openai/gpt-4o')).toThrow();
  });
});
