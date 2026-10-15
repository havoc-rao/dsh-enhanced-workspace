import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PaletteService } from '@deepseek-ai/dsh-client-ui-command-palette/core'
import { actionIcons, registerActionIcons } from '../src/client/command-palette/action-icons.tsx'

describe('workspace action icons', () => {
  it('registers distinct accessible-decorative line icons and releases them once', () => {
    const off = vi.fn()
    const registerIcon = vi.fn(() => off)
    const icons = registerActionIcons({ registerIcon } as unknown as PaletteService)
    expect(registerIcon).toHaveBeenCalledTimes(5)
    for (const name of Object.keys(actionIcons) as (keyof typeof actionIcons)[]) {
      expect(icons.id(name, 'reference')).toBe(actionIcons[name])
    }
    const markup = registerIcon.mock.calls.map(call => {
      const [, Icon] = call as unknown as [string, (props: { size?: number; className?: string }) => import('react').ReactNode]
      return renderToStaticMarkup(Icon({ size: 20, className: 'test-icon' }))
    })
    expect(new Set(markup).size).toBe(5)
    for (const svg of markup) {
      expect(svg).toContain('width="20"')
      expect(svg).toContain('aria-hidden="true"')
      expect(svg).toContain('stroke="currentColor"')
      expect(svg).toContain('class="test-icon"')
    }
    icons.dispose(); icons.dispose()
    expect(off).toHaveBeenCalledTimes(5)
  })
  it('uses built-in semantic icons on older palettes', () => {
    const icons = registerActionIcons({} as PaletteService)
    expect(icons.id('recent', 'open')).toBe('open')
    expect(icons.id('pathReference', 'reference')).toBe('reference')
    icons.dispose()
  })
  it('rolls back icons if registration fails partway', () => {
    const off = vi.fn()
    const registerIcon = vi.fn().mockReturnValueOnce(off).mockImplementationOnce(() => { throw new Error('duplicate') })
    expect(() => registerActionIcons({ registerIcon } as unknown as PaletteService)).toThrow('duplicate')
    expect(off).toHaveBeenCalledOnce()
  })
})
