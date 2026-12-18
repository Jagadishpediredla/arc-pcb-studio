import React, { Component, ErrorInfo, ReactNode } from 'react';
import { telemetryClient } from '../services/telemetry/telemetryClient';
import { redactSecrets } from '../utils/security';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class RootErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[RootErrorBoundary] Caught React error:', error, errorInfo);
    telemetryClient.trackError('ui_error', error?.message || 'RootErrorBoundary failure', {
      boundary: 'RootErrorBoundary',
      stack: (error?.stack || '').slice(0, 300),
    });
    // Never trap the user in an infinite crash loop on restart/reload:
    // reset active tile/view back to safe Source tab, and clear problematic ECAD session on repeated crashes.
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('arc-active-tile', 'source');
        localStorage.setItem('arc-last-view', 'source');
        localStorage.setItem('arc-app-mode', 'editor');
        const now = Date.now();
        const prevTs = Number(localStorage.getItem('arc_crash_loop_ts') || '0');
        const prevCount = Number(localStorage.getItem('arc_crash_loop_count') || '0');
        const nextCount = now - prevTs < 15000 ? prevCount + 1 : 1;
        localStorage.setItem('arc_crash_loop_ts', String(now));
        localStorage.setItem('arc_crash_loop_count', String(nextCount));
        if (nextCount >= 2) {
          localStorage.removeItem('arc:ecad_last_project_v1');
          localStorage.removeItem('arc:ecad_workspace_sessions_v1');
        }
      }
    } catch {
      // Ignore storage errors
    }
    this.setState({ error, errorInfo });
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  public render() {
    if (this.state.hasError) {
      const sanitizedMessage = redactSecrets(this.state.error?.message || 'Unknown render error');
      const sanitizedStack = redactSecrets(this.state.error?.stack || '');

      return (
        <div className="h-screen w-screen bg-[#08090e] text-white flex flex-col items-center justify-center p-6 select-none font-sans">
          <div className="max-w-lg w-full bg-[#161B24] rounded-2xl p-6 shadow-2xl border-0 flex flex-col gap-4">
            <div className="flex items-center gap-3 text-rose-400">
              <span className="material-symbols-outlined text-3xl">warning</span>
              <div>
                <h2 className="text-lg font-bold">Workspace View Interrupted</h2>
                <p className="text-xs text-text-secondary">An unexpected UI render error occurred.</p>
              </div>
            </div>

            <div className="bg-[#08090e] p-3 rounded-lg border border-white/5 font-sans text-[11px] text-rose-300/80 overflow-auto max-h-40">
              {sanitizedMessage}
              {sanitizedStack && (
                <div className="mt-2 text-white/40 text-[10px] whitespace-pre-wrap">
                  {sanitizedStack}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 mt-2">
              <button
                onClick={this.handleReset}
                className="px-4 py-2 text-xs rounded-lg border border-white/10 hover:bg-white/5 transition-colors text-text-secondary hover:text-white"
              >
                Attempt Recovery
              </button>
              <button
                onClick={this.handleReload}
                className="px-4 py-2 text-xs rounded-lg bg-primary hover:bg-primary/90 text-white font-medium transition-colors shadow-glow"
              >
                Reload IDE
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
