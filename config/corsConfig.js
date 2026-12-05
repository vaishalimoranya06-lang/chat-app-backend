// The env var has always been spelled FORNTEND_URL; accept the correct spelling too.
const FRONTEND_URL = process.env.FRONTEND_URL || process.env.FORNTEND_URL;

const parseList = (value = '') =>
    value.split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean);

// FRONTEND_URL and ALLOWED_ORIGINS both accept a comma-separated list of exact origins.
const allowedOrigins = new Set([
    ...parseList(FRONTEND_URL),
    ...parseList(process.env.ALLOWED_ORIGINS),
    'http://localhost:3000',
]);

// Vercel preview deployments of the frontend project, scoped to its own team. A broad
// *.vercel.app wildcard is unsafe here: the auth cookie is SameSite=None, so any site
// allowed by CORS could make logged-in requests on a user's behalf.
const PREVIEW_ORIGIN = /^https:\/\/chat-app-frontend-[a-z0-9-]+-test11-ff87\.vercel\.app$/;

const isAllowedOrigin = (origin) => allowedOrigins.has(origin) || PREVIEW_ORIGIN.test(origin);

// Requests without an Origin header (curl, server-to-server, same-origin) are not subject to CORS.
const corsOrigin = (origin, callback) => callback(null, !origin || isAllowedOrigin(origin));

const corsOptions = {
    origin: corsOrigin,
    credentials: true,
};

module.exports = { FRONTEND_URL, corsOptions, corsOrigin, isAllowedOrigin };
