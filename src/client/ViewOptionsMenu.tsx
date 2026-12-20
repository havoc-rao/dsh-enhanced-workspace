/**
 * Shared view-options menu (grouping / ordering / archived-session filter /
 * workspace mark filter). Rendered by both the sidebar header and the
 * complete recents panel header so both surfaces read and write the same
 * persisted view state (store) and transient mark filter (shared view state).
 * @module dsh-enhanced-workspace/client/ViewOptionsMenu
 */

import { useState, type ReactNode } from 'react'
import {
  IconArchiveCheckOutlineRegular,
  IconArchiveOffOutlineRegular,
  IconArchiveOutlineRegular,
  IconPersonalizationOutlineRegular,
  IconQueueOutlineRegular,
  IconWorkspaceTreeOutlineRegular,
  Menu,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { EnhancedWorkspaceBrowserProps } from './contract.ts'
import type { MarkFilter } from './mark-filter.ts'
import type { ArchivedFilter, SessionGroupBy } from './model.ts'
import { SessionFavoriteHeart, SessionTodoMark } from './SessionMarks.tsx'
import css from './ViewOptionsMenu.module.css'

/** Props of the shared view-options menu. */
export interface ViewOptionsMenuProps {
  markFilter: MarkFilter
  /** Native-compatible archived-session visibility (three-way filter). */
  archivedFilter: ArchivedFilter
  onMarkFilterPick: (filter: MarkFilter) => void
  onArchivedFilterPick: (filter: ArchivedFilter) => void
  groupBy: SessionGroupBy
  orderBy: 'manual' | 'updated'
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: 'manual' | 'updated') => void
  /** Include the grouping/ordering sections (default true). The recents list
   *  always sorts by recency, so its header menu shows only the filters. */
  showLayout?: boolean
  t: EnhancedWorkspaceBrowserProps['t']
}

/** Grouping, ordering, and filter menu; own open state (built-in parity). */
export function ViewOptionsMenu({
  groupBy,
  orderBy,
  markFilter,
  archivedFilter,
  onMarkFilterPick,
  onArchivedFilterPick,
  onGroupPick,
  onOrderPick,
  showLayout = true,
  t,
}: ViewOptionsMenuProps): ReactNode {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    ...(showLayout
      ? [
        { type: 'label' as const, id: 'group-by', text: t('groupByLabel') },
        { id: 'workspace', label: t('groupByWorkspace') },
        { id: 'repo', label: t('groupByRepo') },
        { id: 'flat', label: t('groupByFlat') },
        { type: 'separator' as const, id: 'order-by-separator' },
        { type: 'label' as const, id: 'order-by', text: t('orderByLabel') },
        { id: 'manual', label: t('orderByManual') },
        { id: 'updated', label: t('orderByUpdated') },
        // Native parity: the built-in browser's "筛选会话" section sits right
        // after the ordering section and persists with the view state.
        { type: 'separator' as const, id: 'archived-filter-separator' },
      ]
      : []),
    { type: 'label' as const, id: 'archived-filter-label', text: t('archivedFilterLabel') },
    { id: 'archived-default', label: t('archivedFilterHide'), icon: <IconArchiveOffOutlineRegular /> },
    { id: 'archived-show', label: t('archivedFilterShow'), icon: <IconQueueOutlineRegular /> },
    { id: 'archived-only', label: t('archivedFilterOnly'), icon: <IconArchiveCheckOutlineRegular /> },
    { type: 'separator' as const, id: 'mark-filter-separator' },
    { type: 'label' as const, id: 'mark-filter-label', text: t('markFilterLabel') },
    { id: 'mark-all', label: t('markFilterAll'), icon: <IconWorkspaceTreeOutlineRegular /> },
    { id: 'mark-todo', label: t('markFilterTodo'), icon: <SessionTodoMark label={t('sessionTodo')} /> },
    { id: 'mark-favorite', label: t('markFilterFavorite'), icon: <SessionFavoriteHeart label={t('sessionFavorited')} /> },
    { id: 'mark-archived', label: t('markFilterArchived'), icon: <IconArchiveOutlineRegular /> },
  ]
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={items}
      selectedIds={[
        ...(showLayout ? [groupBy, orderBy] : []),
        `archived-${archivedFilter}`,
        `mark-${markFilter}`,
      ]}
      onSelect={(id) => {
        if (id === 'workspace' || id === 'repo' || id === 'flat') onGroupPick(id)
        else if (id === 'manual' || id === 'updated') onOrderPick(id)
        else if (id === 'archived-default') onArchivedFilterPick('default')
        else if (id === 'archived-show') onArchivedFilterPick('show')
        else if (id === 'archived-only') onArchivedFilterPick('only')
        else if (id === 'mark-all') onMarkFilterPick('all')
        else if (id === 'mark-todo') onMarkFilterPick('todo')
        else if (id === 'mark-favorite') onMarkFilterPick('favorite')
        else if (id === 'mark-archived') onMarkFilterPick('archived')
        setOpen(false)
      }}
      align="end"
      dense
      portal
      anchor={(
        <Tooltip label={t('viewOptionsLabel')} side="bottom" delayMs={500}>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('viewOptionsLabel')}
            data-mark-filter={markFilter}
            data-archived-filter={archivedFilter}
            onClick={() => { setOpen(value => !value) }}
          >
            <IconPersonalizationOutlineRegular />
          </button>
        </Tooltip>
      )}
    />
  )
}
