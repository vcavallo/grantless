import { beforeAll, describe, it, expect, vi } from 'vitest';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import type { NostrEvent } from '@nostrify/nostrify';
import { createCachedVerifier } from './relayQuery';

// jsdom's TextEncoder returns Uint8Arrays from another realm, which the real hashing
// and signing code rejects. Return this realm's instead, so nothing here is mocked crypto.
beforeAll(() => {
  const encode = TextEncoder.prototype.encode;
  vi.spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (this: TextEncoder, text?: string) {
    return Uint8Array.from(encode.call(this, text));
  });
});

describe('createCachedVerifier', () => {
  let signed: NostrEvent;
  beforeAll(() => {
    signed = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: 'hi' }, generateSecretKey());
  });
  const copy = (over: Partial<NostrEvent> = {}): NostrEvent => ({ ...JSON.parse(JSON.stringify(signed)), ...over });

  it('rejects altered content that reuses an already verified id', () => {
    const verify = createCachedVerifier();
    expect(verify(copy())).toBe(true);
    expect(verify(copy())).toBe(true);
    expect(verify(copy({ content: 'forged' }))).toBe(false);
  });

  it('rejects a bad signature first time, then accepts the genuine event', () => {
    const verify = createCachedVerifier();
    expect(verify(copy({ sig: '0'.repeat(128) }))).toBe(false);
    expect(verify(copy())).toBe(true);
  });

  it('checks the signature only once per event', () => {
    const inner = vi.fn(() => true);
    const verify = createCachedVerifier(inner);
    verify(copy());
    verify(copy());
    expect(inner).toHaveBeenCalledTimes(1);
  });
});
