import fs from 'fs';
import multer from 'multer';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Upload hardening: size limits, a MIME allowlist, and a check of the file's real
 * first bytes (the MIME type sent by the browser is only a claim). Files land in
 * temp_uploads/ under multer's random names and are pushed to Cloudinary, never
 * served from the web root.
 */
const TEMP_DIR = 'temp_uploads/';
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR);
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const PDF_TYPES = ['application/pdf'];

const MB = 1024 * 1024;

function detectType(head: Buffer): string | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.length >= 6 && (head.toString('ascii', 0, 6) === 'GIF87a' || head.toString('ascii', 0, 6) === 'GIF89a')) return 'image/gif';
  if (head.length >= 12 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (head.length >= 5 && head.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

function readHead(filePath: string): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

function collectFiles(req: Request): Express.Multer.File[] {
  if (req.file) return [req.file];
  if (Array.isArray(req.files)) return req.files;
  if (req.files && typeof req.files === 'object') return Object.values(req.files).flat();
  return [];
}

function removeFiles(files: Express.Multer.File[]) {
  for (const f of files) {
    fs.promises.unlink(f.path).catch(() => undefined);
  }
}

function createUpload(allowed: string[], maxFileSize: number) {
  const upload = multer({
    dest: TEMP_DIR,
    limits: { fileSize: maxFileSize, files: 10, fields: 50 },
    fileFilter: (_req, file, cb) => {
      if (allowed.includes(file.mimetype)) return cb(null, true);
      cb(new Error(`File type ${file.mimetype} is not allowed`));
    },
  });

  /** Wraps a multer handler: turns multer errors into 400s and verifies file signatures. */
  const guard = (handler: RequestHandler): RequestHandler[] => [
    (req: Request, res: Response, next: NextFunction) => {
      handler(req, res, (err?: unknown) => {
        if (err) {
          removeFiles(collectFiles(req));
          const message =
            err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
              ? `File is too large (max ${Math.round(maxFileSize / MB)} MB)`
              : err instanceof Error
                ? err.message
                : 'Upload failed';
          return res.status(400).json({ success: false, error: message });
        }
        next();
      });
    },
    (req: Request, res: Response, next: NextFunction) => {
      const files = collectFiles(req);
      for (const f of files) {
        let actual: string | null = null;
        try {
          actual = detectType(readHead(f.path));
        } catch {
          actual = null;
        }
        if (!actual || !allowed.includes(actual)) {
          removeFiles(files);
          return res.status(400).json({ success: false, error: 'File content does not match an allowed type' });
        }
        // Trust the detected type, not the client-supplied one.
        f.mimetype = actual;
      }
      next();
    },
  ];

  return {
    single: (field: string) => guard(upload.single(field) as RequestHandler),
    array: (field: string, max: number) => guard(upload.array(field, max) as RequestHandler),
  };
}

/** Product / category images: 10 MB each. */
export const imageUpload = createUpload(IMAGE_TYPES, 10 * MB);

/** Course images and PDF resources: 50 MB each (matches nginx client_max_body_size). */
export const courseAssetUpload = createUpload([...IMAGE_TYPES, ...PDF_TYPES], 50 * MB);
