import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, EmptyState, PageHeader, cn, plural } from '../components/ui';
import type { ProjectSummary } from '../lib/project-index';
import type { Machine, SessionSummary, TimelineGroup } from '../lib/types';
import { SelectableRow } from './timeline/SelectableRow';
import { SelectionBar } from './timeline/SelectionBar';
import { SessionRow, friendlyDate } from './timeline/SessionRow';
import { useRowSelection } from './timeline/use-row-selection';
import { TimelineFilters, type Filters, NO_FILTERS, sourceOptions, workspaceOptions } from './timeline/TimelineFilters';
import { useFilteredSessions, type LoadFiltered } from './timeline/use-filtered-sessions';
import { useListKeys } from './timeline/use-list-keys';
import { useSessionFacets, type LoadFacets } from './timeline/use-session-facets';

type TimelineItem =
  | { type: 'date'; key: string; date: string; count: number }
  | { type: 'session'; key: string; session: SessionSummary };

const ROW = 96;
const DAY = 38;

export function TimelineView({ groups, machines, archived, asOf, selectedId, initialSource, onOpen, onSelect, onPrefetch, onConnect, onImport, hasMore, loadingMore, onLoadMore, loadFiltered, loadFacets, projects: knownProjects, onCollectionsChanged, onOpenCollection, banner }: {
  /** The archive's projects with the reader's settings, once loaded. */
  projects?: ProjectSummary[] | null | undefined;
  groups: TimelineGroup[];
  machines: Machine[];
  /** Sessions in the archive, counted by the server rather than by this page. */
  archived: number;
  /** When the archive was loaded, so "today" is not read during render. */
  asOf: number;
  /** The session the address names, shown beside the list. */
  selectedId?: string | undefined;
  onOpen: (session: SessionSummary) => void;
  /** Moving with j and k: shows the session without adding a history entry. */
  onSelect?: (session: SessionSummary) => void;
  onPrefetch?: (sessionId: string) => void;
  onConnect: () => void;
  onImport?: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => Promise<void>;
  /** An agent chosen in the sidebar. The caller remounts the list to apply it. */
  initialSource?: string | undefined;
  /** Where a filtered page comes from. The archive's session list by default. */
  loadFiltered?: LoadFiltered | undefined;
  /** Where the filter options come from. The archive's facets by default. */
  loadFacets?: LoadFacets | undefined;
  /** Sessions were added to a collection from the selection bar. */
  onCollectionsChanged?: (() => void) | undefined;
  onOpenCollection?: ((collectionId: string) => void) | undefined;
  /** Shown above the list, such as the reminder to finish setting up. */
  banner?: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [filters, setFilters] = useState<Filters>(() => (initialSource ? { ...NO_FILTERS, source: initialSource } : NO_FILTERS));
  const machineNames = useMemo(() => new Map(machines.map((machine) => [machine.id, machine.name])), [machines]);

  const facets = useSessionFacets(loadFacets);
  const sessions = useMemo(() => groups.flatMap((group) => group.sessions), [groups]);
  // Projects by name, and the folders each is made of, for the filter.
  const projects = useMemo(() => workspaceOptions(sessions, filters.workspace, facets, knownProjects), [sessions, filters.workspace, facets, knownProjects]);
  // With a filter on, the archive answers it, so older sessions are not missed.
  const filtered = useFilteredSessions(filters, loadFiltered, projects.paths);
  const listed = filtered.active ? filtered.groups : groups;
  const more = useMemo(() => (filtered.active
    ? { hasMore: filtered.hasMore, loadingMore: filtered.loadingMore, onLoadMore: filtered.loadMore }
    : { hasMore, loadingMore, onLoadMore }), [filtered.active, filtered.hasMore, filtered.loadingMore, filtered.loadMore, hasMore, loadingMore, onLoadMore]);

  const seen = useMemo(() => [...sessions, ...filtered.groups.flatMap((group) => group.sessions)], [sessions, filtered.groups]);
  const sources = useMemo(() => sourceOptions(machines, seen, filters.source, facets), [machines, seen, filters.source, facets]);
  const items = useMemo<TimelineItem[]>(() => listed.flatMap((group) => [
    { type: 'date' as const, key: `date-${group.date}`, date: group.date, count: group.sessions.length },
    ...group.sessions.map((session) => ({ type: 'session' as const, key: session.id, session })),
  ]), [listed]);

  const order = useMemo(() => items.flatMap((item) => (item.type === 'session' ? [item.session.id] : [])), [items]);
  const selection = useRowSelection(order);

  const stickyIndexes = useMemo(() => items.flatMap((item, index) => (item.type === 'date' ? [index] : [])), [items]);
  const activeSticky = useRef(0);
  const rangeExtractor = useCallback((range: Range) => {
    activeSticky.current = [...stickyIndexes].reverse().find((index) => range.startIndex >= index) ?? 0;
    return [...new Set([activeSticky.current, ...defaultRangeExtractor(range)])].sort((left, right) => left - right);
  }, [stickyIndexes]);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    // Rows are two or three lines, measured once drawn.
    estimateSize: (index) => (items[index]?.type === 'date' ? DAY : ROW),
    overscan: 12,
    rangeExtractor,
  });

  const selectedIndex = useMemo(() => {
    const index = items.findIndex((item) => item.type === 'session' && item.session.id === selectedId);
    return index < 0 ? null : index;
  }, [items, selectedId]);

  const sessionAt = useCallback((index: number) => {
    const item = items[index];
    return item?.type === 'session' ? item.session : undefined;
  }, [items]);

  useListKeys({
    count: items.length,
    isSelectable: (index) => sessionAt(index) !== undefined,
    containerRef: scrollRef,
    scrollTo: (index) => virtualizer.scrollToIndex(index, { align: 'auto' }),
    selected: selectedIndex,
    onMove: (index) => {
      const session = sessionAt(index);
      if (session) (onSelect ?? onOpen)(session);
    },
  });

  // The transcripts either side of the selection are fetched before they are
  // asked for, so j and k never wait on the network. The cache fetches one at
  // a time and serves the newest wish first, so the next row goes first and
  // the previous one second.
  useEffect(() => {
    if (selectedIndex === null || !onPrefetch) return;
    for (const offset of [1, 2, -1]) {
      const neighbour = sessionAt(selectedIndex + offset) ?? sessionAt(selectedIndex + offset * 2);
      if (neighbour) onPrefetch(neighbour.id);
    }
  }, [selectedIndex, sessionAt, onPrefetch]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const onScroll = () => {
      const nearEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 240;
      if (nearEnd && more.hasMore && !more.loadingMore) void more.onLoadMore();
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, [more]);

  const shown = filtered.active && !filtered.loading ? filtered.total : null;
  const noMatch = filtered.loading ? 'Loading matching sessions.' : filtered.error ?? 'No sessions match these filters.';

  return (
    <div className="timeline-page">
      <div className="list-top">
        <PageHeader title="Sessions" count={plural(archived, 'session')}>
          {onImport ? <Button size="sm" variant="ghost" onClick={onImport}>Import</Button> : null}
        </PageHeader>
        {banner}
        {/* Filters over an empty archive are controls with one option each. */}
        {sessions.length === 0 ? null : (
          <TimelineFilters sources={sources} workspaces={projects.options} filters={filters} onChange={setFilters} shown={shown} />
        )}
      </div>

      {sessions.length === 0 ? (
        <EmptyState
          title="No sessions yet."
          body={machines.length > 0
            ? <>A computer is connected. Uploaded sessions appear here as the archive processes them.</>
            : <>Install the desktop app, or run <code>npx memoar login</code> on the computer you code on.</>}
          action={<Button size="sm" variant="primary" onClick={onConnect}>Get started</Button>}
        />
      ) : (
        <>
          <div className="session-scroll" ref={scrollRef} role="feed" aria-label="Sessions">
            {items.length === 0 ? (
              <EmptyState
                title={noMatch}
                action={<Button size="sm" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>}
              />
            ) : (
              <div className="virtual-list" style={{ height: `${virtualizer.getTotalSize()}px` }}>
                {virtualizer.getVirtualItems().map((virtualItem) => {
                  const item = items[virtualItem.index];
                  if (!item) return null;
                  const sticky = item.type === 'date' && activeSticky.current === virtualItem.index;
                  return (
                    <div
                      key={item.key}
                      data-index={virtualItem.index}
                      ref={virtualizer.measureElement}
                      className={cn('virtual-row', sticky && 'sticky')}
                      style={sticky ? { top: 0 } : { transform: `translateY(${virtualItem.start}px)` }}
                    >
                      {item.type === 'date' ? (
                        <div className="day-header" role="heading" aria-level={2}>
                          {friendlyDate(item.date, asOf)} <span>{plural(item.count, 'session')}</span>
                        </div>
                      ) : (
                        <SelectableRow id={item.session.id} title={item.session.title} checked={selection.has(item.session.id)} selecting={selection.selected.size > 0} open={selectedIndex === virtualItem.index} onToggle={selection.toggle}>
                          <SessionRow
                            session={item.session}
                            machineName={item.session.machineId ? machineNames.get(item.session.machineId) : undefined}
                            selected={selectedIndex === virtualItem.index}
                            onOpen={onOpen}
                            onPrefetch={onPrefetch}
                          />
                        </SelectableRow>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <div className="list-end">
              {more.hasMore
                ? <Button size="sm" variant="ghost" disabled={more.loadingMore} onClick={() => void more.onLoadMore()}>{more.loadingMore ? 'Loading older sessions' : 'Load older sessions'}</Button>
                : filtered.loading ? null : <span>End of archive</span>}
            </div>
          </div>
        </>
      )}
      <SelectionBar selected={selection.selected} onClear={selection.clear} onCollectionsChanged={onCollectionsChanged} onOpenCollection={onOpenCollection} />
    </div>
  );
}
