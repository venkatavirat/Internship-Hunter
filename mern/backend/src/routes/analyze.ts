import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { Profile } from '../models/index.js';
import { analyzeJob } from '../services/analysisService.js';
import { ApiError } from '../utils/errors.js';
import { emitToUser } from '../services/realtime.js';

export const analyzeRouter = Router();

const analyzeSchema = z.object({
  job_description: z.string().min(20).max(30000),
  resume_text: z.string().max(50000).default(''),
  skills: z.string().max(4000).default(''),
  interests: z.string().max(4000).default(''),
});

analyzeRouter.post('/analyze', requireAuth, validateBody(analyzeSchema), async (req, res, next) => {
  try {
    const profile = await Profile.findOne({ user_id: req.user!._id }).lean();
    const raw = (profile || {}) as Record<string, any>;
    const result = await analyzeJob({
      job_description: req.body.job_description,
      resume_text: req.body.resume_text || raw.resume_text || '',
      skills: req.body.skills || raw.skills || '',
      interests: req.body.interests || raw.interests || '',
      education: raw.education || '',
      location: raw.location || '',
      projects: raw.projects || '',
      experience: raw.experience || '',
      certifications: raw.certifications || '',
    });
    emitToUser(String(req.user!._id), 'analysis:completed', { score: result.suitability.score, ai_used: result.ai_used });
    res.json(result);
  } catch (error) {
    if (error instanceof Error && error.name === 'AIServiceError') return next(new ApiError(503, error.message));
    next(error);
  }
});
