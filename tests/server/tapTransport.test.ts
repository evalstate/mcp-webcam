import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { TapTransport } from '../../server/stdio/tapTransport.js';

describe('TapTransport', () => {
  it('observes inbound and outbound messages and tracks open state', async () => {
    const [clientTransport, serverInner] = InMemoryTransport.createLinkedPair();
    const observed: Array<{ direction: 'in' | 'out'; message: JSONRPCMessage }> = [];
    let closedCount = 0;

    const tap = new TapTransport(serverInner, {
      observe(direction, message) {
        observed.push({ direction, message });
      },
      onClose() {
        closedCount += 1;
      },
    });

    const receivedAtServer: JSONRPCMessage[] = [];
    tap.onmessage = (msg) => receivedAtServer.push(msg);

    const receivedAtClient: JSONRPCMessage[] = [];
    clientTransport.onmessage = (msg) => receivedAtClient.push(msg);

    await tap.start();
    await clientTransport.start();
    expect(tap.open).toBe(true);

    const req: JSONRPCMessage = { jsonrpc: '2.0', id: 1, method: 'ping' };
    await clientTransport.send(req);
    expect(receivedAtServer).toEqual([req]);

    const res: JSONRPCMessage = { jsonrpc: '2.0', id: 1, result: {} };
    await tap.send(res);
    expect(receivedAtClient).toEqual([res]);

    expect(observed).toEqual([
      { direction: 'in', message: req },
      { direction: 'out', message: res },
    ]);

    await tap.close();
    expect(tap.open).toBe(false);
    expect(closedCount).toBe(1);
  });
});
