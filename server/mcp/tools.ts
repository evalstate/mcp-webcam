import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { AppConfig } from '../config.js';
import type { Room } from '../contracts.js';

const CAPTURE_TIMEOUT_MS = 15_000;
const SCREENSHOT_TIMEOUT_MS = 120_000;

function buildRoomUrl(config: AppConfig, user: string): string {
  if (config.mcpHostConfigured || user !== 'default') {
    return `${config.mcpHost}/?user=${encodeURIComponent(user)}`;
  }
  return config.mcpHost;
}

function clientLabel(mcp: McpServer, room: Room, ctx: ServerContext): string {
  const client = room.activity.identityForRequest(ctx, mcp.server.getClientVersion());
  if (client.name) {
    return client.version ? `${client.name} ${client.version}` : client.name;
  }
  return 'MCP client';
}

export function registerWebcamTools(mcp: McpServer, room: Room, config: AppConfig): void {
  mcp.registerTool(
    'capture',
    {
      title: 'Take a picture from the webcam',
      description:
        'Captures the current image from the connected webcam (returns the frozen frame if the camera is frozen).',
      inputSchema: {},
      annotations: {
        title: 'Take a picture from the webcam',
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (_args, ctx) => {
      if (!room.camera.hasCamera()) {
        const url = buildRoomUrl(config, room.user);
        room.activity.log('capture.error', 'capture failed: no camera tab connected');
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: `No webcam connected. Open ${url} and enable the camera.`,
            },
          ],
        };
      }

      try {
        const reason = `Captured for ${clientLabel(mcp, room, ctx)} · tools/call capture`;
        const result = await room.camera.requestCapture('webcam', reason, CAPTURE_TIMEOUT_MS);
        room.activity.log('capture', 'Captured webcam frame', {
          detail: { kind: 'webcam', mimeType: result.mimeType },
        });
        return {
          content: [
            { type: 'text' as const, text: 'Captured image from webcam.' },
            { type: 'image' as const, data: result.base64, mimeType: result.mimeType },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        room.activity.log('capture.error', `capture failed: ${message}`);
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Failed to capture webcam image: ${message}` }],
        };
      }
    },
  );

  mcp.registerTool(
    'screenshot',
    {
      title: 'Take a screenshot',
      description:
        'Prompts the user in the browser to capture a screenshot of a window or screen and returns the image.',
      inputSchema: {},
      annotations: {
        title: 'Take a screenshot',
        readOnlyHint: true,
        openWorldHint: true,
      },
    },
    async (_args, ctx) => {
      if (!room.camera.hasCamera()) {
        const url = buildRoomUrl(config, room.user);
        room.activity.log('capture.error', 'screenshot failed: no camera tab connected');
        return {
          isError: true,
          content: [
            {
              type: 'text' as const,
              text: `No browser tab connected. Open ${url} to enable screenshot capture.`,
            },
          ],
        };
      }

      try {
        const reason = `Captured for ${clientLabel(mcp, room, ctx)} · tools/call screenshot`;
        const result = await room.camera.requestCapture('screen', reason, SCREENSHOT_TIMEOUT_MS);
        room.activity.log('capture', 'Captured screenshot', {
          detail: { kind: 'screen', mimeType: result.mimeType },
        });
        return {
          content: [
            { type: 'text' as const, text: 'Captured screenshot.' },
            { type: 'image' as const, data: result.base64, mimeType: result.mimeType },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        room.activity.log('capture.error', `screenshot failed: ${message}`);
        return {
          isError: true,
          content: [{ type: 'text' as const, text: `Failed to capture screenshot: ${message}` }],
        };
      }
    },
  );

  mcp.registerTool(
    'get_event_snapshot',
    {
      title: 'Get snapshot attached to an event',
      description:
        'Returns the camera snapshot image attached to a webcam.message or webcam.snapshot event by eventId.',
      inputSchema: {
        eventId: z.string().min(1).describe('The eventId referencing the attached snapshot'),
      },
      annotations: {
        title: 'Get snapshot attached to an event',
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventId }) => {
      const snap = room.events.getSnapshot(eventId);
      if (!snap) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Snapshot expired or not attached; call `capture` for a live frame.',
            },
          ],
        };
      }
      return {
        content: [
          {
            type: 'image',
            data: snap.bytes.toString('base64'),
            mimeType: snap.mimeType,
          },
        ],
      };
    },
  );
}
