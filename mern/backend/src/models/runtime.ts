import mongoose, { Schema, type Model, type Types } from 'mongoose';

/** Mongo-backed sliding-window rate limits and distributed run locks. */
export interface RateLimitBucketDoc {
  _id: Types.ObjectId;
  key: string;
  attempts: Date[];
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}
const rateLimitBucketSchema = new Schema<RateLimitBucketDoc>({
  key: { type: String, required: true },
  attempts: { type: [Date], default: [] },
  expires_at: { type: Date, required: true },
}, { collection: 'rate_limit_buckets', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
rateLimitBucketSchema.index({ key: 1 }, { unique: true });
rateLimitBucketSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
export const RateLimitBucket = mongoose.models.RateLimitBucket as Model<RateLimitBucketDoc> || mongoose.model<RateLimitBucketDoc>('RateLimitBucket', rateLimitBucketSchema);

export interface JobLockDoc {
  _id: Types.ObjectId;
  lock_key: string;
  owner: string;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}
const jobLockSchema = new Schema<JobLockDoc>({
  lock_key: { type: String, required: true },
  owner: { type: String, required: true },
  expires_at: { type: Date, required: true },
}, { collection: 'job_locks', timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });
jobLockSchema.index({ lock_key: 1 }, { unique: true });
jobLockSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
export const JobLock = mongoose.models.JobLock as Model<JobLockDoc> || mongoose.model<JobLockDoc>('JobLock', jobLockSchema);
