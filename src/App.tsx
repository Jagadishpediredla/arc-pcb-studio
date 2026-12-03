import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { ChatSidebar } from '@arc-ide/components/Chat/ChatSidebar';
import { hydrateBootChatMessages } from '@arc-ide/components/App/state/appStatePersistence';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { useAnyPaneFullscreen } from '@arc-ide/services/fullscreenPaneTracker';
import { isTauriRuntime, tauriInvoke } from '@arc-ide/services/ipc/tauriClient';
import type { ChatMessage, ControlPanelState } from '@arc-ide/types';
import { ArcCircuitHeader } from './components/ArcCircuitHeader';
import { ArcCircuitSplashScreen } from './components/ArcCircuitSplashScreen';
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
  const handleCreateFile = useCallback((_path: string, _content: string) => {}, []);

  return (
    <div className="arc-circuit-root flex flex-col h-screen w-screen bg-[#12151D] text-text-primary overflow-hidden select-none">
      <Toaster theme="dark" position="bottom-right" richColors />

      {showSplash && (
        <ArcCircuitSplashScreen
          ready={true}
          onComplete={() => setShowSplash(false)}
        />
      )}

      {/* Custom Frameless Header: aRC CIRCUIT (SpaceX font) left + 3 Windows controls right */}
      <ArcCircuitHeader />

      {/* Main Agent Workspace: Left Pico Chat + Resizable Divider + Right Borderless Circuit Workspace */}
      <main className="flex flex-1 min-h-0 w-full px-2.5 pb-2.5 gap-2 overflow-hidden relative">
        {showChat && (
          <section
            style={{ width: `${chatWidth}px` }}
            className="shrink-0 h-full min-w-[300px] flex flex-col rounded-[14px] overflow-hidden bg-[#161B24] shadow-[0_8px_24px_rgba(0,0,0,0.45)] border-0 relative"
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

        {/* Right: Single-Surface Borderless Circuit Workspace (No redundant tab bar, Fullscreen button integrated) */}
        <section
          className={`flex-1 min-w-0 h-full flex flex-col relative ${
            isAnyPaneFullscreen ? 'overflow-visible' : 'overflow-hidden rounded-[14px]'
          }`}
        >
          <StudioCircuitPane paneId="arc-circuit-main-pane" />
        </section>
      </main>
    </div>
  );
}
