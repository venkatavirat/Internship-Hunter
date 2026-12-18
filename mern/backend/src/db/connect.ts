import mongoose from 'mongoose';

let connectionPromise: Promise<typeof mongoose> | null = null;

export async function connectDb(uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/internship_hunter_mern_dev'): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) return mongoose;
  if (connectionPromise) return connectionPromise;
  mongoose.set('strictQuery', true);
  connectionPromise = mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 10,
    autoIndex: process.env.NODE_ENV !== 'production',
  }).then((m) => {
    connectionPromise = null;
    return m;
  }).catch((error) => {
    connectionPromise = null;
    throw error;
  });
  return connectionPromise;
}

export async function disconnectDb(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export function dbReady(): boolean {
  return mongoose.connection.readyState === 1;
}
