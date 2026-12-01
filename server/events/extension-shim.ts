import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import type * as z from 'zod';

export interface ServerExtensionLike {
  readonly id: string;
  setup(ctx: ServerExtensionSetupContext): void;
}

export interface ServerExtensionSetupContext {
  readonly mcp: McpServer;
  capability(settings: Record<string, unknown>): void;
  setRequestHandler<P extends z.ZodType>(
    name: string,
    schemas: { params: P },
    handler: (params: z.output<P>, ctx: ServerContext) => unknown | Promise<unknown>,
  ): void;
}

/**
 * Installs a ServerExtension-shaped object on @modelcontextprotocol/server@2.4.0.
 * Upgrade path (SDK >= next minor with native extensions): delete this file and
 * pass `extensions: [ext]` to `new McpServer(info, { extensions: [ext] })`.
 */
export function installServerExtension(mcp: McpServer, ext: ServerExtensionLike): void {
  let settings: Record<string, unknown> = {};
  ext.setup({
    mcp,
    capability(s) {
      settings = s;
    },
    setRequestHandler(name, schemas, handler) {
      // 2.4.0: Protocol.setRequestHandler(method: string, { params, result? }, handler) — custom-method overload
      mcp.server.setRequestHandler(name, { params: schemas.params }, handler as never);
    },
  });
  mcp.server.registerCapabilities({ extensions: { [ext.id]: settings as Record<string, never> } });
}
