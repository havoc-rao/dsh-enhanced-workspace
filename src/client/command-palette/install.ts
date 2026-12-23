import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
import type { Context } from '@deepseek-ai/cordis';
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type { PaletteService } from '@deepseek-ai/dsh-client-ui-command-palette/core';
import { registerWorkspaceProvider, workspaceCommandMetadata, type WorkspaceAdapter, type WorkspaceCopy } from './provider.ts';

import { registerFileBrowser } from './install-file-browser.tsx';
import { createPaletteSession } from './create-session.ts';
import { installStarPalette } from './star.ts';
import { revealPaletteSession } from './navigation.ts';
import type { CreationObservation } from './creation-observation.ts';
import { createWorkspaceUsage } from './usage.ts';

const NS = 'enhancedWorkspacePalette' as const;
const zh: WorkspaceCopy = {
  commandTitle: workspaceCommandMetadata.zh.title, category: workspaceCommandMetadata.zh.category, pickerTitle: '选择工作区新建会话',
  placeholder: '搜索工作区名称或路径…', emptyText: '尚无工作区', noResultsText: '没有匹配的工作区',
  unavailable: '工作区列表尚未就绪', missing: '该工作区已不存在', disconnected: '连接已断开', defaultName: '默认工作区',
  recentSection: '最近使用', resultsSection: '工作区结果',
};
const en: WorkspaceCopy = {
  commandTitle: workspaceCommandMetadata.en.title, category: workspaceCommandMetadata.en.category, pickerTitle: 'Choose a Workspace for a New Session',
  placeholder: 'Search workspace names or paths…', emptyText: 'No workspaces yet', noResultsText: 'No matching workspaces',
  unavailable: 'Workspace catalogue is not ready', missing: 'This workspace no longer exists', disconnected: 'Connection is disconnected', defaultName: 'Default Workspace',
  recentSection: 'Recently Used', resultsSection: 'Workspace Results',
};
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { enhancedWorkspacePalette: keyof WorkspaceCopy }
}

/** Call from enhanced-workspace apply(ctx); no required top-level palette injection. */
export default function installWorkspacePalette(ctx: Context): void {
  installStarPalette(ctx);
  ctx.inject(['commandPalette'], paletteCtx => {
    paletteCtx.effect(() => paletteCtx.locale.register(NS, { zh, en }));
    const t = paletteCtx.locale.bind(NS);
    const copy = (): WorkspaceCopy => ({
      commandTitle: t('commandTitle'), category: t('category'), pickerTitle: t('pickerTitle'),
      placeholder: t('placeholder'), emptyText: t('emptyText'), noResultsText: t('noResultsText'),
      unavailable: t('unavailable'), missing: t('missing'), disconnected: t('disconnected'), defaultName: t('defaultName'),
      recentSection: t('recentSection'), resultsSection: t('resultsSection'),
    });
    // Linked plugins can resolve different Cordis type identities. Read the
    // service by its public structural contract, not ambient Context merging.
    const palette = paletteCtx.get('commandPalette') as PaletteService;
    const connection = paletteCtx.get('connection') as unknown as ConnectionHandle;
    const lifecycle = palette as unknown as {
      subscribe?: (listener: () => void) => () => void;
      getSnapshot?: () => { isOpen: boolean };
    };
    const usage = createWorkspaceUsage({
      getConnection: () => paletteCtx.get('connection') as unknown as ConnectionHandle | undefined,
      isDeferred: () => lifecycle.getSnapshot?.().isOpen === true,
    });
    paletteCtx.effect(() => {
      void usage.load();
      return () => usage.dispose();
    });
    if (typeof lifecycle.subscribe === 'function') {
      paletteCtx.effect(() => lifecycle.subscribe!(() => {
        if (lifecycle.getSnapshot?.().isOpen !== true) usage.commit();
      }));
    }
    // Optional structural contract: no newer runtime import required by old Hosts.
    type Id = Awaited<ReturnType<typeof paletteCtx.sessions.create>>;
    const sessions = paletteCtx.sessions as typeof paletteCtx.sessions & {
      observeCreation?: () => Promise<CreationObservation<Id> | undefined>;
    };
    const adapter: WorkspaceAdapter = {
      getSnapshot: () => {
        const snapshot = paletteCtx.workspaces.list.getSnapshot();
        return { ...snapshot, items: snapshot.items.map(record => ({
          ...record, displayTitle: workspaceDisplayTitle(record.title, t('defaultName')),
        })) };
      },
      isConnected: () => connection.state.getSnapshot() === 'connected',
      getCurrentSessionId: () => Object.values(paletteCtx.sessions.list.getSnapshot().byId)
        .find(row => (row.retainedBy.mainView ?? 0) > 0)?.id,
      subscribe: listener => {
        const offWorkspaces = paletteCtx.workspaces.list.subscribe(listener);
        const offSessions = paletteCtx.sessions.list.subscribe(listener);
        const offConnection = connection.state.subscribe(listener);
        return () => {
          try { offWorkspaces(); } finally { try { offSessions(); } finally { offConnection(); } }
        };
      },
      openRecentSession: async (workspaceId, signal) => {
        if (signal.aborted) return;
        const validate = () => {
          if (!adapter.isConnected()) throw new Error(copy().disconnected);
          const latest = adapter.getSnapshot();
          if (latest.phase !== 'ready') throw new Error(copy().unavailable);
          const workspace = latest.items.find(row => row.workspaceId === workspaceId);
          if (!workspace) throw new Error(copy().missing);
          return workspace;
        };
        validate();
        // A loading catalogue is not proof that the workspace has no sessions.
        if (sessions.list.getSnapshot().phase !== 'ready') await sessions.refresh();
        if (signal.aborted) return;
        const workspace = validate();
        const catalogue = sessions.list.getSnapshot();
        if (catalogue.phase !== 'ready') throw new Error(copy().unavailable);
        const members = new Set<string>(workspace.sessionIds);
        const recent = catalogue.ids.map(id => catalogue.byId[id])
          .filter(row => row && members.has(row.id) && row.origin !== 'subagent')
          .sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (recent) {
          paletteCtx.uiWorkspace.openSession(recent.id);
          revealPaletteSession(workspaceId, recent.id);
        } else await adapter.createNewSession(workspaceId, signal);
      },
      // Explicit create never reuses a blank session (unlike openWorkspace/startSession).
      createNewSession: (workspaceId, signal) => createPaletteSession({
        create: () => paletteCtx.sessions.create({ workspaceId: workspaceId as WorkspaceId }),
        workspaceId,
        ...(typeof sessions.observeCreation === 'function'
          ? { observeCreation: () => sessions.observeCreation!() } : {}),
        validateNavigation: () => {
          if (!adapter.isConnected()) throw new Error(copy().disconnected);
          const latest = adapter.getSnapshot();
          if (latest.phase !== 'ready') throw new Error(copy().unavailable);
          if (!latest.items.some(row => row.workspaceId === workspaceId)) throw new Error(copy().missing);
        },
        open: sessionId => paletteCtx.uiWorkspace.openSession(sessionId),
      }, signal),
    };
    paletteCtx.effect(() => typeof palette.registerPanel === 'function'
      ? registerFileBrowser(paletteCtx, palette, adapter, usage)
      : registerWorkspaceProvider(palette, adapter, copy, usage));
    paletteCtx.effect(() => paletteCtx.locale.subscribe(() => palette.refresh()));
  });
}
