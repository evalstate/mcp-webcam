import { afterEach, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import type { DashboardState } from '../../shared/api-types.js';
import {
  EVENTS_ERR,
  EVENTS_EXTENSION_ID,
  EVENTS_NOTIFICATIONS,
  SUBSCRIPTION_ID_META_KEY,
} from '../../server/events/protocol.js';
import { createServerFactory } from '../../server/mcp/buildServer.js';
import { TapTransport } from '../../server/stdio/tapTransport.js';
import {
  TINY_JPEG_DATA_URL,
  legacyPost,
  modernPost,
  parseSseJsonMessages,
  readNextMessage,
  startTestServer,
  type TestServer,
} from './harness.js';

let srv: TestServer | null = null;

afterEach(async () => {
  if (srv) {
    await srv.close();
    srv = null;
  }
});

async function getState(baseUrl: string, user = 'default'): Promise<DashboardState> {
  const res = await fetch(`${baseUrl}/api/state?user=${encodeURIComponent(user)}`);
  expect(res.status).toBe(200);
  return (await res.json()) as DashboardState;
}

describe('E2E: MCP Events & webcam server (§5.2)', () => {
  it('1. Discovery (modern): server/discover exposes events extension and webcam tools', async () => {
    srv = await startTestServer();
    const res = await modernPost(srv.url, 'server/discover');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: {
        capabilities: { extensions?: Record<string, unknown> };
        tools?: Array<{ name: string }>;
      };
    };
    expect(body.result.capabilities.extensions?.[EVENTS_EXTENSION_ID]).toEqual({});

    const toolsRes = await modernPost(srv.url, 'tools/list', {}, { id: 2 });
    const toolsBody = (await toolsRes.json()) as { result: { tools: Array<{ name: string }> } };
    const toolNames = toolsBody.result.tools.map((t) => t.name);
    expect(toolNames).toEqual(expect.arrayContaining(['capture', 'screenshot', 'get_event_snapshot']));
  });

  it('2. Discovery (legacy): initialize exposes extension, tools/list works statelessly, GET /mcp -> 405', async () => {
    srv = await startTestServer();

    const initRes = await legacyPost(srv.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'legacy-vitest', version: '1.0' },
      },
    });
    expect(initRes.status).toBe(200);
    const ct = initRes.headers.get('content-type') ?? '';
    let initBody: { result: { capabilities: { extensions?: Record<string, unknown> } } };
    if (ct.includes('text/event-stream')) {
      const iter = parseSseJsonMessages(initRes);
      initBody = (await readNextMessage(iter)) as unknown as typeof initBody;
    } else {
      initBody = (await initRes.json()) as typeof initBody;
    }
    expect(initBody.result.capabilities.extensions?.[EVENTS_EXTENSION_ID]).toEqual({});

    const toolsRes = await legacyPost(srv.url, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    expect(toolsRes.status).toBe(200);

    const getRes = await fetch(`${srv.url}/mcp`, { method: 'GET' });
    expect(getRes.status).toBe(405);
  });

  it('3. events/list reflects poll/push toggles', async () => {
    srv = await startTestServer();

    // Absent params
    const res1 = await modernPost(srv.url, 'events/list', undefined, { id: 1 });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      result: { events: Array<{ name: string; delivery: string[] }> };
    };
    expect(body1.result.events.map((e) => e.name)).toEqual(['webcam.message', 'webcam.snapshot']);
    expect(body1.result.events[0].delivery).toEqual(['poll', 'push']);

    // Disable poll via PATCH /api/events/config
    const patchRes = await fetch(`${srv.url}/api/events/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pollEnabled: false }),
    });
    expect(patchRes.status).toBe(200);

    const res2 = await modernPost(srv.url, 'events/list', undefined, { id: 2 });
    const body2 = (await res2.json()) as {
      result: { events: Array<{ name: string; delivery: string[] }> };
    };
    expect(body2.result.events[0].delivery).toEqual(['push']);
  });

  it('4. Poll flow: bootstrap, paging, errors, truncation, disabled poll, and one-shot revoke', async () => {
    srv = await startTestServer();

    // Null cursor bootstrap
    const bootRes = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: null,
    });
    const boot = (await bootRes.json()) as {
      result: { events: unknown[]; cursor: string; truncated: boolean; hasMore: boolean; nextPollMs: number };
    };
    expect(boot.result.events).toEqual([]);
    expect(boot.result.cursor).toBeTruthy();
    expect(boot.result.truncated).toBe(false);
    expect(boot.result.hasMore).toBe(false);

    // Fire 3 events via HTTP API
    for (const msg of ['first', 'second', 'third']) {
      const f = await fetch(`${srv.url}/api/events/fire`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'webcam.message', message: msg }),
      });
      expect(f.status).toBe(200);
    }

    // Poll maxEvents: 2
    const p1Res = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: boot.result.cursor,
      maxEvents: 2,
    });
    const p1 = (await p1Res.json()) as {
      result: { events: Array<{ data: { message: string } }>; cursor: string; hasMore: boolean };
    };
    expect(p1.result.events.map((e) => e.data.message)).toEqual(['first', 'second']);
    expect(p1.result.hasMore).toBe(true);

    // Poll again -> 1 event, hasMore: false, nextPollMs present
    const p2Res = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: p1.result.cursor,
      maxEvents: 2,
    });
    const p2 = (await p2Res.json()) as {
      result: { events: Array<{ data: { message: string } }>; hasMore: boolean; nextPollMs?: number };
    };
    expect(p2.result.events.map((e) => e.data.message)).toEqual(['third']);
    expect(p2.result.hasMore).toBe(false);
    expect(p2.result.nextPollMs).toBeGreaterThan(0);

    // Bad cursor -> -32602
    const badRes = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: 'not-a-valid-cursor',
    });
    const bad = (await badRes.json()) as { error: { code: number } };
    expect(bad.error.code).toBe(EVENTS_ERR.InvalidParams);

    // Wrong epoch cursor zzzz-1 -> truncated: true
    const wrongEpochRes = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: 'zzzz-1',
    });
    const wrongEpoch = (await wrongEpochRes.json()) as { result: { truncated: boolean } };
    expect(wrongEpoch.result.truncated).toBe(true);

    // Unknown event name -> -32023 with data.kind='event'
    const unkRes = await modernPost(srv.url, 'events/poll', {
      name: 'unknown.type',
      cursor: null,
    });
    const unk = (await unkRes.json()) as { error: { code: number; data: { kind: string } } };
    expect(unk.error.code).toBe(EVENTS_ERR.NotFound);
    expect(unk.error.data.kind).toBe('event');

    // Revoke poller -> next poll -32024, one after succeeds
    const state = await getState(srv.url);
    expect(state.pollers.length).toBeGreaterThanOrEqual(1);
    const pollerId = state.pollers[0].pollerId;
    const revRes = await fetch(`${srv.url}/api/pollers/${pollerId}/revoke`, { method: 'POST' });
    expect(revRes.status).toBe(200);

    const revPollRes = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: null,
    });
    const revPoll = (await revPollRes.json()) as { error: { code: number } };
    expect(revPoll.error.code).toBe(EVENTS_ERR.Forbidden);

    const afterRevRes = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: null,
    });
    const afterRev = (await afterRevRes.json()) as { result?: { resultType: string } };
    expect(afterRev.result?.resultType).toBe('complete');

    // pollEnabled: false -> -32026 with data: { feature: 'deliveryMode', value: 'poll' }
    await fetch(`${srv.url}/api/events/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pollEnabled: false }),
    });
    const disRes = await modernPost(srv.url, 'events/poll', {
      name: 'webcam.message',
      cursor: null,
    });
    const dis = (await disRes.json()) as {
      error: { code: number; data: { feature: string; value: string } };
    };
    expect(dis.error.code).toBe(EVENTS_ERR.Unsupported);
    expect(dis.error.data).toEqual({ feature: 'deliveryMode', value: 'poll' });
  });

  it('5. Push flow: SSE active, live event with snapshot ref, heartbeat, and /api/state view', async () => {
    srv = await startTestServer();
    const ac = new AbortController();

    const res = await modernPost(
      srv.url,
      'events/stream',
      { name: 'webcam.message', heartbeatMs: 1000 },
      { id: 'events-stream-1', signal: ac.signal },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const iter = parseSseJsonMessages(res);
    const active = await readNextMessage(iter);
    expect(active?.method).toBe(EVENTS_NOTIFICATIONS.active);
    const activeParams = active?.params as {
      heartbeatMs: number;
      _meta: Record<string, unknown>;
    };
    expect(activeParams.heartbeatMs).toBe(1000);
    expect(activeParams._meta[SUBSCRIPTION_ID_META_KEY]).toBe('events-stream-1');

    // Check /api/state lists the stream with client vitest 1 and era modern
    const state = await getState(srv.url);
    expect(state.push).toHaveLength(1);
    expect(state.push[0].client.name).toBe('vitest');
    expect(state.push[0].client.version).toBe('1');
    expect(state.push[0].client.era).toBe('modern');

    // Fire an event with snapshot
    const fireRes = await fetch(`${srv.url}/api/events/fire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'webcam.message',
        message: 'what am I holding?',
        snapshot: TINY_JPEG_DATA_URL,
      }),
    });
    expect(fireRes.status).toBe(200);

    const evt = await readNextMessage(iter);
    expect(evt?.method).toBe(EVENTS_NOTIFICATIONS.event);
    const evtParams = evt?.params as {
      eventId: string;
      name: string;
      timestamp: string;
      cursor: string;
      data: { snapshot: { tool: string } };
      _meta: Record<string, unknown>;
    };
    expect(evtParams.eventId).toMatch(/^evt_/);
    expect(evtParams.name).toBe('webcam.message');
    expect(Date.parse(evtParams.timestamp)).not.toBeNaN();
    expect(evtParams.cursor).toBeTruthy();
    expect(evtParams.data.snapshot.tool).toBe('get_event_snapshot');
    expect(evtParams._meta[SUBSCRIPTION_ID_META_KEY]).toBe('events-stream-1');

    // Heartbeat within ~1.5s
    const hb = await readNextMessage(iter, 2500);
    expect(hb?.method).toBe(EVENTS_NOTIFICATIONS.heartbeat);
    expect((hb?.params as { cursor: string }).cursor).toBeTruthy();

    ac.abort();
  });

  it('6. Push revoke: terminated (-32024) then final result, then stream ends', async () => {
    srv = await startTestServer();
    const res = await modernPost(
      srv.url,
      'events/stream',
      { name: 'webcam.message', heartbeatMs: 15_000 },
      { id: 'events-stream-1' },
    );
    const iter = parseSseJsonMessages(res);
    const active = await readNextMessage(iter);
    expect(active?.method).toBe(EVENTS_NOTIFICATIONS.active);

    const state = await getState(srv.url);
    const streamId = state.push[0].streamId;

    const revRes = await fetch(`${srv.url}/api/push/${streamId}/revoke`, { method: 'POST' });
    expect(revRes.status).toBe(200);

    const term = await readNextMessage(iter);
    expect(term?.method).toBe(EVENTS_NOTIFICATIONS.terminated);
    expect((term?.params as { error: { code: number } }).error.code).toBe(EVENTS_ERR.Forbidden);

    const finalMsg = await readNextMessage(iter);
    expect(finalMsg?.id).toBe('events-stream-1');
    expect((finalMsg?.result as { resultType: string; _meta: Record<string, unknown> }).resultType).toBe(
      'complete',
    );
    expect(
      (finalMsg?.result as { _meta: Record<string, unknown> })._meta[SUBSCRIPTION_ID_META_KEY],
    ).toBe('events-stream-1');

    const eof = await readNextMessage(iter);
    expect(eof).toBeNull();
  });

  it('7. Push drop: final result WITHOUT terminated', async () => {
    srv = await startTestServer();
    const res = await modernPost(
      srv.url,
      'events/stream',
      { name: 'webcam.message', heartbeatMs: 15_000 },
      { id: 'events-stream-drop' },
    );
    const iter = parseSseJsonMessages(res);
    await readNextMessage(iter); // active

    const state = await getState(srv.url);
    const streamId = state.push[0].streamId;

    const dropRes = await fetch(`${srv.url}/api/push/${streamId}/drop`, { method: 'POST' });
    expect(dropRes.status).toBe(200);

    const finalMsg = await readNextMessage(iter);
    expect(finalMsg?.id).toBe('events-stream-drop');
    expect(finalMsg?.method).toBeUndefined();
    expect((finalMsg?.result as { resultType: string }).resultType).toBe('complete');

    const eof = await readNextMessage(iter);
    expect(eof).toBeNull();
  });

  it('8. Abort: client disconnect removes stream from /api/state within 1s and logs stream.closed', async () => {
    srv = await startTestServer();
    const ac = new AbortController();
    const res = await modernPost(
      srv.url,
      'events/stream',
      { name: 'webcam.message', heartbeatMs: 15_000 },
      { id: 'events-stream-abort', signal: ac.signal },
    );
    const iter = parseSseJsonMessages(res);
    await readNextMessage(iter); // active

    expect((await getState(srv.url)).push).toHaveLength(1);
    ac.abort();

    const deadline = Date.now() + 1000;
    let state = await getState(srv.url);
    while (state.push.length > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
      state = await getState(srv.url);
    }
    expect(state.push).toHaveLength(0);
    expect(state.activity.some((a) => a.kind === 'stream.closed')).toBe(true);
  });

  it('9. Replay: opening a stream with an older cursor sends active then backlog events in order', async () => {
    srv = await startTestServer();
    const initialCursor = (await getState(srv.url)).headCursor;

    await fetch(`${srv.url}/api/events/fire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'webcam.message', message: 'r1' }),
    });
    await fetch(`${srv.url}/api/events/fire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'webcam.message', message: 'r2' }),
    });

    const ac = new AbortController();
    const res = await modernPost(
      srv.url,
      'events/stream',
      { name: 'webcam.message', cursor: initialCursor, heartbeatMs: 15_000 },
      { id: 'events-stream-replay', signal: ac.signal },
    );
    const iter = parseSseJsonMessages(res);

    const active = await readNextMessage(iter);
    expect(active?.method).toBe(EVENTS_NOTIFICATIONS.active);

    const e1 = await readNextMessage(iter);
    const e2 = await readNextMessage(iter);
    expect(e1?.method).toBe(EVENTS_NOTIFICATIONS.event);
    expect(e2?.method).toBe(EVENTS_NOTIFICATIONS.event);
    expect((e1?.params as { data: { message: string } }).data.message).toBe('r1');
    expect((e2?.params as { data: { message: string } }).data.message).toBe('r2');

    ac.abort();
  });

  it('10. Snapshot path: get_event_snapshot tool and webcam://events/{id}/snapshot resource', async () => {
    srv = await startTestServer();
    const fireRes = await fetch(`${srv.url}/api/events/fire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'webcam.snapshot',
        message: 'snap',
        snapshot: TINY_JPEG_DATA_URL,
      }),
    });
    const fired = (await fireRes.json()) as { eventId: string };

    // Tool call get_event_snapshot
    const toolRes = await modernPost(srv.url, 'tools/call', {
      name: 'get_event_snapshot',
      arguments: { eventId: fired.eventId },
    });
    const toolBody = (await toolRes.json()) as {
      result: { content: Array<{ type: string; mimeType?: string; data?: string }>; isError?: boolean };
    };
    expect(toolBody.result.isError).toBeFalsy();
    const img = toolBody.result.content.find((c) => c.type === 'image');
    expect(img?.mimeType).toBe('image/jpeg');
    expect(img?.data).toBeTruthy();

    // Resource read webcam://events/<id>/snapshot
    const resRead = await modernPost(srv.url, 'resources/read', {
      uri: `webcam://events/${fired.eventId}/snapshot`,
    });
    const resBody = (await resRead.json()) as {
      result: { contents: Array<{ blob?: string; mimeType?: string }> };
    };
    expect(resBody.result.contents[0].mimeType).toBe('image/jpeg');
    expect(resBody.result.contents[0].blob).toBeTruthy();

    // Unknown eventId -> isError
    const missingRes = await modernPost(srv.url, 'tools/call', {
      name: 'get_event_snapshot',
      arguments: { eventId: 'evt_missing_999' },
    });
    const missingBody = (await missingRes.json()) as { result: { isError?: boolean } };
    expect(missingBody.result.isError).toBe(true);
  });

  it('11. Capture bridge: browser tab SSE receives capture command and resolves capture tool; no tab -> isError', async () => {
    srv = await startTestServer();

    // Without tab -> isError containing ?user=t
    const noTabRes = await modernPost(
      srv.url,
      'tools/call',
      { name: 'capture', arguments: {} },
      { query: 'user=t' },
    );
    const noTabBody = (await noTabRes.json()) as {
      result: { isError?: boolean; content: Array<{ text?: string }> };
    };
    expect(noTabBody.result.isError).toBe(true);
    expect(noTabBody.result.content[0].text).toContain('?user=t');

    // Connect fake browser tab to /api/feed?user=t&tab=x
    const ac = new AbortController();
    const feedRes = await fetch(`${srv.url}/api/feed?user=t&tab=x`, { signal: ac.signal });
    expect(feedRes.status).toBe(200);
    const feedIter = parseSseJsonMessages(feedRes);

    // Wait for hello
    const hello = await readNextMessage(feedIter);
    expect(hello?.type).toBe('hello');

    // Trigger capture tool call in parallel
    const capturePromise = modernPost(
      srv.url,
      'tools/call',
      { name: 'capture', arguments: {} },
      { query: 'user=t' },
    );

    // Wait for capture command on feed
    let captureMsg: Record<string, unknown> | null = null;
    for (let i = 0; i < 10; i++) {
      const m = await readNextMessage(feedIter);
      if (m?.type === 'capture') {
        captureMsg = m;
        break;
      }
    }
    expect(captureMsg).not.toBeNull();
    const requestId = captureMsg?.requestId as string;

    // Tab responds with image
    const postRes = await fetch(`${srv.url}/api/capture/${requestId}?user=t`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: TINY_JPEG_DATA_URL }),
    });
    expect(postRes.status).toBe(200);

    const capRes = await capturePromise;
    const capBody = (await capRes.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; mimeType?: string }> };
    };
    expect(capBody.result.isError).toBeFalsy();
    expect(capBody.result.content.some((c) => c.type === 'image' && c.mimeType === 'image/jpeg')).toBe(true);

    ac.abort();
  });

  it('12. SDK client interop: auto and legacy modes via StreamableHTTPClientTransport', async () => {
    srv = await startTestServer();
    const fired = (await (
      await fetch(`${srv.url}/api/events/fire`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'webcam.message', message: 'sdk', snapshot: TINY_JPEG_DATA_URL }),
      })
    ).json()) as { eventId: string };

    for (const mode of ['auto', 'legacy'] as const) {
      const client = new Client(
        { name: `sdk-${mode}`, version: '1.0.0' },
        { versionNegotiation: { mode } },
      );
      const transport = new StreamableHTTPClientTransport(new URL(`${srv.url}/mcp`));
      await client.connect(transport);

      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toContain('get_event_snapshot');

      const snap = await client.callTool({
        name: 'get_event_snapshot',
        arguments: { eventId: fired.eventId },
      });
      expect(snap.isError).toBeFalsy();

      const poll = await client.request(
        {
          method: 'events/poll',
          params: { name: 'webcam.message', cursor: null },
        },
        z.looseObject({
          cursor: z.string().nullable(),
          events: z.array(z.unknown()),
        }),
      );
      expect(poll.cursor).toBeTruthy();

      await client.close();
    }
  });

  it('13. stdio: serveStdio + TapTransport handles initialize, events/stream, notifications/cancelled, and caller row', async () => {
    srv = await startTestServer();
    const factory = createServerFactory({ rooms: srv.rooms, config: srv.config });
    const [clientTransport, rawServerTransport] = InMemoryTransport.createLinkedPair();
    const room = srv.rooms.get(srv.config.stdioUser);
    const tapped = new TapTransport(rawServerTransport, {
      observe(direction, message) {
        room.activity.observeStdio(direction, message, srv!.config.stdioUser);
      },
    });

    const received: JSONRPCMessage[] = [];
    clientTransport.onmessage = (m) => {
      received.push(m);
    };

    const handle = await serveStdio(factory, { transport: tapped });
    await clientTransport.start();

    async function waitMsg(pred: (m: JSONRPCMessage) => boolean): Promise<JSONRPCMessage> {
      const start = Date.now();
      while (Date.now() - start < 2000) {
        const hit = received.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for stdio message. Received: ${JSON.stringify(received)}`);
    }

    await clientTransport.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'stdio-client', version: '1.0' },
      },
    });
    await waitMsg((m) => 'id' in m && m.id === 1);
    await clientTransport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    await clientTransport.send({
      jsonrpc: '2.0',
      id: 'stdio-stream-1',
      method: 'events/stream',
      params: { name: 'webcam.message', heartbeatMs: 1000 },
    });
    await waitMsg((m) => 'method' in m && m.method === EVENTS_NOTIFICATIONS.active);
    expect(room.events.views().push).toHaveLength(1);

    await clientTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'stdio-stream-1', reason: 'done' },
    });

    await new Promise((r) => setTimeout(r, 60));
    expect(room.events.views().push).toHaveLength(0);
    expect(received.some((m) => 'id' in m && m.id === 'stdio-stream-1')).toBe(false);
    expect(room.activity.views().callers.some((c) => c.client.transport === 'stdio')).toBe(true);

    await handle.close();
  });

  it('14. Mcp-Name header: mismatch returns 400 / -32020; missing header is served', async () => {
    srv = await startTestServer();

    const mismatchRes = await modernPost(
      srv.url,
      'events/poll',
      { name: 'webcam.message', cursor: null },
      { mcpName: 'other' },
    );
    expect(mismatchRes.status).toBe(400);
    const mismatchBody = (await mismatchRes.json()) as { error: { code: number } };
    expect(mismatchBody.error.code).toBe(EVENTS_ERR.HeaderMismatch);

    const missingRes = await modernPost(
      srv.url,
      'events/poll',
      { name: 'webcam.message', cursor: null },
      { omitMcpName: true },
    );
    expect(missingRes.status).toBe(200);
    const missingBody = (await missingRes.json()) as { result: { resultType: string } };
    expect(missingBody.result.resultType).toBe('complete');
  });
});
