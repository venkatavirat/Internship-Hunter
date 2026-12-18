import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { Profile, ResumeVersion } from '../models/index.js';
import {
  MAX_RESUME_UPLOAD_BYTES, ScannedPDFError, assistResume, buildResumeDocx, buildResumePdf,
  compareResumeTexts, extractStructuredProfile, extractTextFromDocx, extractTextFromPdf,
  prioritizeVerifiedProfileSections,
} from '../services/resumeService.js';
import { ApiError } from '../utils/errors.js';

export const resumeRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_RESUME_UPLOAD_BYTES } });

const assistSchema = z.object({
  job_description: z.string().min(20).max(30000),
  resume_text: z.string().min(20).max(50000),
  target_role: z.string().max(200).default(''),
});
const downloadSchema = z.object({
  job_description: z.string().max(30000).default(''),
  target_role: z.string().max(200).default(''),
});
const versionSchema = z.object({
  kind: z.string().max(50).default('uploaded'),
  label: z.string().max(300).default(''),
  source_filename: z.string().max(300).default(''),
  target_role: z.string().max(200).default(''),
  job_description: z.string().max(30000).default(''),
  resume_text: z.string().max(50000).default(''),
  structured: z.record(z.unknown()).default({}),
  tailored_summary: z.string().max(5000).default(''),
  suggested_bullets: z.array(z.string()).max(40).default([]),
});

function serializeVersion(v: Record<string, any>) {
  return {
    id: String(v._id), profile_id: String(v.profile_id || v.user_id || ''),
    kind: v.kind, label: v.label, source_filename: v.source_filename || '',
    target_role: v.target_role || '', job_description: v.job_description || '',
    resume_text: v.resume_text || '', structured: v.structured || {},
    tailored_summary: v.tailored_summary || '',
    suggested_bullets: Array.isArray(v.suggested_bullets) ? v.suggested_bullets : [],
    created_at: v.created_at,
  };
}

async function getProfile(userId: unknown): Promise<Record<string, any>> {
  const existing = await Profile.findOne({ user_id: userId }).lean();
  if (existing) return existing as Record<string, any>;
  const created = await Profile.create({ user_id: userId });
  return created.toObject() as Record<string, any>;
}

resumeRouter.post('/resume/assist', requireAuth, validateBody(assistSchema), async (req, res, next) => {
  try { res.json(await assistResume(req.body)); } catch (error) { next(error); }
});

resumeRouter.post('/resume/extract', requireAuth, upload.single('file'), async (req, res, next) => {
  try {
    const file = req.file;
    if (!file || !file.buffer?.length) throw new ApiError(400, 'Empty file');
    if (file.size > MAX_RESUME_UPLOAD_BYTES) throw new ApiError(400, 'File too large (max 5MB)');
    const filename = (file.originalname || '').toLowerCase();
    const contentType = (file.mimetype || '').toLowerCase();
    let text: string;
    if (filename.endsWith('.pdf') || contentType === 'application/pdf') {
      try { text = await extractTextFromPdf(file.buffer); }
      catch (error) {
        if (error instanceof ScannedPDFError) throw new ApiError(400, error.message);
        throw new ApiError(400, `Could not parse PDF: ${error instanceof Error ? error.name : 'Error'}`);
      }
    } else if (filename.endsWith('.docx')) {
      try { text = await extractTextFromDocx(file.buffer); }
      catch (error) { throw new ApiError(400, error instanceof Error ? error.message : 'Could not parse DOCX'); }
    } else if (filename.endsWith('.txt') || contentType.startsWith('text/')) {
      if (file.buffer.includes(0)) throw new ApiError(400, 'Unsupported binary content in text file. Upload a valid UTF-8 TXT, PDF, or DOCX file.');
      text = file.buffer.toString('utf8');
    } else {
      throw new ApiError(400, 'Unsupported file type. Upload a PDF, DOCX, or TXT file.');
    }
    text = text.trim();
    if (!text) throw new ApiError(400, 'No text could be extracted from the file');
    const structured = extractStructuredProfile(text);
    res.json({
      filename: file.originalname || 'resume', characters: text.length, text: text.slice(0, 20000),
      structured, extraction_method: 'heuristic', content_type: file.mimetype || '',
    });
  } catch (error) {
    if (error instanceof multer.MulterError) return next(new ApiError(400, error.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 5MB)' : error.message));
    next(error);
  }
});

resumeRouter.post('/resume/versions', requireAuth, validateBody(versionSchema), async (req, res, next) => {
  try {
    const profile = await getProfile(req.user!._id);
    const created = await ResumeVersion.create({
      user_id: req.user!._id, kind: (req.body.kind || 'uploaded').slice(0, 50),
      label: (req.body.label || req.body.kind || 'Resume version').slice(0, 300),
      source_filename: (req.body.source_filename || '').slice(0, 300),
      target_role: (req.body.target_role || '').slice(0, 200),
      job_description: req.body.job_description || '', resume_text: req.body.resume_text || '',
      structured: req.body.structured || {}, tailored_summary: req.body.tailored_summary || '',
      suggested_bullets: req.body.suggested_bullets || [],
    });
    res.json(serializeVersion({ ...created.toObject(), profile_id: profile._id }));
  } catch (error) { next(error); }
});

resumeRouter.get('/resume/versions', requireAuth, async (req, res, next) => {
  try {
    const rows = await ResumeVersion.find({ user_id: req.user!._id }).sort({ created_at: -1 }).limit(50).lean();
    res.json(rows.map(serializeVersion));
  } catch (error) { next(error); }
});

resumeRouter.get('/resume/versions/compare', requireAuth, async (req, res, next) => {
  try {
    const { left_id: leftId, right_id: rightId } = req.query as { left_id?: string; right_id?: string };
    if (!leftId || !rightId || !/^[a-f0-9]{24}$/i.test(leftId) || !/^[a-f0-9]{24}$/i.test(rightId)) throw new ApiError(404, 'Resume version not found');
    const [left, right] = await Promise.all([
      ResumeVersion.findOne({ _id: leftId, user_id: req.user!._id }).lean(),
      ResumeVersion.findOne({ _id: rightId, user_id: req.user!._id }).lean(),
    ]);
    if (!left || !right) throw new ApiError(404, 'Resume version not found');
    const textDiff = compareResumeTexts(left.resume_text || '', right.resume_text || '');
    const leftBullets = Array.isArray(left.suggested_bullets) ? left.suggested_bullets : [];
    const rightBullets = Array.isArray(right.suggested_bullets) ? right.suggested_bullets : [];
    const leftSkills = (Array.isArray((left.structured as any)?.skills) ? (left.structured as any).skills : []).map(String);
    const rightSkills = (Array.isArray((right.structured as any)?.skills) ? (right.structured as any).skills : []).map(String);
    const leftKeys = new Set(leftSkills.map((s: string) => s.toLowerCase()));
    const rightKeys = new Set(rightSkills.map((s: string) => s.toLowerCase()));
    res.json({
      left_id: String(left._id), right_id: String(right._id),
      left_label: left.label || `Version ${String(left._id)}`, right_label: right.label || `Version ${String(right._id)}`,
      summary_changed: (left.tailored_summary || '').trim() !== (right.tailored_summary || '').trim(),
      skills_added: rightSkills.filter((s: string) => !leftKeys.has(s.toLowerCase())).slice(0, 40),
      skills_removed: leftSkills.filter((s: string) => !rightKeys.has(s.toLowerCase())).slice(0, 40),
      added_bullets: rightBullets.filter((b: string) => !leftBullets.includes(b)).slice(0, 40),
      removed_bullets: leftBullets.filter((b: string) => !rightBullets.includes(b)).slice(0, 40),
      added_lines: textDiff.added_lines, removed_lines: textDiff.removed_lines,
    });
  } catch (error) { next(error); }
});

resumeRouter.get('/resume/versions/:versionId', requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.versionId)) throw new ApiError(404, 'Resume version not found');
    const version = await ResumeVersion.findOne({ _id: req.params.versionId, user_id: req.user!._id }).lean();
    if (!version) throw new ApiError(404, 'Resume version not found');
    res.json(serializeVersion(version));
  } catch (error) { next(error); }
});

async function verifiedSections(userId: unknown, body: { target_role: string; job_description: string }) {
  const profile = await getProfile(userId);
  const source: Array<[string, string]> = [
    ['Candidate-provided Resume Text', profile.resume_text || ''],
    ['Experience', profile.experience || ''],
    ['Projects', profile.projects || ''],
    ['Skills', profile.skills || ''],
    ['Education', profile.education || ''],
    ['Certifications', profile.certifications || ''],
    ['Links', profile.links || ''],
  ];
  if (!source.some(([, content]) => content.trim()) && !(profile.name || profile.email || profile.location || profile.phone)) {
    throw new ApiError(400, 'Save candidate details in your profile before downloading a resume.');
  }
  return { profile, sections: prioritizeVerifiedProfileSections(source, `${body.target_role}\n${body.job_description}`) };
}

resumeRouter.post('/resume/preview', requireAuth, validateBody(downloadSchema), async (req, res, next) => {
  try {
    const { profile, sections } = await verifiedSections(req.user!._id, req.body);
    res.json({
      name: profile.name || 'Candidate', email: profile.email || '', phone: profile.phone || '',
      location: profile.location || '', target_role: req.body.target_role || '',
      sections: sections.map(([title, content]) => ({ title, content })),
    });
  } catch (error) { next(error); }
});

resumeRouter.post('/resume/tailored-pdf', requireAuth, validateBody(downloadSchema), async (req, res, next) => {
  try {
    const { profile, sections } = await verifiedSections(req.user!._id, req.body);
    const pdf = await buildResumePdf({
      name: profile.name || 'Candidate', email: profile.email || '', phone: profile.phone || '',
      location: profile.location || '', sections, targetRole: req.body.target_role || '',
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="profile_resume.pdf"');
    res.send(pdf);
  } catch (error) { next(error); }
});

resumeRouter.post('/resume/tailored-docx', requireAuth, validateBody(downloadSchema), async (req, res, next) => {
  try {
    const { profile, sections } = await verifiedSections(req.user!._id, req.body);
    const docx = await buildResumeDocx({
      name: profile.name || 'Candidate', email: profile.email || '', phone: profile.phone || '',
      location: profile.location || '', sections, targetRole: req.body.target_role || '',
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', 'attachment; filename="profile_resume.docx"');
    res.send(docx);
  } catch (error) { next(error); }
});
