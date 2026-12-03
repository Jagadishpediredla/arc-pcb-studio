import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ContentBlock, normalizeChatSegments } from '../../utils/tokenization';
import { TokenModal } from './TokenModal';
import { MarkdownImageLightbox } from '../Editor/markdown/MarkdownImageLightbox';
import { resolveLocalSrc } from './InputToken';
import { CreateCustomSlashModal } from '../Modals/CreateCustomSlashModal';
import { isSystemNotificationMessage } from './node/SystemNotificationNotice';

const isImageBlock = (block: any): boolean => {
    if (!block) return false;
    if (block.type === 'image') return true;
    if (block.metadata?.mimeType?.startsWith('image/')) return true;
    const name = (block.metadata?.path || block.metadata?.fileName || block.label || '').toLowerCase();
    return /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(name);
};
import {
    ChatInputAreaProps,
} from './input/chatInputTypes';
import { useChatInputVoice } from './input/useChatInputVoice';
import { ChatQueuedCommentsBar } from './input/ChatQueuedCommentsBar';
import { SlashMenuPopup } from './input/SlashMenuPopup';
import { AtMenuPopup } from './input/AtMenuPopup';
import { AttachMenuPopup } from './input/ChatInputAttachMenu';
import { useChatInputAttachments } from './input/useChatInputAttachments';
import { useChatInputShortcuts } from './input/useChatInputShortcuts';
import { ChatInputBox } from './input/ChatInputBox';
import { useChatInputDraft } from './input/useChatInputDraft';
import { useChatInputMention } from './input/useChatInputMention';
import { useChatInputSend } from './input/useChatInputSend';
import { useChatVoiceBridge } from './input/useChatVoiceBridge';

export type { ChatInputAreaProps };

export const ChatInputArea: React.FC<ChatInputAreaProps> = React.memo(({
    variant = 'default',
    isActive = true,
    isHeroState = false,
    sessionId,
    projectId,
    chatHistory = [],
    sidebarId,
    onSend,
    onStop,
    onStartLive,
    isLoading,
    fileMetadata,
    terminalLogs,
    queuedComments,
    onDeleteComment,
    onEditComment,
    onSendImmediateComment,
    onAddToQueue,
    queueMode = 'queue',
    onReorderComments,
    selectedModel,
    availableModels,
    onModelChange,
    onAddYouTubeContext: _onAddYouTubeContext,
    isCentered: _isCentered = false,
    isOfficeAgent = false,
    specialistAgentId,
    enableIntentSuggestions: _enableIntentSuggestions = true,
}) => {
    const isDataCore = variant === 'datacore';
    const isShoppee = variant === 'shoppee' || specialistAgentId === 'SHOPPEE';
    const isPico = specialistAgentId === 'PICO' || sidebarId === 'circuit';
    const isSpecialistOnlySlash = isPico || isShoppee;
    const isOffice = isOfficeAgent;

    const [editingBlock, setEditingBlock] = useState<{ block: ContentBlock; index: number } | null>(null);
    const [isPlanningMode, setIsPlanningMode] = useState(false);
    const togglePlanningMode = () => setIsPlanningMode(prev => !prev);

    const {
        draftKey,
        segments,
        setSegments,
        inputRef,
        containerRef,
        pendingFocusRef,
        lastRenderedSegmentCountRef,
        currentInput,
        currentInputRef,
        deferredSegments,
        deferredCurrentInput,
        updateLastSegment,
        appendContextBlock,
        removeBlock,
    } = useChatInputDraft({
        projectId,
        sessionId,
        sidebarId,
        isActive,
    });

    const { handleMentionToAI } = useChatInputMention({
        sidebarId,
        isShoppee,
        specialistAgentId,
        containerRef,
        inputRef,
        pendingFocusRef,
        setSegments,
        appendContextBlock,
    });

    const {
        isDictating,
        dictationInterimText,
        toggleDictation,
        cancelDictation,
        stopAndGetFinalText,
        formattedDuration,
        voiceMode,
    } = useChatInputVoice({
        segments,
        updateLastSegment,
        inputRef,
    });

    const { triggerSend, handleQueueOrSend } = useChatInputSend({
        draftKey, segments, setSegments, isLoading, isOffice, onSend, onAddToQueue,
    });

    useEffect(() => {
        if (!isActive) return;

        const handlePrefill = (e: Event) => {
            const detail = (e as CustomEvent)?.detail;
            if (!detail || typeof detail.text !== 'string' || !detail.text.trim()) return;
            const text = detail.text.trim();
            if (isSystemNotificationMessage({ text })) return;
            let parsed = normalizeChatSegments([text]);
            if (Array.isArray(detail.blocks) && detail.blocks.length > 0) {
                const hasBlocksAlready = parsed.some(s => typeof s !== 'string');
                if (!hasBlocksAlready) {
                    parsed = normalizeChatSegments([...detail.blocks, text]);
                }
            }
            if (detail.autoSend) {
                triggerSend(parsed);
            } else {
                setSegments(parsed);
            }
        };
        window.addEventListener('chat-prefill-input', handlePrefill);
        window.addEventListener('mention-to-ai', handleMentionToAI);

        const handleHarnessSend = (data: { text?: string }) => {
            if (data.text?.trim()) triggerSend(normalizeChatSegments([data.text]));
        };
        import.meta.hot?.on('harness:send_ui_chat', handleHarnessSend);

        return () => {
            window.removeEventListener('chat-prefill-input', handlePrefill);
            window.removeEventListener('mention-to-ai', handleMentionToAI);
            import.meta.hot?.off('harness:send_ui_chat', handleHarnessSend);
        };
    }, [isActive, triggerSend, setSegments, handleMentionToAI]);

    const {
        slashMenuRef,
        atMenuRef,
        attachMenuRef,
        modelMenuRef,
        slashBtnRef,
        atBtnRef,
        attachBtnRef,
        modelBtnRef,
        showSlashMenu,
        setShowSlashMenu,
        showAtMenu,
        setShowAtMenu,
        showAttachMenu,
        setShowAttachMenu,
        showModelMenu,
        setShowModelMenu,
        isRefreshingModels,
        menuIndex,
        setMenuIndex,
        slashMenuSearch,
        setSlashMenuSearch,
        atMenuSearch,
        setAtMenuSearch,
        showChatPicker,
        setShowChatPicker,
        chatSearch,
        setChatSearch,
        availableChatSessions,
        showFilePicker,
        setShowFilePicker,
        fileSearch,
        setFileSearch,
        showCustomSlashModal,
        setShowCustomSlashModal,
        editingCustomSlashItem,
        setEditingCustomSlashItem,
        setCustomSlashVersion,
        allSlashItems,
        filteredSlashItems,
        systemActionItems,
        skillItems,
        ruleItems,
        isActionsCollapsed,
        isSkillsCollapsed,
        isRulesCollapsed,
        toggleSlashCategory,
        filteredFileEntries,
        handleSelectSerialReference,
        handleSelectOutputReference,
        handleSelectChatReference,
        insertText,
        handleRefreshModels,
        getSessionPersona,
        SLASH_COMMANDS,
    } = useChatInputShortcuts({
        isOffice,
        isDataCore,
        isShoppee,
        isPico,
        isSpecialistOnlySlash,
        terminalLogs,
        fileMetadata,
        updateLastSegment,
        appendContextBlock,
        currentInputRef,
        inputRef,
        handleMentionToAI,
        isPlanningMode,
        togglePlanningMode,
    });

    const {
        isDraggingOver,
        handleDragOver,
        handleDragLeave,
        handleDrop,
        handlePaste,
        handleFileUpload,
    } = useChatInputAttachments({
        sessionId,
        projectId,
        appendContextBlock,
        handleMentionToAI,
        inputRef,
        setShowAttachMenu,
        setSegments,
    });

    useChatVoiceBridge({
        isActive,
        isLoading,
        onSend,
        onStop,
        onAddToQueue,
        onSendImmediateComment,
    });

    const displaySegments = useMemo(() => {
        if (deferredSegments.length === 0) return [''];
        return deferredSegments.map((seg, index) => {
            if (index === deferredSegments.length - 1 && typeof seg === 'string') {
                return deferredCurrentInput;
            }
            return seg;
        });
    }, [deferredSegments, deferredCurrentInput]);

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const val = e.target.value;
        updateLastSegment(val);
        currentInputRef.current = val;

        const cursorPos = e.target.selectionStart;
        const textBeforeCursor = val.slice(0, cursorPos);
        const lastWhitespace = Math.max(
            textBeforeCursor.lastIndexOf(' '),
            textBeforeCursor.lastIndexOf('\n'),
            textBeforeCursor.lastIndexOf('\t')
        );

        // Check if user just typed Space / Tab after a slash command
        if (lastWhitespace === cursorPos - 1 && cursorPos > 0) {
            const textBeforeSpace = textBeforeCursor.slice(0, -1);
            const prevWhitespace = Math.max(
                textBeforeSpace.lastIndexOf(' '),
                textBeforeSpace.lastIndexOf('\n'),
                textBeforeSpace.lastIndexOf('\t')
            );
            const wordBeforeSpace = prevWhitespace === -1 
                ? textBeforeSpace 
                : textBeforeSpace.slice(prevWhitespace + 1);

            if (wordBeforeSpace.startsWith('/')) {
                const query = wordBeforeSpace.slice(1).trim().toLowerCase().replace(/^\//, '');
                if (query.length > 0) {
                    const matchedItem = allSlashItems.find(item => {
                        const cleanId = item.id.replace(/^\//, '').toLowerCase();
                        const cleanLabel = (item.label || '').toLowerCase();
                        const rawName = (item.rawItem as any)?.name?.toLowerCase();
                        return query === cleanId || query === cleanLabel || (rawName && query === rawName) || `/${query}` === item.id.toLowerCase();
                    });

                    if (matchedItem) {
                        const remaining = val.slice(cursorPos);
                        currentInputRef.current = textBeforeSpace;
                        insertText(matchedItem.id);
                        if (remaining) {
                            updateLastSegment(remaining);
                            currentInputRef.current = remaining;
                        }
                        return;
                    }
                }
            }
        }

        const currentWord = lastWhitespace === -1 
            ? textBeforeCursor 
            : textBeforeCursor.slice(lastWhitespace + 1);

        if (currentWord.startsWith('/')) {
            const query = currentWord.slice(1);
            setShowSlashMenu(true);
            setShowAtMenu(false);
            setSlashMenuSearch(query);
            setMenuIndex(0);
        } else if (currentWord.startsWith('@')) {
            const query = currentWord.slice(1);
            setShowAtMenu(true);
            setShowSlashMenu(false);
            setAtMenuSearch(query);
            setMenuIndex(0);
        } else {
            if (showSlashMenu) {
                setShowSlashMenu(false);
                setSlashMenuSearch('');
            }
            if (showAtMenu) {
                setShowAtMenu(false);
                setAtMenuSearch('');
            }
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.nativeEvent?.isComposing || (e as any).isComposing || (e as any).keyCode === 229) return;
        if (e.key === 'Enter' && !e.shiftKey && isDictating) {
            e.preventDefault();
            stopAndGetFinalText().then((finalText) => {
                const textSegments = segments.filter(s => typeof s === 'string') as string[];
                const blockSegments = segments.filter(s => typeof s !== 'string') as ContentBlock[];
                const fullText = (finalText || textSegments.join(' ')).trim();
                if (fullText !== '' || blockSegments.length > 0) {
                    handleQueueOrSend(blockSegments.length > 0 ? (fullText ? [...blockSegments, fullText] : blockSegments) : [fullText]);
                }
            });
            return;
        }

        if (showSlashMenu || showAtMenu) {
            const items = showSlashMenu
                ? filteredSlashItems.map(c => c.id)
                : ['@serial', '@output', '@chat', '@files', ...filteredFileEntries.map(([path]) => String(path))];

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMenuIndex(prev => (prev + 1) % items.length);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMenuIndex(prev => (prev - 1 + items.length) % items.length);
            } else if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const selected = items[menuIndex];
                if (showSlashMenu) insertText(selected);
                else {
                    if (selected === '@serial') {
                        handleSelectSerialReference();
                    } else if (selected === '@output') {
                        handleSelectOutputReference();
                    } else if (selected === '@chat') {
                        setShowChatPicker(true);
                    } else if (selected === '@files') {
                        setShowFilePicker(true);
                    } else {
                        insertText(selected, true);
                    }
                }
            } else if (e.key === ' ' && showSlashMenu) {
                const query = slashMenuSearch.trim().toLowerCase().replace(/^\//, '');
                if (query.length > 0) {
                    const matchedItem = allSlashItems.find(item => {
                        const cleanId = item.id.replace(/^\//, '').toLowerCase();
                        const cleanLabel = (item.label || '').toLowerCase();
                        const rawName = (item.rawItem as any)?.name?.toLowerCase();
                        return query === cleanId || query === cleanLabel || (rawName && query === rawName) || `/${query}` === item.id.toLowerCase();
                    });
                    if (matchedItem) {
                        e.preventDefault();
                        insertText(matchedItem.id);
                        return;
                    }
                }
            } else if (e.key === 'Escape') {
                setShowSlashMenu(false);
                setShowAtMenu(false);
                setShowChatPicker(false);
                setShowFilePicker(false);
                setSlashMenuSearch('');
                setAtMenuSearch('');
            }
            return;
        }

        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleQueueOrSend();
        }
    };

    const renderHighlightedText = useCallback((text: string) => {
        if (!text) return text;
        const parts = text.split(/(\/\w+)/g);
        return parts.map((part, idx) => {
            const cmd = SLASH_COMMANDS.find(c => c.id === part);
            if (cmd) {
                return <span key={idx} style={{ color: cmd.color }} className="font-bold">{part}</span>;
            }
            return part;
        });
    }, [SLASH_COMMANDS]);

    const prevInputLengthRef = useRef(0);
    useEffect(() => {
        if (!isActive) return;
        if (inputRef.current) {
            const el = inputRef.current;
            const currentLen = el.value.length;
            const prevLen = prevInputLengthRef.current;
            prevInputLengthRef.current = currentLen;

            // Avoid collapsing height to 'auto' on forward keystrokes.
            // Eliminates vertical bounce/jiggle caused by momentary height collapse.
            if (currentLen < prevLen || currentLen === 0) {
                el.style.height = 'auto';
                el.style.height = `${Math.max(26, el.scrollHeight)}px`;
            } else if (el.scrollHeight > el.offsetHeight) {
                el.style.height = `${Math.max(26, el.scrollHeight)}px`;
            }
        }

        if (containerRef.current && containerRef.current.scrollLeft !== 0) {
            containerRef.current.scrollLeft = 0;
        }

        const segmentCountChanged = lastRenderedSegmentCountRef.current !== segments.length;
        lastRenderedSegmentCountRef.current = segments.length;

        if (!pendingFocusRef.current && !segmentCountChanged && !isDictating) {
            return;
        }

        const frameId = requestAnimationFrame(() => {
            if (containerRef.current) {
                containerRef.current.scrollLeft = 0;
                if (segmentCountChanged || isDictating) {
                    containerRef.current.scrollTop = containerRef.current.scrollHeight;
                }
            }

            if (pendingFocusRef.current && inputRef.current) {
                inputRef.current.focus();
                try {
                    if (typeof inputRef.current.setSelectionRange === 'function') {
                        const len = (inputRef.current.value || '').length;
                        inputRef.current.setSelectionRange(len, len);
                    } else {
                        const sel = window.getSelection();
                        if (sel && inputRef.current) {
                            const range = document.createRange();
                            range.selectNodeContents(inputRef.current);
                            range.collapse(false);
                            sel.removeAllRanges();
                            sel.addRange(range);
                        }
                    }
                } catch {
                    // Ignore selection range failures
                }
                pendingFocusRef.current = false;
            }
        });

        return () => cancelAnimationFrame(frameId);
    }, [segments, isDictating, currentInput]);

    return (
        <div className="shrink-0 relative flex flex-col items-start bg-transparent border-none w-full text-left" style={{ textAlign: 'left' }}>
            {/* Queued Comments List */}
            <ChatQueuedCommentsBar
                queuedComments={queuedComments}
                queueMode={queueMode}
                onDeleteComment={onDeleteComment}
                onEditComment={onEditComment}
                onSendImmediateComment={onSendImmediateComment}
                onReorderComments={onReorderComments}
            />

            {/* Slash Menu Popover */}
            <SlashMenuPopup
                showSlashMenu={showSlashMenu}
                setShowSlashMenu={setShowSlashMenu}
                slashMenuRef={slashMenuRef}
                slashMenuSearch={slashMenuSearch}
                setSlashMenuSearch={setSlashMenuSearch}
                menuIndex={menuIndex}
                setMenuIndex={setMenuIndex}
                filteredSlashItems={filteredSlashItems}
                systemActionItems={systemActionItems}
                skillItems={skillItems}
                ruleItems={ruleItems}
                isActionsCollapsed={isActionsCollapsed}
                isSkillsCollapsed={isSkillsCollapsed}
                isRulesCollapsed={isRulesCollapsed}
                toggleSlashCategory={toggleSlashCategory}
                insertText={insertText}
                inputRef={inputRef}
                setShowCustomSlashModal={setShowCustomSlashModal}
                setEditingCustomSlashItem={setEditingCustomSlashItem}
                allSlashItems={allSlashItems}
            />

            {/* At Menu Popover */}
            <AtMenuPopup
                showAtMenu={showAtMenu}
                setShowAtMenu={setShowAtMenu}
                atMenuRef={atMenuRef}
                atMenuSearch={atMenuSearch}
                setAtMenuSearch={setAtMenuSearch}
                showChatPicker={showChatPicker}
                setShowChatPicker={setShowChatPicker}
                chatSearch={chatSearch}
                setChatSearch={setChatSearch}
                availableChatSessions={availableChatSessions}
                handleSelectChatReference={handleSelectChatReference}
                getSessionPersona={getSessionPersona}
                showFilePicker={showFilePicker}
                setShowFilePicker={setShowFilePicker}
                fileSearch={fileSearch}
                setFileSearch={setFileSearch}
                filteredFileEntries={filteredFileEntries}
                insertText={insertText}
                handleSelectSerialReference={handleSelectSerialReference}
                handleSelectOutputReference={handleSelectOutputReference}
                inputRef={inputRef}
            />

            {/* Attach Menu Popover (anchored at top container so it opens above the chat input box, zero overlap) */}
            <AttachMenuPopup
                showAttachMenu={showAttachMenu}
                setShowAttachMenu={setShowAttachMenu}
                attachMenuRef={attachMenuRef}
                handleFileUpload={handleFileUpload}
                isOffice={isOffice}
            />

            {/* Main Visual Input Box */}
            <ChatInputBox
                containerRef={containerRef}
                inputRef={inputRef}
                isActive={isActive}
                sidebarId={sidebarId}
                isHeroState={isHeroState}
                isDraggingOver={isDraggingOver}
                handleDragOver={handleDragOver}
                handleDragLeave={handleDragLeave}
                handleDrop={handleDrop}
                segments={segments}
                displaySegments={displaySegments}
                dictationInterimText={dictationInterimText}
                currentInput={currentInput}
                handleInputChange={handleInputChange}
                handleKeyDown={handleKeyDown}
                handlePaste={handlePaste}
                removeBlock={removeBlock}
                setEditingBlock={setEditingBlock}
                renderHighlightedText={renderHighlightedText}
                isSpecialistOnlySlash={isSpecialistOnlySlash}
                isDataCore={isDataCore}
                isShoppee={isShoppee}
                isPico={isPico}
                isOffice={isOffice}
                attachBtnRef={attachBtnRef}
                attachMenuRef={attachMenuRef}
                showAttachMenu={showAttachMenu}
                setShowAttachMenu={setShowAttachMenu}
                handleFileUpload={handleFileUpload}
                slashBtnRef={slashBtnRef}
                showSlashMenu={showSlashMenu}
                setShowSlashMenu={setShowSlashMenu}
                atBtnRef={atBtnRef}
                showAtMenu={showAtMenu}
                setShowAtMenu={setShowAtMenu}
                setAtMenuSearch={setAtMenuSearch}
                setShowChatPicker={setShowChatPicker}
                setShowFilePicker={setShowFilePicker}
                modelBtnRef={modelBtnRef}
                modelMenuRef={modelMenuRef}
                showModelMenu={showModelMenu}
                setShowModelMenu={setShowModelMenu}
                availableModels={availableModels}
                selectedModel={selectedModel}
                onModelChange={onModelChange}
                handleRefreshModels={handleRefreshModels}
                isRefreshingModels={isRefreshingModels}
                isLoading={isLoading}
                queuedComments={queuedComments}
                onAddToQueue={onAddToQueue}
                setSegments={setSegments}
                isDictating={isDictating}
                toggleDictation={toggleDictation}
                cancelDictation={cancelDictation}
                stopAndGetFinalText={stopAndGetFinalText}
                formattedDuration={formattedDuration}
                voiceMode={voiceMode}
                onStartLive={onStartLive}
                onStop={onStop}
                triggerSend={handleQueueOrSend}
            />

            {/* Token / Block View Modal or Lightbox for Images */}
            {editingBlock && isImageBlock(editingBlock.block) ? (
                <MarkdownImageLightbox
                    src={resolveLocalSrc(editingBlock.block.metadata?.path || (editingBlock.block.content?.startsWith('data:') ? editingBlock.block.content : editingBlock.block.metadata?.fullContent || editingBlock.block.content || ''))}
                    alt={editingBlock.block.label || 'Image preview'}
                    onClose={() => setEditingBlock(null)}
                />
            ) : editingBlock && (
                <TokenModal
                    isOpen={true}
                    block={editingBlock.block}
                    onClose={() => setEditingBlock(null)}
                    onSave={(newContent) => {
                        setSegments(prev => {
                            const newSegs = [...prev];
                            const block = newSegs[editingBlock.index];
                            if (typeof block !== 'string') {
                                newSegs[editingBlock.index] = { ...block, content: newContent };
                            }
                            return newSegs;
                        });
                        setEditingBlock(null);
                    }}
                />
            )}

            {/* Custom Slash Command Modal */}
            {showCustomSlashModal && (
                <CreateCustomSlashModal
                    isOpen={showCustomSlashModal}
                    initialItem={editingCustomSlashItem}
                    onClose={() => {
                        setShowCustomSlashModal(false);
                        setEditingCustomSlashItem(null);
                    }}
                    onSaved={() => {
                        setCustomSlashVersion(v => v + 1);
                    }}
                />
            )}
        </div>
    );
});
