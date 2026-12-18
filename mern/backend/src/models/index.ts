import mongoose, { Schema, type Model, type Types } from 'mongoose';

export type ObjectIdLike = Types.ObjectId | string;

const { Schema: S } = mongoose;

const timestamps = { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } } as const;

/* ----------------------------- Identity ----------------------------- */

export interface UserDoc {
  _id: Types.ObjectId;
  email: string;
  password_hash: string;
  password_salt: string;
  role: 'user' | 'admin';
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  last_login_at?: Date | null;
  legacy_id?: number | null;
}

const userSchema = new S<UserDoc>({
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 320 },
  password_hash: { type: String, required: true, default: '' },
  password_salt: { type: String, required: true, default: '' },
  role: { type: String, enum: ['user', 'admin'], default: 'user', index: true },
  is_active: { type: Boolean, default: true },
  last_login_at: { type: Date, default: null },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'users' });
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ legacy_id: 1 }, { unique: true, partialFilterExpression: { legacy_id: { $type: 'number' } } });
export const User = mongoose.models.User as Model<UserDoc> || mongoose.model<UserDoc>('User', userSchema);

export interface UserSessionDoc {
  _id: Types.ObjectId;
  token_hash: string;
  user_id: Types.ObjectId;
  csrf_hash: string;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
  revoked_at?: Date | null;
  last_seen_at?: Date | null;
  user_agent_hash: string;
  ip_hash: string;
}
const userSessionSchema = new S<UserSessionDoc>({
  token_hash: { type: String, required: true },
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true, index: true },
  csrf_hash: { type: String, default: '' },
  expires_at: { type: Date, required: true },
  revoked_at: { type: Date, default: null, index: true },
  last_seen_at: { type: Date, default: null },
  user_agent_hash: { type: String, default: '' },
  ip_hash: { type: String, default: '' },
}, { ...timestamps, collection: 'user_sessions' });
userSessionSchema.index({ token_hash: 1 }, { unique: true });
userSessionSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
export const UserSession = mongoose.models.UserSession as Model<UserSessionDoc> || mongoose.model<UserSessionDoc>('UserSession', userSessionSchema);

export interface ProfileDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  name: string;
  email: string;
  location: string;
  education: string;
  skills: string;
  interests: string;
  resume_text: string;
  phone: string;
  links: string;
  projects: string;
  experience: string;
  certifications: string;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const profileSchema = new S<ProfileDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, default: '', maxlength: 200 },
  email: { type: String, default: '', maxlength: 200 },
  location: { type: String, default: '', maxlength: 200 },
  education: { type: String, default: '' },
  skills: { type: String, default: '' },
  interests: { type: String, default: '' },
  resume_text: { type: String, default: '' },
  phone: { type: String, default: '', maxlength: 100 },
  links: { type: String, default: '' },
  projects: { type: String, default: '' },
  experience: { type: String, default: '' },
  certifications: { type: String, default: '' },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'profiles' });
profileSchema.index({ user_id: 1 }, { unique: true });
profileSchema.index({ legacy_id: 1 }, { unique: true, partialFilterExpression: { legacy_id: { $type: 'number' } } });
export const Profile = mongoose.models.Profile as Model<ProfileDoc> || mongoose.model<ProfileDoc>('Profile', profileSchema);

export interface ResumeVersionDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  kind: string;
  label: string;
  source_filename: string;
  target_role: string;
  job_description: string;
  resume_text: string;
  structured: Record<string, unknown>;
  tailored_summary: string;
  suggested_bullets: string[];
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const resumeVersionSchema = new S<ResumeVersionDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  kind: { type: String, default: 'uploaded', maxlength: 50 },
  label: { type: String, default: '', maxlength: 300 },
  source_filename: { type: String, default: '', maxlength: 300 },
  target_role: { type: String, default: '', maxlength: 200 },
  job_description: { type: String, default: '' },
  resume_text: { type: String, default: '' },
  structured: { type: S.Types.Mixed, default: {} },
  tailored_summary: { type: String, default: '' },
  suggested_bullets: { type: [String], default: [] },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'resume_versions' });
resumeVersionSchema.index({ user_id: 1, created_at: -1 });
export const ResumeVersion = mongoose.models.ResumeVersion as Model<ResumeVersionDoc> || mongoose.model<ResumeVersionDoc>('ResumeVersion', resumeVersionSchema);

/* ----------------------------- Jobs ----------------------------- */

export interface JobListingDoc {
  _id: Types.ObjectId;
  dedupe_key: string;
  external_id: string;
  source: string;
  title: string;
  company: string;
  location: string;
  country: string;
  work_mode: string;
  url: string;
  application_url: string;
  description: string;
  tags: string[];
  required_skills: string[];
  preferred_skills: string[];
  salary_text: string;
  posted_at: string;
  discovered_at: Date;
  last_seen_at: Date;
  expires_at?: Date | null;
  is_expired: boolean;
  job_type: string;
  category: string;
  status: string;
  match_score?: number | null;
  eligibility: string;
  evaluation?: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const jobListingSchema = new S<JobListingDoc>({
  dedupe_key: { type: String, required: true, maxlength: 300 },
  external_id: { type: String, default: '', maxlength: 200 },
  source: { type: String, default: '', maxlength: 100, index: true },
  title: { type: String, default: '', maxlength: 300 },
  company: { type: String, default: '', maxlength: 300 },
  location: { type: String, default: '', maxlength: 200 },
  country: { type: String, default: '', maxlength: 120 },
  work_mode: { type: String, default: 'unknown', maxlength: 40 },
  url: { type: String, default: '' },
  application_url: { type: String, default: '' },
  description: { type: String, default: '' },
  tags: { type: [String], default: [] },
  required_skills: { type: [String], default: [] },
  preferred_skills: { type: [String], default: [] },
  salary_text: { type: String, default: '', maxlength: 300 },
  posted_at: { type: String, default: '', maxlength: 100 },
  discovered_at: { type: Date, default: () => new Date() },
  last_seen_at: { type: Date, default: () => new Date() },
  expires_at: { type: Date, default: null },
  is_expired: { type: Boolean, default: false, index: true },
  job_type: { type: String, default: '', maxlength: 100 },
  category: { type: String, default: '', maxlength: 100 },
  status: { type: String, default: 'discovered' },
  match_score: { type: Number, default: null },
  eligibility: { type: String, default: '' },
  evaluation: { type: S.Types.Mixed, default: null },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'job_listings' });
jobListingSchema.index({ dedupe_key: 1 }, { unique: true });
jobListingSchema.index({ title: 1, source: 1 });
jobListingSchema.index({ last_seen_at: -1 });
jobListingSchema.index({ legacy_id: 1 }, { unique: true, partialFilterExpression: { legacy_id: { $type: 'number' } } });
export const JobListing = mongoose.models.JobListing as Model<JobListingDoc> || mongoose.model<JobListingDoc>('JobListing', jobListingSchema);

export interface JobSourceStateDoc {
  _id: Types.ObjectId;
  source: string;
  last_attempt_at?: Date | null;
  last_success_at?: Date | null;
  status: string;
  result_count: number;
  warning: string;
  created_at: Date;
  updated_at: Date;
}
const jobSourceStateSchema = new S<JobSourceStateDoc>({
  source: { type: String, required: true, maxlength: 100 },
  last_attempt_at: { type: Date, default: null },
  last_success_at: { type: Date, default: null },
  status: { type: String, default: 'unknown', maxlength: 30 },
  result_count: { type: Number, default: 0 },
  warning: { type: String, default: '', maxlength: 1000 },
}, { ...timestamps, collection: 'job_source_states' });
jobSourceStateSchema.index({ source: 1 }, { unique: true });
export const JobSourceState = mongoose.models.JobSourceState as Model<JobSourceStateDoc> || mongoose.model<JobSourceStateDoc>('JobSourceState', jobSourceStateSchema);

export interface SavedSearchDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  name: string;
  query: string;
  filters: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const savedSearchSchema = new S<SavedSearchDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, default: '', maxlength: 200 },
  query: { type: String, default: '', maxlength: 200 },
  filters: { type: S.Types.Mixed, default: {} },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'saved_searches' });
savedSearchSchema.index({ user_id: 1, updated_at: -1 });
export const SavedSearch = mongoose.models.SavedSearch as Model<SavedSearchDoc> || mongoose.model<SavedSearchDoc>('SavedSearch', savedSearchSchema);

export interface MatchResultDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  job_id: Types.ObjectId;
  profile_fingerprint: string;
  job_fingerprint: string;
  overall_score: number;
  match_category: string;
  confidence_label: string;
  confidence_overall: number;
  ai_used: boolean;
  ai_status: string;
  algorithm_version: string;
  result: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const matchResultSchema = new S<MatchResultDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  job_id: { type: S.Types.ObjectId, ref: 'JobListing', required: true },
  profile_fingerprint: { type: String, default: '' },
  job_fingerprint: { type: String, default: '' },
  overall_score: { type: Number, default: 0 },
  match_category: { type: String, default: '' },
  confidence_label: { type: String, default: '' },
  confidence_overall: { type: Number, default: 0 },
  ai_used: { type: Boolean, default: false },
  ai_status: { type: String, default: 'not_requested' },
  algorithm_version: { type: String, default: 'deterministic_v3' },
  result: { type: S.Types.Mixed, default: {} },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'match_results' });
matchResultSchema.index(
  { user_id: 1, job_id: 1, profile_fingerprint: 1, job_fingerprint: 1, algorithm_version: 1 },
  { unique: true },
);
export const MatchResult = mongoose.models.MatchResult as Model<MatchResultDoc> || mongoose.model<MatchResultDoc>('MatchResult', matchResultSchema);

/* ----------------------------- Applications ----------------------------- */

export const APPLICATION_STATUSES = [
  'interested', 'preparing', 'saved', 'queued', 'manual_review', 'applied',
  'application_received', 'assessment', 'interview', 'shortlisted', 'offer',
  'rejected', 'withdrawn', 'no_response', 'failed',
] as const;

export interface ApplicationDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  job_id: string;
  source: string;
  title: string;
  company: string;
  location: string;
  url: string;
  status: string;
  notes: string;
  origin: string;
  job_description: string;
  match_score?: number | null;
  applied_date: string;
  deadline_date: string;
  follow_up_date: string;
  employment_type: string;
  salary_text: string;
  resume_used: string;
  cover_letter: string;
  recruiter_name: string;
  recruiter_email: string;
  next_action: string;
  interview_date: string;
  assessment_deadline: string;
  follow_up_done: boolean;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const applicationSchema = new S<ApplicationDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  job_id: { type: String, default: '', index: true },
  source: { type: String, default: '', maxlength: 100 },
  title: { type: String, default: '', maxlength: 300 },
  company: { type: String, default: '', maxlength: 300 },
  location: { type: String, default: '', maxlength: 200 },
  url: { type: String, default: '' },
  status: { type: String, default: 'saved', maxlength: 50 },
  notes: { type: String, default: '' },
  origin: { type: String, default: 'manual', maxlength: 30 },
  job_description: { type: String, default: '' },
  match_score: { type: Number, default: null },
  applied_date: { type: String, default: '', maxlength: 32 },
  deadline_date: { type: String, default: '', maxlength: 32 },
  follow_up_date: { type: String, default: '', maxlength: 32 },
  employment_type: { type: String, default: '', maxlength: 80 },
  salary_text: { type: String, default: '', maxlength: 300 },
  resume_used: { type: String, default: '', maxlength: 300 },
  cover_letter: { type: String, default: '' },
  recruiter_name: { type: String, default: '', maxlength: 200 },
  recruiter_email: { type: String, default: '', maxlength: 200 },
  next_action: { type: String, default: '', maxlength: 500 },
  interview_date: { type: String, default: '', maxlength: 64 },
  assessment_deadline: { type: String, default: '', maxlength: 64 },
  follow_up_done: { type: Boolean, default: false },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'applications' });
applicationSchema.index({ user_id: 1, updated_at: -1 });
applicationSchema.index({ user_id: 1, status: 1 });
applicationSchema.index({ user_id: 1, url: 1 });
applicationSchema.index({ legacy_id: 1 }, { unique: true, partialFilterExpression: { legacy_id: { $type: 'number' } } });
export const Application = mongoose.models.Application as Model<ApplicationDoc> || mongoose.model<ApplicationDoc>('Application', applicationSchema);

export interface ApplicationEventDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  application_id: Types.ObjectId;
  event_type: string;
  previous_status: string;
  new_status: string;
  source: string;
  email_message_id?: Types.ObjectId | null;
  note: string;
  occurred_at: Date;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const applicationEventSchema = new S<ApplicationEventDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  application_id: { type: S.Types.ObjectId, ref: 'Application', required: true, index: true },
  event_type: { type: String, default: 'updated', maxlength: 50 },
  previous_status: { type: String, default: '', maxlength: 50 },
  new_status: { type: String, default: '', maxlength: 50 },
  source: { type: String, default: 'manual', maxlength: 50 },
  email_message_id: { type: S.Types.ObjectId, default: null },
  note: { type: String, default: '' },
  occurred_at: { type: Date, default: () => new Date() },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'application_events' });
applicationEventSchema.index({ application_id: 1, occurred_at: 1 });
applicationEventSchema.index({ user_id: 1 });
export const ApplicationEvent = mongoose.models.ApplicationEvent as Model<ApplicationEventDoc> || mongoose.model<ApplicationEventDoc>('ApplicationEvent', applicationEventSchema);

/* ----------------------------- Email ----------------------------- */

export interface EmailAccountDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  provider: 'gmail' | 'outlook';
  email_address: string;
  encrypted_access_token: string;
  encrypted_refresh_token: string;
  token_expires_at?: Date | null;
  scopes: string;
  status: 'connected' | 'error' | 'disconnected';
  connected_at: Date;
  last_sync_at?: Date | null;
  last_attempt_at?: Date | null;
  last_error: string;
  sync_cursor: string;
  sync_cursor_type: string;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const emailAccountSchema = new S<EmailAccountDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  provider: { type: String, enum: ['gmail', 'outlook'], required: true },
  email_address: { type: String, default: '', lowercase: true, maxlength: 320 },
  encrypted_access_token: { type: String, default: '' },
  encrypted_refresh_token: { type: String, default: '' },
  token_expires_at: { type: Date, default: null },
  scopes: { type: String, default: '' },
  status: { type: String, default: 'connected' },
  connected_at: { type: Date, default: () => new Date() },
  last_sync_at: { type: Date, default: null },
  last_attempt_at: { type: Date, default: null },
  last_error: { type: String, default: '' },
  sync_cursor: { type: String, default: '' },
  sync_cursor_type: { type: String, default: '' },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'email_accounts' });
emailAccountSchema.index({ user_id: 1, provider: 1, email_address: 1 }, { unique: true });
export const EmailAccount = mongoose.models.EmailAccount as Model<EmailAccountDoc> || mongoose.model<EmailAccountDoc>('EmailAccount', emailAccountSchema);

export interface EmailOAuthStateDoc {
  _id: Types.ObjectId;
  state_hash: string;
  user_id: Types.ObjectId;
  provider: string;
  redirect_uri: string;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
  used_at?: Date | null;
}
const emailOAuthStateSchema = new S<EmailOAuthStateDoc>({
  state_hash: { type: String, required: true },
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  provider: { type: String, default: '' },
  redirect_uri: { type: String, default: '' },
  expires_at: { type: Date, required: true },
  used_at: { type: Date, default: null },
}, { ...timestamps, collection: 'email_oauth_states' });
emailOAuthStateSchema.index({ state_hash: 1 }, { unique: true });
emailOAuthStateSchema.index({ expires_at: 1 }, { expireAfterSeconds: 3600 });
export const EmailOAuthState = mongoose.models.EmailOAuthState as Model<EmailOAuthStateDoc> || mongoose.model<EmailOAuthStateDoc>('EmailOAuthState', emailOAuthStateSchema);

export interface EmailMessageDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  account_id: Types.ObjectId;
  provider: string;
  provider_message_id: string;
  internet_message_id: string;
  thread_id: string;
  dedupe_hash: string;
  sender: string;
  sender_name: string;
  subject: string;
  received_at?: Date | null;
  snippet: string;
  body_text: string;
  platform: string;
  classification: string;
  confidence: number;
  confidence_band: string;
  status: string;
  reason: string;
  extracted: Record<string, unknown>;
  application_id?: Types.ObjectId | null;
  duplicate_of_id?: Types.ObjectId | null;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const emailMessageSchema = new S<EmailMessageDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  account_id: { type: S.Types.ObjectId, ref: 'EmailAccount', required: true },
  provider: { type: String, default: '' },
  provider_message_id: { type: String, default: '' },
  internet_message_id: { type: String, default: '' },
  thread_id: { type: String, default: '' },
  dedupe_hash: { type: String, default: '', index: true },
  sender: { type: String, default: '' },
  sender_name: { type: String, default: '' },
  subject: { type: String, default: '', maxlength: 500 },
  received_at: { type: Date, default: null },
  snippet: { type: String, default: '' },
  body_text: { type: String, default: '' },
  platform: { type: String, default: '' },
  classification: { type: String, default: 'unrelated', index: true },
  confidence: { type: Number, default: 0 },
  confidence_band: { type: String, default: 'low' },
  status: { type: String, default: 'ignored', index: true },
  reason: { type: String, default: '' },
  extracted: { type: S.Types.Mixed, default: {} },
  application_id: { type: S.Types.ObjectId, ref: 'Application', default: null },
  duplicate_of_id: { type: S.Types.ObjectId, default: null },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'email_messages' });
emailMessageSchema.index({ account_id: 1, provider_message_id: 1 }, { unique: true });
emailMessageSchema.index({ user_id: 1, status: 1, received_at: -1 });
export const EmailMessage = mongoose.models.EmailMessage as Model<EmailMessageDoc> || mongoose.model<EmailMessageDoc>('EmailMessage', emailMessageSchema);

export interface EmailSyncRunDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  account_id?: Types.ObjectId | null;
  kind: string;
  status: string;
  fetched: number;
  processed: number;
  created_apps: number;
  updated_apps: number;
  review_items: number;
  duplicates: number;
  ignored: number;
  failed: number;
  message: string;
  created_at: Date;
  updated_at: Date;
  finished_at?: Date | null;
  legacy_id?: number | null;
}
const emailSyncRunSchema = new S<EmailSyncRunDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  account_id: { type: S.Types.ObjectId, ref: 'EmailAccount', default: null },
  kind: { type: String, default: 'manual' },
  status: { type: String, default: 'running', index: true },
  fetched: { type: Number, default: 0 },
  processed: { type: Number, default: 0 },
  created_apps: { type: Number, default: 0 },
  updated_apps: { type: Number, default: 0 },
  review_items: { type: Number, default: 0 },
  duplicates: { type: Number, default: 0 },
  ignored: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  message: { type: String, default: '' },
  finished_at: { type: Date, default: null },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'email_sync_runs' });
emailSyncRunSchema.index({ user_id: 1, created_at: -1 });
export const EmailSyncRun = mongoose.models.EmailSyncRun as Model<EmailSyncRunDoc> || mongoose.model<EmailSyncRunDoc>('EmailSyncRun', emailSyncRunSchema);

/* ----------------------------- Automation ----------------------------- */

export interface AutomationSettingsDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  enabled: boolean;
  paused: boolean;
  emergency_stop: boolean;
  daily_limit: number;
  min_match_score: number;
  allowed_locations: string;
  allowed_roles: string;
  excluded_companies: string;
  mode: string;
  default_query: string;
  schedule_frequency: string;
  schedule_timezone: string;
  email_sync_enabled: boolean;
  email_sync_frequency: string;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const automationSettingsSchema = new S<AutomationSettingsDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: false, default: null },
  enabled: { type: Boolean, default: false },
  paused: { type: Boolean, default: false },
  emergency_stop: { type: Boolean, default: false },
  daily_limit: { type: Number, default: 5, min: 1, max: 100 },
  min_match_score: { type: Number, default: 70, min: 0, max: 100 },
  allowed_locations: { type: String, default: '' },
  allowed_roles: { type: String, default: '' },
  excluded_companies: { type: String, default: '' },
  mode: { type: String, default: 'manual_review_only' },
  default_query: { type: String, default: 'software engineering intern', maxlength: 120 },
  schedule_frequency: { type: String, default: 'daily' },
  schedule_timezone: { type: String, default: 'UTC' },
  email_sync_enabled: { type: Boolean, default: false },
  email_sync_frequency: { type: String, default: 'every_6h' },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'automation_settings' });
automationSettingsSchema.index({ user_id: 1 }, { unique: true });
export const AutomationSettings = mongoose.models.AutomationSettings as Model<AutomationSettingsDoc> || mongoose.model<AutomationSettingsDoc>('AutomationSettings', automationSettingsSchema);

export interface AutomationRunDoc {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId | null;
  kind: string;
  status: string;
  discovered: number;
  evaluated: number;
  queued: number;
  submitted: number;
  failed: number;
  message: string;
  created_at: Date;
  updated_at: Date;
  finished_at?: Date | null;
  legacy_id?: number | null;
}
const automationRunSchema = new S<AutomationRunDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', default: null },
  kind: { type: String, default: 'manual' },
  status: { type: String, default: 'running' },
  discovered: { type: Number, default: 0 },
  evaluated: { type: Number, default: 0 },
  queued: { type: Number, default: 0 },
  submitted: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  message: { type: String, default: '' },
  finished_at: { type: Date, default: null },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'automation_runs' });
automationRunSchema.index({ user_id: 1, created_at: -1 });
export const AutomationRun = mongoose.models.AutomationRun as Model<AutomationRunDoc> || mongoose.model<AutomationRunDoc>('AutomationRun', automationRunSchema);

export interface AutomationLogDoc {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId | null;
  run_id?: Types.ObjectId | null;
  level: string;
  event: string;
  message: string;
  job_key: string;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const automationLogSchema = new S<AutomationLogDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', default: null },
  run_id: { type: S.Types.ObjectId, default: null, index: true },
  level: { type: String, default: 'info' },
  event: { type: String, default: '' },
  message: { type: String, default: '' },
  job_key: { type: String, default: '' },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'automation_logs' });
automationLogSchema.index({ user_id: 1, created_at: -1 });
export const AutomationLog = mongoose.models.AutomationLog as Model<AutomationLogDoc> || mongoose.model<AutomationLogDoc>('AutomationLog', automationLogSchema);

export interface AutomationQueueItemDoc {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  job_listing_id?: Types.ObjectId | null;
  run_id?: Types.ObjectId | null;
  external_id: string;
  source: string;
  title: string;
  company: string;
  location: string;
  url: string;
  description: string;
  match_score?: number | null;
  analysis_mode: string;
  selection_reason: string;
  matched_skills: string[];
  missing_skills: string[];
  status: string;
  application_id?: Types.ObjectId | null;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const automationQueueItemSchema = new S<AutomationQueueItemDoc>({
  user_id: { type: S.Types.ObjectId, ref: 'User', required: true },
  job_listing_id: { type: S.Types.ObjectId, ref: 'JobListing', default: null },
  run_id: { type: S.Types.ObjectId, ref: 'AutomationRun', default: null },
  external_id: { type: String, default: '' },
  source: { type: String, default: '' },
  title: { type: String, default: '' },
  company: { type: String, default: '' },
  location: { type: String, default: '' },
  url: { type: String, default: '' },
  description: { type: String, default: '' },
  match_score: { type: Number, default: null },
  analysis_mode: { type: String, default: 'rule_based' },
  selection_reason: { type: String, default: '' },
  matched_skills: { type: [String], default: [] },
  missing_skills: { type: [String], default: [] },
  status: { type: String, default: 'pending', index: true },
  application_id: { type: S.Types.ObjectId, ref: 'Application', default: null },
  legacy_id: { type: Number, default: null },
}, { ...timestamps, collection: 'automation_queue_items' });
automationQueueItemSchema.index({ user_id: 1, status: 1, match_score: -1 });
export const AutomationQueueItem = mongoose.models.AutomationQueueItem as Model<AutomationQueueItemDoc> || mongoose.model<AutomationQueueItemDoc>('AutomationQueueItem', automationQueueItemSchema);

/* ----------------------------- AI accounting ----------------------------- */

export interface AIUsageDailyDoc {
  _id: Types.ObjectId;
  day: string;
  provider: string;
  model: string;
  request_count: number;
  failed_count: number;
  rate_limited_count: number;
  fallback_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_inr: number;
  created_at: Date;
  updated_at: Date;
}
const aiUsageDailySchema = new S<AIUsageDailyDoc>({
  day: { type: String, required: true },
  provider: { type: String, required: true },
  model: { type: String, required: true },
  request_count: { type: Number, default: 0 },
  failed_count: { type: Number, default: 0 },
  rate_limited_count: { type: Number, default: 0 },
  fallback_count: { type: Number, default: 0 },
  prompt_tokens: { type: Number, default: 0 },
  completion_tokens: { type: Number, default: 0 },
  total_tokens: { type: Number, default: 0 },
  estimated_cost_inr: { type: Number, default: 0 },
}, { ...timestamps, collection: 'ai_usage_daily' });
aiUsageDailySchema.index({ day: 1, provider: 1, model: 1 }, { unique: true });
export const AIUsageDaily = mongoose.models.AIUsageDaily as Model<AIUsageDailyDoc> || mongoose.model<AIUsageDailyDoc>('AIUsageDaily', aiUsageDailySchema);

export interface AIUsageEventDoc {
  _id: Types.ObjectId;
  task: string;
  provider: string;
  model: string;
  outcome: string;
  status_code?: number | null;
  latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_inr: number;
  detail: string;
  created_at: Date;
  updated_at: Date;
  legacy_id?: number | null;
}
const aiUsageEventSchema = new S<AIUsageEventDoc>({
  task: { type: String, default: '' },
  provider: { type: String, default: '' },
  model: { type: String, default: '' },
  outcome: { type: String, default: 'failure' },
  status_code: { type: Number, default: null },
  latency_ms: { type: Number, default: 0 },
  prompt_tokens: { type: Number, default: 0 },
  completion_tokens: { type: Number, default: 0 },
  total_tokens: { type: Number, default: 0 },
  estimated_cost_inr: { type: Number, default: 0 },
  detail: { type: String, default: '' },
  legacy_id: { type: Number, default: null },
  created_at: { type: Date, default: () => new Date() },
}, { collection: 'ai_usage_events', timestamps: { createdAt: 'created_at', updatedAt: false } });
aiUsageEventSchema.index({ created_at: -1 });
export const AIUsageEvent = mongoose.models.AIUsageEvent as Model<AIUsageEventDoc> || mongoose.model<AIUsageEventDoc>('AIUsageEvent', aiUsageEventSchema);

export interface AIProviderStateDoc {
  _id: Types.ObjectId;
  provider: string;
  verified: boolean;
  last_success_at?: Date | null;
  last_success_model: string;
  last_success_task: string;
  last_latency_ms: number;
  last_tokens: number;
  last_error_at?: Date | null;
  last_error: string;
  consecutive_failures: number;
  circuit_open_until?: Date | null;
  rate_limited_until?: Date | null;
  created_at: Date;
  updated_at: Date;
}
const aiProviderStateSchema = new S<AIProviderStateDoc>({
  provider: { type: String, required: true },
  verified: { type: Boolean, default: false },
  last_success_at: { type: Date, default: null },
  last_success_model: { type: String, default: '' },
  last_success_task: { type: String, default: '' },
  last_latency_ms: { type: Number, default: 0 },
  last_tokens: { type: Number, default: 0 },
  last_error_at: { type: Date, default: null },
  last_error: { type: String, default: '' },
  consecutive_failures: { type: Number, default: 0 },
  circuit_open_until: { type: Date, default: null },
  rate_limited_until: { type: Date, default: null },
}, { ...timestamps, collection: 'ai_provider_states' });
aiProviderStateSchema.index({ provider: 1 }, { unique: true });
export const AIProviderState = mongoose.models.AIProviderState as Model<AIProviderStateDoc> || mongoose.model<AIProviderStateDoc>('AIProviderState', aiProviderStateSchema);

export interface AICacheEntryDoc {
  _id: Types.ObjectId;
  cache_key: string;
  task: string;
  provider: string;
  model: string;
  payload: Record<string, unknown>;
  hit_count: number;
  created_at: Date;
  expires_at: Date;
}
const aiCacheEntrySchema = new S<AICacheEntryDoc>({
  cache_key: { type: String, required: true },
  task: { type: String, default: '' },
  provider: { type: String, default: '' },
  model: { type: String, default: '' },
  payload: { type: S.Types.Mixed, default: {} },
  hit_count: { type: Number, default: 0 },
  expires_at: { type: Date, required: true },
}, { collection: 'ai_cache_entries', timestamps: { createdAt: 'created_at', updatedAt: false } });
aiCacheEntrySchema.index({ cache_key: 1 }, { unique: true });
aiCacheEntrySchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
export const AICacheEntry = mongoose.models.AICacheEntry as Model<AICacheEntryDoc> || mongoose.model<AICacheEntryDoc>('AICacheEntry', aiCacheEntrySchema);

export { JobLock } from './runtime.js';

export { RateLimitBucket } from './runtime.js';
