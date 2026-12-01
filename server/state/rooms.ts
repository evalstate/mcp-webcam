import type * as T from '../../shared/api-types.js';
import type { ActivityApi, EventRoomApi, Room, RoomChanges, RoomRegistryApi } from '../contracts.js';
import { createEventRoom } from '../events/hub.js';
import { createActivityTracker } from './activity.js';
import { createCameraBridge } from './camera.js';
import { createRoomChanges, type RoomChangesController } from './changes.js';

const DEFAULT_IDLE_GC_MS = 4 * 60 * 60 * 1000; // 4 hours
const DEFAULT_GC_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export interface RoomRegistryOptions {
  idleGcMs?: number;
  gcIntervalMs?: number;
  throttleMs?: number;
  createEvents?: (opts: { user: string; changes: RoomChanges; activity: ActivityApi }) => EventRoomApi;
  createActivity?: (opts: { user: string; changes: RoomChanges }) => ActivityApi;
}

export interface RoomRegistryController extends RoomRegistryApi {
  gc(now?: number): number;
  dispose(): void;
}

interface RoomEntry {
  room: Room;
  changes: RoomChangesController;
  lastTouchedAt: number;
}

export function createRoomRegistry(opts: RoomRegistryOptions = {}): RoomRegistryController {
  const idleGcMs = opts.idleGcMs ?? DEFAULT_IDLE_GC_MS;
  const gcIntervalMs = opts.gcIntervalMs ?? DEFAULT_GC_INTERVAL_MS;
  const entries = new Map<string, RoomEntry>();

  const eventsFactory = opts.createEvents ?? createEventRoom;
  const activityFactory = opts.createActivity ?? createActivityTracker;

  function createRoom(user: string): RoomEntry {
    // Late-bound snapshot getter so changes can reference room.snapshot()
    let roomRef: Room | null = null;
    const changes = createRoomChanges(
      () => {
        if (!roomRef) {
          throw new Error('Room not initialized');
        }
        return roomRef.snapshot();
      },
      { throttleMs: opts.throttleMs },
    );

    const activity = activityFactory({ user, changes });
    const events = eventsFactory({ user, changes, activity });
    const camera = createCameraBridge({
      onTabJoined(tabId) {
        activity.log('tab.joined', `Camera tab joined (${tabId.slice(0, 8)})`, {
          detail: { tabId },
        });
      },
      onTabLeft(tabId) {
        activity.log('tab.left', `Camera tab left (${tabId.slice(0, 8)})`, {
          detail: { tabId },
        });
      },
      onChange() {
        changes.emit('state');
      },
    });

    const room: Room = {
      user,
      events,
      activity,
      camera,
      changes,
      snapshot(): T.DashboardState {
        const ev = events.views();
        const act = activity.views();
        return {
          user,
          serverTime: new Date().toISOString(),
          epoch: ev.epoch,
          headCursor: ev.headCursor,
          config: ev.config,
          tabs: camera.views(),
          push: ev.push,
          pollers: ev.pollers,
          callers: act.callers,
          events: ev.events,
          activity: act.activity,
        };
      },
    };
    roomRef = room;

    return {
      room,
      changes,
      lastTouchedAt: Date.now(),
    };
  }

  function gc(now = Date.now()): number {
    let removed = 0;
    for (const [user, entry] of entries) {
      if (now - entry.lastTouchedAt < idleGcMs) continue;
      if (entry.room.camera.hasCamera()) continue;
      const ev = entry.room.events.views();
      if (ev.push.length > 0) continue;
      entry.room.events.dispose?.();
      entry.changes.dispose();
      entries.delete(user);
      removed += 1;
    }
    return removed;
  }

  const gcTimer = setInterval(() => {
    gc();
  }, gcIntervalMs);
  gcTimer.unref?.();

  return {
    get(user: string): Room {
      let entry = entries.get(user);
      if (!entry) {
        entry = createRoom(user);
        entries.set(user, entry);
      } else {
        entry.lastTouchedAt = Date.now();
      }
      return entry.room;
    },

    peek(user: string): Room | undefined {
      return entries.get(user)?.room;
    },

    stats() {
      let cameraTabs = 0;
      let pushStreams = 0;
      let pollers = 0;
      let callers = 0;
      for (const entry of entries.values()) {
        cameraTabs += entry.room.camera.views().length;
        const ev = entry.room.events.views();
        pushStreams += ev.push.length;
        pollers += ev.pollers.length;
        callers += entry.room.activity.views().callers.length;
      }
      return {
        rooms: entries.size,
        cameraTabs,
        pushStreams,
        pollers,
        callers,
      };
    },

    gc,

    dispose(): void {
      clearInterval(gcTimer);
      for (const entry of entries.values()) {
        entry.room.events.dispose?.();
        entry.changes.dispose();
      }
      entries.clear();
    },
  };
}
