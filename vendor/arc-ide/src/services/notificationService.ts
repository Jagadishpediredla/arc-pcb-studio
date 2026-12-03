/**
 * NotificationService - Desktop & In-App Notification Manager
 * 
 * Delivers native OS desktop toast notifications when the user is tabbed out / minimized,
 * and coordinates with Sonner in-app toasts when focused.
 */

import { toast } from 'sonner';

export interface NotificationOptions {
  title: string;
  body: string;
  type?: 'success' | 'error' | 'info' | 'warning';
  tag?: string;
  onClick?: () => void;
}

class NotificationService {
  private permissionGranted: boolean = false;

  constructor() {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      this.permissionGranted = Notification.permission === 'granted';
    }
  }

  /**
   * Request native OS desktop notification permission
   */
  public async requestPermission(): Promise<boolean> {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return false;
    }
    if (Notification.permission === 'granted') {
      this.permissionGranted = true;
      return true;
    }
    if (Notification.permission !== 'denied') {
      const status = await Notification.requestPermission();
      this.permissionGranted = status === 'granted';
      return this.permissionGranted;
    }
    return false;
  }

  /**
   * Show notification: uses native OS desktop notification if window is hidden/blurred,
   * or triggers in-app toast if window is in focus.
   */
  public notify(options: NotificationOptions): void {
    const isBackground =
      typeof document !== 'undefined' && (document.hidden || !document.hasFocus());

    // 1. Show native OS notification if backgrounded and permission granted
    if (isBackground && this.permissionGranted && typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const n = new Notification(options.title, {
          body: options.body,
          icon: '/icon.png',
          tag: options.tag || 'arc-ide-notification',
        });
        if (options.onClick) {
          n.onclick = () => {
            window.focus();
            options.onClick!();
          };
        }
      } catch (e) {
        console.warn('[NotificationService] Failed to show desktop notification:', e);
      }
    }

    // 2. Always show in-app toast for visual consistency
    switch (options.type) {
      case 'success':
        toast.success(options.title, { description: options.body });
        break;
      case 'error':
        toast.error(options.title, { description: options.body });
        break;
      case 'warning':
        toast.warning(options.title, { description: options.body });
        break;
      default:
        toast.info(options.title, { description: options.body });
        break;
    }
  }
}

export const notificationService = new NotificationService();
