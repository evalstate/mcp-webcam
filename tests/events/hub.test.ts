import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProtocolError, type ServerContext } from '@modelcontextprotocol/server';
import type { ClientIdentity, FeedMessage } from '../../shared/api-types.js';
import type { RoomChanges } from '../../server/contracts.js';
import {
  createEventRoom,
  createGlobalEventLimits,
  formatCursor,
  parseCursor,
} from '../../server/events/hub.js';
import {
  EVENTS_ERR,
  EVENTS_NOTIFICATIONS,
  SUBSCRIPTION_ID_META_KEY,
} from '../../server/events/protocol.js';

function makeClient(overrides: Partial<ClientIdentity> = {}): ClientIdentity {
  return {
    key: 'vitest@1||127.0.0.1',
    name: 'vitest',
    version: '1',
    source: 'envelope',
    era: 'modern',
    protocolVersion: '2026-07-28',
    transport: 'http',
    eventsCapable: true,
    ...overrides,
  };
}

interface FakeCtxResult {
  ctx: ServerContext;
  controller: AbortController;
  notifications: Array<{ method: string; params?: Record<string, unknown> }>;
  notifyMock: ReturnType<typeof vi.fn>;
}

function makeFakeCtx(id: string | number = 'events-stream-1'): FakeCtxResult {
  const controller = new AbortController();
  const notifications: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const notifyMock = vi.fn(async (n: { method: string; params?: Record<string, unknown> }) => {
    notifications.push(n);
  });

  const ctx = {
    mcpReq: {
      id,
      method: 'events/stream',
      signal: controller.signal,
      notify: notifyMock,
    },
  } as unknown as ServerContext;

  return { ctx, controller, notifications, notifyMock };
}

function makeChanges(): { changes: RoomChanges; emitted: Array<{ kind: string; msg?: FeedMessage }> } {
  const emitted: Array<{ kind: string; msg?: FeedMessage }> = [];
  const changes: RoomChanges = {
    emit(kind, msg) {
      emitted.push({ kind, msg });
    },
    onFeed() {
      return () => {};
    },
  };
  return { changes, emitted };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('events/hub cursor helpers', () => {
  it('formats and parses valid cursors', () => {
    expect(formatCursor('k3f9', 42)).toBe('k3f9-42');
    expect(parseCursor('k3f9-0')).toEqual({ epoch: 'k3f9', seq: 0 });
    expect(parseCursor('abc123-999')).toEqual({ epoch: 'abc123', seq: 999 });
  });

  it('rejects malformed cursors', () => {
    expect(parseCursor('')).toBeNull();
    expect(parseCursor('no-dash')).toBeNull();
    expect(parseCursor('k3f9--1')).toBeNull();
    expect(parseCursor('K3F9-1')).toBeNull();
    expect(parseCursor('k3f9-1-2')).toBeNull();
    expect(parseCursor('-1')).toBeNull();
  });
});

describe('events/hub fire & snapshots', () => {
  it('fires events, stores snapshots without embedding base64 in payload, and enforces LRU caps', () => {
    let nowMs = 1_700_000_000_000;
    const globalLimits = createGlobalEventLimits({ maxGlobalSnapshotBytes: 25 });
    const room = createEventRoom({
      user: 'alice',
      epoch: 'ep1',
      now: () => nowMs,
      maxRoomSnapshots: 2,
      maxRoomSnapshotBytes: 100,
      globalLimits,
    });

    const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    const r1 = room.fire({
      name: 'webcam.message',
      message: 'x'.repeat(5000),
      snapshotBytes: tinyJpeg,
      snapshotMime: 'image/jpeg',
      width: 640,
      height: 480,
      frozen: true,
    });
    expect(r1).toEqual({
      eventId: 'evt_ep1_1',
      cursor: 'ep1-1',
      seq: 1,
      pushTargets: 0,
      pollers: 0,
    });
    expect(room.getSnapshot(r1.eventId)?.bytes).toEqual(tinyJpeg);

    // Poll from cursor ep1-0 to inspect payload shape
    const polled = room.poll({ name: 'webcam.message', cursor: 'ep1-0' }, makeClient());
    expect(polled.events).toHaveLength(1);
    const data = polled.events[0].data;
    expect((data.message as string).length).toBe(4000);
    expect(data.user).toBe('alice');
    expect(data.source).toBe('ui');
    expect(data.snapshot).toEqual({
      eventId: 'evt_ep1_1',
      mimeType: 'image/jpeg',
      width: 640,
      height: 480,
      bytes: 10,
      frozen: true,
      capturedAt: new Date(nowMs).toISOString(),
      resourceUri: 'webcam://events/evt_ep1_1/snapshot',
      tool: 'get_event_snapshot',
    });
    // Must not contain base64 image data
    expect(JSON.stringify(data)).not.toContain(tinyJpeg.toString('base64'));

    // Fire 2 more snapshots via data URL; maxRoomSnapshots=2 evicts evt_ep1_1
    nowMs += 1000;
    const dataUrl = `data:image/png;base64,${Buffer.from('1234567890').toString('base64')}`;
    const r2 = room.fire({ name: 'webcam.snapshot', snapshot: dataUrl });
    nowMs += 1000;
    const r3 = room.fire({ name: 'webcam.snapshot', snapshot: dataUrl });

    expect(room.getSnapshot(r1.eventId)).toBeUndefined();
    expect(room.getSnapshot(r2.eventId)?.mimeType).toBe('image/png');
    expect(room.getSnapshot(r3.eventId)?.mimeType).toBe('image/png');

    // Global cap test across rooms (25 bytes total; r2+r3 = 20 bytes)
    const room2 = createEventRoom({ user: 'bob', epoch: 'ep1', now: () => nowMs, globalLimits });
    const r4 = room2.fire({
      name: 'webcam.snapshot',
      snapshotBytes: Buffer.alloc(10, 0xaa),
      snapshotMime: 'image/jpeg',
    });
    expect(room2.getSnapshot(r4.eventId)).toBeDefined();
    // Oldest global snapshot (r2) should be evicted to stay <= 25 bytes
    expect(room.getSnapshot(r2.eventId)).toBeUndefined();
  });
});

describe('events/hub poll', () => {
  it('validates event name, pollEnabled, and cursor format with proper ProtocolError codes', () => {
    const room = createEventRoom({ user: 'default', epoch: 'ep1' });
    const client = makeClient();

    expect(() => room.poll({ name: 'unknown.event', cursor: null }, client)).toThrow(ProtocolError);
    try {
      room.poll({ name: 'unknown.event', cursor: null }, client);
    } catch (e) {
      expect((e as ProtocolError).code).toBe(EVENTS_ERR.NotFound);
      expect((e as ProtocolError).data).toEqual({ kind: 'event', name: 'unknown.event' });
    }

    expect(() => room.poll({ name: 'webcam.message', cursor: 'bad-cursor' }, client)).toThrow(ProtocolError);
    try {
      room.poll({ name: 'webcam.message', cursor: 'bad-cursor' }, client);
    } catch (e) {
      expect((e as ProtocolError).code).toBe(EVENTS_ERR.InvalidParams);
      expect((e as ProtocolError).data).toEqual({ cursor: 'bad-cursor' });
    }

    room.setConfig({ pollEnabled: false });
    try {
      room.poll({ name: 'webcam.message', cursor: null }, client);
      expect.unreachable();
    } catch (e) {
      expect((e as ProtocolError).code).toBe(EVENTS_ERR.Unsupported);
      expect((e as ProtocolError).data).toEqual({ feature: 'deliveryMode', value: 'poll' });
    }
  });

  it('bootstraps at head, pages with maxEvents/hasMore, filters by name, and tracks delivery', () => {
    const room = createEventRoom({ user: 'default', epoch: 'ep1' });
    const client = makeClient();

    const boot = room.poll({ name: 'webcam.message', cursor: null }, client);
    expect(boot).toEqual({
      resultType: 'complete',
      events: [],
      cursor: 'ep1-0',
      truncated: false,
      hasMore: false,
      nextPollMs: 3000,
    });

    room.fire({ name: 'webcam.message', message: 'one' });
    room.fire({ name: 'webcam.snapshot', message: 'snap' });
    room.fire({ name: 'webcam.message', message: 'two' });
    room.fire({ name: 'webcam.message', message: 'three' });

    const page1 = room.poll({ name: 'webcam.message', cursor: boot.cursor, maxEvents: 2 }, client);
    expect(page1.events.map((e) => e.data.message)).toEqual(['one', 'two']);
    expect(page1.hasMore).toBe(true);
    expect(page1.truncated).toBe(false);
    expect(page1.cursor).toBe('ep1-3');
    // Poll occurrences carry NO per-event cursor
    expect(page1.events[0].cursor).toBeUndefined();

    const page2 = room.poll({ name: 'webcam.message', cursor: page1.cursor, maxEvents: 2 }, client);
    expect(page2.events.map((e) => e.data.message)).toEqual(['three']);
    expect(page2.hasMore).toBe(false);
    expect(page2.cursor).toBe('ep1-4');

    const views = room.views();
    expect(views.pollers).toHaveLength(1);
    expect(views.pollers[0].polls).toBe(3);
    expect(views.pollers[0].delivered).toBe(3);
    expect(views.events[0].delivery.poll).toBe(1);
    expect(views.events[0].delivery.recipients).toEqual(['vitest 1']);
  });

  it('handles epoch mismatch, evicted cursor, and maxAgeMs truncation', () => {
    let nowMs = 1_700_000_000_000;
    const room = createEventRoom({
      user: 'default',
      epoch: 'ep1',
      now: () => nowMs,
      maxEventsBuffer: 3,
    });
    const client = makeClient();

    room.fire({ name: 'webcam.message', message: 'm1' });
    nowMs += 10_000;
    room.fire({ name: 'webcam.message', message: 'm2' });
    nowMs += 10_000;
    room.fire({ name: 'webcam.message', message: 'm3' });
    nowMs += 10_000;
    room.fire({ name: 'webcam.message', message: 'm4' });
    nowMs += 10_000;
    room.fire({ name: 'webcam.message', message: 'm5' });

    // Wrong epoch -> truncated=true, events=[], cursor=head
    const wrongEpoch = room.poll({ name: 'webcam.message', cursor: 'zzzz-1' }, client);
    expect(wrongEpoch.truncated).toBe(true);
    expect(wrongEpoch.events).toEqual([]);
    expect(wrongEpoch.cursor).toBe('ep1-5');

    // Cursor ahead of head -> truncated=true, events=[]
    const ahead = room.poll({ name: 'webcam.message', cursor: 'ep1-99' }, client);
    expect(ahead.truncated).toBe(true);
    expect(ahead.events).toEqual([]);

    // Evicted cursor (seq 0, buffer holds seq 3,4,5) -> truncated=true, returns retained 3,4,5
    const evicted = room.poll({ name: 'webcam.message', cursor: 'ep1-0' }, client);
    expect(evicted.truncated).toBe(true);
    expect(evicted.events.map((e) => e.data.message)).toEqual(['m3', 'm4', 'm5']);

    // maxAgeMs floor: m3 is 20s old, m4 is 10s old, m5 is 0s old -> maxAgeMs=15000 skips m3
    const aged = room.poll({ name: 'webcam.message', cursor: 'ep1-2', maxAgeMs: 15_000 }, client);
    expect(aged.truncated).toBe(true);
    expect(aged.events.map((e) => e.data.message)).toEqual(['m4', 'm5']);
  });

  it('supports one-shot poller revocation and status lifecycle', () => {
    let nowMs = 1_700_000_000_000;
    const room = createEventRoom({ user: 'default', epoch: 'ep1', now: () => nowMs });
    const client = makeClient();

    room.poll({ name: 'webcam.message', cursor: null }, client);
    const pollerId = room.views().pollers[0].pollerId;

    expect(room.revokePoller(pollerId)).toBe(true);
    expect(room.revokePoller('nonexistent')).toBe(false);
    expect(room.views().pollers[0].revokePending).toBe(true);

    try {
      room.poll({ name: 'webcam.message', cursor: 'ep1-0' }, client);
      expect.unreachable();
    } catch (e) {
      expect((e as ProtocolError).code).toBe(EVENTS_ERR.Forbidden);
    }

    // Subsequent poll succeeds because revoke is one-shot
    const ok = room.poll({ name: 'webcam.message', cursor: 'ep1-0' }, client);
    expect(ok.resultType).toBe('complete');
    expect(room.views().pollers[0].revokePending).toBe(false);

    // Status transitions: active -> idle -> gone -> pruned
    expect(room.views().pollers[0].status).toBe('active');
    nowMs += 30_000;
    expect(room.views().pollers[0].status).toBe('idle');
    nowMs += 6 * 60 * 1000;
    expect(room.views().pollers[0].status).toBe('gone');
    nowMs += 10 * 60 * 1000;
    expect(room.views().pollers).toHaveLength(0);
  });
});

describe('events/hub stream', () => {
  it('validates errors before opening stream and enforces room/global caps', async () => {
    const globalLimits = createGlobalEventLimits({ maxGlobalStreams: 2 });
    const room = createEventRoom({
      user: 'default',
      epoch: 'ep1',
      maxRoomStreams: 1,
      globalLimits,
    });
    const client = makeClient();

    const fake1 = makeFakeCtx('s-err');
    await expect(room.stream({ name: 'bad.event' }, client, fake1.ctx)).rejects.toMatchObject({
      code: EVENTS_ERR.NotFound,
    });
    expect(fake1.notifications).toHaveLength(0);

    room.setConfig({ pushEnabled: false });
    await expect(room.stream({ name: 'webcam.message' }, client, fake1.ctx)).rejects.toMatchObject({
      code: EVENTS_ERR.Unsupported,
    });
    room.setConfig({ pushEnabled: true });

    // Open 1 stream (reaches maxRoomStreams=1)
    const fOpen = makeFakeCtx('s-1');
    const pOpen = room.stream({ name: 'webcam.message' }, client, fOpen.ctx);
    await Promise.resolve();

    const fCap = makeFakeCtx('s-2');
    await expect(room.stream({ name: 'webcam.message' }, client, fCap.ctx)).rejects.toMatchObject({
      code: EVENTS_ERR.ResourceExhausted,
    });

    fOpen.controller.abort();
    await pOpen;
    expect(room.views().push).toHaveLength(0);
    expect(globalLimits.activeStreams).toBe(0);
  });

  it('sends active immediately, replays backlog, pushes live events, and handles drop vs revoke vs abort', async () => {
    const { changes } = makeChanges();
    const room = createEventRoom({ user: 'default', epoch: 'ep1', changes });
    const client = makeClient();

    room.fire({ name: 'webcam.message', message: 'backlog-1' });
    room.fire({ name: 'webcam.snapshot', message: 'other-type' });

    // 1. Replay + live event + drop (string subId)
    const f1 = makeFakeCtx('events-stream-1');
    const p1 = room.stream({ name: 'webcam.message', cursor: 'ep1-0' }, client, f1.ctx);
    await vi.waitFor(() => expect(f1.notifications.length).toBe(2));

    expect(f1.notifications[0]).toEqual({
      method: EVENTS_NOTIFICATIONS.active,
      params: {
        cursor: 'ep1-0',
        truncated: false,
        heartbeatMs: 15_000,
        _meta: { [SUBSCRIPTION_ID_META_KEY]: 'events-stream-1' },
      },
    });
    expect(f1.notifications[1].method).toBe(EVENTS_NOTIFICATIONS.event);
    expect(f1.notifications[1].params?.cursor).toBe('ep1-1');
    expect((f1.notifications[1].params?.data as { message: string }).message).toBe('backlog-1');
    expect(f1.notifications[1].params?._meta).toEqual({
      [SUBSCRIPTION_ID_META_KEY]: 'events-stream-1',
    });

    // Fire live event
    room.fire({ name: 'webcam.message', message: 'live-1' });
    await vi.waitFor(() => expect(f1.notifications.length).toBe(3));
    expect(f1.notifications[2].method).toBe(EVENTS_NOTIFICATIONS.event);
    expect(f1.notifications[2].params?.cursor).toBe('ep1-3');

    // Drop -> final result WITHOUT terminated
    const streamId1 = room.views().push[0].streamId;
    expect(room.drop(streamId1)).toBe(true);
    const res1 = await p1;
    expect(res1).toEqual({
      resultType: 'complete',
      _meta: { [SUBSCRIPTION_ID_META_KEY]: 'events-stream-1' },
    });
    expect(f1.notifications.some((n) => n.method === EVENTS_NOTIFICATIONS.terminated)).toBe(false);
    expect(room.views().push).toHaveLength(0);

    // 2. Revoke (numeric subId) -> terminated then final result
    const f2 = makeFakeCtx(42);
    const p2 = room.stream({ name: 'webcam.message' }, client, f2.ctx);
    await vi.waitFor(() => expect(f2.notifications.length).toBe(1));
    const streamId2 = room.views().push[0].streamId;
    expect(room.revokeStream(streamId2, 'Manual revoke')).toBe(true);
    const res2 = await p2;
    expect(res2).toEqual({
      resultType: 'complete',
      _meta: { [SUBSCRIPTION_ID_META_KEY]: 42 },
    });
    expect(f2.notifications[1]).toEqual({
      method: EVENTS_NOTIFICATIONS.terminated,
      params: {
        error: { code: EVENTS_ERR.Forbidden, message: 'Forbidden', data: { reason: 'Manual revoke' } },
        _meta: { [SUBSCRIPTION_ID_META_KEY]: 42 },
      },
    });
    expect(room.views().push).toHaveLength(0);

    // 3. Abort -> cleans up immediately, no further notify
    const f3 = makeFakeCtx('events-stream-3');
    const p3 = room.stream({ name: 'webcam.message' }, client, f3.ctx);
    await vi.waitFor(() => expect(f3.notifications.length).toBe(1));
    f3.controller.abort();
    await p3;
    expect(room.views().push).toHaveLength(0);
    room.fire({ name: 'webcam.message', message: 'after-abort' });
    await Promise.resolve();
    expect(f3.notifications).toHaveLength(1);
  });

  it('sends heartbeat after heartbeatMs using fake timers', async () => {
    vi.useFakeTimers();
    const room = createEventRoom({ user: 'default', epoch: 'ep1' });
    const client = makeClient();
    const f = makeFakeCtx('hb-1');

    const p = room.stream({ name: 'webcam.message', heartbeatMs: 1000 }, client, f.ctx);
    // Let active notification flush
    await vi.advanceTimersByTimeAsync(0);
    expect(f.notifications).toHaveLength(1);
    expect(f.notifications[0].method).toBe(EVENTS_NOTIFICATIONS.active);

    await vi.advanceTimersByTimeAsync(1000);
    expect(f.notifications).toHaveLength(2);
    expect(f.notifications[1]).toEqual({
      method: EVENTS_NOTIFICATIONS.heartbeat,
      params: {
        cursor: 'ep1-0',
        _meta: { [SUBSCRIPTION_ID_META_KEY]: 'hb-1' },
      },
    });

    f.controller.abort();
    await p;
  });

  it('treats notify failure as client disconnect and unregisters cleanly', async () => {
    const room = createEventRoom({ user: 'default', epoch: 'ep1' });
    const client = makeClient();
    const f = makeFakeCtx('err-1');
    let calls = 0;
    f.notifyMock.mockImplementation(async (n: { method: string; params?: Record<string, unknown> }) => {
      calls++;
      if (calls === 2) throw new Error('NotConnected');
      f.notifications.push(n);
    });

    const p = room.stream({ name: 'webcam.message' }, client, f.ctx);
    await vi.waitFor(() => expect(f.notifications.length).toBe(1));
    room.fire({ name: 'webcam.message', message: 'boom' });
    await p;
    expect(room.views().push).toHaveLength(0);
  });

  it('dispose() frees global snapshot bytes and drops open streams', async () => {
    const globalLimits = createGlobalEventLimits();
    const room = createEventRoom({ user: 'gc-user', epoch: 'ep1', globalLimits });
    const client = makeClient();

    room.fire({
      name: 'webcam.snapshot',
      snapshotBytes: Buffer.alloc(128, 0xab),
      snapshotMime: 'image/jpeg',
    });
    expect(globalLimits.snapshotBytes).toBe(128);
    expect(globalLimits.snapshots.size).toBe(1);

    const f = makeFakeCtx('gc-stream-1');
    const p = room.stream({ name: 'webcam.message' }, client, f.ctx);
    await vi.waitFor(() => expect(f.notifications.length).toBe(1));
    expect(globalLimits.activeStreams).toBe(1);

    room.dispose?.();
    await p;

    expect(globalLimits.snapshotBytes).toBe(0);
    expect(globalLimits.snapshots.size).toBe(0);
    expect(globalLimits.activeStreams).toBe(0);
    expect(room.views().push).toHaveLength(0);
  });

  it('guards setConfig against NaN/Infinity/invalid types and rejects disallowed snapshot MIME types', () => {
    const room = createEventRoom({ user: 'default', epoch: 'ep1' });
    const before = room.config();

    const after = room.setConfig({
      heartbeatMs: Number.NaN,
      nextPollMs: Number.POSITIVE_INFINITY,
      pushEnabled: 'false' as unknown as boolean,
      pollEnabled: 0 as unknown as boolean,
    });
    expect(after).toEqual(before);

    // Disallowed MIME types (e.g. image/svg+xml) must not be stored as snapshots
    const svgUrl = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;
    const rSvg1 = room.fire({ name: 'webcam.snapshot', snapshot: svgUrl });
    expect(room.getSnapshot(rSvg1.eventId)).toBeUndefined();

    const rSvg2 = room.fire({
      name: 'webcam.snapshot',
      snapshotBytes: Buffer.from('<svg></svg>'),
      snapshotMime: 'image/svg+xml',
    });
    expect(room.getSnapshot(rSvg2.eventId)).toBeUndefined();
  });
});
