/**
 * Workspace search on the DSH core shortcut registry (`ctx.shortcuts`,
 * package `@deepseek-ai/dsh-client-shortcuts/client`). Desktop intercepts
 * physical keys natively and the Web adapter reads DOM keydown, but both feed
 * the same registry — the action no longer depends on the third-party
 * `dsh-hotkey` plugin. The in-field keycap hint reads the same registry's
 * catalog, so it disappears naturally while the command is unbound.
 * @module dsh-enhanced-workspace/client/search-hotkey
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { searchHandle } from './contract.ts'
import type { EnhancedWorkspaceKey } from './locales.ts'
import type { GroupedShortcutCommand, ShortcutGroupId, ShortcutGroupRegistrar } from './shortcut-group.ts'

/** The historical command id, kept as the action's product identity in the reference. */
export const WORKSPACE_SEARCH_COMMAND_ID = 'focus.workspaceSearch' as ShortcutCommandId

/** Translate one of this plugin's copy keys (the owner's locale-bound `t` seat). */
export type WorkspaceSearchTranslate = (key: EnhancedWorkspaceKey) => string

/** The observable core catalog shape the hint consumes (an ObservableSnapshot). */
export interface ShortcutCatalogObservable {
  getSnapshot(): readonly ShortcutCatalogEntry[]
  subscribe(listener: () => void): () => void
}

/**
 * Late-bound view of the core shortcut catalog. The browser region is
 * registered before the `shortcuts` service may exist, so the inject face
 * hands the component this stable source: it resolves to the live catalog
 * once `ctx.inject(['shortcuts'])` attaches it and re-notifies subscribers on
 * service replacement, while an absent service reads as an empty catalog
 * (no hint).
 */
export interface ShortcutCatalogSource extends ShortcutCatalogObservable {
  /**
   * Bind one live catalog; the latest attach wins.
   * @param catalog - the core registry's catalog snapshot.
   * @returns detach; detaching a superseded catalog is a no-op.
   */
  attach(catalog: ShortcutCatalogObservable): () => void
}

/** Stable empty value while no core service is mounted (no hint). */
const NO_SHORTCUTS: readonly ShortcutCatalogEntry[] = Object.freeze([])

/**
 * Create the late-bound catalog source shared by the inject face and the
 * command installer.
 * @returns the source; one instance per plugin activation.
 */
export function createShortcutCatalogSource(): ShortcutCatalogSource {
  let catalog: ShortcutCatalogObservable | undefined
  let detachCatalog: (() => void) | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of [...listeners]) listener() }
  return {
    getSnapshot: () => catalog?.getSnapshot() ?? NO_SHORTCUTS,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    attach: next => {
      detachCatalog?.()
      catalog = next
      detachCatalog = next.subscribe(notify)
      notify()
      return () => {
        if (catalog !== next) return
        detachCatalog?.()
        detachCatalog = undefined
        catalog = undefined
        notify()
      }
    },
  }
}

/**
 * The catalog row for `focus.workspaceSearch`, or undefined when the core
 * service is absent / the command is not registered. An unbound command still
 * has a row, with an empty `keys` array — callers draw a hint only when
 * `keys.length > 0`.
 * @param entries - the core catalog snapshot.
 * @returns the row carrying the effective `keys` / `aria` presentation.
 */
export function workspaceSearchShortcutEntry(
  entries: readonly ShortcutCatalogEntry[],
): ShortcutCatalogEntry | undefined {
  return entries.find(entry => entry.id === WORKSPACE_SEARCH_COMMAND_ID)
}

/**
 * The workspace-search command contributed to the core registry.
 *
 * `defaults` stays empty: the action was unbound before the migration and
 * remains unbound until the user assigns a key in the core shortcuts
 * reference. Availability lives in `resolve`, the core's only gate — the old
 * `available()` boolean and `run() === false` result were the same condition
 * (the browser region is not mounted), now a localized `blocked` reason.
 * Business and mounted-state decisions stay with the search owner; the
 * registry only matches keys and runs a handled resolution.
 * @param t - the owner's locale-bound translate function.
 * @param group - the plugin's shortcut-reference section, when the host has one.
 * @returns the command spec handed to `ctx.shortcuts.register`.
 */
export function workspaceSearchCommand(
  t: WorkspaceSearchTranslate,
  group?: ShortcutGroupId,
): GroupedShortcutCommand {
  return {
    id: WORKSPACE_SEARCH_COMMAND_ID,
    ...(group === undefined ? {} : { group }),
    label: () => t('shortcutFocusWorkspaceSearch'),
    aliases: ['workspace search'],
    // Unbound before the migration; users assign a key in the core reference.
    defaults: {},
    // The old action fired from anywhere, including the terminal.
    regions: ['page', 'editable', 'terminal'],
    modals: [],
    resolve: () => searchHandle.available
      ? { status: 'handled', run: () => { searchHandle.focus() } }
      : { status: 'blocked', reason: t('shortcutWorkspaceSearchUnavailable') },
  }
}

/**
 * Register the command and publish its catalog once the core shortcut service
 * is live.
 *
 * `shortcuts` is a core client service; injecting waits for it and keeps this
 * fiber inert — not broken — on a host that does not provide it, while a
 * replaced service re-registers and re-attaches the catalog. The owner-local
 * handle is read lazily, so a fold/unfold or HMR remount keeps working. Do
 * not add a parallel key listener: without the service the existing
 * rail/input search gestures remain available and unrelated shortcuts stay
 * untouched.
 * @param ctx - client root context.
 * @param t - the owner's locale-bound translate function.
 * @param catalog - the late-bound catalog source the browser hint reads.
 * @param group - the plugin's shortcut-reference section.
 */
export function installWorkspaceSearchHotkey(
  ctx: Context,
  t: WorkspaceSearchTranslate,
  catalog: ShortcutCatalogSource,
  group: ShortcutGroupRegistrar,
): void {
  ctx.inject(['shortcuts'], scope => {
    scope.effect(
      () => group.attach(scope.shortcuts),
      'dsh-enhanced-workspace: shortcut group',
    )
    scope.effect(
      () => catalog.attach(scope.shortcuts.catalog),
      'dsh-enhanced-workspace: shortcut catalog',
    )
    scope.effect(
      () => scope.shortcuts.register(workspaceSearchCommand(t, group.id)),
      'dsh-enhanced-workspace: workspace search command',
    )
  })
}
