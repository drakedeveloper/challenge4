/**
 * Secure File Upload System — Production Backend
 * ------------------------------------------------
 * Features:
 *  - 5MB size limit enforced before disk write
 *  - Whitelist-based MIME + extension validation
 *  - SHA-256 deduplication (content-addressed storage)
 *  - Auto-cleanup of files older than 24 hours (cron)
 *  - Structured JSON error responses
 */

const express = require("express");
const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(__dirname, "uploads");
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

// ── Allowed file types ──────────────────────────────────────────────────────
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);

// ── In-memory registry: sha256 → { filename, originalName, uploadedAt, size } ─
const fileRegistry = new Map();

// ── Ensure upload directory exists ──────────────────────────────────────────
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ── Multer: memory storage so we can hash before writing to disk ────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const mimeOk = ALLOWED_MIME_TYPES.has(file.mimetype);
    const extOk = ALLOWED_EXTENSIONS.has(ext);

    if (!mimeOk || !extOk) {
      return cb(
        Object.assign(
          new Error(
            `File type not allowed. Accepted types: JPG, PNG, GIF, WEBP. ` +
              `Received: ${file.mimetype}`
          ),
          { code: "INVALID_FILE_TYPE" }
        )
      );
    }
    cb(null, true);
  },
});

// ── Helper: compute SHA-256 hash of a Buffer ─────────────────────────────────
function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

// ── Helper: human-readable file size ─────────────────────────────────────────
function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ── POST /upload ──────────────────────────────────────────────────────────────
app.post(
  "/upload",
  upload.single("file"),
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: "NO_FILE",
        message: "No file was provided in the request.",
      });
    }

    const { buffer, originalname, size } = req.file;

    // Content-based deduplication
    const hash = sha256(buffer);

    if (fileRegistry.has(hash)) {
      const existing = fileRegistry.get(hash);
      return res.status(200).json({
        success: true,
        duplicate: true,
        message: `Duplicate detected — reusing existing file (saved ${humanSize(size)}).`,
        file: {
          id: hash,
          filename: existing.filename,
          originalName: existing.originalName,
          size: existing.size,
          uploadedAt: existing.uploadedAt,
          url: `/files/${existing.filename}`,
        },
      });
    }

    // Write to disk with hash-based filename
    const ext = path.extname(originalname).toLowerCase();
    const storedFilename = `${hash}${ext}`;
    const filePath = path.join(UPLOAD_DIR, storedFilename);

    try {
      await promisify(fs.writeFile)(filePath, buffer);
    } catch (err) {
      console.error("Disk write error:", err);
      return res.status(500).json({
        success: false,
        error: "WRITE_ERROR",
        message: "Failed to save the file. Please try again.",
      });
    }

    const meta = {
      filename: storedFilename,
      originalName: originalname,
      size,
      uploadedAt: new Date().toISOString(),
      hash,
    };
    fileRegistry.set(hash, meta);

    return res.status(201).json({
      success: true,
      duplicate: false,
      message: "File uploaded successfully.",
      file: {
        id: hash,
        filename: storedFilename,
        originalName: originalname,
        size,
        uploadedAt: meta.uploadedAt,
        url: `/files/${storedFilename}`,
      },
    });
  }
);

// ── GET /files/:filename — serve uploaded images ──────────────────────────────
app.use("/files", express.static(UPLOAD_DIR));

// ── GET /files-list — list all stored files ───────────────────────────────────
app.get("/files-list", (req, res) => {
  const files = Array.from(fileRegistry.values()).map((f) => ({
    id: f.hash,
    filename: f.filename,
    originalName: f.originalName,
    size: f.size,
    uploadedAt: f.uploadedAt,
    url: `/files/${f.filename}`,
    expiresAt: new Date(
      new Date(f.uploadedAt).getTime() + MAX_AGE_MS
    ).toISOString(),
  }));
  res.json({ count: files.length, files });
});

// ── Multer error handler ──────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      success: false,
      error: "FILE_TOO_LARGE",
      message: `File exceeds the 5 MB limit. Your file: ${humanSize(
        err.field ? 0 : 0
      )}. Please compress the image and try again.`,
    });
  }
  if (err.code === "INVALID_FILE_TYPE") {
    return res.status(415).json({
      success: false,
      error: "INVALID_FILE_TYPE",
      message: err.message,
    });
  }
  console.error("Unhandled error:", err);
  res.status(500).json({
    success: false,
    error: "INTERNAL_ERROR",
    message: "An unexpected error occurred.",
  });
});

// ── Auto-cleanup: runs every hour, deletes files older than 24 hours ──────────
function cleanupExpiredFiles() {
  const now = Date.now();
  let cleaned = 0;

  for (const [hash, meta] of fileRegistry.entries()) {
    const age = now - new Date(meta.uploadedAt).getTime();
    if (age > MAX_AGE_MS) {
      const filePath = path.join(UPLOAD_DIR, meta.filename);
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        fileRegistry.delete(hash);
        cleaned++;
        console.log(`[Cleanup] Deleted expired file: ${meta.filename}`);
      } catch (err) {
        console.error(`[Cleanup] Failed to delete ${meta.filename}:`, err);
      }
    }
  }

  if (cleaned > 0) {
    console.log(`[Cleanup] Removed ${cleaned} expired file(s).`);
  }
}

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // every hour
setInterval(cleanupExpiredFiles, CLEANUP_INTERVAL_MS);
console.log(
  `[Cleanup] Auto-cleanup scheduled every ${CLEANUP_INTERVAL_MS / 60000} minutes.`
);

// ── Start server ──────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ Secure Upload Server running on http://localhost:${PORT}`);
  console.log(`   Max file size : ${humanSize(MAX_FILE_SIZE)}`);
  console.log(`   Allowed types : ${[...ALLOWED_MIME_TYPES].join(", ")}`);
  console.log(`   Auto-cleanup  : files older than 24 hours`);
});

module.exports = app;
