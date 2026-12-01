import { sanitizeUser } from './http/userParam.js';
import type { LogLevel } from './logger.js';

export type TransportMode = 'http' | 'stdio';

export interface AppConfig {
  mode: TransportMode;
  port: number;
  host: string;
  stdioUser: string;
  mcpHost: string;
  mcpHostConfigured: boolean;
  allowedHosts: string[];
  allowedOrigins: string[];
  logLevel?: LogLevel;
  deprecatedStreamingFlag: boolean;
  help: boolean;
  version: boolean;
}

function parsePort(raw: string, label: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid ${label}: "${raw}" (expected integer 1-65535)`);
  }
  const n = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid ${label}: "${raw}" (expected integer 1-65535)`);
  }
  return n;
}

function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseModeEnv(raw: string | undefined): TransportMode | undefined {
  if (!raw) return undefined;
  const val = raw.trim().toLowerCase();
  if (val === 'http' || val === 'streaming') return 'http';
  if (val === 'stdio') return 'stdio';
  throw new Error(`Invalid transport mode "${raw}" (expected "http", "streaming", or "stdio")`);
}

function parseLogLevelEnv(raw: string | undefined): LogLevel | undefined {
  if (!raw) return undefined;
  const val = raw.trim().toLowerCase();
  if (val === 'debug' || val === 'info' || val === 'warn' || val === 'error' || val === 'silent') {
    return val;
  }
  return undefined;
}

export function resolveConfig(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  isTTY: boolean,
): AppConfig {
  let flagMode: TransportMode | undefined;
  let deprecatedStreamingFlag = false;
  let flagPort: number | undefined;
  let positionalPort: number | undefined;
  let flagHost: string | undefined;
  let flagUser: string | undefined;
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '-v' || arg === '--version') {
      version = true;
    } else if (arg === '--http') {
      flagMode = 'http';
    } else if (arg === '-s' || arg === '--streaming') {
      flagMode = 'http';
      deprecatedStreamingFlag = true;
    } else if (arg === '--stdio') {
      flagMode = 'stdio';
    } else if (arg === '-p' || arg === '--port') {
      const next = argv[++i];
      if (!next) throw new Error(`Missing value for ${arg}`);
      flagPort = parsePort(next, arg);
    } else if (arg.startsWith('--port=')) {
      flagPort = parsePort(arg.slice('--port='.length), '--port');
    } else if (arg === '--host') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --host');
      flagHost = next.trim();
    } else if (arg.startsWith('--host=')) {
      flagHost = arg.slice('--host='.length).trim();
    } else if (arg === '--user') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --user');
      flagUser = next;
    } else if (arg.startsWith('--user=')) {
      flagUser = arg.slice('--user='.length);
    } else if (!arg.startsWith('-')) {
      if (positionalPort !== undefined) {
        throw new Error(`Unexpected argument: "${arg}"`);
      }
      positionalPort = parsePort(arg, 'port');
    } else {
      throw new Error(`Unknown option: "${arg}"`);
    }
  }

  const envMode = parseModeEnv(env.MCP_TRANSPORT) ?? parseModeEnv(env.MCP_TRANSPORT_MODE);
  const mode: TransportMode = flagMode ?? envMode ?? (isTTY ? 'http' : 'stdio');

  const envPort = env.PORT && env.PORT.trim() !== '' ? parsePort(env.PORT, 'PORT') : undefined;
  const port = flagPort ?? positionalPort ?? envPort ?? 3333;

  const host = (flagHost && flagHost.length > 0 ? flagHost : undefined)
    ?? (env.BIND_HOST && env.BIND_HOST.trim() !== '' ? env.BIND_HOST.trim() : undefined)
    ?? 'localhost';

  const stdioUser = sanitizeUser(flagUser);

  const rawMcpHost = env.MCP_HOST?.trim();
  const mcpHostConfigured = Boolean(rawMcpHost && rawMcpHost.length > 0);
  const publicHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
  const mcpHost = mcpHostConfigured
    ? rawMcpHost!.replace(/\/+$/, '')
    : `http://${publicHost}:${port}`;

  return {
    mode,
    port,
    host,
    stdioUser,
    mcpHost,
    mcpHostConfigured,
    allowedHosts: parseList(env.ALLOWED_HOSTS),
    allowedOrigins: parseList(env.ALLOWED_ORIGINS),
    logLevel: parseLogLevelEnv(env.MCP_WEBCAM_LOG),
    deprecatedStreamingFlag,
    help,
    version,
  };
}

export function formatHelp(version: string): string {
  return [
    `mcp-webcam v${version}`,
    '',
    'Usage:',
    '  mcp-webcam [--http | --stdio] [-p|--port <n>] [--host <addr>] [--user <id>] [-h] [-v] [port]',
    '',
    'Options:',
    '  --http            MCP over Streamable HTTP at /mcp (2026-07-28 + 2025 stateless fallback) + web UI',
    '  -s, --streaming   Deprecated alias for --http',
    '  --stdio           MCP over stdio (also serves web UI and /mcp on --port)',
    '  -p, --port <n>    HTTP port (default: 3333, env: PORT, or positional [port])',
    '  --host <addr>     Bind address (default: localhost, env: BIND_HOST)',
    '  --user <id>       Room ID for the stdio session (default: default)',
    '  -h, --help        Show this help message',
    '  -v, --version     Show version',
    '',
    'Environment:',
    '  MCP_TRANSPORT / MCP_TRANSPORT_MODE   http | streaming | stdio',
    '  PORT                                 HTTP port (default: 3333)',
    '  BIND_HOST                            Bind address (default: localhost)',
    '  MCP_HOST                             Public base URL (enables multi-user mode)',
    '  ALLOWED_HOSTS                        Comma-separated extra allowed Host headers',
    '  ALLOWED_ORIGINS                      Comma-separated extra allowed Origin hostnames',
    '  MCP_WEBCAM_LOG                       debug | info | warn | error | silent',
  ].join('\n');
}
