frontend already exists , we didn't use any framework as it was not required in the problem statement , check upload-demo.html.

# Secure File Upload System

This project implements a secure, efficient file upload flow that matches the challenge requirements: size limits, type validation, deduplication, auto-cleanup, and clear error handling.

## Features

- 5MB max file size enforced by Multer
- Only images allowed: JPG, PNG, GIF, WEBP (MIME + extension checks)
- Content-based deduplication using SHA-256
- Auto-cleanup of files older than 24 hours (runs hourly)
- Structured JSON error responses
- Static file serving for uploaded images

## Requirements

- Node.js 18+
- npm

## Install

```bash
npm install
```

## Run

```bash
npm start
```

Optional (auto-reload):

```bash
npm run dev
```

Server starts at `http://localhost:3000`.

## API

### POST /upload

- Form field name: `file`
- Accepted types: jpg, jpeg, png, gif, webp
- Max size: 5MB

**Success (new file):**

```json
{
  "success": true,
  "duplicate": false,
  "message": "File uploaded successfully.",
  "file": {
    "id": "<sha256>",
    "filename": "<sha256>.<ext>",
    "originalName": "photo.png",
    "size": 12345,
    "uploadedAt": "2026-02-14T12:00:00.000Z",
    "url": "/files/<sha256>.<ext>"
  }
}
```

**Success (duplicate):**

```json
{
  "success": true,
  "duplicate": true,
  "message": "Duplicate detected — reusing existing file (saved 12.1 KB).",
  "file": {
    "id": "<sha256>",
    "filename": "<sha256>.<ext>",
    "originalName": "photo.png",
    "size": 12345,
    "uploadedAt": "2026-02-14T12:00:00.000Z",
    "url": "/files/<sha256>.<ext>"
  }
}
```

**Errors:**

- `413 FILE_TOO_LARGE` when file exceeds 5MB
- `415 INVALID_FILE_TYPE` when file is not an allowed image
- `400 NO_FILE` when no file is sent
- `500 WRITE_ERROR` or `500 INTERNAL_ERROR` for server issues

### GET /files/:filename

Serves uploaded images directly from the upload directory.

### GET /files-list

Lists known files and their expiration timestamps.

## Cleanup

A background task runs every hour and deletes files older than 24 hours from disk and the in-memory registry.

## Notes

- The deduplication registry is in-memory; restarting the server resets it. For persistence, store hashes and metadata in a database.
- You can use the included `upload-demo.html` as a quick UI for testing uploads.
