const mongoose = require('mongoose');

// Fail fast: without these, an unreachable Atlas cluster made every request hang for minutes
// (the Vercel logs showed "secureConnect timed out after 289709ms").
const CONNECT_OPTIONS = {
  serverSelectionTimeoutMS: 10000,
  connectTimeoutMS: 10000,
};

const connectDb = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI, CONNECT_OPTIONS);
    console.log('Mongo database connected successfully');
  } catch (error) {
    console.error('error connecting database', error.message);
    // On a normal server a missing database is fatal, so stop. On Vercel (serverless) exiting would just kill
    // the request that triggered it before it can answer, so keep running: GET /api/health then reports
    // `database: "disconnected"` (HTTP 503) and the real error stays visible in the logs.
    if (!process.env.VERCEL) process.exit(1);
  }
};

module.exports = connectDb;
