# Aura — Gesture Synth

A webcam gesture-controlled synthesizer with live multiplayer jamming and
session recording. Move in front of your camera (or drag on screen) — height
controls pitch, side-to-side controls tone/filter.

```
gesture-synth-project/
├── backend/            Node.js + Express + WebSocket API
│   ├── src/
│   │   ├── server.js       HTTP server, static frontend hosting, routes
│   │   ├── rooms.js        WebSocket relay for live multiplayer jam rooms
│   │   ├── recordings.js   REST API for uploading/listing/deleting sessions
│   │   └── store.js        tiny JSON-file persistence helper
│   ├── test/                node:test unit tests
│   ├── data/                 recordings.json + uploaded audio files (gitignored)
│   └── Dockerfile
├── frontend/            Plain HTML/CSS/JS client (no build step needed)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── docker-compose.yml
└── .github/workflows/ci.yml   CI: test backend + build Docker image
```

## How it works

- **Gesture tracking**: no ML model — the client does simple frame-differencing
  on a downscaled webcam feed to find the centroid of motion, which is enough
  to drive a theremin-style controller reliably in the browser.
- **Sound**: [Tone.js](https://tonejs.github.io/) synth chain
  (oscillator → filter → delay → reverb), pitch snapped to a selectable scale.
- **Multiplayer**: the backend exposes a WebSocket endpoint at `/ws`. Clients
  in the same room code broadcast their gesture state ~10x/sec; everyone else
  hears the note and sees a colored cursor for that player. Nothing is
  persisted — rooms are just in-memory relay groups.
- **Recording**: the actual audio output is tapped via a
  `MediaStreamAudioDestinationNode` and captured with `MediaRecorder`. You can
  download the file directly, or upload it to the backend
  (`POST /api/recordings`), which stores the audio on disk and the metadata in
  `backend/data/recordings.json`.

## Run locally

```bash
cd backend
cp .env.example .env
npm install
npm start
```

Open **http://localhost:8080** — the backend also serves the frontend, so
that's the only URL you need. `GET /api/health` gives a quick liveness check.

### Run the tests

```bash
cd backend
npm test
```

## Run with Docker

```bash
docker compose up --build
```

This builds the backend image (which bundles the static frontend too) and
mounts `backend/data` as a volume so recordings survive restarts.

## Deploying (Render / Railway / a VPS)

1. Point the platform at this repo, build command `cd backend && npm ci`,
   start command `node backend/src/server.js` — or just use the provided
   `backend/Dockerfile` (build context = repo root).
2. Set `PORT` (most platforms inject this automatically) and `ALLOWED_ORIGIN`
   if you ever split the frontend to a different domain.
3. Attach a persistent disk/volume at `backend/data` if you want uploaded
   recordings to survive redeploys — otherwise they're ephemeral.
4. Because the backend also serves the frontend static files, a single
   service is all you need. No separate frontend deploy required.

### Hosting frontend and backend separately (optional)

Open the site with `?api=https://your-backend.example.com` once (it's saved
to `localStorage`), or serve `frontend/` from any static host and set
`ALLOWED_ORIGIN` on the backend to that origin.

## CI/CD

`.github/workflows/ci.yml` runs on every push/PR:
1. Installs backend deps, syntax-checks all source files, runs the test suite.
2. Builds the Docker image to catch Dockerfile regressions.

Pushing the image to a registry is stubbed out (commented) in the workflow —
add a `DOCKERHUB_TOKEN` secret (or switch to GHCR) and uncomment those steps
when you're ready to auto-deploy.

## API reference

| Method | Path                     | Description                          |
|--------|--------------------------|---------------------------------------|
| GET    | `/api/health`            | Liveness check                        |
| GET    | `/api/rooms/stats`       | Current room codes → player counts    |
| GET    | `/api/recordings`        | List latest 100 recordings            |
| GET    | `/api/recordings/:id`    | Single recording metadata             |
| GET    | `/api/recordings/:id/audio` | Stream the audio file             |
| POST   | `/api/recordings`        | Upload a recording (multipart form)   |
| DELETE | `/api/recordings/:id`    | Delete a recording                    |
| WS     | `/ws?room=CODE&name=X`   | Realtime jam room relay               |
