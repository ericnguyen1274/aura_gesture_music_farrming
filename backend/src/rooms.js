import { WebSocketServer } from 'ws';
import { randomUUID } from 'crypto';

/**
 * Attaches a lightweight WebSocket relay for live jam rooms.
 * Rooms are purely in-memory: gesture/note state is ephemeral by nature,
 * there is nothing worth persisting across a restart.
 *
 * Client connects to:  wss://host/ws?room=CODE&name=Alice
 * Client sends:         { type: "state", state: { x, y, energy, note, pitchClass, wave } }
 * Client receives:      { type: "welcome", id, players }
 *                        { type: "join", id, name }
 *                        { type: "leave", id }
 *                        { type: "state", id, state }
 */
export function attachRoomServer(server, wsPath = '/ws') {
  const wss = new WebSocketServer({ server, path: wsPath });
  const rooms = new Map(); // code -> Map(clientId -> { ws, name, lastState })

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const code = (url.searchParams.get('room') || '').toUpperCase().trim();
    const name = (url.searchParams.get('name') || 'Player').slice(0, 24);

    if (!code) {
      ws.close(4000, 'room code required');
      return;
    }

    const id = randomUUID().slice(0, 8);
    if (!rooms.has(code)) rooms.set(code, new Map());
    const room = rooms.get(code);
    room.set(id, { ws, name, lastState: null });

    send(ws, {
      type: 'welcome',
      id,
      players: [...room.entries()]
        .filter(([pid]) => pid !== id)
        .map(([pid, p]) => ({ id: pid, name: p.name, state: p.lastState })),
    });
    broadcast(room, id, { type: 'join', id, name }, true);

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type === 'state' && msg.state) {
        const entry = room.get(id);
        if (entry) entry.lastState = msg.state;
        broadcast(room, id, { type: 'state', id, state: msg.state }, true);
      }
    });

    ws.on('close', () => {
      room.delete(id);
      broadcast(room, id, { type: 'leave', id }, true);
      if (room.size === 0) rooms.delete(code);
    });

    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        // noop
      }
    });
  });

  function send(ws, payload) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
  }

  function broadcast(room, senderId, payload, excludeSender) {
    for (const [pid, p] of room) {
      if (excludeSender && pid === senderId) continue;
      send(p.ws, payload);
    }
  }

  function roomStats() {
    const stats = {};
    for (const [code, room] of rooms) stats[code] = room.size;
    return stats;
  }

  return { wss, roomStats };
}
