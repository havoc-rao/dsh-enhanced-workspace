/**
 * Filesystem safety for the organizer tools: allowlisted roots, no-overwrite
 * target checks, same-device renames, and explicit rollback of only the
 * directories this process created.
 *
 * @module dsh-enhanced-workspace/host/workspace-fs
 */

import { lstat, mkdir, realpath, rename, rmdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveDshHome } from './storage.ts'
import { WorkspaceToolError } from './tool-errors.ts'

function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

/** Resolve configured roots to canonical existing directories. */
export async function resolveWorkspaceRoots(raw: unknown): Promise<string[]> {
  const values = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
  const roots: string[] = []
  for (const value of values) {
    const expanded = expandHome(value)
    if (!isAbsolute(expanded)) throw new WorkspaceToolError('WORKSPACE_ROOTS_NOT_CONFIGURED', `workspace root must be absolute: ${value}`)
    try {
      const canonical = await realpath(expanded)
      const info = await stat(canonical)
      if (!info.isDirectory()) throw new WorkspaceToolError('PATH_NOT_ALLOWED', `workspace root is not a directory: ${value}`)
      if (canonical === resolve(sep)) {
        throw new WorkspaceToolError('PATH_NOT_ALLOWED', 'the filesystem root cannot be a workspaceRoots entry')
      }
      roots.push(canonical)
    } catch (error) {
      if (error instanceof WorkspaceToolError) throw error
      throw new WorkspaceToolError('WORKSPACE_ROOTS_NOT_CONFIGURED', `workspace root does not exist: ${value}`)
    }
  }
  if (roots.length === 0) {
    throw new WorkspaceToolError('WORKSPACE_ROOTS_NOT_CONFIGURED', 'no workspaceRoots are configured; real workspace writes are disabled')
  }
  return roots
}

/** Lexical containment (both paths are expected to be canonical/absolute). */
export function isInside(parent: string, child: string, allowEqual = false): boolean {
  const rel = relative(parent, child)
  if (rel === '') return allowEqual
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function assertHardDeny(path: string): void {
  const dshHome = resolveDshHome()
  if (path === dshHome || isInside(dshHome, path)) {
    throw new WorkspaceToolError('PATH_NOT_ALLOWED', `refusing to write inside the DSH home: ${path}`)
  }
  const segments = path.split(/[\\/]+/).filter(Boolean)
  if (segments.includes('.dsh') || segments.includes('.git')) {
    throw new WorkspaceToolError('PATH_NOT_ALLOWED', `refusing to write inside .dsh/.git metadata: ${path}`)
  }
  if (path === resolve(sep) || path === resolve('/')) {
    throw new WorkspaceToolError('PATH_NOT_ALLOWED', 'refusing to use the filesystem root')
  }
}

/** Validate an existing directory against the allowlist and hard denies. */
export async function allowedExistingDirectory(path: string, roots: readonly string[], allowEqualRoot = false): Promise<string> {
  if (!isAbsolute(path)) throw new WorkspaceToolError('PATH_NOT_ALLOWED', `path must be absolute: ${path}`)
  let canonical: string
  try {
    canonical = await realpath(path)
  } catch {
    throw new WorkspaceToolError('SOURCE_NOT_FOUND', `directory does not exist: ${path}`)
  }
  assertHardDeny(canonical)
  const allowed = roots.some(root => isInside(root, canonical, allowEqualRoot))
  if (!allowed) throw new WorkspaceToolError('PATH_NOT_ALLOWED', `path is outside workspaceRoots: ${canonical}`)
  const info = await stat(canonical)
  if (!info.isDirectory()) throw new WorkspaceToolError('SOURCE_NOT_DIRECTORY', `path is not a directory: ${canonical}`)
  return canonical
}

/** Validate a single path segment for a new directory name. */
export function assertSingleSegment(value: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() === '') {
    throw new WorkspaceToolError('INVALID_NAME', 'directoryName must be a non-empty single path segment')
  }
  if (value === '.' || value === '..' || /[\\/]/.test(value) || /[\u0000-\u001f]/.test(value)) {
    throw new WorkspaceToolError('INVALID_NAME', `directoryName must be one safe path segment: ${JSON.stringify(value)}`)
  }
  return value
}

/** Validate a relative target path below a workspace main directory. */
export function safeRelativeTarget(value: string): string[] {
  if (value === '') throw new WorkspaceToolError('INVALID_TARGET', 'target must not be empty')
  if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) {
    throw new WorkspaceToolError('INVALID_TARGET', `target must be relative: ${value}`)
  }
  const segments = value.split(/[\\/]+/)
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || /[\u0000-\u001f]/.test(segment))) {
    throw new WorkspaceToolError('INVALID_TARGET', `target contains an unsafe path segment: ${value}`)
  }
  if (segments.some(segment => segment === '.git' || segment === '.dsh')) {
    throw new WorkspaceToolError('PATH_NOT_ALLOWED', `target may not enter .git/.dsh metadata: ${value}`)
  }
  return segments
}

/** Whether a path exists (lstat, so a broken symlink counts as existing). */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Validate a new leaf target under an existing canonical parent. */
export async function newTargetPath(
  parentDirectory: string,
  directoryName: string,
  roots: readonly string[],
): Promise<string> {
  const canonicalParent = await allowedExistingDirectory(parentDirectory, roots, true)
  const leaf = assertSingleSegment(directoryName)
  const target = join(canonicalParent, leaf)
  assertHardDeny(target)
  if (!isInside(canonicalParent, target)) throw new WorkspaceToolError('PATH_NOT_ALLOWED', 'target escapes its parent')
  if (await pathExists(target)) throw new WorkspaceToolError('TARGET_EXISTS', `target already exists: ${target}`)
  return target
}

/** Create a leaf directory exclusively (non-recursive). */
export async function createExclusiveDirectory(path: string): Promise<void> {
  try {
    await mkdir(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new WorkspaceToolError('TARGET_EXISTS', `target already exists: ${path}`)
    }
    throw error
  }
  const canonical = await realpath(path)
  if (canonical !== path) {
    await rmdir(path).catch(() => undefined)
    throw new WorkspaceToolError('PATH_NOT_ALLOWED', `created path resolved elsewhere: ${path}`)
  }
}

/** Remove an empty directory; non-empty directories are never deleted. */
export async function removeEmptyDirectory(path: string): Promise<boolean> {
  try {
    await rmdir(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    return false
  }
}

/** Rename one directory, refusing cross-device moves. */
export async function renameDirectory(source: string, target: string): Promise<void> {
  try {
    await rename(source, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
      throw new WorkspaceToolError('CROSS_DEVICE_MOVE', `source and target are on different filesystems: ${source} -> ${target}`)
    }
    throw error
  }
}

/** Same device check using the nearest existing paths. */
export async function assertSameDevice(source: string, targetParent: string): Promise<void> {
  const sourceInfo = await stat(source)
  const targetInfo = await stat(targetParent)
  if (sourceInfo.dev !== targetInfo.dev) {
    throw new WorkspaceToolError('CROSS_DEVICE_MOVE', `source and target are on different filesystems: ${source} -> ${targetParent}`)
  }
}

/** Ensure a source directory is not a symlink. */
export async function assertNotSymlink(path: string): Promise<void> {
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new WorkspaceToolError('SOURCE_IS_SYMLINK', `source must not be a symlink: ${path}`)
  if (!info.isDirectory()) throw new WorkspaceToolError('SOURCE_NOT_DIRECTORY', `source is not a directory: ${path}`)
}

/** Ensure all intermediate directories of a relative target exist (record newly created ones). */
export async function ensureTargetParents(root: string, segments: readonly string[]): Promise<{ target: string; created: string[] }> {
  const created: string[] = []
  let cursor = root
  try {
    for (const segment of segments.slice(0, -1)) {
      cursor = join(cursor, segment)
      if (await pathExists(cursor)) {
        const info = await lstat(cursor)
        if (!info.isDirectory() || info.isSymbolicLink()) {
          throw new WorkspaceToolError('TARGET_EXISTS', `target parent is not a plain directory: ${cursor}`)
        }
        continue
      }
      await mkdir(cursor)
      created.push(cursor)
    }
  } catch (error) {
    for (const directory of [...created].reverse()) await removeEmptyDirectory(directory)
    throw error
  }
  return { target: join(cursor, segments[segments.length - 1]!), created }
}

/** Lexical cwd containment against a canonical source directory. */
export function cwdInside(cwd: string | undefined, source: string): boolean {
  if (cwd === undefined || cwd === '') return false
  return isInside(source, resolve(cwd), true)
}

/** Check whether `.git` is a file at the source root (linked worktree). */
export async function hasLinkedWorktreeFile(source: string): Promise<boolean> {
  try {
    const info = await lstat(join(source, '.git'))
    return info.isFile()
  } catch {
    return false
  }
}

/** Parent directory of a canonical target. */
export function parentOf(path: string): string {
  return dirname(path)
}

/**
 * Canonicalize a path whose tail may not exist: resolve the deepest existing
 * ancestor and re-append the missing segments. Used to compare session cwds
 * that point into a directory tree that was already removed or is not yet
 * created.
 */
export async function canonicalizePotentialPath(path: string): Promise<string> {
  let current = resolve(path)
  const tail: string[] = []
  while (true) {
    try {
      const canonical = await realpath(current)
      return join(canonical, ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      tail.push(basename(current))
      current = parent
    }
  }
}
