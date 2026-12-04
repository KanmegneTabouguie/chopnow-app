'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { ApiClientError, apiRaw } from '@/lib/api/api-client';
import { queryKeys } from '@/lib/query/keys';
import type { CatalogueResponse } from '../types';

export type CatalogueState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'ready';
      vendors: CatalogueResponse['vendors'];
      /** True while a `loadMore()` fetch for the next page is in flight. */
      isLoadingMore: boolean;
      /** True when the server reported more vendors beyond what's loaded. */
      hasMore: boolean;
      /** Fetches the next page and appends it to `vendors`. No-op when !hasMore. */
      loadMore: () => void;
    }
  | { status: 'error'; message: string };

// Keep in sync with the backend DEFAULT_PAGE_SIZE. Not strictly required (the
// backend defaults when `limit` is omitted) but sending it explicitly makes the
// page size a frontend decision and keeps the request self-documenting.
const PAGE_SIZE = 20;

/**
 * Fetches /api/catalogue for the given coords, paging through results with
 * keyset (cursor) pagination. Re-fires from page 1 on lat/lng/q change so
 * flipping from the Douala fallback to a real GPS position refetches.
 *
 * Pages are accumulated into a single flat `vendors` array — the consumer feed
 * buckets that pool into its three distance tiers, so pagination is invisible
 * to the layout. Call `loadMore()` (e.g. from a scroll sentinel) to pull the
 * next page.
 *
 * `null` coords keep the hook in `idle` — call `useGeolocation().request()`
 * first to populate them.
 *
 * `q` is the free-text search query — passed through to the backend, which
 * matches vendor name/badge AND menu item names (e.g. "Ndolé" surfaces
 * vendors that serve it). Caller is responsible for debouncing `q` so
 * keystrokes don't each fire a request.
 */
export function useCatalogue(
  coords: { lat: number; lng: number } | null,
  radiusKm = 10,
  q = '',
): CatalogueState {
  const query = useInfiniteQuery({
    queryKey: [...queryKeys.catalogue(), coords?.lat, coords?.lng, radiusKm, q],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({
        lat: String(coords!.lat),
        lng: String(coords!.lng),
        radiusKm: String(radiusKm),
        limit: String(PAGE_SIZE),
      });
      if (q.trim()) params.set('q', q.trim());
      // pageParam is the previous page's nextCursor; undefined on page 1.
      if (pageParam) params.set('cursor', pageParam);
      return apiRaw.get(`/api/v1/catalogue?${params.toString()}`) as Promise<CatalogueResponse>;
    },
    // Page 1 carries no cursor.
    initialPageParam: undefined as string | undefined,
    // Returning undefined tells TanStack Query there's no next page, which
    // flips hasNextPage to false. Older API builds omit nextCursor → stop.
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: !!coords,
    // Catalogue doesn't change often during a session — keep cached for 1 min
    // between refetches so back-nav from a vendor detail is instant.
    staleTime: 60_000,
  });

  if (!coords) return { status: 'idle' };
  if (query.isError) {
    const message =
      query.error instanceof ApiClientError
        ? `Erreur ${query.error.status} — réessaye dans un instant`
        : 'Erreur réseau';
    return { status: 'error', message };
  }
  if (query.data) {
    return {
      status: 'ready',
      vendors: query.data.pages.flatMap((page) => page.vendors),
      isLoadingMore: query.isFetchingNextPage,
      hasMore: query.hasNextPage,
      loadMore: () => {
        // Guard here too (not just in the component) so a double-fire from the
        // scroll sentinel can't stack two in-flight page requests.
        if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
      },
    };
  }
  return { status: 'loading' };
}
