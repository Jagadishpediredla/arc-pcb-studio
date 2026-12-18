/**
 * WorkspaceBottomDock.tsx
 *
 * Universal Design System container for all floating bottom tool cards across Arc IDE
 * (McadBottomDock, Pcb2DViewer, Pcb3DViewer, SchematicViewer, and future editor viewers).
 *
 * Automatically tracks and couples to the floating chat overlay state:
 * - When chat is active: smoothly glides right above the chat card with a sleek margin (offset ~166px).
 * - When chat is minimized/hidden: smoothly drops to the base viewport bottom (12px).
 * - Elevated with z-[100025] so it and its popovers are always on top and never hidden behind chat.
 */

import React, { forwardRef } from 'react';
import { useFloatingChatDockOffset } from '../../services/floatingChatPositionTracker';

export interface WorkspaceBottomDockProps extends React.HTMLAttributes<HTMLDivElement> {
    /** Extra offset to add above the base or chat offset (in pixels) */
    extraOffsetPx?: number;
    /** Whether pointer events should be explicitly enabled */
    pointerEvents?: boolean;
}

export const WorkspaceBottomDock = forwardRef<HTMLDivElement, WorkspaceBottomDockProps>(
    ({ children, className = '', style, extraOffsetPx = 0, pointerEvents = true, ...props }, ref) => {
        const { isChatActive, bottomOffsetPx } = useFloatingChatDockOffset();
        const effectiveBottomPx = bottomOffsetPx + extraOffsetPx;

        return (
            <div
                ref={ref}
                data-workspace-bottom-dock="true"
                data-chat-active={isChatActive ? 'true' : 'false'}
                style={{
                    bottom: `var(--arc-floating-chat-bottom-offset, ${effectiveBottomPx}px)`,
                    ...style,
                }}
                className={`absolute left-1/2 -translate-x-1/2 z-[100025] flex flex-wrap items-center justify-center gap-2 max-w-[96%] transition-[bottom] duration-200 ease-out select-none ${
                    pointerEvents ? 'pointer-events-auto' : ''
                } ${className}`}
                {...props}
            >
                {children}
            </div>
        );
    }
);

WorkspaceBottomDock.displayName = 'WorkspaceBottomDock';
