import express from 'express';
import http from 'http';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

import recordingsRouter from './recordings.js';
import { attachRoomServer } from './rooms.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;
const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const FRONTEND_DIR = path.join(__dirname, '../../frontend');

const app = express();
app.use(cors({ origin: ORIGIN }));
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptime: process.uptime(), time: new Date().toISOString() });
});

app.use('/api/recordings', recordingsRouter);

// serve the static frontend (same-origin deploy: one service does both)
app.use(express.static(FRONTEND_DIR));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

const server = http.createServer(app);
const { roomStats } = attachRoomServer(server, '/ws');

app.get('/api/rooms/stats', (_req, res) => res.json(roomStats()));

server.listen(PORT, () => {
  console.log(`Gesture Synth backend listening on :${PORT}`);
});
