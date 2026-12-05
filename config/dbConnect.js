const mongoose = require('mongoose');

// Fail fast: without these, an unreachable Atlas cluster made every request hang for minutes
// (the Vercel logs showed "secureConnect timed out after 289709ms").
const CONNECT_OPTIONS = {
  serverSelectionTimeoutMS: 10000,
  connectTimeoutMS: 10000,
};

let inFlight = null; // one connection attempt at a time, shared by everyone who asks

// Safe to call any number of times: does nothing when already connected, joins an attempt that is already
// running, and otherwise tries again. (A serverless instance that failed once - e.g. Atlas had not yet
// allowed its IP - must be able to recover without a redeploy.)
const connectDb = async () => {
  if (mongoose.connection.readyState === 1) return;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      await mongoose.connect(process.env.MONGO_URI, CONNECT_OPTIONS);
      console.log('Mongo database connected successfully');
    } catch (error) {
      console.error('error connecting database', error.message);
      // On a normal server a missing database is fatal, so stop. On Vercel (serverless) exiting would just kill
      // the request that triggered it before it can answer, so keep running: GET /api/health then reports
      // `database: "disconnected"` (HTTP 503) and the real error stays visible in the logs.
      if (!process.env.VERCEL) process.exit(1);
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
};

module.exports = connectDb;
