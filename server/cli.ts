#!/usr/bin/env node
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { formatHelp, resolveConfig } from './config.js';
import { createApp } from './http/app.js';
import { logger, setLogLevel } from './logger.js';
import { createServerFactory } from './mcp/buildServer.js';
import { PKG_VERSION } from './paths.js';
import { createRoomRegistry } from './state/rooms.js';
import { TapTransport } from './stdio/tapTransport.js';

async function startHttpServer(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  host: string,
  port: number,
): Promise<Server> {
  return new Promise<Server>((resolve, reject) => {
    const server = serve({
      fetch: fetchHandler,
      hostname: host,
      port,
    }) as Server;

    // Prevent Node's default 300s requestTimeout from cutting long-lived SSE streams
    server.requestTimeout = 0;

    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

async function main(): Promise<void> {
  let config;
  try {
    config = resolveConfig(process.argv.slice(2), process.env, Boolean(process.stdin.isTTY));
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.stderr.write(`${formatHelp(PKG_VERSION)}\n`);
    process.exit(1);
  }

  if (config.help) {
    process.stderr.write(`${formatHelp(PKG_VERSION)}\n`);
    process.exit(0);
  }

  if (config.version) {
    process.stdout.write(`${PKG_VERSION}\n`);
    process.exit(0);
  }

  if (config.logLevel) {
    setLogLevel(config.logLevel);
  }

  if (config.deprecatedStreamingFlag) {
    logger.warn('Flag -s/--streaming is deprecated; use --http instead.');
  }

  const rooms = createRoomRegistry();
  const serverFactory = createServerFactory({ rooms, config, version: PKG_VERSION });
  const app = createApp({ rooms, config, version: PKG_VERSION, serverFactory });

  let httpServer: Server | null = null;
  try {
    httpServer = await startHttpServer(app.fetch, config.host, config.port);
    logger.info(
      `mcp-webcam v${PKG_VERSION} listening on http://${config.host}:${config.port} (mode: ${config.mode})`,
    );
    logger.info(`Web UI: ${config.mcpHost}`);
    logger.info(`MCP HTTP endpoint: ${config.mcpHost}/mcp`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (config.mode === 'stdio' && code === 'EADDRINUSE') {
      logger.warn(
        `Port ${config.port} is already in use; web UI unavailable on port ${config.port}. Continuing in stdio mode.`,
      );
    } else {
      logger.error('Failed to start HTTP server', err);
      rooms.dispose();
      process.exit(1);
    }
  }

  let stdioHandle: { close(): Promise<void> } | null = null;
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down...`);
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 2000);
    forceTimer.unref();

    try {
      if (stdioHandle) {
        await stdioHandle.close().catch(() => {});
      }
      await app.close().catch(() => {});
      if (httpServer) {
        const srv = httpServer;
        await new Promise<void>((resolve) => {
          srv.close(() => resolve());
          srv.closeAllConnections();
        });
      }
    } finally {
      rooms.dispose();
      process.exit(0);
    }
  };

  if (config.mode === 'stdio') {
    const room = rooms.get(config.stdioUser);
    const transport = new TapTransport(new StdioServerTransport(), {
      observe(direction, message) {
        room.activity.observeStdio(direction, message, config.stdioUser);
      },
      onClose() {
        room.activity.markStdioClosed?.();
        void shutdown('stdin closed');
      },
    });
    stdioHandle = serveStdio(serverFactory, {
      transport,
      onerror(err) {
        logger.error('MCP stdio error', err);
      },
    });
    logger.info(`MCP stdio transport active (room: ${config.stdioUser})`);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
