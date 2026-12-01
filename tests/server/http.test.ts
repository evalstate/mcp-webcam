import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  McpServer,
  PROTOCOL_VERSION_META_KEY,
  type McpServerFactory,
} from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as T from '../../shared/api-types.js';
import { resolveConfig, type AppConfig } from '../../server/config.js';
import type { ActivityApi, EventRoomApi, Room, RoomRegistryApi } from '../../server/contracts.js';
import { EVENTS_ERR } from '../../server/events/protocol.js';
import { createApp } from '../../server/http/app.js';
import { checkEventsMcpName } from '../../server/http/mcpRoute.js';
import { registerWebcamResources } from '../../server/mcp/resources.js';
import { registerWebcamTools } from '../../server/mcp/tools.js';
import { createCameraBridge } from '../../server/state/camera.js';
import { createRoomChanges } from '../../server/state/changes.js';

const TINY_JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
const TINY_JPEG_URL = `data:image/jpeg;base64,${TINY_JPEG_B64}`;

function createStubRegistry(): {
  rooms: RoomRegistryApi;
  observedHttp: unknown[];
} {
  const map = new Map<string, Room>();
  const observedHttp: unknown[] = [];

  function makeRoom(user: string): Room {
    const snapshots = new Map<string, { mimeType: string; bytes: Buffer }>();
    let seq = 0;
    let config: T.EventsConfig = {
      pushEnabled: true,
      pollEnabled: true,
      heartbeatMs: 15000,
      nextPollMs: 5000,
    };

    const events: EventRoomApi = {
      epoch: 'test',
      headCursor: () => `test-${seq}`,
      config: () => ({ ...config }),
      setConfig: (p) => {
        config = { ...config, ...p };
        return { ...config };
      },
      fire: (req) => {
        seq += 1;
        const eventId = `ev-${seq}`;
        if (req.snapshotBytes && req.snapshotMime) {
          snapshots.set(eventId, { mimeType: req.snapshotMime, bytes: req.snapshotBytes });
        }
        return { eventId, cursor: `test-${seq}`, seq, pushTargets: 0, pollers: 0 };
      },
      getSnapshot: (eventId) => snapshots.get(eventId),
      poll: () => ({
        resultType: 'complete',
        events: [],
        cursor: `test-${seq}`,
        truncated: false,
        hasMore: false,
        nextPollMs: config.nextPollMs,
      }),
      stream: async () => ({ resultType: 'complete' }),
      drop: () => false,
      revokeStream: () => false,
      revokePoller: () => false,
      listDescriptors: () => [],
      views: () => ({
        push: [],
        pollers: [],
        events: [],
        config: { ...config },
        epoch: 'test',
        headCursor: `test-${seq}`,
      }),
    };

    const activity: ActivityApi = {
      observeHttp: (o) => {
        observedHttp.push(o.message);
      },
      observeHttpResponse: () => {},
      observeStdio: () => {},
      identityForRequest: () => ({
        key: 'stub',
        source: 'unknown',
        era: 'modern',
        transport: 'http',
      }),
      log: () => {},
      views: () => ({ callers: [], activity: [] }),
    };

    const camera = createCameraBridge();
    const snapshot = (): T.DashboardState => ({
      user,
      serverTime: new Date().toISOString(),
      ...events.views(),
      tabs: camera.views(),
      ...activity.views(),
    });
    const changes = createRoomChanges(snapshot);
    return {
      user,
      events,
      activity,
      camera,
      changes,
      snapshot,
    };
  }

  return {
    observedHttp,
    rooms: {
      get(user: string) {
        let r = map.get(user);
        if (!r) {
          r = makeRoom(user);
          map.set(user, r);
        }
        return r;
      },
      peek: (user: string) => map.get(user),
      stats: () => ({
        rooms: map.size,
        cameraTabs: 0,
        pushStreams: 0,
        pollers: 0,
        callers: 0,
      }),
    },
  };
}

function createStubFactory(rooms: RoomRegistryApi, config: AppConfig): McpServerFactory {
  return (ctx) => {
    const user = ctx.requestInfo ? new URL(ctx.requestInfo.url).searchParams.get('user') ?? 'default' : 'default';
    const room = rooms.get(user);
    const mcp = new McpServer(
      { name: 'mcp-webcam', version: '0.3.0' },
      { capabilities: { tools: {}, resources: {} } },
    );
    registerWebcamTools(mcp, room, config);
    registerWebcamResources(mcp, room, config);
    return mcp;
  };
}

describe('checkEventsMcpName', () => {
  it('rejects mismatched Mcp-Name on modern events/poll and events/stream', async () => {
    const req = new Request('http://localhost:3333/mcp', {
      method: 'POST',
      headers: {
        'mcp-protocol-version': '2026-07-28',
        'mcp-name': 'other.event',
      },
    });
    const res = checkEventsMcpName(req, {
      jsonrpc: '2.0',
      id: 7,
      method: 'events/poll',
      params: { name: 'webcam.message' },
    });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(400);
    const body = (await res!.json()) as { id: number; error: { code: number; message: string } };
    expect(body.id).toBe(7);
    expect(body.error.code).toBe(EVENTS_ERR.HeaderMismatch);
  });

  it('accepts matching plain or base64-encoded Mcp-Name and allows missing Mcp-Name', () => {
    const encoded = `=?base64?${Buffer.from('webcam.message', 'utf8').toString('base64')}?=`;
    const reqEncoded = new Request('http://localhost:3333/mcp', {
      method: 'POST',
      headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-name': encoded },
    });
    expect(
      checkEventsMcpName(reqEncoded, {
        jsonrpc: '2.0',
        id: 1,
        method: 'events/stream',
        params: { name: 'webcam.message' },
      }),
    ).toBeNull();

    const reqMissing = new Request('http://localhost:3333/mcp', {
      method: 'POST',
      headers: { 'mcp-protocol-version': '2026-07-28' },
    });
    expect(
      checkEventsMcpName(reqMissing, {
        jsonrpc: '2.0',
        id: 1,
        method: 'events/poll',
        params: { name: 'webcam.message' },
      }),
    ).toBeNull();
  });
});

describe('HTTP app (security, API routes, static + SPA fallback, MCP tools)', () => {
  let uiDir: string;

  beforeAll(() => {
    uiDir = mkdtempSync(join(tmpdir(), 'mcp-webcam-ui-'));
    writeFileSync(join(uiDir, 'index.html'), '<!doctype html><html><body>SPA INDEX</body></html>');
    writeFileSync(join(uiDir, 'hello.txt'), 'static asset');
  });

  afterAll(() => {
    rmSync(uiDir, { recursive: true, force: true });
  });

  it('enforces Host and Origin validation on localhost bind', async () => {
    const config = resolveConfig(['--http'], {}, true);
    const { rooms } = createStubRegistry();
    const app = createApp({
      rooms,
      config,
      version: '0.3.0',
      uiDir,
      serverFactory: createStubFactory(rooms, config),
    });

    // Evil Host -> 403
    const evilHost = await app.request('http://evil.example/api/health', {
      headers: { Host: 'evil.example' },
    });
    expect(evilHost.status).toBe(403);

    // Localhost Host -> 200
    const okHost = await app.request('http://localhost:3333/api/health', {
      headers: { Host: 'localhost:3333' },
    });
    expect(okHost.status).toBe(200);
    expect(await okHost.json()).toEqual({ status: 'ok', version: '0.3.0' });

    // Evil Origin on POST /api/* -> 403
    const evilOriginApi = await app.request('http://localhost:3333/api/events/fire', {
      method: 'POST',
      headers: {
        Host: 'localhost:3333',
        Origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'webcam.message', message: 'hi' }),
    });
    expect(evilOriginApi.status).toBe(403);

    // Evil Origin on /mcp -> 403
    const evilOriginMcp = await app.request('http://localhost:3333/mcp', {
      method: 'POST',
      headers: {
        Host: 'localhost:3333',
        Origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(evilOriginMcp.status).toBe(403);
  });

  it('serves static assets and SPA fallback while keeping /api 404s separate', async () => {
    const config = resolveConfig(['--http'], {}, true);
    const { rooms } = createStubRegistry();
    const app = createApp({
      rooms,
      config,
      version: '0.3.0',
      uiDir,
      serverFactory: createStubFactory(rooms, config),
    });

    const asset = await app.request('http://localhost:3333/hello.txt', {
      headers: { Host: 'localhost:3333' },
    });
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('static asset');

    const spa = await app.request('http://localhost:3333/some/nested/route', {
      headers: { Host: 'localhost:3333' },
    });
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('SPA INDEX');

    const missingApi = await app.request('http://localhost:3333/api/does-not-exist', {
      headers: { Host: 'localhost:3333' },
    });
    expect(missingApi.status).toBe(404);
  });

  it('handles /api/events/fire, snapshot fetch, /api/config, and MCP tools/call', async () => {
    const config = resolveConfig(['--http'], {}, true);
    const { rooms, observedHttp } = createStubRegistry();
    const app = createApp({
      rooms,
      config,
      version: '0.3.0',
      uiDir,
      serverFactory: createStubFactory(rooms, config),
    });

    // Fire event with snapshot
    const fireRes = await app.request('http://localhost:3333/api/events/fire?user=alice', {
      method: 'POST',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'webcam.message',
        message: 'Look at this!',
        snapshot: TINY_JPEG_URL,
      }),
    });
    expect(fireRes.status).toBe(200);
    const fired = (await fireRes.json()) as T.FireEventResponse;
    expect(fired.eventId).toBe('ev-1');

    // Fetch snapshot via HTTP API
    const snapRes = await app.request(`http://localhost:3333/api/events/${fired.eventId}/snapshot?user=alice`, {
      headers: { Host: 'localhost:3333' },
    });
    expect(snapRes.status).toBe(200);
    expect(snapRes.headers.get('content-type')).toBe('image/jpeg');
    expect(snapRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(snapRes.headers.get('content-security-policy')).toBe('sandbox');

    // Call get_event_snapshot via modern MCP POST
    const mcpRes = await app.request('http://localhost:3333/mcp?user=alice', {
      method: 'POST',
      headers: {
        Host: 'localhost:3333',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'get_event_snapshot',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_event_snapshot',
          arguments: { eventId: fired.eventId },
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
            [CLIENT_INFO_META_KEY]: { name: 'vitest', version: '1.0.0' },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    });
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as {
      result: { content: Array<{ type: string; mimeType?: string; data?: string }> };
    };
    expect(mcpBody.result.content[0]?.type).toBe('image');
    expect(mcpBody.result.content[0]?.mimeType).toBe('image/jpeg');
    expect(mcpBody.result.content[0]?.data).toBe(TINY_JPEG_B64);
    expect(observedHttp.length).toBe(1);

    // Call capture when no camera tab is connected -> isError containing ?user=alice
    const capRes = await app.request('http://localhost:3333/mcp?user=alice', {
      method: 'POST',
      headers: {
        Host: 'localhost:3333',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'capture',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'capture',
          arguments: {},
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
            [CLIENT_INFO_META_KEY]: { name: 'vitest', version: '1.0.0' },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    });
    expect(capRes.status).toBe(200);
    const capBody = (await capRes.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text?: string }> };
    };
    expect(capBody.result.isError).toBe(true);
    expect(capBody.result.content[0]?.text).toContain('?user=alice');

    // CORS preflight on /mcp
    const optRes = await app.request('http://localhost:3333/mcp', {
      method: 'OPTIONS',
      headers: {
        Host: 'localhost:3333',
        Origin: 'http://localhost:5173',
      },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');

    await app.close();
  });

  it('rejects invalid fire/config payloads and SVG snapshots with 400', async () => {
    const config = resolveConfig(['--http'], {}, true);
    const { rooms } = createStubRegistry();
    const app = createApp({
      rooms,
      config,
      version: '0.3.0',
      uiDir,
      serverFactory: createStubFactory(rooms, config),
    });

    // Non-string message on fire -> 400
    const badMsg = await app.request('http://localhost:3333/api/events/fire', {
      method: 'POST',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'webcam.message', message: { nested: true } }),
    });
    expect(badMsg.status).toBe(400);

    // SVG snapshot -> 400 (XSS prevention)
    const svgSnap = await app.request('http://localhost:3333/api/events/fire', {
      method: 'POST',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'webcam.snapshot',
        snapshot: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+',
      }),
    });
    expect(svgSnap.status).toBe(400);

    // Invalid config patches -> 400
    const badHeartbeat = await app.request('http://localhost:3333/api/events/config', {
      method: 'PATCH',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({ heartbeatMs: -5 }),
    });
    expect(badHeartbeat.status).toBe(400);

    const badBool = await app.request('http://localhost:3333/api/events/config', {
      method: 'PATCH',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({ pushEnabled: 'yes' }),
    });
    expect(badBool.status).toBe(400);

    const badStringNum = await app.request('http://localhost:3333/api/events/config', {
      method: 'PATCH',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({ nextPollMs: 'NaN' }),
    });
    expect(badStringNum.status).toBe(400);

    // Valid config patch -> 200
    const okPatch = await app.request('http://localhost:3333/api/events/config', {
      method: 'PATCH',
      headers: { Host: 'localhost:3333', 'content-type': 'application/json' },
      body: JSON.stringify({ pollEnabled: false, heartbeatMs: 10000 }),
    });
    expect(okPatch.status).toBe(200);
    const updated = (await okPatch.json()) as T.EventsConfig;
    expect(updated.pollEnabled).toBe(false);
    expect(updated.heartbeatMs).toBe(10000);

    await app.close();
  });
});
