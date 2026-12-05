// Which uploads a chat message accepts, and how each kind is stored.

const DOCUMENT_TYPES = {
    'application/pdf': '.pdf',
    'application/msword': '.doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.ms-excel': '.xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.ms-powerpoint': '.ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
    'text/plain': '.txt',
    'text/csv': '.csv',
    'application/zip': '.zip',
    'application/x-zip-compressed': '.zip',
};

// "audio/webm;codecs=opus" -> "audio/webm"
const baseMime = (mimetype = '') => String(mimetype).split(';')[0].trim().toLowerCase();

// -> 'image' | 'video' | 'audio' | 'document' | null (unsupported)
const classifyMime = (mimetype) => {
    const mime = baseMime(mimetype);
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (DOCUMENT_TYPES[mime]) return 'document';
    return null;
};

const extensionFor = (mimetype) => DOCUMENT_TYPES[baseMime(mimetype)] || '';

// Keep a readable name but never trust the client's path / control characters
const sanitizeFileName = (name = 'file') =>
    String(name).replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop().trim().slice(0, 200) || 'file';

module.exports = { DOCUMENT_TYPES, baseMime, classifyMime, extensionFor, sanitizeFileName };
