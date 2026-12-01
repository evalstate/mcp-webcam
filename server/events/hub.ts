import { createHash, randomBytes } from 'node:crypto';
import type { ServerContext } from '@modelcontextprotocol/server';
import type {
  ClientIdentity,
  DashboardState,
  EventLogEntry,
  EventsConfig,
  FireEventRequest,
  FireEventResponse,
  PollerView,
  PushStreamView,
  SnapshotRefView,
} from '../../shared/api-types.js';
import type { ActivityApi, EventRoomApi, RoomChanges } from '../contracts.js';
import { buildEventDescriptors, isKnownEventName } from './catalog.js';
import {
  EVENTS_ERR,
  buildActiveNotification,
  buildEventNotification,
  buildHeartbeatNotification,
  buildStreamCompleteResult,
  buildTerminatedNotification,
  forbiddenError,
  invalidCursorError,
  notFoundEventError,
  resourceExhaustedError,
  unsupportedDeliveryError,
  type EventDescriptor,
  type EventOccurrence,
  type PollParams,
  type PollResult,
  type StreamParams,
  type StreamResult,
  type WebcamEventName,
  type WebcamEventPayload,
  type WebcamSnapshotRef,
} from './protocol.js';

const PROCESS_EPOCH = randomBytes(4).toString('hex').replace(/[^a-z0-9]/g, '').slice(0, 6) || 'e0';
const DEFAULT_MAX_EVENTS_BUFFER = 200;
const DEFAULT_MAX_ROOM_SNAPSHOTS = 24;
const DEFAULT_MAX_ROOM_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_GLOBAL_SNAPSHOT_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_ROOM_STREAMS = 16;
const DEFAULT_MAX_GLOBAL_STREAMS = 512;
const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_NEXT_POLL_MS = 3_000;
const POLLER_IDLE_MS = 5 * 60 * 1000;
const POLLER_PRUNE_MS = 15 * 60 * 1000;
const MAX_MESSAGE_LENGTH = 4000;
const DEFAULT_REVOKE_REASON = 'Revoked from the mcp-webcam dashboard';

const CURSOR_RE = /^([a-z0-9]+)-(\d+)$/;
const DATA_URL_RE = /^data:([^;,]+);base64,(.+)$/;
const ALLOWED_SNAPSHOT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface ParsedCursor {
  epoch: string;
  seq: number;
}

export function formatCursor(epoch: string, seq: number): string {
  return `${epoch}-${seq}`;
}

export function parseCursor(cursor: string): ParsedCursor | null {
  const m = CURSOR_RE.exec(cursor);
  if (!m) return null;
  const seq = Number(m[2]);
  if (!Number.isSafeInteger(seq) || seq < 0) return null;
  return { epoch: m[1], seq };
}

interface GlobalSnapshotHandle {
  bytes: number;
  evict: () => void;
}

export interface GlobalEventLimits {
  activeStreams: number;
  snapshotBytes: number;
  readonly snapshots: Set<GlobalSnapshotHandle>;
  maxGlobalStreams: number;
  maxGlobalSnapshotBytes: number;
}

export function createGlobalEventLimits(opts?: {
  maxGlobalStreams?: number;
  maxGlobalSnapshotBytes?: number;
}): GlobalEventLimits {
  return {
    activeStreams: 0,
    snapshotBytes: 0,
    snapshots: new Set(),
    maxGlobalStreams: opts?.maxGlobalStreams ?? DEFAULT_MAX_GLOBAL_STREAMS,
    maxGlobalSnapshotBytes: opts?.maxGlobalSnapshotBytes ?? DEFAULT_MAX_GLOBAL_SNAPSHOT_BYTES,
  };
}

const defaultGlobalLimits = createGlobalEventLimits();

export interface EventRoomOptions {
  user: string;
  changes?: RoomChanges;
  activity?: Pick<ActivityApi, 'log'>;
  epoch?: string;
  now?: () => number;
  initialConfig?: Partial<EventsConfig>;
  maxEventsBuffer?: number;
  maxRoomSnapshots?: number;
  maxRoomSnapshotBytes?: number;
  maxRoomStreams?: number;
  globalLimits?: GlobalEventLimits;
}

type StreamControlAction =
  | { kind: 'drop' }
  | { kind: 'revoke'; reason: string };

interface EventRecord {
  eventId: string;
  seq: number;
  name: WebcamEventName;
  timestamp: string;
  atMs: number;
  cursor: string;
  source: 'ui' | 'auto' | 'api';
  message: string | null;
  payload: WebcamEventPayload;
  snapshotView: Omit<SnapshotRefView, 'available'> | null;
  delivery: {
    push: Set<string>;
    poll: Set<string>;
    recipients: Set<string>;
  };
}

interface SnapshotEntry {
  eventId: string;
  mimeType: string;
  bytes: Buffer;
  globalHandle: GlobalSnapshotHandle;
}

interface PollerRecord {
  pollerId: string;
  client: ClientIdentity;
  eventName: string;
  arguments: Record<string, unknown>;
  cursor: string | null;
  polls: number;
  delivered: number;
  firstSeenAt: string;
  lastPollAt: string;
  lastPollMs: number;
  nextPollMs: number;
  revokePending: boolean;
  lastError?: string;
}

interface ActiveStreamRecord {
  streamId: string;
  subscriptionId: string | number;
  client: ClientIdentity;
  eventName: WebcamEventName;
  arguments: Record<string, unknown>;
  cursor: string | null;
  heartbeatMs: number;
  openedAt: string;
  lastFrameAt: string;
  lastHeartbeatAt?: string;
  delivered: number;
  controlAction?: StreamControlAction;
  wake: () => void;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

function computePollerId(clientKey: string, eventName: string, args: Record<string, unknown>): string {
  return createHash('sha256')
    .update(`${clientKey}|${eventName}|${stableJson(args)}`)
    .digest('hex')
    .slice(0, 12);
}

function clientDisplayName(client: ClientIdentity): string {
  if (client.name) {
    return client.version ? `${client.name} ${client.version}` : client.name;
  }
  return client.key;
}

function parseDataUrl(dataUrl: string): { mimeType: string; bytes: Buffer } | null {
  const m = DATA_URL_RE.exec(dataUrl);
  if (!m) return null;
  const mimeType = m[1].toLowerCase();
  if (!ALLOWED_SNAPSHOT_MIMES.has(mimeType)) return null;
  return {
    mimeType,
    bytes: Buffer.from(m[2], 'base64'),
  };
}

export function createEventRoom(opts: EventRoomOptions): EventRoomApi {
  const user = opts.user;
  const epoch = opts.epoch ?? PROCESS_EPOCH;
  const now = opts.now ?? (() => Date.now());
  const changes = opts.changes;
  const activity = opts.activity;
  const maxEventsBuffer = opts.maxEventsBuffer ?? DEFAULT_MAX_EVENTS_BUFFER;
  const maxRoomSnapshots = opts.maxRoomSnapshots ?? DEFAULT_MAX_ROOM_SNAPSHOTS;
  const maxRoomSnapshotBytes = opts.maxRoomSnapshotBytes ?? DEFAULT_MAX_ROOM_SNAPSHOT_BYTES;
  const maxRoomStreams = opts.maxRoomStreams ?? DEFAULT_MAX_ROOM_STREAMS;
  const globalLimits = opts.globalLimits ?? defaultGlobalLimits;

  let headSeq = 0;
  let streamSeq = 0;
  let cfg: EventsConfig = {
    pushEnabled:
      typeof opts.initialConfig?.pushEnabled === 'boolean' ? opts.initialConfig.pushEnabled : true,
    pollEnabled:
      typeof opts.initialConfig?.pollEnabled === 'boolean' ? opts.initialConfig.pollEnabled : true,
    heartbeatMs:
      typeof opts.initialConfig?.heartbeatMs === 'number' && Number.isFinite(opts.initialConfig.heartbeatMs)
        ? clamp(Math.round(opts.initialConfig.heartbeatMs), 1000, 60_000)
        : DEFAULT_HEARTBEAT_MS,
    nextPollMs:
      typeof opts.initialConfig?.nextPollMs === 'number' && Number.isFinite(opts.initialConfig.nextPollMs)
        ? clamp(Math.round(opts.initialConfig.nextPollMs), 500, 60_000)
        : DEFAULT_NEXT_POLL_MS,
  };

  const buffer: EventRecord[] = [];
  const snapshots = new Map<string, SnapshotEntry>();
  let roomSnapshotBytes = 0;
  const pollers = new Map<string, PollerRecord>();
  const streams = new Map<string, ActiveStreamRecord>();

  function headCursor(): string {
    return formatCursor(epoch, headSeq);
  }

  function evictSnapshot(eventId: string): void {
    const entry = snapshots.get(eventId);
    if (!entry) return;
    snapshots.delete(eventId);
    roomSnapshotBytes -= entry.bytes.length;
    if (globalLimits.snapshots.delete(entry.globalHandle)) {
      globalLimits.snapshotBytes -= entry.bytes.length;
    }
  }

  function storeSnapshot(eventId: string, mimeType: string, bytes: Buffer): void {
    if (snapshots.has(eventId)) {
      evictSnapshot(eventId);
    }

    // Evict oldest in this room until within per-room count and byte caps
    while (
      snapshots.size > 0 &&
      (snapshots.size >= maxRoomSnapshots || roomSnapshotBytes + bytes.length > maxRoomSnapshotBytes)
    ) {
      const oldestKey = snapshots.keys().next().value;
      if (oldestKey === undefined) break;
      evictSnapshot(oldestKey);
    }

    // Evict oldest across all rooms until within global soft cap
    while (
      globalLimits.snapshots.size > 0 &&
      globalLimits.snapshotBytes + bytes.length > globalLimits.maxGlobalSnapshotBytes
    ) {
      const oldestGlobal = globalLimits.snapshots.values().next().value;
      if (!oldestGlobal) break;
      oldestGlobal.evict();
    }

    const globalHandle: GlobalSnapshotHandle = {
      bytes: bytes.length,
      evict: () => evictSnapshot(eventId),
    };
    const entry: SnapshotEntry = { eventId, mimeType, bytes, globalHandle };
    snapshots.set(eventId, entry);
    roomSnapshotBytes += bytes.length;
    globalLimits.snapshots.add(globalHandle);
    globalLimits.snapshotBytes += bytes.length;
  }

  function getSnapshot(eventId: string): { mimeType: string; bytes: Buffer } | undefined {
    const entry = snapshots.get(eventId);
    if (!entry) return undefined;
    // Refresh LRU order
    snapshots.delete(eventId);
    snapshots.set(eventId, entry);
    return { mimeType: entry.mimeType, bytes: entry.bytes };
  }

  function computeBacklog(
    name: WebcamEventName,
    cursor: string,
    maxAgeMs?: number,
  ): { records: EventRecord[]; truncated: boolean } {
    const parsed = parseCursor(cursor);
    if (!parsed) {
      throw invalidCursorError(cursor);
    }

    // Wrong epoch or cursor ahead of head: reset to head with no events, truncated=true
    if (parsed.epoch !== epoch || parsed.seq > headSeq) {
      return { records: [], truncated: true };
    }

    let truncated = false;
    let candidates: EventRecord[];

    if (buffer.length === 0) {
      if (parsed.seq < headSeq) {
        truncated = true;
      }
      candidates = [];
    } else {
      const oldestSeq = buffer[0].seq;
      if (parsed.seq < oldestSeq - 1) {
        truncated = true;
        candidates = buffer;
      } else {
        candidates = buffer.filter((r) => r.seq > parsed.seq);
      }
    }

    if (maxAgeMs !== undefined) {
      const cutoff = now() - maxAgeMs;
      const filtered: EventRecord[] = [];
      for (const r of candidates) {
        if (r.atMs < cutoff) {
          truncated = true;
        } else {
          filtered.push(r);
        }
      }
      candidates = filtered;
    }

    const matching = candidates.filter((r) => r.name === name);
    return { records: matching, truncated };
  }

  function prunePollers(nowMs: number): void {
    for (const [id, p] of pollers) {
      if (nowMs - p.lastPollMs >= POLLER_PRUNE_MS) {
        pollers.delete(id);
      }
    }
  }

  function pollerStatus(p: PollerRecord, nowMs: number): PollerView['status'] {
    const age = nowMs - p.lastPollMs;
    if (age < 2 * p.nextPollMs + 2000) return 'active';
    if (age < POLLER_IDLE_MS) return 'idle';
    return 'gone';
  }

  function config(): EventsConfig {
    return { ...cfg };
  }

  function setConfig(patch: Partial<EventsConfig>): EventsConfig {
    cfg = {
      pushEnabled: typeof patch.pushEnabled === 'boolean' ? patch.pushEnabled : cfg.pushEnabled,
      pollEnabled: typeof patch.pollEnabled === 'boolean' ? patch.pollEnabled : cfg.pollEnabled,
      heartbeatMs:
        typeof patch.heartbeatMs === 'number' && Number.isFinite(patch.heartbeatMs)
          ? clamp(Math.round(patch.heartbeatMs), 1000, 60_000)
          : cfg.heartbeatMs,
      nextPollMs:
        typeof patch.nextPollMs === 'number' && Number.isFinite(patch.nextPollMs)
          ? clamp(Math.round(patch.nextPollMs), 500, 60_000)
          : cfg.nextPollMs,
    };
    activity?.log('config', 'Updated event delivery settings', {
      detail: { ...cfg },
    });
    changes?.emit('state');
    return { ...cfg };
  }

  function fire(req: FireEventRequest & { snapshotBytes?: Buffer; snapshotMime?: string }): FireEventResponse {
    if (!isKnownEventName(req.name)) {
      throw notFoundEventError(req.name);
    }

    const atMs = now();
    const timestamp = new Date(atMs).toISOString();
    const seq = ++headSeq;
    const eventId = `evt_${epoch}_${seq}`;
    const cursor = formatCursor(epoch, seq);
    const source = req.source ?? 'ui';
    const message =
      req.message !== undefined && req.message !== null ? req.message.slice(0, MAX_MESSAGE_LENGTH) : null;

    let snapBytes = req.snapshotBytes;
    let snapMime = req.snapshotMime;
    if (!snapBytes && req.snapshot) {
      const parsed = parseDataUrl(req.snapshot);
      if (parsed) {
        snapBytes = parsed.bytes;
        snapMime = parsed.mimeType;
      }
    }

    let snapshotRef: WebcamSnapshotRef | null = null;
    let snapshotView: Omit<SnapshotRefView, 'available'> | null = null;

    if (snapBytes && snapBytes.length > 0) {
      const mimeType = (snapMime || 'image/jpeg').toLowerCase();
      if (ALLOWED_SNAPSHOT_MIMES.has(mimeType)) {
        storeSnapshot(eventId, mimeType, snapBytes);
        snapshotRef = {
          eventId,
          mimeType,
          ...(req.width !== undefined ? { width: req.width } : {}),
          ...(req.height !== undefined ? { height: req.height } : {}),
          bytes: snapBytes.length,
          frozen: Boolean(req.frozen),
          capturedAt: timestamp,
          resourceUri: `webcam://events/${eventId}/snapshot`,
          tool: 'get_event_snapshot',
        };
        snapshotView = {
          eventId,
          mimeType,
          ...(req.width !== undefined ? { width: req.width } : {}),
          ...(req.height !== undefined ? { height: req.height } : {}),
          bytes: snapBytes.length,
          frozen: Boolean(req.frozen),
          url: `/api/events/${encodeURIComponent(eventId)}/snapshot?user=${encodeURIComponent(user)}`,
        };
      }
    }

    const payload: WebcamEventPayload = {
      message,
      user,
      source,
      snapshot: snapshotRef,
    };

    const record: EventRecord = {
      eventId,
      seq,
      name: req.name,
      timestamp,
      atMs,
      cursor,
      source,
      message,
      payload,
      snapshotView,
      delivery: {
        push: new Set(),
        poll: new Set(),
        recipients: new Set(),
      },
    };

    buffer.push(record);
    if (buffer.length > maxEventsBuffer) {
      buffer.splice(0, buffer.length - maxEventsBuffer);
    }

    // Wake all active push streams
    let pushTargets = 0;
    for (const s of streams.values()) {
      if (s.eventName === req.name) pushTargets++;
      s.wake();
    }

    prunePollers(atMs);
    let activePollers = 0;
    for (const p of pollers.values()) {
      if (p.eventName === req.name && pollerStatus(p, atMs) !== 'gone') {
        activePollers++;
      }
    }

    activity?.log('event.fired', `Fired ${req.name}${message ? `: ${message.slice(0, 60)}` : ''}`, {
      detail: {
        eventId,
        name: req.name,
        source,
        hasSnapshot: snapshotRef !== null,
        pushTargets,
        pollers: activePollers,
      },
    });
    changes?.emit('pulse', { type: 'pulse', channel: 'event', ref: eventId, at: timestamp });
    changes?.emit('state');

    return {
      eventId,
      cursor,
      seq,
      pushTargets,
      pollers: activePollers,
    };
  }

  function poll(params: PollParams, client: ClientIdentity): PollResult {
    if (!isKnownEventName(params.name)) {
      throw notFoundEventError(params.name);
    }
    if (!cfg.pollEnabled) {
      throw unsupportedDeliveryError('poll');
    }

    const atMs = now();
    const atIso = new Date(atMs).toISOString();
    const args = params.arguments ?? {};
    const pollerId = computePollerId(client.key, params.name, args);
    const label = clientDisplayName(client);

    let poller = pollers.get(pollerId);
    if (!poller) {
      poller = {
        pollerId,
        client,
        eventName: params.name,
        arguments: args,
        cursor: null,
        polls: 0,
        delivered: 0,
        firstSeenAt: atIso,
        lastPollAt: atIso,
        lastPollMs: atMs,
        nextPollMs: cfg.nextPollMs,
        revokePending: false,
      };
      pollers.set(pollerId, poller);
    } else {
      poller.client = client;
      poller.lastPollAt = atIso;
      poller.lastPollMs = atMs;
      poller.nextPollMs = cfg.nextPollMs;
    }

    // One-shot poller revoke check
    if (poller.revokePending) {
      poller.revokePending = false;
      poller.lastError = DEFAULT_REVOKE_REASON;
      activity?.log('poll.error', `Revoked poll from ${label} (${params.name})`, {
        client: label,
        detail: { pollerId, eventName: params.name, code: EVENTS_ERR.Forbidden },
      });
      changes?.emit('state');
      throw forbiddenError(DEFAULT_REVOKE_REASON);
    }

    // Bootstrap at head when cursor is null or absent
    if (params.cursor === null || params.cursor === undefined) {
      const head = headCursor();
      poller.polls++;
      poller.cursor = head;
      poller.lastError = undefined;
      activity?.log('poll', `Polled ${params.name} (bootstrap)`, {
        client: label,
        detail: { pollerId, eventName: params.name, delivered: 0, bootstrap: true },
      });
      changes?.emit('pulse', { type: 'pulse', channel: 'poll', ref: pollerId, at: atIso });
      changes?.emit('state');
      return {
        resultType: 'complete',
        events: [],
        cursor: head,
        truncated: false,
        hasMore: false,
        nextPollMs: cfg.nextPollMs,
      };
    }

    let backlog: { records: EventRecord[]; truncated: boolean };
    try {
      backlog = computeBacklog(params.name, params.cursor, params.maxAgeMs);
    } catch (err) {
      poller.lastError = err instanceof Error ? err.message : 'Poll error';
      activity?.log('poll.error', `Invalid poll from ${label} (${params.name})`, {
        client: label,
        detail: { pollerId, eventName: params.name, cursor: params.cursor },
      });
      changes?.emit('state');
      throw err;
    }

    const limit = clamp(params.maxEvents ?? 50, 1, 100);
    const hasMore = backlog.records.length > limit;
    const page = hasMore ? backlog.records.slice(0, limit) : backlog.records;
    const nextCursor = hasMore ? page[page.length - 1].cursor : headCursor();

    poller.polls++;
    poller.delivered += page.length;
    poller.cursor = nextCursor;
    poller.lastError = undefined;

    for (const r of page) {
      r.delivery.poll.add(pollerId);
      r.delivery.recipients.add(label);
    }

    // Poll occurrences carry NO per-event cursor (cursor is at response level)
    const events: EventOccurrence[] = page.map((r) => ({
      eventId: r.eventId,
      name: r.name,
      timestamp: r.timestamp,
      data: r.payload as unknown as Record<string, unknown>,
    }));

    activity?.log(
      'poll',
      page.length > 0
        ? `Polled ${params.name} (${page.length} event${page.length === 1 ? '' : 's'})`
        : `Polled ${params.name} (0 events)`,
      {
        client: label,
        detail: { pollerId, eventName: params.name, delivered: page.length, truncated: backlog.truncated, hasMore },
      },
    );
    changes?.emit('pulse', { type: 'pulse', channel: 'poll', ref: pollerId, at: atIso });
    changes?.emit('state');

    return {
      resultType: 'complete',
      events,
      cursor: nextCursor,
      truncated: backlog.truncated,
      hasMore,
      nextPollMs: cfg.nextPollMs,
    };
  }

  async function stream(
    params: StreamParams,
    client: ClientIdentity,
    ctx: ServerContext,
  ): Promise<StreamResult> {
    if (!isKnownEventName(params.name)) {
      throw notFoundEventError(params.name);
    }
    if (!cfg.pushEnabled) {
      throw unsupportedDeliveryError('push');
    }

    let backlog: EventRecord[] = [];
    let truncated = false;
    let activeCursor: string;
    let lastSentSeq = headSeq;

    if (params.cursor === null || params.cursor === undefined) {
      activeCursor = headCursor();
    } else {
      const res = computeBacklog(params.name, params.cursor, params.maxAgeMs);
      backlog = res.records;
      truncated = res.truncated;
      if (backlog.length > 0) {
        activeCursor = truncated ? formatCursor(epoch, Math.max(0, backlog[0].seq - 1)) : params.cursor;
        lastSentSeq = backlog[0].seq - 1;
      } else {
        activeCursor = headCursor();
        lastSentSeq = headSeq;
      }
    }

    if (streams.size >= maxRoomStreams) {
      throw resourceExhaustedError(maxRoomStreams);
    }
    if (globalLimits.activeStreams >= globalLimits.maxGlobalStreams) {
      throw resourceExhaustedError(globalLimits.maxGlobalStreams);
    }

    const subId = ctx.mcpReq.id;
    const heartbeatMs = clamp(params.heartbeatMs ?? cfg.heartbeatMs, 1000, 60_000);
    const streamId = `str_${epoch}_${++streamSeq}`;
    const openedMs = now();
    const openedAt = new Date(openedMs).toISOString();
    const label = clientDisplayName(client);

    // Single per-stream wake resolver avoids chaining .then() on long-lived promises
    let wakeResolve: (() => void) | null = null;
    let wakePending = false;
    const wake = () => {
      if (wakeResolve) {
        const r = wakeResolve;
        wakeResolve = null;
        r();
      } else {
        wakePending = true;
      }
    };

    const record: ActiveStreamRecord = {
      streamId,
      subscriptionId: subId,
      client,
      eventName: params.name,
      arguments: params.arguments ?? {},
      cursor: activeCursor,
      heartbeatMs,
      openedAt,
      lastFrameAt: openedAt,
      delivered: 0,
      wake,
    };

    streams.set(streamId, record);
    globalLimits.activeStreams++;

    const signal = ctx.mcpReq.signal;
    let aborted = signal.aborted;
    let lastFrameMs = openedMs;

    const onAbort = () => {
      aborted = true;
      wake();
    };
    if (!aborted) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    async function sendFrame(notification: { method: string; params: Record<string, unknown> }): Promise<boolean> {
      if (aborted) return false;
      try {
        await ctx.mcpReq.notify(notification);
        lastFrameMs = now();
        record.lastFrameAt = new Date(lastFrameMs).toISOString();
        return true;
      } catch {
        aborted = true;
        wake();
        return false;
      }
    }

    activity?.log('stream.opened', `Opened push stream for ${params.name}`, {
      client: label,
      detail: { streamId, subscriptionId: subId, eventName: params.name, heartbeatMs },
    });
    changes?.emit('state');

    try {
      if (aborted) {
        activity?.log('stream.closed', `Closed push stream for ${params.name} (aborted)`, {
          client: label,
          detail: { streamId, eventName: params.name },
        });
        return buildStreamCompleteResult(subId);
      }

      // Immediately send notifications/events/active to open the SSE stream
      const activeOk = await sendFrame(
        buildActiveNotification(subId, { cursor: activeCursor, truncated, heartbeatMs }),
      );
      if (!activeOk) {
        activity?.log('stream.closed', `Closed push stream for ${params.name}`, {
          client: label,
          detail: { streamId, eventName: params.name },
        });
        return buildStreamCompleteResult(subId);
      }

      // Deliver replay backlog
      for (const evt of backlog) {
        if (aborted || record.controlAction) break;
        const ok = await sendFrame(
          buildEventNotification(subId, {
            eventId: evt.eventId,
            name: evt.name,
            timestamp: evt.timestamp,
            data: evt.payload as unknown as Record<string, unknown>,
            cursor: evt.cursor,
          }),
        );
        if (!ok) break;
        lastSentSeq = Math.max(lastSentSeq, evt.seq);
        record.cursor = evt.cursor;
        record.delivered++;
        evt.delivery.push.add(streamId);
        evt.delivery.recipients.add(label);
        changes?.emit('pulse', { type: 'pulse', channel: 'push', ref: streamId, at: record.lastFrameAt });
      }
      if (backlog.length > 0) {
        changes?.emit('state');
      }

      // Main push loop
      while (!aborted && !record.controlAction) {
        // Clear pending wake BEFORE scanning buffer so fires during send are never missed
        wakePending = false;

        const pending = buffer.filter((r) => r.seq > lastSentSeq);
        if (pending.length > 0) {
          let sentAny = false;
          for (const evt of pending) {
            if (aborted || record.controlAction) break;
            lastSentSeq = evt.seq;
            if (evt.name !== params.name) continue;
            const ok = await sendFrame(
              buildEventNotification(subId, {
                eventId: evt.eventId,
                name: evt.name,
                timestamp: evt.timestamp,
                data: evt.payload as unknown as Record<string, unknown>,
                cursor: evt.cursor,
              }),
            );
            if (!ok) break;
            record.cursor = evt.cursor;
            record.delivered++;
            evt.delivery.push.add(streamId);
            evt.delivery.recipients.add(label);
            sentAny = true;
            changes?.emit('pulse', { type: 'pulse', channel: 'push', ref: streamId, at: record.lastFrameAt });
          }
          if (sentAny) {
            changes?.emit('state');
          }
          continue;
        }

        if (aborted || record.controlAction || wakePending) {
          continue;
        }

        const remainingMs = Math.max(0, lastFrameMs + heartbeatMs - now());
        let timedOut = false;

        await new Promise<void>((resolve) => {
          if (wakePending || aborted || record.controlAction) {
            resolve();
            return;
          }

          let done = false;
          const finish = (isTimeout: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (wakeResolve === onWake) wakeResolve = null;
            timedOut = isTimeout;
            resolve();
          };

          const onWake = () => finish(false);
          wakeResolve = onWake;
          const timer = setTimeout(() => finish(true), remainingMs);
        });

        if (aborted || record.controlAction) {
          break;
        }

        if (timedOut) {
          const deliveredCursor = formatCursor(epoch, lastSentSeq);
          const ok = await sendFrame(buildHeartbeatNotification(subId, deliveredCursor));
          if (!ok) break;
          record.lastHeartbeatAt = record.lastFrameAt;
          record.cursor = deliveredCursor;
          // Heartbeats emit pulse only; timestamps reach clients on next throttled state
          changes?.emit('pulse', { type: 'pulse', channel: 'heartbeat', ref: streamId, at: record.lastFrameAt });
        }
      }

      if (record.controlAction?.kind === 'revoke') {
        const reason = record.controlAction.reason;
        await sendFrame(
          buildTerminatedNotification(subId, {
            code: EVENTS_ERR.Forbidden,
            message: 'Forbidden',
            data: { reason },
          }),
        );
        activity?.log('stream.revoked', `Revoked push stream for ${params.name}`, {
          client: label,
          detail: { streamId, eventName: params.name, reason },
        });
        return buildStreamCompleteResult(subId);
      }

      if (record.controlAction?.kind === 'drop') {
        activity?.log('stream.dropped', `Dropped push stream for ${params.name}`, {
          client: label,
          detail: { streamId, eventName: params.name },
        });
        return buildStreamCompleteResult(subId);
      }

      activity?.log('stream.closed', `Closed push stream for ${params.name}`, {
        client: label,
        detail: { streamId, eventName: params.name },
      });
      return buildStreamCompleteResult(subId);
    } finally {
      wakeResolve = null;
      signal.removeEventListener('abort', onAbort);
      streams.delete(streamId);
      globalLimits.activeStreams = Math.max(0, globalLimits.activeStreams - 1);
      changes?.emit('state');
    }
  }

  function drop(streamId: string): boolean {
    const s = streams.get(streamId);
    if (!s || s.controlAction) return false;
    s.controlAction = { kind: 'drop' };
    s.wake();
    return true;
  }

  function revokeStream(streamId: string, reason?: string): boolean {
    const s = streams.get(streamId);
    if (!s || s.controlAction) return false;
    s.controlAction = { kind: 'revoke', reason: reason ?? DEFAULT_REVOKE_REASON };
    s.wake();
    return true;
  }

  function revokePoller(pollerId: string): boolean {
    const p = pollers.get(pollerId);
    if (!p) return false;
    p.revokePending = true;
    changes?.emit('state');
    return true;
  }

  function listDescriptors(): EventDescriptor[] {
    return buildEventDescriptors(cfg);
  }

  function dispose(): void {
    for (const eventId of Array.from(snapshots.keys())) {
      evictSnapshot(eventId);
    }
    for (const s of streams.values()) {
      if (!s.controlAction) {
        s.controlAction = { kind: 'drop' };
        s.wake();
      }
    }
  }

  function views(): Pick<DashboardState, 'push' | 'pollers' | 'events' | 'config' | 'epoch' | 'headCursor'> {
    const nowMs = now();
    prunePollers(nowMs);

    const pushViews: PushStreamView[] = Array.from(streams.values()).map((s) => ({
      streamId: s.streamId,
      subscriptionId: s.subscriptionId,
      client: s.client,
      eventName: s.eventName,
      arguments: s.arguments,
      cursor: s.cursor,
      heartbeatMs: s.heartbeatMs,
      openedAt: s.openedAt,
      lastFrameAt: s.lastFrameAt,
      ...(s.lastHeartbeatAt !== undefined ? { lastHeartbeatAt: s.lastHeartbeatAt } : {}),
      delivered: s.delivered,
    }));

    const pollerViews: PollerView[] = Array.from(pollers.values()).map((p) => ({
      pollerId: p.pollerId,
      client: p.client,
      eventName: p.eventName,
      arguments: p.arguments,
      cursor: p.cursor,
      polls: p.polls,
      delivered: p.delivered,
      firstSeenAt: p.firstSeenAt,
      lastPollAt: p.lastPollAt,
      nextPollMs: p.nextPollMs,
      status: pollerStatus(p, nowMs),
      revokePending: p.revokePending,
      ...(p.lastError !== undefined ? { lastError: p.lastError } : {}),
    }));

    // Newest first, <= 50
    const recent = buffer.slice(-50).reverse();
    const eventViews: EventLogEntry[] = recent.map((r) => ({
      eventId: r.eventId,
      seq: r.seq,
      name: r.name,
      timestamp: r.timestamp,
      cursor: r.cursor,
      source: r.source,
      message: r.message,
      snapshot: r.snapshotView
        ? {
            ...r.snapshotView,
            available: snapshots.has(r.eventId),
          }
        : null,
      delivery: {
        push: r.delivery.push.size,
        poll: r.delivery.poll.size,
        recipients: Array.from(r.delivery.recipients),
      },
    }));

    return {
      push: pushViews,
      pollers: pollerViews,
      events: eventViews,
      config: { ...cfg },
      epoch,
      headCursor: headCursor(),
    };
  }

  return {
    epoch,
    headCursor,
    config,
    setConfig,
    fire,
    getSnapshot,
    poll,
    stream,
    drop,
    revokeStream,
    revokePoller,
    listDescriptors,
    views,
    dispose,
  };
}
