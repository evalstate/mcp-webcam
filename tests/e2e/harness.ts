import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { resolveConfig, type AppConfig } from '../../server/config.js';
import { EVENTS_EXTENSION_ID } from '../../server/events/protocol.js';
import { createApp } from '../../server/http/app.js';
import { createRoomRegistry, type RoomRegistryController } from '../../server/state/rooms.js';

export interface TestServer {
  url: string;
  rooms: RoomRegistryController;
  config: AppConfig;
  close(): Promise<void>;
}

export async function startTestServer(configOverrides: Partial<AppConfig> = {}): Promise<TestServer> {
  const baseConfig = resolveConfig(['--http', '--host', '127.0.0.1'], {}, true);
  const config: AppConfig = {
    ...baseConfig,
    ...configOverrides,
  };
  const rooms = createRoomRegistry({ throttleMs: 20 });
  const app = createApp({ rooms, config });

  let server!: ServerType;
  const port = await new Promise<number>((resolve, reject) => {
    server = serve(
      {
        fetch: app.fetch,
        port: 0,
        hostname: '127.0.0.1',
      },
      (info: AddressInfo) => {
        resolve(info.port);
      },
    );
    server.on('error', reject);
  });

  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    rooms,
    config,
    async close() {
      rooms.dispose();
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

export interface ModernPostOptions {
  id?: string | number;
  headers?: Record<string, string>;
  query?: string;
  signal?: AbortSignal;
  omitMcpName?: boolean;
  mcpName?: string;
}

export async function modernPost(
  baseUrl: string,
  method: string,
  params?: Record<string, unknown>,
  opts: ModernPostOptions = {},
): Promise<Response> {
  const id = opts.id ?? 1;
  const envelopeMeta = {
    [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
    [CLIENT_INFO_META_KEY]: { name: 'vitest', version: '1' },
    [CLIENT_CAPABILITIES_META_KEY]: { extensions: { [EVENTS_EXTENSION_ID]: {} } },
  };

  const mergedParams =
    params !== undefined
      ? { ...params, _meta: { ...envelopeMeta, ...((params._meta as Record<string, unknown>) ?? {}) } }
      : { _meta: envelopeMeta };

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
    ...opts.headers,
  };

  if (!opts.omitMcpName) {
    if (opts.mcpName !== undefined) {
      headers['mcp-name'] = opts.mcpName;
    } else if (
      (method === 'tools/call' || method === 'events/poll' || method === 'events/stream') &&
      typeof params?.name === 'string'
    ) {
      headers['mcp-name'] = params.name;
    } else if (method === 'resources/read' && typeof params?.uri === 'string') {
      headers['mcp-name'] = params.uri;
    }
  }

  const target = `${baseUrl}/mcp${opts.query ? `?${opts.query}` : ''}`;
  return fetch(target, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: mergedParams,
    }),
    signal: opts.signal,
  });
}

export async function legacyPost(
  baseUrl: string,
  body: Record<string, unknown>,
  opts: { headers?: Record<string, string>; query?: string } = {},
): Promise<Response> {
  const target = `${baseUrl}/mcp${opts.query ? `?${opts.query}` : ''}`;
  return fetch(target, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...opts.headers,
    },
    body: JSON.stringify(body),
  });
}

export async function* parseSseJsonMessages(
  res: Response,
): AsyncGenerator<Record<string, unknown>, void, void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      // Split on double newline (LF or CRLF)
      let sepIdx: number;
      while ((sepIdx = buf.search(/\r?\n\r?\n/)) !== -1) {
        const block = buf.slice(0, sepIdx);
        const matchLen = buf.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2;
        buf = buf.slice(sepIdx + matchLen);

        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length > 0) {
          const payload = dataLines.join('\n').trim();
          if (payload) {
            yield JSON.parse(payload) as Record<string, unknown>;
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function readNextMessage(
  iter: AsyncGenerator<Record<string, unknown>, void, void>,
  timeoutMs = 3000,
): Promise<Record<string, unknown> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      iter.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE frame`)), timeoutMs);
      }),
    ]);
    return res.done ? null : res.value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const TINY_JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
]).toString('base64')}`;
