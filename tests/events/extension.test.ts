import { describe, expect, it } from 'vitest';
import { InMemoryTransport, McpServer, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { createEventRoom } from '../../server/events/hub.js';
import { createEventsExtension } from '../../server/events/extension.js';
import { installServerExtension } from '../../server/events/extension-shim.js';
import {
  EVENTS_EXTENSION_ID,
  EVENTS_NOTIFICATIONS,
  SUBSCRIPTION_ID_META_KEY,
} from '../../server/events/protocol.js';
import { createActivityTracker } from '../../server/state/activity.js';

async function setupInMemoryMcp() {
  const activity = createActivityTracker({ user: 'default' });
  const events = createEventRoom({ user: 'default', epoch: 'ext1', activity });
  const mcp = new McpServer(
    { name: 'mcp-webcam-test', version: '0.3.0' },
    { capabilities: { tools: {}, resources: {} } },
  );
  installServerExtension(mcp, createEventsExtension({ room: { events, activity }, transport: 'stdio' }));

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const received: JSONRPCMessage[] = [];
  clientTransport.onmessage = (msg) => {
    received.push(msg);
  };

  await mcp.connect(serverTransport);
  await clientTransport.start();

  async function waitForMessage(pred: (m: JSONRPCMessage) => boolean, timeoutMs = 2000): Promise<JSONRPCMessage> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = received.find(pred);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for message. Received: ${JSON.stringify(received)}`);
  }

  return { mcp, events, activity, clientTransport, serverTransport, received, waitForMessage };
}

describe('events/extension + extension-shim on real McpServer', () => {
  it('advertises io.modelcontextprotocol/events capability and handles events/list with absent params', async () => {
    const { clientTransport, waitForMessage, mcp } = await setupInMemoryMcp();

    await clientTransport.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: { extensions: { [EVENTS_EXTENSION_ID]: {} } },
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });
    const initRes = (await waitForMessage((m) => 'id' in m && m.id === 1)) as {
      result: { capabilities: { extensions?: Record<string, unknown> } };
    };
    expect(initRes.result.capabilities.extensions?.[EVENTS_EXTENSION_ID]).toEqual({});

    await clientTransport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // events/list with ABSENT params
    await clientTransport.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'events/list',
    });
    const listRes = (await waitForMessage((m) => 'id' in m && m.id === 2)) as {
      result: { resultType: string; events: Array<{ name: string; delivery: string[] }> };
    };
    expect(listRes.result.resultType).toBe('complete');
    expect(listRes.result.events.map((e) => e.name)).toEqual(['webcam.message', 'webcam.snapshot']);
    expect(listRes.result.events[0].delivery).toEqual(['poll', 'push']);

    await mcp.close();
  });

  it('handles events/poll and events/stream + notifications/cancelled over InMemoryTransport', async () => {
    const { clientTransport, events, received, waitForMessage, mcp } = await setupInMemoryMcp();

    await clientTransport.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    });
    await waitForMessage((m) => 'id' in m && m.id === 1);
    await clientTransport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // Poll bootstrap
    await clientTransport.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'events/poll',
      params: { name: 'webcam.message', cursor: null },
    });
    const pollRes = (await waitForMessage((m) => 'id' in m && m.id === 2)) as {
      result: { cursor: string; events: unknown[] };
    };
    expect(pollRes.result.cursor).toBe('ext1-0');
    expect(pollRes.result.events).toEqual([]);

    // Open stream with string id
    await clientTransport.send({
      jsonrpc: '2.0',
      id: 'events-stream-1',
      method: 'events/stream',
      params: { name: 'webcam.message', heartbeatMs: 1000 },
    });

    const active = (await waitForMessage(
      (m) => 'method' in m && m.method === EVENTS_NOTIFICATIONS.active,
    )) as { params: { cursor: string; heartbeatMs: number; _meta: Record<string, unknown> } };
    expect(active.params.heartbeatMs).toBe(1000);
    expect(active.params._meta[SUBSCRIPTION_ID_META_KEY]).toBe('events-stream-1');

    // Fire an event and verify push notification
    events.fire({ name: 'webcam.message', message: 'hello stream' });
    const evt = (await waitForMessage(
      (m) => 'method' in m && m.method === EVENTS_NOTIFICATIONS.event,
    )) as { params: { name: string; data: { message: string }; cursor: string; _meta: Record<string, unknown> } };
    expect(evt.params.name).toBe('webcam.message');
    expect(evt.params.data.message).toBe('hello stream');
    expect(evt.params.cursor).toBe('ext1-1');
    expect(evt.params._meta[SUBSCRIPTION_ID_META_KEY]).toBe('events-stream-1');

    // Cancel stream via notifications/cancelled -> stream removed, no result frame sent
    await clientTransport.send({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'events-stream-1', reason: 'client closing' },
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(events.views().push).toHaveLength(0);
    expect(received.some((m) => 'id' in m && m.id === 'events-stream-1')).toBe(false);

    await mcp.close();
  });
});
