// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { ShortcutCatalogEntry, ShortcutCommand, Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'
import { installSearchHandle } from '../src/client/contract.ts'
import {
  createShortcutCatalogSource,
  installWorkspaceSearchHotkey,
  workspaceSearchCommand,
  workspaceSearchShortcutEntry,
  WORKSPACE_SEARCH_COMMAND_ID,
  type WorkspaceSearchTranslate,
} from '../src/client/search-hotkey.ts'
import { createShortcutGroupRegistrar, type GroupedShortcutCommand } from '../src/client/shortcut-group.ts'

const t: WorkspaceSearchTranslate = key => `copy:${key}`

/** One catalog row fixture; `keys` are the effective presentation. */
function row(keys: readonly string[], id: ShortcutCatalogEntry['id'] = WORKSPACE_SEARCH_COMMAND_ID): ShortcutCatalogEntry {
  return {
    id: id as ShortcutCatalogEntry['id'], label: 'copy:shortcutFocusWorkspaceSearch', aliases: [],
    keys, aria: keys.length > 0 ? 'Control+Shift+F' : undefined, binding: null,
    modified: false, conflicts: [], issue: null,
  }
}

/** The only core `Shortcuts` members this feature registers through. */
function provider(withGroups = false) {
  const active = new Set<ShortcutCommand>()
  const dispose = vi.fn()
  const register = vi.fn((command: ShortcutCommand) => {
    active.add(command)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      active.delete(command)
      dispose()
    }
  })
  return {
    active,
    dispose,
    register,
    ...(withGroups
      ? { registerGroup: vi.fn((_group: { id: string; label: () => string }) => () => {}) }
      : {}),
    // The hint reads the same service's catalog; this spec keeps it empty.
    catalog: {
      getSnapshot: (): readonly ShortcutCatalogEntry[] => [],
      subscribe: () => () => {},
    },
  }
}

// Drain Cordis's asynchronous dependency transitions, not a mocked inject.
async function settle() {
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

describe('workspace search core shortcut registration', () => {
  it('keeps the historical id, aliases and the unbound default', () => {
    const command = workspaceSearchCommand(t)
    expect(command).toMatchObject({
      id: WORKSPACE_SEARCH_COMMAND_ID,
      aliases: ['workspace search'],
      defaults: {},
      regions: ['page', 'editable', 'terminal'],
      modals: [],
    })
    expect(command.id).toBe('focus.workspaceSearch')
    expect(command.label()).toBe('copy:shortcutFocusWorkspaceSearch')
  })

  it('resolves mounted availability at invocation and never reads a global or queries DOM', () => {
    const command = workspaceSearchCommand(t)
    const context = { region: 'page', modal: null, target: null } as const
    const query = vi.spyOn(document, 'querySelector')
    const focus = vi.fn()
    expect(command.resolve(context)).toEqual({ status: 'blocked', reason: 'copy:shortcutWorkspaceSearchUnavailable' })
    const off = installSearchHandle({ focus, input: () => null, setQuery: vi.fn() })
    try {
      const resolution = command.resolve(context)
      expect(resolution.status).toBe('handled')
      if (resolution.status !== 'handled') throw new Error('expected a handled resolution')
      resolution.run()
      expect(focus).toHaveBeenCalledOnce()
      expect(query).not.toHaveBeenCalled()
    } finally { off(); query.mockRestore() }
    expect(command.resolve(context).status).toBe('blocked')
    expect(focus).toHaveBeenCalledOnce()
  })

  it('waits for the core service, re-registers on replacement, and disposes on owner HMR/unload', async () => {
    const ctx = new Context()
    const listener = vi.spyOn(window, 'addEventListener')
    const first = provider(true), second = provider(true)
    const catalog = createShortcutCatalogSource()
    const group = createShortcutGroupRegistrar(t)
    const owner = ctx.plugin(scope => { installWorkspaceSearchHotkey(scope, t, catalog, group) })
    try {
      await owner.await()
      expect(first.register).not.toHaveBeenCalled()
      expect(catalog.getSnapshot()).toEqual([])
      const offFirst = ctx.provide('shortcuts', first as unknown as Shortcuts)
      await settle()
      expect(first.registerGroup!).toHaveBeenCalledOnce()
      expect(first.registerGroup!.mock.calls[0]![0].label(), 'the section heading uses the locale seat').toBe('copy:shortcutGroup')
      expect(first.registerGroup!.mock.calls[0]![0].id).toBe('dsh-enhanced-workspace')
      expect(first.register).toHaveBeenCalledOnce()
      expect([...first.active][0]).toMatchObject({
        id: WORKSPACE_SEARCH_COMMAND_ID, group: 'dsh-enhanced-workspace',
        defaults: {}, regions: ['page', 'editable', 'terminal'],
      })
      offFirst()
      await settle()
      expect(first.dispose).toHaveBeenCalledOnce()
      expect(first.active.size).toBe(0)
      const offReplacement = ctx.provide('shortcuts', second as unknown as Shortcuts)
      await settle()
      expect(second.active.size).toBe(1)
      expect(second.register).toHaveBeenCalledOnce()
      // Owner restart models HMR without restarting a server or terminal.
      await owner.restart()
      await settle()
      expect(second.dispose).toHaveBeenCalledOnce()
      expect(second.register).toHaveBeenCalledTimes(2)
      expect(second.active.size).toBe(1)
      offReplacement()
      await settle()
      expect(second.dispose).toHaveBeenCalledTimes(2)
      expect(second.active.size).toBe(0)
      const offSecond = ctx.provide('shortcuts', second as unknown as Shortcuts)
      await settle()
      expect(second.active.size).toBe(1)
      await owner.dispose()
      expect(second.dispose).toHaveBeenCalledTimes(3)
      expect(second.active.size).toBe(0)
      offSecond()
      expect(listener).not.toHaveBeenCalled()
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
      listener.mockRestore()
    }
  })

  it('publishes the live catalog to the hint source and releases it on owner unload', async () => {
    const ctx = new Context()
    const catalog = createShortcutCatalogSource()
    const rows = [row(['⇧', '⌘', 'F'])]
    const group = createShortcutGroupRegistrar(t)
    const registered: GroupedShortcutCommand[] = []
    const owner = ctx.plugin(scope => { installWorkspaceSearchHotkey(scope, t, catalog, group) })
    try {
      ctx.provide('shortcuts', {
        register: (command: GroupedShortcutCommand) => { registered.push(command); return () => {} },
        catalog: { getSnapshot: () => rows, subscribe: () => () => {} },
      } as unknown as Shortcuts)
      await settle()
      expect(registered[0]?.group, 'a host without registerGroup keeps the command ungrouped').toBeUndefined()
      expect(workspaceSearchShortcutEntry(catalog.getSnapshot())).toMatchObject({ keys: ['⇧', '⌘', 'F'] })
      await owner.dispose()
      expect(catalog.getSnapshot(), 'unload clears the hint').toEqual([])
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})

describe('workspace search shortcut hint source', () => {
  it('reads the search command row; an unbound command keeps empty keys', () => {
    expect(workspaceSearchShortcutEntry([])).toBeUndefined()
    expect(workspaceSearchShortcutEntry([row([], WORKSPACE_SEARCH_COMMAND_ID)])).toMatchObject({ keys: [] })
    expect(workspaceSearchShortcutEntry([row(['⇧', '+', '⌘', '+', 'F'])])).toMatchObject({
      id: WORKSPACE_SEARCH_COMMAND_ID, keys: ['⇧', '+', '⌘', '+', 'F'],
    })
    expect(workspaceSearchShortcutEntry([row(['K'], 'terminal.new' as ShortcutCatalogEntry['id'])])).toBeUndefined()
  })

  it('stays empty before attach and notifies subscribers on attach, catalog edits and detach', () => {
    const source = createShortcutCatalogSource()
    const listener = vi.fn()
    const off = source.subscribe(listener)
    try {
      expect(source.getSnapshot()).toEqual([])
      let rows: readonly ShortcutCatalogEntry[] = [row(['⇧', '+', '⌘', '+', 'F'])]
      const catalogListeners = new Set<() => void>()
      const detach = source.attach({
        getSnapshot: () => rows,
        subscribe: (notify) => {
          catalogListeners.add(notify)
          return () => { catalogListeners.delete(notify) }
        },
      })
      expect(listener, 'attach wakes the mounted hint').toHaveBeenCalledOnce()
      expect(source.getSnapshot()).toEqual(rows)
      rows = [row(['⌃', '+', '⇧', '+', 'F'])]
      for (const notify of catalogListeners) notify()
      expect(listener, 'a binding edit re-reads the live catalog').toHaveBeenCalledTimes(2)
      expect(source.getSnapshot()).toEqual(rows)
      detach()
      expect(listener, 'detach clears the hint').toHaveBeenCalledTimes(3)
      expect(source.getSnapshot()).toEqual([])
      expect(catalogListeners.size, 'the catalog subscription is released').toBe(0)
    } finally { off() }
  })

  it('the latest attach wins and an older detach cannot clear it', () => {
    const source = createShortcutCatalogSource()
    const older = source.attach({ getSnapshot: () => [row(['A'])], subscribe: () => () => {} })
    const newer = source.attach({ getSnapshot: () => [row(['B'])], subscribe: () => () => {} })
    older()
    expect(source.getSnapshot()).toEqual([row(['B'])])
    newer()
    expect(source.getSnapshot()).toEqual([])
  })
})
