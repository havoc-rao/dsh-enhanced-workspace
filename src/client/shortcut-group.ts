/**
 * The plugin-owned shortcut reference section (DSH `ctx.shortcuts.registerGroup`).
 *
 * The running DSH may be older than the group API: `registerGroup` and the
 * command `group` field are not in the published `0.3.0-alpha.1` type package
 * this repo builds against. The registrar therefore detects the API at runtime,
 * registers one section per shortcut-service instance, and exposes the group id
 * only while that section is mounted — commands then stamp it, and a host
 * without the API simply keeps them in the application section.
 * @module dsh-enhanced-workspace/client/shortcut-group
 */

import type { ShortcutCommand, Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { EnhancedWorkspaceKey } from './locales.ts'

/** Stable, plugin-qualified section id — the package name. */
export const SHORTCUT_GROUP_ID = 'dsh-enhanced-workspace' as ShortcutGroupId

/** Compile-time brand of the newer DSH group API (published types predate it). */
export type ShortcutGroupId = string & { readonly __dshShortcutGroupId?: never }

/** The group contribution shape the newer host accepts. */
export interface ShortcutGroup {
  readonly id: ShortcutGroupId
  readonly label: () => string
}

/** The one newer service member this plugin uses. */
export interface ShortcutGroupRegistry {
  registerGroup(group: ShortcutGroup): () => void
}

/** A command that may name the registered section (older registries ignore it). */
export interface GroupedShortcutCommand extends ShortcutCommand {
  readonly group?: ShortcutGroupId
}

/** Translate one of this plugin's copy keys (the owner's locale-bound `t` seat). */
export type ShortcutGroupTranslate = (key: EnhancedWorkspaceKey) => string

/** Page-level owner of the plugin's shortcut section. */
export interface ShortcutGroupRegistrar {
  /**
   * The group id commands should stamp right now, or undefined while the host
   * has no group API or the section is not mounted.
   */
  readonly id: ShortcutGroupId | undefined
  /**
   * Mount the section on one shortcut service. Called from a `ctx.effect`; the
   * registration is shared by every caller on the same service.
   * @param shortcuts - the live core shortcut service.
   * @returns release; the last release unregisters the section.
   */
  attach(shortcuts: Shortcuts): () => void
}

/**
 * Create the registrar shared by the plugin's command installers.
 * @param t - the owner's locale-bound translate function (section heading).
 * @returns the registrar; one per plugin activation.
 */
export function createShortcutGroupRegistrar(t: ShortcutGroupTranslate): ShortcutGroupRegistrar {
  let service: Shortcuts | undefined
  let detach: (() => void) | undefined
  let refs = 0
  return {
    get id() { return detach === undefined ? undefined : SHORTCUT_GROUP_ID },
    attach: (shortcuts) => {
      if (service !== shortcuts) {
        // A replaced service owns a fresh registry: release the old section
        // and mount the new one before any command re-registers on it.
        detach?.()
        detach = undefined
        service = shortcuts
        refs = 0
        const registry = shortcuts as Shortcuts & Partial<ShortcutGroupRegistry>
        if (typeof registry.registerGroup === 'function') {
          detach = registry.registerGroup({
            id: SHORTCUT_GROUP_ID,
            label: () => t('shortcutGroup'),
          })
        }
      }
      refs += 1
      let released = false
      return () => {
        if (released) return
        released = true
        // A release from a superseded service must not touch the new section.
        if (service !== shortcuts) return
        refs -= 1
        if (refs > 0) return
        detach?.()
        detach = undefined
        service = undefined
      }
    },
  }
}
