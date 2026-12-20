import type { NostrEvent, NostrFilter, NPool } from '@nostrify/nostrify';
import { getEventHash, verifyEvent } from 'nostr-tools';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * Once one relay has finished answering with something useful, how long the others get
 * to finish too. Without this, one unreachable relay holds every query until its
 * full timeout.
 */
export const STRAGGLER_MS = 2500;

/** Minimum gap between `onEvents` snapshots, so a burst of events is one re-render. */
const FLUSH_MS = 50;

export interface QueryRelaysOpts {
  /** Overall deadline / cancellation. Aborting returns whatever has arrived so far. */
  signal?: AbortSignal;
  /** Override the grace period for slower relays (ms). */
  stragglerMs?: number;
  /**
   * Whether what has arrived is worth settling for. Until this is true, a fast relay
   * that has nothing does not start the clock on the others. Default: any event at all.
   */
  isUseful?: (events: NostrEvent[]) => boolean;
  /** Called with a snapshot of everything so far, while relays are still answering. */
  onEvents?: (events: NostrEvent[]) => void;
}

/** The slot an event occupies: its coordinate if replaceable, otherwise its own id. */
function eventSlot(event: NostrEvent): string {
  const { kind, pubkey, id } = event;
  if (kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000)) return `${kind}:${pubkey}`;
  if (kind >= 30000 && kind < 40000) {
    return `${kind}:${pubkey}:${event.tags.find(([name]) => name === 'd')?.[1] ?? ''}`;
  }
  return id;
}

/** NIP-01 order: newest first, lowest id winning a tie. */
function compareEvents(a: NostrEvent, b: NostrEvent): number {
  return b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** How many events an ids-only query can return at most, or Infinity for any other. */
function maxResults(filters: NostrFilter[]): number {
  const ids = new Set<string>();
  for (const filter of filters) {
    if (!filter.ids) return Infinity;
    for (const id of filter.ids) ids.add(id);
  }
  return ids.size;
}

/**
 * Query several relays at once without letting the slowest one set the pace. Returns
 * deduplicated events, newest first, keeping only the latest version of replaceable ones.
 * Like `NPool.query`, it never throws for relay failures. It finishes when the first of these happens:
 *  - every relay has answered, refused, or failed;
 *  - `stragglerMs` has passed since a relay finished with useful events in hand;
 *  - every requested id has been found (ids-only filters);
 *  - the signal aborts.
 */
export async function queryRelays(
  pool: Pick<NPool, 'relay'>,
  relays: string[],
  filters: NostrFilter[],
  opts: QueryRelaysOpts = {},
): Promise<NostrEvent[]> {
  const { signal, stragglerMs = STRAGGLER_MS, isUseful = (events) => events.length > 0, onEvents } = opts;

  const urls = [...new Set(relays)];
  if (urls.length === 0 || signal?.aborted) return [];

  const slots = new Map<string, NostrEvent>();
  const snapshot = () => [...slots.values()].sort(compareEvents);
  const limit = maxResults(filters);

  const controller = new AbortController();
  let stragglerTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  await new Promise<void>((finish) => {
    signal?.addEventListener('abort', () => finish(), { once: true, signal: controller.signal });

    const add = (event: NostrEvent) => {
      const slot = eventSlot(event);
      const current = slots.get(slot);
      if (current && compareEvents(current, event) <= 0) return;
      slots.set(slot, event);
      if (slots.size >= limit) return finish();
      if (onEvents) {
        flushTimer ??= setTimeout(() => {
          flushTimer = undefined;
          onEvents(snapshot());
        }, FLUSH_MS);
      }
    };

    const readRelay = async (url: string) => {
      for await (const msg of pool.relay(url).req(filters, { signal: controller.signal })) {
        if (msg[0] === 'EVENT') add(msg[2]);
        if (msg[0] === 'CLOSED') return;
        if (msg[0] === 'EOSE') {
          if (!stragglerTimer && isUseful(snapshot())) stragglerTimer = setTimeout(finish, stragglerMs);
          return;
        }
      }
    };

    // A relay that fails or has a bad URL just counts as done.
    void Promise.all(urls.map((url) => readRelay(url).catch(() => {}))).then(() => finish());
  });

  clearTimeout(stragglerTimer);
  clearTimeout(flushTimer);
  controller.abort();
  return snapshot();
}

/**
 * A `verifyEvent` that checks each signature once, however many relays send the event.
 * Signature checks cost about 2ms each on a fast desktop and relays overlap heavily.
 * A repeat still has its hash recomputed, so a relay can't reuse a known id for
 * different content.
 */
export function createCachedVerifier(verify: (event: NostrEvent) => boolean = verifyEvent) {
  const verified = new Set<string>();
  return (event: NostrEvent): boolean => {
    if (verified.has(event.id)) return getEventHash(event) === event.id;
    if (!verify(event)) return false;
    verified.add(event.id);
    return true;
  };
}

// ---- Showing partial results through react-query ----

/**
 * `updatedAt` for partial data: long past, so it always counts as stale. If the page is
 * reloaded mid-load, the persisted partial is refetched instead of trusted as fresh.
 */
const PARTIAL_UPDATED_AT = 1;

/**
 * Returns a function that shows partial results for a query that is still fetching. It does
 * nothing when the query already had complete data, because replacing a full cached list
 * with a half-loaded one would make items vanish and come back.
 */
export function partialPublisher<T>(queryClient: QueryClient, queryKey: QueryKey): (data: T) => void {
  const hadData = (queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0) > PARTIAL_UPDATED_AT;
  return (data) => {
    if (!hadData) queryClient.setQueryData<T>(queryKey, data, { updatedAt: PARTIAL_UPDATED_AT });
  };
}

/**
 * True while a query has no complete answer yet, so "nothing here" can't be concluded.
 * False during a background refresh of complete data.
 */
export function isAwaitingFullResult(query: { isFetching: boolean; dataUpdatedAt: number }): boolean {
  return query.isFetching && query.dataUpdatedAt <= PARTIAL_UPDATED_AT;
}
