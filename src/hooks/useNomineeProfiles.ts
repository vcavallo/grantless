import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { NSchema as n, type NostrEvent, type NostrMetadata } from '@nostrify/nostrify';
import { partialPublisher, queryRelays } from '@/lib/relayQuery';

/** Parse the latest kind-0 of each pubkey, skipping unparseable metadata. */
function parseProfiles(events: NostrEvent[]): Map<string, NostrMetadata> {
  const profiles = new Map<string, NostrMetadata>();
  for (const event of events) {
    try {
      profiles.set(event.pubkey, n.json().pipe(n.metadata()).parse(event.content));
    } catch {
      // The card falls back to the npub.
    }
  }
  return profiles;
}

/**
 * Batch-fetch kind-0 profiles for a set of nominee pubkeys from the given
 * relays (typically the pasted list's relay hints ∪ the configured set, since
 * a nominee's profile often lives on a different relay than the app's default —
 * e.g. purplepag.es). One query for all nominees, returning a pubkey→metadata
 * map. Avoids N separate `useAuthor` lookups against only the configured relay.
 */
export function useNomineeProfiles(pubkeys: string[], relays: string[]) {
  const { nostr } = useNostr();
  const queryClient = useQueryClient();
  const authors = [...pubkeys].sort();
  const queryKey = ['nominee-profiles', authors, relays];

  return useQuery({
    queryKey,
    queryFn: async (c) => {
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(8000)]);
      const publish = partialPublisher<Map<string, NostrMetadata>>(queryClient, queryKey);
      const events = await queryRelays(nostr, relays, [{ kinds: [0], authors }], {
        signal,
        onEvents: (soFar) => publish(parseProfiles(soFar)),
      });
      return parseProfiles(events);
    },
    // Keep names already on screen while a longer list of pubkeys loads.
    placeholderData: (previous) => previous,
    enabled: authors.length > 0,
    staleTime: 60_000,
  });
}
