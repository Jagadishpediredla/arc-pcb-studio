/**
 * NotificationService - Desktop & In-App Notification Manager
 * 
 * Delivers native OS desktop toast notifications when the user is tabbed out / minimized,
 * and coordinates with Sonner in-app toasts when focused.
 */

import { toast, sanitizeToastText } from '../utils/toast';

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
    const cleanTitle = sanitizeToastText(options.title, 72) || options.title;
    const cleanBody = sanitizeToastText(options.body, 100) || '';
    const isBackground =
      typeof document !== 'undefined' && (document.hidden || !document.hasFocus());

    // 1. Show native OS notification if backgrounded and permission granted
    if (isBackground && this.permissionGranted && typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const n = new Notification(cleanTitle, {
          body: cleanBody,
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
        toast.success(cleanTitle, { description: cleanBody });
        break;
      case 'error':
        toast.error(cleanTitle, { description: cleanBody });
        break;
      case 'warning':
        toast.warning(cleanTitle, { description: cleanBody });
        break;
      default:
        toast.info(cleanTitle, { description: cleanBody });
        break;
    }
  }
}

export const notificationService = new NotificationService();
