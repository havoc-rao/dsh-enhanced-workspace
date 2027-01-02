/**
 * Host half of dsh-enhanced-workspace: owns the plugin's durable envelope —
 * the folder tree, expansion state, and recency stamps — as one JSON file
 * under `<dsh-home>/storages/`, served to the browser bundle over the
 * plugin's own Connection RPC channel (`/enhanced-workspace`, endpoints
 * `load` and `save`, loopback authority — matching the desktop app and the
 * local web server, which is also why the client never relied on its own
 * HTTP fetch for this).
 *
 * Why the host stores the tree instead of the client's localStorage:
 * the desktop app binds its webserver to an OS-assigned port per launch
 * (see `apps/electron/config/electron.patch.yml`), and Chromium partitions
 * localStorage by origin — port included — so every restart minted a fresh
 * bucket and the multi-level directory silently vanished. See
 * `src/host/storage.ts` for the validation and file discipline.
 * @module dsh-enhanced-workspace
 */

import { Context } from '@deepseek-ai/cordis'

// The plugin's own view of the core session lifecycle events it consumes.
// Declared here instead of type-importing @deepseek-ai/dsh-session: the
// session package's ambient merges (its own `Context.sessions` store) would
// collide with the api-session-controller's client face elsewhere in the
// bundle's type graph. The real runtime event is emitted by the core session
// store into every root context (the api-session-controller's host half
// consumes the same firehose); this declaration only narrows what the
// tracker reads — id + the audit event shape — and is erased at build.
declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Post-commit append feed of one live session. */
    'session/event'(session: { readonly id: string }, event: { readonly type: string; readonly data: unknown }): void
    /** A session left the store — its open asks are gone with it. */
    'session/disposed'(session: { readonly id: string }): void
  }
}
// Type-only: the published package augments `Context` with the host
// `connection` service (HostConnectionHandle) in rpc-host.d.ts; the import
// keeps that declaration in the type graph and is erased from the bundle.
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import {
  PERSISTENCE_CHANNEL,
  PERSISTENCE_LOAD_ENDPOINT,
  PERSISTENCE_SAVE_ENDPOINT,
  LAYOUT_LOAD_ENDPOINT,
  LAYOUT_SAVE_ENDPOINT,
  LAYOUT_WAIT_ENDPOINT,
} from './shared/persistence.ts'
import { GIT_PROBE_ENDPOINT } from './shared/git.ts'
import { AVAILABILITY_ENDPOINT } from './shared/availability.ts'
import { probeMissingPaths } from './host/availability.ts'
import { FILE_BROWSER_ENDPOINT, type BrowserRequest } from './shared/file-browser.ts'
import { browseWorkspace, workspacePathOf, type BrowserRegistry } from './host/file-browser.ts'
import {
  probeGitIndex,
  serializeGitRepoIndex,
} from './host/git.ts'
import {
  resolveDshHome,
} from './host/storage.ts'
import { LayoutService } from './host/layout-service.ts'
import { ApprovalStatusSource } from './host/approval-status.ts'
import { APPROVAL_PENDING_ENDPOINT } from './shared/approval-status.ts'
import { prepareWorkSessionDirectory } from './host/work-session.ts'
import { WORK_SESSION_ENDPOINT, type WorkSessionPrepareRequest } from './shared/work-session.ts'
import { SESSION_KILL_ENDPOINT, isSessionKillRequest } from './shared/session-kill.ts'
import {
  killWorkspaceSessions,
  SessionKillUnsupportedError,
  type SessionKillHostContext,
} from './host/session-kill.ts'
import {
  PALETTE_USAGE_LOAD_ENDPOINT,
  PALETTE_USAGE_RECORD_ENDPOINT,
  isPaletteUsageId,
} from './shared/palette-usage.ts'
import { createPaletteUsageFile, paletteUsageFilePath } from './host/palette-usage.ts'
import { registerWorkspaceTools } from './host/workspace-tools.ts'

/** Cordis plugin name (the cordis.patch.yml row references the package name). */
export const name = 'dsh-enhanced-workspace'

/** Services required before applying: the Connection transport that mounts RPC channels. */
export const inject = ['connection', 'tools']

/**
 * Plugin body: register the persistence channel for the browser half. Every
 * endpoint returns the Connection `RpcResult` shape: business failures
 * (validation rejection, storage errors) fold into the error branch — the
 * client never sees a thrown transport error for a rejected envelope.
 *
 * Endpoints:
 * - `load` / `save` — the durable envelope (see src/host/storage.ts);
 * - `git/probe` — the git-repo index over a path list (see src/host/git.ts);
 * - `approval/pending` — the open-approval snapshot (see
 *   src/host/approval-status.ts), the loss-free path that keeps the sidebar's
 *   amber waiting dot stable.
 * @param ctx - cordis context (with the injected `connection` service).
 */
function readWorkspaceRoots(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    return (value as { get: () => unknown }).get()
  }
  return value
}

export function apply(ctx: Context, config?: { workspaceRoots?: unknown }): void {
  const connection = ctx.get('connection') as HostConnectionHandle | undefined
  if (connection === undefined) {
    ctx.logger.warn('dsh-enhanced-workspace: no Connection service; durable envelope persistence disabled')
    return
  }
  const layout = new LayoutService()
  const registerTools = (): (() => void) => registerWorkspaceTools(ctx, {
    layout,
    workspaceRoots: () => readWorkspaceRoots(config?.workspaceRoots),
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(registerTools, 'dsh-enhanced-workspace: organizer tools')
  } else {
    registerTools()
  }
  // Workspace usage history is Host-owned and separate from the view-state
  // envelope. One store instance serializes read-modify-write requests.
  const paletteUsage = createPaletteUsageFile(paletteUsageFilePath(resolveDshHome()))
  // Live open-approval ledger: `approval/asked` → `approval/decided` audit
  // events off the session/event firehose. Registered before the channel so
  // the first poll already sees every ask that happened since mount.
  const approvalStatus = new ApprovalStatusSource()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'approval/asked' || event.type === 'approval/decided') {
      approvalStatus.observe(session.id, event)
    }
  })
  ctx.on('session/disposed', (session) => {
    approvalStatus.forget(session.id)
  })
  const remove = connection.rpc.handle(
    PERSISTENCE_CHANNEL,
    async (endpoint, payload) => {
      if (endpoint === PERSISTENCE_LOAD_ENDPOINT) {
        try {
          return { ok: true, value: (await layout.snapshot()).envelope } as const
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: envelope read failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      if (endpoint === PERSISTENCE_SAVE_ENDPOINT) {
        return {
          ok: false,
          error: {
            code: 'internal',
            message: 'dsh-enhanced-workspace: legacy envelope save is disabled; refresh the client to use the revisioned layout protocol',
            details: {},
          },
        } as const
      }
      if (endpoint === LAYOUT_LOAD_ENDPOINT) {
        try {
          return { ok: true, value: await layout.snapshot() } as const
        } catch (error) {
          return {
            ok: false,
            error: { code: 'internal', message: `dsh-enhanced-workspace: layout load failed: ${String(error)}`, details: {} },
          } as const
        }
      }
      if (endpoint === LAYOUT_SAVE_ENDPOINT) {
        const request = payload as { state?: unknown; expectedRevision?: unknown } | null | undefined
        if (typeof request?.expectedRevision !== 'number' || !Number.isInteger(request.expectedRevision) || request.expectedRevision < 0) {
          return {
            ok: false,
            error: { code: 'internal', message: 'dsh-enhanced-workspace: layout/save expects { state, expectedRevision }', details: {} },
          } as const
        }
        try {
          return { ok: true, value: await layout.saveFromClient(request.state, request.expectedRevision) } as const
        } catch (error) {
          return {
            ok: false,
            error: { code: 'internal', message: `dsh-enhanced-workspace: layout save failed: ${String(error)}`, details: {} },
          } as const
        }
      }
      if (endpoint === LAYOUT_WAIT_ENDPOINT) {
        const request = payload as { sinceRevision?: unknown; timeoutMs?: unknown } | null | undefined
        if (typeof request?.sinceRevision !== 'number' || !Number.isInteger(request.sinceRevision) || request.sinceRevision < 0) {
          return {
            ok: false,
            error: { code: 'internal', message: 'dsh-enhanced-workspace: layout/wait expects { sinceRevision, timeoutMs? }', details: {} },
          } as const
        }
        const timeoutMs = typeof request.timeoutMs === 'number' && Number.isFinite(request.timeoutMs)
          ? Math.min(30_000, Math.max(1, Math.floor(request.timeoutMs)))
          : 20_000
        try {
          return { ok: true, value: await layout.wait(request.sinceRevision, timeoutMs) } as const
        } catch (error) {
          return {
            ok: false,
            error: { code: 'internal', message: `dsh-enhanced-workspace: layout wait failed: ${String(error)}`, details: {} },
          } as const
        }
      }
      if (endpoint === GIT_PROBE_ENDPOINT) {
        const paths = (payload as { paths?: unknown } | null | undefined)?.paths
        if (!Array.isArray(paths) || paths.some(item => typeof item !== 'string')) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: 'dsh-enhanced-workspace: git/probe expects { paths: string[] }',
              details: {},
            },
          } as const
        }
        try {
          const index = probeGitIndex(paths as string[])
          return { ok: true, value: serializeGitRepoIndex(index) } as const
        } catch (error) {
          // Probe failures are soft by design: an empty index keeps the
          // browser usable without any git-derived layer.
          ctx.logger.warn('dsh-enhanced-workspace: git probe failed', error)
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: git probe failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      if (endpoint === AVAILABILITY_ENDPOINT) {
        const paths = (payload as { paths?: unknown } | null | undefined)?.paths
        if (!Array.isArray(paths) || paths.some(item => typeof item !== 'string')) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: 'dsh-enhanced-workspace: workspace/availability expects { paths: string[] }',
              details: {},
            },
          } as const
        }
        try {
          return { ok: true, value: await probeMissingPaths(paths as string[]) } as const
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: availability probe failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      if (endpoint === WORK_SESSION_ENDPOINT) {
        const request = payload as Partial<WorkSessionPrepareRequest> | null | undefined
        if (typeof request?.root !== 'string' || typeof request?.sessionId !== 'string') {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: 'dsh-enhanced-workspace: work-session/prepare expects { root, sessionId }',
              details: {},
            },
          } as const
        }
        // The work root must be a registered Workspace path: the endpoint
        // creates directories, so it must not accept an arbitrary absolute
        // path from a connected browser.
        const registry = ctx.get('workspaceRegistry' as never) as unknown as {
          list(): readonly { readonly path?: string; readonly defaultEnvironmentId?: string }[]
          readonly environments?: { mainDirectory?(id: string): string }
        } | undefined
        if (registry === undefined || !registry.list().some(workspace => workspacePathOf(registry, workspace) === request.root)) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: 'dsh-enhanced-workspace: work-session root is not a registered Workspace path',
              details: {},
            },
          } as const
        }
        try {
          return {
            ok: true,
            value: await prepareWorkSessionDirectory({ root: request.root, sessionId: request.sessionId }),
          } as const
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: work-session directory preparation failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      if (endpoint === SESSION_KILL_ENDPOINT) {
        if (!isSessionKillRequest(payload)) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: 'dsh-enhanced-workspace: workspace/kill-sessions expects { sessionIds: string[] }',
              details: {},
            },
          } as const
        }
        try {
          const value = await killWorkspaceSessions(
            ctx as unknown as SessionKillHostContext,
            payload.sessionIds,
          )
          return { ok: true, value } as const
        } catch (error) {
          if (error instanceof SessionKillUnsupportedError) {
            return {
              ok: false,
              error: {
                code: 'internal',
                message: `dsh-enhanced-workspace: ${error.message}`,
                details: { reason: 'unsupported' },
              },
            } as const
          }
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: session termination failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      if (endpoint === FILE_BROWSER_ENDPOINT) {
        try {
          const registry = ctx.get('workspaceRegistry' as never) as unknown as BrowserRegistry | undefined
          return { ok: true, value: await browseWorkspace(registry, payload as BrowserRequest) } as const
        } catch (error) {
          return { ok: false, error: { code: 'internal', message: String(error), details: {} } } as const
        }
      }
      if (endpoint === APPROVAL_PENDING_ENDPOINT) {
        return {
          ok: true,
          value: { asks: approvalStatus.snapshot() },
        } as const
      }
      if (endpoint === PALETTE_USAGE_LOAD_ENDPOINT) {
        try {
          return { ok: true, value: await paletteUsage.load() } as const
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: palette usage load failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      if (endpoint === PALETTE_USAGE_RECORD_ENDPOINT) {
        const id = (payload as { id?: unknown } | null | undefined)?.id
        if (!isPaletteUsageId(id)) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: 'dsh-enhanced-workspace: palette-usage/record expects { id: string }',
              details: {},
            },
          } as const
        }
        try {
          return { ok: true, value: await paletteUsage.record(id) } as const
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'internal',
              message: `dsh-enhanced-workspace: palette usage record failed: ${String(error)}`,
              details: {},
            },
          } as const
        }
      }
      return {
        ok: false,
        error: {
          code: 'internal',
          message: `dsh-enhanced-workspace: unknown endpoint ${JSON.stringify(endpoint)}`,
          details: {},
        },
      } as const
    },
  )
  // The registration is a cordis effect on this context; it disposes itself
  // with the fiber (`remove` exists for eager teardown only).
  void remove
}
