import * as z from 'zod';

export const EVENTS_EXTENSION_ID = 'io.modelcontextprotocol/events';
export const SUBSCRIPTION_ID_META_KEY = 'io.modelcontextprotocol/subscriptionId';

export const EVENTS_ERR = {
  InvalidParams: -32602,
  HeaderMismatch: -32020,
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
} as const;

export type EventsErrorCode = (typeof EVENTS_ERR)[keyof typeof EVENTS_ERR];

export type DeliveryMode = 'poll' | 'push' | 'webhook';

export const ListParamsSchema = z.looseObject({ cursor: z.string().optional() }).optional();

const SubscriptionParamsShape = {
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().int().nonnegative().optional(),
};

export const PollParamsSchema = z.looseObject({
  ...SubscriptionParamsShape,
  maxEvents: z.number().int().positive().optional(),
});

export const StreamParamsSchema = z.looseObject({
  ...SubscriptionParamsShape,
  heartbeatMs: z.number().int().positive().optional(),
});

export type ListParams = z.output<typeof ListParamsSchema>;
export type PollParams = z.output<typeof PollParamsSchema>;
export type StreamParams = z.output<typeof StreamParamsSchema>;

export interface EventDescriptor {
  name: string;
  description?: string;
  delivery: DeliveryMode[];
  inputSchema?: Record<string, unknown>;
  payloadSchema?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface EventOccurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: Record<string, unknown>;
  cursor?: string;
  _meta?: Record<string, unknown>;
}

export interface ListEventsResult {
  resultType: 'complete';
  events: EventDescriptor[];
  nextCursor?: string;
}

export interface PollResult {
  resultType: 'complete';
  events: EventOccurrence[];
  cursor: string | null;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs?: number;
}

export interface StreamResult {
  resultType: 'complete';
  _meta?: Record<string, unknown>;
}
