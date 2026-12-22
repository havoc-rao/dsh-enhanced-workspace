/**
 * Host-side preparation of work-session directories. The directory name is
 * `<root>/<YYYY-MM-DD>/<sessionId>/`; the date and placeholder title are
 * Host-local (the directory lives on the Host account's filesystem), and the
 * canonical path is what the browser registers as a Workspace.
 * @module dsh-enhanced-workspace/host/work-session
 */

import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import {
  isWorkSessionSessionId,
  type WorkSessionPrepareRequest,
  type WorkSessionPrepareValue,
} from '../shared/work-session.ts'

const pad = (value: number): string => String(value).padStart(2, '0')

/**
 * Host-local calendar date of one instant (`YYYY-MM-DD`).
 * @param now - instant to format.
 * @returns local date.
 */
export function workSessionDate(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/**
 * Host-local `HH:mm` placeholder title of one instant.
 * @param now - instant to format.
 * @returns local time.
 */
export function workSessionTitle(now: Date): string {
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`
}

/**
 * Ensure one work-session directory exists and return its canonical path.
 * @param request - work root and pre-generated session id.
 * @param now - Host clock instant (injectable for tests).
 * @returns canonical root, canonical directory, local date, and placeholder title.
 */
export async function prepareWorkSessionDirectory(
  request: WorkSessionPrepareRequest,
  now: Date = new Date(),
): Promise<WorkSessionPrepareValue> {
  if (typeof request.root !== 'string' || request.root.length === 0 || !isAbsolute(request.root)) {
    throw new TypeError('work-session root must be a fully qualified directory path')
  }
  if (typeof request.sessionId !== 'string' || !isWorkSessionSessionId(request.sessionId)) {
    throw new TypeError('work-session sessionId must be one safe path segment')
  }
  const root = resolve(request.root)
  await mkdir(root, { recursive: true })
  const canonicalRoot = await realpath(root)
  const date = workSessionDate(now)
  const title = workSessionTitle(now)
  const target = join(canonicalRoot, date, request.sessionId)
  await mkdir(target, { recursive: true })
  const canonical = await realpath(target)
  // Reject a pre-existing symlink that escapes the canonical root: the
  // directory must stay under the root the browser registered.
  if (canonical !== target || !canonical.startsWith(canonicalRoot + sep)) {
    throw new Error(`work-session directory '${target}' escapes its root '${canonicalRoot}'`)
  }
  return { root: canonicalRoot, path: canonical, date, title }
}
