import type { ServerContext } from '@modelcontextprotocol/server';
import type * as T from '../shared/api-types.js';
import type { EventDescriptor, PollParams, PollResult, StreamParams, StreamResult } from './events/protocol.js';

export interface RoomChanges {
  emit(kind: 'state' | T.FeedMessage['type'], msg?: T.FeedMessage): void;
  onFeed(fn: (m: T.FeedMessage) => void): () => void;
}

export interface EventRoomApi {
  // Worker C — server/events/hub.ts: createEventRoom(opts)
  readonly epoch: string;
  headCursor(): string;
  config(): T.EventsConfig;
  setConfig(p: Partial<T.EventsConfig>): T.EventsConfig;
  fire(req: T.FireEventRequest & { snapshotBytes?: Buffer; snapshotMime?: string }): T.FireEventResponse;
  getSnapshot(eventId: string): { mimeType: string; bytes: Buffer } | undefined;
  poll(params: PollParams, client: T.ClientIdentity): PollResult; // throws ProtocolError
  stream(params: StreamParams, client: T.ClientIdentity, ctx: ServerContext): Promise<StreamResult>;
  drop(streamId: string): boolean;
  revokeStream(streamId: string, reason?: string): boolean;
  revokePoller(pollerId: string): boolean;
  listDescriptors(): EventDescriptor[];
  views(): Pick<T.DashboardState, 'push' | 'pollers' | 'events' | 'config' | 'epoch' | 'headCursor'>;
  dispose?(): void;
}

export interface ActivityApi {
  // Worker C — server/state/activity.ts: createActivityTracker(opts)
  observeHttp(o: { message: unknown; legacy: boolean; req: Request; remote?: string }): void;
  observeHttpResponse(message: unknown, status: number, contentType: string | null, req?: Request): void;
  observeStdio(direction: 'in' | 'out', message: unknown, user: string): void;
  markStdioClosed?(): void;
  identityForRequest(ctx: ServerContext, mcpClientVersion?: { name: string; version: string }): T.ClientIdentity;
  log(kind: T.ActivityKind, summary: string, extra?: Partial<T.ActivityEntry>): void;
  views(): Pick<T.DashboardState, 'callers' | 'activity'>;
}

export interface CameraBridgeApi {
  // Worker A — server/state/camera.ts
  addTab(tabId: string, send: (m: T.FeedMessage) => void, userAgent?: string): () => void;
  setPrimary(tabId: string): boolean;
  setStatus(tabId: string, s: Partial<T.CameraTabView>): void;
  hasCamera(): boolean;
  requestCapture(
    kind: 'webcam' | 'screen',
    reason: string,
    timeoutMs: number,
  ): Promise<{ mimeType: string; base64: string; dataUrl: string }>;
  resolveCapture(requestId: string, r: T.CaptureResultRequest): boolean;
  views(): T.CameraTabView[];
}

export interface Room {
  user: string;
  events: EventRoomApi;
  activity: ActivityApi;
  camera: CameraBridgeApi;
  changes: RoomChanges;
  snapshot(): T.DashboardState;
}

export interface RoomRegistryApi {
  get(user: string): Room;
  peek(user: string): Room | undefined;
  stats(): { rooms: number; cameraTabs: number; pushStreams: number; pollers: number; callers: number };
}
