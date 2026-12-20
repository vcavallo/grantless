import { useNostr } from '@nostrify/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAppContext } from '@/hooks/useAppContext';
import { getActiveRelays } from '@/lib/relays';
import { isAwaitingFullResult, partialPublisher, queryRelays } from '@/lib/relayQuery';
import { applicantCurationLists, type CurationList } from '@/lib/grantless';

export type CurationListsStatus = 'loading' | 'ready' | 'empty' | 'error';

export interface ApplicantCurationListsResult {
  /** All `grantless-applicants` curation lists found on the relay(s). */
  lists: CurationList[];
  status: CurationListsStatus;
  /** Still hearing from relays for the first time: a missing list may yet arrive. */
  isPartial: boolean;
  /** The relays this lookup queried (the configured, overridable set). */
  relays: string[];
}

/**
 * Fetch the `grantless-applicants` trusted lists (kind 30392) from the configured
 * relay set in a single query. The component derives the curator picker (distinct
 * observers) and the selected curator's applicants from these lists.
 *
 * `observer`/`source-tag` aren't relay-indexed, so we fetch 30392s (bounded by a
 * limit) and filter client-side via `applicantCurationLists` — the source of
 * truth per the epic. An exact `#d` fast-path is a possible later optimization.
 */
export function useApplicantCurationLists(): ApplicantCurationListsResult {
  const { nostr } = useNostr();
  const { config, presetRelays } = useAppContext();
  const relays = getActiveRelays(config, presetRelays);

  const queryClient = useQueryClient();
  const queryKey = ['grantless-applicant-lists', relays];

  const query = useQuery({
    queryKey,
    queryFn: async (c) => {
      const signal = AbortSignal.any([c.signal, AbortSignal.timeout(8000)]);
      const publish = partialPublisher<CurationList[]>(queryClient, queryKey);
      const events = await queryRelays(nostr, relays, [{ kinds: [30392], limit: 500 }], {
        signal,
        // Relays carry many unrelated 30392s; those alone aren't an answer.
        isUseful: (soFar) => applicantCurationLists(soFar).length > 0,
        onEvents: (soFar) => {
          const lists = applicantCurationLists(soFar);
          if (lists.length > 0) publish(lists);
        },
      });
      return applicantCurationLists(events);
    },
    staleTime: 30_000,
    retry: false,
  });

  const isPartial = isAwaitingFullResult(query);

  if (query.isLoading) {
    return { lists: [], status: 'loading', isPartial, relays };
  }
  if (query.isError || query.data == null) {
    return { lists: [], status: 'error', isPartial, relays };
  }
  if (query.data.length === 0) {
    return { lists: [], status: 'empty', isPartial, relays };
  }
  return { lists: query.data, status: 'ready', isPartial, relays };
}
