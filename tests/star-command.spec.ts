import { describe, expect, it, vi } from 'vitest'
import type { Command } from '@deepseek-ai/dsh-client-ui-command-palette/core'
import { bindSessionStar, registerStarCommand, STAR_COMMAND_ID, STAR_ICON_ID } from '../src/client/command-palette/star.ts'

describe('star command', () => {
  it('registers a dedicated star icon instead of inheriting the workspace icon', () => {
    let command!: Command
    const removeIcon = vi.fn()
    const palette = {
      registerIcon: vi.fn(() => removeIcon),
      registerCommand: (value: Command) => { command = value; return vi.fn() },
      refresh: vi.fn(),
    }
    const off = registerStarCommand(palette)
    expect(palette.registerIcon).toHaveBeenCalledWith(STAR_ICON_ID, expect.any(Function))
    expect(command.describe(undefined).iconId).toBe(STAR_ICON_ID)
    off()
    expect(removeIcon).toHaveBeenCalledTimes(1)
  })

  it('uses the latest browser seat, supports cancellation and releases its registration', () => {
    let command!: Command
    const remove = vi.fn(), refresh = vi.fn(), toggle = vi.fn()
    const dispose = registerStarCommand({ registerCommand: value => { command = value; return remove }, refresh })
    const args = { context: undefined, signal: new AbortController().signal }
    const execute = () => command.target.kind === 'action' ? command.target.execute(args) : undefined
    try {
      expect(command.id).toBe(STAR_COMMAND_ID)
      expect(command.describe(undefined).icon).toBe('★')
      expect(command.describe(undefined).aliases).toContain('star')
      expect(command.describe(undefined).disabledReason).toBeTruthy()
      expect(execute()).toMatchObject({ kind: 'failed' })
      const off = bindSessionStar({ favorite: false, toggle })
      expect(command.describe(undefined).localizedTitles?.en).toBe('Star Current Session')
      expect(execute()).toEqual({ kind: 'completed' })
      expect(toggle).toHaveBeenCalledTimes(1)
      const offNext = bindSessionStar({ favorite: true, toggle })
      off()
      expect(command.describe(undefined).localizedTitles?.en).toBe('Unstar Current Session')
      const abort = new AbortController(); abort.abort()
      if (command.target.kind === 'action') expect(command.target.execute({ ...args, signal: abort.signal })).toEqual({ kind: 'cancelled' })
      expect(toggle).toHaveBeenCalledTimes(1)
      offNext()
      expect(command.describe(undefined).disabledReason).toBeTruthy()
      expect(refresh).toHaveBeenCalled()
    } finally { dispose() }
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
