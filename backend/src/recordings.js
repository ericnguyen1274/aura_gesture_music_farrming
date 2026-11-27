import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { promises as fsp } from 'fs';
import { createJsonStore } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '../data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

const store = createJsonStore(path.join(DATA_DIR, 'recordings.json'), []);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.webm';
      cb(null, `${randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB per recording
});

const router = Router();

function publicView(rec) {
  return { ...rec, url: `/api/recordings/${rec.id}/audio` };
}

// list latest recordings
router.get('/', async (_req, res) => {
  const all = await store.read();
  res.json(all.slice().reverse().slice(0, 100).map(publicView));
});

// single recording metadata
router.get('/:id', async (req, res) => {
  const all = await store.read();
  const rec = all.find((r) => r.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'not found' });
  res.json(publicView(rec));
});

// stream the audio file itself
router.get('/:id/audio', async (req, res) => {
  const all = await store.read();
  const rec = all.find((r) => r.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'not found' });
  res.setHeader('Content-Type', rec.mime || 'audio/webm');
  res.sendFile(path.join(UPLOAD_DIR, rec.file));
});

// upload a new recording (multipart/form-data, field name "audio")
router.post('/', upload.single('audio'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'audio file is required' });
  const rec = {
    id: randomUUID(),
    name: String(req.body.name || 'Untitled session').slice(0, 80),
    roomCode: req.body.roomCode ? String(req.body.roomCode).slice(0, 10) : null,
    durationSec: Number(req.body.durationSec) || null,
    noteCount: Number(req.body.noteCount) || null,
    scale: req.body.scale ? String(req.body.scale).slice(0, 40) : null,
    createdAt: new Date().toISOString(),
    file: req.file.filename,
    mime: req.file.mimetype,
    sizeBytes: req.file.size,
  };
  await store.write((data) => [...data, rec]);
  res.status(201).json(publicView(rec));
});

// delete a recording
router.delete('/:id', async (req, res) => {
  let removed = null;
  await store.write((data) => {
    const idx = data.findIndex((r) => r.id === req.params.id);
    if (idx === -1) return data;
    removed = data[idx];
    const next = data.slice();
    next.splice(idx, 1);
    return next;
  });
  if (!removed) return res.status(404).json({ error: 'not found' });
  try {
    await fsp.unlink(path.join(UPLOAD_DIR, removed.file));
  } catch {
    // file already gone, ignore
  }
  res.status(204).end();
});

export default router;
