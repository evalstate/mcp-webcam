import type { EventsConfig } from '../../shared/api-types.js';
import type { DeliveryMode, EventDescriptor, WebcamEventName } from './protocol.js';

export const WEBCAM_EVENT_NAMES: readonly WebcamEventName[] = [
  'webcam.message',
  'webcam.snapshot',
] as const;

const KNOWN_EVENT_SET = new Set<string>(WEBCAM_EVENT_NAMES);

export function isKnownEventName(name: string): name is WebcamEventName {
  return KNOWN_EVENT_SET.has(name);
}

/**
 * $ref-free JSON Schema for WebcamEventPayload (shared by webcam.message and webcam.snapshot).
 * Never embeds base64 image data; snapshots are referenced by eventId + resourceUri + tool.
 */
export const WEBCAM_EVENT_PAYLOAD_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'user', 'source', 'snapshot'],
  properties: {
    message: {
      type: ['string', 'null'],
      maxLength: 4000,
      description: 'Optional text message or caption from the person at the webcam.',
    },
    user: {
      type: 'string',
      description: 'Room identifier for this webcam session.',
    },
    source: {
      type: 'string',
      enum: ['ui', 'auto', 'api'],
      description: 'Origin of the event (manual UI fire, auto-fire interval, or API call).',
    },
    snapshot: {
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['eventId', 'mimeType', 'bytes', 'frozen', 'capturedAt', 'resourceUri', 'tool'],
          properties: {
            eventId: { type: 'string' },
            mimeType: { type: 'string' },
            width: { type: 'integer', minimum: 1 },
            height: { type: 'integer', minimum: 1 },
            bytes: { type: 'integer', minimum: 0 },
            frozen: { type: 'boolean' },
            capturedAt: { type: 'string', format: 'date-time' },
            resourceUri: { type: 'string' },
            tool: { const: 'get_event_snapshot' },
          },
        },
      ],
      description: 'Metadata reference to an attached camera snapshot, if present.',
    },
  },
};

const EMPTY_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {},
};

export function buildEventDescriptors(config: Pick<EventsConfig, 'pollEnabled' | 'pushEnabled'>): EventDescriptor[] {
  const delivery: DeliveryMode[] = [];
  if (config.pollEnabled) delivery.push('poll');
  if (config.pushEnabled) delivery.push('push');

  // SEP-3415 requires a non-empty delivery subset; omit descriptors when both modes are disabled.
  if (delivery.length === 0) {
    return [];
  }

  return [
    {
      name: 'webcam.message',
      description:
        'The person at the webcam sent the agent a message, optionally with a camera snapshot attached.',
      delivery: [...delivery],
      inputSchema: EMPTY_INPUT_SCHEMA,
      payloadSchema: WEBCAM_EVENT_PAYLOAD_SCHEMA,
    },
    {
      name: 'webcam.snapshot',
      description:
        'A camera frame was captured (manual or auto-fire), with an optional caption.',
      delivery: [...delivery],
      inputSchema: EMPTY_INPUT_SCHEMA,
      payloadSchema: WEBCAM_EVENT_PAYLOAD_SCHEMA,
    },
  ];
}
