import React, { useState } from 'react';
import { ChatSession } from '../../../database/LocalDB';

export interface ChatSessionHistoryGroup {
    id: string;
    name: string;
    sessions: ChatSession[];
}

export interface ChatSessionHistoryPanelProps {
    isOpen: boolean;
    isDataCore?: boolean;
    currentSessionId?: string;
    groupedSessions: ChatSessionHistoryGroup[];
    onClose: () => void;
    onCreateSession: () => void;
    onSwitchSession: (sessionId: string) => void;
    onRenameSession: (sessionId: string, newName: string) => void;
    onDeleteSession: (sessionId: string, sessionName: string) => void;
}

export const ChatSessionHistoryPanel: React.FC<ChatSessionHistoryPanelProps> = React.memo(({
    isOpen,
    isDataCore,
    currentSessionId,
    groupedSessions,
    onClose,
    onCreateSession,
    onSwitchSession,
    onRenameSession,
    onDeleteSession
}) => {
    const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
    const [editingName, setEditingName] = useState('');

    if (!isOpen) return null;

    return (
        <div className="absolute inset-0 z-[100] bg-panel flex flex-col">
            <div className="flex justify-between items-center px-4 py-3">
                <div className="flex items-center gap-2">
                    <button
                        onClick={onClose}
                        className="group p-1 text-text-tertiary hover:text-text-primary transition-colors border-0"
                        data-tooltip-below="Back to Chat"
                    >
                        <span className="material-symbols-outlined text-[20px] group-hover:-translate-x-0.5 transition-transform">arrow_back</span>
                    </button>
                    <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                        <span className="material-symbols-outlined text-base text-primary">history</span>
                        {isDataCore ? 'Knowledge Base Sessions' : 'Chat Sessions'}
                    </h3>
                </div>

                <div className="flex items-center gap-1">
                    <button
                        onClick={onCreateSession}
                        className="px-2.5 py-1 bg-primary hover:bg-primary/90 text-white rounded-md text-[11px] font-medium transition-colors flex items-center gap-1 border-0 shadow-sm"
                        data-tooltip-below="New Session"
                    >
                        <span className="material-symbols-outlined text-sm">add</span>
                        New Chat
                    </button>
                    <button onClick={onClose} className="p-1 hover:bg-activity rounded border-0">
                        <span className="material-symbols-outlined text-text-tertiary text-lg">close</span>
                    </button>
                </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar px-2 py-2 space-y-1">
                {groupedSessions.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                        <span className="material-symbols-outlined text-4xl text-text-tertiary mb-3">forum</span>
                        <p className="text-sm text-text-tertiary">No chat sessions yet</p>
                        <p className="text-xs text-text-tertiary mt-1">Start chatting to create your first session</p>
                    </div>
                ) : (
                    <div className="space-y-6 pb-8">
                        {groupedSessions.map(group => (
                            <div key={group.id} className="space-y-1.5">
                                <div className="px-3 pt-4 pb-1">
                                    <span className="text-[10px] font-black uppercase tracking-[0.2em] text-text-tertiary whitespace-nowrap opacity-40">
                                        {group.name}
                                    </span>
                                </div>
                                <div className="space-y-1 px-1">
                                    {group.sessions.map(session => {
                                        const isActive = session.id === currentSessionId;
                                        const ts = session.last_message_at;
                                        const diff = Date.now() - ts;
                                        const relativeTime = diff < 60000 ? 'just now'
                                            : diff < 3600000 ? `${Math.floor(diff / 60000)}m ago`
                                            : diff < 86400000 ? `${Math.floor(diff / 3600000)}h ago`
                                            : `${Math.floor(diff / 86400000)}d ago`;

                                        return (
                                            <div
                                                key={session.id}
                                                className={`group arc-virtual-row flex items-center gap-3 px-3 py-2 rounded-xl cursor-pointer transition-colors duration-200 border-0 ${isActive
                                                    ? 'bg-elevated text-text-primary shadow-[0_4px_12px_rgba(0,0,0,0.4)]'
                                                    : 'hover:bg-white/[0.04] text-text-secondary hover:text-text-primary'
                                                }`}
                                                onClick={() => onSwitchSession(session.id)}
                                            >
                                                <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${isActive ? 'bg-primary/20 text-primary' : 'bg-white/[0.03] text-text-tertiary group-hover:text-text-secondary'}`}>
                                                    <span className="material-symbols-outlined text-[18px]">
                                                        {isActive ? 'chat_bubble' : 'chat_bubble_outline'}
                                                    </span>
                                                </div>

                                                <div className="flex-1 min-w-0">
                                                    {editingSessionId === session.id ? (
                                                        <input
                                                            autoFocus
                                                            className="w-full bg-black/20 border border-primary/40 rounded-lg px-2 py-1 text-xs text-text-primary outline-none focus:border-primary transition-colors"
                                                            value={editingName}
                                                            onChange={(e) => setEditingName(e.target.value)}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') {
                                                                    if (e.isComposing || (e as any).keyCode === 229) return;
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    onRenameSession(session.id, editingName);
                                                                    setEditingSessionId(null);
                                                                }
                                                                if (e.key === 'Escape') {
                                                                    e.preventDefault();
                                                                    e.stopPropagation();
                                                                    setEditingSessionId(null);
                                                                }
                                                            }}
                                                            onClick={(e) => e.stopPropagation()}
                                                            onBlur={() => {
                                                                if (editingSessionId === session.id) {
                                                                    onRenameSession(session.id, editingName);
                                                                    setEditingSessionId(null);
                                                                }
                                                            }}
                                                        />
                                                    ) : (
                                                        <div className={`text-[12px] font-semibold truncate ${isActive ? 'text-text-primary' : 'text-text-secondary group-hover:text-text-primary'}`}>
                                                            {session.name}
                                                        </div>
                                                    )}
                                                    <div className="flex items-center gap-2 mt-0.5 opacity-60">
                                                        <span className="text-[9px] font-bold uppercase tracking-wider">{relativeTime}</span>
                                                        <span className="text-[9px] opacity-30">|</span>
                                                        <span className="text-[9px] font-bold uppercase tracking-wider">{session.message_count} msgs</span>
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity duration-200 transform translate-x-2 group-hover:translate-x-0">
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setEditingSessionId(session.id);
                                                            setEditingName(session.name);
                                                        }}
                                                        className="w-7 h-7 flex items-center justify-center hover:bg-white/10 rounded-lg transition-colors text-text-tertiary hover:text-text-primary border-0"
                                                    >
                                                        <span className="material-symbols-outlined text-[16px]">edit</span>
                                                    </button>
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            onDeleteSession(session.id, session.name);
                                                        }}
                                                        className="w-7 h-7 flex items-center justify-center hover:bg-red-500/20 rounded-lg transition-colors text-red-400/60 hover:text-red-400 border-0"
                                                    >
                                                        <span className="material-symbols-outlined text-[16px]">delete</span>
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
});

ChatSessionHistoryPanel.displayName = 'ChatSessionHistoryPanel';
