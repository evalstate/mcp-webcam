import { McpServer, type McpRequestContext, type McpServerFactory } from '@modelcontextprotocol/server';
import type { AppConfig } from '../config.js';
import type { Room, RoomRegistryApi } from '../contracts.js';
import { createEventsExtension } from '../events/extension.js';
import { installServerExtension, type ServerExtensionLike } from '../events/extension-shim.js';
import { resolveUser } from '../http/userParam.js';
import { PKG_VERSION } from '../paths.js';
import { INSTRUCTIONS } from './instructions.js';
import { registerWebcamResources } from './resources.js';
import { registerWebcamTools } from './tools.js';

export interface ServerFactoryDeps {
  rooms: RoomRegistryApi;
  config: AppConfig;
  version?: string;
  eventsExtensionFactory?: (opts: { room: Room; transport: 'http' | 'stdio' }) => ServerExtensionLike;
}

export function createServerFactory(deps: ServerFactoryDeps): McpServerFactory {
  const version = deps.version ?? PKG_VERSION;
  const makeExtension = deps.eventsExtensionFactory ?? createEventsExtension;

  return (ctx: McpRequestContext) => {
    const transport: 'http' | 'stdio' = ctx.requestInfo ? 'http' : 'stdio';
    const user = ctx.requestInfo ? resolveUser(ctx.requestInfo) : deps.config.stdioUser;
    const room = deps.rooms.get(user);

    const mcp = new McpServer(
      {
        name: 'mcp-webcam',
        title: 'WebCam',
        version,
        websiteUrl: 'https://github.com/evalstate/mcp-webcam',
      },
      {
        capabilities: { tools: {}, resources: {} },
        instructions: INSTRUCTIONS,
      },
    );

    registerWebcamTools(mcp, room, deps.config);
    registerWebcamResources(mcp, room, deps.config);
    installServerExtension(mcp, makeExtension({ room, transport }));
    return mcp;
  };
}
