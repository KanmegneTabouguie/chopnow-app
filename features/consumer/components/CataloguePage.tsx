'use client';

import dynamic from 'next/dynamic';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/features/auth/hooks/useCurrentUser';
import { useCatalogue } from '../hooks/useCatalogue';
import { resolveCoords, useGeolocation } from '../hooks/useGeolocation';
import { VendorCard } from './VendorCard';
import { VendorRiderEntryBand } from './VendorRiderEntryBand';
import { VendorCardSkeleton } from './VendorCardSkeleton';
import { HomeHeader } from './HomeHeader';

// Lazy-load: GpsHelpDialog renders only when geo permission is denied.
// Deferring saves ~5 KB on the initial catalogue chunk for the common
// case (user grants location), and the dialog itself isn't rendered
// until showGpsHelp flips to true anyway.
const GpsHelpDialog = dynamic(
  () => import('./GpsHelpDialog').then((m) => ({ default: m.GpsHelpDialog })),
  { ssr: false },
);
import { SearchBar } from './SearchBar';
import { CategoryRail, CATEGORIES, type CategoryId } from './CategoryRail';
import { ConsumerPushPermissionBanner } from './ConsumerPushPermissionBanner';
import { PromoCard } from './PromoCard';
import { SectionHeader } from './SectionHeader';
import { FilterSheet, type FilterState } from './FilterSheet';
import type { VendorCard as VendorCardType } from '../types';

/**
 * Story 2.5 — consumer home feed at /restaurants.
 *
 * Editorial composition (Phase 2 redesign — Sugar Art Palier 4 brand):
 *   1. HomeHeader: location pill + oversized greeting + bell
 *   2. SearchBar: client-side filter on name/badge
 *   3. CategoryRail: 6 chips, also a name/badge substring filter
 *   4. PromoCard: time-of-day editorial card
 *   5. SectionHeader + vendor cards: "Près de toi", "Un peu plus loin",
 *      and (collapsed by default) "Tout Douala".
 *
 * Geolocation flow:
 *   - Request once on mount.
 *   - Fall back to Douala center if denied / unsupported (Story 3.15).
 *   - Catalogue refetches when coords change.
 */
// Plan labels resolved at render time via useTranslations (Consumer namespace).
// Keys: nearbyHeading/nearbySubtitle, midHeading/midSubtitle, allDoualaHeading/allDoualaSubtitle.

// URL params we sync the filter state to. `q` for query (matches conventions
// across search engines + most marketplaces), `cat` for category (short, no
// ambiguity vs. category-tag). Persisting these lets users share a curated
// view (e.g. "all the grillades I can see") AND refreshing keeps the filter.
const URL_PARAM_QUERY = 'q';
const URL_PARAM_CATEGORY = 'cat';
// 350ms — long enough that we don't push N URL updates per keystroke, short
// enough that the URL is correct by the time the user taps Share.
const URL_DEBOUNCE_MS = 350;

function readCategoryFromParams(params: URLSearchParams): CategoryId {
  const raw = params.get(URL_PARAM_CATEGORY);
  if (!raw) return 'all';
  const known = CATEGORIES.find((c) => c.id === raw);
  return known ? known.id : 'all';
}

export function CataloguePage() {
  const t = useTranslations('Consumer');
  const tCommon = useTranslations('Common');
  const geo = useGeolocation();
  const user = useCurrentUser();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Hydrate from URL on first render so a deep-link like
  // /restaurants?q=ndolé&cat=local renders the filtered view immediately.
  const [query, setQuery] = React.useState(() => searchParams.get(URL_PARAM_QUERY) ?? '');
  // Debounced copy of `query` sent to the catalogue API (matches vendor
  // name/badge AND menu item names server-side). Kept separate from `query`
  // so the input stays instantly responsive while the network call waits
  // for the user to pause typing.
  const [debouncedQuery, setDebouncedQuery] = React.useState(query);
  const [category, setCategory] = React.useState<CategoryId>(() =>
    readCategoryFromParams(new URLSearchParams(searchParams.toString())),
  );
  const [openNow, setOpenNow] = React.useState(false);
  const [showFilter, setShowFilter] = React.useState(false);
  const [showPlan3, setShowPlan3] = React.useState(false);
  const [showGpsHelp, setShowGpsHelp] = React.useState(false);

  // Sync state → URL. Debounced for `query` so each keystroke doesn't push
  // a separate URL update. `category` writes synchronously through the same
  // path because debouncing it would feel laggy.
  React.useEffect(() => {
    const handle = setTimeout(() => {
      const next = new URLSearchParams(searchParams.toString());
      const trimmed = query.trim();
      setDebouncedQuery(trimmed);
      if (trimmed) next.set(URL_PARAM_QUERY, trimmed);
      else next.delete(URL_PARAM_QUERY);
      if (category !== 'all') next.set(URL_PARAM_CATEGORY, category);
      else next.delete(URL_PARAM_CATEGORY);
      const nextSearch = next.toString();
      const currentSearch = searchParams.toString();
      if (nextSearch === currentSearch) return;
      // replace() rather than push() so the back button doesn't churn
      // through every keystroke or chip tap. { scroll: false } keeps the
      // user at their current scroll position (else the URL change snaps
      // them to top of /restaurants which is jarring mid-browse).
      router.replace(nextSearch ? `${pathname}?${nextSearch}` : pathname, { scroll: false });
    }, URL_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [query, category, pathname, router, searchParams]);

  // Pull the user's first word from displayName for the home greeting. Splits
  // on whitespace so multi-word display names render as just "Kouamé" in the
  // greeting rather than "Kouamé Nguele Mbappé". Empty / whitespace-only
  // names fall back to null so the greeting renders without a name.
  const firstName =
    user.status === 'authenticated' ? user.user.displayName?.trim().split(/\s+/)[0] || null : null;

  React.useEffect(() => {
    if (geo.status === 'idle') geo.request();
  }, [geo]);

  // `resolveCoords` is the single source of truth for "what coordinates
  // do we query the catalogue with?":
  //   - real GPS coords when they fall inside the Douala service-area bbox
  //   - DOUALA_FALLBACK when the browser denied / can't geolocate / OR
  //     when the geolocated point lands outside the service area (user
  //     is in Paris on a test sandbox, traveling, behind a VPN, etc.)
  //   - null while the prompt is still pending — the query is suspended.
  //
  // Catching the "out-of-zone" case is what fixes the empty-catalogue
  // bug where 3 seeded Bonamoussadi vendors looked invisible to anyone
  // not physically in Douala.
  const resolved = React.useMemo(() => resolveCoords(geo), [geo]);
  const coords = resolved.coords;
  const coordsSource = resolved.source;

  const catalogue = useCatalogue(coords, 10, debouncedQuery);

  // Pre-bucket by plan, then apply the client-side category filter on each
  // bucket. The free-text query is already applied server-side (matches
  // vendor name/badge AND menu item names — see useCatalogue). Filtering at
  // the bucket level (not before) keeps the empty section copy ("aucun
  // vendeur ouvert dans ton quartier") meaningful.
  const buckets = React.useMemo(() => {
    if (catalogue.status !== 'ready') {
      return { 1: [] as VendorCardType[], 2: [] as VendorCardType[], 3: [] as VendorCardType[] };
    }
    const cat = CATEGORIES.find((c) => c.id === category);
    const matches = (v: VendorCardType) => {
      if (openNow && !v.isOpenNow) return false;
      if (cat && cat.match.length > 0) {
        const hay = `${v.name} ${v.badge ?? ''}`.toLowerCase();
        if (!cat.match.some((m) => hay.includes(m))) return false;
      }
      return true;
    };
    const out = { 1: [] as VendorCardType[], 2: [] as VendorCardType[], 3: [] as VendorCardType[] };
    for (const v of catalogue.vendors) {
      if (matches(v)) out[v.plan].push(v);
    }
    return out;
  }, [catalogue, category, openNow]);

  // Auto-expand the "Tout Douala" bucket when the two closer buckets are
  // empty but vendors exist further out. Avoids the bad first impression of
  // two stacked "Aucun vendeur" cards before the consumer discovers the
  // "Voir tout Douala" button below.
  const autoExpandPlan3 =
    catalogue.status === 'ready' &&
    buckets[1].length === 0 &&
    buckets[2].length === 0 &&
    buckets[3].length > 0;
  const effectiveShowPlan3 = showPlan3 || autoExpandPlan3;

  const totalAll = buckets[1].length + buckets[2].length + buckets[3].length;
  const hasActiveFilter = query.length > 0 || category !== 'all' || openNow;

  return (
    <main className="relative min-h-dvh bg-chop-warm text-chop-ink">
      {/* paper grain — 3% noise overlay for editorial feel */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 z-0 opacity-[0.035] mix-blend-overlay"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg viewBox='0 0 512 512' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")",
        }}
      />

      <div className="relative z-10 mx-auto max-w-md pb-8 md:max-w-3xl lg:max-w-6xl xl:max-w-7xl">
        <HomeHeader
          geo={geo}
          coordsSource={coordsSource}
          firstName={firstName}
          onLocationClick={() => {
            if (geo.status === 'denied' || geo.status === 'unsupported') setShowGpsHelp(true);
            else geo.request();
          }}
        />

        <SearchBar
          value={query}
          onChange={setQuery}
          onFilterClick={() => setShowFilter(true)}
          isFilterActive={openNow}
        />

        <CategoryRail selected={category} onChange={setCategory} />

        {/* Active-filter result count — shows how many vendors survived the current
            filters and offers a one-tap escape hatch back to the unfiltered list. */}
        {catalogue.status === 'ready' && hasActiveFilter ? (
          <div className="flex items-center justify-between px-5 pt-4 md:px-8 lg:px-12">
            <p className="text-[13px] font-semibold text-chop-ink-secondary">
              {t('filterResults', { count: totalAll })}
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setCategory('all');
                setOpenNow(false);
              }}
              className="text-[13px] font-semibold text-chop-red underline-offset-2 hover:underline"
            >
              {t('clearFilters')}
            </button>
          </div>
        ) : null}

        <PromoCard />

        {/* Loading + error states keep the editorial frame; we don't blow the
            page away to a centered spinner. */}
        {catalogue.status === 'loading' || geo.status === 'requesting' ? (
          <SectionHeaderSkeleton />
        ) : null}

        {catalogue.status === 'error' ? (
          <div className="mx-5 mt-6 rounded-2xl border border-divider bg-chop-card-white p-4 text-sm md:mx-8 lg:mx-12">
            <p className="font-semibold text-chop-danger">{catalogue.message}</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => geo.request()}>
              {tCommon('retry')}
            </Button>
          </div>
        ) : null}

        {geo.status === 'denied' || geo.status === 'unsupported' ? (
          <div className="mx-5 mt-4 rounded-2xl bg-chop-surface-gray px-4 py-3 text-[12px] font-medium text-chop-ink-secondary md:mx-8 lg:mx-12">
            {t('approxLocation')}{' '}
            {geo.status === 'denied' ? (
              <button
                type="button"
                className="font-semibold text-chop-red underline-offset-2 hover:underline"
                onClick={() => setShowGpsHelp(true)}
              >
                {t('enableLocation')}
              </button>
            ) : (
              <span>{t('geolocationUnsupported')}</span>
            )}
          </div>
        ) : null}

        {catalogue.status === 'ready' ? (
          <>
            {autoExpandPlan3 ? (
              // Both near buckets are empty but vendors exist in Tout Douala —
              // collapse the per-bucket empty cards into a single context line
              // so the user doesn't see two stacked "Aucun vendeur" messages
              // before reaching real content. The Section 3 below carries the
              // actual catalogue.
              <p className="mx-5 mt-5 rounded-xl bg-chop-surface-gray px-4 py-3 text-[12px] font-medium text-chop-ink-secondary md:mx-8 lg:mx-auto lg:max-w-3xl lg:px-5">
                {t('emptyNoneInZone')}
              </p>
            ) : (
              <>
                <Section
                  title={t('nearbyHeading')}
                  subtitle={t('nearbySubtitle')}
                  vendors={buckets[1]}
                  emptyMessage={t('emptyNearby')}
                />
                <Section
                  title={t('midHeading')}
                  subtitle={t('midSubtitle')}
                  vendors={buckets[2]}
                  emptyMessage={t('emptyMid')}
                />
              </>
            )}

            {/* Contextual push opt-in. Sits after the first content tier so
                the user sees restaurants before being asked for permission.
                Self-gated: only surfaces from the 2nd page-view onwards,
                only when permission isn't already decided, with a 30-day
                dismissal TTL. Renders null in the common case. */}
            <div className="mx-5 mt-4 md:mx-8 lg:mx-12 lg:max-w-2xl">
              <ConsumerPushPermissionBanner />
            </div>

            {effectiveShowPlan3 ? (
              <Section
                title={t('allDoualaHeading')}
                subtitle={t('allDoualaSubtitle')}
                vendors={buckets[3]}
                emptyMessage={t('emptyAllDouala')}
              />
            ) : buckets[3].length > 0 ? (
              <div className="px-5 pt-6 md:px-8 lg:px-12">
                <Button variant="outline" className="w-full" onClick={() => setShowPlan3(true)}>
                  {t('viewAllDouala', { count: buckets[3].length })}
                </Button>
              </div>
            ) : null}

            {totalAll === 0 ? (
              <EmptyAll
                hasQueryOrCategory={hasActiveFilter}
                onClear={() => {
                  setQuery('');
                  setCategory('all');
                  setOpenNow(false);
                }}
                isLocationApproximate={coordsSource === 'unavailable'}
                onShowGpsHelp={() => setShowGpsHelp(true)}
              />
            ) : null}

            {/* Infinite scroll — pulls the next page of vendors into the pool
                as the user nears the bottom. The three sections above re-bucket
                the grown pool automatically. Only armed when the server says
                more pages exist (hasMore), so it's a no-op at pilot scale where
                a single page covers the whole micro-zone. Plan 3 is collapsed
                by default, so auto-loading only kicks in once the user has
                opted into browsing all of Douala. */}
            <InfiniteScrollSentinel
              enabled={catalogue.hasMore && effectiveShowPlan3}
              loading={catalogue.isLoadingMore}
              onReach={catalogue.loadMore}
            />
          </>
        ) : null}

        {/* Discovery for non-consumers — sits at the very bottom of the
            feed so it doesn't compete with the catalogue, but is always
            present so a brand-new PWA user (who bypassed the splash's
            role picker) still finds the vendor / rider onboarding. */}
        <VendorRiderEntryBand />
      </div>

      <FilterSheet
        open={showFilter}
        onClose={() => setShowFilter(false)}
        filters={{ openNow }}
        onApply={(next: FilterState) => setOpenNow(next.openNow)}
      />

      {showGpsHelp ? <GpsHelpDialog onClose={() => setShowGpsHelp(false)} /> : null}
    </main>
  );
}

// Default per-section render window. At 8 cards, a typical 320×568 phone
// shows ~2.5 cards above the fold and the rest scroll into view — enough
// to feel "full" without paying the DOM cost of rendering 30+ <VendorCard>
// trees up-front (each card is an image + 4 text rows + gradient ribbons,
// non-trivial). 8 was chosen because it also fills 2 full rows on the
// xl 4-column grid without an awkward half-row.
const SECTION_INITIAL_LIMIT = 8;

function Section({
  title,
  subtitle,
  vendors,
  emptyMessage,
}: {
  title: string;
  subtitle: string;
  vendors: VendorCardType[];
  emptyMessage: string;
}) {
  const t = useTranslations('Consumer');
  const [expanded, setExpanded] = React.useState(false);
  // When the underlying list shrinks below the window (filter narrowed),
  // the "Voir plus" button just stops rendering — no effect needed to
  // reset `expanded`. The stale-true state is harmless because
  // `visible` and `vendors` are identical when there's nothing to hide.
  const visible = expanded ? vendors : vendors.slice(0, SECTION_INITIAL_LIMIT);
  const hiddenCount = vendors.length - visible.length;

  return (
    <section>
      <SectionHeader title={title} subtitle={subtitle} />
      {vendors.length === 0 ? (
        <p className="mx-5 rounded-2xl bg-chop-surface-gray px-4 py-5 text-center text-[13px] font-medium text-chop-ink-secondary md:mx-8 lg:mx-12">
          {emptyMessage}
        </p>
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-4 px-5 sm:grid-cols-2 md:grid-cols-3 md:px-8 lg:grid-cols-3 lg:gap-5 lg:px-12 xl:grid-cols-4 xl:gap-6">
            {visible.map((v) => (
              <li key={v.id}>
                <VendorCard vendor={v} />
              </li>
            ))}
          </ul>
          {hiddenCount > 0 ? (
            <div className="px-5 pt-4 md:px-8 lg:px-12">
              <Button
                variant="outline"
                size="sm"
                className="w-full"
                onClick={() => setExpanded(true)}
              >
                {t('viewMoreCount', { count: hiddenCount })}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * Invisible 1px marker at the foot of the feed. When the browser scrolls it
 * into view (within a 400px margin, so the next page is already loading before
 * the user hits the very bottom) it calls `onReach`. Re-arms automatically: if
 * the freshly-loaded page leaves the sentinel still on screen, the observer
 * fires again and chains to the next page.
 *
 * `enabled` gates the observer entirely — once there are no more pages we tear
 * it down so it can't keep calling a no-op `onReach`.
 */
function InfiniteScrollSentinel({
  onReach,
  enabled,
  loading,
}: {
  onReach: () => void;
  enabled: boolean;
  loading: boolean;
}) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  // Keep the latest onReach in a ref so the observer effect doesn't re-subscribe
  // on every parent render (loadMore is a fresh closure each time). Updated in
  // an effect — assigning a ref during render is a React anti-pattern.
  const onReachRef = React.useRef(onReach);
  React.useEffect(() => {
    onReachRef.current = onReach;
  }, [onReach]);

  React.useEffect(() => {
    if (!enabled) return;
    const node = ref.current;
    if (!node) return;
    // IntersectionObserver is unavailable in jsdom/SSR; bail quietly.
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onReachRef.current();
      },
      { rootMargin: '400px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled]);

  return (
    <div ref={ref} aria-hidden className="h-px w-full">
      {loading ? (
        <div className="flex justify-center py-6">
          <span
            className="h-5 w-5 animate-spin rounded-full border-2 border-chop-ink-secondary/30 border-t-chop-red"
            role="status"
          />
        </div>
      ) : null}
    </div>
  );
}

function SectionHeaderSkeleton() {
  // Match the loaded layout: section-header line + the same responsive
  // grid (1 / 2 / 3 / 4 cols) so the transition to data is a content
  // swap, not a layout shift. Six skeletons cover at least one full
  // row on every breakpoint up to xl.
  return (
    <div className="space-y-4 px-5 pt-7 md:px-8 lg:px-12">
      <div className="h-8 w-2/3 animate-pulse rounded-md bg-chop-surface-gray" />
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 lg:gap-5 xl:grid-cols-4 xl:gap-6">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <li key={i} style={{ animationDelay: `${i * 80}ms` }}>
            <VendorCardSkeleton />
          </li>
        ))}
      </ul>
    </div>
  );
}

function EmptyAll({
  hasQueryOrCategory,
  onClear,
  isLocationApproximate,
  onShowGpsHelp,
}: {
  hasQueryOrCategory: boolean;
  onClear: () => void;
  isLocationApproximate?: boolean;
  onShowGpsHelp?: () => void;
}) {
  const t = useTranslations('Consumer');
  return (
    <div className="mx-5 mt-6 rounded-3xl bg-chop-card-white p-8 text-center shadow-card md:mx-8 lg:mx-12">
      <div className="text-5xl">{hasQueryOrCategory ? '🔍' : '🍽️'}</div>
      <h3 className="mt-3 text-[18px] font-extrabold tracking-tight">
        {hasQueryOrCategory ? t('emptyFilterTitle') : t('emptyAllTitle')}
      </h3>
      <p className="mx-auto mt-1 max-w-[260px] text-[13px] font-medium text-chop-ink-secondary">
        {hasQueryOrCategory ? t('emptyFilterBody') : t('emptyAllBody')}
      </p>
      {hasQueryOrCategory ? (
        <Button variant="outline" size="sm" className="mt-4" onClick={onClear}>
          {t('clearFilters')}
        </Button>
      ) : isLocationApproximate && onShowGpsHelp ? (
        // No vendors found and we're using the Douala fallback — activating GPS
        // may reveal vendors that are actually nearby.
        <Button variant="outline" size="sm" className="mt-4" onClick={onShowGpsHelp}>
          {t('enableLocation')}
        </Button>
      ) : null}
    </div>
  );
}
