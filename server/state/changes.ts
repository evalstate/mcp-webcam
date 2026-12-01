import type * as T from '../../shared/api-types.js';
import type { RoomChanges } from '../contracts.js';

export interface RoomChangesController extends RoomChanges {
  dispose(): void;
}

export function createRoomChanges(
  getSnapshot: () => T.DashboardState,
  opts: { throttleMs?: number } = {},
): RoomChangesController {
  const throttleMs = opts.throttleMs ?? 250;
  const listeners = new Set<(m: T.FeedMessage) => void>();
  let lastStateSentAt = 0;
  let trailingTimer: ReturnType<typeof setTimeout> | null = null;
  let statePending = false;

  function broadcast(msg: T.FeedMessage): void {
    for (const fn of listeners) {
      try {
        fn(msg);
      } catch {
        // individual listener failures should not break others
      }
    }
  }

  function flushState(): void {
    if (trailingTimer !== null) {
      clearTimeout(trailingTimer);
      trailingTimer = null;
    }
    statePending = false;
    if (listeners.size === 0) return;
    lastStateSentAt = Date.now();
    broadcast({ type: 'state', state: getSnapshot() });
  }

  function scheduleState(): void {
    if (listeners.size === 0) return;
    const now = Date.now();
    const elapsed = now - lastStateSentAt;
    if (elapsed >= throttleMs && trailingTimer === null) {
      flushState();
      return;
    }
    statePending = true;
    if (trailingTimer === null) {
      const delay = Math.max(0, throttleMs - elapsed);
      trailingTimer = setTimeout(() => {
        trailingTimer = null;
        if (statePending) {
          flushState();
        }
      }, delay);
      trailingTimer.unref?.();
    }
  }

  return {
    emit(kind: 'state' | T.FeedMessage['type'], msg?: T.FeedMessage): void {
      if (kind === 'state') {
        scheduleState();
        return;
      }
      if (msg) {
        broadcast(msg);
      }
    },

    onFeed(fn: (m: T.FeedMessage) => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (listeners.size === 0 && trailingTimer !== null) {
          clearTimeout(trailingTimer);
          trailingTimer = null;
          statePending = false;
        }
      };
    },

    dispose(): void {
      if (trailingTimer !== null) {
        clearTimeout(trailingTimer);
        trailingTimer = null;
      }
      statePending = false;
      listeners.clear();
    },
  };
}
