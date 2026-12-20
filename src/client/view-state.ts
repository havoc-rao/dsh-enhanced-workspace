/**
 * Transient view state shared by the sidebar browser and the complete
 * recents panel: the mark filter (workspace membership) and the panel's
 * current list mode. Never persisted — the sidebar's mark filter has always
 * been a session-scoped view state, and the panel's mode resets on reload
 * with it. Kept outside the store envelope so the durable schema stays
 * unchanged.
 * @module dsh-enhanced-workspace/client/view-state
 */

import type { MarkFilter } from './mark-filter.ts'

/** Which list the complete recents panel shows: the calendar recents list or the sidebar's "All" tree. */
export type RecentsPanelView = 'recents' | 'all'

/** Snapshot of the shared transient view state. */
export interface SharedViewStateSnapshot {
  readonly markFilter: MarkFilter
  readonly panelView: RecentsPanelView
}

/** Observable seat shared by the sidebar and the complete recents panel. */
export interface SharedViewState {
  getSnapshot(): SharedViewStateSnapshot
  subscribe(listener: () => void): () => void
  setMarkFilter(filter: MarkFilter): void
  setPanelView(view: RecentsPanelView): void
}

/**
 * Create the shared transient view state.
 * @returns the observable seat; one instance per plugin lifecycle.
 */
export function createSharedViewState(): SharedViewState {
  let snapshot: SharedViewStateSnapshot = { markFilter: 'all', panelView: 'recents' }
  const listeners = new Set<() => void>()
  const update = (next: SharedViewStateSnapshot): void => {
    if (next.markFilter === snapshot.markFilter && next.panelView === snapshot.panelView) return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setMarkFilter: filter => { update({ ...snapshot, markFilter: filter }) },
    setPanelView: view => { update({ ...snapshot, panelView: view }) },
  }
}
