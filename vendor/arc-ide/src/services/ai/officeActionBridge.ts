/**
 * OfficeActionBridge
 * 
 * A lightweight command bridge between the Office Agent tools and the UI.
 * Used for "Mutation Commands" like applying layouts or formulas without
 * expensive file-system rounds.
 */

export type OfficeActionType = 
    'apply_formula'     | // Sheets
    'apply_layout'      | // Word/Slides
    'format_range'      | // Sheets
    'ppt_add_slide'     | // Slides
    'ppt_delete_slide'  | // Slides
    'ppt_update_slide'  | // Slides
    'ppt_add_component' | // Slides
    'ppt_update_component' | // Slides
    'ppt_delete_component' | // Slides
    'ppt_apply_theme'    | // Slides
    'ppt_save'           | // Slides
    'set_document_settings' | // Word
    'structural_change' | // Word
    'set_margins'       | // Word / General
    'set_page_numbers'  | // Word / General
    'word_get_outline'  | // Word
    'word_navigate'     | // Word
    'word_read_page'    | // Word
    'word_edit_page'    | // Word
    'word_add_page'     | // Word
    'sheets_read_range' | // Sheets
    'sheets_edit_range' | // Sheets
    'sheets_get_tabs'   | // Sheets
    'sheets_add_tab'    | // Sheets
    'sheets_delete_tab' | // Sheets
    'genspark_action'   | // GenSpark Unified Action
    'semantic_scan';    // General

export interface OfficeAction {
    id: string;
    app: 'Word' | 'Sheets' | 'Slides';
    type: OfficeActionType;
    payload: any;
    timestamp: number;
}

type ActionCallback = (action: OfficeAction) => void;

class OfficeActionBridge {
    private listeners: Set<ActionCallback> = new Set();

    /**
     * Subscribe to office actions
     */
    subscribe(callback: ActionCallback): () => void {
        this.listeners.add(callback);
        return () => this.listeners.delete(callback);
    }

    getListenerCount(): number {
        return this.listeners.size;
    }

    hasListeners(): boolean {
        return this.listeners.size > 0;
    }

    /**
     * Dispatch an action from a tool to the UI.
     * Returns true if at least one subscribed Office UI listener received the action.
     */
    dispatch(action: Omit<OfficeAction, 'id' | 'timestamp'>): boolean {
        const fullAction: OfficeAction = {
            ...action,
            id: Math.random().toString(36).substr(2, 9),
            timestamp: Date.now()
        };

        console.log('[OfficeBridge] Dispatching action:', fullAction.type, fullAction.payload);
        this.listeners.forEach(cb => cb(fullAction));

        // Also fire a window event for non-react integration if needed
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-office-action', { detail: fullAction }));
        }
        return this.listeners.size > 0;
    }
}

export const officeActionBridge = new OfficeActionBridge();

// For easy access in debugging
if (typeof window !== 'undefined') {
    (window as any).__ARC_OFFICE_BRIDGE__ = officeActionBridge;
}
