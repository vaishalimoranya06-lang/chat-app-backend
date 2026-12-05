const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const dotenv = require('dotenv');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Ensure environment variables are loaded
dotenv.config();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const crypto = require('crypto');
const { classifyMime, extensionFor, sanitizeFileName } = require('../utils/mediaTypes');

// image -> 'image'; video AND audio -> 'video' (Cloudinary stores audio under the video type);
// documents -> 'raw' with a public_id that keeps the file extension, so the download has the right name/type.
const buildUploadOptions = (file) => {
  const kind = classifyMime(file.mimetype);
  if (kind === 'document') {
    const baseName = sanitizeFileName(file.originalname).replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60) || 'file';
    const ext = extensionFor(file.mimetype);
    return { kind, options: { resource_type: 'raw', public_id: `${crypto.randomBytes(8).toString('hex')}-${baseName}${ext}` } };
  }
  return { kind, options: { resource_type: kind === 'video' || kind === 'audio' ? 'video' : 'image' } };
};

const uploadFileToCloudinary = (file) => {
  const { kind, options } = buildUploadOptions(file);

  return new Promise((resolve, reject) => {
    // large media goes through the chunked uploader
    const uploader = kind === 'video' || kind === 'audio'
      ? cloudinary.uploader.upload_large
      : cloudinary.uploader.upload;

    uploader(file.path, options, (error, result) => {
      // Remove temporary file from local uploads directory
      fs.unlink(file.path, (err) => {
        if (err) console.error('Failed to delete temp file:', err);
      });

      if (error) {
        return reject(error);
      }
      resolve(result);
    });
  });
};

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB (was unlimited)

// Temp files go to the OS temp dir, NOT a folder inside the project: serverless hosts (Vercel, Lambda...)
// have a read-only app directory, and creating './uploads' there crashed the whole server at startup.
// Files are uploaded to Cloudinary and deleted right after, so nothing needs to persist.
const UPLOAD_TMP_DIR = path.join(os.tmpdir(), 'chat-app-uploads');
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });

const multerMiddleware = multer({
  dest: UPLOAD_TMP_DIR,
  limits: { fileSize: MAX_UPLOAD_BYTES },
}).single('media');

module.exports = {
  uploadFileToCloudinary,
  buildUploadOptions,
  multerMiddleware,
};