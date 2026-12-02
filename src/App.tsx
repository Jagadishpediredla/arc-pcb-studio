import React, { useEffect, useState } from 'react';
import { Cpu, Layers, MessageSquare, Cloud, LogIn, LogOut } from 'lucide-react';
import { Toaster } from 'sonner';
import { EcadWorkspace } from '@arc-ide/components/ecad/EcadWorkspace';
import CircuitWorkspace from '@arc-ide/components/CircuitRenderer/CircuitWorkspace';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { isTauriRuntime, tauriInvoke } from '@arc-ide/services/ipc/tauriClient';
import { firebaseAuthService, type AuthUserProfile } from '@arc-ide/services/firebase/authService';
import { serverConfig } from './standaloneServerConfig';
import { PicoChatPanel } from './components/PicoChatPanel';

type StudioMode = 'ecad' | 'circuit';

const DEFAULT_CIRCUIT_CONTENT = JSON.stringify(
  {
    cmps: [],
    nets: [],
  },
  null,
  2
);

export default function App() {
  const [mode, setMode] = useState<StudioMode>('ecad');
  const [showPico, setShowPico] = useState(true);
  const [circuitContent, setCircuitContent] = useState<string>(DEFAULT_CIRCUIT_CONTENT);
  const [cloudHealthy, setCloudHealthy] = useState<boolean | null>(null);
  const [userProfile, setUserProfile] = useState<AuthUserProfile | null>(() =>
    firebaseAuthService.getProfile()
  );
  const project = useEcadStore((s) => s.project);

  useEffect(() => {
    let active = true;
    const baseUrl = serverConfig.getActiveBaseUrl();
    fetch(`${baseUrl}/health`, { method: 'GET' })
      .then((r) => {
        if (active) setCloudHealthy(r.ok);
      })
      .catch(() => {
        if (active) setCloudHealthy(false);
      });

    const onAuthEvent = (e: Event) => {
      const detail = (e as CustomEvent<AuthUserProfile | null>).detail ?? null;
      setUserProfile(detail);
    };
    window.addEventListener('arc-auth-state-changed', onAuthEvent);
    // Auto-load copied industrial_plc_hub workspace project when no project is open yet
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
          console.warn('[ARC PCB Studio] Default industrial_plc_hub auto-load skipped:', err);
        }
      })();
    }
    return () => {
      active = false;
      window.removeEventListener('arc-auth-state-changed', onAuthEvent);
    };
  }, []);

  return (
    <div className="flex flex-col h-screen w-screen bg-[#12151D] text-[#F8FAFC] overflow-hidden">
      <Toaster theme="dark" position="bottom-right" richColors />
      <header className="flex items-center justify-between px-4 py-2 bg-[#161B24] border-b border-[#1E2634] shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-[#38BDF8]" />
            <span className="text-[14px] font-semibold tracking-tight">ARC PCB Studio</span>
          </div>
          <div className="flex items-center gap-1 bg-[#12151D] p-1 rounded-[10px]">
            <button
              onClick={() => setMode('ecad')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-[8px] text-[12px] font-medium transition-colors ${
                mode === 'ecad' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              ECAD / PCB 3D
            </button>
            <button
              onClick={() => setMode('circuit')}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-[8px] text-[12px] font-medium transition-colors ${
                mode === 'circuit' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              Circuit Lab
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div
            title={`ARC Cloud Run: ${serverConfig.getActiveBaseUrl()}`}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-[#12151D] text-[11px] font-medium text-[#CBD5E1]"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                cloudHealthy === true
                  ? 'bg-[#10B981]'
                  : cloudHealthy === false
                  ? 'bg-[#EF4444]'
                  : 'bg-[#F59E0B]'
              }`}
            />
            <Cloud className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>{cloudHealthy === true ? 'Cloud Run Live' : 'Cloud Run'}</span>
          </div>

          {userProfile ? (
            <button
              onClick={() => void firebaseAuthService.signOut()}
              title={`Signed in as ${userProfile.email || userProfile.displayName} (click to sign out)`}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] bg-[#1E2430] hover:bg-[#262E3D] text-[12px] text-[#E2E8F0] transition-colors"
            >
              <span className="max-w-[140px] truncate">{userProfile.email || userProfile.displayName}</span>
              <LogOut className="w-3.5 h-3.5 text-[#94A3B8]" />
            </button>
          ) : (
            <button
              onClick={() => void firebaseAuthService.signInWithGoogle()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] bg-[#1E2430] hover:bg-[#262E3D] text-[12px] font-medium text-[#E2E8F0] transition-colors"
            >
              <LogIn className="w-3.5 h-3.5 text-[#38BDF8]" />
              Sign In
            </button>
          )}

          <button
            onClick={() => setShowPico((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-[12px] font-medium transition-colors ${
              showPico ? 'bg-[#2563EB] text-white' : 'bg-[#1E2430] text-[#CBD5E1]'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Pico Agent
          </button>
        </div>
      </header>

      <main className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex-1 min-w-0 h-full overflow-hidden">
          {mode === 'ecad' ? (
            <EcadWorkspace isActive />
          ) : (
            <CircuitWorkspace
              content={circuitContent}
              onUpdate={setCircuitContent}
              projectPath={project?.project_root}
            />
          )}
        </div>
        {showPico && (
          <aside className="w-[380px] shrink-0 h-full overflow-hidden">
            <PicoChatPanel />
          </aside>
        )}
      </main>
    </div>
  );
}
