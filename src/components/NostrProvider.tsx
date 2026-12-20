import React, { useEffect, useRef } from 'react';
import { NostrEvent, NPool, NRelay1 } from '@nostrify/nostrify';
import { NostrContext } from '@nostrify/react';
import { useQueryClient } from '@tanstack/react-query';
import { useAppContext } from '@/hooks/useAppContext';
import { RelayMode } from '@/contexts/AppContext';
import { createCachedVerifier, queryRelays } from '@/lib/relayQuery';

interface NostrProviderProps {
  children: React.ReactNode;
}

const NostrProvider: React.FC<NostrProviderProps> = (props) => {
  const { children } = props;
  const { config, presetRelays } = useAppContext();

  const queryClient = useQueryClient();

  // Create NPool instance only once
  const pool = useRef<NPool | undefined>(undefined);

  // Use refs so the pool always has the latest data
  const relayModeRef = useRef<RelayMode>(config.relayMode ?? 'default');
  const customRelayRef = useRef<string | undefined>(config.customRelay);
  const userRelaysRef = useRef<string[] | undefined>(config.userRelays);
  const presetRelaysRef = useRef(presetRelays);

  // Update refs when config changes
  useEffect(() => {
    relayModeRef.current = config.relayMode ?? 'default';
    customRelayRef.current = config.customRelay;
    userRelaysRef.current = config.userRelays;
    presetRelaysRef.current = presetRelays;
    queryClient.resetQueries();
  }, [config.relayMode, config.customRelay, config.userRelays, presetRelays, queryClient]);

  // Helper function to get the active relay list based on mode
  const getActiveRelays = (): string[] => {
    const mode = relayModeRef.current;

    if (mode === 'custom' && customRelayRef.current) {
      // Custom mode: only use the single custom relay
      return [customRelayRef.current];
    }

    if (mode === 'user' && userRelaysRef.current && userRelaysRef.current.length > 0) {
      // User mode: use all user's NIP-65 relays
      return userRelaysRef.current;
    }

    // Default mode: use all preset relays
    return (presetRelaysRef.current ?? []).map(({ url }) => url);
  };

  // Initialize NPool only once
  if (!pool.current) {
    const verifyEvent = createCachedVerifier();
    const nostr = new NPool({
      open(url: string) {
        return new NRelay1(url, { verifyEvent });
      },
      reqRouter(filters) {
        const relays = getActiveRelays();
        return new Map(relays.map(url => [url, filters]));
      },
      eventRouter(_event: NostrEvent) {
        return getActiveRelays();
      },
    });

    // NPool's own query waits for every relay, so one that is down holds each query
    // until it times out. Ours moves on once the relays that are up have answered.
    nostr.query = (filters, opts) =>
      queryRelays(nostr, opts?.relays ?? getActiveRelays(), filters, { signal: opts?.signal });

    // Start connecting now, while the page's own code is still downloading.
    for (const url of getActiveRelays()) {
      try {
        nostr.relay(url);
      } catch {
        // Malformed relay URL in the user's settings; queries skip it too.
      }
    }

    pool.current = nostr;
  }

  return (
    <NostrContext.Provider value={{ nostr: pool.current }}>
      {children}
    </NostrContext.Provider>
  );
};

export default NostrProvider;
