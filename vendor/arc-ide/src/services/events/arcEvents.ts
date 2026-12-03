export interface ArcEventMap {
  'arc-datasheets-updated': { source?: string; id?: string } | undefined;
  'arc-model-content-ready': { fileId: string; content: string; updatedAt: number };
  'native-file-change': { paths: string[]; type: string };
  'ai-file-edit': { path: string; content: string };
  'port-selected': { port: string };
  'arc-open-tile': { tileId: string; preservePanelState?: boolean };
  'arc-open-terminal': { tab?: string };
  'arc-switch-session': { sessionId: string; projectId?: string; projectPath?: string; source?: string };
  'arc-new-chat': { projectId?: string; projectPath?: string; sessionId?: string; origin?: string; preserveCommandPanel?: boolean } | undefined;
  'arc-open-slash-help': { commands?: any[] };
  'app-open-image-preview': { content?: string; label?: string };
  'app-action-open_file': { path?: string; line?: number; turnFiles?: any; commitId?: string } | string | undefined;
  'app-open-file': { path?: string; line?: number; turnFiles?: any; commitId?: string } | string | undefined;
  'arc-auto-open-command-panel': { path?: string; line?: number; turnFiles?: any; commitId?: string } | string | undefined;
  'app-ui-navigate': string | { view?: string; mode?: string };
  'app-goto-line': { line: number };
  'app-code-navigation': { file: string; line: number };
  'app-open-project': { path: string; sessionId?: string };
  'app-new-project': undefined;
  'app-export-project': undefined;
  'arc-export-project': undefined;
  'app-import-project': { filePath?: string } | undefined;
  'app-open-board-selector': undefined;
  'arc-open-board-selector': undefined;
  'app-open-settings': { category?: string; focusId?: string; openToolPermissions?: boolean } | undefined;
  'app-open-shortcuts': undefined;
  'app-open-cmd-palette': undefined;
  'app-open-quick-open': undefined;
  'arc-sidebar-config-updated': undefined;
  'arc-close-chat': undefined;
  'arc-open-chat': undefined;
  'arc-toggle-chat': undefined;
  'arc-toggle-command-panel': undefined;
  'arc-toggle-chat-sidebar': undefined;
  'arc-toggle-app-header': undefined;
  'arc-toggle-agent-sidebar-pin': undefined;
  'arc-toggle-agent-sidebar': undefined;
  'arc-exit-fullscreen': undefined;
  'arc-toggle-pane-fullscreen': { paneId?: string } | undefined;
  'arc-toggle-dock-drawer': { anchorRect?: { top: number; bottom: number; left: number; right: number }; isFullscreen?: boolean } | undefined;
  'arc-dock-drawer-state': { isOpen: boolean };
  'arc-ui-bridge-mount-tile': { tileId: string; paneId?: string };
  'git-commit-created': unknown;
  'git-repo-initialized': unknown;
  'git-project-ready': unknown;
  'vcs-restore': unknown;
  'mention-to-ai': {
    type: string;
    path: string;
    label: string;
    source: string;
    metadata?: Record<string, unknown>;
  };
  'app-ui-action': { type: string; [key: string]: any } | undefined;
}

export type ArcEventName = keyof ArcEventMap;

export function emitArcEvent<K extends ArcEventName>(
  name: K,
  ...args: undefined extends ArcEventMap[K] ? [detail?: ArcEventMap[K]] : [detail: ArcEventMap[K]]
): void {
  if (typeof window === 'undefined') return;
  const detail = args[0];
  window.dispatchEvent(new CustomEvent(name, detail !== undefined ? { detail } : undefined));
}

export function onArcEvent<K extends ArcEventName>(
  name: K,
  handler: (detail: ArcEventMap[K], rawEvent: CustomEvent<ArcEventMap[K]>) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const listener = (ev: Event) => {
    const customEv = ev as CustomEvent<ArcEventMap[K]>;
    handler(customEv.detail, customEv);
  };

  window.addEventListener(name, listener as EventListener);
  return () => window.removeEventListener(name, listener as EventListener);
}

export function onArcEvents<K extends ArcEventName>(
  names: readonly K[],
  handler: (name: K, detail: ArcEventMap[K]) => void
): () => void {
  const disposers = names.map((name) => onArcEvent(name, (detail) => handler(name, detail)));
  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
