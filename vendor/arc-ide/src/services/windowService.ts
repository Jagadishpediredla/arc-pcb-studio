/**
 * WindowService - Multi-Window Management & Native Windows OS Integration
 * 
 * Provides:
 * - Standalone floating windows for Serial Monitor, Plotter, and AI Sidecars
 * - Windows Taskbar compilation / upload progress states (Green / Red / Indeterminate / None)
 * - Windows Taskbar unfocused attention alerts (Flash taskbar icon on completion/failure)
 * - Windows System Tray tooltip & main window title synchronization
 * - Windows Explorer file association (.ino, .pde, .arcproj) startup path consumption
 */

import { invoke } from '@tauri-apps/api/core';

export type TaskbarStatus = 'normal' | 'indeterminate' | 'error' | 'paused' | 'none';

export interface DetachedWindowOptions {
  label: string;
  title: string;
  url: string;
  width?: number;
  height?: number;
}

export interface DesktopStatusUpdate {
  projectName?: string | null;
  activeFile?: string | null;
  boardName?: string | null;
  port?: string | null;
  statusText?: string | null;
}

class WindowService {
  private lastStatus: DesktopStatusUpdate = {
    projectName: null,
    activeFile: null,
    boardName: null,
    port: null,
    statusText: 'Ready',
  };
  private clearErrorTimer: ReturnType<typeof setTimeout> | null = null;

  private checkIsTauri(): boolean {
    return (
      typeof window !== 'undefined' &&
      Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)
    );
  }

  /**
   * Open a detached floating window (e.g. Serial Monitor on second display)
   */
  public async openDetachedWindow(options: DetachedWindowOptions): Promise<void> {
    if (!this.checkIsTauri()) {
      window.open(options.url, options.label, `width=${options.width || 800},height=${options.height || 600}`);
      return;
    }

    try {
      await invoke('open_detached_window', {
        label: options.label,
        title: options.title,
        url: options.url,
        width: options.width,
        height: options.height,
      });
    } catch (e) {
      console.error('[WindowService] Failed to open detached window:', e);
    }
  }

  /**
   * Set Windows taskbar progress state & optional unfocused taskbar icon flash
   */
  public async setTaskbarProgress(
    status: TaskbarStatus,
    progress?: number,
    attention: boolean = false
  ): Promise<void> {
    if (!this.checkIsTauri()) return;

    try {
      await invoke('set_taskbar_progress', {
        status,
        progress: progress !== undefined ? Math.round(progress) : null,
        attention,
      });
    } catch (e) {
      console.warn('[WindowService] Taskbar progress not supported on this platform:', e);
    }
  }

  /**
   * Synchronize the native Windows window title (taskbar hover tooltip) and System Tray tooltip
   */
  public async updateDesktopStatus(update: DesktopStatusUpdate): Promise<void> {
    this.lastStatus = {
      projectName: update.projectName !== undefined ? update.projectName : this.lastStatus.projectName,
      activeFile: update.activeFile !== undefined ? update.activeFile : this.lastStatus.activeFile,
      boardName: update.boardName !== undefined ? update.boardName : this.lastStatus.boardName,
      port: update.port !== undefined ? update.port : this.lastStatus.port,
      statusText: update.statusText !== undefined ? update.statusText : this.lastStatus.statusText,
    };

    if (!this.checkIsTauri()) return;

    try {
      await invoke('update_desktop_status', {
        projectName: this.lastStatus.projectName || null,
        activeFile: this.lastStatus.activeFile || null,
        boardName: this.lastStatus.boardName || null,
        port: this.lastStatus.port || null,
        statusText: this.lastStatus.statusText || 'Ready',
      });
    } catch (e) {
      // Ignore if called before window is ready
    }
  }

  /**
   * Helper: Start taskbar progress when compilation / flash begins
   */
  public startBuildProgress(statusText: string = 'Building firmware...'): void {
    if (this.clearErrorTimer) {
      clearTimeout(this.clearErrorTimer);
      this.clearErrorTimer = null;
    }
    void this.setTaskbarProgress('indeterminate', undefined, false);
    void this.updateDesktopStatus({ statusText });
  }

  /**
   * Helper: Finish taskbar progress with success (clear + flash if unfocused) or error (red badge + flash)
   */
  public finishBuildProgress(success: boolean, statusText?: string): void {
    if (this.clearErrorTimer) {
      clearTimeout(this.clearErrorTimer);
      this.clearErrorTimer = null;
    }

    if (success) {
      void this.setTaskbarProgress('none', undefined, true);
      void this.updateDesktopStatus({ statusText: statusText || 'Ready' });
    } else {
      void this.setTaskbarProgress('error', 100, true);
      void this.updateDesktopStatus({ statusText: statusText || 'Build Failed' });
      // Auto-clear red error badge after 3.5 seconds
      this.clearErrorTimer = setTimeout(() => {
        this.clearErrorTimer = null;
        void this.setTaskbarProgress('none', undefined, false);
        void this.updateDesktopStatus({ statusText: 'Ready' });
      }, 3500);
    }
  }

  /**
   * Consume any pending file/project path passed via Windows Explorer file associations on cold startup
   */
  public async consumePendingOpenPath(): Promise<string | null> {
    if (!this.checkIsTauri()) return null;
    try {
      const pending = await invoke<string | null>('consume_pending_open_path');
      return pending || null;
    } catch {
      return null;
    }
  }
}

export const windowService = new WindowService();

