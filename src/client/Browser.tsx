/**
 * The enhanced workspace/session browsing region: section header (title +
 * view options + add workspace + search), the recency module, the folder
 * forest (or the flat list), and the session rows. This component is the
 * shadowing occupant of `sidebar.workspaces`; all data arrives through the
 * framework hooks and the store seat, all Host actions through the inject
 * face.
 *
 * Interaction semantics mirror the built-in browser: a workspace row collects
 * its sessions (click toggles the list, the plus button starts a New Session,
 * the ellipsis menu renames / moves / deletes the Workspace), and folder rows
 * wrap workspaces into multi-level directories (new subfolder / rename /
 * move / delete with child promotion). Icons are the ui-primitives outline
 * set — no emoji or text glyphs.
 *
 * Indent guides (VSCode-style, ported from the better-sidebar FileTree):
 * rows paint a 1px vertical guide line under every ancestor folder at that
 * ancestor's icon column (inline background gradients — see
 * `guideBackground`), with a horizontal corner on expanded folder rows —
 * and on workspace rows while their session list is open — so the folder
 * structure reads at a glance. Each ancestor stroke is also a CLICK TARGET
 * (`guideHitBands`): hovering a row reveals a small band over every
 * ancestor column, the band under the pointer lights up together with the
 * ancestor's WHOLE vertical line across its visible subtree, and clicking
 * it collapses that ancestor — from any descendant row, so a folder full of
 * expanded subfolders folds without scrolling to find the folder rows.
 * Session rows hang off their workspace the way files hang off a directory:
 * they draw all folder strokes plus the workspace's own column, and its
 * band quickly collapses the session list. The folder tree has no
 * collapsible root: the guide columns cover exactly the real ancestors
 * (the 8px indent grid), unlike the file tree's root-anchored columns.
 * @module dsh-enhanced-workspace/client/Browser
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { LayoutProtocolUnavailableError, StaleWorkspaceRevisionError } from './persistence.ts'
import {
  IconArchiveOutlineRegular,
  IconBranchOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconEditOutlineRegular,
  IconEllipsisOutlineRegular,
  IconFlatListOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenRegular,
  IconFolderOpenOutlineRegular,
  IconPinFillRegular,
  IconPinOutlineRegular,
  IconPlusOutlineRegular,
  IconProjectAddOutlineRegular,
  IconRightUpOutlineRegular,
  IconSearchOutlineRegular,
  IconTrashOutlineRegular,
  IconTriangleRightFillRegular,
  IconUnarchiveOutlineRegular,
  IconWarningOutlineRegular,
  Menu,
  ShortcutKeys,
  StateDot,
  Toast,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry, StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import {
  DIRECTORY_FLOW_SLOT,
  RECENTS_MORE_ATTR_VALUE,
  SEARCH_GLOBAL_KEY,
  SEARCH_INPUT_SELECTOR,
  SEARCH_RAIL_BUTTON_SELECTOR,
  WORKSPACE_ICON_BADGE_SLOT,
  installSearchHandle,
  type EnhancedDirectoryFlowOwnerProps,
  type EnhancedWorkspaceBrowserProps,
  type EnhancedWorkspaceGlobal,
} from './contract.ts'
import { workspaceSearchShortcutEntry } from './search-hotkey.ts'
import { WorkspaceRelocateUnavailableError, workspaceNameFromPath } from './workspace-relocate.ts'
// Type-only (erased — never reaches the purity gate): the optional
// fileTreeUi v2 client service provided by dsh-file-tree-ui (v2 = the
// provider owns the tree FRAMEWORK — container/subtrees/guides/chevron
// interaction/fold animations/row chrome; the consumer injects per-row
// content + expansion state data via FileTreeRowModel). The value arrives
// through the `useFileTreeUi` selector hook (snapshot of the
// `ctx.get('fileTreeUi')` service); when undefined every row falls back to
// this module's built-in rendering.
import type { FileTreeRowModel, FileTreeNode, FileTreeUiServiceV2 } from 'dsh-file-tree-ui/client-contract'
import {
  folderDropZone,
  orderedDragSources,
  resolveGroupDrop,
  resolveSectionDrop,
  type WorkspaceSection,
  resolveFolderDrop,
  resolveWorkspaceDrop,
  rowDropZone,
  selectionKeyOf,
  type DragKind,
  type DragSource,
  type DropTarget,
  type DropZone,
} from './drag.ts'
import {
  ConfirmDialog,
  InputDialog,
  MoveToDialog,
  folderErrorMessage,
  type ConfirmDialogState,
  type InputDialogState,
  type MoveToDialogState,
} from './Dialogs.tsx'
import { RelocateDialog } from './RelocateDialog.tsx'
import { WorkspaceTerminalButton, WorkspaceTerminalsContext, useWorkspaceTerminals } from './workspace-terminals.tsx'
import { WorkspaceFolderIcon, WorkspaceIconBadgeContext } from './WorkspaceFolderIcon.tsx'
import { SessionFavoriteHeart, SessionPinMark, SessionTodoMark } from './SessionMarks.tsx'
import { SpacePinIcon } from './SpacePinIcon.tsx'
import { ViewOptionsMenu } from './ViewOptionsMenu.tsx'
import { currentPathRemaining, currentPathStyle } from './current-path.ts'
import { deriveMarkedWorkspaceIds, filterForestByWorkspaceIds, type MarkFilter } from './mark-filter.ts'
import { activeWorkspaces, archivedWorkspaceIdSet, excludeArchivedWorkspaces, scopeFlatRows, scopedWorkspaces } from './archive.ts'
import { singleChildExpansion } from './single-child-expansion.ts'
import { bindSessionStar } from './command-palette/star.ts'
import { bindWorkspaceNavigation } from './command-palette/navigation.ts'
import { BrowserHoverCard, SessionHoverContent, WorkspaceHoverContent, workspaceStatusLabel, HoverCardSurfaceSync, HoverRowAnchorSync } from './HoverCards.tsx'
import {
  deriveFlat,
  deriveFolderForest,
  deriveRecentWorkspaces,
  deriveTabSessionStatus,
  compactWorkspaceSessions,
  observeRecentRetention,
  dirActive,
  filterFlatByQuery,
  filterForestByQuery,
  FolderId,
  folderOfWorkspace,
  observeSessionActivity,
  orderDeltas,
  orderPinnedFirst,
  pendingInteractionOf,
  RECENT_GROUP_KEY_PREFIX,
  recentGroupKey,
  REPO_GROUP_KEY_PREFIX,
  PINNED_GROUP_KEY_PREFIX,
  pinnedGroupKey,
  currentSessionIdOf,
  sessionStatusDot,
  sessionVisible,
  sessionStatusTableOf,
  treeOrder,
  workspaceSessionStatus,
  ROOT_FOLDER_ID,
  UNGROUPED_KEY,
  isWorkAreaFolderId,
  deriveChatScope,
  chatTimeBucket,
  sessionWorkingDirectory,
  workSessionLocationOf,
  type FolderNode,
  type FolderRowNode,
  type ArchivedFilter,
  type SessionNode,
  type SessionStatusTable,
  type WorkspaceLeaf,
  type WorkspaceSessionStatus,
} from './model.ts'
import {
  aggregateWorkspaceTrees,
  collectRegisteredGitPaths,
  basename,
  deriveRepoGroups,
  deriveSubworkspaceGroups,
  normalizeProbePath,
  treeOfCwd,
  type GitRepoGroupDerived,
} from './git-model.ts'
import { overlayRemoteMarkers, type WorkspaceMachineMarkers } from './remote-git.ts'
import {
  WORKSPACE_REFERENCE_MIME,
  encodeDragReference,
  sessionReferencePayload,
  workspaceReferencePayload,
} from './reference.ts'
import type { GitProbeResultJSON, GitTreeInfoJSON, RemoteGitMarker } from '../shared/git.ts'
import { FLAT_SESSION_ORDER_KEY } from './store.ts'
import type { EnhancedWorkspaceState } from './store.ts'
import css from './Browser.module.css'

/** Base recency budget; workspaces with status indicators are retained beyond it. */
const RECENTS_LIMIT = 5
/** Rail→wide slide duration (the shell's AppFrame track transition); a rail
 *  search click lands the input focus only after the slide completes. */
const EXPAND_SLIDE_MS = 300
/** Folder-tree indent: 8px base (built-in 8px row-cell parity) + 8px per level. */
const FOLDER_INDENT_BASE_PX = 8
const FOLDER_INDENT_STEP_PX = 8
/** Subworkspace group header indent under a workspace (workspace indent +
 *  this offset; session rows under the group inherit +16px, which places
 *  them on the group label's column). */
const SESSION_INDENT_OFFSET_PX = 20
/** Session-row title inset: aligns with the parent row's label column (the
 *  16px folder icon + 6px flex gap; the +16px subws indent already lands on
 *  the group label's column). Status dots ride the trailing icon row, so no
 *  leading slot sits inside the row. */
const SESSION_TITLE_INSET_PX = 22
/** `.overflowButton`'s left padding; its margin subtracts this so the
 *  button's text edge aligns with the session title column. */
const OVERFLOW_BUTTON_PADDING_LEFT_PX = 8

/** Left inset for one tree row: 8px base + 8px per ancestor folder level. */
function rowIndent(ancestorFolderCount: number): number {
  return FOLDER_INDENT_BASE_PX + ancestorFolderCount * FOLDER_INDENT_STEP_PX
}

/** Left padding for a session row: its title text aligns with the parent
 *  row's label column and with the overflow button's text edge below it. */
function sessionRowPaddingLeft(indent: number): number {
  return indent + SESSION_TITLE_INSET_PX
}

/** Overflow button left margin: its text edge matches the session title
 *  column (the button adds its own left padding). */
function overflowButtonMarginLeft(sessionIndent: number): number {
  return sessionRowPaddingLeft(sessionIndent) - OVERFLOW_BUTTON_PADDING_LEFT_PX
}

/** The indent-guide stroke: the app's border token slightly faded (the
 *  repo's color-mix pattern), the visual weight of VSCode's guide lines —
 *  clearly visible but quieter than the row dividers. (Mirror of the
 *  better-sidebar FileTree guide, re-geometried to this tree's 8px step.) */
export const GUIDE_STROKE = 'color-mix(in srgb, var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.35)) 70%, transparent)'

/** The guide stroke while its column is hovered: the ancestor's WHOLE
 *  vertical line lights up (every row in its visible subtree paints this
 *  stroke at the same column — see the highlightCol parameter below). A
 *  strong accent so the full "collapse target" line reads at a glance. The
 *  band's ::before stroke in Browser.module.css mirrors this look — keep the
 *  two in sync. */
export const GUIDE_STROKE_HOVER = 'color-mix(in srgb, var(--dsw-alias-interactive-bg-hover-accent, #4c8dff) 80%, transparent)'

/** Half-width of the clickable band around each guide stroke, in px. The
 *  stroke itself is 1px; the band (2 × this) sits on the 8px column grid so
 *  neighbor bands touch without overlapping (columns are exactly 8px apart),
 *  and the deepest band's outside edge stops 3.5px short of the row's
 *  content — the band never overlaps the chevron or glyph. */
const GUIDE_HIT_HALF = 4

/**
 * One row's indent-guide background layer set: a 1px vertical stroke under
 * every ancestor folder at that ancestor's icon column (column k sits at
 * `8 + 8k` — the same grid as the rows' own indents, so each stroke aligns
 * with the folder row that owns that level), plus — on expanded rows
 * (folders, and workspaces with their session list open) — the horizontal
 * corner segment joining the deepest ancestor stroke to the row's icon (the
 * "├─" joint) WITH the vertical trunk at the row's own column continuing
 * below that corner, so the subtree's stroke starts flush with the joint.
 * Collapsed rows keep just the verticals, so the folder structure reads at
 * a glance exactly like the VSCode explorer.
 *
 * Neighboring rows decide where strokes stop: a row at ancestor-count A
 * draws only the A ancestor columns, so the first shallower sibling below a
 * subtree simply has no stroke for it — each guide ends flush at its
 * subtree's last row, never dangling into empty space.
 *
 * `highlightCol`: when a guide band is hovered, the ancestor's whole line
 * lights up — every row carrying that column's stroke paints it in the
 * hover stroke instead (2px, centered on the 1px guide).
 *
 * The style is applied inline as background longhands (never the `background`
 * shorthand): the shorthand would claim `background-color`, which the
 * stylesheet's row fill and hover fill own.
 */
export function guideBackground(ancestorCount: number, isOpenDir: boolean, highlightCol?: number): CSSProperties {
  if (ancestorCount <= 0) return {}
  const image: string[] = []
  const size: string[] = []
  const position: string[] = []
  const repeat: string[] = []
  if (isOpenDir) {
    // The corner: a horizontal stroke across the deepest indent column at
    // the row's vertical center (rows have no fixed height — percentage
    // stops keep the joint centered whoever resizes them).
    const from = (ancestorCount - 1) * FOLDER_INDENT_STEP_PX + FOLDER_INDENT_BASE_PX
    image.push(`linear-gradient(0deg, transparent calc(50% - 0.5px), ${GUIDE_STROKE} calc(50% - 0.5px), ${GUIDE_STROKE} calc(50% + 0.5px), transparent calc(50% + 0.5px))`)
    size.push(`${FOLDER_INDENT_STEP_PX}px 100%`)
    position.push(`${from}px 0`)
    repeat.push('no-repeat')
    // The corner's own trunk: the vertical stroke at the row's OWN column
    // (one indent step right of the corner) runs from the corner down to
    // the row's bottom, so the first child / session-row segment starts
    // flush with the joint — the better-sidebar branch glyph carries the
    // vertical through the corner row. Without it the line reads as two
    // detached fragments: a corner, then a fresh segment starting below.
    image.push(`linear-gradient(0deg, transparent calc(50% + 0.5px), ${GUIDE_STROKE} calc(50% + 0.5px), ${GUIDE_STROKE} 100%, transparent 100%)`)
    size.push('1px 100%')
    position.push(`${ancestorCount * FOLDER_INDENT_STEP_PX + FOLDER_INDENT_BASE_PX}px 0`)
    repeat.push('no-repeat')
  }
  for (let k = 0; k < ancestorCount; k++) {
    const x = k * FOLDER_INDENT_STEP_PX + FOLDER_INDENT_BASE_PX
    if (k === highlightCol) {
      // The hovered column: the full line, 2px and brighter.
      image.push(`linear-gradient(90deg, transparent ${x - 0.5}px, ${GUIDE_STROKE_HOVER} ${x - 0.5}px, ${GUIDE_STROKE_HOVER} ${x + 1.5}px, transparent ${x + 1.5}px)`)
    } else {
      image.push(`linear-gradient(90deg, transparent ${x}px, ${GUIDE_STROKE} ${x}px, ${GUIDE_STROKE} ${x + 1}px, transparent ${x + 1}px)`)
    }
    size.push('100% 100%')
    position.push('0px 0px')
    repeat.push('no-repeat')
  }
  return {
    backgroundImage: image.join(', '),
    backgroundSize: size.join(', '),
    backgroundPosition: position.join(', '),
    backgroundRepeat: repeat.join(', '),
  }
}

/** The hovered guide band: the row owning it, its column, and the ancestor
 *  that owns the stroke — the whole vertical line of that ancestor lights up
 *  across its visible subtree while the band is hovered (see
 *  `guideBackground`'s highlightCol). */
export interface GuideHover {
  /** The owning row's key (folder id / workspace leaf key / session id). */
  row: string
  /** The ancestor column under the pointer (index into the row's guide columns). */
  col: number
  /** The ancestor the stroke belongs to: a folder id, or a workspace group
   *  key (the deepest column when the row sits below a workspace leaf). */
  ancestor: string
}

/**
 * One guide column of a row: the ancestor whose stroke runs at that column,
 * plus the collapse action for it. Folders and workspace groups are both
 * collapsible ancestors — a workspace leaf is the "directory" of its session
 * rows, so session rows carry one extra column (the leaf's own) whose band
 * collapses the session list.
 */
export interface GuideColumn {
  /** Folder id or workspace group key (the archetype of the identity). */
  id: string
  /** Collapse the ancestor (toggle its expansion) — the band click action. */
  onToggle: () => void
}

/** The guide columns of a folder or workspace leaf row: one per ancestor
 *  folder, in root-side-first order (column k collapses `ancestors[k]`). */
function folderGuideColumns(ancestors: readonly FolderId[], onToggleFolder: (folderId: FolderId) => void): GuideColumn[] {
  return ancestors.map(folderId => ({ id: folderId, onToggle: () => onToggleFolder(folderId) }))
}

/**
 * The indent-guide seat shared by every tree row: the hovered band plus the
 * state setter, so one row's hover lights the ancestor's whole line across
 * every row of its visible subtree (the highlight is computed per row during
 * render — same model as the better-sidebar FileTree).
 */
export interface GuideSeat {
  hover: GuideHover | null
  /** Setter with identity guard: pass a thunk; rows re-use the previous
   *  value when the row+column already match, so re-entry renders nothing. */
  onHover: (setter: (prev: GuideHover | null) => GuideHover | null) => void
}

/** The row's highlighted guide column, when the hovered band's ancestor is
 *  IN this row's own chain at exactly that column — the row is then part of
 *  the ancestor's visible subtree, so its stroke at that column lights up
 *  with the whole line (a different branch's row of the same depth must not).
 *  The ancestor's own row is shallower, so its chain can never hold the
 *  ancestor at that column — only descendant rows light up. */
function guideHighlightColumn(hover: GuideHover | null, columns: readonly GuideColumn[]): number | undefined {
  if (hover === null || hover.col >= columns.length) return undefined
  return columns[hover.col]!.id === hover.ancestor ? hover.col : undefined
}

/** The clickable indent-guide bands on one row: one per guide column k in
 *  [0, columns.length), absolutely positioned exactly over that ancestor's
 *  stroke. Invisible until the row is hovered; the band under the pointer
 *  lights up (`.guideHit:hover`) and — while hovered — the ancestor's whole
 *  vertical line lights up across its subtree (the row background painter,
 *  `guideBackground`'s highlightCol); clicking the band collapses that
 *  ancestor (the folder — or, on session rows, the workspace group — whose
 *  vertical line was clicked). Clicks stop propagation so the row's own
 *  open/toggle action never fires. Rows without ancestors get no bands. */
function guideHitBands(
  rowKey: string,
  columns: readonly GuideColumn[],
  onHover: (setter: (prev: GuideHover | null) => GuideHover | null) => void,
): ReactNode[] {
  const bands: ReactNode[] = []
  for (let k = 0; k < columns.length; k++) {
    const column = columns[k]!
    bands.push(
      <span
        key={k}
        className={css.guideHit}
        style={{ left: k * FOLDER_INDENT_STEP_PX + FOLDER_INDENT_BASE_PX - (GUIDE_HIT_HALF - 0.5) }}
        onMouseEnter={() => {
          onHover(prev => prev !== null && prev.row === rowKey && prev.col === k
            ? prev
            : { row: rowKey, col: k, ancestor: column.id })
        }}
        onMouseLeave={() => {
          onHover(prev => prev !== null && prev.row === rowKey && prev.col === k ? null : prev)
        }}
        onClick={(event) => {
          event.stopPropagation()
          column.onToggle()
        }}
      />,
    )
  }
  return bands
}

/** Read acknowledgement glyph; kept local to avoid depending on newer icon exports. */
function MarkReadIcon(): ReactNode {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m2 8 3 3 6-6M8 11l6-6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

function MarkRecentSpacesRead(props: { recents: readonly WorkspaceLeaf[]; callbacks: RowCallbacks }): ReactNode {
  const ids = props.recents.flatMap(row => row.workspaceId === undefined ? [] : [row.workspaceId])
  const label = props.callbacks.t('markRecentSpacesRead')
  return <Tooltip label={label} side="bottom" delayMs={500}>
    <button type="button" className={css.iconButton} aria-label={label}
      disabled={!props.callbacks.hasUnreadCompletions(ids)}
      onClick={() => props.callbacks.onMarkWorkspaceRead(ids)}><MarkReadIcon /></button>
  </Tooltip>
}

/** "Show all recently used" entry in the recents section header. */
function ShowAllRecentsButton(props: {
  total: number
  onOpen: () => void
  t: EnhancedWorkspaceBrowserProps['t']
}): ReactNode {
  const label = props.t('recentsShowAll', { n: props.total })
  return (
    <Tooltip label={label} side="bottom" delayMs={500}>
      <button
        type="button"
        className={css.iconButton}
        data-dsh-enhanced-workspace={RECENTS_MORE_ATTR_VALUE}
        aria-label={label}
        onClick={props.onOpen}
      >
        <IconFlatListOutlineRegular />
      </button>
    </Tooltip>
  )
}

/** Fixed row order and localized short labels of the tab status hint. */
const TAB_STATUS_ROWS = [
  ['warning', 'tabStatusPending'],
  ['ongoing', 'tabStatusRunning'],
  ['error', 'tabStatusError'],
  ['done', 'tabStatusDone'],
] as const

/** Accessible name of a header tab, including its live status summary. */
function tabAriaLabel(
  label: string,
  counts: WorkspaceSessionStatus,
  t: EnhancedWorkspaceBrowserProps['t'],
): string {
  const parts = TAB_STATUS_ROWS
    .filter(([state]) => (counts[state] ?? 0) > 0)
    .map(([state, labelKey]) => `${t(labelKey)} ${counts[state]}`)
  return parts.length === 0 ? label : t('tabStatusAria', { name: label, statuses: parts.join(t('tabStatusListSeparator')) })
}

/**
 * Per-tab status pips plus the hover/focus breakdown card. Both tabs carry
 * their own summary, including the tab currently on screen.
 */
function TabStatusHint(props: {
  scope: 'workspace' | 'chat'
  counts: WorkspaceSessionStatus
  targetLabel: string
  t: EnhancedWorkspaceBrowserProps['t']
}): ReactNode {
  const rows = TAB_STATUS_ROWS.filter(([state]) => (props.counts[state] ?? 0) > 0)
  if (rows.length === 0) return null
  const total = rows.reduce((sum, [state]) => sum + (props.counts[state] ?? 0), 0)
  const totalLabel = props.t(total === 1 ? 'tabStatusTaskCountOne' : 'tabStatusTaskCountOther', { n: total })
  return (
    <>
      <span
        className={css.tabStatus}
        data-dsh-enhanced-workspace="tab-status"
        data-scope={props.scope}
        aria-hidden="true"
      >
        {rows.map(([state]) => (
          <span key={state} className={css.tabStatusPip} data-tab-status-pip={state}>
            {state === 'ongoing'
              ? <StateDot state="ongoing" size={11} />
              : <span className={css.tabStatusDot} data-state={state} aria-hidden="true" />}
            <span className={css.tabStatusPipCount}>{props.counts[state] ?? 0}</span>
          </span>
        ))}
      </span>
      <span
        className={css.tabStatusPop}
        role="tooltip"
        aria-hidden="true"
        data-dsh-enhanced-workspace="tab-status-popover"
        data-scope={props.scope}
      >
        <span className={css.tabStatusPopHead}>
          <span>{props.targetLabel}</span>
          <span className={css.tabStatusPopTotal}>{totalLabel}</span>
        </span>
        {rows.map(([state, labelKey]) => (
          <span key={state} className={css.tabStatusPopRow} data-tab-status-row={state}>
            <StateDot state={state} size={state === 'ongoing' ? 12 : 10} />
            <span className={css.tabStatusPopLabel}>{props.t(labelKey)}</span>
            <span className={css.tabStatusPopCount}>{props.counts[state] ?? 0}</span>
          </span>
        ))}
        <span className={css.tabStatusPopFoot}>{props.t('tabStatusFootnote')}</span>
      </span>
    </>
  )
}

/** Immutable membership toggle for local expand arrays. */
function toggled(list: readonly string[], key: string): string[] {
  return list.includes(key) ? list.filter(candidate => candidate !== key) : [...list, key]
}

/** Stable selector identity for the framework hook cache (never re-created). */
const identity = <T,>(snapshot: T): T => snapshot

/** Debounce of durable envelope writes (coalesces quick toggles/edits into one file write). */
const PERSIST_DEBOUNCE_MS = 300

/** Git probe refresh debounce on window focus (git state changes outside DSH:
 *  worktree add/remove, branch switch — re-probed shortly after focus). */
const PROBE_REFRESH_DEBOUNCE_MS = 1200

/** Group-expansion key prefix for subworkspace (tree) groups inside a
 *  workspace: `tw:<workspaceKey>:<groupKey>`. */
const SUBWS_GROUP_KEY_PREFIX = 'tw:'

// A slot can remount over the same store. Hydration belongs to that store's
// action identity, not its React mount; weak keys do not retain disposed stores.
interface StoreSyncState {
  revision: number
  lastSaved: string | null
}

interface LoadedSnapshot {
  revision: number
  envelope: EnhancedWorkspaceState | null
}

function normalizeLoaded(value: Awaited<ReturnType<EnhancedWorkspaceBrowserProps['persistence']['load']>>): LoadedSnapshot {
  if (value !== null && typeof value === 'object' && 'revision' in value && 'envelope' in value) {
    return value as LoadedSnapshot
  }
  return { revision: 0, envelope: value as EnhancedWorkspaceState | null }
}

/** Revision/save bookkeeping survives a remount of the same store identity. */
const storeSync = new WeakMap<EnhancedWorkspaceBrowserProps['actions'], StoreSyncState>()

/** Stable durable JSON (drops the runtime-only missing-workspace cache and sorts keys). */
function durableJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize)
    if (input !== null && typeof input === 'object') {
      const record = input as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(record).sort()) {
        if (key === 'missingWorkspaceIds') continue
        out[key] = normalize(record[key])
      }
      return out
    }
    return input
  }
  return JSON.stringify(normalize(value))
}

/**
 * Open-search intent that must survive the shell's fold. DSH unmounts the
 * wide region when the sidebar collapse settles and remounts it on expand, so
 * the rail's "search" click (open + expand) runs in an instance that is gone
 * before the wide input mounts. The intent therefore lives at module scope and
 * is consumed by the next wide mount.
 */
let pendingSearchIntent = false

/**
 * Localize a workspace-relocation failure: the plugin's own "Host too old"
 * sentinel, the newer Host's stable RPC codes, then the native message.
 * @param error - rejection from the injected relocate action.
 * @param t - the browser's locale seat.
 * @returns user-facing error copy.
 */
function relocateErrorMessage(error: unknown, t: EnhancedWorkspaceBrowserProps['t']): string {
  if (error instanceof WorkspaceRelocateUnavailableError) return t('relocateUnsupported')
  const code = (error as { rpcError?: { code?: unknown } } | null)?.rpcError?.code
  if (typeof code === 'string') {
    switch (code) {
      case 'workspace/name-conflict': return t('renameConflict')
      case 'workspace/not-found': return t('relocateErrorNotFound')
      case 'workspace/relocation-active': return t('relocateErrorActive')
      case 'workspace/relocation-invalid-target': return t('relocatePathInvalid')
      case 'workspace/relocation-source-missing': return t('relocateErrorSourceMissing')
      case 'workspace/relocation-target-exists': return t('relocateErrorTargetExists')
      case 'workspace/relocation-target-conflict': return t('relocateErrorTargetConflict')
      case 'workspace/relocation-cross-device': return t('relocateErrorCrossDevice')
      case 'workspace/relocation-unsupported': return t('relocateUnsupported')
      default: break
    }
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * Whether a work-session Workspace still carries the automatic placeholder
 * title (the path-derived session id or the Host-local `HH:mm` / date-time
 * title), so syncing it to the session title will not overwrite a user rename.
 */
function isWorkSessionPlaceholderTitle(title: string, sessionId: string): boolean {
  return title === sessionId
    || /^\d{2}:\d{2}$/.test(title)
    || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(title)
}

/** The enhanced browsing region. Folds with the shell: `wide` renders the
 *  full browser (header, search, tree); the collapsed 56px rail renders only
 *  the search (expands the shell and lands focus in the input) and add
 *  controls (built-in ui-workspace parity). The queried tree state outlives
 *  the fold so collapsing never drops a filter in progress.
 *  @param props - the four-share composed props. */
export function EnhancedWorkspaceBrowser(props: EnhancedWorkspaceBrowserProps): ReactNode {
  const {
    // Shell owner share: the region folds with the sidebar — `wide` renders
    // the full browser, the 56px rail renders the two icon controls.
    wide, expandSidebar,
    useStore, actions, t,
    useDirectoryFlow, useFileTreeUi, useShortcuts, renderSlot,
    startSession, createSession, open,
    renameSession, forkSession, archiveSession, unarchiveSession,
    renameWorkspace, relocateWorkspace, killSessions, deleteWorkspace,
    insertWorkspaceBefore, createWorkspace, pickDirectory, probeGit, remoteGit, persistence,
    probeWorkspaceAvailability, initializeDefault, prepareWorkSessionDirectory,
    viewState,
  } = props
  const workspaces = props.useWorkspaces(identity)
  const pinnedSessionIds = workspaces.pinnedSessionIds ?? []
  const sessions = props.useSessions(identity)
  const state = useStore(identity)
  const statuses = sessionStatusTableOf(props.useSessionStatus(identity), state.completionReadAtById, sessions)
  const [projectQuery, setProjectQuery] = useState('')
  const [chats, setChats] = useState(false)
  const [chatQuery, setChatQuery] = useState('')
  // The header tab underline is one shared bar measured against the active
  // button, so switching tabs slides it instead of repainting two box-shadows.
  const titleRef = useRef<HTMLDivElement | null>(null)
  const workspacesTabRef = useRef<HTMLButtonElement | null>(null)
  const chatsTabRef = useRef<HTMLButtonElement | null>(null)
  const [tabIndicator, setTabIndicator] = useState<{ left: number; width: number } | null>(null)
  const activeTab = chats ? 1 : 0
  useLayoutEffect(() => {
    if (!wide) {
      // The header unmounts in the rail; drop the measurement so the next
      // expand paints the bar at its tab instead of sliding in from stale
      // geometry.
      setTabIndicator(null)
      return
    }
    const container = titleRef.current
    const active = activeTab === 1 ? chatsTabRef.current : workspacesTabRef.current
    if (!container || !active) return
    const measure = () => {
      const label = active.querySelector<HTMLElement>('[data-tab-label]')
      const labelWidth = label?.offsetWidth ?? 0
      // With status pips inside the button, the shared bar still tracks only
      // the tab label. jsdom has no layout (label width 0), so tests that stub
      // the button geometry keep the whole-button fallback.
      const next = label !== null && labelWidth > 0
        ? { left: active.offsetLeft + label.offsetLeft, width: labelWidth }
        : { left: active.offsetLeft, width: active.offsetWidth }
      setTabIndicator(previous => (
        previous && previous.left === next.left && previous.width === next.width ? previous : next
      ))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // Font swaps and sidebar resizes can change the active label's box
    // without a React render; keep the bar pinned to the real geometry.
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    for (const button of [workspacesTabRef.current, chatsTabRef.current]) {
      if (button) observer.observe(button)
    }
    return () => observer.disconnect()
  }, [wide, activeTab])
  const query = chats ? chatQuery : projectQuery
  const setQuery = chats ? setChatQuery : setProjectQuery
  const [creating, setCreating] = useState<'chat' | 'work' | null>(null)
  const chatScope = useMemo(() => deriveChatScope(workspaces.items, state.workRoot), [workspaces.items, state.workRoot])
  const scrollPositions = useRef([0, 0])
  const scrollRef = useCallback((node: HTMLDivElement | null) => {
    if (node) node.scrollTop = scrollPositions.current[Number(chats)] ?? 0
  }, [chats])
  // The mark filter is shared with the complete recents panel (transient,
  // never persisted) so both surfaces read and write the same selection.
  const sharedView = useSyncExternalStore(viewState.subscribe, viewState.getSnapshot, viewState.getSnapshot)
  const markFilter = sharedView.markFilter
  const setMarkFilter = viewState.setMarkFilter
  // Archived-Session visibility is durable view state (native "筛选会话"):
  // legacy envelopes carry no field and read as the default hide-archived view.
  const archivedFilter: ArchivedFilter = state.archivedFilter ?? 'default'
  const archivedOnly = archivedFilter === 'only'
  // Archived Workspaces are hidden from every active surface (recents, pinned,
  // tree, flat list, terminal watch, git probe). Two accounts feed the set:
  // the explicit user archive and the automatic directory-missing archive.
  const archivedIds = useMemo(
    () => archivedWorkspaceIdSet(state),
    [state.archivedWorkspaceIds, state.missingWorkspaceIds],
  )
  const excludedIds = useMemo(() => new Set([...archivedIds, ...chatScope.workspaceIds]), [archivedIds, chatScope])
  const activeList = useMemo(() => activeWorkspaces(workspaces.items, excludedIds), [workspaces.items, excludedIds])
  const archivedList = useMemo(
    () => scopedWorkspaces(workspaces.items, archivedIds, 'archived'),
    [workspaces.items, archivedIds],
  )
  // Inactive-tab summary: live tasks owned by each tab, independent of the
  // active tab, search query, mark filter and archived-session visibility.
  // Archived Sessions / Workspaces, blank rows and subagent-origin rows are
  // excluded by the derivation, matching the row dots' visibility rules.
  const tabStatus = useMemo(
    () => deriveTabSessionStatus(
      workspaces.items,
      sessions,
      statuses,
      chatScope.sessionIds,
      archivedIds,
      workspaces.archivedSessionIds,
    ),
    [workspaces.items, sessions, statuses, chatScope.sessionIds, archivedIds, workspaces.archivedSessionIds],
  )
  const scopedList = markFilter === 'archived' ? archivedList : activeList
  // The optional fileTreeUi v2 service snapshot (undefined = missing /
  // incompatible / unloaded → every row renders the built-in fallback).
  // Subscribed at this top level so provide/unload flips the whole tree
  // between the two renderings without a remount.
  const fileTreeUi = useFileTreeUi(identity)
  // The core catalog row for the search command: absent while unbound (the
  // shipped default), so the in-field hint draws nothing.
  const searchShortcut = useShortcuts(entries => workspaceSearchShortcutEntry(entries))
  // Cold-load gate for the background probes (terminal watch + git): the
  // automatic "directory is gone" account is runtime-only, so the first frame
  // after a reload still lists a Workspace whose directory has vanished — the
  // exact row the availability probe below is about to archive. Subscribing
  // there opens a terminal watch (and logs a policy warn) for a directory that
  // does not exist. The probe is one local stat round trip, so the gate opens
  // on its FIRST settle — a failed probe settles too (it keeps the previous
  // account) — and never closes again, so a later probe cannot tear down live
  // subscriptions. A composition without the probe has nothing to wait for.
  const [availabilitySettled, setAvailabilitySettled] = useState(probeWorkspaceAvailability === undefined)
  const watchedList = useMemo(
    () => (availabilitySettled ? activeList : []),
    [activeList, availabilitySettled],
  )
  const terminalEntries = useWorkspaceTerminals(props.workspaceTerminals, watchedList, wide && workspaces.phase === 'ready')

  // ── Git probe (derived cache, never persisted) ──────────────────────────
  // The repo index lives in browser state, not the envelope: it is a
  // read-only derivation of workspace paths + session cwds, refreshed when
  // the ready workspace path set changes and on window focus (debounced).
  // Git state changes outside DSH (worktree add/remove, branch
  // switch) self-heal on the next refresh. null = probe unavailable/failed:
  // every git-derived surface renders its no-git fallback. Remote-mirror
  // markers ride along: the LOCAL probe can never see a mirror's git state
  // (no .git in the mirror), so the dsh-remote marker source runs in
  // parallel and its results overlay the probe as virtual remote trees.
  const [gitProbe, setGitProbe] = useState<GitProbeResultJSON | null>(null)
  const [gitMarkers, setGitMarkers] = useState<WorkspaceMachineMarkers>(() => new Map())
  // Probe inputs depend on path membership, not row titles, status or ordering.
  // Preserve path spelling: browser normalization can change filesystem meaning.
  const gitPathsKey = useMemo(() => JSON.stringify(
    collectRegisteredGitPaths(watchedList, sessions.byId).sort(),
  ), [watchedList, sessions.byId])
  const gitPaths = useMemo<string[]>(() => JSON.parse(gitPathsKey), [gitPathsKey])
  const gitRequestRef = useRef<AbortController | null>(null)
  const remoteRetryTimerRef = useRef<number | null>(null)
  const refreshGit = useCallback((hard = false): void => {
    gitRequestRef.current?.abort()
    if (remoteRetryTimerRef.current !== null) window.clearTimeout(remoteRetryTimerRef.current)
    if (workspaces.phase !== 'ready') return
    const request = new AbortController()
    gitRequestRef.current = request
    const paths = gitPaths
    if (paths.length === 0) {
      setGitProbe(null)
      setGitMarkers(new Map())
      return
    }
    void probeGit(paths).then(result => {
      if (!request.signal.aborted) setGitProbe(result)
    })
    // hard = manual "重新检测 git": bypass the client memo AND the endpoint
    // cache (?refresh=1); soft refreshes (mount / focus) reuse the TTL.
    const fetch = hard ? remoteGit.refresh : remoteGit.fetchMarkers
    void fetch(paths, request.signal).then(result => {
      if (request.signal.aborted) return
      setGitMarkers(result)
      const delay = remoteGit.getRetryDelay?.(paths)
      if (delay !== undefined) {
        remoteRetryTimerRef.current = window.setTimeout(() => { refreshGit() }, Math.max(1, delay))
      }
    })
  }, [gitPaths, probeGit, remoteGit, workspaces.phase])
  useEffect(() => {
    refreshGit()
    const unsubscribe = remoteGit.subscribeRecovery?.(() => { refreshGit() })
    return () => {
      gitRequestRef.current?.abort()
      if (remoteRetryTimerRef.current !== null) window.clearTimeout(remoteRetryTimerRef.current)
      unsubscribe?.()
    }
  }, [refreshGit, remoteGit])
  const focusTimerRef = useRef<number | null>(null)
  useEffect(() => {
    const onFocus = (): void => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current)
      focusTimerRef.current = window.setTimeout(refreshGit, PROBE_REFRESH_DEBOUNCE_MS)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current)
    }
  }, [refreshGit])
  // Workspace availability: a vanished directory auto-archives its row, and a
  // restored one leaves the automatic account on the next probe. Every
  // Workspace path is probed — including the already-archived ones, otherwise
  // a restored directory could never heal. A failed probe (null) leaves the
  // previous account untouched instead of un-archiving everything.
  const availabilityKey = useMemo(
    () => JSON.stringify(workspaces.items.map(workspace => workspace.path).sort()),
    [workspaces.items],
  )
  const [availabilityTick, setAvailabilityTick] = useState(0)
  useEffect(() => {
    const onFocus = (): void => { setAvailabilityTick(value => value + 1) }
    window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener('focus', onFocus) }
  }, [])
  useEffect(() => {
    if (workspaces.phase !== 'ready' || probeWorkspaceAvailability === undefined) return
    let cancelled = false
    const paths = JSON.parse(availabilityKey) as string[]
    // Open the cold-load gate (see `watchedList`) on EVERY settle path —
    // including an empty registry and a failed probe — so it can never outlive
    // one round trip. A failed probe (null) keeps the previous account and
    // still opens the gate: a dead probe must not freeze every other row.
    if (paths.length === 0) { setAvailabilitySettled(true); return }
    void probeWorkspaceAvailability(paths).then((missing) => {
      if (cancelled) return
      if (missing !== null) {
        const gone = new Set(missing)
        // Registry order keeps the stored account stable across probes.
        actions.setMissingWorkspaces(
          workspaces.items
            .filter(workspace => gone.has(workspace.path))
            .map(workspace => workspace.workspaceId),
        )
      }
      // Settle only after the automatic account is applied, so the first
      // watched frame already excludes the vanished rows.
      setAvailabilitySettled(true)
    }, () => { if (!cancelled) setAvailabilitySettled(true) })
    return () => { cancelled = true }
  }, [availabilityKey, availabilityTick, workspaces.phase, probeWorkspaceAvailability, actions])
  // The git seat every surface reads: the LOCAL probe + the remote markers
  // overlaid into ONE index (virtual remote trees under `role: 'remote'`),
  // plus the marker map itself for the hover detail. The
  // merge is reference-stable: with no markers it returns the probe as-is,
  // so state changes unrelated to git never churn the derived surfaces.
  const gitIndex = useMemo(
    () => overlayRemoteMarkers(gitProbe, gitMarkers, gitPaths),
    [gitProbe, gitMarkers, gitPaths],
  )
  const gitSeat = useMemo(
    () => ({
      probe: gitIndex,
      markers: gitMarkers,
      onRefresh: () => { refreshGit(true) },
    }),
    [gitIndex, gitMarkers, refreshGit],
  )
  // "Show more" overflow toggles for long session lists, owned HERE so the
  // browser header's collapse-everything can reset both sections' overflows
  // in one shot; GroupedView renders the rows against this state.
  const [sessionsOverflow, setSessionsOverflow] = useState<string[]>([])
  // Pinned-session sublists fold independently from the workspace row. This
  // is browser-local view state (like "show more"): reloading the browser
  // starts with pinned rows expanded, and section collapses prune it.
  const [pinnedSessionsCollapsed, setPinnedSessionsCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const togglePinnedSessions = useCallback((key: string): void => {
    setPinnedSessionsCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes
  // focus after the slide (the built-in browser's gesture).
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const searchButtonRef = useRef<HTMLButtonElement | null>(null)
  // Consume the rail's open-search intent exactly once: the ref keeps the
  // first-render value even if StrictMode replays the render.
  const searchIntent = useRef(pendingSearchIntent)
  useEffect(() => { pendingSearchIntent = false }, [])
  const [searchOpen, setSearchOpen] = useState(searchIntent.current)
  const [searchOnExpand, setSearchOnExpand] = useState(searchIntent.current)
  const searchVisible = searchOpen || query !== ''
  const closeSearch = (): void => {
    pendingSearchIntent = false
    setQuery('')
    setSearchOpen(false)
    setSearchOnExpand(false)
    searchButtonRef.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!wide || !searchOnExpand) return
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus({ preventScroll: true })
      setSearchOnExpand(false)
    }, EXPAND_SLIDE_MS)
    return () => { window.clearTimeout(timer) }
  }, [wide, searchOnExpand])

  // ── External search trigger surface ─────────────────────────────────────
  // Our registered core shortcut command drives THIS owner-local search handle.
  // The in-field keycap hint reads the core catalog, never search callbacks.
  // The legacy window mirror remains for compatibility.
  // The handle's shape is deliberately one capability per method:
  //  - `focusSearch()` runs the SAME two-step the rail button runs — arm the
  //    `searchOnExpand` gesture, then request the shell expansion — so
  //    "focus while collapsed" and "focus while wide" are one code path (the
  //    effect above is the only place that touches the input's focus: no
  //    duplicate, drift-prone focus logic here). `expandSidebar()` is a no-op
  //    request while already wide, and the slide-length delay before the
  //    focus is the built-in gesture's timing, not a divergence;
  //  - `setQuery()` replaces the `query` state directly (React state setters
  //    are safe to call through a stable wrapper), and the value survives a
  //    collapsed→wide fold.
  const focusSearch = useCallback((): void => {
    // The wide region may be a fresh mount after this expand: hand the intent
    // across the fold, then open in THIS instance too (already wide).
    pendingSearchIntent = true
    setSearchOpen(true)
    setSearchOnExpand(true)
    expandSidebar()
  }, [expandSidebar])
  const setSearchQuery = useCallback((next: string): void => { setQuery(next) }, [setQuery])
  // The clear button empties the query and returns focus to the field so the
  // filtered list restores and typing can continue in one gesture.
  const clearSearch = useCallback((): void => {
    setQuery('')
    searchInputRef.current?.focus({ preventScroll: true })
  }, [setQuery])
  const readSearchInput = useCallback((): HTMLInputElement | null => searchInputRef.current, [])
  // Publish/withdraw the handle with the region's mount. `installSearchHandle`
  // restores the previous owner on cleanup, so StrictMode's setup/cleanup
  // replay and spec remounts never leave a dead handle behind.
  useEffect(
    () => installSearchHandle({ focus: focusSearch, setQuery: setSearchQuery, input: readSearchInput }),
    [focusSearch, setSearchQuery, readSearchInput],
  )
  // Legacy imperative mirror for programmatic compatibility. Our shortcut
  // command calls the owner-local handle directly and never reads this global.
  useEffect(() => {
    const mirror: EnhancedWorkspaceGlobal = {
      focusSearch,
      setSearchQuery,
      searchInput: readSearchInput,
      searchAvailable: () => true,
      querySelector: SEARCH_INPUT_SELECTOR,
      railButtonSelector: SEARCH_RAIL_BUTTON_SELECTOR,
    }
    const host = window as unknown as Record<string, EnhancedWorkspaceGlobal | undefined>
    const previous = host[SEARCH_GLOBAL_KEY]
    host[SEARCH_GLOBAL_KEY] = mirror
    return () => {
      if (host[SEARCH_GLOBAL_KEY] === mirror) {
        if (previous === undefined) delete host[SEARCH_GLOBAL_KEY]
        else host[SEARCH_GLOBAL_KEY] = previous
      }
    }
  }, [focusSearch, setSearchQuery, readSearchInput])

  // Read once per mount, independently of baseline arrival. Cancellation
  // detaches obsolete effects (including StrictMode's setup/cleanup replay).
  const initialSync = storeSync.get(actions)
  const loadRef = useRef<ReturnType<typeof persistence.load> | null>(null)
  const [loaded, setLoaded] = useState<LoadedSnapshot | null>(null)
  const revisionRef = useRef(initialSync?.revision ?? 0)
  const lastSavedRef = useRef<string | null>(initialSync?.lastSaved ?? null)
  const waitUnavailableRef = useRef(false)
  const [restoreStatus, setRestoreStatus] = useState<'unknown' | 'restored' | 'empty' | 'failed'>(() => initialSync === undefined ? 'unknown' : 'restored')
  const hydratedRef = useRef(initialSync !== undefined)
  const rememberSync = (next: Partial<StoreSyncState>): void => {
    const current = storeSync.get(actions) ?? { revision: 0, lastSaved: null }
    storeSync.set(actions, { ...current, ...next })
  }
  useEffect(() => {
    if (hydratedRef.current) return
    let cancelled = false
    loadRef.current ??= Promise.resolve().then(() => persistence.load())
    void loadRef.current.then(snapshot => {
      if (!cancelled) setLoaded(normalizeLoaded(snapshot))
    }, error => {
      if (cancelled) return
      console.warn('dsh-enhanced-workspace: envelope load failed; writes disabled', error)
      setRestoreStatus('failed')
    })
    return () => { cancelled = true }
  }, [persistence, actions])

  // Restore only with the CURRENT authoritative baseline. An empty list
  // before baselinesReady is not evidence that every saved workspace died.
  useEffect(() => {
    if (hydratedRef.current || loaded === null || workspaces.phase !== 'ready') return
    hydratedRef.current = true
    try {
      const snapshot = loaded
      if (snapshot.envelope !== null) {
        // A tree edited while loading cannot safely replace the disk tree.
        // Keep the in-memory edit, but do not silently overwrite durable data.
        const root = state.folders[ROOT_FOLDER_ID]
        if (Object.keys(state.folders).length !== 1 || root === undefined
          || root.children.length !== 0) {
          throw new Error('tree changed before restore completed')
        }
        actions.restoreEnvelope(snapshot.envelope, workspaces.items.map(workspace => workspace.workspaceId))
        // Hydration replaces the durable fields but keeps the runtime
        // availability account (the envelope never carries it). Re-run the
        // probe once so a verdict from before the load — a directory that
        // vanished or came back while the envelope was in flight — is
        // refreshed against the restored state. `hydratedRef` makes this
        // effect one-shot and the probe never calls back into hydration, so
        // the bump cannot feed itself.
        setAvailabilityTick(value => value + 1)
        lastSavedRef.current = durableJson(snapshot.envelope)
      } else {
        lastSavedRef.current = durableJson(state)
      }
      revisionRef.current = snapshot.revision
      rememberSync({ revision: snapshot.revision, lastSaved: lastSavedRef.current })
      setRestoreStatus(snapshot.envelope === null ? 'empty' : 'restored')
    } catch (error) {
      console.warn('dsh-enhanced-workspace: envelope restore failed; writes disabled', error)
      setRestoreStatus('failed')
    }
  }, [loaded, workspaces.phase === 'ready', workspaces.items, state.folders, actions])
  const persistedReady = restoreStatus === 'restored' || restoreStatus === 'empty'
  const starSessionId = currentSessionIdOf(sessions)
  const starSession = starSessionId === undefined ? undefined : sessions.byId[starSessionId]
  const currentFavorite = starSessionId !== undefined && (state.favoriteSessionIds ?? []).includes(starSessionId)
  useEffect(() => bindSessionStar(
    persistedReady && starSession !== undefined && !starSession.blank && starSessionId !== undefined
      ? { favorite: currentFavorite, toggle: () => actions.setSessionFavorite(starSessionId, !currentFavorite) }
      : undefined,
  ), [persistedReady, starSessionId, starSession?.blank, currentFavorite, actions])

  // No adoption or pruning may race durable restore.
  useEffect(() => {
    if (!persistedReady || workspaces.phase !== 'ready') return
    actions.retainLiveKeys(workspaces.items.map(workspace => workspace.workspaceId))
    for (const workspace of workspaces.items) {
      if (folderOfWorkspace(state.folders, workspace.workspaceId) === undefined) {
        actions.adoptWorkspace(workspace.workspaceId)
      }
    }
  }, [persistedReady, workspaces.phase === 'ready', workspaces.items, state.folders, actions])

  const [saveFailed, setSaveFailed] = useState(false)
  const lastFavorites = useRef(state.favoriteSessionIds)
  const lastTodos = useRef(state.todoSessionIds)
  const lastCompletionReads = useRef(state.completionReadAtById)
  const lastPins = useRef(state.pinnedWorkspaceIds)
  // Failed reads never authorize a write, including a later edit or reconnect.
  useEffect(() => {
    if (!persistedReady || workspaces.phase !== 'ready') return
    const snapshot = durableJson(state)
    if (snapshot === lastSavedRef.current) return
    const save = (): void => {
      void persistence.save(state, revisionRef.current).then(result => {
        if (result !== undefined) {
          revisionRef.current = result.revision
          lastSavedRef.current = durableJson(result.envelope)
        } else {
          lastSavedRef.current = snapshot
        }
        rememberSync({ revision: result !== undefined ? result.revision : revisionRef.current, lastSaved: lastSavedRef.current })
        setSaveFailed(false)
      }, error => {
        if (error instanceof StaleWorkspaceRevisionError) {
          revisionRef.current = error.revision
          if (error.envelope !== null) {
            actions.restoreEnvelope(error.envelope, workspaces.items.map(workspace => workspace.workspaceId))
            lastSavedRef.current = durableJson(error.envelope)
          }
          rememberSync({ revision: error.revision, lastSaved: lastSavedRef.current })
          setSaveFailed(false)
          return
        }
        setSaveFailed(true)
        console.warn('dsh-enhanced-workspace: envelope save failed', error)
      })
    }
    // Session tags, read acknowledgements and pin edits are deliberate actions:
    // send now rather than losing a pending debounce on immediate refresh.
    const favoritesChanged = lastFavorites.current !== state.favoriteSessionIds
    lastFavorites.current = state.favoriteSessionIds
    const completionReadsChanged = lastCompletionReads.current !== state.completionReadAtById
    lastCompletionReads.current = state.completionReadAtById
    const todosChanged = lastTodos.current !== state.todoSessionIds
    lastTodos.current = state.todoSessionIds
    const pinsChanged = lastPins.current !== state.pinnedWorkspaceIds
    lastPins.current = state.pinnedWorkspaceIds
    if (favoritesChanged || completionReadsChanged || todosChanged || pinsChanged) {
      save()
      return
    }
    const timer = setTimeout(save, PERSIST_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [persistedReady, workspaces.phase === 'ready', state, persistence, actions, workspaces.items])

  // Host-side tool mutations bump the revision without touching this store.
  // Long-poll the same revision and refresh the durable fields when another
  // writer wins; transient browser state stays in the store.
  useEffect(() => {
    if (!persistedReady || workspaces.phase !== 'ready') return
    if (waitUnavailableRef.current) return
    const wait = persistence.wait
    if (typeof wait !== 'function') return
    let cancelled = false
    const loop = async (): Promise<void> => {
      while (!cancelled) {
        try {
          const snapshot = await wait.call(persistence, revisionRef.current)
          if (cancelled) return
          if (snapshot.revision <= revisionRef.current) continue
          revisionRef.current = snapshot.revision
          if (snapshot.envelope !== null) {
            actions.restoreEnvelope(snapshot.envelope, workspaces.items.map(workspace => workspace.workspaceId))
            lastSavedRef.current = durableJson(snapshot.envelope)
          }
          rememberSync({ revision: snapshot.revision, lastSaved: lastSavedRef.current })
        } catch (error) {
          if (cancelled) return
          if (error instanceof LayoutProtocolUnavailableError) {
            waitUnavailableRef.current = true
            console.warn('dsh-enhanced-workspace: Host half is older than the client bundle; restart DSH to enable layout refresh and organizer tools')
            return
          }
          console.warn('dsh-enhanced-workspace: layout wait failed', error)
          await new Promise(resolve => setTimeout(resolve, 3000))
        }
      }
    }
    void loop()
    return () => { cancelled = true }
  }, [persistedReady, workspaces.phase, workspaces.items, actions, persistence])

  // Passive recency stamps refresh on a new query send: the host bumps a
  // session's updatedAt on durable session activity (a send dominates), so a
  // stamp advancing past the previous pass marks the session's workspace.
  // Workspace row clicks / opens / session starts never touch — the recency
  // module ranks dirs by real query activity, not by browsing.
  const workspaceIdBySession = useMemo(() => {
    const map = new Map<SessionId, WorkspaceId>()
    for (const workspace of workspaces.items) {
      for (const id of workspace.sessionIds) map.set(id, workspace.workspaceId)
    }
    return map
  }, [workspaces.items])
  const seenUpdatedAtRef = useRef<Readonly<Record<string, number>>>({})
  useEffect(() => {
    const observation = observeSessionActivity(seenUpdatedAtRef.current, sessions.byId)
    seenUpdatedAtRef.current = observation.seen
    if (observation.advanced.length === 0) return
    const touched = new Set<WorkspaceId>()
    for (const sessionId of observation.advanced) {
      const workspaceId = workspaceIdBySession.get(sessionId)
      if (workspaceId !== undefined) touched.add(workspaceId)
    }
    // One stamp per workspace per batch (a burst of sessions sends one touch).
    for (const workspaceId of touched) actions.touchWorkspace(workspaceId)
  }, [sessions, workspaceIdBySession, actions])

  // Host flat-order reconciliation: after every tree change, move the Host
  // registry order onto the tree's depth-first order with the minimal move
  // set, so every other surface (picker, rail, flat lists) follows the tree.
  useEffect(() => {
    if (!persistedReady || workspaces.phase !== 'ready' || workspaces.items.length === 0) return
    const current = workspaces.items.map(workspace => workspace.workspaceId)
    const desired = treeOrder(state.folders)
    const deltas = orderDeltas(current, desired)
    if (deltas.length === 0) return
    void (async () => {
      for (const move of deltas) {
        try {
          await insertWorkspaceBefore(move.workspaceId, move.beforeWorkspaceId)
        } catch (error) {
          // Non-fatal by design: the tree stays the display authority; the
          // next mutation retries the reconciliation.
          console.warn('dsh-enhanced-workspace: host order reconcile failed', move, error)
        }
      }
    })()
  }, [persistedReady, workspaces.phase === 'ready', workspaces.items, state.folders, insertWorkspaceBefore])

  // First-encounter expansion (built-in parity): the group holding the
  // selected session opens unless the user already recorded a choice, so the
  // workspace that collects the current session shows its rows right away.
  const currentGroup = useMemo(() => {
    if (starSessionId === undefined) return undefined
    return (workspaces.items.find(workspace => workspace.sessionIds.includes(starSessionId))
      ?.workspaceId as string | undefined) ?? UNGROUPED_KEY
  }, [starSessionId, workspaces.items])
  useEffect(() => {
    if (currentGroup === undefined || Object.hasOwn(state.groupExpansion, currentGroup)) return
    actions.setGroupExpanded(currentGroup, true)
  }, [currentGroup, state.groupExpansion, actions])

  // An explicit palette jump must reveal its target even after the user
  // collapsed it. Passive current-session observations above stay conservative.
  useEffect(() => {
    if (!persistedReady || workspaces.phase !== 'ready') return
    return bindWorkspaceNavigation(({ workspaceId, sessionId }) => {
      const workspace = workspaces.items.find(item => item.workspaceId === workspaceId)
      if (!workspace || !workspace.sessionIds.includes(sessionId as SessionId)) return
      setChats(chatScope.workspaceIds.has(workspaceId))
      setChatQuery('')
      setProjectQuery('')
      actions.touchWorkspace(workspace.workspaceId)
      actions.setGroupExpanded(workspaceId, true)
      const recentKey = `${RECENT_GROUP_KEY_PREFIX}${workspaceId}`
      actions.setGroupExpanded(recentKey, true)
      let folderId = folderOfWorkspace(state.folders, workspace.workspaceId)
      const seen = new Set<string>()
      while (folderId !== undefined && folderId !== ROOT_FOLDER_ID && !seen.has(folderId)) {
        seen.add(folderId)
        actions.setFolderExpanded(folderId, true)
        folderId = state.folders[folderId]?.parentFolderId ?? undefined
      }
      if (gitIndex) {
        const tree = treeOfCwd(gitIndex, workspace.path)
        if (tree) actions.setGroupExpanded(`${REPO_GROUP_KEY_PREFIX}${tree.repoKey}`, true)
        const members = workspace.sessionIds.flatMap((id) => {
          const summary = sessions.byId[id]
          if (summary === undefined) return []
          const cwd = sessionWorkingDirectory(summary)
          return [cwd === undefined ? { id: summary.id } : { id: summary.id, cwd }]
        })
        for (const group of deriveSubworkspaceGroups(workspace.path, members, gitIndex)) {
          if (!group.sessionIds.includes(sessionId as SessionId)) continue
          for (const rowKey of [workspaceId, recentKey]) {
            const key = `${SUBWS_GROUP_KEY_PREFIX}${rowKey}:${group.key}`
            actions.setGroupExpanded(key, true)
          }
        }
      }
      setSearchQuery('')
      if (!wide) expandSidebar()
    })
  }, [persistedReady, workspaces.phase, workspaces.items, state.folders, sessions.byId, gitIndex, actions, setSearchQuery, wide, expandSidebar, chatScope])

  // Cmd/Ctrl+N — New Session in the CURRENT workspace: the row plus-button
  // effect (expand the workspace's session group, then start) applied to the
  // workspace of the session in focus, or the recent workspace without one —
  // the same fallback chain the runtime's startSession resolves. The handler
  // rides a ref so the listener is installed exactly once per mount while
  // every keystroke sees the latest selection (navigation re-renders never
  // re-register it). Scope: a browser-region mechanism — it lives while this
  // region is mounted; the shell's rail New Session button covers the
  // collapsed-sidebar case. Unknown chords and already-handled events pass
  // through untouched.
  const newSessionRef = useRef<(event: KeyboardEvent) => void>(() => {})
  newSessionRef.current = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.repeat) return
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() !== 'n') return
    event.preventDefault()
    event.stopPropagation()
    if (chats) {
      startSessionInDefault()
      return
    }
    const currentId = currentSessionIdOf(sessions)
    const currentWorkspaceId = currentId === undefined
      ? undefined
      : workspaceIdBySession.get(currentId)
    const workspaceId = currentWorkspaceId && !chatScope.workspaceIds.has(currentWorkspaceId)
      ? currentWorkspaceId : activeList[0]?.workspaceId
    if (workspaceId !== undefined) {
      actions.setGroupExpanded(workspaceId, true)
      startSession(workspaceId)
    } else {
      // No workspace anywhere: the runtime clears into the New Session view.
      startSession()
    }
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => { newSessionRef.current(event) }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [])

  // Content search input: while the query is non-blank the browser filters
  // the original dirs list in place (see `filterForestByQuery`), hides the
  // recency module, and restores everything on an empty query.
  const searching = query.trim() !== ''

  const addWorkspace = async (path: string): Promise<void> => {
    try {
      const created = await createWorkspace({ path })
      actions.adoptWorkspace(created.workspaceId)
    } catch (error) {
      console.warn('dsh-enhanced-workspace: add workspace failed', error)
    }
  }

  // ── Directory-flow hole (plugin-owned key) ───────────────────────────────
  // The official `sidebar.workspaces.directoryFlow` hole is declared by the
  // built-in browser entry, which stays on the ledger under shadowing — a
  // declaration-less shadowing entry can neither re-declare nor render it
  // (SlotOwnershipError). So the add entry renders THIS plugin's own hole,
  // with the same owner conversation as the built-in flow contract
  // (`EnhancedDirectoryFlowOwnerProps`): the occupant owns everything between
  // `open` and the picked path; the owner adopts. Unoccupied → the native
  // `pickDirectory()` fallback keeps the entry fully self-owned.
  const directoryFlowAvailable = useDirectoryFlow(identity)
  const [flowOpen, setFlowOpen] = useState(false)
  const [flowBusy, setFlowBusy] = useState(false)
  // Withdraw an open flow whose occupant unloaded mid-interaction (nobody is
  // left to cancel) — the built-in picker's posture.
  useEffect(() => {
    if (flowOpen && !directoryFlowAvailable) setFlowOpen(false)
  }, [flowOpen, directoryFlowAvailable])
  const flowOwner: EnhancedDirectoryFlowOwnerProps = {
    open: flowOpen,
    busy: flowBusy,
    onPicked: (path: string) => {
      setFlowBusy(true)
      void addWorkspace(path).finally(() => { setFlowBusy(false) })
      setFlowOpen(false)
    },
    onCancel: () => { setFlowOpen(false) },
    onError: (message: string) => {
      console.warn('dsh-enhanced-workspace: add workspace flow failed', message)
      setFlowOpen(false)
    },
  }
  /** The region's Add entry: occupied hole → hand the picking interaction to
   *  the hole's occupant; unoccupied → open the native directory picker. */
  const openAddEntry = (): void => {
    if (directoryFlowAvailable) setFlowOpen(true)
    else void (async () => {
      try {
        const path = await pickDirectory()
        if (path !== null) await addWorkspace(path)
      } catch (error) {
        console.warn('dsh-enhanced-workspace: pick directory failed', error)
      }
    })()
  }

  // The ungrouped bucket's plus button: start a session in DSH's first-use
  // default Workspace. `initializeDefault` creates/registers it through the
  // official Host mechanism (no path derivation here); an ineligible
  // installation (undefined) or a host without the capability falls back to
  // the region's own add-workspace entry. Failures stay on the official
  // recovery path: warn + a transient notice, nothing persisted or faked.
  const defaultWorkspaceBusy = useRef(false)
  const defaultWorkspaceAbort = useRef<AbortController | null>(null)
  const [defaultWorkspaceFailedSeq, setDefaultWorkspaceFailedSeq] = useState(0)
  const [pendingDefaultWorkspaceId, setPendingDefaultWorkspaceId] = useState<WorkspaceId | null>(null)
  useEffect(() => () => {
    defaultWorkspaceAbort.current?.abort()
    defaultWorkspaceAbort.current = null
  }, [])
  // The Host registry response can land before the workspace list projection
  // publishes the new row; the baseline reconcile would prune an early
  // adoption (and its expansion). Re-apply both once the baseline lists it.
  useEffect(() => {
    if (pendingDefaultWorkspaceId === null) return
    if (!workspaces.items.some(workspace => workspace.workspaceId === pendingDefaultWorkspaceId)) return
    actions.adoptWorkspace(pendingDefaultWorkspaceId)
    actions.setGroupExpanded(pendingDefaultWorkspaceId, true)
    setPendingDefaultWorkspaceId(null)
  }, [pendingDefaultWorkspaceId, workspaces.items, actions])
  const startSessionInDefault = (): void => {
    if (defaultWorkspaceBusy.current || creating !== null) return
    setCreating('chat')
    defaultWorkspaceBusy.current = true
    const controller = new AbortController()
    defaultWorkspaceAbort.current?.abort()
    defaultWorkspaceAbort.current = controller
    void (async () => {
      if (chatScope.shared) return chatScope.shared
      const initialized = await initializeDefault(controller.signal)
      if (initialized || !chats || controller.signal.aborted) return initialized
      const picked = await pickDirectory()
      if (controller.signal.aborted || picked === null) return undefined
      return createWorkspace({ path: picked })
    })()
      .then((workspace) => {
        if (controller.signal.aborted) return
        if (workspace === undefined) {
          if (!chats) openAddEntry()
          return
        }
        actions.setWorkRoot(workspace.path)
        setChats(true)
        setChatQuery('')
        actions.adoptWorkspace(workspace.workspaceId)
        actions.setGroupExpanded(workspace.workspaceId, true)
        setPendingDefaultWorkspaceId(workspace.workspaceId)
        startSession(workspace.workspaceId)
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return
        console.warn('dsh-enhanced-workspace: default workspace initialization failed', error)
        setDefaultWorkspaceFailedSeq(seq => seq + 1)
      })
      .finally(() => {
        if (defaultWorkspaceAbort.current === controller) defaultWorkspaceAbort.current = null
        defaultWorkspaceBusy.current = false
        setCreating(null)
      })
  }

  // The explicit "new work session" action: resolve the default work root
  // (default Workspace, official first-use initialization, or a one-time
  // picked fallback), prepare `<root>/<date>/<sessionId>/` on the Host,
  // register it as a Workspace, then create a fresh Session under the
  // pre-generated id. The Host owns the date/time and canonical path.
  const workSessionBusy = useRef(false)
  const workSessionAbort = useRef<AbortController | null>(null)
  const [workSessionFailedSeq, setWorkSessionFailedSeq] = useState(0)
  const [pendingWorkWorkspaceId, setPendingWorkWorkspaceId] = useState<WorkspaceId | null>(null)
  useEffect(() => () => {
    workSessionAbort.current?.abort()
    workSessionAbort.current = null
  }, [])
  // A freshly registered work-session Workspace can be pruned by the
  // baseline reconcile before the Host's workspace projection lists it;
  // replay adoption + expansion once it appears.
  useEffect(() => {
    if (pendingWorkWorkspaceId === null) return
    if (!workspaces.items.some(workspace => workspace.workspaceId === pendingWorkWorkspaceId)) return
    actions.adoptWorkspace(pendingWorkWorkspaceId)
    actions.setGroupExpanded(pendingWorkWorkspaceId, true)
    setPendingWorkWorkspaceId(null)
  }, [pendingWorkWorkspaceId, workspaces.items, actions])
  const createWorkSession = (): void => {
    if (workSessionBusy.current || creating !== null) return
    setCreating('work')
    workSessionBusy.current = true
    const controller = new AbortController()
    workSessionAbort.current?.abort()
    workSessionAbort.current = controller
    let registeredWorkspaceId: WorkspaceId | undefined
    let sessionCreated = false
    void (async () => {
      try {
        let root = state.workRoot ?? chatScope.shared?.path
        if (root === undefined) {
          let defaultWorkspace: WorkspaceView | undefined
          try {
            defaultWorkspace = await initializeDefault(controller.signal)
          } catch (error) {
            if (controller.signal.aborted) return
            console.warn('dsh-enhanced-workspace: default workspace lookup failed; falling back to a picked root', error)
          }
          if (controller.signal.aborted) return
          if (defaultWorkspace !== undefined) {
            root = defaultWorkspace.path
            actions.adoptWorkspace(defaultWorkspace.workspaceId)
          } else {
            const picked = await pickDirectory()
            if (controller.signal.aborted || picked === null) return
            // The Host endpoint only accepts a registered Workspace path as
            // the work root; register the picked fallback directory first.
            const rootWorkspace = await createWorkspace({ path: picked })
            root = rootWorkspace.path
            actions.adoptWorkspace(rootWorkspace.workspaceId)
          }
        }
        actions.setWorkRoot(root)
        const sessionId = `session-${crypto.randomUUID()}` as SessionId
        const prepared = await prepareWorkSessionDirectory({ root, sessionId })
        if (controller.signal.aborted) return
        actions.setWorkRoot(prepared.root)
        const workspace = await createWorkspace({ path: prepared.path })
        registeredWorkspaceId = workspace.workspaceId
        try {
          await renameWorkspace(workspace.workspaceId, prepared.title)
        } catch (error) {
          console.warn('dsh-enhanced-workspace: work-session placeholder title failed', error)
        }
        actions.adoptWorkspace(workspace.workspaceId)
        actions.setGroupExpanded(workspace.workspaceId, true)
        setPendingWorkWorkspaceId(workspace.workspaceId)
        if (controller.signal.aborted) {
          setPendingWorkWorkspaceId(null)
          await deleteWorkspace(workspace.workspaceId).catch((error: unknown) => {
            console.warn('dsh-enhanced-workspace: work-session rollback failed', error)
          })
          return
        }
        const created = await createSession({ workspaceId: workspace.workspaceId, sessionId })
        sessionCreated = true
        if (controller.signal.aborted) return
        setChats(true)
        setChatQuery('')
        open(created)
      } catch (error) {
        if (controller.signal.aborted) return
        console.warn('dsh-enhanced-workspace: work session creation failed', error)
        if (registeredWorkspaceId !== undefined && !sessionCreated) {
          setPendingWorkWorkspaceId(null)
          await deleteWorkspace(registeredWorkspaceId).catch((rollbackError: unknown) => {
            console.warn('dsh-enhanced-workspace: work-session rollback failed', rollbackError)
          })
        }
        setWorkSessionFailedSeq(seq => seq + 1)
      } finally {
        if (workSessionAbort.current === controller) workSessionAbort.current = null
        workSessionBusy.current = false
        setCreating(null)
      }
    })()
  }

  const view = useMemo(
    () => ({
      folderExpansion: state.folderExpansion,
      groupExpansion: state.groupExpansion,
      archivedFilter,
      orderBy: state.orderBy,
      sessionOrderBy: state.sessionOrderByAccount,
      ungroupedOrder: state.sessionOrderByAccount[FLAT_SESSION_ORDER_KEY],
      ungroupedLabel: t('ungrouped'),
      defaultWorkspaceLabel: t('defaultWorkspaceName'),
    }),
    [state.folderExpansion, state.groupExpansion, archivedFilter, state.orderBy, state.sessionOrderByAccount, t],
  )
  const forest = useMemo(
    () => deriveFolderForest(sessions, workspaces.items, state.folders, workspaces.archivedSessionIds, view, statuses, pinnedSessionIds),
    [sessions, workspaces.items, state.folders, workspaces.archivedSessionIds, view, statuses, pinnedSessionIds],
  )
  // Work-session Workspaces start with a Host-local time placeholder title
  // (or the path-derived session id). Once the session receives its real
  // title, adopt it once; a later manual Workspace rename is left alone.
  const workTitleSyncRef = useRef(new Set<string>())
  useEffect(() => {
    const root = state.workRoot
    if (root === undefined) return
    for (const workspace of workspaces.items) {
      const location = workSessionLocationOf(workspace.path, root)
      if (location === undefined) continue
      if (!isWorkSessionPlaceholderTitle(workspace.title, location.sessionId)) continue
      const session = workspace.sessionIds
        .map(id => sessions.byId[id])
        .find((summary): summary is SessionSummary => summary !== undefined && !summary.blank)
      const desired = session?.displayTitle.trim()
      if (desired === undefined || desired === '' || desired === workspace.title) continue
      if (workTitleSyncRef.current.has(workspace.workspaceId)) continue
      workTitleSyncRef.current.add(workspace.workspaceId)
      void renameWorkspace(workspace.workspaceId, desired)
        .catch((error: unknown) => {
          console.warn('dsh-enhanced-workspace: work-session title sync failed', error)
        })
        .finally(() => {
          workTitleSyncRef.current.delete(workspace.workspaceId)
        })
    }
  }, [workspaces.items, sessions.byId, state.workRoot, renameWorkspace])
  // Archive scoping keeps the ungrouped bucket in the ordinary view: its
  // sessions belong to no Workspace, so dropping them would hide real rows.
  // The archive view itself is a Workspace list, so it hides that bucket.
  const scopedIds = useMemo(
    () => new Set<string>(scopedList.map(workspace => workspace.workspaceId)),
    [scopedList],
  )
  const scopedForest = useMemo(
    () => markFilter === 'archived'
      ? filterForestByWorkspaceIds(forest, scopedIds)
      : excludeArchivedWorkspaces(forest, excludedIds),
    [forest, scopedIds, excludedIds, markFilter],
  )
  // Observe every workspace, not only the five recent rows: status clearing
  // starts a grace deadline even for a workspace outside the base budget.
  // Keep this UI-only memory above the rail/search/mode branches so those
  // switches neither clear nor prolong a running grace period.
  const [recentRetention, setRecentRetention] = useState<ReadonlyMap<string, number | null>>(() => new Map())
  const [recentClock, setRecentClock] = useState(() => Date.now())
  const busyTerminalWorkspaceIds = useMemo(
    () => new Set([...terminalEntries].filter(([, entry]) => (entry.summary?.busy ?? 0) > 0).map(([id]) => id)),
    [terminalEntries],
  )
  const retentionRows = useMemo(
    () => deriveRecentWorkspaces(activeList, sessions, state.recentTouchById, Infinity, view, workspaces.archivedSessionIds, statuses, pinnedSessionIds),
    [activeList, sessions, state.recentTouchById, view, workspaces.archivedSessionIds, statuses, pinnedSessionIds],
  )
  useEffect(() => {
    setRecentRetention(previous => observeRecentRetention(previous, retentionRows, Date.now(), busyTerminalWorkspaceIds))
  }, [retentionRows, recentClock, busyTerminalWorkspaceIds])
  useEffect(() => {
    const deadlines = [...recentRetention.values()].filter((deadline): deadline is number => deadline !== null)
    if (deadlines.length === 0) return
    const timer = setTimeout(() => setRecentClock(Date.now()), Math.max(0, Math.min(...deadlines) - Date.now()))
    return () => clearTimeout(timer)
  }, [recentRetention])
  const recents = useMemo(
    () => deriveRecentWorkspaces(activeList, sessions, state.recentTouchById, RECENTS_LIMIT, view, workspaces.archivedSessionIds, statuses, pinnedSessionIds, recentRetention, Date.now(), busyTerminalWorkspaceIds),
    [activeList, sessions, state.recentTouchById, view, workspaces.archivedSessionIds, statuses, pinnedSessionIds, recentRetention, recentClock, busyTerminalWorkspaceIds],
  )
  const visibleSessions = useMemo(() => deriveFlat(sessions, workspaces.archivedSessionIds, statuses, archivedFilter, pinnedSessionIds),
    [sessions, workspaces.archivedSessionIds, statuses, archivedFilter, pinnedSessionIds])
  const chatRows = useMemo(() => {
    if (!chats) return []
    const hidden = new Set(archivedList.flatMap(item => item.sessionIds))
    return filterFlatByQuery(visibleSessions.filter(row => chatScope.sessionIds.has(row.id) && !hidden.has(row.id)), chatQuery)
  }, [chats, archivedList, chatScope, visibleSessions, chatQuery])
  const flat = useMemo(
    () => {
      // Sessions accounted to archived Workspaces leave the ordinary flat
      // list and are the only rows the archive view shows.
      const archivedSessionIds = new Set<string>(
        archivedList.flatMap(workspace => workspace.sessionIds),
      )
      return scopeFlatRows(
        markFilter === 'archived' ? visibleSessions : visibleSessions.filter(row => !chatScope.sessionIds.has(row.id)),
        archivedSessionIds,
        markFilter === 'archived',
      )
    },
    [visibleSessions, chatScope, archivedList, markFilter],
  )
  // While searching, the SAME tree renders filtered down to the matching
  // dirs (workspace title / cwd basename / session title hits; folders keep
  // the match path) — no separate results surface. The recency module is
  // omitted in this state (`recents={[]}` below).
  const markedWorkspaceIds = useMemo(
    () => deriveMarkedWorkspaceIds(markFilter, scopedList, sessions, workspaces.archivedSessionIds, state),
    [markFilter, scopedList, sessions, workspaces.archivedSessionIds, state.todoSessionIds, state.favoriteSessionIds],
  )
  const markedForest = useMemo(
    () => filterForestByWorkspaceIds(scopedForest, markedWorkspaceIds),
    [scopedForest, markedWorkspaceIds],
  )
  const filteredForest = useMemo(
    () => searching
      ? filterForestByQuery(markedForest, sessions, workspaces.items, query, workspaces.archivedSessionIds, archivedFilter)
      : markedForest,
    [searching, markedForest, sessions, workspaces.items, query, workspaces.archivedSessionIds, archivedFilter],
  )
  const markedFlat = useMemo(() => {
    if (markedWorkspaceIds === undefined) return flat
    const sessionIds = new Set(scopedList.filter(workspace => markedWorkspaceIds.has(workspace.workspaceId)).flatMap(workspace => workspace.sessionIds))
    return flat.filter(session => sessionIds.has(session.id))
  }, [flat, markedWorkspaceIds, scopedList])
  const filteredFlat = useMemo(
    () => searching ? filterFlatByQuery(markedFlat, query) : markedFlat,
    [searching, markedFlat, query],
  )
  // The archived-only view is a filter state too: it names its filter and
  // presents the recovered rows without the recency module above them.
  const filtering = searching || markFilter !== 'all' || archivedOnly
  const searchEmpty = filtering
    && (state.groupBy === 'flat'
      ? filteredFlat.length === 0
      : filteredForest.topRows.length === 0
        && filteredForest.ungrouped === undefined)
  // The archive views name their own filter; an active query takes precedence,
  // otherwise a non-matching search would claim the archive is empty. The
  // workspace archive wins when it has nothing at all to show.
  const archivedEmptyState: 'workspace' | 'session' | undefined = !searching && markFilter === 'archived'
    && (!archivedOnly || archivedList.length === 0)
    ? 'workspace'
    : !searching && archivedOnly ? 'session' : undefined

  // --- Browser-owned dialog seats (outlive row unmounts during collapse) ---

  /** Folder create/rename target carrying its live seat id. */
  interface FolderInputTarget extends InputDialogState { folderId: FolderId }
  interface FolderCreateTarget extends InputDialogState { parentFolderId: FolderId }
  interface FolderDeleteTarget extends ConfirmDialogState { folderId: FolderId }
  interface FolderMoveTarget extends MoveToDialogState { folderId: FolderId }
  interface WorkspaceRenameTarget extends InputDialogState { workspaceId: WorkspaceId }
  interface WorkspaceRelocateTarget {
    workspaceId: WorkspaceId
    /** Current display title shown in the dialog header. */
    workspaceTitle: string
    /** Current workspace directory shown as the source path. */
    currentPath: string
  }
  interface WorkspaceDeleteTarget extends ConfirmDialogState { workspaceId: WorkspaceId }
  interface WorkspaceMoveTarget extends MoveToDialogState { workspaceId: WorkspaceId }
  interface SessionRenameTarget extends InputDialogState { sessionId: SessionId }

  const [createFolderTarget, setCreateFolderTarget] = useState<FolderCreateTarget | null>(null)
  const [renameFolderTarget, setRenameFolderTarget] = useState<FolderInputTarget | null>(null)
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<FolderDeleteTarget | null>(null)
  const [moveFolderTarget, setMoveFolderTarget] = useState<FolderMoveTarget | null>(null)
  const [renameWorkspaceTarget, setRenameWorkspaceTarget] = useState<WorkspaceRenameTarget | null>(null)
  const [relocateWorkspaceTarget, setRelocateWorkspaceTarget] = useState<WorkspaceRelocateTarget | null>(null)
  const [deleteWorkspaceTarget, setDeleteWorkspaceTarget] = useState<WorkspaceDeleteTarget | null>(null)
  const [moveWorkspaceTarget, setMoveWorkspaceTarget] = useState<WorkspaceMoveTarget | null>(null)
  const [renameSessionTarget, setRenameSessionTarget] = useState<SessionRenameTarget | null>(null)

  /** Live sibling-conflict hint for folder name inputs (create + rename). */
  const folderSiblingConflict = (parentFolderId: FolderId, excludeId: FolderId | undefined) =>
    (draft: string): string | undefined => {
      const trimmed = draft.trim()
      if (trimmed === '') return undefined
      const parent = state.folders[parentFolderId]
      if (parent === undefined) return undefined
      const duplicate = parent.children.some(child =>
        child.kind === 'folder' && child.id !== excludeId && state.folders[child.id]?.name === trimmed)
      return duplicate ? t('folderNameConflict') : undefined
    }

  /**
   * Live duplicate-title hint for the workspace rename input. The target is
   * excluded by Workspace identity, not by its displayed title: a default
   * Workspace is prefilled with its localized label while its stored title
   * stays `default-workspace` (DSH's rename-dialog semantics).
   */
  const workspaceNameConflict = (workspaceId: WorkspaceId) => (draft: string): string | undefined => {
    const trimmed = draft.trim()
    if (trimmed === '') return undefined
    const target = workspaces.items.find(workspace => workspace.workspaceId === workspaceId)
    if (target !== undefined && trimmed === target.title) return undefined
    return workspaces.items.some(workspace => workspace.workspaceId !== workspaceId && workspace.title === trimmed)
      ? t('renameConflict')
      : undefined
  }

  /** Live path validation and derived-name conflict hint for workspace relocation. */
  const workspaceRelocateConflict = (workspaceId: WorkspaceId, currentPath: string) =>
    (draft: string): string | undefined => {
      const trimmed = draft.trim()
      if (trimmed === '') return undefined
      const name = workspaceNameFromPath(trimmed)
      if (name === undefined) return t('relocatePathInvalid')
      if (trimmed === currentPath.trim()) return t('relocateSamePath')
      return workspaces.items.some(workspace =>
        workspace.workspaceId !== workspaceId && workspace.title === name)
        ? t('renameConflict')
        : undefined
    }

  // Confirm handlers are id-parameterized and close over no dialog state
  // (the seats carry the ids; error updates use functional setState), so the
  // menus and the dialog seats can hold their closures across renders.

  const confirmCreateFolder = (parentFolderId: FolderId, draft: string): void => {
    try {
      actions.createFolder(parentFolderId, draft.trim())
      setCreateFolderTarget(null)
    } catch (error) {
      setCreateFolderTarget(current => current === null
        ? current
        : { ...current, error: folderErrorMessage(error, t) })
    }
  }
  const confirmRenameFolder = (folderId: FolderId, draft: string): void => {
    try {
      actions.renameFolder(folderId, draft.trim())
      setRenameFolderTarget(null)
    } catch (error) {
      setRenameFolderTarget(current => current === null
        ? current
        : { ...current, error: folderErrorMessage(error, t) })
    }
  }
  const confirmDeleteFolder = (folderId: FolderId): void => {
    try {
      actions.deleteFolder(folderId)
      setDeleteFolderTarget(null)
    } catch (error) {
      setDeleteFolderTarget(current => current === null
        ? current
        : { ...current, error: folderErrorMessage(error, t) })
    }
  }
  const confirmMoveFolder = (folderId: FolderId, targetFolderId: FolderId): void => {
    try {
      actions.moveFolder(folderId, undefined, targetFolderId)
      setMoveFolderTarget(null)
    } catch (error) {
      setMoveFolderTarget(current => current === null
        ? current
        : { ...current, error: folderErrorMessage(error, t) })
    }
  }
  const confirmRenameWorkspace = (workspaceId: WorkspaceId, draft: string): void => {
    // The dialog seats carry the ids and the confirm closures are built at
    // menu-click time — a guard reading this render frame's seat state would
    // see the PRE-dialog value (null) forever after, silently swallowing the
    // confirm. The functional updater owns the freshness check; the RPC fires
    // unconditionally because a visible confirm button implies a live seat
    // (same posture as the synchronous folder actions).
    setRenameWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
      ? current
      : { ...current, busy: true, error: null })
    void renameWorkspace(workspaceId, draft.trim())
      .then(() => {
        setRenameWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
          ? current
          : null)
      })
      .catch((error: unknown) => {
        setRenameWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
          ? current
          : { ...current, busy: false, error: error instanceof Error ? error.message : String(error) })
      })
  }
  /** Display title for a session id named by a relocation refusal. */
  const sessionTitleOf = (sessionId: SessionId): string =>
    sessions.byId[sessionId]?.displayTitle ?? sessionId

  /** Current workspace title for the relocation dialog header. */
  const workspaceTitleOf = (workspaceId: WorkspaceId, path: string): string => {
    const workspace = workspaces.items.find(item => item.workspaceId === workspaceId)
    return workspace === undefined
      ? workspaceNameFromPath(path) ?? path
      : workspaceDisplayTitle(workspace.title, t('defaultWorkspaceName'))
  }

  /**
   * Reveal the relocated workspace: clear filters, expand its folders/groups,
   * and expand the sidebar when the shell is folded.
   */
  const revealWorkspace = (workspaceId: WorkspaceId): void => {
    const workspace = workspaces.items.find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) return
    setChats(false)
    setProjectQuery('')
    setChatQuery('')
    actions.setGroupExpanded(workspaceId, true)
    const recentKey = recentGroupKey(workspaceId)
    actions.setGroupExpanded(recentKey, true)
    let folderId = folderOfWorkspace(state.folders, workspaceId)
    const seen = new Set<string>()
    while (folderId !== undefined && folderId !== ROOT_FOLDER_ID && !seen.has(folderId)) {
      seen.add(folderId)
      actions.setFolderExpanded(folderId, true)
      folderId = state.folders[folderId]?.parentFolderId ?? undefined
    }
    if (gitIndex !== null && gitIndex !== undefined) {
      const tree = treeOfCwd(gitIndex, workspace.path)
      if (tree !== undefined) actions.setGroupExpanded(`${REPO_GROUP_KEY_PREFIX}${tree.repoKey}`, true)
      const members = workspace.sessionIds.flatMap((id) => {
        const summary = sessions.byId[id]
        if (summary === undefined) return []
        const cwd = sessionWorkingDirectory(summary)
        return [cwd === undefined ? { id: summary.id } : { id: summary.id, cwd }]
      })
      for (const group of deriveSubworkspaceGroups(workspace.path, members, gitIndex)) {
        for (const rowKey of [workspaceId, recentKey]) {
          actions.setGroupExpanded(`${SUBWS_GROUP_KEY_PREFIX}${rowKey}:${group.key}`, true)
        }
      }
    }
    if (!wide) expandSidebar()
  }
  const confirmDeleteWorkspace = (workspaceId: WorkspaceId): void => {
    // Same frame-capture trap as renameWorkspace above: the confirmation
    // closure lives on the seat object built before the dialog rendered, so
    // the old `deleteWorkspaceTarget` guard returned on the pre-dialog null
    // forever — the confirm button appeared dead (no busy, no RPC, no error).
    // Freshness now lives in the functional updater; the delete fires
    // unconditionally (a live dialog seat is guaranteed while the button is
    // on screen; unknown ids are idempotent on the host side).
    setDeleteWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
      ? current
      : { ...current, busy: true, error: null })
    void deleteWorkspace(workspaceId)
      .then(() => {
        setDeleteWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
          ? current
          : null)
      })
      .catch((error: unknown) => {
        setDeleteWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
          ? current
          : { ...current, busy: false, error: error instanceof Error ? error.message : String(error) })
      })
  }
  const confirmMoveWorkspace = (workspaceId: WorkspaceId, targetFolderId: FolderId): void => {
    try {
      actions.moveWorkspaceIn(workspaceId, targetFolderId)
      setMoveWorkspaceTarget(null)
    } catch (error) {
      setMoveWorkspaceTarget(current => current === null || current.workspaceId !== workspaceId
        ? current
        : { ...current, error: folderErrorMessage(error, t) })
    }
  }
  const confirmRenameSession = (sessionId: SessionId, draft: string): void => {
    // Frame-capture trap shared with rename/delete workspace: the seat's
    // confirm closure predates the dialog render, so a guard on this frame's
    // seat state would see the pre-dialog null forever. Functional updater
    // owns freshness; the RPC fires unconditionally.
    setRenameSessionTarget(current => current === null || current.sessionId !== sessionId
      ? current
      : { ...current, busy: true, error: null })
    void renameSession(sessionId, draft.trim())
      .then(() => {
        setRenameSessionTarget(current => current === null || current.sessionId !== sessionId
          ? current
          : null)
      })
      .catch((error: unknown) => {
        setRenameSessionTarget(current => current === null || current.sessionId !== sessionId
          ? current
          : { ...current, busy: false, error: error instanceof Error ? error.message : String(error) })
      })
  }

  const openers: RowOpeners = {
    onNewFolder: () => setCreateFolderTarget({ parentFolderId: ROOT_FOLDER_ID, title: t('newFolder'), label: t('folderName'), placeholder: t('folderNamePlaceholder'), initial: '', confirmLabel: t('confirm'), error: null, busy: false, confirm: draft => confirmCreateFolder(ROOT_FOLDER_ID, draft) }),
    onNewSubfolder: parentFolderId => setCreateFolderTarget({ parentFolderId, title: t('createFolderTitle'), label: t('folderName'), placeholder: t('folderNamePlaceholder'), initial: '', confirmLabel: t('confirm'), error: null, busy: false, confirm: draft => confirmCreateFolder(parentFolderId, draft) }),
    onRenameFolder: (folderId, name) => setRenameFolderTarget({
      folderId, title: t('renameFolderTitle'), label: t('folderName'),
      placeholder: t('folderNamePlaceholder'), initial: name, confirmLabel: t('rename'),
      error: null, busy: false, confirm: draft => confirmRenameFolder(folderId, draft),
    }),
    onDeleteFolder: (folderId, name, parentName) => setDeleteFolderTarget({
      folderId, title: t('deleteFolderTitle'),
      description: t('deleteFolderDescription', { parent: parentName }),
      confirmLabel: t('delete'), error: null, busy: false, confirm: () => confirmDeleteFolder(folderId),
    }),
    onMoveFolder: (folderId, name) => setMoveFolderTarget({
      folderId, title: t('moveFolderTitle'), description: t('moveToDescription'),
      excludedFolderId: folderId, subjectName: name, error: null, busy: false,
      confirm: targetFolderId => confirmMoveFolder(folderId, targetFolderId),
    }),
    onRenameWorkspace: (workspaceId, currentTitle) => setRenameWorkspaceTarget({
      workspaceId, title: t('renameWorkspaceTitle'), label: t('folderName'),
      placeholder: t('folderNamePlaceholder'), initial: currentTitle, confirmLabel: t('rename'),
      conflict: workspaceNameConflict(workspaceId), error: null, busy: false,
      confirm: draft => confirmRenameWorkspace(workspaceId, draft),
    }),
    onRelocateWorkspace: (workspaceId, currentPath) => setRelocateWorkspaceTarget({
      workspaceId,
      workspaceTitle: workspaceTitleOf(workspaceId, currentPath),
      currentPath,
    }),
    onDeleteWorkspace: (workspaceId, title) => setDeleteWorkspaceTarget({
      workspaceId, title: t('deleteWorkspaceTitle'), description: t('deleteWorkspaceDescription'),
      confirmLabel: t('deleteWorkspaceTitle'), error: null, busy: false, confirm: () => confirmDeleteWorkspace(workspaceId),
    }),
    onMoveWorkspace: (workspaceId, label) => setMoveWorkspaceTarget({
      workspaceId, title: t('moveWorkspaceTitle'), description: t('moveToDescription'),
      excludedFolderId: undefined, subjectName: label, error: null, busy: false,
      confirm: targetFolderId => confirmMoveWorkspace(workspaceId, targetFolderId),
    }),
    onRenameSession: (sessionId, currentTitle) => setRenameSessionTarget({
      sessionId, title: t('renameSessionTitle'), label: t('folderName'),
      placeholder: t('folderNamePlaceholder'), initial: currentTitle, confirmLabel: t('rename'),
      error: null, busy: false, confirm: draft => confirmRenameSession(sessionId, draft),
    }),
  }
  const toggleOverflow = (key: string): void => setSessionsOverflow(keys => toggled(keys, key))
  const collapseWorkspaceSessions = (key: string): void => {
    // Reset only the "show remaining" state for this occurrence and its
    // subgroups. Keep the Space and every subgroup's expansion untouched.
    const subPrefix = `${SUBWS_GROUP_KEY_PREFIX}${key}:`
    setSessionsOverflow(keys => keys.filter(candidate => candidate !== key && !candidate.startsWith(subPrefix)))
  }
  // Pinned shortcuts own their expansion and overflow independently.
  const collapsePinned = (): void => {
    actions.collapsePinned()
    setSessionsOverflow(keys => keys.filter(key => !key.startsWith(PINNED_GROUP_KEY_PREFIX)))
    setPinnedSessionsCollapsed(keys => new Set([...keys].filter(key => !key.startsWith(PINNED_GROUP_KEY_PREFIX))))
  }
  // The recents header's collapse: only the recency module's rows fold (its
  // `recent:` keyspace) — the workspace list below keeps its expansion, and
  // only the recency rows' "show more" overflows reset with them.
  const collapseRecents = (): void => {
    actions.collapseRecents()
    setSessionsOverflow(keys => keys.filter(key => !key.startsWith(RECENT_GROUP_KEY_PREFIX)))
    setPinnedSessionsCollapsed(keys => new Set([...keys].filter(key => !key.startsWith(RECENT_GROUP_KEY_PREFIX))))
  }
  // The "all" header's collapse: only this section's expandable rows — the
  // folder forest and the tree/ungrouped session groups — fold back; recency
  // and pinned rows keep their expansion; only this section's overflows reset.
  const collapseAll = (): void => {
    actions.collapseAll()
    setSessionsOverflow(keys => keys.filter(key => key.startsWith(RECENT_GROUP_KEY_PREFIX) || key.startsWith(PINNED_GROUP_KEY_PREFIX)))
    setPinnedSessionsCollapsed(keys => new Set([...keys].filter(key => key.startsWith(RECENT_GROUP_KEY_PREFIX) || key.startsWith(PINNED_GROUP_KEY_PREFIX))))
  }
  // The browser header folds pinned, recent and workspace-list rows,
  // including folders, and resets every section's show-more overflow.
  const collapseEverything = (): void => {
    actions.collapseEverything()
    setSessionsOverflow([])
    setPinnedSessionsCollapsed(new Set())
  }

  return (
    // The region folds with the shell: `wide` renders the full browser, the
    // 56px rail (`css.rail`) only the two icon controls below. The wide
    // chrome unmounts at the collapse settle (the shell fades it out while
    // it is still `wide`) and remounts with the fade-in animation on expand.
    <div className={`${css.region} ${wide ? css.wide : css.rail}`} data-dsh-enhanced-workspace="browser">
      {wide && saveFailed && <div role="alert">{t('persistenceSaveFailed')}</div>}
      {defaultWorkspaceFailedSeq > 0 && (
        <Toast
          key={defaultWorkspaceFailedSeq}
          text={t('defaultWorkspaceFailed')}
          icon={<IconWarningOutlineRegular />}
          onDone={() => { setDefaultWorkspaceFailedSeq(0) }}
        />
      )}
      {workSessionFailedSeq > 0 && (
        <Toast
          key={workSessionFailedSeq}
          text={t('workSessionFailed')}
          icon={<IconWarningOutlineRegular />}
          onDone={() => { setWorkSessionFailedSeq(0) }}
        />
      )}
      {wide && (
        <header className={css.header}>
          <div className={css.title} ref={titleRef}>
            <button
              ref={workspacesTabRef}
              type="button"
              aria-pressed={!chats}
              aria-label={tabAriaLabel(t('workspaces'), tabStatus.workspace, t)}
              data-dsh-enhanced-workspace="workspaces"
              onClick={() => { setChats(false); setSearchOpen(false) }}
            >
              <span data-tab-label="true">{t('workspaces')}</span>
              <TabStatusHint scope="workspace" counts={tabStatus.workspace} targetLabel={t('workspaces')} t={t} />
            </button>
            <button
              ref={chatsTabRef}
              type="button"
              aria-pressed={chats}
              aria-label={tabAriaLabel(t('chats'), tabStatus.chat, t)}
              data-dsh-enhanced-workspace="chats"
              onClick={() => { setChats(true); setSearchOpen(false) }}
            >
              <span data-tab-label="true">{t('chats')}</span>
              <TabStatusHint scope="chat" counts={tabStatus.chat} targetLabel={t('chats')} t={t} />
            </button>
            {tabIndicator && (
              <span
                className={css.titleIndicator}
                aria-hidden="true"
                data-dsh-enhanced-workspace="scope-indicator"
                style={{ transform: `translateX(${tabIndicator.left}px)`, width: tabIndicator.width }}
              />
            )}
          </div>
          <div className={css.headerActions}>
            {!chats && <Tooltip label={t('collapseEverything')} side="bottom" delayMs={500}>
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('collapseEverything')}
                onClick={collapseEverything}
              >
                <IconChevronUpOutlineRegular />
              </button>
            </Tooltip>}
            <Tooltip label={t('searchAria')} side="bottom" delayMs={500}>
              <button
                ref={searchButtonRef}
                type="button"
                className={css.iconButton}
                aria-label={t('searchAria')}
                aria-expanded={searchVisible}
                data-dsh-enhanced-workspace="search-button"
                onMouseDown={event => event.preventDefault()}
                onClick={() => { if (searchVisible) closeSearch(); else focusSearch() }}
              >
                <IconSearchOutlineRegular size={16} />
              </button>
            </Tooltip>
            {!chats && <ViewOptionsMenu
              groupBy={state.groupBy}
              markFilter={markFilter}
              archivedFilter={archivedFilter}
              onMarkFilterPick={setMarkFilter}
              onArchivedFilterPick={filter => actions.setArchivedFilter(filter)}
              orderBy={state.orderBy}
              onGroupPick={mode => actions.setGroupBy(mode)}
              onOrderPick={mode => actions.setOrderBy(mode)}
              t={t}
            />}
            {!chats && <Tooltip label={t('addWorkspace')} side="bottom" delayMs={500}>
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('addWorkspace')}
                onClick={openAddEntry}
              >
                <IconProjectAddOutlineRegular />
              </button>
            </Tooltip>}
          </div>
        </header>
      )}
      {wide
        ? (
          <div
            className={css.searchBar}
            hidden={!searchVisible}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget) && query === '' && !searchOnExpand) {
                setSearchOpen(false)
              }
            }}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.stopPropagation()
                closeSearch()
              }
            }}
          >
            {/* The field is one quiet containment: icon, input and the clear
                button share a single filled, hairline-bordered box (the
                input's own chrome is stripped in CSS). */}
            <div className={css.searchField}>
              <IconSearchOutlineRegular size={14} className={css.searchIcon} />
              <input
                ref={searchInputRef}
                className={css.searchInput}
                type="search"
                aria-label={t('searchAria')}
                /* The effective core shortcut for assistive tech; omitted
                   while the command is unbound (no catalog row). */
                aria-keyshortcuts={searchShortcut?.aria}
                /* Stable external marker: the DOM fallback trigger path
                   (`SEARCH_INPUT_ATTR_VALUE`, contract.ts). Class names are
                   hashed per build; this attribute is the contract. */
                data-dsh-enhanced-workspace="search"
                placeholder={t('searchPlaceholder')}
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
              {/* Custom clear affordance, replacing the native WebKit X (the
                  `::-webkit-search-cancel-button` is suppressed in CSS so
                  Chromium never paints a second one). Always mounted so the
                  field's width never jumps while typing; emptied queries
                  render it hidden + inert. */}
              <button
                type="button"
                className={query !== '' ? css.searchClear : `${css.searchClear} ${css.searchClearHidden}`}
                aria-label={t('clearSearch')}
                // Keep pointer presses from moving focus before the click.
                // Keyboard activation still uses the normal button behavior.
                onMouseDown={event => event.preventDefault()}
                onClick={clearSearch}
              >
                <IconCloseOutlineRegular size={12} />
              </button>
              {/* Effective core shortcut hint inside the field's right edge.
                  Read from `ctx.shortcuts.catalog` (not a slot): an unbound
                  command renders nothing, and the field owner keeps the seat
                  inert and hides it on focus or whenever there is a query. */}
              {searchShortcut !== undefined && searchShortcut.keys.length > 0 && (
                <span className={query === '' ? css.searchHint : `${css.searchHint} ${css.searchHintHidden}`}>
                  <ShortcutKeys keys={searchShortcut.keys} />
                </span>
              )}
            </div>
          </div>
        )
        : (
          // The collapsed rail: search expands the shell and lands in the
          // input (built-in gesture); add opens the directory picker right
          // from the rail. 36px boxes, primary ink, 12px rhythm — the shell's
          // rail spec.
          <div className={css.railActions}>
            <Tooltip label={t('addWorkspace')} delayMs={500}>
              <button
                type="button"
                className={css.railButton}
                aria-label={t('addWorkspace')}
                onClick={openAddEntry}
              >
                <IconProjectAddOutlineRegular size={18} />
              </button>
            </Tooltip>
            <Tooltip label={t('searchAria')} delayMs={500}>
              <button
                type="button"
                className={css.railButton}
                aria-label={t('searchAria')}
                /* Stable external marker (SEARCH_RAIL_BUTTON_ATTR_VALUE):
                   a DOM fallback clicks this while the input is absent, then
                   waits for the fold and focuses the input. */
                data-dsh-enhanced-workspace="search-button"
                onClick={focusSearch}
              >
                <IconSearchOutlineRegular size={18} />
              </button>
            </Tooltip>
          </div>
        )}
      {/* The directory-flow hole stays mounted while occupied (the built-in
          posture): the occupant owns everything between `open` and the picked
          path and hides itself while `open` is false, so its in-progress
          state survives open/close cycles. */}
      {directoryFlowAvailable && renderSlot(DIRECTORY_FLOW_SLOT, flowOwner)}
      {/* Always-mounted seat keeps the region's flex slot while the tree
          itself is wide-only. */}
      {wide && chats && <div className={css.chatActions}>
        <button type="button" disabled={creating !== null} title={t('sharedChat')} onClick={startSessionInDefault}>
          <IconPlusOutlineRegular />{t('newChat')}{creating === 'chat' && '…'}
        </button>
        <button type="button" disabled={creating !== null} title={t('separateChat')} onClick={createWorkSession}>
          <IconProjectAddOutlineRegular />{t('newWorkSession')}{creating === 'work' && '…'}
        </button>
      </div>}
      <div className={css.scroll} ref={scrollRef} onScroll={event => { scrollPositions.current[Number(chats)] = event.currentTarget.scrollTop }}>
        <WorkspaceIconBadgeContext.Provider value={owner => renderSlot(WORKSPACE_ICON_BADGE_SLOT, owner)}>
        <WorkspaceTerminalsContext.Provider value={terminalEntries}>
        {wide && (chats
          ? chatRows.length > 0
            ? <FlatList props={props} rows={chatRows} workIds={chatScope.workIds} onRename={openers.onRenameSession} fileTreeUi={undefined} />
            : <div role="status" className={css.emptyState}>
                {searching ? t('searchNoMatches') : archivedOnly ? t('archivedSessionsEmpty') : t('chatEmpty')}
                {archivedOnly && <button type="button" className={css.emptyAction} onClick={() => actions.setArchivedFilter('default')}>{t('archivedSessionsViewOthers')}</button>}
              </div>
          : filtering
          ? searchEmpty
            ? (
              // The filtered tree is fully empty — a centered glyph over one
              // quiet line instead of a blank area (the query stays; clearing
              // it restores the list). Mirrors the built-in browser's empty
              // placeholder: 24px icon, 80px top offset, tertiary ink.
              <div className={css.emptyState} role="status">
                {archivedEmptyState !== undefined
                  ? <IconArchiveOutlineRegular size={24} />
                  : <IconSearchOutlineRegular size={24} />}
                <div>
                  {archivedEmptyState === 'workspace' ? t('archivedEmpty')
                    : archivedEmptyState === 'session' ? t('archivedSessionsEmpty')
                      : t('searchNoMatches')}
                </div>
                {archivedEmptyState === 'session' && (
                  <button
                    type="button"
                    className={css.emptyAction}
                    onClick={() => actions.setArchivedFilter('default')}
                  >
                    {t('archivedSessionsViewOthers')}
                  </button>
                )}
              </div>
            )
            : state.groupBy === 'flat'
              ? <FlatList props={props} rows={filteredFlat} onRename={openers.onRenameSession} fileTreeUi={fileTreeUi} />
              : <GroupedView
                props={props}
                topRows={filteredForest.topRows}
                markedWorkspaceIds={markedWorkspaceIds ?? scopedIds}
                // While filtering, the recency module is omitted: the user
                // sees only the matching dirs of the original list.
                recents={[]}
                recentsTotal={retentionRows.length}
                ungrouped={filteredForest.ungrouped}
                openers={openers}
                sessionsOverflow={sessionsOverflow}
                onToggleOverflow={toggleOverflow}
                pinnedSessionsCollapsed={pinnedSessionsCollapsed}
                onTogglePinnedSessions={togglePinnedSessions}
                 onCollapseWorkspaceSessions={collapseWorkspaceSessions}
                onCollapseRecents={collapseRecents}
                onCollapsePinned={collapsePinned}
                onCollapseAll={collapseAll}
                git={gitSeat}
                query={query}
                fileTreeUi={fileTreeUi}
                onStartSessionInDefault={startSessionInDefault}
                onCreateWorkSession={createWorkSession}
              />
          : state.groupBy === 'flat'
            ? <FlatList props={props} rows={flat} onRename={openers.onRenameSession} fileTreeUi={fileTreeUi} />
            : <GroupedView
              props={props}
              topRows={scopedForest.topRows}
              markedWorkspaceIds={scopedIds}
              recents={recents}
              recentsTotal={retentionRows.length}
              ungrouped={scopedForest.ungrouped}
              openers={openers}
              sessionsOverflow={sessionsOverflow}
              onToggleOverflow={toggleOverflow}
              pinnedSessionsCollapsed={pinnedSessionsCollapsed}
              onTogglePinnedSessions={togglePinnedSessions}
                 onCollapseWorkspaceSessions={collapseWorkspaceSessions}
              onCollapseRecents={collapseRecents}
              onCollapsePinned={collapsePinned}
              onCollapseAll={collapseAll}
              git={gitSeat}
              query={query}
              fileTreeUi={fileTreeUi}
              onStartSessionInDefault={startSessionInDefault}
              onCreateWorkSession={createWorkSession}
            />)}
        </WorkspaceTerminalsContext.Provider>
        </WorkspaceIconBadgeContext.Provider>
      </div>
      {createFolderTarget !== null && (
        <InputDialog
          state={{
            ...createFolderTarget,
            conflict: folderSiblingConflict(createFolderTarget.parentFolderId, undefined),
          }}
          onCancel={() => setCreateFolderTarget(null)}
          t={t}
        />
      )}
      {renameFolderTarget !== null && (
        <InputDialog
          state={{
            ...renameFolderTarget,
            conflict: folderSiblingConflict(
              state.folders[renameFolderTarget.folderId]?.parentFolderId ?? ('root' as FolderId),
              renameFolderTarget.folderId,
            ),
          }}
          onCancel={() => setRenameFolderTarget(null)}
          t={t}
        />
      )}
      {deleteFolderTarget !== null && (
        <ConfirmDialog state={deleteFolderTarget} onCancel={() => setDeleteFolderTarget(null)} t={t} />
      )}
      {moveFolderTarget !== null && (
        <MoveToDialog state={moveFolderTarget} folders={state.folders} onCancel={() => setMoveFolderTarget(null)} t={t} />
      )}
      {renameWorkspaceTarget !== null && (
        <InputDialog state={renameWorkspaceTarget} onCancel={() => setRenameWorkspaceTarget(null)} t={t} />
      )}
      {relocateWorkspaceTarget !== null && (
        <RelocateDialog
          key={relocateWorkspaceTarget.workspaceId}
          workspaceId={relocateWorkspaceTarget.workspaceId}
          workspaceTitle={relocateWorkspaceTarget.workspaceTitle}
          currentPath={relocateWorkspaceTarget.currentPath}
          validatePath={workspaceRelocateConflict(
            relocateWorkspaceTarget.workspaceId,
            relocateWorkspaceTarget.currentPath,
          )}
          sessionTitleOf={sessionTitleOf}
          relocateWorkspace={relocateWorkspace}
          killSessions={killSessions}
          localizeRelocateError={error => relocateErrorMessage(error, t)}
          onRevealWorkspace={revealWorkspace}
          onClose={() => { setRelocateWorkspaceTarget(null) }}
          t={t}
        />
      )}
      {deleteWorkspaceTarget !== null && (
        <ConfirmDialog state={deleteWorkspaceTarget} onCancel={() => setDeleteWorkspaceTarget(null)} t={t} />
      )}
      {moveWorkspaceTarget !== null && (
        <MoveToDialog state={moveWorkspaceTarget} folders={state.folders} onCancel={() => setMoveWorkspaceTarget(null)} t={t} />
      )}
      {renameSessionTarget !== null && (
        <InputDialog state={renameSessionTarget} onCancel={() => setRenameSessionTarget(null)} t={t} />
      )}
    </div>
  )
}

/** Row menu openers supplied by the browser root (dialog seats live there). */
interface RowOpeners {
  onNewFolder: () => void
  onNewSubfolder: (parentFolderId: FolderId) => void
  onRenameFolder: (folderId: FolderId, name: string) => void
  onDeleteFolder: (folderId: FolderId, name: string, parentName: string) => void
  onMoveFolder: (folderId: FolderId, name: string) => void
  onRenameWorkspace: (workspaceId: WorkspaceId, title: string) => void
  onRelocateWorkspace: (workspaceId: WorkspaceId, currentPath: string) => void
  onDeleteWorkspace: (workspaceId: WorkspaceId, title: string) => void
  onMoveWorkspace: (workspaceId: WorkspaceId, label: string) => void
  onRenameSession: (sessionId: SessionId, title: string) => void
}

/** Row callbacks shared by every leaf and folder row. */
interface RowCallbacks {
  onToggleGroup: (key: string) => void
  onToggleFolder: (folderId: FolderId) => void
  onWorkspaceClick: (key: string) => void
  isPinnedSessionsCollapsed: (key: string) => boolean
  onTogglePinnedSessions: (key: string) => void
  onCollapseWorkspaceSessions: (key: string) => void
  onMarkWorkspaceRead: (workspaceIds: readonly WorkspaceId[]) => void
  hasUnreadCompletions: (workspaceIds: readonly WorkspaceId[]) => boolean
  hasWorkspaceTodo: (workspaceId: WorkspaceId | undefined) => boolean
  isWorkspacePinned: (workspaceId: WorkspaceId) => boolean
  onToggleWorkspacePinned: (workspaceId: WorkspaceId) => void
  /** Whether this Workspace is archived (user archive or directory missing). */
  isWorkspaceArchived: (workspaceId: WorkspaceId) => boolean
  /** Whether the archive is automatic because the directory is gone. */
  isWorkspaceMissing: (workspaceId: WorkspaceId) => boolean
  onToggleWorkspaceArchived: (workspaceId: WorkspaceId) => void
  onSessionOpen: (sessionId: SessionId) => void
  onStartSession: (workspaceId: WorkspaceId, key: string) => void
  /** Start a session in DSH's first-use default Workspace (ungrouped bucket +). */
  onStartSessionInDefault: () => void
  /** Create a fresh session in a dated per-session Workspace under the default work root. */
  onCreateWorkSession: () => void
  openers: RowOpeners
  t: EnhancedWorkspaceBrowserProps['t']
  /** Workspace whose PATH binds to a tree root (the "在目标树继续" resolver). */
  workspaceIdForTree?: (treeRoot: string) => WorkspaceId | undefined
  /** Source session title of a workspace row (current session when it lives
   *  there, else the row's first visible session) — the title carried over
   *  by "在目标树继续". */
  sessionTitleFor?: (workspaceId: WorkspaceId) => string | undefined
  /** Continue in a target tree: new session in the bound workspace, or
   *  register the tree first when no workspace owns it yet. The source
   *  workspace names the title to carry over. */
  onContinueInTree?: (tree: GitTreeInfoJSON, sourceWorkspaceId: WorkspaceId | undefined) => void
}

/**
 * The archive verb of one Workspace row. A directory-missing Workspace is
 * archived automatically and would re-archive on the next probe, so its
 * unarchive entry stays disabled instead of appearing to do nothing.
 * @param workspaceId - the row's Workspace.
 * @param callbacks - the row callbacks carrying the archive sets.
 * @returns the menu entry for the row's ellipsis menu.
 */
function workspaceArchiveMenuEntry(workspaceId: WorkspaceId, callbacks: RowCallbacks): MenuEntry {
  if (!callbacks.isWorkspaceArchived(workspaceId)) {
    return { id: 'archive', label: callbacks.t('archiveWorkspace'), icon: <IconArchiveOutlineRegular /> }
  }
  const missing = callbacks.isWorkspaceMissing(workspaceId)
  return {
    id: 'archive',
    label: callbacks.t(missing ? 'unarchiveWorkspaceMissing' : 'unarchiveWorkspace'),
    icon: <IconUnarchiveOutlineRegular />,
    disabled: missing,
  }
}

/** Drag & drop seat shared by every workspace and folder row. */
interface DragSeat {
  dragSource: DragSource | null
  /** The whole dragged set when the grab row was part of a multi-selection
   *  (display-ordered, see `orderedDragSources`); a single entry otherwise. */
  dragSources: readonly DragSource[]
  appendWorkspaceFolderId: FolderId | null
  onDragStart: (source: DragSource) => void
  /** Optional row-level drop guard, used before claiming a native dragover. */
  canDropAt?: (target: DropTarget) => boolean
  onDragOver: (target: DropTarget) => void
  onDragLeave: (kind: DropTarget['kind'], id: string) => void
  onDragEnd: () => void
  onDrop: (source: DragSource, target: DropTarget) => void
  /** Visual drop zone for a row during an active drag, or undefined. */
  dropZoneOf: (kind: DropTarget['kind'], id: string) => DropZone | undefined
}

/**
 * Multi-selection seat shared by every draggable workspace and folder row:
 * ⌘/Ctrl+click toggles a row's membership (never its expand state), plain
 * clicks clear the set before their normal toggle. The selection is
 * ephemeral view state (not persisted): it lives and dies with the browser
 * mount. The ungrouped bucket row (no workspace id) has no seat entry. */
interface SelectSeat {
  /** Whether the row is part of the current multi-selection. */
  isSelected: (kind: DragKind, id: string) => boolean
  /** ⌘/Ctrl+click: toggle the row's membership. */
  toggle: (kind: DragKind, id: string) => void
  /** Clear the whole selection (plain click on an unselected row). */
  clear: () => void
}

/** Session-row verbs (grouped leaf rows and the flat list share this seat). */
interface SessionRowSeat {
  onOpen: (sessionId: SessionId) => void
  onRename: (sessionId: SessionId, title: string) => void
  onFork: (sessionId: SessionId) => void
  onArchive: (sessionId: SessionId) => void
  onUnarchive: (sessionId: SessionId) => void
  isPinned: (sessionId: SessionId) => boolean
  onTogglePin: (sessionId: SessionId) => void
  isFavorite: (sessionId: SessionId) => boolean
  onToggleFavorite: (sessionId: SessionId) => void
  isTodo: (sessionId: SessionId) => boolean
  onToggleTodo: (sessionId: SessionId) => void
  t: EnhancedWorkspaceBrowserProps['t']
}

/** The recency module plus the full workspace list: the root's interleaved
 *  rows (folder forest and root-level leaves) and the ungrouped bucket. */
function GroupedView(props: {
  props: EnhancedWorkspaceBrowserProps
  topRows: readonly FolderRowNode[]
  markedWorkspaceIds?: ReadonlySet<string> | undefined
  recents: ReturnType<typeof deriveRecentWorkspaces>
  /** Total active Workspaces the complete recents panel would list. */
  recentsTotal: number
  ungrouped: WorkspaceLeaf | undefined
  openers: RowOpeners
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  pinnedSessionsCollapsed: ReadonlySet<string>
  onTogglePinnedSessions: (key: string) => void
  onCollapseWorkspaceSessions: (key: string) => void
  onCollapseRecents: () => void
  onCollapsePinned: () => void
  onCollapseAll: () => void
  /** Active search query (repo view filters groups and members against it). */
  query: string
  /** Git seat: repo grouping + subworkspace groups
   *  derive from it. `probe: null` renders every git surface in
   *  its no-git fallback. `markers` carries the dsh-remote workspace
   *  markers (mirror rows show their branch in the hover card only — no
   *  row pill). */
  git: { probe: GitProbeResultJSON | null; markers: WorkspaceMachineMarkers; onRefresh: () => void }
  /** The optional fileTreeUi v2 service (undefined → built-in rows). When
   *  present the WHOLE tree renders through the provider's FileTree
   *  framework (this module builds the row models per section). */
  fileTreeUi: FileTreeUiServiceV2 | undefined
  /** Start a session in DSH's first-use default Workspace (ungrouped bucket +). */
  onStartSessionInDefault: () => void
  /** Create a fresh session in a dated per-session Workspace under the default work root. */
  onCreateWorkSession: () => void
}): ReactNode {
  const { t, actions, startSession } = props.props
  const state = props.props.useStore(identity)
  // Framework feeds are real hooks: they MUST run at the component top level
  // (a call inside useMemo would be an invalid hook call under the real DSH
  // runtime; the jsdom fixtures hide it because their selectors are plain
  // functions).
  const workspaceList = props.props.useWorkspaces(identity)
  const pinnedSessionIds = workspaceList.pinnedSessionIds ?? []
  const sessionList = props.props.useSessions(identity)
  const statuses = sessionStatusTableOf(props.props.useSessionStatus(identity), state.completionReadAtById, sessionList)
  const unreadRevisions = (workspaceIds: readonly WorkspaceId[]): Record<string, number> => {
    const ids = new Set(workspaceIds)
    const revisions: Record<string, number> = {}
    for (const workspace of workspaceList.items) {
      if (!ids.has(workspace.workspaceId)) continue
      for (const id of workspace.sessionIds) {
        const summary = sessionList.byId[id]
        if (summary === undefined || summary.blank || summary.origin === 'subagent'
          || workspaceList.archivedSessionIds.includes(id) || summary.running
          || statuses.get(id)?.pendingInteraction !== undefined
          || !statuses.get(id)?.completionUnread) continue
        revisions[id] = summary.updatedAt
      }
    }
    return revisions
  }
  // Workspace → session cwd list, for the git aggregation (cross-tree
  // count + subworkspace groups): the derived leaves only carry sessions
  // while expanded, so the git layer reads the live session list directly.
  const sessionCwdsByWorkspace = useMemo(() => {
    const map = new Map<WorkspaceId, readonly { id: SessionId; cwd?: string }[]>()
    for (const workspace of workspaceList.items) {
      const list: { id: SessionId; cwd?: string }[] = []
      for (const id of workspace.sessionIds) {
        const summary = sessionList.byId[id]
        if (summary === undefined) continue
        const cwd = sessionWorkingDirectory(summary)
        list.push(cwd === undefined ? { id } : { id, cwd })
      }
      map.set(workspace.workspaceId, list)
    }
    return (workspaceId: WorkspaceId | undefined): readonly { id: SessionId; cwd?: string }[] =>
      workspaceId === undefined ? [] : (map.get(workspaceId) ?? [])
  }, [workspaceList, sessionList])
  // Tree root → workspace bound to it (via workspace PATHS), for the
  // "在目标树继续" resolver: a tree may have zero (unregistered) or one owner.
  const treeWorkspaceIndex = useMemo(() => {
    const index = new Map<string, WorkspaceId>()
    if (props.git.probe === null) return index
    for (const workspace of workspaceList.items) {
      const tree = treeOfCwd(props.git.probe, workspace.path)
      if (tree !== undefined && !index.has(tree.root)) index.set(tree.root, workspace.workspaceId)
    }
    return index
  }, [props.git.probe, workspaceList])
  // Expanded group-key set for the subworkspace headers (`tw:` keys live in
  // the same groupExpansion map the section collapse-all already clears).
  const expandedKeys = useMemo(() => {
    const set = new Set<string>()
    for (const [key, value] of Object.entries(state.groupExpansion)) {
      if (value) set.add(key)
    }
    return set
  }, [state.groupExpansion])
  /** Source title for the continue carry-over: the current session's title
   *  when it belongs to this row, else the row's first visible session. */
  const sessionTitleFor = (workspaceId: WorkspaceId): string | undefined => {
    const current = currentSessionIdOf(sessionList)
    if (current !== undefined) {
      const owner = workspaceList.items.find(workspace => workspace.sessionIds.includes(current))
      if (owner !== undefined && owner.workspaceId === workspaceId) {
        const summary = sessionList.byId[current]
        if (summary !== undefined && !summary.blank) return summary.displayTitle
      }
    }
    const workspace = workspaceList.items.find(candidate => candidate.workspaceId === workspaceId)
    for (const id of workspace?.sessionIds ?? []) {
      const summary = sessionList.byId[id]
      if (summary !== undefined && !summary.blank && summary.origin !== 'subagent') return summary.displayTitle
    }
    return undefined
  }
  // Pinning is a shortcut, not a move: preserve the folder account and derive
  // full leaves even for workspaces inside collapsed folders.
  const pinnedIds = state.pinnedWorkspaceIds ?? []
  // Archive membership: pinned shortcuts and row menus read the same sets the
  // browser derived, so an archived Workspace never surfaces as a shortcut.
  const archivedWorkspaceIds = archivedWorkspaceIdSet(state)
  const missingWorkspaceIds = new Set<string>(state.missingWorkspaceIds ?? [])
  // Pinned rows are explicit shortcuts over the whole Workspace list; they
  // must not be pulled into the derived default-work area (that would lock
  // their pin reordering).
  const { workRoot: _pinnedWorkRoot, ...pinnedViewState } = state
  const pinnedForest = deriveFolderForest(
    sessionList, workspaceList.items, state.folders, workspaceList.archivedSessionIds,
    { ...pinnedViewState, sessionOrderBy: state.sessionOrderByAccount,
      groupExpansion: Object.fromEntries(pinnedIds.map(id => [id, state.groupExpansion[pinnedGroupKey(id)] === true])),
      ungroupedLabel: t('ungrouped'),
      defaultWorkspaceLabel: t('defaultWorkspaceName'),
    },
    statuses,
    pinnedSessionIds,
  )
  const leavesById = new Map<WorkspaceId, WorkspaceLeaf>()
  const collectLeaves = (rows: readonly FolderRowNode[]): void => {
    for (const row of rows) {
      if (row.kind === 'folder') collectLeaves(row.node.rows)
      else if (row.leaf.workspaceId !== undefined) leavesById.set(row.leaf.workspaceId, row.leaf)
    }
  }
  collectLeaves(pinnedForest.topRows)
  const archivedOnly = (state.archivedFilter ?? 'default') === 'only'
  const pinnedRows = pinnedIds.flatMap(id => {
    if (archivedWorkspaceIds.has(id)) return []
    const leaf = leavesById.get(id)
    if (leaf === undefined || (props.markedWorkspaceIds !== undefined && !props.markedWorkspaceIds.has(id))) return []
    // The archived-only view lists archives: a shortcut without an archived
    // session would be a live workspace with nothing to show.
    if (archivedOnly && leaf.sessionCount === 0) return []
    return [{ ...leaf, key: pinnedGroupKey(id) }]
  })
  const visiblePinnedRows = props.query.trim() === '' ? pinnedRows : pinnedRows.filter(leaf => {
    const q = props.query.trim().toLowerCase()
    return [leaf.label, leaf.cwd ?? '', ...leaf.sessions.map(session => session.title),
      ...(workspaceList.items.find(workspace => workspace.workspaceId === leaf.workspaceId)?.sessionIds ?? [])
        .map(id => sessionList.byId[id]?.displayTitle ?? '')]
      .some(text => text.toLowerCase().includes(q))
  })
  const callbacks: RowCallbacks = {
    onCollapseWorkspaceSessions: props.onCollapseWorkspaceSessions,
    onMarkWorkspaceRead: ids => actions.markCompletionsRead(unreadRevisions(ids)),
    hasUnreadCompletions: ids => Object.keys(unreadRevisions(ids)).length > 0,
    hasWorkspaceTodo: workspaceId => workspaceId !== undefined && workspaceList.items.some(workspace =>
      workspace.workspaceId === workspaceId && workspace.sessionIds.some(id => {
        const session = sessionList.byId[id]
        return session !== undefined && !session.blank && session.origin !== 'subagent'
          && !workspaceList.archivedSessionIds.includes(id) && (state.todoSessionIds ?? []).includes(id)
      })),
    isWorkspacePinned: id => pinnedIds.includes(id),
    onToggleWorkspacePinned: id => actions.setWorkspacePinned(id, !pinnedIds.includes(id)),
    isWorkspaceArchived: id => archivedWorkspaceIds.has(id),
    isWorkspaceMissing: id => missingWorkspaceIds.has(id),
    onToggleWorkspaceArchived: id => actions.setWorkspaceArchived(id, !archivedWorkspaceIds.has(id)),
    onToggleGroup: key => actions.setGroupExpanded(key, !state.groupExpansion[key]),
    onToggleFolder: folderId => {
      if (isWorkAreaFolderId(folderId)) {
        actions.setFolderExpanded(folderId, state.folderExpansion[folderId] !== true)
        return
      }
      if (state.folderExpansion[folderId]) {
        actions.setFolderExpanded(folderId, false)
        return
      }
      const expansion = singleChildExpansion(props.topRows, folderId)
      for (const id of expansion.folderIds) actions.setFolderExpanded(id as FolderId, true)
      for (const key of expansion.groupKeys) actions.setGroupExpanded(key, true)
    },
    // Clicking a workspace row only toggles its session list — it never
    // refreshes the recency stamp (only a new query send does).
    onWorkspaceClick: key => {
      actions.setGroupExpanded(key, !state.groupExpansion[key])
    },
    isPinnedSessionsCollapsed: key => props.pinnedSessionsCollapsed.has(key),
    onTogglePinnedSessions: props.onTogglePinnedSessions,
    onSessionOpen: sessionId => props.props.open(sessionId),
    onStartSessionInDefault: props.onStartSessionInDefault,
    onCreateWorkSession: props.onCreateWorkSession,
    onStartSession: (workspaceId, key) => {
      actions.setGroupExpanded(key, true)
      startSession(workspaceId)
    },
    openers: props.openers,
    t,
    workspaceIdForTree: (treeRoot) => treeWorkspaceIndex.get(treeRoot),
    sessionTitleFor,
    onContinueInTree: (tree, sourceWorkspaceId) => {
      const workspaceId = treeWorkspaceIndex.get(tree.root)
      const title = sourceWorkspaceId === undefined ? undefined : sessionTitleFor(sourceWorkspaceId)
      const continueIn = (target: WorkspaceId): void => {
        actions.setGroupExpanded(target, true)
        props.props.continueInWorkspace(target, title).catch(error => {
          console.warn('dsh-enhanced-workspace: continue-in-tree failed', target, error)
        })
      }
      if (workspaceId !== undefined) {
        continueIn(workspaceId)
        return
      }
      // Unregistered tree: register it as a workspace, adopt, then continue.
      props.props.createWorkspace({ path: tree.root })
        .then(created => {
          actions.adoptWorkspace(created.workspaceId)
          continueIn(created.workspaceId)
        })
        .catch(error => {
          console.warn('dsh-enhanced-workspace: register-and-continue failed', tree.root, error)
        })
    },
  }
  const sessionSeat: SessionRowSeat = {
    isPinned: id => pinnedSessionIds.includes(id),
    onTogglePin: id => {
      const pinned = pinnedSessionIds.includes(id)
      const action = pinned ? props.props.unpinSession(id) : props.props.pinSession(id)
      action.catch((error: unknown) => {
        console.warn(`dsh-enhanced-workspace: session ${pinned ? 'unpin' : 'pin'} rejected`, error)
      })
    },
    isFavorite: id => (state.favoriteSessionIds ?? []).includes(id),
    onToggleFavorite: id => actions.setSessionFavorite(id, !(state.favoriteSessionIds ?? []).includes(id)),
    isTodo: id => (state.todoSessionIds ?? []).includes(id),
    onToggleTodo: id => actions.setSessionTodo(id, !(state.todoSessionIds ?? []).includes(id)),
    onOpen: callbacks.onSessionOpen,
    onRename: props.openers.onRenameSession,
    onFork: sessionId => props.props.forkSession(sessionId),
    onArchive: sessionId => {
      props.props.archiveSession(sessionId).catch((error: unknown) => {
        console.warn('dsh-enhanced-workspace: session archive rejected', error)
      })
    },
    onUnarchive: sessionId => {
      props.props.unarchiveSession(sessionId).catch((error: unknown) => {
        console.warn('dsh-enhanced-workspace: session unarchive rejected', error)
      })
    },
    t,
  }
  const topLevelLabel = t('moveDestinationTopLevel')
  // One relative-time stamp per render pass, shared by every session row's
  // hover card (the same posture as the built-in tree).
  const now = Date.now()

  // ── Multi-selection (⌘/Ctrl+click) + group drag ─────────────────────────
  // Ephemeral view state: a set of row selection keys (`workspace:<id>` /
  // `folder:<id>`, see selectionKeyOf), pruned to the VISIBLE rows whenever
  // the tree folds so a hidden selection can never ride along. Dragging a
  // selected row carries the whole selection (display-ordered); dragging an
  // unselected row makes it the selection and drags it alone.
  // Drag & drop seat: source + highlighted target live here; drops resolve
  // against the tree through the pure drag module and dispatch store actions
  // (guards fail non-fatally, see handleRowDrop).
  const dragSection = useRef<WorkspaceSection>('all')
  const [sectionHover, setSectionHover] = useState<WorkspaceSection | null>(null)
  const sectionOf = (target: EventTarget): WorkspaceSection | undefined => {
    const value = target instanceof Element
      ? target.closest<HTMLElement>('[data-workspace-section]')?.dataset.workspaceSection
      : undefined
    return value === 'pinned' || value === 'recents' || value === 'all' ? value : undefined
  }
  const [dragSource, setDragSource] = useState<DragSource | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const select: SelectSeat = {
    isSelected: (kind, id) => selected.has(selectionKeyOf(kind, id)),
    toggle: (kind, id) => {
      const key = selectionKeyOf(kind, id)
      setSelected(prev => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
    },
    clear: () => setSelected(new Set()),
  }
  // Prune to the currently visible rows: fold changes (folder toggle,
  // collapse-all, mode switches) re-derive props.recents/topRows with a new
  // identity, so this effect runs exactly when the visible set may have
  // shrunk. The walker only ever returns rows the selection (prev) holds.
  useEffect(() => {
    setSelected(prev => {
      if (prev.size === 0) return prev
      const visible = new Set(
        orderedDragSources([...visiblePinnedRows, ...props.recents], props.topRows, prev).map(source => selectionKeyOf(source.kind, source.id)),
      )
      return visible.size === prev.size ? prev : visible
    })
  }, [props.recents, props.topRows, state.pinnedWorkspaceIds, props.query])
  const [dragSources, setDragSources] = useState<readonly DragSource[]>([])
  const clearDrag = (): void => {
    setSectionHover(null)
    setDragSource(null)
    setDropTarget(null)
    setDragSources([])
  }
  const handleRowDrop = (source: DragSource, target: DropTarget): void => {
    // Store the group at grab time; drop resolves every member against the
    // same target. Per-item guard failures (cycle / depth / root) skip only
    // the offending member — one bad row never cancels the group.
    const sources = dragSources.length > 0 ? dragSources : [source]
    try {
      for (const item of resolveGroupDrop(state.folders, sources, target)) {
        const { source: itemSource, resolution } = item
        try {
          if (resolution.kind === 'move-workspace') {
            actions.moveWorkspaceIn(itemSource.id as WorkspaceId, resolution.folderId, resolution.beforeChild)
          } else if (resolution.kind === 'move-folder') {
            actions.moveFolder(itemSource.id as FolderId, resolution.beforeChild, resolution.parentFolderId)
          }
        } catch (error) {
          console.warn('dsh-enhanced-workspace: drop item rejected', item, error)
        }
      }
    } catch (error) {
      // The group resolution itself failed (corrupt tree): cancel the drag,
      // the tree stays the display authority.
      console.warn('dsh-enhanced-workspace: drop rejected', sources, target, error)
    } finally {
      clearDrag()
    }
  }
  const dropZoneOf: DragSeat['dropZoneOf'] = (kind, id) => {
    if (dragSource === null || dropTarget === null || dropTarget.kind !== kind || dropTarget.id !== id) return undefined
    return dropTarget.zone
  }
  const drag: DragSeat = {
    dragSource,
    dragSources,
    // A workspace dropped on a folder row's MIDDLE band moves INTO that
    // folder (appended): preview the append destination at the folder's row
    // end. Edge zones ('before'/'after') interleave the parent level instead
    // and preview on the target row itself.
    appendWorkspaceFolderId: dragSource?.kind === 'workspace' && dropTarget?.kind === 'folder' && dropTarget.zone === 'on'
      ? FolderId(dropTarget.id)
      : null,
    onDragStart: source => {
      const key = selectionKeyOf(source.kind, source.id)
      if (!selected.has(key)) {
        // Grabbing an unselected row: it takes the selection and drags alone
        // (explorer convention — the old selection does not ride along).
        setSelected(new Set([key]))
        setDragSources([source])
      } else {
        setDragSources(orderedDragSources([...visiblePinnedRows, ...props.recents], props.topRows, selected))
      }
      setDragSource(source)
    },
    onDragOver: target => setDropTarget(current =>
      current !== null && current.kind === target.kind && current.id === target.id && current.zone === target.zone
        ? current
        : target),
    onDragLeave: (kind, id) => setDropTarget(current =>
      current !== null && current.kind === kind && current.id === id ? null : current),
    onDragEnd: () => {
      clearDrag()
    },
    onDrop: handleRowDrop,
    dropZoneOf: (kind, id) => dragSection.current === 'all' ? dropZoneOf(kind, id) : undefined,
  }
  const canReorderAt = (sources: readonly DragSource[], target: DropTarget): boolean =>
    target.kind === 'workspace' && target.zone !== 'on'
    && !sources.some(source => source.kind === 'workspace' && source.id === target.id)
  const pinnedDrag: DragSeat = {
    ...drag,
    onDragStart: source => {
      const key = selectionKeyOf(source.kind, source.id)
      if (!selected.has(key)) setSelected(new Set([key]))
      // Selection keys are shared across sections, but a drag grabbed here
      // only carries the selected shortcuts visible in Pinned.
      setDragSources(selected.has(key) ? orderedDragSources(visiblePinnedRows, [], selected) : [source])
      setDragSource(source)
    },
    canDropAt: target => canReorderAt(dragSources, target),
    onDrop: (source, target) => {
      const sources = dragSources.length > 0 ? dragSources : [source]
      if (canReorderAt(sources, target) && target.zone !== 'on') {
        actions.moveWorkspacePins(sources.map(item => item.id as WorkspaceId), target.id as WorkspaceId, target.zone)
      }
      clearDrag()
    },
    dropZoneOf: (kind, id) => dragSection.current === 'pinned' ? dropZoneOf(kind, id) : undefined,
  }
  /** The indent-guide band under the pointer (null = none): while set, the
   *  whole vertical line of the hovered ancestor lights up across its
   *  visible subtree — the "click collapses this whole folder" signal.
   *  Shared by every tree row; the recency rows (top-level, no ancestor
   *  folders) never produce or consume it. */
  const [hoverGuide, setHoverGuide] = useState<GuideHover | null>(null)
  const guide: GuideSeat = {
    hover: hoverGuide,
    onHover: setHoverGuide,
  }
  return (
    // The container swallows dragover/drop so a drag released on empty space
    // cancels instead of navigating (dropped text must never leave the region).
    <div
      className={css.grouped}
      data-section-drop={sectionHover ?? undefined}
      onDragStartCapture={event => { dragSection.current = sectionOf(event.target) ?? 'all' }}
      onDragOverCapture={event => {
        if (dragSource === null) return
        const section = sectionOf(event.target)
        const operation = section === undefined ? 'noop' : resolveSectionDrop(dragSection.current, section)
        setSectionHover(operation === 'pin' || operation === 'unpin' ? section ?? null : null)
        if (operation === 'tree' || operation === 'reorder-pins') return
        event.stopPropagation()
        setDropTarget(null)
        if (dragSource.kind === 'workspace' && (operation === 'pin' || operation === 'unpin')) {
          event.preventDefault()
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
        } else if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'none'
      }}
      onDropCapture={event => {
        if (dragSource === null) return
        const section = sectionOf(event.target)
        const operation = section === undefined ? 'noop' : resolveSectionDrop(dragSection.current, section)
        if (operation === 'tree' || operation === 'reorder-pins') return
        event.preventDefault()
        event.stopPropagation()
        if (dragSource.kind === 'workspace' && (operation === 'pin' || operation === 'unpin')) {
          for (const source of dragSources.length > 0 ? dragSources : [dragSource]) {
            if (source.kind === 'workspace') actions.setWorkspacePinned(source.id as WorkspaceId, operation === 'pin')
          }
        }
        clearDrag()
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setSectionHover(null)
          setDropTarget(null)
        }
      }}
      onDragEndCapture={() => clearDrag()}
      onDragOver={event => {
        if (dragSource === null) return
        if (dragSection.current === 'pinned' && sectionOf(event.target) === 'pinned') {
          // Only workspace rows claim a drop. Headers, session rows and gaps
          // clear the insertion line and must not reorder shortcuts.
          if (!event.defaultPrevented) setDropTarget(null)
          if (event.dataTransfer !== null) event.dataTransfer.dropEffect = event.defaultPrevented ? 'move' : 'none'
          return
        }
        event.preventDefault()
      }}
      onDrop={event => {
        if (dragSource === null) return
        event.preventDefault()
        clearDrag()
      }}
    >
      {/* Keep the empty pin affordance OUT of layout: inserting a section above
          the grabbed row during native dragstart shifts its box and Chromium /
          Electron can cancel the drag before the first dragover. Share this
          overlay across both renderers; populated pinned sections stay in flow. */}
      {visiblePinnedRows.length === 0 && dragSource?.kind === 'workspace' && (
        <section data-workspace-section="pinned" aria-label={t('pinnedWorkspaces')} className={css.emptyPinnedDropTarget}>
          <h3 className={css.sectionTitle}>{t('pinnedWorkspaces')}</h3>
        </section>
      )}
      {props.fileTreeUi === undefined
        ? (
      <>
      {visiblePinnedRows.length > 0 && (
        <section data-workspace-section="pinned" aria-label={t('pinnedWorkspaces')} className={`${css.section} ${css.sectionDivider}`}>
          <div className={css.sectionHeader}>
            <div className={css.sectionHeading}>
              <h3 className={css.sectionTitle} title={t('reorderPinnedWorkspaces')}>{t('pinnedWorkspaces')}</h3>
              <span className={css.sectionCount}>{visiblePinnedRows.length}</span>
            </div>
            <Tooltip label={t('collapseAll')} side="bottom" delayMs={500}>
              <button type="button" className={css.iconButton} aria-label={t('collapseAll')} onClick={props.onCollapsePinned}>
                <IconChevronUpOutlineRegular />
              </button>
            </Tooltip>
          </div>
          {visiblePinnedRows.map(leaf => (
            <LeafRow key={leaf.key} leaf={leaf} normalCurrentWash ancestors={[]} callbacks={callbacks}
              sessionSeat={sessionSeat} sessionsOverflow={props.sessionsOverflow}
              onToggleOverflow={props.onToggleOverflow} drag={pinnedDrag} select={select}
              guide={guide} now={now} git={props.git.probe} gitMarkers={props.git.markers}
              sessionsForGit={sessionCwdsByWorkspace(leaf.workspaceId)} expandedKeys={expandedKeys} />
          ))}
        </section>
      )}
      {props.recents.length > 0
        ? (
          // Recent five plus all status-bearing dirs as ordinary workspace rows —
          // expandable session list, row menu, new-session button. No session
          // count and no relative time on the UI (the recency stamps stay
          // recorded in the store for ordering); the bottom border divides
          // this section from the workspace list below.
          <section data-workspace-section="recents" className={`${css.section} ${css.sectionDivider}`}>
            <div className={css.sectionHeader}>
              <div className={css.sectionHeading}>
                <h3 className={css.sectionTitle}>{t('recents')}</h3>
                <span className={css.sectionCount}>{props.recents.length}</span>
              </div>
              <div className={css.headerActions}>
              <MarkRecentSpacesRead recents={props.recents} callbacks={callbacks} />
              {props.props.openRecents !== undefined && props.recentsTotal > props.recents.length && (
                <ShowAllRecentsButton
                  total={props.recentsTotal}
                  onOpen={props.props.openRecents}
                  t={t}
                />
              )}
              <Tooltip label={t('collapseAll')} side="bottom" delayMs={500}>
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={t('collapseAll')}
                  onClick={props.onCollapseRecents}
                >
                  <IconChevronUpOutlineRegular />
                </button>
              </Tooltip>
              </div>
            </div>
            {props.recents.map(recent => (
              <LeafRow
                key={recent.workspaceId}
                leaf={recent}
                normalCurrentWash
                // Recency rows are top-level workspace rows: no ancestor
                // folders, so no indent guides.
                ancestors={[]}
                callbacks={callbacks}
                sessionSeat={sessionSeat}
                sessionsOverflow={props.sessionsOverflow}
                onToggleOverflow={props.onToggleOverflow}
                drag={drag}
                select={select}
                guide={guide}
                now={now}
                git={props.git.probe}
                gitMarkers={props.git.markers}
                sessionsForGit={sessionCwdsByWorkspace(recent.workspaceId)}
                expandedKeys={expandedKeys}
              />
            ))}
          </section>
        )
        : null}
      {props.topRows.length > 0 || props.ungrouped !== undefined || state.groupBy === 'repo'
        ? (
          // The full workspace tree below the recents border: the root's
          // interleaved rows (folder forest and root-level leaves in child
          // order) and the ungrouped bucket — or, in the git-repo grouping
          // mode, the repo forest with the no-git workspaces flattened below.
          <section data-workspace-section="all" className={css.section}>
            <div className={css.sectionHeader}>
              <h3 className={css.sectionTitle}>{t('all')}</h3>
              <div className={css.headerActions}>
                <Tooltip label={t('collapseAll')} side="bottom" delayMs={500}>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('collapseAll')}
                    onClick={props.onCollapseAll}
                  >
                    <IconChevronUpOutlineRegular />
                  </button>
                </Tooltip>
                <Tooltip label={t('newFolder')} side="bottom" delayMs={500}>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('newFolder')}
                    onClick={props.openers.onNewFolder}
                  >
                    <IconPlusOutlineRegular />
                  </button>
                </Tooltip>
              </div>
            </div>
            {state.groupBy === 'repo'
              ? (
                <>
                  <RepoForestView
                    props={props.props}
                    git={props.git}
                    callbacks={callbacks}
                    sessionSeat={sessionSeat}
                    sessionsOverflow={props.sessionsOverflow}
                    onToggleOverflow={props.onToggleOverflow}
                    drag={drag}
                    select={select}
                    guide={guide}
                    now={now}
                    sessionsForGit={sessionCwdsByWorkspace}
                    query={props.query}
                    markedWorkspaceIds={props.markedWorkspaceIds}
                  />
                </>
              )
              : (
                <>
                  {props.topRows.map(row => row.kind === 'folder'
                    ? (
                      <FolderRow
                        key={row.node.folderId}
                        node={row.node}
                        parentName={topLevelLabel}
                        callbacks={callbacks}
                        sessionSeat={sessionSeat}
                        sessionsOverflow={props.sessionsOverflow}
                        onToggleOverflow={props.onToggleOverflow}
                        drag={drag}
                        select={select}
                        ancestors={[]}
                        guide={guide}
                        now={now}
                        git={props.git.probe}
                        gitMarkers={props.git.markers}
                        sessionsForGit={sessionCwdsByWorkspace}
                        expandedKeys={expandedKeys}
                      />
                    )
                    : (
                      <LeafRow
                        key={row.leaf.key}
                        leaf={row.leaf}
                        ancestors={[]}
                        callbacks={callbacks}
                        sessionSeat={sessionSeat}
                        sessionsOverflow={props.sessionsOverflow}
                        onToggleOverflow={props.onToggleOverflow}
                        drag={drag}
                        select={select}
                        guide={guide}
                        now={now}
                        git={props.git.probe}
                        gitMarkers={props.git.markers}
                        sessionsForGit={sessionCwdsByWorkspace(row.leaf.workspaceId as WorkspaceId)}
                        expandedKeys={expandedKeys}
                      />
                    ))}
                  <WorkspaceDropRegion
                    active={drag.appendWorkspaceFolderId === ROOT_FOLDER_ID}
                    label={t('dropWorkspaceTopLevelEnd')}
                    depth={0}
                  />
                  {props.ungrouped !== undefined && (
                    <LeafRow
                      leaf={props.ungrouped}
                      ancestors={[]}
                      callbacks={callbacks}
                      sessionSeat={sessionSeat}
                      sessionsOverflow={props.sessionsOverflow}
                      onToggleOverflow={props.onToggleOverflow}
                      drag={drag}
                      select={select}
                      guide={guide}
                      now={now}
                      git={null}
                      gitMarkers={props.git.markers}
                      sessionsForGit={[]}
                    />
                  )}
                </>
              )}
          </section>
        )
        : null}
      </>
        )
        : (
          // v2 service path: the provider owns the tree framework — the
          // guide seat, chevron/fold interactions and the row chrome all live
          // inside its FileTree; this module only injects the row models
          // (ServiceGroupedView builds the recents + "all" section forests).
          <ServiceGroupedView
            props={props.props}
            fileTreeUi={props.fileTreeUi}
            topRows={props.topRows}
            markedWorkspaceIds={props.markedWorkspaceIds}
            pinnedRows={visiblePinnedRows}
            recents={props.recents}
            recentsTotal={props.recentsTotal}
            ungrouped={props.ungrouped}
            openers={props.openers}
            sessionsOverflow={props.sessionsOverflow}
            onToggleOverflow={props.onToggleOverflow}
            onCollapseWorkspaceSessions={props.onCollapseWorkspaceSessions}
            onCollapseRecents={props.onCollapseRecents}
            onCollapsePinned={props.onCollapsePinned}
            onCollapseAll={props.onCollapseAll}
            state={state}
            query={props.query}
            git={props.git}
            callbacks={callbacks}
            sessionSeat={sessionSeat}
            drag={drag}
            pinnedDrag={pinnedDrag}
            select={select}
            sessionsForGit={sessionCwdsByWorkspace}
            expandedKeys={expandedKeys}
            now={now}
          />
        )}
    </div>
  )
}

/** Preview the actual append destination without changing row indentation. */
function WorkspaceDropRegion(props: {
  active: boolean
  label: string
  depth: number
  children?: ReactNode
}): ReactNode {
  return (
    <div
      className={`${css.dropRegion}${props.active ? ` ${css.workspaceDropRegion}` : ''}`}
      style={props.active ? { backgroundPositionX: `${rowIndent(props.depth)}px` } : undefined}
    >
      {props.children}
      {props.active && (
        <div role="status" className={css.workspaceAppendHint} style={{ marginLeft: `${rowIndent(props.depth)}px` }}>
          <span className={css.workspaceAppendLabel}>{props.label}</span>
        </div>
      )}
    </div>
  )
}

/** One folder row plus its subtree. */
function FolderRow(props: {
  node: FolderNode
  parentName: string
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat (⌘/Ctrl+click toggle; plain click clears). */
  select: SelectSeat
  /** Root-side-first folder chain above this row; column k of the indent
   *  guides belongs to `ancestors[k]`. Empty for top-level folders. */
  ancestors: readonly FolderId[]
  guide: GuideSeat
  /** Current epoch ms, forwarded to the subtree's session hover cards. */
  now: number
  /** Git probe seat forwarded to the subtree's workspace rows. */
  git?: GitProbeResultJSON | null
  /** Remote-mirror marker map forwarded to the subtree's workspace rows. */
  gitMarkers?: WorkspaceMachineMarkers
  /** Workspace → session cwd list (git aggregation source). */
  sessionsForGit?: (workspaceId: WorkspaceId | undefined) => readonly { id: SessionId; cwd?: string }[]
  /** Expanded group keys forwarded to the subtree's workspace rows. */
  expandedKeys?: ReadonlySet<string>
}): ReactNode {
  const { node, callbacks } = props
  const virtual = node.virtual === true
  const [menuOpen, setMenuOpen] = useState(false)
  const [rowHovered, setRowHovered] = useState(false)
  const selected = !virtual && props.select.isSelected('folder', node.folderId)
  const dropZone = virtual ? undefined : props.drag.dropZoneOf('folder', node.folderId)
  // Dir-level activity sync: a folder holding the current session — expanded
  // or not — lights its glyph and carries the current-session wash. A
  // collapsed trail still marks every ancestor dir on the path, so the open
  // session stays locatable level by level.
  const active = dirActive(node.containsCurrent)
  // The collapsed-dir status marker (folder-level): the subtree's top-
  // priority session-status dot — pending interaction (amber) > working
  // (the pixel-chase loading dot) > completed (green) — summed across every
  // descendant workspace's visible sessions, mirroring the workspace rows'
  // own collapsed markers so each level of the father-dir chain carries the
  // work below it. Same either/or as the leaves: at rest the dot sits in
  // place of the action buttons; on row hover it gives way entirely.
  const busyState: StateDotState | undefined = (node.status.warning ?? 0) > 0
    ? 'warning'
    : (node.status.ongoing ?? 0) > 0
      ? 'ongoing'
      : (node.status.error ?? 0) > 0
        ? 'error'
        : (node.status.done ?? 0) > 0
          ? 'done'
          : undefined
  const busyLabel = !node.expanded && busyState !== undefined && !rowHovered
    ? workspaceStatusLabel(busyState, node.status[busyState] ?? 1, callbacks.t)
    : undefined
  // While a guide band is hovered, the ancestor's whole line lights up:
  // every row whose stroke at the hovered column belongs to the same
  // ancestor renders that stroke highlighted — the hovered row included
  // (its band sits on that column), so the full line from the ancestor's
  // corner down through its visible subtree reads as the collapse target.
  const guideColumns = folderGuideColumns(props.ancestors, callbacks.onToggleFolder)
  const highlightCol = guideHighlightColumn(props.guide.hover, guideColumns)
  // The row menu (new subfolder / rename / move / delete) — one shared
  // business list + dispatch for both rendering paths.
  const folderMenuEntries = [
    { id: 'new-subfolder', label: callbacks.t('newSubfolder'), icon: <IconPlusOutlineRegular /> },
    { id: 'rename', label: callbacks.t('rename'), icon: <IconEditOutlineRegular /> },
    { id: 'move', label: callbacks.t('move'), icon: <IconFolderOpenOutlineRegular /> },
    { type: 'separator' as const, id: 'folder-actions-separator' },
    { id: 'delete', label: callbacks.t('deleteFolderTitle'), icon: <IconTrashOutlineRegular />, danger: true },
  ] satisfies readonly MenuEntry[]
  const onFolderMenuSelect = (id: string): void => {
    setMenuOpen(false)
    if (id === 'new-subfolder') callbacks.openers.onNewSubfolder(node.folderId)
    else if (id === 'rename') callbacks.openers.onRenameFolder(node.folderId, node.name)
    else if (id === 'move') callbacks.openers.onMoveFolder(node.folderId, node.name)
    else if (id === 'delete') callbacks.openers.onDeleteFolder(node.folderId, node.name, props.parentName)
  }
  // Folder drags MOVE: text/plain folder id, and the tree's drag seat keeps
  // the drop-zone judgement (folderDropZone) in the consumer — only the
  // visual three-state goes to the service row.
  const folderDragStart = (event: DragEvent<HTMLDivElement>): void => {
    const transfer = event.dataTransfer
    if (transfer !== null) {
      transfer.effectAllowed = 'move'
      transfer.setData('text/plain', node.folderId)
    }
    props.drag.onDragStart({ kind: 'folder', id: node.folderId })
  }
  const folderDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    event.preventDefault()
    props.drag.onDragOver({
      kind: 'folder',
      id: node.folderId,
      zone: folderDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    })
  }
  const folderDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      props.drag.onDragLeave('folder', node.folderId)
    }
  }
  const folderDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    event.preventDefault()
    props.drag.onDrop(props.drag.dragSource, {
      kind: 'folder',
      id: node.folderId,
      zone: folderDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    })
  }
  /** The folder row's click: ⌘/Ctrl+click toggles multi-selection only;
   *  a plain click clears the selection (unless this row is part of it)
   *  and folds/unfolds the folder as before. */
  const folderRowClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (virtual) {
      callbacks.onToggleFolder(node.folderId)
      return
    }
    if (event.metaKey || event.ctrlKey) {
      props.select.toggle('folder', node.folderId)
      return
    }
    if (!selected) props.select.clear()
    callbacks.onToggleFolder(node.folderId)
  }
  const folderRow = (
      <div
        className={`${css.folderRow}${active ? ` ${css.folderRowCurrent}` : ''}${selected ? ` ${css.rowSelected}` : ''}${dropZone === 'before' ? ` ${css.dropBefore}` : ''}${dropZone === 'after' ? ` ${css.dropAfter}` : ''}${dropZone === 'on' ? ` ${css.dropOn}` : ''}`}
        role="treeitem"
        aria-expanded={node.expanded}
        aria-selected={selected}
        style={{
          ...(active ? currentPathStyle(props.ancestors.length, currentPathRemaining(node)) : {}),
          paddingLeft: `${rowIndent(props.ancestors.length)}px`,
          ...guideBackground(props.ancestors.length, node.expanded, highlightCol),
        }}
        draggable={!virtual}
        onDragStart={virtual ? undefined : folderDragStart}
        onDragOver={virtual ? undefined : folderDragOver}
        onDragLeave={virtual ? undefined : folderDragLeave}
        onDrop={virtual ? undefined : folderDrop}
        onDragEnd={virtual ? undefined : () => props.drag.onDragEnd()}
        onMouseEnter={() => setRowHovered(true)}
        onMouseLeave={() => setRowHovered(false)}
        onClick={folderRowClick}
      >
        {guideHitBands(node.folderId, guideColumns, props.guide.onHover)}
        <span className={css.chevron}>
          <IconTriangleRightFillRegular className={node.expanded ? `${css.arrow} ${css.arrowOpen}` : css.arrow} />
        </span>
        <span className={`${css.rowGlyph}${active ? ` ${css.folderActive}` : ''}`}>
          {node.expanded ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
        </span>
        <span className={css.rowLabel}>{node.name}</span>
        {!virtual && <span className={css.rowActions}>
          <Menu
            open={menuOpen}
            onClose={() => { setMenuOpen(false) }}
            items={folderMenuEntries}
            onSelect={onFolderMenuSelect}
            dense
            portal
            closeOnPointerLeave
            anchor={(
              <button
                type="button"
                className={css.iconButton}
                aria-label={callbacks.t('rowMenuAria', { name: node.name })}
                onClick={event => { event.stopPropagation(); setMenuOpen(value => !value) }}
              >
                <IconEllipsisOutlineRegular />
              </button>
            )}
          />
          <Tooltip label={callbacks.t('newSubfolder')} side="bottom" delayMs={500}>
            <button
              type="button"
              className={css.iconButton}
              aria-label={callbacks.t('newSubfolderAria', { name: node.name })}
              onClick={event => {
                event.stopPropagation()
                callbacks.openers.onNewSubfolder(node.folderId)
              }}
            >
              <IconPlusOutlineRegular />
            </button>
          </Tooltip>
        </span>}
        {/* The collapsed-dir aggregate status marker: the subtree's top
            priority dot — amber waiting / loading working / green completed —
            at rest; on row hover it yields the slot to the action buttons
            (either/or, never both — the workspace leaves' own marker). */}
        {busyLabel !== undefined && busyState !== undefined && (
          <span className={css.rowBusy} title={busyLabel}>
            <StateDot state={busyState} />
            <span className={css.visuallyHidden}>{busyLabel}</span>
          </span>
        )}
      </div>
    )
  return (
    <div className={css.folderBranch}>
      {folderRow}
      {node.expanded
        ? (
          <div className={css.folderChildren}>
            {node.rows.map(row => row.kind === 'folder'
              ? (
                <FolderRow
                  key={row.node.folderId}
                  node={row.node}
                  parentName={node.name}
                  callbacks={callbacks}
                  sessionSeat={props.sessionSeat}
                  sessionsOverflow={props.sessionsOverflow}
                  onToggleOverflow={props.onToggleOverflow}
                  drag={props.drag}
                  select={props.select}
                  ancestors={[...props.ancestors, node.folderId]}
                  guide={props.guide}
                  now={props.now}
                />
              )
              : (
                <LeafRow
                  key={row.leaf.key}
                  leaf={row.leaf}
                  ancestors={[...props.ancestors, node.folderId]}
                  callbacks={callbacks}
                  sessionSeat={props.sessionSeat}
                  sessionsOverflow={props.sessionsOverflow}
                  onToggleOverflow={props.onToggleOverflow}
                  drag={props.drag}
                  select={props.select}
                  guide={props.guide}
                  now={props.now}
                  {...(props.git === undefined || props.git === null ? {} : { git: props.git })}
                  {...(props.gitMarkers === undefined ? {} : { gitMarkers: props.gitMarkers })}
                  sessionsForGit={props.sessionsForGit?.(row.leaf.workspaceId as WorkspaceId) ?? []}
                  {...(props.expandedKeys === undefined ? {} : { expandedKeys: props.expandedKeys })}
                />
              ))}
            <WorkspaceDropRegion
              active={props.drag.appendWorkspaceFolderId === node.folderId}
              label={callbacks.t('dropWorkspaceFolderEnd', { name: node.name })}
              depth={props.ancestors.length + 1}
            />
          </div>
        )
        : null}
    </div>
  )
}

/** One workspace leaf row (or the ungrouped bucket) with its session rows. */
function LeafRow(props: {
  leaf: WorkspaceLeaf
  /** Recents/pinned keep the normal wash; only All uses depth grading. */
  normalCurrentWash?: boolean
  /** Root-side-first folder chain above this row; every entry is one 8px
   *  indent step AND one indent-guide column (`ancestors[k]` owns column k
   *  — a band click collapses it). Empty for top-level rows. */
  ancestors: readonly FolderId[]
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat (⌘/Ctrl+click toggle; plain click clears). Rows
   *  without a workspace account (the ungrouped bucket) are never
   *  selectable and ignore the toggle. */
  select: SelectSeat
  guide: GuideSeat
  /** Current epoch ms, injected from the tree render for the session rows'
   *  hover-card relative times (one stamp per render pass). */
  now: number
  /** Git probe seat: subworkspace grouping + the cross-tree count row pill. */
  git?: GitProbeResultJSON | null
  /** Remote-mirror marker map: a row whose cwd holds a marker carries its
   *  REMOTE git state (mirrors have no local .git) — shown in the hover
   *  card only; the workspace row itself renders no branch tag. */
  gitMarkers?: WorkspaceMachineMarkers
  /** The workspace's sessions with cwd, for the git aggregation. */
  sessionsForGit?: readonly { id: SessionId; cwd?: string }[]
  /** Expanded group keys (subworkspace headers toggle through these). */
  expandedKeys?: ReadonlySet<string>
}): ReactNode {
  const { leaf, callbacks } = props
  const [menuOpen, setMenuOpen] = useState(false)
  // Row hover flips the actions slot between the collapsed-dir busy marker
  // (loading dot, at rest) and the action buttons (on hover) — either/or.
  const [rowHovered, setRowHovered] = useState(false)
  const hasAccount = leaf.workspaceId !== undefined
  const locked = leaf.locked === true
  const selectable = hasAccount && !locked
  // Archived rows never activate per-Workspace work (terminal watch, git
  // probe, a new session in a directory that is not there).
  const archivedRow = hasAccount && callbacks.isWorkspaceArchived(leaf.workspaceId as WorkspaceId)
  const selected = selectable && props.select.isSelected('workspace', leaf.workspaceId as string)
  const overflowExpanded = props.sessionsOverflow.includes(leaf.key)
  const compactSection = leaf.key.startsWith(RECENT_GROUP_KEY_PREFIX) || leaf.key.startsWith(PINNED_GROUP_KEY_PREFIX)
  const compactSessions = compactWorkspaceSessions(leaf.sessions, compactSection)
  const shownSessions = overflowExpanded ? leaf.sessions : compactSessions
  // Remote-mirror marker of THIS row (keyed by the normalized workspace
  // path — the dsh-remote fetch layer and the overlay share the spelling).
  const remoteMarker = hasAccount && leaf.cwd !== undefined && props.gitMarkers !== undefined
    ? props.gitMarkers.get(normalizeProbePath(leaf.cwd))
    : undefined
  // Git aggregate pill: 0 trees → nothing; >1 → "n 棵" (cross-tree count). A
  // single tree's branch no longer renders on the row — user feedback; the
  // hover card carries the branch detail (marker or probe alike).
  const gitAggregate = props.git !== null && props.git !== undefined && hasAccount
    ? aggregateWorkspaceTrees(props.sessionsForGit ?? [], props.git)
    : { kind: 'none' } as const
  // Subworkspace grouping (v3): sessions grouped by their cwd's tree; the
  // renderer flattens single-group results (ordinary workspaces keep the
  // built-in shape).
  const gitGroups = props.git !== null && props.git !== undefined && hasAccount && leaf.cwd !== undefined
    ? deriveSubworkspaceGroups(leaf.cwd, props.sessionsForGit ?? [], props.git)
    : []
  const splitGroups = gitGroups.length > 1
  // Hover-card git seat: undefined = probe unavailable (no section),
  // null = probed, no git; an object = the tree + its peer trees.
  const ownTree = props.git !== null && props.git !== undefined && leaf.cwd !== undefined
    ? treeOfCwd(props.git, leaf.cwd)
    : undefined
  const hoverGit = props.git === undefined
    ? undefined
    : props.git === null || ownTree === undefined
      ? null
      : {
        tree: ownTree,
        peers: Object.values(props.git.trees).filter(tree => tree.repoKey === ownTree.repoKey && tree.root !== ownTree.root),
      }
  // "在目标树继续" targets: the other trees of the same repo (registered or
  // not — an unregistered tree registers on the way through).
  const continueTrees = ownTree === undefined || props.git === null || props.git === undefined
    ? []
    : Object.values(props.git.trees)
      .filter(tree => tree.repoKey === ownTree.repoKey && tree.root !== ownTree.root)
      .sort((a, b) => (a.branch ?? a.detached ?? '').localeCompare(b.branch ?? b.detached ?? ''))
  // One indent step per ancestor folder (0 = top level).
  const depth = props.ancestors.length
  const indentPx = rowIndent(depth)
  const dropZone = selectable ? props.drag.dropZoneOf('workspace', leaf.workspaceId as string) : undefined
  // Dir-level activity sync: a workspace holding the current session —
  // expanded or not — lights its glyph and carries the current-session wash
  // (recency rows follow the same rule), so a collapsed session list still
  // marks the way to the open session.
  const active = dirActive(leaf.containsCurrent)
  // See FolderRow: while a guide band is hovered, rows that carry the
  // hovered ancestor's column stroke paint it highlighted.
  const folderColumns = folderGuideColumns(props.ancestors, callbacks.onToggleFolder)
  const highlightCol = guideHighlightColumn(props.guide.hover, folderColumns)
  // Collapsed-dir status marker: a folded workspace carries the top-priority
  // session-status dot of its hidden sessions — pending interaction (amber)
  // > working (the pixel-chase loading dot) > completed (green) — seated in
  // the hover-revealed action buttons' slot, mirroring the session rows'
  // own presentation. The slot is EITHER/OR: at rest the dot shows in place
  // of the buttons; on row hover the dot gives way entirely and the actions
  // (menu + new session) take the slot — never both at once.
  const busyState: StateDotState | undefined = (leaf.status.warning ?? 0) > 0
    ? 'warning'
    : (leaf.status.ongoing ?? 0) > 0
      ? 'ongoing'
      : (leaf.status.error ?? 0) > 0
        ? 'error'
        : (leaf.status.done ?? 0) > 0
          ? 'done'
          : undefined
  // The built-in path keeps the JS hover mutual exclusion (its stylesheet has
  // no resting-indicator rule — the existing rowBusy spec asserts the element
  // unmounts on hover).
  const busyLabelBuiltin = hasAccount && !leaf.expanded && busyState !== undefined && !rowHovered
    ? workspaceStatusLabel(busyState, leaf.status[busyState] ?? 1, callbacks.t)
    : undefined
  // Session rows hang one level deeper: besides the folder columns they
  // draw the workspace's OWN column (the deepest stroke, at this row's icon
  // column), whose band collapses the session list — the workspace is the
  // "directory" of its sessions, exactly like a folder of a subtree.
  // Recency rows collapse through their prefixed group key the same way.
  const sessionColumns: GuideColumn[] = [
    ...folderColumns,
    { id: leaf.key, onToggle: () => callbacks.onWorkspaceClick(leaf.key) },
  ]
  /** The session list container: the built-in path's continuous guide layer
   *  (paints the full stroke set inline; the service path hands the same
   *  role to the framework's `childrenList: 'layer'`). */
  const sessionListLayer = (children: ReactNode): ReactNode => (
    <div className={css.sessionList} style={{ ...guideBackground(sessionColumns.length, false) }}>
      {children}
    </div>
  )
  /**
   * Render one session list slice: pinned rows, the clickable divider, then
   * ordinary rows. The divider exists only when both sides have rows; folding
   * hides the pinned side but leaves the ordinary recent budget untouched.
   */
  const renderSessionRows = (sessions: readonly SessionNode[], indent: number, keyPrefix: string): ReactNode => {
    const pinned = sessions.filter(session => session.pinned)
    const ordinary = sessions.filter(session => !session.pinned)
    const withDivider = pinned.length > 0 && ordinary.length > 0
    const collapsed = withDivider && callbacks.isPinnedSessionsCollapsed(leaf.key)
    return (
      <>
        {!collapsed && pinned.map(session => (
          <SessionRow
            key={session.id}
            session={session}
            seat={props.sessionSeat}
            onOpen={props.sessionSeat.onOpen}
            indent={indent}
            columns={sessionColumns}
            guide={props.guide}
            now={props.now}
          />
        ))}
        {withDivider && (
          <PinnedSessionsDivider
            key={`pinned-sessions-divider:${keyPrefix}`}
            collapsed={collapsed}
            onToggle={() => { callbacks.onTogglePinnedSessions(leaf.key) }}
            t={callbacks.t}
            style={{ marginLeft: `${overflowButtonMarginLeft(indent)}px` }}
          />
        )}
        {ordinary.map(session => (
          <SessionRow
            key={session.id}
            session={session}
            seat={props.sessionSeat}
            onOpen={props.sessionSeat.onOpen}
            indent={indent}
            columns={sessionColumns}
            guide={props.guide}
            now={props.now}
          />
        ))}
      </>
    )
  }
  // Workspace drags copyMove an `application/x-dsh-reference+json` reference
  // plus the canonical workspace reference as `text/plain`. workspace-chain
  // owns composer insertion; tree drop-zone judgement (rowDropZone) stays
  // in this consumer — only the
  // visual three-state goes to the service row.
  const workspaceDragStart = (event: DragEvent<HTMLDivElement>): void => {
    const transfer = event.dataTransfer
    if (transfer !== null && leaf.workspaceId !== undefined) {
      transfer.effectAllowed = 'copyMove'
      const payload = workspaceReferencePayload({
        id: leaf.workspaceId as string,
        label: leaf.label,
      })
      transfer.setData(WORKSPACE_REFERENCE_MIME, encodeDragReference(payload))
      transfer.setData('text/plain', payload.mention)
    }
    props.drag.onDragStart({ kind: 'workspace', id: leaf.workspaceId as string })
  }
  const workspaceDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    const target: DropTarget = {
      kind: 'workspace',
      id: leaf.workspaceId as string,
      zone: rowDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    }
    if (props.drag.canDropAt?.(target) === false) return
    event.preventDefault()
    props.drag.onDragOver(target)
  }
  const workspaceDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      props.drag.onDragLeave('workspace', leaf.workspaceId as string)
    }
  }
  const workspaceDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    event.preventDefault()
    props.drag.onDrop(props.drag.dragSource, {
      kind: 'workspace',
      id: leaf.workspaceId as string,
      zone: rowDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    })
  }
  /** The row's click: ⌘/Ctrl+click toggles multi-selection only (never the
   *  expand state); a plain click clears the selection (unless this row is
   *  part of it) and expands/collapses the session list as before. The
   *  ungrouped bucket row has no account and falls through unchanged. */
  const workspaceRowClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (hasAccount) {
      if (selectable && (event.metaKey || event.ctrlKey)) {
        props.select.toggle('workspace', leaf.workspaceId as string)
        return
      }
      if (!selected) props.select.clear()
      callbacks.onWorkspaceClick(leaf.key)
      return
    }
    callbacks.onToggleGroup(leaf.key)
  }
  const ownRow = (
    <div
      className={`${css.workspaceRow}${active ? ` ${css.workspaceRowCurrent}` : ''}${selected ? ` ${css.rowSelected}` : ''}${dropZone === 'before' ? ` ${css.dropBefore}` : ''}${dropZone === 'after' ? ` ${css.dropAfter}` : ''}${dropZone === 'on' ? ` ${css.dropOn}` : ''}`}
      role="treeitem"
      aria-expanded={leaf.expanded}
      aria-selected={selected}
      style={{
        paddingLeft: `${indentPx}px`,
        ...guideBackground(depth, leaf.expanded, highlightCol),
        ...(active && !props.normalCurrentWash ? currentPathStyle(depth, 1) : {}),
      }}
      draggable={selectable}
      onDragStart={selectable ? workspaceDragStart : undefined}
      onDragOver={selectable ? workspaceDragOver : undefined}
      onDragLeave={selectable ? workspaceDragLeave : undefined}
      onDrop={selectable ? workspaceDrop : undefined}
      onDragEnd={selectable ? () => props.drag.onDragEnd() : undefined}
      onMouseEnter={() => setRowHovered(true)}
      onMouseLeave={() => setRowHovered(false)}
      onClick={workspaceRowClick}
    >
      {guideHitBands(leaf.key, folderColumns, props.guide.onHover)}
      <span className={css.chevron}>
        <IconTriangleRightFillRegular className={leaf.expanded ? `${css.arrow} ${css.arrowOpen}` : css.arrow} />
      </span>
      <span className={`${css.rowGlyph}${active ? ` ${css.folderActive}` : ''}`}>
        <WorkspaceFolderIcon workspaceId={leaf.workspaceId} path={leaf.cwd} expanded={leaf.expanded} />
      </span>
      <span className={css.rowLabel}>{leaf.label}</span>
      {leaf.pinnedCount > 0 && (
        <span
          className={css.workspacePinCount}
          data-workspace-pin-count={leaf.pinnedCount}
          title={callbacks.t('sessionPinnedCount', { n: leaf.pinnedCount })}
        >
          <SessionPinMark label={callbacks.t('sessionPinned')} size={12} />
          <span>{leaf.pinnedCount}</span>
        </span>
      )}
      {!archivedRow && <WorkspaceTerminalButton workspaceId={leaf.workspaceId} t={callbacks.t} />}
      {gitAggregate.kind === 'multi' && (
        <span className={css.gitPillMulti} title={`${gitAggregate.trees.length} 棵树的会话`}>
          {gitAggregate.trees.length} 棵
        </span>
      )}
      <span className={css.rowActions}>
        {hasAccount && (
          <>
            <Menu
              open={menuOpen}
              onClose={() => { setMenuOpen(false) }}
              items={[
                { id: 'compact-sessions', label: callbacks.t('collapseWorkspaceSessions'), icon: <IconChevronUpOutlineRegular />, disabled: !props.sessionsOverflow.some(key => key === leaf.key || key.startsWith(`${SUBWS_GROUP_KEY_PREFIX}${leaf.key}:`)) },
                { id: 'mark-read', label: callbacks.t('markWorkspaceRead'), icon: <MarkReadIcon />, disabled: !callbacks.hasUnreadCompletions([leaf.workspaceId as WorkspaceId]) },
                { id: 'pin', label: callbacks.t(callbacks.isWorkspacePinned(leaf.workspaceId as WorkspaceId) ? 'unpinWorkspace' : 'pinWorkspace'), icon: <SpacePinIcon off={callbacks.isWorkspacePinned(leaf.workspaceId as WorkspaceId)} /> },
                ...(leaf.defaultWorkspace === true
                  ? [{ id: 'new-work-session', label: callbacks.t('newWorkSession'), icon: <IconProjectAddOutlineRegular /> }]
                  : []),
                { id: 'rename', label: callbacks.t('rename'), icon: <IconEditOutlineRegular /> },
                ...(locked || leaf.workSession !== undefined
                  ? []
                  : [{ id: 'move', label: callbacks.t('move'), icon: <IconFolderOpenOutlineRegular /> }]),
                { id: 'relocate', label: callbacks.t('relocateWorkspace'), icon: <IconRightUpOutlineRegular /> },
                workspaceArchiveMenuEntry(leaf.workspaceId as WorkspaceId, callbacks),
                ...(continueTrees.length > 0
                  ? [
                    { type: 'label' as const, id: 'continue-label', text: callbacks.t('continueInTree') },
                    ...continueTrees.map(tree => ({
                      id: `tree:${tree.root}`,
                      label: tree.branch ?? tree.detached ?? basename(tree.root),
                      icon: <IconBranchOutlineRegular />,
                    })),
                  ]
                  : []),
                { type: 'separator' as const, id: 'workspace-actions-separator' },
                { id: 'delete', label: callbacks.t('deleteWorkspaceTitle'), icon: <IconTrashOutlineRegular />, danger: true },
              ]}
              onSelect={(id) => {
                setMenuOpen(false)
                if (id === 'compact-sessions') callbacks.onCollapseWorkspaceSessions(leaf.key)
                else if (id === 'mark-read') callbacks.onMarkWorkspaceRead([leaf.workspaceId as WorkspaceId])
                else if (id === 'pin') callbacks.onToggleWorkspacePinned(leaf.workspaceId as WorkspaceId)
                else if (id === 'new-work-session') callbacks.onCreateWorkSession()
                else if (id === 'rename') callbacks.openers.onRenameWorkspace(leaf.workspaceId as WorkspaceId, leaf.label)
                else if (id === 'relocate') callbacks.openers.onRelocateWorkspace(leaf.workspaceId as WorkspaceId, leaf.cwd ?? '')
                else if (id === 'move') callbacks.openers.onMoveWorkspace(leaf.workspaceId as WorkspaceId, leaf.label)
                else if (id === 'archive') callbacks.onToggleWorkspaceArchived(leaf.workspaceId as WorkspaceId)
                else if (id === 'delete') callbacks.openers.onDeleteWorkspace(leaf.workspaceId as WorkspaceId, leaf.label)
                else if (id.startsWith('tree:')) {
                  const root = id.slice('tree:'.length)
                  const tree = continueTrees.find(candidate => candidate.root === root)
                  if (tree !== undefined) callbacks.onContinueInTree?.(tree, leaf.workspaceId)
                }
              }}
              dense
              portal
              closeOnPointerLeave
              anchor={(
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={callbacks.t('rowMenuAria', { name: leaf.label })}
                  onClick={event => { event.stopPropagation(); setMenuOpen(value => !value) }}
                >
                  <IconEllipsisOutlineRegular />
                </button>
              )}
            />
            {!archivedRow && leaf.workSession === undefined && (
              <button
                type="button"
                className={css.iconButton}
                aria-label={callbacks.t('newSessionAria', { name: leaf.label })}
                onClick={event => {
                  event.stopPropagation()
                  callbacks.onStartSession(leaf.workspaceId as WorkspaceId, leaf.key)
                }}
              >
                <IconPlusOutlineRegular />
              </button>
            )}
          </>
        )}
        {!hasAccount && (
          <>
            <Menu
              open={menuOpen}
              onClose={() => { setMenuOpen(false) }}
              items={[
                { id: 'new-work-session', label: callbacks.t('newWorkSession'), icon: <IconProjectAddOutlineRegular /> },
              ]}
              onSelect={(id) => {
                setMenuOpen(false)
                if (id === 'new-work-session') callbacks.onCreateWorkSession()
              }}
              dense
              portal
              closeOnPointerLeave
              anchor={(
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={callbacks.t('rowMenuAria', { name: leaf.label })}
                  onClick={event => { event.stopPropagation(); setMenuOpen(value => !value) }}
                >
                  <IconEllipsisOutlineRegular />
                </button>
              )}
            />
            <button
              type="button"
              className={css.iconButton}
              aria-label={callbacks.t('newSessionAria', { name: leaf.label })}
              onClick={event => {
                event.stopPropagation()
                callbacks.onStartSessionInDefault()
              }}
            >
              <IconPlusOutlineRegular />
            </button>
          </>
        )}
      </span>
      {/* The collapsed-dir status marker occupies the actions slot (right
          edge, where the hover-revealed buttons live): the session rows'
          own dot — amber waiting / loading working / green completed — at
          rest; on row hover it yields the slot to the action buttons
          (either/or, never both). */}
      {((busyLabelBuiltin !== undefined && busyState !== undefined) || (!leaf.expanded && callbacks.hasWorkspaceTodo(leaf.workspaceId))) && (
        <span className={css.rowBusy} title={busyLabelBuiltin}>
          {!leaf.expanded && callbacks.hasWorkspaceTodo(leaf.workspaceId) && <SessionTodoMark label={callbacks.t('sessionTodo')} />}
          {busyLabelBuiltin !== undefined && busyState !== undefined && <span className={css.rowBusyState} title={busyLabelBuiltin}>
            <StateDot state={busyState} />
            <span className={css.visuallyHidden}>{busyLabelBuiltin}</span>
          </span>}
        </span>
      )}
    </div>
  )
  // The workspace hover card (built-in parity): real Workspace rows show
  // their directory and creation time on dwelling, and the whole card is a
  // copy target for the full path. The ungrouped bucket has no backing
  // Workspace — no card. An open row menu suppresses the card for the same
  // hover (the ellipsis menu is the row's only other dwell surface).
  const rowElement = hasAccount
    ? (
      <BrowserHoverCard
        anchor={<HoverRowAnchorSync>{ownRow}</HoverRowAnchorSync>}
        content={(
          <HoverCardSurfaceSync>
            <WorkspaceHoverContent
              label={leaf.label}
              workspaceId={leaf.workspaceId}
              cwd={leaf.cwd}
              createdAt={leaf.createdAt ?? 0}
              t={callbacks.t}
              status={leaf.status}
              {...(hoverGit === undefined ? {} : { git: hoverGit })}
              {...(remoteMarker === undefined ? {} : { remote: remoteMarker })}
            />
          </HoverCardSurfaceSync>
        )}
        disabled={menuOpen}
        copyText={leaf.cwd}
        copyLabel={callbacks.t('copy')}
        copiedLabel={callbacks.t('hoverCopied')}
      />
    )
    : ownRow
  return (
    <div className={css.leafBranch}>
      {rowElement}
      {leaf.expanded
        ? splitGroups
          ? (
            // Subworkspace grouping: the workspace's sessions split by their
            // cwd's tree (own tree / linked tree / no git). Group headers
            // toggle through `tw:`-prefixed group keys (cleared by the
            // section collapse-all like every non-recent key). The LIST
            // container paints the full stroke set (folder columns + the
            // workspace's own column), so the lines run continuously through
            // the group headers, the overflow button, and the 1px row gaps —
            // the session rows' own layers keep only the hover highlight.
            sessionListLayer(
              <>
                {gitGroups.map(group => {
                const subKey = `${SUBWS_GROUP_KEY_PREFIX}${leaf.key}:${group.key}`
                const groupOpen = props.expandedKeys?.has(subKey) ?? false
                const groupSessions = leaf.sessions.filter(session => group.sessionIds.includes(session.id))
                const compactGroup = compactWorkspaceSessions(groupSessions, compactSection)
                const shown = props.sessionsOverflow.includes(subKey) ? groupSessions : compactGroup
                const label = group.own
                  ? callbacks.t('subwsOwn', { name: leaf.label })
                  : (group.tree?.branch ?? group.tree?.detached ?? callbacks.t('subwsNogit'))
                return (
                  <div key={subKey}>
                    <div
                      className={css.subwsRow}
                      role="treeitem"
                      aria-expanded={groupOpen}
                      style={{
                        paddingLeft: `${indentPx + SESSION_INDENT_OFFSET_PX}px`,
                        // The header hangs off the workspace like a folder of
                        // its group's sessions: same ancestor strokes (the
                        // container's layer carries them through the row —
                        // this row's layer only lights the hovered one).
                        ...guideBackground(sessionColumns.length, false, guideHighlightColumn(props.guide.hover, sessionColumns)),
                      }}
                      onClick={() => { callbacks.onToggleGroup(subKey) }}
                    >
                      {guideHitBands(subKey, sessionColumns, props.guide.onHover)}
                      <span className={css.chevron}>
                        <IconTriangleRightFillRegular className={groupOpen ? `${css.arrow} ${css.arrowOpen}` : css.arrow} />
                      </span>
                      <span className={css.rowLabel}>{label}</span>
                      {group.tree !== undefined && (
                        <span
                          className={`${css.gitPill}${group.tree.role === 'main' ? ` ${css.gitPillMain}` : ''}`}
                        >
                          {group.tree.branch ?? group.tree.detached}
                        </span>
                      )}
                      <span className={css.sessionCount}>{group.sessionIds.length}</span>
                    </div>
                    {groupOpen && (
                      <>
                        {renderSessionRows(shown, indentPx + 16, subKey)}
                        {groupSessions.length > compactGroup.length && (
                          <button
                            type="button"
                            className={css.overflowButton}
                            style={{ marginLeft: `${overflowButtonMarginLeft(indentPx + 16)}px` }}
                            aria-expanded={props.sessionsOverflow.includes(subKey)}
                            onClick={() => { props.onToggleOverflow(subKey) }}
                          >
                            {props.sessionsOverflow.includes(subKey)
                              ? callbacks.t('sessionsCollapse')
                              : callbacks.t('sessionsExpand', { n: groupSessions.length - compactGroup.length })}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
              </>
              ,
            )
          )
          : sessionListLayer(
            <>
              {renderSessionRows(shownSessions, indentPx, leaf.key)}
              {leaf.sessions.length > compactSessions.length && (
                <button
                  type="button"
                  className={css.overflowButton}
                  style={{ marginLeft: `${overflowButtonMarginLeft(indentPx)}px` }}
                  aria-expanded={overflowExpanded}
                  onClick={() => { props.onToggleOverflow(leaf.key) }}
                >
                  {overflowExpanded
                    ? callbacks.t('sessionsCollapse')
                    : callbacks.t('sessionsExpand', { n: leaf.sessions.length - compactSessions.length })}
                </button>
              )}
            </>,
          )
        : null}
    </div>
  )
}

/**
 * The row's elevation annotation: a small amber shield beside the label
 * marks one pending approval whose grant would ELEVATE the sandbox (the
 * flavor `approveEscalation` requests). The built-in tree renders that
 * flavor as the same plain waiting-approval dot; the plugin's own marker
 * separates it out (see `pendingInteractionOf` — the annotation rides the
 * stable `escalate sandbox to` reason prefix and vanishes when the approval
 * clears). The meaning lives in the row's status text (sr-only) and the
 * hover card; the glyph itself is decorative.
 */
function EscalationMark({ label }: { label: string }): ReactNode {
  return (
    <span className={css.escalationMark} title={label} aria-hidden="true">
      <svg width="12" height="14" viewBox="0 0 14 16" fill="none" aria-hidden="true">
        <path
          d="M7 0.8 L13 3.2 V7.4 C13 11 10.4 14 7 15.2 C3.6 14 1 11 1 7.4 V3.2 Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}

/** One session row (status dot + title + row action menu) with its hover card. */
/**
 * The clickable hairline between a workspace's pinned rows and its ordinary
 * recent rows. Collapsing hides only the pinned rows; the ordinary recent
 * budget and the "show remaining" count stay unchanged.
 */
function PinnedSessionsDivider(props: {
  collapsed: boolean
  onToggle: () => void
  t: EnhancedWorkspaceBrowserProps['t']
  style?: CSSProperties
}): ReactNode {
  const label = props.t(props.collapsed ? 'expandPinnedSessions' : 'collapsePinnedSessions')
  return (
    <button
      type="button"
      className={css.pinnedSessionsDivider}
      data-pinned-sessions-divider="true"
      aria-expanded={!props.collapsed}
      aria-label={label}
      title={label}
      onClick={props.onToggle}
      style={props.style}
    >
      <span className={css.pinnedSessionsDividerLine} aria-hidden="true" />
      <span className={css.pinnedSessionsDividerChevron} aria-hidden="true">
        {props.collapsed ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronUpOutlineRegular size={12} />}
      </span>
    </button>
  )
}

function SessionRow(props: {
  workChat?: boolean
  session: SessionNode
  seat: SessionRowSeat
  onOpen: (sessionId: SessionId) => void
  /** Workspace-row left inset; absent keeps the flat-list CSS inset. */
  indent?: number
  /** The row's guide columns: the workspace's folder ancestors plus the
   *  workspace's OWN column (the deepest stroke — sessions hang off their
   *  workspace, and its band collapses the session list). Absent → the row
   *  renders without guides (flat list / search rows). */
  columns?: readonly GuideColumn[]
  guide?: GuideSeat
  /** Current epoch ms for the hover card's relative-time stamp. */
  now: number
}): ReactNode {
  const { session, seat } = props
  const [menuOpen, setMenuOpen] = useState(false)
  // Explicit field spread: exactOptionalPropertyTypes forbids passing the
  // optional-typed SessionNode straight into the required `| undefined` seats.
  const dot = sessionStatusDot({
    pendingInteraction: session.pendingInteraction,
    running: session.running,
    runningSubagentCount: session.runningSubagentCount,
    completed: session.completed,
    failed: session.failed === true,
    blank: session.blank,
  })
  const dotLabel = dot === 'warning'
    // The escalation flavor gets its own annotation — the reason prefix told
    // it apart from plain approvals (see pendingInteractionOf) — so the
    // row's status text names the elevation, not the generic wait.
    ? session.pendingInteraction === 'escalation' ? seat.t('sessionStatusEscalation') : seat.t('sessionStatusWarning')
    : dot === 'ongoing' ? seat.t('sessionStatusOngoing')
      : dot === 'error' ? seat.t('sessionStatusFailed')
        : dot === 'done' ? seat.t('sessionStatusDone') : undefined
  // See FolderRow: the session rows are the deepest leaf level — they carry
  // every ancestor stroke (folders plus the workspace's own column) and the
  // hovered ancestor's line lights up through them too.
  const highlightCol = guideHighlightColumn(props.guide?.hover ?? null, props.columns ?? [])
  // The row menu entries (rename / fork / archive) — one shared business
  // list for both rendering paths (built-in Menu / service RowMenu).
  const pinned = seat.isPinned(session.id)
  const menuEntries = [
    { id: 'rename', label: seat.t('rename'), icon: <IconEditOutlineRegular /> },
    ...(session.archived
      ? []
      : [{
        id: 'pin',
        label: seat.t(pinned ? 'sessionUnpin' : 'sessionPin'),
        icon: pinned ? <IconPinFillRegular size={16} /> : <IconPinOutlineRegular size={16} />,
      }]),
    { id: 'favorite', label: seat.t(seat.isFavorite(session.id) ? 'sessionUnfavorite' : 'sessionFavorite'), icon: <SessionFavoriteHeart label={seat.t('sessionFavorited')} /> },
    { id: 'todo', label: seat.t(seat.isTodo(session.id) ? 'sessionTodoRead' : 'sessionMarkTodo'), icon: <SessionTodoMark label={seat.t('sessionTodo')} /> },
    { id: 'fork', label: seat.t('sessionFork'), icon: <IconBranchOutlineRegular /> },
    session.archived
      ? { id: 'unarchive', label: seat.t('sessionUnarchive'), icon: <IconUnarchiveOutlineRegular size={16} /> }
      : { id: 'archive', label: seat.t('sessionArchive'), icon: <IconArchiveOutlineRegular size={16} /> },
  ] satisfies readonly MenuEntry[]
  // Item selection: RowMenu already closes the menu before the callback;
  // the built-in Menu path closes in the same handler — both end at the
  // same business dispatch.
  const onMenuSelect = (id: string): void => {
    setMenuOpen(false)
    if (id === 'rename') seat.onRename(session.id, session.title)
    else if (id === 'pin') seat.onTogglePin(session.id)
    else if (id === 'favorite') seat.onToggleFavorite(session.id)
    else if (id === 'todo') seat.onToggleTodo(session.id)
    else if (id === 'fork') seat.onFork(session.id)
    else if (id === 'archive') seat.onArchive(session.id)
    else if (id === 'unarchive') seat.onUnarchive(session.id)
  }
  // Session drags copy a reference (`application/x-dsh-reference+json`)
  // plus the canonical session-reference mention as `text/plain` and do not
  // enter the tree's move state — identical for both paths.
  const sessionDragStart = (event: DragEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    if (event.dataTransfer === null) return
    event.dataTransfer.effectAllowed = 'copy'
    const payload = sessionReferencePayload({
      id: session.id as string,
      label: session.title === '' ? undefined : session.title,
    })
    event.dataTransfer.setData(WORKSPACE_REFERENCE_MIME, encodeDragReference(payload))
    event.dataTransfer.setData('text/plain', payload.mention)
  }
  // The status dot rides the trailing icon row, rightmost (loading highest).
  const dotMark = dot !== undefined
    ? (
      <span className={css.rowBusyState} title={dotLabel}>
        <StateDot state={dot} />
        <span className={css.visuallyHidden}>{dotLabel}</span>
      </span>
    )
    : undefined
  const hasMarks = (!session.blank && (session.pinned || seat.isTodo(session.id) || seat.isFavorite(session.id)))
    || session.pendingInteraction === 'escalation'
    || dotMark !== undefined
  const ownRow = (
      <div
        className={`${css.sessionRow}${session.current ? ` ${css.sessionRowCurrent}` : ''}${session.archived ? ` ${css.sessionRowArchived}` : ''}`}
        role="treeitem"
        aria-description={session.archived ? seat.t('archivedSessionNotOpenable') : undefined}
        title={session.archived ? seat.t('archivedSessionNotOpenable') : undefined}
        style={{
          ...(props.indent === undefined ? undefined : { paddingLeft: `${sessionRowPaddingLeft(props.indent)}px` }),
          ...(props.columns === undefined ? undefined : guideBackground(props.columns.length, false, highlightCol)),
        }}
        draggable={!session.blank && !session.archived}
        onDragStart={sessionDragStart}
        onClick={() => { if (!session.archived) props.onOpen(session.id) }}
      >
        {props.columns !== undefined && props.guide !== undefined && props.columns.length > 0
          ? guideHitBands(session.id, props.columns, props.guide.onHover)
          : null}
        {props.workChat !== undefined && <span className={css.chatKind} title={seat.t(props.workChat ? 'separateChat' : 'sharedChat')}>
          {props.workChat ? <IconFolderCloseRegular /> : <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M6 3h8a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H8l-5 3v-4a4 4 0 0 1-1-3V7a4 4 0 0 1 4-4Z" /></svg>}
        </span>}
        <span className={css.rowLabel}>{session.blank || !session.title ? seat.t('newSession') : session.title}</span>
        {hasMarks && (
          <span className={css.sessionMarks}>
            {!session.blank && session.pinned && <SessionPinMark label={seat.t('sessionPinned')} />}
            {!session.blank && seat.isTodo(session.id) && <SessionTodoMark label={seat.t('sessionTodoReadHint')} onRead={() => seat.onToggleTodo(session.id)} />}
            {!session.blank && seat.isFavorite(session.id) && <SessionFavoriteHeart label={seat.t('sessionFavorited')} />}
            {session.pendingInteraction === 'escalation' && (
              <EscalationMark label={seat.t('sessionStatusEscalation')} />
            )}
            {dotMark}
          </span>
        )}
        {!session.blank && (
          <span className={css.rowActions}>
            <Menu
              open={menuOpen}
              onClose={() => { setMenuOpen(false) }}
              items={menuEntries}
              onSelect={onMenuSelect}
              dense
              portal
              closeOnPointerLeave
              anchor={(
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={seat.t('rowMenuAria', { name: session.title })}
                  onClick={event => { event.stopPropagation(); setMenuOpen(value => !value) }}
                >
                  <IconEllipsisOutlineRegular />
                </button>
              )}
            />
          </span>
        )}
      </div>
    )
  // The session hover card (built-in parity): title, relative time, every
  // live status, and the file domain. An open row menu suppresses it for
  // the same hover.
  return (
    <BrowserHoverCard
      anchor={<HoverRowAnchorSync>{ownRow}</HoverRowAnchorSync>}
      content={(
        <HoverCardSurfaceSync>
          <SessionHoverContent node={session} now={props.now} t={seat.t} />
        </HoverCardSurfaceSync>
      )}
      disabled={menuOpen}
      copyLabel={seat.t('copy')}
      copiedLabel={seat.t('copied')}
    />
  )
}

/** The flat session list ("In one list" mode). */
function FlatList(props: {
  props: EnhancedWorkspaceBrowserProps
  rows: readonly SessionNode[]
  workIds?: ReadonlySet<string>
  onRename: (sessionId: SessionId, title: string) => void
  /** The optional fileTreeUi v2 service: when present the whole flat list
   *  renders through one `renderFileTree` (row models; undefined → the
   *  built-in list below). */
  fileTreeUi: FileTreeUiServiceV2 | undefined
}): ReactNode {
  const state = props.props.useStore(identity)
  const workspaces = props.props.useWorkspaces(identity)
  const pinnedSessionIds = workspaces.pinnedSessionIds ?? []
  const seat: SessionRowSeat = {
    isPinned: id => pinnedSessionIds.includes(id),
    onTogglePin: id => {
      const pinned = pinnedSessionIds.includes(id)
      const action = pinned ? props.props.unpinSession(id) : props.props.pinSession(id)
      action.catch((error: unknown) => {
        console.warn(`dsh-enhanced-workspace: session ${pinned ? 'unpin' : 'pin'} rejected`, error)
      })
    },
    isFavorite: id => (state.favoriteSessionIds ?? []).includes(id),
    onToggleFavorite: id => props.props.actions.setSessionFavorite(id, !(state.favoriteSessionIds ?? []).includes(id)),
    isTodo: id => (state.todoSessionIds ?? []).includes(id),
    onToggleTodo: id => props.props.actions.setSessionTodo(id, !(state.todoSessionIds ?? []).includes(id)),
    onOpen: sessionId => props.props.open(sessionId),
    onRename: props.onRename,
    onFork: sessionId => props.props.forkSession(sessionId),
    onArchive: sessionId => {
      props.props.archiveSession(sessionId).catch((error: unknown) => {
        console.warn('dsh-enhanced-workspace: session archive rejected', error)
      })
    },
    onUnarchive: sessionId => {
      props.props.unarchiveSession(sessionId).catch((error: unknown) => {
        console.warn('dsh-enhanced-workspace: session unarchive rejected', error)
      })
    },
    t: props.props.t,
  }
  // One relative-time stamp per render pass, shared by every session row's
  // hover card (the same posture as the built-in tree).
  const now = Date.now()
  // The v2 service path owns the per-row menu state (the row components are
  // not mounted — the models' actions read/write this seat).
  const [openMenus, setOpenMenus] = useState<Record<string, boolean>>({})
  const menu: MenuSeat = {
    open: key => openMenus[key] === true,
    onOpenChange: (key, open) => setOpenMenus(prev => prev[key] === open ? prev : { ...prev, [key]: open }),
  }
  const fileTreeUi = props.fileTreeUi
  if (fileTreeUi !== undefined) {
    return fileTreeUi.renderFileTree({
      treeKey: 'flat',
      rows: props.rows.map(session => sessionRowModel({
        session,
        seat,
        onOpen: seat.onOpen,
        now,
        menuScope: 'flat',
        menu,
        fileTreeUi,
      })),
      className: css.flatList,
    })
  }
  const workIds = props.workIds
  if (workIds) {
    const bucketOf = (stamp: number) => chatTimeBucket(stamp, now)
    const bucketLabel = (bucket: ReturnType<typeof bucketOf>): string => {
      switch (bucket) {
        case 'today': return seat.t('chatDateToday')
        case 'yesterday': return seat.t('chatDateYesterday')
        case 'last7': return seat.t('chatDateLast7')
        case 'last30': return seat.t('chatDateLast30')
        case 'earlier': return seat.t('chatDateEarlier')
      }
    }
    return <div className={`${css.flatList} ${css.chatList}`}>
      {props.rows.map((session, index) => {
        const bucket = bucketOf(session.updatedAt)
        return <div key={session.id}>
          {(index === 0 || bucket !== bucketOf(props.rows[index - 1]!.updatedAt)) && <div className={css.chatDate}>{bucketLabel(bucket)}</div>}
          <SessionRow session={session} seat={seat} onOpen={seat.onOpen} now={now} workChat={workIds.has(session.id)} />
        </div>
      })}
    </div>
  }
  return (
    <div className={css.flatList}>
      {props.rows.map(session => (
        <SessionRow key={session.id} session={session} seat={seat} onOpen={seat.onOpen} now={now} />
      ))}
    </div>
  )
}

/* =====================================================================
 * Git-repo grouping view ("按仓库分组", v3): repo group rows (folder-row
 * form) with their workspace members, the no-git workspaces flattened
 * below. All read the probe
 * result; `probe: null` renders the section without any git furniture.
 * ===================================================================== */

/** Workspace-title/path/branch/session-title match for the repo filter. */
function repoMatch(
  workspace: { workspaceId: WorkspaceId; title: string; path: string },
  sessions: readonly { id: SessionId; title?: string; cwd?: string }[],
  probe: GitProbeResultJSON,
  q: string,
  defaultWorkspaceLabel: string,
): boolean {
  if (q === '') return true
  if (workspace.title.includes(q) || workspace.path.includes(q)) return true
  if (workspaceDisplayTitle(workspace.title, defaultWorkspaceLabel).toLowerCase().includes(q)) return true
  for (const session of sessions) {
    if (session.title !== undefined && session.title.includes(q)) return true
    const tree = treeOfCwd(probe, session.cwd)
    if (tree !== undefined && tree.branch?.includes(q)) return true
    if (tree !== undefined && tree.detached?.includes(q)) return true
  }
  return false
}

/** The "按仓库分组" body: repo groups + no-git workspaces, filtered by query. */
function RepoForestView(props: {
  props: EnhancedWorkspaceBrowserProps
  git: { probe: GitProbeResultJSON | null; markers: WorkspaceMachineMarkers; onRefresh: () => void }
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat forwarded to the no-git workspace leaf rows. */
  select: SelectSeat
  guide: GuideSeat
  now: number
  query: string
  markedWorkspaceIds?: ReadonlySet<string> | undefined
  sessionsForGit: (workspaceId: WorkspaceId | undefined) => readonly { id: SessionId; cwd?: string }[]
}): ReactNode {
  const { t, actions } = props.props
  const state = props.props.useStore(identity)
  const workspaces = props.props.useWorkspaces(identity)
  const pinnedSessionIds = workspaces.pinnedSessionIds ?? []
  const sessions = props.props.useSessions(identity)
  const statuses = sessionStatusTableOf(props.props.useSessionStatus(identity), state.completionReadAtById, sessions)
  const probe = props.git.probe
  const q = props.query.trim().toLowerCase()
  const callbacks = props.callbacks
  const sessionSeat = props.sessionSeat
  const expandedKeys = useMemo(() => {
    const set = new Set<string>()
    for (const [key, value] of Object.entries(state.groupExpansion)) if (value) set.add(key)
    return set
  }, [state.groupExpansion])
  if (probe === null) {
    return <div className={css.searchStatus} role="status">{t('searchNoMatches')}</div>
  }
  const archivedFilter: ArchivedFilter = state.archivedFilter ?? 'default'
  // The archived-only view lists archives, not every registered repo: a
  // workspace without an archived session contributes no row below.
  const archivedOnlyIds = archivedFilter === 'only'
    ? new Set(workspaces.items
      .filter(workspace => sessionLeafOf(workspace, sessions, state, workspaces.archivedSessionIds, new Map(), t('defaultWorkspaceName'), pinnedSessionIds) !== undefined)
      .map(workspace => workspace.workspaceId))
    : undefined
  const { repos, nogit } = deriveRepoGroups(probe, workspaces.items.filter(workspace =>
    (props.markedWorkspaceIds === undefined || props.markedWorkspaceIds.has(workspace.workspaceId))
    && (archivedOnlyIds === undefined || archivedOnlyIds.has(workspace.workspaceId))))
  const workspaceById = new Map(workspaces.items.map(workspace => [workspace.workspaceId, workspace]))
  const currentSession = currentSessionIdOf(sessions)
  const archivedSessions = new Set(workspaces.archivedSessionIds)
  const sessionTitlesOf = (workspaceId: WorkspaceId): { id: SessionId; title?: string; cwd?: string }[] =>
    (workspaceById.get(workspaceId)?.sessionIds as SessionId[] | undefined)?.flatMap(id => {
      const summary = sessions.byId[id]
      if (summary === undefined) return [{ id } as { id: SessionId; title?: string; cwd?: string }]
      if (!sessionVisible(summary, currentSession, archivedSessions, archivedFilter)) return []
      const cwd = sessionWorkingDirectory(summary)
      return [cwd === undefined
        ? { id, title: summary.displayTitle }
        : { id, title: summary.displayTitle, cwd }]
    }) ?? []
  const visibleRepos = repos
    .map(repo => ({
      ...repo,
      members: repo.workspaceIds.filter(id => {
        const workspace = workspaceById.get(id)
        return workspace !== undefined && repoMatch(workspace, sessionTitlesOf(id), probe, q, t('defaultWorkspaceName'))
      }),
    }))
    .filter(repo => repo.members.length > 0 || repo.name.includes(q))
  return (
    <>
      {visibleRepos.map(repo => (
        <RepoGroupRow
          key={repo.repoKey}
          repo={repo}
          probe={probe}
          gitMarkers={props.git.markers}
          workspaceById={workspaceById}
          sessions={sessions}
          archivedSessionIds={workspaces.archivedSessionIds}
          pinnedSessionIds={pinnedSessionIds}
          state={state}
          callbacks={callbacks}
          sessionSeat={sessionSeat}
          sessionsOverflow={props.sessionsOverflow}
          onToggleOverflow={props.onToggleOverflow}
          drag={props.drag}
          select={props.select}
          guide={props.guide}
          now={props.now}
          sessionsForGit={props.sessionsForGit}
          expandedKeys={expandedKeys}
          actions={actions}
          onRefresh={props.git.onRefresh}
          t={t}
        />
      ))}
      {nogit.length > 0 && (
        <>
          <div className={css.gitNote}>{t('noGitWorkspaces')}</div>
          {nogit.map(workspaceId => {
            const leaf = sessionLeafOf(workspaceById.get(workspaceId), sessions, state, workspaces.archivedSessionIds, statuses, t('defaultWorkspaceName'), pinnedSessionIds)
            if (leaf === undefined) return null
            return (
              <LeafRow
                key={workspaceId as string}
                leaf={leaf}
                ancestors={[]}
                callbacks={callbacks}
                sessionSeat={sessionSeat}
                sessionsOverflow={props.sessionsOverflow}
                onToggleOverflow={props.onToggleOverflow}
                drag={props.drag}
                select={props.select}
                guide={props.guide}
                now={props.now}
                git={null}
                gitMarkers={props.git.markers}
                sessionsForGit={[]}
                expandedKeys={expandedKeys}
              />
            )
          })}
        </>
      )}
    </>
  )
}

/** One repo group row plus its workspace members (per-row menu state). */
function RepoGroupRow(props: {
  repo: GitRepoGroupDerived
  probe: GitProbeResultJSON
  /** Remote-mirror marker map forwarded to the member rows. */
  gitMarkers: WorkspaceMachineMarkers
  workspaceById: Map<WorkspaceId, WorkspaceView>
  sessions: SessionListState
  /** Registry-global archive set: the member rows follow the archived filter. */
  archivedSessionIds: readonly SessionId[]
  /** Registry-global pin set, most recently pinned first. */
  pinnedSessionIds: readonly SessionId[]
  state: { groupExpansion: Record<string, boolean>; folderExpansion: Record<string, boolean>; archivedFilter?: ArchivedFilter }
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat forwarded to the member workspace rows. */
  select: SelectSeat
  guide: GuideSeat
  now: number
  sessionsForGit: (workspaceId: WorkspaceId | undefined) => readonly { id: SessionId; cwd?: string }[]
  expandedKeys: ReadonlySet<string>
  actions: EnhancedWorkspaceBrowserProps['actions']
  onRefresh: () => void
  t: EnhancedWorkspaceBrowserProps['t']
}): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const repoKey = `${REPO_GROUP_KEY_PREFIX}${props.repo.repoKey}`
  const open = props.state.groupExpansion[repoKey] === true
  const repoGroupRow = (
      <div
        className={css.repoRow}
        role="treeitem"
        aria-expanded={open}
        onClick={() => { props.actions.setGroupExpanded(repoKey, !open) }}
      >
        <span className={css.chevron}>
          <IconTriangleRightFillRegular className={open ? `${css.arrow} ${css.arrowOpen}` : css.arrow} />
        </span>
        <span className={`${css.rowGlyph}${open ? ` ${css.folderActive}` : ''}`}>
          {open ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
        </span>
        <span className={css.rowLabel}>{props.repo.name}</span>
        <span className={css.gitPillMain}>{props.t('groupByRepo')}</span>
        <span className={css.sessionCount}>{props.repo.workspaceIds.length}</span>
        <span className={css.rowActions}>
          <Menu
            open={menuOpen}
            onClose={() => { setMenuOpen(false) }}
            items={[
              { id: 'refresh', label: props.t('refreshGitProbe'), icon: <IconBranchOutlineRegular /> },
              { id: 'organize', label: props.t('organizeIntoFolder'), icon: <IconFolderOpenOutlineRegular /> },
            ]}
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'refresh') props.onRefresh()
            }}
            dense
            portal
            closeOnPointerLeave
            anchor={(
              <button
                type="button"
                className={css.iconButton}
                aria-label={props.t('refreshGitProbe')}
                onClick={event => { event.stopPropagation(); setMenuOpen(value => !value) }}
              >
                <IconEllipsisOutlineRegular />
              </button>
            )}
          />
        </span>
      </div>
    )
  return (
    <div>
      {repoGroupRow}
      {open && (
        <div className={css.repoChildren}>
          {props.repo.workspaceIds.map((workspaceId: WorkspaceId) => {
            const leaf = sessionLeafOf(props.workspaceById.get(workspaceId), props.sessions, props.state, props.archivedSessionIds, new Map(), props.t('defaultWorkspaceName'), props.pinnedSessionIds)
            if (leaf === undefined) return null
            return (
              <LeafRow
                key={workspaceId as string}
                leaf={leaf}
                ancestors={[]}
                callbacks={props.callbacks}
                sessionSeat={props.sessionSeat}
                sessionsOverflow={props.sessionsOverflow}
                onToggleOverflow={props.onToggleOverflow}
                drag={props.drag}
                select={props.select}
                guide={props.guide}
                now={props.now}
                git={props.probe}
                gitMarkers={props.gitMarkers}
                sessionsForGit={props.sessionsForGit(workspaceId)}
                expandedKeys={props.expandedKeys}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Build a leaf row for one workspace (session rows populated when expanded). */
function sessionLeafOf(
  workspace: WorkspaceView | undefined,
  sessions: SessionListState,
  state: { groupExpansion: Record<string, boolean>; folderExpansion: Record<string, boolean>; archivedFilter?: ArchivedFilter },
  archivedSessionIds: readonly SessionId[] = [],
  statuses: SessionStatusTable = new Map(),
  defaultWorkspaceLabel?: string,
  pinnedSessionIds: readonly SessionId[] = [],
): WorkspaceLeaf | undefined {
  if (workspace === undefined) return undefined
  const current = currentSessionIdOf(sessions)
  const archived = new Set(archivedSessionIds)
  const archivedFilter = state.archivedFilter ?? 'default'
  const expanded = state.groupExpansion[workspace.workspaceId] === true
  // The row's visible members (blank / subagent / archived rows off the rows
  // and off the working count — the same filter the session rows below apply).
  const members = workspace.sessionIds
    .map(id => sessions.byId[id as SessionId])
    .filter((summary): summary is SessionSummary => summary !== undefined)
    .filter(summary => !summary.blank && sessionVisible(summary, current, archived, archivedFilter))
  // The archived-only view lists archives, not the Workspace inventory.
  if (archivedFilter === 'only' && members.length === 0) return undefined
  const ordered = orderPinnedFirst(members, pinnedSessionIds, archived)
  const pinnedSet = new Set(pinnedSessionIds)
  const pinnedCount = ordered.filter(summary => pinnedSet.has(summary.id) && !archived.has(summary.id)).length
  return {
    key: workspace.workspaceId,
    workspaceId: workspace.workspaceId,
    cwd: workspace.path,
    createdAt: Date.parse(workspace.createdAt),
    label: defaultWorkspaceLabel === undefined
      ? workspace.title
      : workspaceDisplayTitle(workspace.title, defaultWorkspaceLabel),
    sessionCount: members.length,
    pinnedCount,
    expanded,
    containsCurrent: current !== undefined && workspace.sessionIds.includes(current),
    // Repo-group leaves carry no subagent descendant index (their session
    // rows render runningSubagentCount: 0 too) — own activity only.
    status: workspaceSessionStatus(members, undefined, statuses, archived),
    sessions: expanded
      ? ordered.map((summary): SessionNode => {
        const status = statuses.get(summary.id)
        const pendingInteraction = pendingInteractionOf(status?.pendingInteraction)
        const cwd = sessionWorkingDirectory(summary)
        return {
          id: summary.id,
          current: summary.id === current,
          title: summary.blank ? '' : summary.displayTitle,
          blank: summary.blank,
          archived: archived.has(summary.id),
          pinned: pinnedSet.has(summary.id) && !archived.has(summary.id),
          running: summary.running,
          runningSubagentCount: 0,
          // Built-in parity: only the completion reminder renders green.
          completed: !archived.has(summary.id) && status?.completionUnread === true,
          failed: status?.completionFailed === true,
          updatedAt: summary.updatedAt,
          recentInputs: [],
          recentOutputs: [],
          ...(cwd === undefined ? {} : { cwd }),
          ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
        }
      })
      : [],
  }
}

/* =====================================================================
 * fileTreeUi v2 service path: whole-tree MODEL building. When the provider
 * service is present the tree chrome (container/subtrees, indent guides,
 * hover seat, chevron + fold interaction, fold animations, row chrome) is
 * the provider's FileTree framework; this module only builds the
 * FileTreeRowModel forests per section (the recency module and the "all"
 * section — one renderFileTree call each) and injects the per-row content,
 * expansion state data (expanded + onToggle) and DOM semantics. The
 * built-in fallback path above stays byte-for-byte the pre-v2 shape.
 * ===================================================================== */

/** v2 service path: per-row menu open state, hoisted to the section level
 *  (the row components are not mounted when the framework renders the tree)
 *  and keyed by the row's model key. */
interface MenuSeat {
  open: (key: string) => boolean
  onOpenChange: (key: string, open: boolean) => void
}

/** The workspace-append drop preview: an injected non-row FileTreeNode that
 *  appears at the folder's (or the top level's) workspace-group end while an
 *  append is armed — the built-in WorkspaceDropRegion marker, standalone. */
function workspaceAppendHintNode(props: {
  key: string
  active: boolean
  label: string
  depth: number
}): FileTreeNode {
  if (!props.active) return null
  return (
    <div
      key={props.key}
      className={`${css.dropRegion} ${css.workspaceDropRegion}`}
      style={{ backgroundPositionX: `${rowIndent(props.depth)}px` }}
    >
      <div role="status" className={css.workspaceAppendHint} style={{ marginLeft: `${rowIndent(props.depth)}px` }}>
        <span className={css.workspaceAppendLabel}>{props.label}</span>
      </div>
    </div>
  )
}

/** The session-list overflow control: an injected non-row FileTreeNode at
 *  the end of the session list (inside the framework's layer container —
 *  the container's strokes run through it like the built-in path). */
function overflowButtonNode(props: {
  key: string
  total: number
  compactCount: number
  expanded: boolean
  marginLeft: number
  t: EnhancedWorkspaceBrowserProps['t']
  onToggle: () => void
}): FileTreeNode {
  if (props.total <= props.compactCount) return null
  return (
    <button
      key={props.key}
      type="button"
      className={css.overflowButton}
      style={{ marginLeft: `${props.marginLeft}px` }}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
    >
      {props.expanded
        ? props.t('sessionsCollapse')
        : props.t('sessionsExpand', { n: props.total - props.compactCount })}
    </button>
  )
}

/** One session row model (status dot + title + row menu + hover card).
 *  Flat-list rows (no indent/columns) render without guides — the compact
 *  CSS fallback padding seats them under the guide columns. */
function sessionRowModel(props: {
  session: SessionNode
  seat: SessionRowSeat
  onOpen: (sessionId: SessionId) => void
  /** Owning row key (leaf/subws/flat scope): the same session can render in
   *  several sidebar sections at once (pinned / recents / all), so the open
   *  menu must stay scoped to this row copy instead of matching every copy. */
  menuScope: string
  /** Workspace-row left inset; absent keeps the flat-list CSS inset. */
  indent?: number
  /** The row's guide columns (folders + the workspace's own column). */
  columns?: readonly GuideColumn[]
  now: number
  menu: MenuSeat
  fileTreeUi: FileTreeUiServiceV2
}): FileTreeRowModel {
  const { session, seat } = props
  const menuKey = `${props.menuScope}\u0000${session.id}`
  // Explicit field spread: exactOptionalPropertyTypes forbids passing the
  // optional-typed SessionNode straight into the required `| undefined` seats.
  const dot = sessionStatusDot({
    pendingInteraction: session.pendingInteraction,
    running: session.running,
    runningSubagentCount: session.runningSubagentCount,
    completed: session.completed,
    failed: session.failed === true,
    blank: session.blank,
  })
  const dotLabel = dot === 'warning'
    ? session.pendingInteraction === 'escalation' ? seat.t('sessionStatusEscalation') : seat.t('sessionStatusWarning')
    : dot === 'ongoing' ? seat.t('sessionStatusOngoing')
      : dot === 'error' ? seat.t('sessionStatusFailed')
        : dot === 'done' ? seat.t('sessionStatusDone') : undefined
  // The row menu entries (rename / fork / archive) — the same business list
  // the built-in path renders through its own Menu.
  const pinned = seat.isPinned(session.id)
  const menuEntries = [
    { id: 'rename', label: seat.t('rename'), icon: <IconEditOutlineRegular /> },
    ...(session.archived
      ? []
      : [{
        id: 'pin',
        label: seat.t(pinned ? 'sessionUnpin' : 'sessionPin'),
        icon: pinned ? <IconPinFillRegular size={16} /> : <IconPinOutlineRegular size={16} />,
      }]),
    { id: 'favorite', label: seat.t(seat.isFavorite(session.id) ? 'sessionUnfavorite' : 'sessionFavorite'), icon: <SessionFavoriteHeart label={seat.t('sessionFavorited')} /> },
    { id: 'todo', label: seat.t(seat.isTodo(session.id) ? 'sessionTodoRead' : 'sessionMarkTodo'), icon: <SessionTodoMark label={seat.t('sessionTodo')} /> },
    { id: 'fork', label: seat.t('sessionFork'), icon: <IconBranchOutlineRegular /> },
    session.archived
      ? { id: 'unarchive', label: seat.t('sessionUnarchive'), icon: <IconUnarchiveOutlineRegular size={16} /> }
      : { id: 'archive', label: seat.t('sessionArchive'), icon: <IconArchiveOutlineRegular size={16} /> },
  ] satisfies readonly MenuEntry[]
  const onMenuSelect = (id: string): void => {
    props.menu.onOpenChange(menuKey, false)
    if (id === 'rename') seat.onRename(session.id, session.title)
    else if (id === 'pin') seat.onTogglePin(session.id)
    else if (id === 'favorite') seat.onToggleFavorite(session.id)
    else if (id === 'todo') seat.onToggleTodo(session.id)
    else if (id === 'fork') seat.onFork(session.id)
    else if (id === 'archive') seat.onArchive(session.id)
    else if (id === 'unarchive') seat.onUnarchive(session.id)
  }
  // Session drags copy a reference (`application/x-dsh-reference+json`)
  // plus the canonical session-reference mention as `text/plain` and do not
  // enter the tree's move state.
  const sessionDragStart = (event: DragEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    if (event.dataTransfer === null) return
    event.dataTransfer.effectAllowed = 'copy'
    const payload = sessionReferencePayload({
      id: session.id as string,
      label: session.title === '' ? undefined : session.title,
    })
    event.dataTransfer.setData(WORKSPACE_REFERENCE_MIME, encodeDragReference(payload))
    event.dataTransfer.setData('text/plain', payload.mention)
  }
  // The status dot rides the trailing icon row, rightmost (loading highest).
  const dotMark = dot !== undefined
    ? (
      <span className={css.rowBusyState} title={dotLabel}>
        <StateDot state={dot} />
        <span className={css.visuallyHidden}>{dotLabel}</span>
      </span>
    )
    : undefined
  const hasMarks = (!session.blank && (session.pinned || seat.isTodo(session.id) || seat.isFavorite(session.id)))
    || session.pendingInteraction === 'escalation'
    || dotMark !== undefined
  const menuOpen = props.menu.open(menuKey)
  return {
    key: session.id,
    // The hover card rides the label slot (the framework owns the row
    // chrome; the label is the row's only consumer-rendered surface).
    label: (
      <BrowserHoverCard
        anchor={(
          <HoverRowAnchorSync>
            <span
              className={session.archived ? css.sessionRowArchivedLabel : undefined}
              title={session.archived ? seat.t('archivedSessionNotOpenable') : undefined}
            >
              {session.blank ? seat.t('newSession') : session.title}
            </span>
          </HoverRowAnchorSync>
        )}
        content={(
          <HoverCardSurfaceSync>
            <SessionHoverContent node={session} now={props.now} t={seat.t} />
          </HoverCardSurfaceSync>
        )}
        disabled={menuOpen}
        copyLabel={seat.t('copy')}
        copiedLabel={seat.t('copied')}
      />
    ),
    ...(hasMarks
      ? { trailing: (
        <span className={css.sessionMarks}>
          {!session.blank && session.pinned && <SessionPinMark label={seat.t('sessionPinned')} />}
          {!session.blank && seat.isTodo(session.id) && <SessionTodoMark label={seat.t('sessionTodoReadHint')} onRead={() => seat.onToggleTodo(session.id)} />}
          {!session.blank && seat.isFavorite(session.id) && <SessionFavoriteHeart label={seat.t('sessionFavorited')} />}
          {session.pendingInteraction === 'escalation' && <EscalationMark label={seat.t('sessionStatusEscalation')} />}
          {dotMark}
        </span>
      ) }
      : {}),
    compact: true,
    active: session.current,
    ...(props.indent === undefined ? {} : { indentPx: sessionRowPaddingLeft(props.indent) }),
    ...(props.columns !== undefined && props.columns.length > 0
      ? { guideColumns: props.columns, junction: false }
      : {}),
    ...(!session.blank
      ? {
        actions: props.fileTreeUi.renderRowMenu({
          open: menuOpen,
          onOpenChange: open => props.menu.onOpenChange(menuKey, open),
          items: menuEntries,
          onSelect: onMenuSelect,
          label: seat.t('rowMenuAria', { name: session.title }),
        }),
      }
      : {}),
    role: 'treeitem',
    draggable: !session.blank && !session.archived,
    onClick: () => { if (!session.archived) props.onOpen(session.id) },
    ...(session.archived ? { className: css.sessionRowArchived } : {}),
    onDragStart: sessionDragStart,
  }
}

/** One workspace leaf row model (or the ungrouped bucket) with its session
 *  list. The session list rides the framework's 'layer' children variant
 *  (the continuous guide strokes the built-in sessionListLayer painted);
 *  subworkspace groups nest under their own header models. */
function leafRowModel(props: {
  leaf: WorkspaceLeaf
  /** Recents/pinned keep the normal wash; only All uses depth grading. */
  normalCurrentWash?: boolean
  /** Root-side-first folder chain above this row. */
  ancestors: readonly FolderId[]
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat (⌘/Ctrl+click toggle; plain click clears). */
  select: SelectSeat
  now: number
  /** Git probe seat: subworkspace grouping + the cross-tree count row pill. */
  git?: GitProbeResultJSON | null
  /** Remote-mirror marker map (hover card only). */
  gitMarkers?: WorkspaceMachineMarkers
  /** The workspace's sessions with cwd, for the git aggregation. */
  sessionsForGit?: readonly { id: SessionId; cwd?: string }[]
  /** Expanded group keys (subworkspace headers toggle through these). */
  expandedKeys?: ReadonlySet<string>
  menu: MenuSeat
  fileTreeUi: FileTreeUiServiceV2
}): FileTreeRowModel {
  const { leaf, callbacks } = props
  const hasAccount = leaf.workspaceId !== undefined
  const locked = leaf.locked === true
  const selectable = hasAccount && !locked
  // Archived rows never activate per-Workspace work (terminal watch, git
  // probe, a new session in a directory that is not there).
  const archivedRow = hasAccount && callbacks.isWorkspaceArchived(leaf.workspaceId as WorkspaceId)
  const selected = selectable && props.select.isSelected('workspace', leaf.workspaceId as string)
  const overflowExpanded = props.sessionsOverflow.includes(leaf.key)
  const compactSection = leaf.key.startsWith(RECENT_GROUP_KEY_PREFIX) || leaf.key.startsWith(PINNED_GROUP_KEY_PREFIX)
  const compactSessions = compactWorkspaceSessions(leaf.sessions, compactSection)
  const shownSessions = overflowExpanded ? leaf.sessions : compactSessions
  const remoteMarker = hasAccount && leaf.cwd !== undefined && props.gitMarkers !== undefined
    ? props.gitMarkers.get(normalizeProbePath(leaf.cwd))
    : undefined
  const gitAggregate = props.git !== null && props.git !== undefined && hasAccount
    ? aggregateWorkspaceTrees(props.sessionsForGit ?? [], props.git)
    : { kind: 'none' } as const
  const gitGroups = props.git !== null && props.git !== undefined && hasAccount && leaf.cwd !== undefined
    ? deriveSubworkspaceGroups(leaf.cwd, props.sessionsForGit ?? [], props.git)
    : []
  const splitGroups = gitGroups.length > 1
  const ownTree = props.git !== null && props.git !== undefined && leaf.cwd !== undefined
    ? treeOfCwd(props.git, leaf.cwd)
    : undefined
  const hoverGit = props.git === undefined
    ? undefined
    : props.git === null || ownTree === undefined
      ? null
      : {
        tree: ownTree,
        peers: Object.values(props.git.trees).filter(tree => tree.repoKey === ownTree.repoKey && tree.root !== ownTree.root),
      }
  const continueTrees = ownTree === undefined || props.git === null || props.git === undefined
    ? []
    : Object.values(props.git.trees)
      .filter(tree => tree.repoKey === ownTree.repoKey && tree.root !== ownTree.root)
      .sort((a, b) => (a.branch ?? a.detached ?? '').localeCompare(b.branch ?? b.detached ?? ''))
  const depth = props.ancestors.length
  const indentPx = rowIndent(depth)
  const dropZone = selectable ? props.drag.dropZoneOf('workspace', leaf.workspaceId as string) : undefined
  const active = dirActive(leaf.containsCurrent)
  const folderColumns = folderGuideColumns(props.ancestors, callbacks.onToggleFolder)
  // The collapsed-dir status marker: the top-priority status dot of the
  // hidden sessions — the actions slot's resting counterpart (the framework
  // CSS hides it on hover while the actions reveal — the v1 posture).
  const busyState: StateDotState | undefined = (leaf.status.warning ?? 0) > 0
    ? 'warning'
    : (leaf.status.ongoing ?? 0) > 0
      ? 'ongoing'
      : (leaf.status.error ?? 0) > 0
        ? 'error'
        : (leaf.status.done ?? 0) > 0
          ? 'done'
          : undefined
  const busyLabel = hasAccount && !leaf.expanded && busyState !== undefined
    ? workspaceStatusLabel(busyState, leaf.status[busyState] ?? 1, callbacks.t)
    : undefined
  // Session rows hang one level deeper: besides the folder columns they draw
  // the workspace's OWN column, whose band collapses the session list.
  const sessionColumns: GuideColumn[] = [
    ...folderColumns,
    { id: leaf.key, onToggle: () => callbacks.onWorkspaceClick(leaf.key) },
  ]
  const workspaceMenuEntries: readonly MenuEntry[] = [
    { id: 'compact-sessions', label: callbacks.t('collapseWorkspaceSessions'), icon: <IconChevronUpOutlineRegular />, disabled: !props.sessionsOverflow.some(key => key === leaf.key || key.startsWith(`${SUBWS_GROUP_KEY_PREFIX}${leaf.key}:`)) },
                { id: 'mark-read', label: callbacks.t('markWorkspaceRead'), icon: <MarkReadIcon />, disabled: !callbacks.hasUnreadCompletions([leaf.workspaceId as WorkspaceId]) },
    { id: 'pin', label: callbacks.t(callbacks.isWorkspacePinned(leaf.workspaceId as WorkspaceId) ? 'unpinWorkspace' : 'pinWorkspace'), icon: <SpacePinIcon off={callbacks.isWorkspacePinned(leaf.workspaceId as WorkspaceId)} /> },
    ...(leaf.defaultWorkspace === true
      ? [{ id: 'new-work-session', label: callbacks.t('newWorkSession'), icon: <IconProjectAddOutlineRegular /> }]
      : []),
    { id: 'rename', label: callbacks.t('rename'), icon: <IconEditOutlineRegular /> },
    ...(locked || leaf.workSession !== undefined
      ? []
      : [{ id: 'move', label: callbacks.t('move'), icon: <IconFolderOpenOutlineRegular /> }]),
    { id: 'relocate', label: callbacks.t('relocateWorkspace'), icon: <IconRightUpOutlineRegular /> },
    workspaceArchiveMenuEntry(leaf.workspaceId as WorkspaceId, callbacks),
    ...(continueTrees.length > 0
      ? [
        { type: 'label' as const, id: 'continue-label', text: callbacks.t('continueInTree') },
        ...continueTrees.map(tree => ({
          id: `tree:${tree.root}`,
          label: tree.branch ?? tree.detached ?? basename(tree.root),
          icon: <IconBranchOutlineRegular />,
        })),
      ]
      : []),
    { type: 'separator' as const, id: 'workspace-actions-separator' },
    { id: 'delete', label: callbacks.t('deleteWorkspaceTitle'), icon: <IconTrashOutlineRegular />, danger: true },
  ]
  const onWorkspaceMenuSelect = (id: string): void => {
    props.menu.onOpenChange(leaf.key, false)
    if (id === 'compact-sessions') callbacks.onCollapseWorkspaceSessions(leaf.key)
    else if (id === 'mark-read') callbacks.onMarkWorkspaceRead([leaf.workspaceId as WorkspaceId])
    else if (id === 'pin') callbacks.onToggleWorkspacePinned(leaf.workspaceId as WorkspaceId)
    else if (id === 'new-work-session') callbacks.onCreateWorkSession()
    else if (id === 'rename') callbacks.openers.onRenameWorkspace(leaf.workspaceId as WorkspaceId, leaf.label)
    else if (id === 'relocate') callbacks.openers.onRelocateWorkspace(leaf.workspaceId as WorkspaceId, leaf.cwd ?? '')
    else if (id === 'move') callbacks.openers.onMoveWorkspace(leaf.workspaceId as WorkspaceId, leaf.label)
    else if (id === 'archive') callbacks.onToggleWorkspaceArchived(leaf.workspaceId as WorkspaceId)
    else if (id === 'delete') callbacks.openers.onDeleteWorkspace(leaf.workspaceId as WorkspaceId, leaf.label)
    else if (id.startsWith('tree:')) {
      const root = id.slice('tree:'.length)
      const tree = continueTrees.find(candidate => candidate.root === root)
      if (tree !== undefined) callbacks.onContinueInTree?.(tree, leaf.workspaceId)
    }
  }
  const workspaceDragStart = (event: DragEvent<HTMLDivElement>): void => {
    const transfer = event.dataTransfer
    if (transfer !== null && leaf.workspaceId !== undefined) {
      transfer.effectAllowed = 'copyMove'
      const payload = workspaceReferencePayload({
        id: leaf.workspaceId as string,
        label: leaf.label,
      })
      transfer.setData(WORKSPACE_REFERENCE_MIME, encodeDragReference(payload))
      transfer.setData('text/plain', payload.mention)
    }
    props.drag.onDragStart({ kind: 'workspace', id: leaf.workspaceId as string })
  }
  const workspaceDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    const target: DropTarget = {
      kind: 'workspace',
      id: leaf.workspaceId as string,
      zone: rowDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    }
    if (props.drag.canDropAt?.(target) === false) return
    event.preventDefault()
    props.drag.onDragOver(target)
  }
  const workspaceDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      props.drag.onDragLeave('workspace', leaf.workspaceId as string)
    }
  }
  const workspaceDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    event.preventDefault()
    props.drag.onDrop(props.drag.dragSource, {
      kind: 'workspace',
      id: leaf.workspaceId as string,
      zone: rowDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    })
  }
  /** The row click (v2 framework routes ⌘/Ctrl+click to onSelectToggle and
   *  never sends it here): a plain click clears the selection (unless this
   *  row is part of it) and expands as before. The ungrouped bucket row has
   *  no account and falls through. */
  const workspaceRowClick = (): void => {
    if (hasAccount) {
      if (!selected) props.select.clear()
      callbacks.onWorkspaceClick(leaf.key)
      return
    }
    callbacks.onToggleGroup(leaf.key)
  }
  const gitPillMulti = gitAggregate.kind === 'multi'
    ? (
      <span className={css.gitPillMulti} title={`${gitAggregate.trees.length} 棵树的会话`}>
        {gitAggregate.trees.length} 棵
      </span>
    )
    : undefined
  const menuKey = leaf.key
  const menuOpen = props.menu.open(menuKey)
  // The subtree is ALWAYS built (the framework gates on `expanded` and plays
  // the fold animation); the session list variant is 'layer' — the container
  // paints the continuous stroke set, rows paint only the hover highlight.
  const children: FileTreeNode[] = []
  if (splitGroups) {
    for (const group of gitGroups) {
      const subKey = `${SUBWS_GROUP_KEY_PREFIX}${leaf.key}:${group.key}`
      const groupOpen = props.expandedKeys?.has(subKey) ?? false
      children.push(subwsRowModel({
        subKey,
        label: group.own
          ? callbacks.t('subwsOwn', { name: leaf.label })
          : (group.tree?.branch ?? group.tree?.detached ?? callbacks.t('subwsNogit')),
        groupOpen,
        compact: compactSection,
        groupSessions: leaf.sessions.filter(session => group.sessionIds.includes(session.id)),
        overflowExpanded: props.sessionsOverflow.includes(subKey),
        workspaceIndentPx: indentPx,
        columns: sessionColumns,
        seat: props.sessionSeat,
        now: props.now,
        onToggleGroup: callbacks.onToggleGroup,
        onToggleOverflow: props.onToggleOverflow,
        pinnedCollapsed: callbacks.isPinnedSessionsCollapsed(leaf.key),
        onTogglePinned: () => { callbacks.onTogglePinnedSessions(leaf.key) },
        ...(group.tree === undefined ? {} : { tree: group.tree }),
        menu: props.menu,
        fileTreeUi: props.fileTreeUi,
      }))
    }
  } else {
    const pinned = shownSessions.filter(session => session.pinned)
    const ordinary = shownSessions.filter(session => !session.pinned)
    const withDivider = pinned.length > 0 && ordinary.length > 0
    const collapsed = withDivider && callbacks.isPinnedSessionsCollapsed(leaf.key)
    const pushSession = (session: SessionNode): void => {
      children.push(sessionRowModel({
        session,
        seat: props.sessionSeat,
        onOpen: props.sessionSeat.onOpen,
        menuScope: leaf.key,
        indent: indentPx,
        columns: sessionColumns,
        now: props.now,
        menu: props.menu,
        fileTreeUi: props.fileTreeUi,
      }))
    }
    if (!collapsed) pinned.forEach(pushSession)
    if (withDivider) {
      children.push(
        <PinnedSessionsDivider
          key={`pinned-sessions-divider:${leaf.key}`}
          collapsed={collapsed}
          onToggle={() => { callbacks.onTogglePinnedSessions(leaf.key) }}
          t={callbacks.t}
          style={{ marginLeft: `${overflowButtonMarginLeft(indentPx)}px` }}
        />,
      )
    }
    ordinary.forEach(pushSession)
    const overflow = overflowButtonNode({
      key: `overflow:${leaf.key}`,
      total: leaf.sessions.length,
      compactCount: compactSessions.length,
      expanded: overflowExpanded,
      marginLeft: overflowButtonMarginLeft(indentPx),
      t: callbacks.t,
      onToggle: () => props.onToggleOverflow(leaf.key),
    })
    if (overflow !== null) children.push(overflow)
  }
  return {
    key: leaf.key,
    // The workspace hover card rides the label slot (see sessionRowModel).
    label: hasAccount
      ? (
        <BrowserHoverCard
          anchor={<HoverRowAnchorSync>{leaf.label}</HoverRowAnchorSync>}
          content={(
            <HoverCardSurfaceSync>
              <WorkspaceHoverContent
                label={leaf.label}
                workspaceId={leaf.workspaceId}
                cwd={leaf.cwd}
                createdAt={leaf.createdAt ?? 0}
                t={callbacks.t}
                status={leaf.status}
                {...(hoverGit === undefined ? {} : { git: hoverGit })}
                {...(remoteMarker === undefined ? {} : { remote: remoteMarker })}
              />
            </HoverCardSurfaceSync>
          )}
          disabled={menuOpen}
          copyText={leaf.cwd}
          copyLabel={callbacks.t('copy')}
          copiedLabel={callbacks.t('hoverCopied')}
        />
      )
      : leaf.label,
    leading: <WorkspaceFolderIcon workspaceId={leaf.workspaceId} path={leaf.cwd} expanded={leaf.expanded} />,
    expanded: leaf.expanded,
    // Native sidebar posture: folder icon at rest, triangle chevron on hover.
    swapChevronOnHover: true,
    // The framework chevron toggles through this (no event, stopPropagation
    // inside): plain expand/collapse, selection untouched — cmd+click on the
    // HEAD of the row (the onClick below) is the select gesture.
    onToggle: () => {
      if (hasAccount) callbacks.onWorkspaceClick(leaf.key)
      else callbacks.onToggleGroup(leaf.key)
    },
    guideColumns: folderColumns,
    junction: leaf.expanded,
    indentPx,
    active,
    ...(active && !props.normalCurrentWash && dropZone === undefined ? { className: css.pathCurrent, style: currentPathStyle(depth, 1) } : {}),
    ...(selectable
      ? {
        // 框架级多选契约（dsh-file-tree-ui selected/onSelectToggle）:选中
        // 数据态由本座位持有,修饰键点击由框架分发,选中 wash/aria-selected
        // 为框架渲染。
        selected,
        onSelectToggle: () => props.select.toggle('workspace', leaf.workspaceId as string),
      }
      : {}),
    trailing: <>
      {leaf.pinnedCount > 0 && (
        <span
          className={css.workspacePinCount}
          data-workspace-pin-count={leaf.pinnedCount}
          title={callbacks.t('sessionPinnedCount', { n: leaf.pinnedCount })}
        >
          <SessionPinMark label={callbacks.t('sessionPinned')} size={12} />
          <span>{leaf.pinnedCount}</span>
        </span>
      )}
      {!archivedRow && <WorkspaceTerminalButton workspaceId={leaf.workspaceId} t={callbacks.t} />}{gitPillMulti}
    </>,
    ...(dropZone === undefined ? {} : { dropState: dropZone }),
    actions: hasAccount
      ? (
          <>
            {props.fileTreeUi.renderRowMenu({
              open: menuOpen,
              onOpenChange: open => props.menu.onOpenChange(menuKey, open),
              items: workspaceMenuEntries,
              onSelect: onWorkspaceMenuSelect,
              label: callbacks.t('rowMenuAria', { name: leaf.label }),
            })}
            {!archivedRow && leaf.workSession === undefined && (
              <button
                type="button"
                className={css.iconButton}
                aria-label={callbacks.t('newSessionAria', { name: leaf.label })}
                onClick={event => {
                  event.stopPropagation()
                  callbacks.onStartSession(leaf.workspaceId as WorkspaceId, leaf.key)
                }}
              >
                <IconPlusOutlineRegular />
              </button>
            )}
          </>
        )
      : (
        <>
          {props.fileTreeUi.renderRowMenu({
            open: menuOpen,
            onOpenChange: open => props.menu.onOpenChange(menuKey, open),
            items: [
              { id: 'new-work-session', label: callbacks.t('newWorkSession'), icon: <IconProjectAddOutlineRegular /> },
            ],
            onSelect: (id) => {
              props.menu.onOpenChange(menuKey, false)
              if (id === 'new-work-session') callbacks.onCreateWorkSession()
            },
            label: callbacks.t('rowMenuAria', { name: leaf.label }),
          })}
          <button
            type="button"
            className={css.iconButton}
            aria-label={callbacks.t('newSessionAria', { name: leaf.label })}
            onClick={event => {
              event.stopPropagation()
              callbacks.onStartSessionInDefault()
            }}
          >
            <IconPlusOutlineRegular />
          </button>
        </>
      ),
    ...((busyLabel !== undefined && busyState !== undefined) || (!leaf.expanded && callbacks.hasWorkspaceTodo(leaf.workspaceId))
      ? {
        restingIndicator: (
          <span className={css.rowBusy}>
            {!leaf.expanded && callbacks.hasWorkspaceTodo(leaf.workspaceId) && <SessionTodoMark label={callbacks.t('sessionTodo')} />}
            {busyLabel !== undefined && busyState !== undefined && <span className={css.rowBusyState} title={busyLabel}>
              <StateDot state={busyState} />
              <span className={css.visuallyHidden}>{busyLabel}</span>
            </span>}
          </span>
        ),
      }
      : {}),
    role: 'treeitem',
    draggable: selectable,
    ...(selectable
      ? {
        onDragStart: workspaceDragStart,
        onDragOver: workspaceDragOver,
        onDragLeave: workspaceDragLeave,
        onDrop: workspaceDrop,
        onDragEnd: () => props.drag.onDragEnd(),
      }
      : {}),
    onClick: workspaceRowClick,
    children,
    childrenList: 'layer',
  }
}

/** One subworkspace (tree) group header model inside an expanded workspace:
 *  the group's sessions nest under it ('layer' variant — the header's list
 *  keeps the continuous strokes, rows paint only the hover highlight). */
function subwsRowModel(props: {
  subKey: string
  label: string
  groupOpen: boolean
  groupSessions: readonly SessionNode[]
  compact: boolean
  overflowExpanded: boolean
  workspaceIndentPx: number
  columns: readonly GuideColumn[]
  seat: SessionRowSeat
  now: number
  onToggleGroup: (key: string) => void
  onToggleOverflow: (key: string) => void
  /** The group's tree (git pill in the trailing slot). */
  tree?: GitTreeInfoJSON
  pinnedCollapsed: boolean
  onTogglePinned: () => void
  menu: MenuSeat
  fileTreeUi: FileTreeUiServiceV2
}): FileTreeRowModel {
  const compactSessions = compactWorkspaceSessions(props.groupSessions, props.compact)
  const shown = props.overflowExpanded ? props.groupSessions : compactSessions
  const children: FileTreeNode[] = []
  const pinned = shown.filter(session => session.pinned)
  const ordinary = shown.filter(session => !session.pinned)
  const withDivider = pinned.length > 0 && ordinary.length > 0
  const collapsed = withDivider && props.pinnedCollapsed
  const pushSession = (session: SessionNode): void => {
    children.push(sessionRowModel({
      session,
      seat: props.seat,
      onOpen: props.seat.onOpen,
      menuScope: props.subKey,
      indent: props.workspaceIndentPx + 16,
      columns: props.columns,
      now: props.now,
      menu: props.menu,
      fileTreeUi: props.fileTreeUi,
    }))
  }
  if (!collapsed) pinned.forEach(pushSession)
  if (withDivider) {
    children.push(
      <PinnedSessionsDivider
        key={`pinned-sessions-divider:${props.subKey}`}
        collapsed={collapsed}
        onToggle={props.onTogglePinned}
        t={props.seat.t}
        style={{ marginLeft: `${overflowButtonMarginLeft(props.workspaceIndentPx + 16)}px` }}
      />,
    )
  }
  ordinary.forEach(pushSession)
  const overflow = overflowButtonNode({
    key: `overflow:${props.subKey}`,
    total: props.groupSessions.length,
    compactCount: compactSessions.length,
    expanded: props.overflowExpanded,
    marginLeft: overflowButtonMarginLeft(props.workspaceIndentPx + 16),
    t: props.seat.t,
    onToggle: () => props.onToggleOverflow(props.subKey),
  })
  if (overflow !== null) children.push(overflow)
  return {
    key: props.subKey,
    label: props.label,
    expanded: props.groupOpen,
    onToggle: () => props.onToggleGroup(props.subKey),
    compact: true,
    className: css.subwsRow,
    indentPx: props.workspaceIndentPx + SESSION_INDENT_OFFSET_PX,
    // Deterministic geometry override (inline, beats both stylesheets
    // regardless of load order): the row's 26px min-height and 6px radius
    // ride the provider's own metric variables.
    style: {
      '--dsh-ftr-row-min-height': '26px',
      '--dsh-ftr-row-radius': '6px',
    } as CSSProperties,
    guideColumns: props.columns,
    junction: false,
    trailing: (
      <>
        {props.tree !== undefined && (
          <span className={`${css.gitPill}${props.tree.role === 'main' ? ` ${css.gitPillMain}` : ''}`}>
            {props.tree.branch ?? props.tree.detached}
          </span>
        )}
        <span className={css.sessionCount}>{props.groupSessions.length}</span>
      </>
    ),
    role: 'treeitem',
    onClick: () => { props.onToggleGroup(props.subKey) },
    children,
    childrenList: 'layer',
  }
}

/** One folder row model plus its subtree (subfolders first, then the
 *  workspace group — the built-in order). The subtree is always built; the
 *  framework gates on `expanded`. The folder's own children list rides the
 *  'plain' variant (rows paint their own strokes — the pre-P3 shape; the
 *  workspace leaves inside carry their own 'layer' session lists). */
function folderRowModel(props: {
  node: FolderNode
  parentName: string
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat (⌘/Ctrl+click toggle; plain click clears). */
  select: SelectSeat
  /** Root-side-first folder chain above this row. */
  ancestors: readonly FolderId[]
  now: number
  /** Git probe seat forwarded to the subtree's workspace rows. */
  git?: GitProbeResultJSON | null
  /** Remote-mirror marker map forwarded to the subtree's workspace rows. */
  gitMarkers?: WorkspaceMachineMarkers
  /** Workspace → session cwd list (git aggregation source). */
  sessionsForGit?: (workspaceId: WorkspaceId | undefined) => readonly { id: SessionId; cwd?: string }[]
  /** Expanded group keys forwarded to the subtree's workspace rows. */
  expandedKeys?: ReadonlySet<string>
  menu: MenuSeat
  fileTreeUi: FileTreeUiServiceV2
}): FileTreeRowModel {
  const { node, callbacks } = props
  const virtual = node.virtual === true
  const menuKey = node.folderId
  const selected = !virtual && props.select.isSelected('folder', node.folderId)
  const dropZone = virtual ? undefined : props.drag.dropZoneOf('folder', node.folderId)
  const active = dirActive(node.containsCurrent)
  // The collapsed-dir aggregate status marker: the subtree's top-priority
  // status dot (amber waiting / loading working / green completed), summed
  // across every descendant workspace's visible sessions — the workspace
  // leaves' own markers rerun at each father-dir level, seated in the
  // restingIndicator slot (the framework CSS hides it on hover while the
  // actions reveal — the v1 posture).
  const busyState: StateDotState | undefined = (node.status.warning ?? 0) > 0
    ? 'warning'
    : (node.status.ongoing ?? 0) > 0
      ? 'ongoing'
      : (node.status.error ?? 0) > 0
        ? 'error'
        : (node.status.done ?? 0) > 0
          ? 'done'
          : undefined
  const busyLabel = !node.expanded && busyState !== undefined
    ? workspaceStatusLabel(busyState, node.status[busyState] ?? 1, callbacks.t)
    : undefined
  const guideColumns = folderGuideColumns(props.ancestors, callbacks.onToggleFolder)
  const folderMenuEntries = [
    { id: 'new-subfolder', label: callbacks.t('newSubfolder'), icon: <IconPlusOutlineRegular /> },
    { id: 'rename', label: callbacks.t('rename'), icon: <IconEditOutlineRegular /> },
    { id: 'move', label: callbacks.t('move'), icon: <IconFolderOpenOutlineRegular /> },
    { type: 'separator' as const, id: 'folder-actions-separator' },
    { id: 'delete', label: callbacks.t('deleteFolderTitle'), icon: <IconTrashOutlineRegular />, danger: true },
  ] satisfies readonly MenuEntry[]
  const onFolderMenuSelect = (id: string): void => {
    props.menu.onOpenChange(menuKey, false)
    if (id === 'new-subfolder') callbacks.openers.onNewSubfolder(node.folderId)
    else if (id === 'rename') callbacks.openers.onRenameFolder(node.folderId, node.name)
    else if (id === 'move') callbacks.openers.onMoveFolder(node.folderId, node.name)
    else if (id === 'delete') callbacks.openers.onDeleteFolder(node.folderId, node.name, props.parentName)
  }
  const folderDragStart = (event: DragEvent<HTMLDivElement>): void => {
    const transfer = event.dataTransfer
    if (transfer !== null) {
      transfer.effectAllowed = 'move'
      transfer.setData('text/plain', node.folderId)
    }
    props.drag.onDragStart({ kind: 'folder', id: node.folderId })
  }
  const folderDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    event.preventDefault()
    props.drag.onDragOver({
      kind: 'folder',
      id: node.folderId,
      zone: folderDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    })
  }
  const folderDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      props.drag.onDragLeave('folder', node.folderId)
    }
  }
  const folderDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (props.drag.dragSource === null) return
    event.preventDefault()
    props.drag.onDrop(props.drag.dragSource, {
      kind: 'folder',
      id: node.folderId,
      zone: folderDropZone(event.currentTarget.getBoundingClientRect(), event.clientY),
    })
  }
  const children: FileTreeNode[] = []
  for (const row of node.rows) {
    if (row.kind === 'folder') {
      children.push(folderRowModel({
        node: row.node,
        parentName: node.name,
        callbacks,
        sessionSeat: props.sessionSeat,
        sessionsOverflow: props.sessionsOverflow,
        onToggleOverflow: props.onToggleOverflow,
        drag: props.drag,
        select: props.select,
        ancestors: [...props.ancestors, node.folderId],
        now: props.now,
        menu: props.menu,
        fileTreeUi: props.fileTreeUi,
      }))
    } else {
      children.push(leafRowModel({
        leaf: row.leaf,
        ancestors: [...props.ancestors, node.folderId],
        callbacks,
        sessionSeat: props.sessionSeat,
        sessionsOverflow: props.sessionsOverflow,
        onToggleOverflow: props.onToggleOverflow,
        drag: props.drag,
        select: props.select,
        now: props.now,
        ...(props.git === undefined || props.git === null ? {} : { git: props.git }),
        ...(props.gitMarkers === undefined ? {} : { gitMarkers: props.gitMarkers }),
        sessionsForGit: props.sessionsForGit?.(row.leaf.workspaceId as WorkspaceId) ?? [],
        ...(props.expandedKeys === undefined ? {} : { expandedKeys: props.expandedKeys }),
        menu: props.menu,
        fileTreeUi: props.fileTreeUi,
      }))
    }
  }
  const hint = workspaceAppendHintNode({
    key: `drop:${node.folderId}`,
    active: !virtual && props.drag.appendWorkspaceFolderId === node.folderId,
    label: callbacks.t('dropWorkspaceFolderEnd', { name: node.name }),
    depth: props.ancestors.length + 1,
  })
  if (hint !== null) children.push(hint)
  return {
    key: node.folderId,
    label: node.name,
    leading: node.expanded ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />,
    expanded: node.expanded,
    swapChevronOnHover: true,
    onToggle: () => callbacks.onToggleFolder(node.folderId),
    guideColumns,
    junction: node.expanded,
    indentPx: rowIndent(props.ancestors.length),
    active,
    ...(active && dropZone === undefined ? { className: css.pathCurrent, style: currentPathStyle(props.ancestors.length, currentPathRemaining(node)) } : {}),
    ...(virtual ? {} : {
      selected,
      onSelectToggle: () => props.select.toggle('folder', node.folderId),
    }),
    ...(dropZone === undefined ? {} : { dropState: dropZone }),
    ...(busyLabel === undefined || busyState === undefined
      ? {}
      : {
        restingIndicator: (
          <span className={css.rowBusy} title={busyLabel}>
            <StateDot state={busyState} />
            <span className={css.visuallyHidden}>{busyLabel}</span>
          </span>
        ),
      }),
    ...(virtual ? {} : {
      actions: (
      <>
        {props.fileTreeUi.renderRowMenu({
          open: props.menu.open(menuKey),
          onOpenChange: open => props.menu.onOpenChange(menuKey, open),
          items: folderMenuEntries,
          onSelect: onFolderMenuSelect,
          label: callbacks.t('rowMenuAria', { name: node.name }),
        })}
        <Tooltip label={callbacks.t('newSubfolder')} side="bottom" delayMs={500}>
          <button
            type="button"
            className={css.iconButton}
            aria-label={callbacks.t('newSubfolderAria', { name: node.name })}
            onClick={event => {
              event.stopPropagation()
              callbacks.openers.onNewSubfolder(node.folderId)
            }}
          >
            <IconPlusOutlineRegular />
          </button>
        </Tooltip>
      </>
      ),
    }),
    role: 'treeitem',
    draggable: !virtual,
    ...(virtual ? {} : {
      onDragStart: folderDragStart,
      onDragOver: folderDragOver,
      onDragLeave: folderDragLeave,
      onDrop: folderDrop,
      onDragEnd: () => props.drag.onDragEnd(),
    }),
    /** The row click (v2 framework routes ⌘/Ctrl+click to onSelectToggle):
     *  a plain click clears the selection (unless this row is part of it)
     *  and folds as before. */
    onClick: () => {
      if (!virtual && !selected) props.select.clear()
      callbacks.onToggleFolder(node.folderId)
    },
    children,
    childrenList: 'plain',
  }
}

/** One repo group row model plus its workspace members. */
function repoGroupRowModel(props: {
  repo: GitRepoGroupDerived
  probe: GitProbeResultJSON
  gitMarkers: WorkspaceMachineMarkers
  workspaceById: Map<WorkspaceId, WorkspaceView>
  sessions: SessionListState
  /** Registry-global archive set: the member rows follow the archived filter. */
  archivedSessionIds: readonly SessionId[]
  /** Registry-global pin set, most recently pinned first. */
  pinnedSessionIds: readonly SessionId[]
  state: { groupExpansion: Record<string, boolean>; folderExpansion: Record<string, boolean>; archivedFilter?: ArchivedFilter }
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  drag: DragSeat
  /** Multi-selection seat forwarded to the member workspace rows. */
  select: SelectSeat
  now: number
  sessionsForGit: (workspaceId: WorkspaceId | undefined) => readonly { id: SessionId; cwd?: string }[]
  expandedKeys: ReadonlySet<string>
  onRefresh: () => void
  onToggle: () => void
  t: EnhancedWorkspaceBrowserProps['t']
  menu: MenuSeat
  fileTreeUi: FileTreeUiServiceV2
}): FileTreeRowModel {
  const repoKey = `${REPO_GROUP_KEY_PREFIX}${props.repo.repoKey}`
  const open = props.state.groupExpansion[repoKey] === true
  const repoGlyph = (
    <span className={open ? css.folderActive : undefined}>
      {open ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
    </span>
  )
  const children: FileTreeNode[] = []
  for (const workspaceId of props.repo.workspaceIds) {
    const leaf = sessionLeafOf(props.workspaceById.get(workspaceId), props.sessions, props.state, props.archivedSessionIds, new Map(), props.t('defaultWorkspaceName'), props.pinnedSessionIds)
    if (leaf === undefined) continue
    children.push(leafRowModel({
      leaf,
      ancestors: [],
      callbacks: props.callbacks,
      sessionSeat: props.sessionSeat,
      sessionsOverflow: props.sessionsOverflow,
      onToggleOverflow: props.onToggleOverflow,
      drag: props.drag,
      select: props.select,
      now: props.now,
      git: props.probe,
      gitMarkers: props.gitMarkers,
      sessionsForGit: props.sessionsForGit(workspaceId),
      expandedKeys: props.expandedKeys,
      menu: props.menu,
      fileTreeUi: props.fileTreeUi,
    }))
  }
  return {
    key: repoKey,
    label: props.repo.name,
    leading: repoGlyph,
    expanded: open,
    swapChevronOnHover: true,
    onToggle: props.onToggle,
    trailing: (
      <>
        <span className={css.gitPillMain}>{props.t('groupByRepo')}</span>
        <span className={css.sessionCount}>{props.repo.workspaceIds.length}</span>
      </>
    ),
    actions: props.fileTreeUi.renderRowMenu({
      open: props.menu.open(repoKey),
      onOpenChange: open => props.menu.onOpenChange(repoKey, open),
      items: [
        { id: 'refresh', label: props.t('refreshGitProbe'), icon: <IconBranchOutlineRegular /> },
        { id: 'organize', label: props.t('organizeIntoFolder'), icon: <IconFolderOpenOutlineRegular /> },
      ],
      onSelect: (id) => {
        // RowMenu closes before the callback; 'organize' is declared but
        // has no action in the built-in shape either — preserved as-is.
        if (id === 'refresh') props.onRefresh()
      },
      label: props.t('refreshGitProbe'),
    }),
    className: css.repoRow,
    style: {
      padding: '0 6px',
      '--dsh-ftr-row-radius': '7px',
    } as CSSProperties,
    role: 'treeitem',
    onClick: props.onToggle,
    children,
    childrenList: 'plain',
  }
}

/** The v2 service path's section assembly: builds the recency module's and
 *  the "all" section's FileTreeRowModel forests and hands each section's
 *  rows to ONE `renderFileTree` call (the section headers stay outside the
 *  FileTree containers). The row menu open state is hoisted here. */
function ServiceGroupedView(props: {
  pinnedRows: readonly WorkspaceLeaf[]
  props: EnhancedWorkspaceBrowserProps
  fileTreeUi: FileTreeUiServiceV2
  topRows: readonly FolderRowNode[]
  markedWorkspaceIds?: ReadonlySet<string> | undefined
  recents: ReturnType<typeof deriveRecentWorkspaces>
  /** Total active Workspaces the complete recents panel would list. */
  recentsTotal: number
  ungrouped: WorkspaceLeaf | undefined
  openers: RowOpeners
  sessionsOverflow: readonly string[]
  onToggleOverflow: (key: string) => void
  onCollapseWorkspaceSessions: (key: string) => void
  onCollapseRecents: () => void
  onCollapsePinned: () => void
  onCollapseAll: () => void
  state: EnhancedWorkspaceState
  query: string
  git: { probe: GitProbeResultJSON | null; markers: WorkspaceMachineMarkers; onRefresh: () => void }
  callbacks: RowCallbacks
  sessionSeat: SessionRowSeat
  drag: DragSeat
  pinnedDrag: DragSeat
  /** Multi-selection seat (⌘/Ctrl+click toggle; plain click clears). */
  select: SelectSeat
  sessionsForGit: (workspaceId: WorkspaceId | undefined) => readonly { id: SessionId; cwd?: string }[]
  expandedKeys: ReadonlySet<string>
  now: number
}): ReactNode {
  const { t, actions } = props.props
  // Framework feeds are real hooks: they MUST run at the component top level
  // (repo mode reads them; the degree of
  // git-gated rendering varies but the hook order never may).
  const workspaces = props.props.useWorkspaces(identity)
  const pinnedSessionIds = workspaces.pinnedSessionIds ?? []
  const sessions = props.props.useSessions(identity)
  const statuses = sessionStatusTableOf(props.props.useSessionStatus(identity), props.state.completionReadAtById, sessions)
  const [openMenus, setOpenMenus] = useState<Record<string, boolean>>({})
  const menu: MenuSeat = {
    open: key => openMenus[key] === true,
    onOpenChange: (key, open) => setOpenMenus(prev => prev[key] === open ? prev : { ...prev, [key]: open }),
  }
  // The recency module: top-level workspace rows (no ancestor folders, no
  // indent guides), one per recently queried dir.
  const recentsRows = props.recents.map(recent => leafRowModel({
    leaf: recent,
    normalCurrentWash: true,
    ancestors: [],
    callbacks: props.callbacks,
    sessionSeat: props.sessionSeat,
    sessionsOverflow: props.sessionsOverflow,
    onToggleOverflow: props.onToggleOverflow,
    drag: props.drag,
    select: props.select,
    now: props.now,
    git: props.git.probe,
    gitMarkers: props.git.markers,
    sessionsForGit: props.sessionsForGit(recent.workspaceId as WorkspaceId),
    expandedKeys: props.expandedKeys,
    menu,
    fileTreeUi: props.fileTreeUi,
  }))

  // The "all" section: repo mode (repo groups + no-git workspaces) or
  // the folder forest (folders, root-level leaves, the ungrouped bucket).
  const allRows: FileTreeNode[] = []
  if (props.state.groupBy === 'repo') {
    if (props.git.probe === null) {
      allRows.push(<div key="repo-status" className={css.searchStatus} role="status">{t('searchNoMatches')}</div>)
    } else {
      const probe = props.git.probe
      const q = props.query.trim().toLowerCase()
      const archivedFilter: ArchivedFilter = props.state.archivedFilter ?? 'default'
      // The archived-only view lists archives, not every registered repo.
      const archivedOnlyIds = archivedFilter === 'only'
        ? new Set(workspaces.items
          .filter(workspace => sessionLeafOf(workspace, sessions, props.state, workspaces.archivedSessionIds, new Map(), t('defaultWorkspaceName'), pinnedSessionIds) !== undefined)
          .map(workspace => workspace.workspaceId))
        : undefined
      const { repos, nogit } = deriveRepoGroups(probe, workspaces.items.filter(workspace =>
        (props.markedWorkspaceIds === undefined || props.markedWorkspaceIds.has(workspace.workspaceId))
        && (archivedOnlyIds === undefined || archivedOnlyIds.has(workspace.workspaceId))))
      const workspaceById = new Map(workspaces.items.map(workspace => [workspace.workspaceId, workspace]))
      const currentSession = currentSessionIdOf(sessions)
      const archivedSessions = new Set(workspaces.archivedSessionIds)
      const sessionTitlesOf = (workspaceId: WorkspaceId): { id: SessionId; title?: string; cwd?: string }[] =>
        (workspaceById.get(workspaceId)?.sessionIds as SessionId[] | undefined)?.flatMap(id => {
          const summary = sessions.byId[id]
          if (summary === undefined) return [{ id } as { id: SessionId; title?: string; cwd?: string }]
          if (!sessionVisible(summary, currentSession, archivedSessions, archivedFilter)) return []
          const cwd = sessionWorkingDirectory(summary)
          return [cwd === undefined
            ? { id, title: summary.displayTitle }
            : { id, title: summary.displayTitle, cwd }]
        }) ?? []
      const visibleRepos = repos
        .map(repo => ({
          ...repo,
          members: repo.workspaceIds.filter(id => {
            const workspace = workspaceById.get(id)
            return workspace !== undefined && repoMatch(workspace, sessionTitlesOf(id), probe, q, t('defaultWorkspaceName'))
          }),
        }))
        .filter(repo => repo.members.length > 0 || repo.name.includes(q))
      for (const repo of visibleRepos) {
        const repoKey = `${REPO_GROUP_KEY_PREFIX}${repo.repoKey}`
        const repoOpen = props.state.groupExpansion[repoKey] === true
        allRows.push(repoGroupRowModel({
          repo,
          probe,
          gitMarkers: props.git.markers,
          workspaceById,
          sessions,
          archivedSessionIds: workspaces.archivedSessionIds,
          pinnedSessionIds,
          state: props.state,
          callbacks: props.callbacks,
          sessionSeat: props.sessionSeat,
          sessionsOverflow: props.sessionsOverflow,
          onToggleOverflow: props.onToggleOverflow,
          drag: props.drag,
          select: props.select,
          now: props.now,
          sessionsForGit: props.sessionsForGit,
          expandedKeys: props.expandedKeys,
          onRefresh: props.git.onRefresh,
          onToggle: () => { actions.setGroupExpanded(repoKey, !repoOpen) },
          t,
          menu,
          fileTreeUi: props.fileTreeUi,
        }))
      }
      if (nogit.length > 0) {
        allRows.push(<div key="git-note" className={css.gitNote}>{t('noGitWorkspaces')}</div>)
        for (const workspaceId of nogit) {
          const leaf = sessionLeafOf(workspaceById.get(workspaceId), sessions, props.state, workspaces.archivedSessionIds, statuses, t('defaultWorkspaceName'), pinnedSessionIds)
          if (leaf === undefined) continue
          allRows.push(leafRowModel({
            leaf,
            ancestors: [],
            callbacks: props.callbacks,
            sessionSeat: props.sessionSeat,
            sessionsOverflow: props.sessionsOverflow,
            onToggleOverflow: props.onToggleOverflow,
            drag: props.drag,
            select: props.select,
            now: props.now,
            git: null,
            gitMarkers: props.git.markers,
            sessionsForGit: [],
            expandedKeys: props.expandedKeys,
            menu,
            fileTreeUi: props.fileTreeUi,
          }))
        }
      }
    }
  } else {
    for (const row of props.topRows) {
      if (row.kind === 'folder') {
        allRows.push(folderRowModel({
          node: row.node,
          parentName: t('moveDestinationTopLevel'),
          callbacks: props.callbacks,
          sessionSeat: props.sessionSeat,
          sessionsOverflow: props.sessionsOverflow,
          onToggleOverflow: props.onToggleOverflow,
          drag: props.drag,
          select: props.select,
          ancestors: [],
          now: props.now,
          git: props.git.probe,
          gitMarkers: props.git.markers,
          sessionsForGit: props.sessionsForGit,
          expandedKeys: props.expandedKeys,
          menu,
          fileTreeUi: props.fileTreeUi,
        }))
      } else {
        allRows.push(leafRowModel({
          leaf: row.leaf,
          ancestors: [],
          callbacks: props.callbacks,
          sessionSeat: props.sessionSeat,
          sessionsOverflow: props.sessionsOverflow,
          onToggleOverflow: props.onToggleOverflow,
          drag: props.drag,
          select: props.select,
          now: props.now,
          git: props.git.probe,
          gitMarkers: props.git.markers,
          sessionsForGit: props.sessionsForGit(row.leaf.workspaceId as WorkspaceId),
          expandedKeys: props.expandedKeys,
          menu,
          fileTreeUi: props.fileTreeUi,
        }))
      }
    }
    const topHint = workspaceAppendHintNode({
      key: 'drop:root',
      active: props.drag.appendWorkspaceFolderId === ROOT_FOLDER_ID,
      label: t('dropWorkspaceTopLevelEnd'),
      depth: 0,
    })
    if (topHint !== null) allRows.push(topHint)
    if (props.ungrouped !== undefined) {
      allRows.push(leafRowModel({
        leaf: props.ungrouped,
        ancestors: [],
        callbacks: props.callbacks,
        sessionSeat: props.sessionSeat,
        sessionsOverflow: props.sessionsOverflow,
        onToggleOverflow: props.onToggleOverflow,
        drag: props.drag,
        select: props.select,
        now: props.now,
        git: null,
        gitMarkers: props.git.markers,
        sessionsForGit: [],
        menu,
        fileTreeUi: props.fileTreeUi,
      }))
    }
  }
  const showAll = props.topRows.length > 0 || props.ungrouped !== undefined || props.state.groupBy === 'repo'
  return (
    <>
      {props.pinnedRows.length > 0 && (
        <section data-workspace-section="pinned" aria-label={t('pinnedWorkspaces')} className={`${css.section} ${css.sectionDivider}`}>
          <div className={css.sectionHeader}>
            <div className={css.sectionHeading}>
              <h3 className={css.sectionTitle} title={t('reorderPinnedWorkspaces')}>{t('pinnedWorkspaces')}</h3>
              <span className={css.sectionCount}>{props.pinnedRows.length}</span>
            </div>
            <Tooltip label={t('collapseAll')} side="bottom" delayMs={500}>
              <button type="button" className={css.iconButton} aria-label={t('collapseAll')} onClick={props.onCollapsePinned}>
                <IconChevronUpOutlineRegular />
              </button>
            </Tooltip>
          </div>
          {props.fileTreeUi.renderFileTree({ treeKey: 'pinned', rows: props.pinnedRows.map(leaf => leafRowModel({
            leaf, normalCurrentWash: true, ancestors: [], callbacks: props.callbacks, sessionSeat: props.sessionSeat,
            sessionsOverflow: props.sessionsOverflow, onToggleOverflow: props.onToggleOverflow,
            drag: props.pinnedDrag, select: props.select, now: props.now, git: props.git.probe,
            gitMarkers: props.git.markers, sessionsForGit: props.sessionsForGit(leaf.workspaceId),
            expandedKeys: props.expandedKeys, menu, fileTreeUi: props.fileTreeUi,
          })) })}
        </section>
      )}
      {props.recents.length > 0 && (
        <section data-workspace-section="recents" className={`${css.section} ${css.sectionDivider}`}>
          <div className={css.sectionHeader}>
            <div className={css.sectionHeading}>
                <h3 className={css.sectionTitle}>{t('recents')}</h3>
                <span className={css.sectionCount}>{props.recents.length}</span>
              </div>
            <div className={css.headerActions}>
            <MarkRecentSpacesRead recents={props.recents} callbacks={props.callbacks} />
            {props.props.openRecents !== undefined && props.recentsTotal > props.recents.length && (
              <ShowAllRecentsButton
                total={props.recentsTotal}
                onOpen={props.props.openRecents}
                t={t}
              />
            )}
            <Tooltip label={t('collapseAll')} side="bottom" delayMs={500}>
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('collapseAll')}
                onClick={props.onCollapseRecents}
              >
                <IconChevronUpOutlineRegular />
              </button>
            </Tooltip>
            </div>
          </div>
          {props.fileTreeUi.renderFileTree({ treeKey: 'recents', rows: recentsRows })}
        </section>
      )}
      {showAll && (
        <section data-workspace-section="all" className={css.section}>
          <div className={css.sectionHeader}>
            <h3 className={css.sectionTitle}>{t('all')}</h3>
            <div className={css.headerActions}>
              <Tooltip label={t('collapseAll')} side="bottom" delayMs={500}>
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={t('collapseAll')}
                  onClick={props.onCollapseAll}
                >
                  <IconChevronUpOutlineRegular />
                </button>
              </Tooltip>
              <Tooltip label={t('newFolder')} side="bottom" delayMs={500}>
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={t('newFolder')}
                  onClick={props.openers.onNewFolder}
                >
                  <IconPlusOutlineRegular />
                </button>
              </Tooltip>
            </div>
          </div>
          {props.fileTreeUi.renderFileTree({ treeKey: 'all', rows: allRows })}
        </section>
      )}
    </>
  )
}
