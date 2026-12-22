import test from 'node:test';
import assert from 'node:assert/strict';
import { rateLimitKey, createRateLimiter } from '../../services/submissions/rate-limit.mjs';

test('IPv6 clients are rate limited by /64, IPv4 by address', () => {
  assert.equal(rateLimitKey('203.0.113.7'), '203.0.113.7');
  assert.equal(rateLimitKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(rateLimitKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(rateLimitKey('2001:db8:1:2::1'), rateLimitKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
  assert.notEqual(rateLimitKey('2001:db8:1:2::1'), rateLimitKey('2001:db8:1:3::1'));
  assert.equal(rateLimitKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(rateLimitKey('::1'), '0:0:0:0::/64');
  assert.equal(rateLimitKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(rateLimitKey(undefined), 'unknown');
});

test('the rate limiter refuses a key at its limit, expires hits, and stays bounded', () => {
  let t = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 2, maxKeys: 3, now: () => t });
  assert.equal(typeof limiter.take('a'), 'function');
  assert.equal(typeof limiter.take('a'), 'function');
  assert.equal(limiter.take('a'), null, 'a key at its limit is refused');
  assert.equal(typeof limiter.take('b'), 'function', 'other keys are counted apart');
  t = 1001;
  assert.equal(typeof limiter.take('a'), 'function', 'hits expire with the window');
  for (const key of ['b', 'c', 'd', 'e', 'f']) limiter.take(key);
  assert.ok(limiter.size <= 3);
});

test('a full limiter drops the least recently used key, not an active one', () => {
  const limiter = createRateLimiter({ windowMs: 1000, max: 2, maxKeys: 2, now: () => 0 });
  limiter.take('active');
  limiter.take('idle');
  // `active` was first in, but used since: `idle` is the one to go.
  limiter.take('active');
  limiter.take('new');
  assert.equal(limiter.size, 2);
  assert.equal(limiter.take('active'), null, 'the active key keeps its count and stays limited');
  assert.equal(typeof limiter.take('idle'), 'function', 'the idle key was dropped and starts afresh');
});

test('sweep drops keys whose hits have all expired', () => {
  let t = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
  limiter.take('a');
  t = 500;
  limiter.take('b');
  t = 1200;
  limiter.sweep();
  assert.equal(limiter.size, 1, 'only b still has a live hit');
});

test('taking a rate limit slot is atomic and can be handed back once', () => {
  let t = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
  const first = limiter.take('a');
  const second = limiter.take('a');
  assert.equal(typeof first, 'function');
  assert.equal(typeof second, 'function');
  assert.equal(limiter.take('a'), null, 'a third simultaneous caller is refused');
  first();
  first(); // a second refund of the same slot is ignored
  assert.equal(typeof limiter.take('a'), 'function');
  assert.equal(limiter.take('a'), null);
  second();
  assert.equal(typeof limiter.take('a'), 'function', 'the second refund frees a slot too');
});

test('a refund still lands when the clock ticks while a slot is taken', () => {
  // Every read of the clock moves it on, as a busy event loop can.
  let t = 0;
  const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => t++ });
  const refund = limiter.take('a');
  assert.equal(typeof refund, 'function');
  refund();
  assert.equal(limiter.size, 0, 'the refunded slot is gone');
  assert.equal(typeof limiter.take('a'), 'function', 'the slot can be taken again');
});
