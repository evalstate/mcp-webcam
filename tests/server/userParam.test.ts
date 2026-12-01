import { describe, expect, it } from 'vitest';
import { resolveUser, sanitizeUser } from '../../server/http/userParam.js';

describe('userParam', () => {
  it('sanitizes user IDs to [A-Za-z0-9_-]{1,30}', () => {
    expect(sanitizeUser('alice_123-ok')).toBe('alice_123-ok');
    expect(sanitizeUser('  bob!@#$  ')).toBe('bob');
    expect(sanitizeUser('a'.repeat(50))).toBe('a'.repeat(30));
    expect(sanitizeUser('!!!')).toBe('default');
    expect(sanitizeUser('')).toBe('default');
    expect(sanitizeUser(null)).toBe('default');
    expect(sanitizeUser(undefined)).toBe('default');
  });

  it('prefers ?user= query param over X-User-ID header', () => {
    const req = new Request('http://localhost:3333/mcp?user=fromQuery', {
      headers: { 'x-user-id': 'fromHeader' },
    });
    expect(resolveUser(req)).toBe('fromQuery');
  });

  it('falls back to X-User-ID header when query param is absent', () => {
    const req = new Request('http://localhost:3333/mcp', {
      headers: { 'X-User-ID': 'header_user-1' },
    });
    expect(resolveUser(req)).toBe('header_user-1');
  });

  it('defaults to "default" when neither is present', () => {
    const req = new Request('http://localhost:3333/mcp');
    expect(resolveUser(req)).toBe('default');
  });
});
