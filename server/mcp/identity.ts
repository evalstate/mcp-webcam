import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  type Implementation,
} from '@modelcontextprotocol/server';
import type { ClientIdentity, Era, McpTransportKind } from '../../shared/api-types.js';
import { EVENTS_EXTENSION_ID } from '../events/protocol.js';

export interface InferredIdentityInfo {
  clientInfo?: Implementation;
  protocolVersion?: string;
  eventsCapable?: boolean;
}

export interface ClientIdentityInput {
  envelopeMeta?: Record<string, unknown>;
  initializeParams?: {
    clientInfo?: Implementation;
    protocolVersion?: string;
    capabilities?: unknown;
  };
  serverClientVersion?: Implementation;
  protocolVersionHeader?: string;
  userAgent?: string;
  remoteAddress?: string;
  transport: McpTransportKind;
  inferred?: InferredIdentityInfo;
}

const MODERN_PROTOCOL = '2026-07-28';
const DEFAULT_FINGERPRINT_TTL_MS = 30 * 60 * 1000; // 30 minutes

const requestRemoteAddresses = new WeakMap<Request, string>();

export function setRequestRemoteAddress(req: Request, addr: string | undefined): void {
  if (addr) {
    requestRemoteAddresses.set(req, addr);
  }
}

export function getRequestRemoteAddress(req: Request): string | undefined {
  return requestRemoteAddresses.get(req);
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function asImplementation(v: unknown): Implementation | undefined {
  const rec = asRecord(v);
  if (!rec) return undefined;
  if (typeof rec.name !== 'string' || rec.name.trim() === '') return undefined;
  return {
    name: rec.name,
    version: typeof rec.version === 'string' ? rec.version : '',
    ...(typeof rec.title === 'string' ? { title: rec.title } : {}),
  };
}

function hasEventsCapability(capabilities: unknown): boolean | undefined {
  const cap = asRecord(capabilities);
  if (!cap) return undefined;
  const exts = asRecord(cap.extensions);
  if (!exts) return false;
  return Object.prototype.hasOwnProperty.call(exts, EVENTS_EXTENSION_ID);
}

function firstUaToken(ua: string | undefined): { name: string; version?: string } | undefined {
  if (!ua) return undefined;
  const first = ua.trim().split(/\s+/)[0];
  if (!first) return undefined;
  const slash = first.indexOf('/');
  if (slash > 0) {
    return {
      name: first.slice(0, slash),
      version: first.slice(slash + 1) || undefined,
    };
  }
  return { name: first };
}

export function resolveIdentity(input: ClientIdentityInput): ClientIdentity {
  const envMeta = input.envelopeMeta;
  const envClientInfo = asImplementation(envMeta?.[CLIENT_INFO_META_KEY]);
  const envProtocol = typeof envMeta?.[PROTOCOL_VERSION_META_KEY] === 'string'
    ? (envMeta[PROTOCOL_VERSION_META_KEY] as string)
    : undefined;
  const envCapabilities = envMeta?.[CLIENT_CAPABILITIES_META_KEY];

  const initClientInfo = asImplementation(input.initializeParams?.clientInfo);
  const serverClientInfo = asImplementation(input.serverClientVersion);
  const inferredClientInfo = asImplementation(input.inferred?.clientInfo);
  const uaInfo = firstUaToken(input.userAgent);

  let name: string | undefined;
  let version: string | undefined;
  let title: string | undefined;
  let source: ClientIdentity['source'] = 'unknown';

  if (envClientInfo) {
    name = envClientInfo.name;
    version = envClientInfo.version || undefined;
    title = envClientInfo.title;
    source = 'envelope';
  } else if (initClientInfo) {
    name = initClientInfo.name;
    version = initClientInfo.version || undefined;
    title = initClientInfo.title;
    source = input.transport === 'stdio' ? 'session' : 'initialize';
  } else if (serverClientInfo) {
    name = serverClientInfo.name;
    version = serverClientInfo.version || undefined;
    title = serverClientInfo.title;
    source = input.transport === 'stdio' ? 'session' : 'initialize';
  } else if (inferredClientInfo) {
    name = inferredClientInfo.name;
    version = inferredClientInfo.version || undefined;
    title = inferredClientInfo.title;
    source = 'inferred';
  } else if (uaInfo) {
    name = uaInfo.name;
    version = uaInfo.version;
    source = 'user-agent';
  } else if (input.transport === 'stdio') {
    source = 'session';
  }

  const protocolVersion = envProtocol
    ?? input.initializeParams?.protocolVersion
    ?? input.protocolVersionHeader
    ?? input.inferred?.protocolVersion;

  const era: Era = envProtocol === MODERN_PROTOCOL || input.protocolVersionHeader === MODERN_PROTOCOL
    ? 'modern'
    : 'legacy';

  const eventsCapable = hasEventsCapability(envCapabilities)
    ?? hasEventsCapability(input.initializeParams?.capabilities)
    ?? input.inferred?.eventsCapable;

  let key: string;
  if (input.transport === 'stdio') {
    key = 'stdio';
  } else {
    const namePart = name ? (version ? `${name}@${version}` : name) : 'unknown';
    key = `${namePart}|${input.userAgent ?? ''}|${input.remoteAddress ?? ''}`;
  }

  return {
    key,
    ...(name !== undefined ? { name } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(title !== undefined ? { title } : {}),
    source,
    era,
    ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    transport: input.transport,
    ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
    ...(input.remoteAddress !== undefined ? { remoteAddress: input.remoteAddress } : {}),
    ...(eventsCapable !== undefined ? { eventsCapable } : {}),
  };
}

interface FingerprintEntry {
  info: InferredIdentityInfo;
  expiresAt: number;
}

export class LegacyFingerprintCache {
  private readonly entries = new Map<string, FingerprintEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_FINGERPRINT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  private makeKey(user: string, userAgent?: string, remoteAddress?: string): string {
    return `${user}|${userAgent ?? ''}|${remoteAddress ?? ''}`;
  }

  record(
    user: string,
    userAgent: string | undefined,
    remoteAddress: string | undefined,
    info: InferredIdentityInfo,
    now = Date.now(),
  ): void {
    const key = this.makeKey(user, userAgent, remoteAddress);
    this.entries.set(key, {
      info,
      expiresAt: now + this.ttlMs,
    });
  }

  lookup(
    user: string,
    userAgent: string | undefined,
    remoteAddress: string | undefined,
    now = Date.now(),
  ): InferredIdentityInfo | undefined {
    const key = this.makeKey(user, userAgent, remoteAddress);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (now >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.info;
  }

  prune(now = Date.now()): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }
}
