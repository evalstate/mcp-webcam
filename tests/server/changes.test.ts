import { describe, expect, it, vi } from 'vitest';
import type { DashboardState, FeedMessage } from '../../shared/api-types.js';
import { createRoomChanges } from '../../server/state/changes.js';

function makeSnapshot(seq: number): DashboardState {
  return {
    user: 'default',
    serverTime: '2026-12-01T00:00:00.000Z',
    epoch: 'abc',
    headCursor: `abc-${seq}`,
    config: { pushEnabled: true, pollEnabled: true, heartbeatMs: 15000, nextPollMs: 5000 },
    tabs: [],
    push: [],
    pollers: [],
    callers: [],
    events: [],
    activity: [],
  };
}

describe('createRoomChanges', () => {
  it('throttles state emissions with leading + trailing edge and sends pulse immediately', () => {
    vi.useFakeTimers();
    try {
      let seq = 0;
      const changes = createRoomChanges(() => makeSnapshot(++seq), { throttleMs: 250 });
      const received: FeedMessage[] = [];
      const unsub = changes.onFeed((m) => received.push(m));

      // First emit fires immediately (leading)
      changes.emit('state');
      expect(received).toHaveLength(1);
      expect(received[0]?.type).toBe('state');

      // Rapid emits within window coalesce into one trailing emit
      changes.emit('state');
      changes.emit('state');
      expect(received).toHaveLength(1);

      // Non-state pulse passes through immediately
      changes.emit('pulse', { type: 'pulse', channel: 'heartbeat', at: '2026-12-01T00:00:00.000Z' });
      expect(received).toHaveLength(2);
      expect(received[1]?.type).toBe('pulse');

      // Advance past throttle window -> trailing state arrives
      vi.advanceTimersByTime(250);
      expect(received).toHaveLength(3);
      expect(received[2]?.type).toBe('state');

      unsub();
      changes.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
