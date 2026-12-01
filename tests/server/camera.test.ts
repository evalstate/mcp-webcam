import { describe, expect, it, vi } from 'vitest';
import type { FeedMessage } from '../../shared/api-types.js';
import { createCameraBridge, parseImageDataUrl } from '../../server/state/camera.js';

const TINY_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';

describe('parseImageDataUrl', () => {
  it('parses valid image data URLs and rejects invalid ones', () => {
    const parsed = parseImageDataUrl(TINY_JPEG);
    expect(parsed.mimeType).toBe('image/jpeg');
    expect(parsed.base64).toBe('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==');
    expect(() => parseImageDataUrl('not-a-data-url')).toThrow();
    expect(() => parseImageDataUrl('data:text/plain;base64,SGVsbG8=')).toThrow();
    expect(() => parseImageDataUrl('data:image/svg+xml;base64,PHN2Zy8+')).toThrow();
  });
});

describe('createCameraBridge', () => {
  it('selects first tab as primary, allows switching, and promotes on disconnect', () => {
    const bridge = createCameraBridge();
    expect(bridge.hasCamera()).toBe(false);

    const remove1 = bridge.addTab('tab-1', () => {}, 'UA1');
    const remove2 = bridge.addTab('tab-2', () => {}, 'UA2');
    expect(bridge.hasCamera()).toBe(true);

    expect(bridge.views().find((t) => t.tabId === 'tab-1')?.primary).toBe(true);
    expect(bridge.views().find((t) => t.tabId === 'tab-2')?.primary).toBe(false);

    expect(bridge.setPrimary('tab-2')).toBe(true);
    expect(bridge.setPrimary('missing')).toBe(false);
    expect(bridge.views().find((t) => t.tabId === 'tab-2')?.primary).toBe(true);

    remove2();
    expect(bridge.views().find((t) => t.tabId === 'tab-1')?.primary).toBe(true);

    remove1();
    expect(bridge.hasCamera()).toBe(false);
  });

  it('isolates concurrent captures by requestId and resolves each independently', async () => {
    const sent: FeedMessage[] = [];
    const bridge = createCameraBridge();
    bridge.addTab('tab-1', (m) => sent.push(m));

    const p1 = bridge.requestCapture('webcam', 'first', 5000);
    const p2 = bridge.requestCapture('screen', 'second', 5000);

    expect(sent).toHaveLength(2);
    const req1 = sent[0] as Extract<FeedMessage, { type: 'capture' }>;
    const req2 = sent[1] as Extract<FeedMessage, { type: 'capture' }>;
    expect(req1.requestId).not.toBe(req2.requestId);
    expect(bridge.views()[0]?.pendingCaptures).toBe(2);

    // Resolve out of order
    expect(bridge.resolveCapture(req2.requestId, { image: TINY_JPEG })).toBe(true);
    expect(bridge.resolveCapture(req1.requestId, { error: 'User cancelled' })).toBe(true);
    expect(bridge.resolveCapture('unknown-id', { image: TINY_JPEG })).toBe(false);

    const r2 = await p2;
    expect(r2.mimeType).toBe('image/jpeg');
    await expect(p1).rejects.toThrow('User cancelled');
    expect(bridge.views()[0]?.pendingCaptures).toBe(0);
  });

  it('times out pending captures cleanly', async () => {
    vi.useFakeTimers();
    try {
      const bridge = createCameraBridge();
      bridge.addTab('tab-1', () => {});

      const p = bridge.requestCapture('webcam', 'timeout-test', 500);
      vi.advanceTimersByTime(500);
      await expect(p).rejects.toThrow(/timed out/i);
      expect(bridge.views()[0]?.pendingCaptures).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects pending captures if the tab disconnects', async () => {
    const bridge = createCameraBridge();
    const remove = bridge.addTab('tab-1', () => {});
    const p = bridge.requestCapture('webcam', 'disconnect-test', 5000);
    remove();
    await expect(p).rejects.toThrow(/disconnected/i);
  });
});
