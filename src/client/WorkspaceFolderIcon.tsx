import { createContext, useContext, type ReactNode } from 'react'
import { IconFolderCloseRegular, IconFolderOpenRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { EnhancedWorkspaceIconBadgeOwnerProps } from './contract.ts'
import css from './Browser.module.css'

/** The browser owns the slot renderer; row adapters share it without coupling
 * transport identity to either the local tree or the fileTreeUi framework. */
export const WorkspaceIconBadgeContext = createContext<
  ((owner: EnhancedWorkspaceIconBadgeOwnerProps) => ReactNode) | undefined
>(undefined)

/** Folder geometry stays unchanged; only registered workspaces offer a badge. */
export function WorkspaceFolderIcon({ workspaceId, path, expanded }: {
  workspaceId?: WorkspaceId | undefined
  path?: string | undefined
  expanded: boolean
}): ReactNode {
  const renderBadge = useContext(WorkspaceIconBadgeContext)
  return (
    <span className={css.workspaceFolderIcon}>
      {expanded ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
      {workspaceId !== undefined && path !== undefined && renderBadge !== undefined && (
        <span className={css.workspaceIconBadge}>
          {renderBadge({ workspaceId, path, expanded, size: 10 })}
        </span>
      )}
    </span>
  )
}
