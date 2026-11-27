# Build context must be the repo root:
#   docker build -f backend/Dockerfile -t gesture-synth .
FROM node:20-alpine

WORKDIR /app

COPY backend/package*.json ./backend/
RUN cd backend && npm ci --omit=dev

COPY backend ./backend
COPY frontend ./frontend

WORKDIR /app/backend
ENV NODE_ENV=production
EXPOSE 8080

CMD ["node", "src/server.js"]
