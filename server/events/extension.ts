import type { McpTransportKind } from '../../shared/api-types.js';
import type { Room } from '../contracts.js';
import type { ServerExtensionLike } from './extension-shim.js';
import {
  EVENTS_EXTENSION_ID,
  EVENTS_METHODS,
  ListParamsSchema,
  PollParamsSchema,
  StreamParamsSchema,
  type ListEventsResult,
} from './protocol.js';

export interface EventsExtensionDeps {
  room: Pick<Room, 'events' | 'activity'>;
  transport?: McpTransportKind;
}

export function createEventsExtension(deps: EventsExtensionDeps): ServerExtensionLike {
  return {
    id: EVENTS_EXTENSION_ID,
    setup(extCtx) {
      // Advertise io.modelcontextprotocol/events with empty capability settings (no listChanged)
      extCtx.capability({});

      extCtx.setRequestHandler(EVENTS_METHODS.list, { params: ListParamsSchema }, (): ListEventsResult => {
        return {
          resultType: 'complete',
          events: deps.room.events.listDescriptors(),
        };
      });

      extCtx.setRequestHandler(EVENTS_METHODS.poll, { params: PollParamsSchema }, (params, ctx) => {
        const client = deps.room.activity.identityForRequest(ctx, extCtx.mcp.server.getClientVersion());
        return deps.room.events.poll(params, client);
      });

      extCtx.setRequestHandler(EVENTS_METHODS.stream, { params: StreamParamsSchema }, (params, ctx) => {
        const client = deps.room.activity.identityForRequest(ctx, extCtx.mcp.server.getClientVersion());
        return deps.room.events.stream(params, client, ctx);
      });
    },
  };
}
