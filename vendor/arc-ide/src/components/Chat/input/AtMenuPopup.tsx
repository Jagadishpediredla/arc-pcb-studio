import React, { RefObject } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { InlineTooltip } from '../../Common/InlineTooltip';
import { ChatSession } from '../../../database/LocalDB';

interface AtMenuPopupProps {
    showAtMenu: boolean;
    setShowAtMenu: (val: boolean) => void;
    atMenuRef: RefObject<HTMLDivElement | null>;
    atMenuSearch: string;
    setAtMenuSearch: (val: string) => void;
    showChatPicker: boolean;
    setShowChatPicker: (val: boolean) => void;
    chatSearch: string;
    setChatSearch: (val: string) => void;
    availableChatSessions: ChatSession[];
    handleSelectChatReference: (session: ChatSession) => void;
    getSessionPersona: (session?: ChatSession) => { icon: string; color: string; label: string };
    showFilePicker: boolean;
    setShowFilePicker: (val: boolean) => void;
    fileSearch: string;
    setFileSearch: (val: string) => void;
    filteredFileEntries: Array<[string, { name: string; path?: string }]>;
    insertText: (text: string, isBlock?: boolean) => void;
    handleSelectSerialReference: () => void;
    handleSelectOutputReference: () => void;
    inputRef: RefObject<HTMLTextAreaElement | null>;
}

export const AtMenuPopup: React.FC<AtMenuPopupProps> = ({
    showAtMenu,
    setShowAtMenu,
    atMenuRef,
    atMenuSearch,
    setAtMenuSearch,
    showChatPicker,
    setShowChatPicker,
    chatSearch,
    setChatSearch,
    availableChatSessions,
    handleSelectChatReference,
    getSessionPersona,
    showFilePicker,
    setShowFilePicker,
    fileSearch,
    setFileSearch,
    filteredFileEntries,
    insertText,
    handleSelectSerialReference,
    handleSelectOutputReference,
    inputRef,
}) => {
    return (
        <PopoverPrimitive.Root open={showAtMenu} onOpenChange={setShowAtMenu}>
            <PopoverPrimitive.Anchor asChild>
                <div className="w-0 h-0 pointer-events-none" />
            </PopoverPrimitive.Anchor>
            <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content
                    ref={atMenuRef as any}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onPointerDownOutside={(e) => e.preventDefault()}
                    side="top"
                    align="start"
                    sideOffset={8}
                    collisionPadding={12}
                    className="z-[100050] w-84 rounded-xl shadow-popup max-h-[420px] flex flex-col overflow-hidden animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 border-0 bg-card select-none outline-none"
                >
            {showChatPicker ? (
                <>
                    <div className="flex items-center gap-2 px-3 py-2 border-b border-border-dim">
                        <button
                            onClick={() => setShowChatPicker(false)}
                            className="p-1 rounded-md hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors flex items-center border-0 bg-transparent cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-sm">arrow_back</span>
                        </button>
                        <input 
                            autoFocus
                            placeholder="Search conversations..." 
                            className="bg-transparent border-none outline-none text-[11px] text-text-primary w-full placeholder:text-text-tertiary font-sans"
                            value={chatSearch}
                            onChange={(e) => setChatSearch(e.target.value)}
                        />
                    </div>
                    <div className="overflow-y-auto custom-scrollbar flex-1 p-1.5 space-y-0.5">
                        {availableChatSessions
                            .filter(s => {
                                if (!chatSearch) return true;
                                const query = chatSearch.toLowerCase();
                                return (s.name || '').toLowerCase().includes(query) || (s.project_id || '').toLowerCase().includes(query);
                            })
                            .slice(0, 30)
                            .map(session => {
                                const persona = getSessionPersona(session);
                                return (
                                    <div
                                        key={session.id}
                                        onClick={() => handleSelectChatReference(session)}
                                        className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="material-symbols-outlined text-[15px] shrink-0" style={{ color: persona.color }}>{persona.icon}</span>
                                            <span className="text-xs text-text-primary truncate">
                                                {session.name || 'Untitled Conversation'}
                                            </span>
                                        </div>
                                        <InlineTooltip label={`${session.project_id || 'Active Project'} • ${persona.label}`} side="left">
                                            <span 
                                                onClick={(e) => e.stopPropagation()}
                                                className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                            >
                                                info
                                            </span>
                                        </InlineTooltip>
                                    </div>
                                );
                            })}
                        {availableChatSessions.length === 0 && (
                            <div className="px-3 py-4 text-center text-xs text-text-tertiary">
                                No past chat sessions found.
                            </div>
                        )}
                    </div>
                </>
            ) : showFilePicker ? (
                <>
                    <div className="flex items-center gap-2 px-3 py-2 border-b border-border-dim">
                        <button
                            onClick={() => setShowFilePicker(false)}
                            className="p-1 rounded-md hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors flex items-center border-0 bg-transparent cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-sm">arrow_back</span>
                        </button>
                        <input 
                            autoFocus
                            placeholder="Search files..." 
                            className="bg-transparent border-none outline-none text-[11px] text-text-primary w-full placeholder:text-text-tertiary font-sans"
                            value={fileSearch}
                            onChange={(e) => setFileSearch(e.target.value)}
                        />
                    </div>
                    <div className="overflow-y-auto custom-scrollbar flex-1 p-1.5 space-y-0.5">
                        {filteredFileEntries
                            .filter(([path, f]) => {
                                if (!fileSearch) return true;
                                const query = fileSearch.toLowerCase();
                                return (f as any).name?.toLowerCase().includes(query) || String(path).toLowerCase().includes(query);
                            })
                            .slice(0, 50)
                            .map(([path, f]) => (
                                <div
                                    key={String(path)}
                                    onClick={() => insertText(String(path), true)}
                                    className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                                >
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span className="material-symbols-outlined text-[15px] text-secondary-accent shrink-0">description</span>
                                        <span className="text-xs text-text-primary truncate">{(f as any).name}</span>
                                    </div>
                                    <InlineTooltip label={(f as any).path || String(path)} side="left">
                                        <span 
                                            onClick={(e) => e.stopPropagation()}
                                            className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                        >
                                            info
                                        </span>
                                    </InlineTooltip>
                                </div>
                            ))}
                    </div>
                </>
            ) : (
                <>
                    <div className="flex items-center gap-2 px-3 py-2 border-b border-border-dim">
                        <span className="material-symbols-outlined text-icon-muted text-sm">search</span>
                        <input 
                            placeholder="Filter context or type file name..." 
                            className="bg-transparent border-none outline-none text-[11px] text-text-primary w-full placeholder:text-text-tertiary font-sans"
                            value={atMenuSearch}
                            onChange={(e) => setAtMenuSearch(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setShowAtMenu(false);
                                    setAtMenuSearch('');
                                    inputRef.current?.focus();
                                }
                            }}
                        />
                        {atMenuSearch && (
                            <button
                                type="button"
                                onClick={() => setAtMenuSearch('')}
                                className="p-0.5 rounded hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[13px]">close</span>
                            </button>
                        )}
                    </div>
                    <div className="overflow-y-auto custom-scrollbar flex-1 p-1.5 space-y-0.5">
                        {(!atMenuSearch || 'serial'.includes(atMenuSearch.toLowerCase())) && (
                            <div
                                onClick={handleSelectSerialReference}
                                className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="material-symbols-outlined text-[15px] text-accent-amber shrink-0">terminal</span>
                                    <span className="text-xs font-medium text-text-primary">Serial</span>
                                </div>
                                <InlineTooltip label="Reference live serial monitor telemetry" side="left">
                                    <span 
                                        onClick={(e) => e.stopPropagation()}
                                        className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                    >
                                        info
                                    </span>
                                </InlineTooltip>
                            </div>
                        )}

                        {(!atMenuSearch || 'terminal'.includes(atMenuSearch.toLowerCase()) || 'output'.includes(atMenuSearch.toLowerCase())) && (
                            <div
                                onClick={handleSelectOutputReference}
                                className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="material-symbols-outlined text-[15px] text-primary shrink-0">output</span>
                                    <span className="text-xs font-medium text-text-primary">Terminal</span>
                                </div>
                                <InlineTooltip label="Reference compiler & terminal build output" side="left">
                                    <span 
                                        onClick={(e) => e.stopPropagation()}
                                        className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                    >
                                        info
                                    </span>
                                </InlineTooltip>
                            </div>
                        )}

                        {(!atMenuSearch || 'chat'.includes(atMenuSearch.toLowerCase())) && (
                            <div
                                onClick={() => setShowChatPicker(true)}
                                className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="material-symbols-outlined text-[15px] text-accent-indigo shrink-0">forum</span>
                                    <span className="text-xs font-medium text-text-primary">Chat</span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    <InlineTooltip label="Reference past conversations across any agent" side="left">
                                        <span 
                                            onClick={(e) => e.stopPropagation()}
                                            className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                        >
                                            info
                                        </span>
                                    </InlineTooltip>
                                    <span className="material-symbols-outlined text-[14px] text-icon-muted group-hover:text-text-primary">chevron_right</span>
                                </div>
                            </div>
                        )}

                        {(!atMenuSearch || 'files'.includes(atMenuSearch.toLowerCase())) && (
                            <div
                                onClick={() => setShowFilePicker(true)}
                                className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className="material-symbols-outlined text-[15px] text-secondary-accent shrink-0">folder_open</span>
                                    <span className="text-xs font-medium text-text-primary">Files</span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    <InlineTooltip label="Browse and reference project files" side="left">
                                        <span 
                                            onClick={(e) => e.stopPropagation()}
                                            className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                        >
                                            info
                                        </span>
                                    </InlineTooltip>
                                    <span className="material-symbols-outlined text-[14px] text-icon-muted group-hover:text-text-primary">chevron_right</span>
                                </div>
                            </div>
                        )}

                        {atMenuSearch.trim().length > 0 && (
                            <>
                                <div className="px-2 pt-2 pb-1 text-[9px] font-bold text-text-tertiary uppercase tracking-wider">
                                    Matching Files
                                </div>
                                {filteredFileEntries.slice(0, 20).map(([path, f]) => (
                                    <div
                                        key={String(path)}
                                        onClick={() => insertText(String(path), true)}
                                        className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between hover:bg-bg-hover transition-colors cursor-pointer group"
                                    >
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="material-symbols-outlined text-[15px] text-secondary-accent shrink-0">description</span>
                                            <span className="text-xs text-text-primary truncate">{(f as any).name}</span>
                                        </div>
                                        <InlineTooltip label={(f as any).path || String(path)} side="left">
                                            <span 
                                                onClick={(e) => e.stopPropagation()}
                                                className="material-symbols-outlined text-[13px] text-icon-muted hover:text-text-primary transition-colors cursor-pointer"
                                            >
                                                info
                                            </span>
                                        </InlineTooltip>
                                    </div>
                                ))}
                            </>
                        )}
                    </div>
                </>
            )}
                </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
    );
};
