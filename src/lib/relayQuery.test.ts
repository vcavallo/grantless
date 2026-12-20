import { describe, it, expect, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { NostrEvent, NPool } from '@nostrify/nostrify';
import { isAwaitingFullResult, partialPublisher, queryRelays } from './relayQuery';

type Step = { after?: number; event?: NostrEvent; eose?: true; closed?: true; fail?: true };

function ev(id: string, over: Partial<NostrEvent> = {}): NostrEvent {
  return { id, pubkey: 'pk', kind: 1, created_at: 1, tags: [], content: '', sig: '', ...over };
}

/** Relays that play a script; after the last step they hang until aborted, like a dead host. */
function fakePool(scripts: Record<string, Step[]>): Pick<NPool, 'relay'> {
  return {
    relay: (url: string) => ({
      async *req(_filters: unknown, { signal }: { signal: AbortSignal }) {
        const aborted = new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
        for (const step of scripts[url]) {
          if (step.after) await new Promise((r) => setTimeout(r, step.after));
          if (step.fail) throw new Error('connection failed');
          if (step.closed) return;
          yield step.eose ? ['EOSE', 's'] : ['EVENT', 's', step.event];
        }
        await aborted;
      },
    }),
  } as unknown as Pick<NPool, 'relay'>;
}

const filters = [{ kinds: [1] }];
const ids = (events: NostrEvent[]) => events.map((e) => e.id);

describe('queryRelays', () => {
  it('does not wait for a dead relay once another has answered', async () => {
    const pool = fakePool({ up: [{ event: ev('a') }, { eose: true }], dead: [] });
    const start = Date.now();
    const events = await queryRelays(pool, ['up', 'dead'], filters, { stragglerMs: 50, signal: AbortSignal.timeout(3000) });
    expect(ids(events)).toEqual(['a']);
    expect(Date.now() - start).toBeLessThan(1500);
  });

  it('still includes a slower relay that answers within the grace period', async () => {
    const pool = fakePool({
      fast: [{ event: ev('a') }, { eose: true }],
      slow: [{ after: 30, event: ev('b', { created_at: 2 }) }, { eose: true }],
    });
    expect(ids(await queryRelays(pool, ['fast', 'slow'], filters, { stragglerMs: 2000 }))).toEqual(['b', 'a']);
  });

  it('keeps waiting past the grace period when the fast relay had nothing useful', async () => {
    const pool = fakePool({
      empty: [{ eose: true }],
      slow: [{ after: 80, event: ev('a') }, { eose: true }],
    });
    expect(ids(await queryRelays(pool, ['empty', 'slow'], filters, { stragglerMs: 5 }))).toEqual(['a']);
  });

  it('finishes when every relay refuses or fails', async () => {
    const pool = fakePool({ refused: [{ closed: true }], broken: [{ fail: true }] });
    expect(await queryRelays(pool, ['refused', 'broken'], filters)).toEqual([]);
  });

  it('returns partial results when the signal aborts', async () => {
    const pool = fakePool({ hangs: [{ event: ev('a') }] });
    expect(ids(await queryRelays(pool, ['hangs'], filters, { signal: AbortSignal.timeout(30) }))).toEqual(['a']);
  });

  it('keeps only the newest version of a replaceable event, whatever the arrival order', async () => {
    const at = (id: string, created_at: number) => ev(id, { kind: 33401, created_at, tags: [['d', 'x']] });
    const pool = fakePool({
      one: [{ event: at('new', 9) }, { eose: true }],
      two: [{ after: 10, event: at('old', 3) }, { eose: true }],
    });
    expect(ids(await queryRelays(pool, ['one', 'two'], filters))).toEqual(['new']);
  });

  it('stops as soon as every requested id is found', async () => {
    const pool = fakePool({ up: [{ event: ev('a') }], dead: [] });
    expect(ids(await queryRelays(pool, ['up', 'dead'], [{ ids: ['a'] }]))).toEqual(['a']);
  });

  it('reports events while relays are still answering, and never after finishing', async () => {
    const pool = fakePool({ up: [{ event: ev('a') }, { after: 120, event: ev('b') }, { eose: true }] });
    const onEvents = vi.fn();
    await queryRelays(pool, ['up'], filters, { onEvents });
    const calls = onEvents.mock.calls.length;
    expect(ids(onEvents.mock.calls[0][0])).toEqual(['a']);
    await new Promise((r) => setTimeout(r, 100));
    expect(onEvents).toHaveBeenCalledTimes(calls);
  });
});

describe('partialPublisher', () => {
  const key = ['k'];

  it('shows partial data that counts as stale and as still awaiting the full result', () => {
    const client = new QueryClient();
    partialPublisher<string[]>(client, key)(['a']);
    expect(client.getQueryData(key)).toEqual(['a']);
    const { dataUpdatedAt } = client.getQueryState(key)!;
    expect(isAwaitingFullResult({ isFetching: true, dataUpdatedAt })).toBe(true);
    expect(isAwaitingFullResult({ isFetching: false, dataUpdatedAt })).toBe(false);
  });

  it('never replaces complete data with a partial result', () => {
    const client = new QueryClient();
    client.setQueryData(key, ['a', 'b']);
    partialPublisher<string[]>(client, key)(['a']);
    expect(client.getQueryData(key)).toEqual(['a', 'b']);
  });
});
