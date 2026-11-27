import { promises as fs } from 'fs';
import path from 'path';

/**
 * Tiny JSON-file backed store. Good enough for a small self-hosted app;
 * writes are serialized through a promise queue so concurrent requests
 * never clobber each other.
 */
export function createJsonStore(filePath, defaultValue) {
  let queue = Promise.resolve();

  async function ensureFile() {
    try {
      await fs.access(filePath);
    } catch {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(defaultValue, null, 2));
    }
  }

  async function read() {
    await ensureFile();
    const raw = await fs.readFile(filePath, 'utf-8');
    try {
      return JSON.parse(raw);
    } catch {
      return defaultValue;
    }
  }

  function write(mutator) {
    queue = queue.then(async () => {
      const data = await read();
      const next = await mutator(data);
      await fs.writeFile(filePath, JSON.stringify(next, null, 2));
      return next;
    });
    return queue;
  }

  return { read, write };
}
