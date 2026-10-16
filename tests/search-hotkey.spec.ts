// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { installSearchHandle } from '../src/client/contract.ts'
import { installWorkspaceSearchHotkey, workspaceSearchHotkeyAction, type WorkspaceSearchHotkeyAction } from '../src/client/search-hotkey.ts'

function provider() {
  const active = new Set<WorkspaceSearchHotkeyAction>()
  const dispose = vi.fn()
  const registerAction = vi.fn((spec: WorkspaceSearchHotkeyAction) => {
    active.add(spec)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      active.delete(spec)
      dispose()
    }
  })
  return { active, dispose, registerAction }
}

// Drain Cordis's asynchronous dependency transitions, not a mocked inject.
async function settle() {
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

describe('workspace search owner hotkey registration', () => {
  it('preserves the action identity and explicit per-platform defaults', () => {
    expect(workspaceSearchHotkeyAction).toMatchObject({
      id: 'focus.workspaceSearch', group: 'input',
      def: { default: 'ctrl+shift+f', mac: 'meta+shift+f' },
      zh: expect.any(String), en: expect.any(String),
    })
  })

  it('checks mounted availability at invocation and never reads a global or queries DOM', () => {
    const event = new KeyboardEvent('keydown')
    const query = vi.spyOn(document, 'querySelector')
    const focus = vi.fn()
    expect(workspaceSearchHotkeyAction.available!()).toBe(false)
    expect(workspaceSearchHotkeyAction.run({ event })).toBe(false)
    const off = installSearchHandle({ focus, input: () => null, setQuery: vi.fn() })
    try {
      expect(workspaceSearchHotkeyAction.available!()).toBe(true)
      expect(workspaceSearchHotkeyAction.run({ event })).toBe(true)
      expect(focus).toHaveBeenCalledOnce()
      expect(workspaceSearchHotkeyAction.run({})).toBe(true)
      expect(focus).toHaveBeenCalledTimes(2)
      expect(event.defaultPrevented).toBe(false) // consumption belongs to hotkey
      expect(query).not.toHaveBeenCalled()
    } finally { off(); query.mockRestore() }
    expect(workspaceSearchHotkeyAction.available!()).toBe(false)
    expect(workspaceSearchHotkeyAction.run({ event })).toBe(false)
    expect(workspaceSearchHotkeyAction.run({})).toBe(false)
    expect(focus).toHaveBeenCalledTimes(2)
  })

  it('handles missing/late provider, replacement, unload, owner HMR and no duplicate listener', async () => {
    const ctx = new Context()
    const listener = vi.spyOn(window, 'addEventListener')
    const first = provider(), second = provider()
    const owner = ctx.plugin(installWorkspaceSearchHotkey)
    try {
      await owner.await()
      expect(first.registerAction).not.toHaveBeenCalled()
      const offFirst = ctx.provide('hotkey', first)
      await settle()
      expect(first.registerAction).toHaveBeenCalledExactlyOnceWith(workspaceSearchHotkeyAction)
      expect(first.active.size).toBe(1)
      offFirst()
      await settle()
      const offReplacement = ctx.provide('hotkey', second)
      await settle()
      expect(first.dispose).toHaveBeenCalledOnce()
      expect(first.active.size).toBe(0)
      expect(second.active.size).toBe(1)
      expect(second.registerAction).toHaveBeenCalledOnce()
      // Owner restart models HMR without restarting a server or terminal.
      await owner.restart()
      await settle()
      expect(second.dispose).toHaveBeenCalledOnce()
      expect(second.registerAction).toHaveBeenCalledTimes(2)
      expect(second.active.size).toBe(1)
      offReplacement()
      await settle()
      expect(second.dispose).toHaveBeenCalledTimes(2)
      expect(second.active.size).toBe(0)
      const offSecond = ctx.provide('hotkey', second)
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
})
