import { describe, expect, it } from 'vitest';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  type ServerContext,
} from '@modelcontextprotocol/server';
import { EVENTS_EXTENSION_ID } from '../../server/events/protocol.js';
import { setRequestRemoteAddress } from '../../server/mcp/identity.js';
import { LegacyFingerprintCache, createActivityTracker } from '../../server/state/activity.js';

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request('http://localhost:3333/mcp', {
    method: 'POST',
    headers,
  });
}

describe('state/activity LegacyFingerprintCache', () => {
  it('stores and expires entries after TTL', () => {
    let nowMs = 1_000_000;
    const cache = new LegacyFingerprintCache({ ttlMs: 10_000, now: () => nowMs });
    cache.remember('alice', 'MyClient/1.0', '127.0.0.1', {
      clientInfo: { name: 'legacy-app', version: '2.0' },
      protocolVersion: '2025-11-25',
      eventsCapable: true,
    });

    expect(cache.lookup('alice', 'MyClient/1.0', '127.0.0.1')?.clientInfo.name).toBe('legacy-app');
    nowMs += 10_001;
    expect(cache.lookup('alice', 'MyClient/1.0', '127.0.0.1')).toBeUndefined();
  });
});

describe('state/activity createActivityTracker', () => {
  it('tracks modern envelope HTTP callers and response types', () => {
    let nowMs = 1_700_000_000_000;
    const tracker = createActivityTracker({ user: 'default', now: () => nowMs });

    const req = makeRequest({
      'mcp-protocol-version': '2026-07-28',
      'user-agent': 'fast-agent/0.5',
    });
    const msg = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'capture',
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
          [CLIENT_INFO_META_KEY]: { name: 'fast-agent-mcp', version: '0.5.0' },
          [CLIENT_CAPABILITIES_META_KEY]: { extensions: { [EVENTS_EXTENSION_ID]: {} } },
        },
      },
    };

    tracker.observeHttp({ message: msg, legacy: false, req, remote: '127.0.0.1' });
    tracker.observeHttpResponse(msg, 200, 'application/json');

    const { callers, activity } = tracker.views();
    expect(callers).toHaveLength(1);
    expect(callers[0].client).toMatchObject({
      name: 'fast-agent-mcp',
      version: '0.5.0',
      source: 'envelope',
      era: 'modern',
      protocolVersion: '2026-07-28',
      eventsCapable: true,
    });
    expect(callers[0].lastMethod).toBe('tools/call');
    expect(callers[0].lastDetail).toBe('capture');
    expect(callers[0].lastResponse).toBe('json');
    expect(callers[0].status).toBe('active');
    expect(activity[0].kind).toBe('call');

    // Status transitions: active -> idle -> stale
    nowMs += 90_000;
    expect(tracker.views().callers[0].status).toBe('idle');
    nowMs += 5 * 60 * 1000;
    expect(tracker.views().callers[0].status).toBe('stale');
  });

  it('infers legacy client identity after initialize via fingerprint cache', () => {
    const tracker = createActivityTracker({ user: 'default' });
    const req = makeRequest({ 'user-agent': 'LegacyAgent/1.2' });

    tracker.observeHttp({
      message: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'claude-code', version: '1.0' },
          capabilities: {},
        },
      },
      legacy: true,
      req,
      remote: '127.0.0.1',
    });

    // Next stateless request has no clientInfo
    tracker.observeHttp({
      message: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      },
      legacy: true,
      req,
      remote: '127.0.0.1',
    });

    const { callers } = tracker.views();
    expect(callers).toHaveLength(1);
    expect(callers[0].client.name).toBe('claude-code');
    expect(callers[0].client.source).toBe('inferred');
    expect(callers[0].client.era).toBe('legacy');
    expect(callers[0].requests).toBe(2);
  });

  it('tracks stdio caller and supports markStdioClosed', () => {
    const tracker = createActivityTracker({ user: 'default' });
    tracker.observeStdio(
      'in',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'claude-desktop', version: '0.9' },
          capabilities: {},
        },
      },
      'default',
    );
    expect(tracker.views().callers[0].client.transport).toBe('stdio');
    expect(tracker.views().callers[0].client.key).toBe('stdio');
    expect(tracker.views().callers[0].open).toBe(true);

    tracker.markStdioClosed();
    expect(tracker.views().callers[0].open).toBe(false);
  });

  it('resolves identityForRequest with proper precedence', () => {
    const tracker = createActivityTracker({ user: 'default' });
    const ctx = {
      mcpReq: {
        id: 1,
        method: 'events/poll',
        envelope: {
          [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
          [CLIENT_INFO_META_KEY]: { name: 'env-client', version: '3.0' },
        },
      },
      http: {
        req: makeRequest({ 'user-agent': 'fallback/1.0' }),
      },
    } as unknown as ServerContext;

    const id = tracker.identityForRequest(ctx, { name: 'server-ver', version: '1.0' });
    expect(id.source).toBe('envelope');
    expect(id.name).toBe('env-client');
    expect(id.era).toBe('modern');
  });

  it('coalesces consecutive empty polls and enforces <= 100 ring buffer + clear()', () => {
    const tracker = createActivityTracker({ user: 'default', maxActivity: 100 });

    tracker.log('poll', 'Polled webcam.message (0 events)', {
      client: 'vitest 1',
      detail: { eventName: 'webcam.message', delivered: 0 },
    });
    tracker.log('poll', 'Polled webcam.message (0 events)', {
      client: 'vitest 1',
      detail: { eventName: 'webcam.message', delivered: 0 },
    });
    tracker.log('poll', 'Polled webcam.message (0 events)', {
      client: 'vitest 1',
      detail: { eventName: 'webcam.message', delivered: 0 },
    });

    expect(tracker.views().activity).toHaveLength(1);
    expect(tracker.views().activity[0].count).toBe(3);

    // Non-empty poll is NOT coalesced
    tracker.log('poll', 'Polled webcam.message (1 event)', {
      client: 'vitest 1',
      detail: { eventName: 'webcam.message', delivered: 1 },
    });
    expect(tracker.views().activity).toHaveLength(2);

    // Ring buffer cap at 100
    for (let i = 0; i < 120; i++) {
      tracker.log('call', `call-${i}`);
    }
    expect(tracker.views().activity).toHaveLength(100);
    expect(tracker.views().activity[0].summary).toBe('call-119');

    tracker.clear();
    expect(tracker.views().activity).toHaveLength(0);
  });

  it('attributes observeHttpResponse by Request WeakMap and resolves legacy fingerprints via remote address', () => {
    const tracker = createActivityTracker({ user: 'default' });
    const reqA = makeRequest({ 'user-agent': 'ClientA/1.0' });
    const reqB = makeRequest({ 'user-agent': 'ClientB/1.0' });
    setRequestRemoteAddress(reqA, '10.0.0.1');
    setRequestRemoteAddress(reqB, '10.0.0.2');

    // Both clients send JSON-RPC id: 1
    const initA = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', clientInfo: { name: 'alpha', version: '1.0' }, capabilities: {} },
    };
    const callB = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    };

    tracker.observeHttp({ message: initA, legacy: true, req: reqA, remote: '10.0.0.1' });
    tracker.observeHttp({ message: callB, legacy: true, req: reqB, remote: '10.0.0.2' });

    tracker.observeHttpResponse(initA, 200, 'application/json', reqA);
    tracker.observeHttpResponse(callB, 500, 'application/json', reqB);

    const callers = tracker.views().callers;
    const alpha = callers.find((c) => c.client.name === 'alpha');
    const beta = callers.find((c) => c.client.name === 'ClientB');
    expect(alpha?.lastResponse).toBe('json');
    expect(beta?.lastResponse).toBe('error');

    // Subsequent legacy poll from reqA's remote + UA resolves inferred identity in identityForRequest
    const pollReqA = makeRequest({ 'user-agent': 'ClientA/1.0' });
    setRequestRemoteAddress(pollReqA, '10.0.0.1');
    const ctx = {
      mcpReq: { id: 2, method: 'events/poll' },
      http: { req: pollReqA },
    } as unknown as ServerContext;

    const id = tracker.identityForRequest(ctx);
    expect(id.source).toBe('inferred');
    expect(id.name).toBe('alpha');
    expect(id.remoteAddress).toBe('10.0.0.1');
  });
});
