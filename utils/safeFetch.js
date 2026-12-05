// Fetch a web page on behalf of a user (link previews) WITHOUT letting them reach our internal network.
//
// Defences:
//  * http/https only, ports 80/443 only, no credentials in the URL
//  * IP-literal hosts are checked directly (http.request never resolves those)
//  * hostnames are resolved by OUR lookup, which refuses the request if ANY returned address is
//    private / loopback / link-local / CGNAT / multicast / unspecified (v4 and v6). That same lookup is
//    what the socket connects with, so the address that was validated IS the address used (no DNS rebinding).
//  * every redirect hop goes through the same checks (max 3 hops)
//  * 4 s overall timeout, 256 KB body cap, text/html only, no compression (no decompression bombs)

const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 4000;
const MAX_BYTES = 256 * 1024;

const blocked = (message) => Object.assign(new Error(message), { code: 'EBLOCKED' });

// ---- address classification -------------------------------------------------------------------
const isPrivateV4 = (ip) => {
    const o = ip.split('.').map(Number);
    if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true; // fail closed
    const [a, b, c] = o;
    return (
        a === 0 ||                                  // "this" network / unspecified
        a === 10 ||                                 // private
        a === 127 ||                                // loopback
        (a === 100 && b >= 64 && b <= 127) ||       // CGNAT 100.64/10
        (a === 169 && b === 254) ||                 // link-local (cloud metadata lives here)
        (a === 172 && b >= 16 && b <= 31) ||        // private
        (a === 192 && b === 0 && c === 0) ||        // IETF protocol assignments
        (a === 192 && b === 0 && c === 2) ||        // TEST-NET-1
        (a === 192 && b === 168) ||                 // private
        (a === 198 && (b === 18 || b === 19)) ||    // benchmarking
        (a === 198 && b === 51 && c === 100) ||     // TEST-NET-2
        (a === 203 && b === 0 && c === 113) ||      // TEST-NET-3
        a >= 224                                    // multicast, reserved, broadcast
    );
};

const parseV6 = (input) => {
    let ip = String(input).split('%')[0].toLowerCase(); // drop zone id
    if (ip.includes('.')) {                              // trailing dotted quad -> two hextets
        const i = ip.lastIndexOf(':');
        const o = ip.slice(i + 1).split('.').map(Number);
        if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        ip = `${ip.slice(0, i + 1)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
    }
    const halves = ip.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    let groups;
    if (halves.length === 1) groups = head;
    else {
        const missing = 8 - head.length - tail.length;
        if (missing < 0) return null;
        groups = [...head, ...Array(missing).fill('0'), ...tail];
    }
    if (groups.length !== 8) return null;
    const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
    return nums.some(Number.isNaN) ? null : nums;
};

const v4FromHextets = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

const isPrivateV6 = (ip) => {
    const g = parseV6(ip);
    if (!g) return true; // fail closed
    if (g.every((n) => n === 0)) return true;                                    // ::  unspecified
    if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true;          // ::1 loopback
    // IPv4-mapped (::ffff:a.b.c.d) and deprecated IPv4-compatible (::a.b.c.d)
    if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) return isPrivateV4(v4FromHextets(g[6], g[7]));
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return isPrivateV4(v4FromHextets(g[6], g[7])); // NAT64
    if (g[0] === 0x2002) return isPrivateV4(v4FromHextets(g[1], g[2]));         // 6to4 embeds an IPv4
    if (g[0] === 0x2001 && g[1] === 0) return true;                              // Teredo
    if (g[0] === 0x2001 && g[1] === 0xdb8) return true;                          // documentation
    if ((g[0] & 0xfe00) === 0xfc00) return true;                                 // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80) return true;                                 // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true;                                 // fec0::/10 site-local (deprecated)
    if ((g[0] & 0xff00) === 0xff00) return true;                                 // ff00::/8 multicast
    return false;
};

const isPrivateAddress = (ip) => {
    const family = net.isIP(ip);
    if (family === 4) return isPrivateV4(ip);
    if (family === 6) return isPrivateV6(ip);
    return true; // not an IP at all: never connect
};

// ---- url validation ---------------------------------------------------------------------------
const DEFAULT_PORTS = ['80', '443'];
const validateUrl = (raw, isBlocked = isPrivateAddress, ports = DEFAULT_PORTS) => {
    let url;
    try { url = new URL(raw); } catch { throw blocked('invalid url'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw blocked('unsupported protocol');
    if (url.username || url.password) throw blocked('credentials in url');
    if (url.port && !ports.includes(url.port)) throw blocked('port not allowed');

    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    if (!host) throw blocked('empty host');
    if (net.isIP(host)) {
        if (isBlocked(host)) throw blocked('address not allowed');
    } else if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
        throw blocked('host not allowed');
    }
    return url;
};

// ---- the fetcher ------------------------------------------------------------------------------
// `resolve` / `isBlocked` / `ports` are injectable so tests can simulate DNS and use a local server;
// production always uses the defaults.
const createSafeFetcher = ({ resolve = dns.lookup, isBlocked = isPrivateAddress, ports = DEFAULT_PORTS } = {}) => {
    // This is what the socket connects with, so the validated address is the address actually used.
    const lookup = (hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        resolve(hostname, { all: true, verbatim: true }, (error, addresses) => {
            if (error) return callback(error);
            if (!addresses || !addresses.length) return callback(blocked('no address'));
            // refuse if ANY candidate is internal: the OS could otherwise pick it
            if (addresses.some((a) => isBlocked(a.address))) return callback(blocked('address not allowed'));
            if (options && options.all) return callback(null, addresses);
            return callback(null, addresses[0].address, addresses[0].family);
        });
    };

    // One hop. Resolves { redirect } or { body }. `state.req` lets the overall timer abort it.
    const requestOnce = (url, state) =>
        new Promise((resolvePromise, reject) => {
            const client = url.protocol === 'https:' ? https : http;
            const req = client.request(url, {
                method: 'GET',
                lookup,
                agent: false,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (compatible; ChatLinkPreview/1.0)',
                    Accept: 'text/html,application/xhtml+xml',
                    'Accept-Encoding': 'identity',
                },
            }, (res) => {
                const status = res.statusCode;
                if (status >= 300 && status < 400 && res.headers.location) {
                    res.resume();
                    return resolvePromise({ redirect: res.headers.location });
                }
                const type = String(res.headers['content-type'] || '').toLowerCase();
                if (status !== 200 || !(type.startsWith('text/html') || type.startsWith('application/xhtml+xml'))) {
                    res.resume();
                    return reject(blocked('not an html page'));
                }
                const chunks = [];
                let size = 0;
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    resolvePromise({ body: Buffer.concat(chunks).subarray(0, MAX_BYTES).toString('utf8') });
                };
                res.on('data', (chunk) => {
                    size += chunk.length;
                    chunks.push(chunk);
                    if (size >= MAX_BYTES) { finish(); res.destroy(); } // the <head> is all we need
                });
                res.on('end', finish);
                res.on('close', finish);
                res.on('error', finish);
            });
            state.req = req;
            req.on('error', reject);
            req.end();
        });

    // Returns { url, html } or throws. Never follows more than MAX_REDIRECTS redirects.
    const fetchHtml = async (rawUrl) => {
        const state = { req: null, timedOut: false };
        const timer = setTimeout(() => { state.timedOut = true; state.req?.destroy(blocked('timeout')); }, TIMEOUT_MS);
        try {
            let current = validateUrl(rawUrl, isBlocked, ports);
            for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
                if (state.timedOut) throw blocked('timeout');
                const result = await requestOnce(current, state);
                if (result.redirect) {
                    // relative redirects resolve against the current URL; the next hop is fully re-validated
                    current = validateUrl(new URL(result.redirect, current).toString(), isBlocked, ports);
                    continue;
                }
                return { url: current.toString(), html: result.body };
            }
            throw blocked('too many redirects');
        } finally {
            clearTimeout(timer);
        }
    };

    return { fetchHtml, lookup };
};

module.exports = { createSafeFetcher, isPrivateAddress, validateUrl, MAX_REDIRECTS, TIMEOUT_MS, MAX_BYTES };
