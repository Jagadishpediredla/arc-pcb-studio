import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { ChatSidebar } from '@arc-ide/components/Chat/ChatSidebar';
import { hydrateBootChatMessages } from '@arc-ide/components/App/state/appStatePersistence';
import { PaneContainer } from '@arc-ide/components/Editor/PaneContainer';
import { EcadWorkspace } from '@arc-ide/components/ecad/EcadWorkspace';
import CircuitWorkspace from '@arc-ide/components/CircuitRenderer/CircuitWorkspace';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { useAnyPaneFullscreen } from '@arc-ide/services/fullscreenPaneTracker';
import { isTauriRuntime, tauriInvoke } from '@arc-ide/services/ipc/tauriClient';
import type { ChatMessage, ControlPanelState, TileId } from '@arc-ide/types';
import { ArcCircuitHeader } from './components/ArcCircuitHeader';
import { ArcCircuitSplashScreen } from './components/ArcCircuitSplashScreen';

const CHAT_WIDTH_STORAGE_KEY = 'arc-circuit-chat-width';
const DEFAULT_CHAT_WIDTH = 440;
const MIN_CHAT_WIDTH = 320;
const MAX_CHAT_WIDTH_RATIO = 0.62;

const DEFAULT_CIRCUIT_CONTENT = JSON.stringify({ cmps: [], nets: [] }, null, 2);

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
  const [showChat, setShowChat] = useState(true);
  const [chatWidth, setChatWidth] = useState<number>(readInitialChatWidth);
  const [isResizingChat, setIsResizingChat] = useState(false);

  // Direct arc-ide PICO chat history with persistent session remembering
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() =>
    hydrateBootChatMessages('spec_pico_primary', true)
  );
  const [controlPanelConfig, setControlPanelConfig] =
    useState<ControlPanelState>(INITIAL_CONTROL_PANEL);
  const [circuitContent, setCircuitContent] = useState<string>(DEFAULT_CIRCUIT_CONTENT);

  // Right-side Command Panel (PaneContainer) tiles — Circuit (ECAD/PCB 3D) & Control (Circuit Lab)
  const [paneTiles, setPaneTiles] = useState<TileId[]>(['circuit', 'control']);
  const [activeTile, setActiveTile] = useState<TileId>('circuit');

  const isAnyPaneFullscreen = useAnyPaneFullscreen();
  const dragStartRef = useRef<{ x: number; startWidth: number } | null>(null);

  const ecadProject = useEcadStore((s) => s.project);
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

  // Auto-load default industrial_plc_hub workspace project on startup if none is open
  useEffect(() => {
    let active = true;
    const st = useEcadStore.getState();
    if (!st.project && isTauriRuntime()) {
      void (async () => {
        try {
          const homeDir = await tauriInvoke<string>('get_home_dir');
          const sep = homeDir.includes('\\') ? '\\' : '/';
          const copiedPro = `${homeDir}${sep}.arc${sep}pcb-studio-projects${sep}industrial_plc_hub${sep}industrial_plc_hub.kicad_pro`;
          const exists = await tauriInvoke<boolean>('file_exists', { path: copiedPro });
          if (!active || useEcadStore.getState().project) return;
          if (exists) {
            await useEcadStore.getState().openProject(copiedPro, { preferredTab: 'pcb_3d' });
          } else {
            await useEcadStore.getState().loadSampleProject('industrial_plc_hub');
          }
        } catch (err) {
          console.warn('[ARC Circuit] Default industrial_plc_hub auto-load skipped:', err);
        }
      })();
    }
    return () => {
      active = false;
    };
  }, []);

  // Ensure Ask Arc tagging (`arc-open-chat`) always opens the left chat panel
  useEffect(() => {
    const handleOpenChat = () => setShowChat(true);
    window.addEventListener('arc-open-chat', handleOpenChat);
    return () => window.removeEventListener('arc-open-chat', handleOpenChat);
  }, []);

  // Horizontal splitter drag resize (Left Chat <-> Right Command Panel)
  const handleStartResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragStartRef.current = { x: e.clientX, startWidth: chatWidth };
      setIsResizingChat(true);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (!dragStartRef.current) return;
        const delta = moveEvent.clientX - dragStartRef.current.x;
        const maxAllowed = Math.max(MIN_CHAT_WIDTH + 80, Math.floor(window.innerWidth * MAX_CHAT_WIDTH_RATIO));
        const nextWidth = Math.min(maxAllowed, Math.max(MIN_CHAT_WIDTH, dragStartRef.current.startWidth + delta));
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
    if (!isResizingChat) {
      try {
        localStorage.setItem(CHAT_WIDTH_STORAGE_KEY, String(Math.round(chatWidth)));
      } catch {
        // Ignore storage error
      }
    }
  }, [chatWidth, isResizingChat]);

  const handleToggleSplit = useCallback(() => {
    const half = Math.floor(window.innerWidth * 0.5);
    const forty = Math.floor(window.innerWidth * 0.38);
    setChatWidth((prev) => (Math.abs(prev - forty) < 40 ? half : forty));
  }, []);

  const handleUpdateFile = useCallback((filePath: string, content: string) => {
    if (!isTauriRuntime() || !filePath) return;
    void tauriInvoke('write_file', { path: filePath, content }).catch((err) => {
      console.warn('[ARC Circuit] Failed updating file from chat:', err);
    });
  }, []);

  const handleCreateFile = useCallback(async (name?: string, content?: string) => {
    if (!isTauriRuntime() || !name) return undefined;
    try {
      await tauriInvoke('write_file', { path: name, content: content ?? '' });
      return name;
    } catch {
      return undefined;
    }
  }, []);

  const handleSetActiveTile = useCallback((_paneId: string, tileId: TileId) => {
    setActiveTile(tileId);
  }, []);

  const handleCloseTile = useCallback((_paneId: string, tileId: TileId) => {
    setPaneTiles((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((t) => t !== tileId);
      setActiveTile((curr) => (curr === tileId ? next[0] : curr));
      return next;
    });
  }, []);

  const handleAddTile = useCallback((_paneId: string, tileId: TileId) => {
    if (tileId !== 'circuit' && tileId !== 'control') {
      setActiveTile('circuit');
      return;
    }
    setPaneTiles((prev) => (prev.includes(tileId) ? prev : [...prev, tileId]));
    setActiveTile(tileId);
  }, []);

  const renderTileContent = useCallback(
    (tileId: TileId) => {
      if (tileId === 'control') {
        return (
          <CircuitWorkspace
            content={circuitContent}
            onUpdate={setCircuitContent}
            projectPath={ecadProject?.project_root}
          />
        );
      }
      return <EcadWorkspace isActive={activeTile === 'circuit'} />;
    },
    [activeTile, circuitContent, ecadProject?.project_root]
  );

  return (
    <div className="flex flex-col h-screen w-screen bg-bg-app text-text-primary overflow-hidden select-none">
      <Toaster theme="dark" position="bottom-right" richColors />

      {showSplash && (
        <ArcCircuitSplashScreen
          ready={true}
          onComplete={() => setShowSplash(false)}
        />
      )}

      {/* Custom Frameless Header: aRC CIRCUIT (SpaceX font) left + 3 Windows controls right */}
      <ArcCircuitHeader />

      {/* Main Agent Workspace: Left Direct ChatSidebar + Resizable Divider + Right Direct Command Panel */}
      <main className="flex flex-1 min-h-0 w-full px-2 pb-2 gap-1 overflow-hidden relative">
        {/* LEFT: Direct arc-ide ChatSidebar (includes session remembering, Ask Arc chips, & Fullscreen Floating Chat) */}
        {showChat && (
          <section
            style={{ width: `${chatWidth}px` }}
            className="shrink-0 h-full min-w-[300px] flex flex-col rounded-2xl overflow-hidden bg-bg-panel shadow-panel relative"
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
              projectId="global"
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

        {/* CENTER: Resizable Drag Divider (Double-click toggles 38% / 50% split) */}
        {showChat && (
          <div
            onMouseDown={handleStartResize}
            onDoubleClick={handleToggleSplit}
            title="Drag to resize | Double-click to toggle split"
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            className="group/divider shrink-0 w-[5px] cursor-col-resize z-30 flex items-center justify-center relative select-none"
          >
            <div className="absolute inset-y-0 -inset-x-[4px]" />
            <div className="bg-transparent group-hover/divider:bg-primary/60 group-active/divider:bg-primary transition-all duration-150 w-[2px] h-[36%] min-h-[48px] rounded-[2px]" />
          </div>
        )}

        {/* RIGHT: Direct arc-ide PaneContainer Command Panel (Inner tabs, Snip Region, Fullscreen + Bottom Floating Chat) */}
        <section
          className={`flex-1 min-w-0 h-full flex flex-col relative ${
            isAnyPaneFullscreen ? 'overflow-visible' : 'overflow-hidden rounded-2xl'
          }`}
        >
          <PaneContainer
            paneId="arc-circuit-main-pane"
            tiles={paneTiles}
            activeTile={activeTile}
            onSetActiveTile={handleSetActiveTile}
            onCloseTile={handleCloseTile}
            onAddTile={handleAddTile}
            renderTileContent={renderTileContent}
            canClose={paneTiles.length > 1}
            hasWorkspaceDock={false}
          />
        </section>
      </main>
    </div>
  );
}
