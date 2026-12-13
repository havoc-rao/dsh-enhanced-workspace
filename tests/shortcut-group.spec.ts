import { describe, expect, it, vi } from 'vitest'
import type { Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createShortcutGroupRegistrar, SHORTCUT_GROUP_ID } from '../src/client/shortcut-group.ts'

const t = (key: string): string => `copy:${key}`

/** A core shortcut service stub; `withGroups` models the newer host API. */
function service(withGroups = true) {
  const detach = vi.fn()
  const registerGroup = vi.fn((_group: { id: string; label: () => string }) => detach)
  return { ...(withGroups ? { registerGroup } : {}), detach }
}

describe('plugin shortcut group', () => {
  it('uses the package name as the stable id and a localized heading', () => {
    const shortcuts = service()
    const registrar = createShortcutGroupRegistrar(t)
    expect(SHORTCUT_GROUP_ID).toBe('dsh-enhanced-workspace')
    expect(registrar.id, 'no section before the service mounts').toBeUndefined()
    const release = registrar.attach(shortcuts as unknown as Shortcuts)
    expect(shortcuts.registerGroup!).toHaveBeenCalledOnce()
    const section = shortcuts.registerGroup!.mock.calls[0]![0]
    expect(section.id).toBe('dsh-enhanced-workspace')
    expect(section.label(), 'the heading resolves through the locale seat').toBe('copy:shortcutGroup')
    expect(registrar.id).toBe(SHORTCUT_GROUP_ID)
    release()
    expect(shortcuts.detach).toHaveBeenCalledOnce()
    expect(registrar.id).toBeUndefined()
  })

  it('shares one section between the search and history installers', () => {
    const shortcuts = service()
    const registrar = createShortcutGroupRegistrar(t)
    const releaseSearch = registrar.attach(shortcuts as unknown as Shortcuts)
    const releaseHistory = registrar.attach(shortcuts as unknown as Shortcuts)
    expect(shortcuts.registerGroup!, 'one section per service, not one per installer').toHaveBeenCalledOnce()
    releaseSearch()
    expect(shortcuts.detach, 'the remaining installer keeps the section mounted').not.toHaveBeenCalled()
    expect(registrar.id).toBe(SHORTCUT_GROUP_ID)
    releaseHistory()
    expect(shortcuts.detach).toHaveBeenCalledOnce()
    expect(registrar.id).toBeUndefined()
  })

  it('stays inert on a host without registerGroup', () => {
    const shortcuts = service(false)
    const registrar = createShortcutGroupRegistrar(t)
    const release = registrar.attach(shortcuts as unknown as Shortcuts)
    expect(registrar.id, 'commands fall back to the application section').toBeUndefined()
    expect(() => release()).not.toThrow()
  })

  it('mounts a fresh section on a replaced service and ignores the old release', () => {
    const first = service(), second = service()
    const registrar = createShortcutGroupRegistrar(t)
    const releaseFirst = registrar.attach(first as unknown as Shortcuts)
    const releaseSecond = registrar.attach(second as unknown as Shortcuts)
    expect(first.detach).toHaveBeenCalledOnce()
    expect(second.registerGroup!).toHaveBeenCalledOnce()
    expect(registrar.id).toBe(SHORTCUT_GROUP_ID)
    releaseFirst() // the old service is superseded: must not clear the new section
    expect(second.detach).not.toHaveBeenCalled()
    expect(registrar.id).toBe(SHORTCUT_GROUP_ID)
    releaseSecond()
    expect(second.detach).toHaveBeenCalledOnce()
    expect(registrar.id).toBeUndefined()
  })
})
