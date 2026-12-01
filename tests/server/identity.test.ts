import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { EVENTS_EXTENSION_ID } from '../../server/events/protocol.js';
import { LegacyFingerprintCache, resolveIdentity } from '../../server/mcp/identity.js';

describe('resolveIdentity', () => {
  it('extracts modern identity from envelope metadata with highest precedence', () => {
    const id = resolveIdentity({
      envelopeMeta: {
        [CLIENT_INFO_META_KEY]: { name: 'fast-agent-mcp', version: '0.5.0', title: 'Fast Agent' },
        [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
        [CLIENT_CAPABILITIES_META_KEY]: {
          extensions: { [EVENTS_EXTENSION_ID]: {} },
        },
      },
      userAgent: 'python-httpx/0.28.1',
      remoteAddress: '127.0.0.1',
      transport: 'http',
    });

    expect(id.name).toBe('fast-agent-mcp');
    expect(id.version).toBe('0.5.0');
    expect(id.title).toBe('Fast Agent');
    expect(id.source).toBe('envelope');
    expect(id.era).toBe('modern');
    expect(id.protocolVersion).toBe('2026-07-28');
    expect(id.eventsCapable).toBe(true);
    expect(id.key).toBe('fast-agent-mcp@0.5.0|python-httpx/0.28.1|127.0.0.1');
  });

  it('falls back through initialize, inferred, user-agent, and unknown', () => {
    const fromInit = resolveIdentity({
      initializeParams: {
        clientInfo: { name: 'claude-desktop', version: '1.2.0' },
        protocolVersion: '2025-11-25',
      },
      transport: 'http',
    });
    expect(fromInit.source).toBe('initialize');
    expect(fromInit.era).toBe('legacy');
    expect(fromInit.protocolVersion).toBe('2025-11-25');

    const fromInferred = resolveIdentity({
      inferred: {
        clientInfo: { name: 'legacy-client', version: '2.0' },
        protocolVersion: '2025-11-25',
      },
      userAgent: 'curl/8.5.0',
      transport: 'http',
    });
    expect(fromInferred.source).toBe('inferred');
    expect(fromInferred.name).toBe('legacy-client');

    const fromUa = resolveIdentity({
      userAgent: 'curl/8.5.0 extra',
      transport: 'http',
    });
    expect(fromUa.source).toBe('user-agent');
    expect(fromUa.name).toBe('curl');
    expect(fromUa.version).toBe('8.5.0');

    const unknown = resolveIdentity({ transport: 'http' });
    expect(unknown.source).toBe('unknown');
    expect(unknown.era).toBe('legacy');
  });

  it('uses session source and key "stdio" for stdio transport', () => {
    const id = resolveIdentity({
      serverClientVersion: { name: 'claude-desktop', version: '1.0' },
      transport: 'stdio',
    });
    expect(id.key).toBe('stdio');
    expect(id.source).toBe('session');
    expect(id.transport).toBe('stdio');
  });
});

describe('LegacyFingerprintCache', () => {
  it('stores, retrieves, expires, and prunes fingerprints', () => {
    const cache = new LegacyFingerprintCache(1000);
    cache.record('alice', 'ua/1', '127.0.0.1', {
      clientInfo: { name: 'client-a', version: '1.0' },
      protocolVersion: '2025-11-25',
    }, 100);

    expect(cache.size).toBe(1);
    expect(cache.lookup('alice', 'ua/1', '127.0.0.1', 500)?.clientInfo?.name).toBe('client-a');
    expect(cache.lookup('bob', 'ua/1', '127.0.0.1', 500)).toBeUndefined();
    expect(cache.lookup('alice', 'ua/1', '127.0.0.1', 1100)).toBeUndefined();
    expect(cache.size).toBe(0);

    cache.record('alice', 'ua/1', '127.0.0.1', { clientInfo: { name: 'x', version: '1' } }, 2000);
    expect(cache.prune(3500)).toBe(1);
    expect(cache.size).toBe(0);
  });
});
