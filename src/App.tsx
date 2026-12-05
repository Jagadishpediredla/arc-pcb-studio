import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { ChatSidebar } from '@arc-ide/components/Chat/ChatSidebar';
import { hydrateBootChatMessages } from '@arc-ide/components/App/state/appStatePersistence';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { useAnyPaneFullscreen } from '@arc-ide/services/fullscreenPaneTracker';
import { isTauriRuntime } from '@arc-ide/services/ipc/tauriClient';
import type { ChatMessage, ControlPanelState } from '@arc-ide/types';
import type { ContentBlock } from '@arc-ide/utils/tokenization';
import { ArcCircuitHeader } from './components/ArcCircuitHeader';
import { ArcCircuitSplashScreen } from './components/ArcCircuitSplashScreen';
import { ArcCircuitHomePage } from './components/ArcCircuitHomePage';
import { StudioCircuitPane } from './components/StudioCircuitPane';

const CHAT_WIDTH_STORAGE_KEY = 'arc-circuit-chat-width';
const DEFAULT_CHAT_WIDTH = 420;
const MIN_CHAT_WIDTH = 320;
const MAX_CHAT_WIDTH_RATIO = 0.62;

const INITIAL_CONTROL_PANEL: ControlPanelState = {
  title: 'ARC Circuit',
  layout: 'canvas',
  widgets: [],
};

const showStudioToast = (msg: string, type?: 'error' | 'warning' | 'success' | 'info') => {
  if (type === 'error') toast.error(msg);
  else if (type === 'warning') toast.warning(msg);
  else if (type === 'info') toast.info(msg);
  else toast.success(msg);
};

function readInitialChatWidth(): number {
  try {
    const raw = localStorage.getItem(CHAT_WIDTH_STORAGE_KEY);
    const parsed = raw ? parseInt(raw, 10) : NaN;
    if (Number.isFinite(parsed) && parsed >= MIN_CHAT_WIDTH && parsed <= 1100) {
      return parsed;
    }
  } catch {
    // Ignore storage issues
  }
  return DEFAULT_CHAT_WIDTH;
}

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [activeScreen, setActiveScreen] = useState<'home' | 'workspace'>('home');
  const [pendingHomeRequest, setPendingHomeRequest] = useState<{ text: string; blocks?: ContentBlock[] } | null>(null);
  const [showChat, setShowChat] = useState(true);
  const [chatWidth, setChatWidth] = useState<number>(readInitialChatWidth);
  const [isResizingChat, setIsResizingChat] = useState(false);

  // Isolated ARC Circuit standalone PICO chat history (never shares arc-ide global chats)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() =>
    hydrateBootChatMessages('spec_pico_arc_circuit_primary', true)
  );
  const [controlPanelConfig, setControlPanelConfig] =
    useState<ControlPanelState>(INITIAL_CONTROL_PANEL);

  const isAnyPaneFullscreen = useAnyPaneFullscreen();
  const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);

  const ecadProject = useEcadStore((s) => s.project);

  // Sync active ECAD project root to global workspace path resolvers so Pico file & ECAD tools always resolve relative paths
  useEffect(() => {
    const root = (ecadProject?.project_root || "").trim().replace(/\\/g, "/");
    (window as any).__arcEcadProjectRoot__ = root;
    (window as any).__arcActiveProjectPath__ = root;
    try {
      if (root) {
        localStorage.setItem("projectPath", root);
        localStorage.setItem("arc-active-project", root);
      }
    } catch {
      // Ignore storage error
    }
  }, [ecadProject?.project_root]);
  const ecadActiveTab = useEcadStore((s) => s.activeTab);
  const ecadSheetIndex = useEcadStore((s) => s.activeSheetIndex);
  const ecadSelectedRef = useEcadStore((s) => s.selectedRef);
  const ecadSelectedNet = useEcadStore((s) => s.selectedNet);
  const ecadErcReport = useEcadStore((s) => s.ercReport);
  const ecadDrcReport = useEcadStore((s) => s.drcReport);

  const ecadContext = useMemo(() => {
    if (!ecadProject) return undefined;
    return {
      projectName: ecadProject.name,
      projectRoot: ecadProject.project_root,
      rootSchPath: ecadProject.root_sch_path,
      pcbPath: ecadProject.pcb_path,
      activeTab: ecadActiveTab,
      activeSheet: ecadProject.sheets[ecadSheetIndex] ?? ecadProject.root_sch_path ?? null,
      selectedRef: ecadSelectedRef,
      selectedNet: ecadSelectedNet,
      ercStatus: ecadErcReport
        ? `${ecadErcReport.passed ? 'PASS' : 'FAIL'} (${ecadErcReport.error_count}E/${ecadErcReport.warning_count}W)`
        : 'not_run',
      drcStatus: ecadDrcReport
        ? `${ecadDrcReport.passed ? 'PASS' : 'FAIL'} (${ecadDrcReport.error_count}E/${ecadDrcReport.warning_count}W)`
        : 'not_run',
    };
  }, [
    ecadProject,
    ecadActiveTab,
    ecadSheetIndex,
    ecadSelectedRef,
    ecadSelectedNet,
    ecadErcReport,
    ecadDrcReport,
  ]);

  const picoUiState = useMemo(
    () => ({
      activeView: 'circuit',
      activeFile: ecadProject?.root_sch_path || ecadProject?.pcb_path || '',
      selectedBoard: '',
      selectedBoardFQBN: '',
      runTarget: 'cloud' as const,
      isTerminalOpen: false,
      selectedWidgetId: null,
      connectedPort: null,
      baudRate: 115200,
      ecadContext,
    }),
    [ecadProject, ecadContext]
  );

  // Lock ARC Circuit standalone preferences: cloud-only voice & hide external KiCad install badge
  useEffect(() => {
    try {
      localStorage.setItem('arc_stt_engine', 'cloud');
      localStorage.setItem('arc_tts_engine', 'cloud');
      localStorage.setItem('arc_voice_engine', 'cloud');
      localStorage.setItem('arc_ecad_kicad_tag_dismissed', '1');
    } catch {
      // Ignore storage error
    }
  }, []);

  // Dispatch queued home prompt + attachments once Workspace + ChatSidebar mount
  useEffect(() => {
    if (activeScreen !== 'workspace' || !pendingHomeRequest) return;
    const req = pendingHomeRequest;
    setPendingHomeRequest(null);
    const timer = window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('remote-chat-request', { detail: { text: req.text, blocks: req.blocks } })
      );
    }, 180);
    return () => window.clearTimeout(timer);
  }, [activeScreen, pendingHomeRequest]);

  // Ensure Ask Arc tagging (`arc-open-chat`) always opens the workspace + left chat panel
  useEffect(() => {
    const handleOpenChat = () => {
      setActiveScreen('workspace');
      setShowChat(true);
    };
    window.addEventListener('arc-open-chat', handleOpenChat);
    return () => window.removeEventListener('arc-open-chat', handleOpenChat);
  }, []);

  const handleSubmitHomePrompt = useCallback((text: string, blocks?: ContentBlock[]) => {
    setShowChat(true);
    setPendingHomeRequest({ text, blocks });
    setActiveScreen('workspace');
  }, []);

  const handleOpenExampleSchematic = useCallback(async (id: string) => {
    try {
      setActiveScreen('workspace');
      await useEcadStore.getState().loadSampleProject(id, { preferredTab: 'schematic' });
      useEcadStore.getState().setActiveTab('schematic');
    } catch (err: any) {
      toast.error(err?.message || `Failed to open ${id} schematic`);
    }
  }, []);

  const handleAutoDesignExample = useCallback(
    async (id: string, hasPrebuiltPcb: boolean) => {
      try {
        setActiveScreen('workspace');
        const proj = await useEcadStore
          .getState()
          .loadSampleProject(id, { preferredTab: hasPrebuiltPcb ? 'pcb_3d' : 'schematic' });
        if (!proj) return;
        if (!hasPrebuiltPcb || !proj.pcb_path) {
          useEcadStore.getState().setActiveTab('pcb_3d');
          void useEcadStore.getState().autoLayoutAndRoutePcb({
            resyncSchematic: true,
            incremental: false,
          });
        }
      } catch (err: any) {
        toast.error(err?.message || `Failed to launch auto-PCB for ${id}`);
      }
    },
    []
  );

  const handleOpenLocalProject = useCallback(async () => {
    if (!isTauriRuntime()) {
      setActiveScreen('workspace');
      return;
    }
    try {
      const selected = await openDialog({
        multiple: false,
        title: 'Open KiCad / ARC Circuit Project',
        filters: [
          {
            name: 'KiCad / ARC Circuit Files',
            extensions: ['kicad_pro', 'kicad_sch', 'kicad_pcb', 'json'],
          },
        ],
      });
      if (typeof selected === 'string' && selected.trim()) {
        setActiveScreen('workspace');
        await useEcadStore.getState().openProject(selected);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed opening local project');
    }
  }, []);

  const handleOpenBlankWorkspace = useCallback(() => {
    setActiveScreen('workspace');
    setShowChat(true);
  }, []);

  // Horizontal splitter drag resize (Left Chat <-> Right Circuit Workspace)
  const handleStartResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragStartRef.current = { x: e.clientX, startWidth: chatWidth };
      setIsResizingChat(true);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!dragStartRef.current) return;
        const delta = moveEvent.clientX - dragStartRef.current.x;
        const maxAllowed = Math.max(
          MIN_CHAT_WIDTH + 80,
          Math.floor(window.innerWidth * MAX_CHAT_WIDTH_RATIO)
        );
        const nextWidth = Math.min(
          maxAllowed,
          Math.max(MIN_CHAT_WIDTH, dragStartRef.current.startWidth + delta)
        );
        setChatWidth(nextWidth);
      };

      const handleMouseUp = () => {
        setIsResizingChat(false);
        dragStartRef.current = null;
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [chatWidth]
  );

  useEffect(() => {
    if (isResizingChat) return;
    try {
      localStorage.setItem(CHAT_WIDTH_STORAGE_KEY, String(chatWidth));
    } catch {
      // Ignore storage error
    }
  }, [chatWidth, isResizingChat]);

  const handleToggleSplit = useCallback(() => {
    const half = Math.round(window.innerWidth * 0.48);
    const compact = DEFAULT_CHAT_WIDTH;
    setChatWidth((prev) => (Math.abs(prev - half) < 36 ? compact : half));
  }, []);

  const handleUpdateFile = useCallback((_path: string, _content: string) => {}, []);
  const handleCreateFile = useCallback(async (_name?: string, _content?: string): Promise<string | undefined> => undefined, []);

  return (
    <div className="arc-circuit-root arc-app-shell flex flex-col h-screen w-screen text-text-primary overflow-hidden select-none">
      <Toaster theme="dark" position="bottom-right" richColors />

      {showSplash && (
        <ArcCircuitSplashScreen
          ready={true}
          onComplete={() => setShowSplash(false)}
        />
      )}

      {/* Custom Frameless Header: aRC CIRCUIT (SpaceX font) + Home button + Windows controls */}
      <ArcCircuitHeader
        showHomeButton={activeScreen === 'workspace'}
        onGoHome={() => setActiveScreen('home')}
      />

      {activeScreen === 'home' ? (
        <ArcCircuitHomePage
          onSubmitPrompt={handleSubmitHomePrompt}
          onOpenExampleSchematic={handleOpenExampleSchematic}
          onAutoDesignExample={handleAutoDesignExample}
          onOpenLocalProject={handleOpenLocalProject}
          onOpenBlankWorkspace={handleOpenBlankWorkspace}
        />
      ) : (
        <main className="flex flex-1 min-h-0 w-full px-2.5 pb-2.5 gap-2 overflow-hidden relative">
          {showChat && (
            <section
              style={{ width: `${chatWidth}px` }}
              className="arc-floating-pane shrink-0 h-full min-w-[300px] flex flex-col rounded-[18px] overflow-hidden border-0 relative"
            >
              <ChatSidebar
                key="pico-chat"
                isActive={true}
                isOpen={showChat}
                width={-1}
                isCentered={true}
                isCommandPanelOpen={true}
                sidebarId="circuit"
                onStartLive={() => {}}
                onUpdateFile={handleUpdateFile}
                onCreateFile={handleCreateFile}
                controlPanelConfig={controlPanelConfig}
                onUpdateControlPanel={setControlPanelConfig}
                history={chatMessages}
                onUpdateHistory={setChatMessages}
                projectId="arc-circuit-standalone"
                specialistAgentId="PICO"
                lockedmodePillar="PICO"
                uiState={picoUiState}
                isResizing={isResizingChat}
                projectPath={ecadProject?.project_root}
                showToast={showStudioToast}
                openedFiles={ecadProject?.sheets || []}
              />
            </section>
          )}

          {/* Resizable Drag Divider (Double-click toggles compact / 50% split) */}
          {showChat && (
            <div
              onMouseDown={handleStartResize}
              onDoubleClick={handleToggleSplit}
              title="Drag to resize"
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              className="group/divider shrink-0 w-[4px] -mx-[2px] cursor-col-resize z-30 flex items-center justify-center relative select-none"
            >
              <div className="absolute inset-y-0 -inset-x-[4px]" />
              <div className="bg-transparent group-hover/divider:bg-white/25 group-active/divider:bg-blue-500/80 transition-all duration-150 w-[2px] h-[32%] min-h-[44px] rounded-full" />
            </div>
          )}

          {/* Right: Single-Surface Borderless Circuit Workspace */}
          <section
            className={`flex-1 min-w-0 h-full flex flex-col relative ${
              isAnyPaneFullscreen ? 'overflow-visible' : 'arc-floating-pane overflow-hidden rounded-[18px]'
            }`}
          >
            <StudioCircuitPane paneId="arc-circuit-main-pane" />
          </section>
        </main>
      )}
    </div>
  );
}
