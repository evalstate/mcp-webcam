import { describe, expect, it } from 'vitest';
import {
  WEBCAM_EVENT_NAMES,
  WEBCAM_EVENT_PAYLOAD_SCHEMA,
  buildEventDescriptors,
  isKnownEventName,
} from '../../server/events/catalog.js';

describe('events/catalog', () => {
  it('recognizes known event names only', () => {
    expect(WEBCAM_EVENT_NAMES).toEqual(['webcam.message', 'webcam.snapshot']);
    expect(isKnownEventName('webcam.message')).toBe(true);
    expect(isKnownEventName('webcam.snapshot')).toBe(true);
    expect(isKnownEventName('webcam.other')).toBe(false);
    expect(isKnownEventName('')).toBe(false);
  });

  it('builds descriptors reflecting poll/push config toggles', () => {
    const both = buildEventDescriptors({ pollEnabled: true, pushEnabled: true });
    expect(both).toHaveLength(2);
    expect(both.map((d) => d.name)).toEqual(['webcam.message', 'webcam.snapshot']);
    expect(both[0].delivery).toEqual(['poll', 'push']);
    expect(both[1].delivery).toEqual(['poll', 'push']);

    const pushOnly = buildEventDescriptors({ pollEnabled: false, pushEnabled: true });
    expect(pushOnly).toHaveLength(2);
    expect(pushOnly[0].delivery).toEqual(['push']);

    const pollOnly = buildEventDescriptors({ pollEnabled: true, pushEnabled: false });
    expect(pollOnly).toHaveLength(2);
    expect(pollOnly[0].delivery).toEqual(['poll']);

    // Both disabled -> omit descriptors completely (SEP-3415 non-empty delivery rule)
    const none = buildEventDescriptors({ pollEnabled: false, pushEnabled: false });
    expect(none).toEqual([]);
  });

  it('exposes a $ref-free JSON schema for WebcamEventPayload', () => {
    const serialized = JSON.stringify(WEBCAM_EVENT_PAYLOAD_SCHEMA);
    expect(serialized).not.toContain('"$ref"');
    expect(serialized).toContain('get_event_snapshot');
  });
});
