import { ProtocolError, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import type { AppConfig } from '../config.js';
import type { Room } from '../contracts.js';
import { EVENTS_ERR } from '../events/protocol.js';

const CAPTURE_TIMEOUT_MS = 15_000;

export function registerWebcamResources(mcp: McpServer, room: Room, config: AppConfig): void {
  mcp.registerResource(
    'current-webcam-image',
    'webcam://current',
    {
      title: 'Current Webcam Image',
      description: 'Live or frozen image from the connected webcam',
      mimeType: 'image/jpeg',
    },
    async (uri, ctx) => {
      if (!room.camera.hasCamera()) {
        const url = config.mcpHostConfigured || room.user !== 'default'
          ? `${config.mcpHost}/?user=${encodeURIComponent(room.user)}`
          : config.mcpHost;
        throw new Error(`No webcam connected. Open ${url} and enable the camera.`);
      }
      const client = room.activity.identityForRequest(ctx, mcp.server.getClientVersion());
      const label = client.name ? (client.version ? `${client.name} ${client.version}` : client.name) : 'MCP client';
      const reason = `Captured for ${label} · resources/read webcam://current`;
      const result = await room.camera.requestCapture('webcam', reason, CAPTURE_TIMEOUT_MS);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: result.mimeType,
            blob: result.base64,
          },
        ],
      };
    },
  );

  mcp.registerResource(
    'event-snapshot',
    new ResourceTemplate('webcam://events/{eventId}/snapshot', { list: undefined }),
    {
      title: 'Event Snapshot',
      description: 'Camera snapshot attached to a webcam event',
      mimeType: 'image/jpeg',
    },
    async (uri, variables) => {
      const rawId = variables.eventId;
      const eventId = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!eventId) {
        throw new ProtocolError(EVENTS_ERR.InvalidParams, 'Missing eventId');
      }
      const snap = room.events.getSnapshot(eventId);
      if (!snap) {
        throw new ProtocolError(
          EVENTS_ERR.NotFound,
          'Snapshot expired or not attached; call `capture` for a live frame.',
        );
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: snap.mimeType,
            blob: snap.bytes.toString('base64'),
          },
        ],
      };
    },
  );
}
