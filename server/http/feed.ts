import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type * as T from '../../shared/api-types.js';
import type { RoomRegistryApi } from '../contracts.js';
import { resolveUser } from './userParam.js';

const HEARTBEAT_INTERVAL_MS = 15_000;

export function mountFeedRoute(app: Hono, deps: { rooms: RoomRegistryApi }): void {
  app.get('/api/feed', (c) => {
    const user = resolveUser(c.req.raw);
    const tabId = c.req.query('tab')?.trim() || randomUUID();
    const userAgent = c.req.header('user-agent');
    const room = deps.rooms.get(user);

    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');

    return streamSSE(c, async (stream) => {
      let closed = false;
      let writeChain = Promise.resolve();

      const enqueue = (fn: () => Promise<void>): void => {
        if (closed) return;
        writeChain = writeChain.then(async () => {
          if (closed) return;
          try {
            await fn();
          } catch {
            closed = true;
          }
        });
      };

      const sendMessage = (msg: T.FeedMessage): void => {
        enqueue(() => stream.writeSSE({ data: JSON.stringify(msg) }));
      };

      const removeTab = room.camera.addTab(tabId, sendMessage, userAgent);
      const unsubFeed = room.changes.onFeed(sendMessage);

      // Send hello + immediate snapshot
      sendMessage({
        type: 'hello',
        tabId,
        serverTime: new Date().toISOString(),
      });
      sendMessage({
        type: 'state',
        state: room.snapshot(),
      });

      const heartbeat = setInterval(() => {
        enqueue(async () => {
          await stream.write(': ping\n\n');
        });
      }, HEARTBEAT_INTERVAL_MS);
      heartbeat.unref?.();

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          resolve();
        });
      });

      closed = true;
      clearInterval(heartbeat);
      unsubFeed();
      removeTab();
    });
  });
}
