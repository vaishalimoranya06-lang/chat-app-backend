// Link preview cards: find the first http(s) URL in a text message, fetch it safely (see utils/safeFetch.js)
// and read its Open Graph tags. Everything here is best effort: a failure just means "no preview".

const { createSafeFetcher } = require('../utils/safeFetch');

const defaultFetcher = createSafeFetcher();
const URL_REGEX = /\bhttps?:\/\/[^\s<>"'`]+/i;

const extractFirstUrl = (text) => {
    const match = typeof text === 'string' ? text.match(URL_REGEX) : null;
    if (!match) return null;
    // drop trailing punctuation that is almost never part of the link
    return match[0].replace(/[.,;:!?)\]}]+$/, '');
};

const decodeEntities = (value = '') =>
    value
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(parseInt(dec, 10)))
        .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
        .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');

const safeCodePoint = (n) => {
    try { return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; }
};

const clean = (value, max) => {
    const text = decodeEntities(String(value || '')).replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, max) : undefined;
};

// <meta ...> attribute pairs of a single tag
const parseAttributes = (tag) => {
    const attributes = {};
    const regex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let match;
    while ((match = regex.exec(tag))) attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
    return attributes;
};

const absoluteHttpUrl = (value, base) => {
    if (!value) return undefined;
    try {
        const url = new URL(decodeEntities(value).trim(), base);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined;
    } catch {
        return undefined;
    }
};

// -> { url, title, description, image } or null when there is nothing worth showing
const extractPreview = (html, pageUrl) => {
    const head = String(html || '').slice(0, 256 * 1024);
    const meta = {};
    for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
        const a = parseAttributes(tag);
        const key = (a.property || a.name || '').toLowerCase();
        if (key && a.content !== undefined && meta[key] === undefined) meta[key] = a.content;
    }
    const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

    const title = clean(meta['og:title'] || meta['twitter:title'] || (titleTag && titleTag[1]), 200);
    const description = clean(meta['og:description'] || meta['twitter:description'] || meta.description, 300);
    const image = absoluteHttpUrl(meta['og:image'] || meta['twitter:image'], pageUrl);

    if (!title && !description && !image) return null;
    return { url: pageUrl, title, description, image };
};

const fetchLinkPreview = async (url, fetcher = defaultFetcher) => {
    try {
        const { url: finalUrl, html } = await fetcher.fetchHtml(url);
        const preview = extractPreview(html, finalUrl);
        return preview ? { ...preview, url } : null; // show the link the user actually sent
    } catch {
        return null;
    }
};

module.exports = { extractFirstUrl, extractPreview, fetchLinkPreview };
