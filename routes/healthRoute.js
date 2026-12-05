const express = require('express');
const mongoose = require('mongoose');

const router = express.Router();

// mongoose.connection.readyState: 0 disconnected, 1 connected, 2 connecting, 3 disconnecting
const DB_STATES = ['disconnected', 'connected', 'connecting', 'disconnecting'];

// Public (no auth) health check for uptime monitors, load balancers and the mobile/web apps.
// 200 = the server is up AND the database is connected, 503 = the server is up but the database is not.
// It deliberately exposes nothing sensitive (no versions, env or host details).
router.get('/', (req, res) => {
    const dbState = DB_STATES[mongoose.connection.readyState] || 'unknown';
    const healthy = dbState === 'connected';

    res.set('Cache-Control', 'no-store');
    res.status(healthy ? 200 : 503).json({
        status: healthy ? 'success' : 'error',
        Message: healthy ? 'Server is healthy' : 'Server is up but the database is not connected',
        data: {
            uptimeSeconds: Math.round(process.uptime()),
            timestamp: new Date().toISOString(),
            database: dbState,
        },
    });
});

module.exports = router;
