import { describe, expect, it } from 'vitest';
import {
  buildUserUrl,
  generateUserId,
  getUserFromSearch,
  resolveUserId,
  sanitizeUserId,
} from './user';

describe('user helpers', () => {
  it('extracts valid ?user= query parameter and rejects invalid ones', () => {
    expect(getUserFromSearch('?user=alice_01')).toBe('alice_01');
    expect(getUserFromSearch('?foo=bar&user=studio-2')).toBe('studio-2');
    expect(getUserFromSearch('?user=bad%20space')).toBeNull();
    expect(getUserFromSearch('')).toBeNull();
  });

  it('sanitizes arbitrary input into safe room ids', () => {
    expect(sanitizeUserId('  my room! ')).toBe('my-room-');
    expect(sanitizeUserId('   ')).toBe('default');
  });

  it('generates deterministic room ids with custom rng', () => {
    expect(generateUserId(() => 0)).toBe('room-aaaaaa');
  });

  it('resolves user id across single-user and multi-user modes', () => {
    expect(resolveUserId({ search: '', stored: null, multiUser: false })).toBe('default');
    expect(resolveUserId({ search: '?user=bob', stored: 'alice', multiUser: false })).toBe('bob');
    expect(resolveUserId({ search: '', stored: 'alice', multiUser: true })).toBe('alice');
    expect(
      resolveUserId({ search: '', stored: null, multiUser: true, randomFn: () => 0 }),
    ).toBe('room-aaaaaa');
  });

  it('builds canonical /mcp URLs with or without ?user=', () => {
    expect(buildUserUrl('http://localhost:3334/?mock=1', 'alice')).toBe(
      'http://localhost:3334/mcp?mock=1&user=alice',
    );
    expect(buildUserUrl('http://localhost:3334/?user=alice&mock=1', 'default')).toBe(
      'http://localhost:3334/mcp?mock=1',
    );
  });
});
