/**
 * Client-side forced termination of the sessions blocking a workspace
 * relocation: call the plugin's Host endpoint, validate the outcome, and
 * surface the remaining sessions (or an unsupported Host) as typed errors the
 * browser can localize.
 * @module dsh-enhanced-workspace/client/session-kill
 */

import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { PERSISTENCE_CHANNEL } from '../shared/persistence.ts'
import {
  SESSION_KILL_ENDPOINT,
  isSessionKillValue,
  type SessionKillRemaining,
} from '../shared/session-kill.ts'

/** The connected Host half predates the forced session termination endpoint. */
export class SessionKillUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionKillUnavailableError'
  }
}

/** At least one session stayed live or active after the termination request. */
export class SessionKillError extends Error {
  constructor(readonly remaining: readonly SessionKillRemaining[]) {
    super(`could not terminate ${remaining.length} session(s): ${remaining.map(item => item.sessionId).join(', ')}`)
    this.name = 'SessionKillError'
  }
}

/**
 * Create the browser's termination action over the plugin Connection channel.
 * @param getConnection - resolves the live Connection handle at call time.
 * @returns action taking the session ids from the Host's relocation refusal.
 */
export function createSessionKiller(
  getConnection: () => ConnectionHandle | undefined,
): (sessionIds: readonly string[]) => Promise<void> {
  return async (sessionIds) => {
    if (sessionIds.length === 0) return
    const connection = getConnection()
    if (connection === undefined) throw new Error('Connection unavailable during session termination')
    const result = await connection.rpc.call(PERSISTENCE_CHANNEL, SESSION_KILL_ENDPOINT, {
      sessionIds: [...sessionIds],
    })
    if (!result.ok) {
      const reason = (result.error.details as { reason?: unknown } | null | undefined)?.reason
      if (reason === 'unsupported' || /unknown endpoint/i.test(result.error.message)) {
        throw new SessionKillUnavailableError(result.error.message)
      }
      throw new Error(result.error.message)
    }
    if (!isSessionKillValue(result.value)) {
      throw new TypeError('Invalid session termination reply')
    }
    if (result.value.remaining.length > 0) {
      throw new SessionKillError(result.value.remaining)
    }
  }
}
