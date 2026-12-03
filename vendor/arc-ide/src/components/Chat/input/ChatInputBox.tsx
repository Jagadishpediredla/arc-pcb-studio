import React from 'react';
import { resolveImageBlockSrc } from '../InputToken';
import { type ChatInputBoxProps, extractTextFromNodes, moveCaretToEnd } from './chatInputTokens';
import { ChatInputFooterToolbar } from './ChatInputFooterToolbar';
import { useChatInputEditorSync } from './useChatInputEditorSync';

export type { ChatInputBoxProps };

export const ChatInputBox: React.FC<ChatInputBoxProps> = ({
    containerRef,
    inputRef,
    isHeroState,
    isDraggingOver,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    segments,
    dictationInterimText,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    removeBlock,
    setEditingBlock,
    isDataCore,
    isShoppee,
    isPico,
    isOffice,
    attachBtnRef,
    showAttachMenu,
    setShowAttachMenu,
    slashBtnRef,
    showSlashMenu,
    setShowSlashMenu,
    atBtnRef,
    showAtMenu,
    setShowAtMenu,
    setAtMenuSearch,
    setShowChatPicker,
    setShowFilePicker,
    modelBtnRef,
    modelMenuRef,
    showModelMenu,
    setShowModelMenu,
    availableModels,
    selectedModel,
    onModelChange,
    handleRefreshModels,
    isRefreshingModels,
    isLoading,
    queuedComments,
    onAddToQueue,
    setSegments,
    isDictating,
    isTranscribing = false,
    canRetryVoice = false,
    retrySecondsLeft = 0,
    toggleDictation,
    stopAndGetFinalText,
    formattedDuration = '0:00',
    onStartLive,
    onStop,
    triggerSend,
    isActive = true,
    sidebarId,
}) => {
    const {
        editorRef,
        imageBlocks,
        isSingleEmptyText,
        pushHistory,
        handleUndo,
        handleRedo,
        handleInput,
        handleClick,
        handleSendOrQueueAction,
    } = useChatInputEditorSync({
        segments,
        setSegments,
        handleInputChange,
        removeBlock,
        isLoading,
        isDictating,
        stopAndGetFinalText,
        onAddToQueue,
        triggerSend,
        isActive,
    });

    const handleKeyDownInternal = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
            if (e.key === 'z' || e.key === 'Z') {
                e.preventDefault();
                if (e.shiftKey) handleRedo();
                else handleUndo();
                return;
            }
            if (e.key === 'y' || e.key === 'Y') {
                e.preventDefault();
                handleRedo();
                return;
            }
        }

        if (e.key === 'Enter') {
            if (e.nativeEvent?.isComposing || (e as any).isComposing || (e as any).keyCode === 229) {
                return;
            }
            if (e.shiftKey) {
                e.preventDefault();
                const sel = window.getSelection();
                if (sel && sel.rangeCount > 0) {
                    const range = sel.getRangeAt(0);
                    range.deleteContents();
                    const br = document.createElement('br');
                    range.insertNode(br);
                    range.setStartAfter(br);
                    range.setEndAfter(br);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    editorRef.current?.dispatchEvent(new Event('input', { bubbles: true }));
                }
                return;
            }
            e.preventDefault();
            handleSendOrQueueAction();
            return;
        }

        if (e.key === 'Backspace') {
            const el = editorRef.current;
            if (el && segments.length > 1) {
                const sel = window.getSelection();
                if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
                    const range = sel.getRangeAt(0);
                    const preRange = document.createRange();
                    preRange.selectNodeContents(el);
                    preRange.setEnd(range.startContainer, range.startOffset);
                    const textBefore = preRange.toString().replace(/[\u00a0\u200B-\u200D\uFEFF\s]/g, '');

                    // Only delete previous chip when caret is strictly at the start with no preceding text
                    if (textBefore.length === 0) {
                        const lastTokenIdx = segments
                            .map((s, idx) => (typeof s !== 'string' ? idx : -1))
                            .filter((idx) => idx !== -1)
                            .pop();
                        if (lastTokenIdx !== undefined) {
                            e.preventDefault();
                            pushHistory(segments);
                            removeBlock(lastTokenIdx);
                            return;
                        }
                    }
                }
            }
        }

        handleKeyDown(e as any);
    };

    return (
        <div
            className={`relative group/input w-full text-left ${isHeroState ? 'hero-gradient-input-box' : 'gradient-input-box'} px-4 pt-3 pb-2.5 transition-all duration-300 rounded-[20px] ${
                isDraggingOver ? 'ring-2 ring-primary/50 bg-primary-soft shadow-glow' : ''
            }`}
            style={{ textAlign: 'left' }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => editorRef.current?.focus()}
        >
            <style>{`
                #chat-input-box, .chat-input-box-editor {
                    text-align: left !important;
                    word-break: break-all !important;
                    overflow-wrap: anywhere !important;
                    line-break: anywhere !important;
                    white-space: pre-wrap !important;
                }
                #chat-input-box div, #chat-input-box p, .chat-input-box-editor div, .chat-input-box-editor p {
                    display: inline !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    text-align: left !important;
                }
                #chat-input-box [data-token-block="true"], .chat-input-box-editor [data-token-block="true"] {
                    display: inline-flex !important;
                    vertical-align: baseline !important;
                    margin-right: 4px !important;
                }
            `}</style>

            {imageBlocks.length > 0 && (
                <div className="flex items-center gap-1.5 mb-1.5 px-0.5 overflow-x-auto custom-scrollbar select-none arc-scroll-fade-x">
                    {imageBlocks.map(({ block, index }) => {
                        const displaySrc = resolveImageBlockSrc(block);
                        return (
                            <div
                                key={index}
                                onClick={() => setEditingBlock({ block, index })}
                                className="relative group shrink-0 w-8 h-8 rounded-lg overflow-hidden bg-card shadow-card cursor-pointer transition-transform hover:scale-105 border-0 flex items-center justify-center"
                            >
                                {displaySrc ? (
                                    <img
                                        src={displaySrc}
                                        alt={block.label || 'Attached Image'}
                                        className="w-full h-full object-cover rounded-lg"
                                        onError={(e) => {
                                            (e.currentTarget as HTMLImageElement).style.opacity = '0.3';
                                        }}
                                    />
                                ) : (
                                    <span className="material-symbols-outlined text-[15px] text-icon-muted">image</span>
                                )}
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        removeBlock(index);
                                    }}
                                    className="absolute top-0.5 right-0.5 w-3.5 h-3.5 rounded-full bg-elevated hover:bg-accent-rose text-text-primary hover:text-on-primary flex items-center justify-center text-[9px] leading-none opacity-0 group-hover:opacity-100 transition-opacity border-0 cursor-pointer shadow-card"
                                    title="Remove"
                                >
                                    ×
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}

            <div className="relative w-full text-left" style={{ textAlign: 'left' }}>
                {isSingleEmptyText && !dictationInterimText && (
                    <div
                        data-placeholder="true"
                        aria-hidden="true"
                        className="absolute top-[2px] left-1 pointer-events-none select-none z-0 flex items-center"
                        style={{ userSelect: 'none', pointerEvents: 'none' }}
                    >
                        <span className="text-text-tertiary select-none text-[13.5px] font-sans font-normal tracking-normal pointer-events-none">
                            {isDataCore
                                ? 'Command Data Agent, @ to mention, / for actions'
                                : isShoppee
                                ? 'Search components, compare specs, build BOM...'
                                : isPico
                                ? 'Command Pico, / for actions...'
                                : 'Command ARC, @ to mention, / for actions'}
                        </span>
                    </div>
                )}

                <div
                    ref={(el) => {
                        (editorRef as any).current = el;
                        if (isActive) {
                            if (containerRef) (containerRef as any).current = el;
                            if (inputRef) {
                                (inputRef as any).current = el;
                                if (el) {
                                    Object.defineProperty(el, 'value', {
                                        get: () => extractTextFromNodes(Array.from(el.childNodes)),
                                        configurable: true,
                                    });
                                    Object.defineProperty(el, 'selectionStart', {
                                        get: () => window.getSelection()?.focusOffset ?? 0,
                                        configurable: true,
                                    });
                                    Object.defineProperty(el, 'selectionEnd', {
                                        get: () => window.getSelection()?.focusOffset ?? 0,
                                        configurable: true,
                                    });
                                    (el as any).setSelectionRange = () => {
                                        moveCaretToEnd(el);
                                    };
                                }
                            }
                        }
                    }}
                    id={isActive ? 'chat-input-box' : `chat-input-box-${sidebarId || 'inactive'}`}
                    contentEditable
                    suppressContentEditableWarning
                    role="textbox"
                    aria-multiline="true"
                    className="chat-input-box-editor relative z-10 w-full min-h-[28px] max-h-[140px] overflow-y-auto overflow-x-hidden custom-scrollbar text-[13.5px] leading-[26px] cursor-text outline-none border-none text-text-primary font-sans font-normal text-left"
                    style={{
                        outline: 'none',
                        border: 'none',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-all',
                        overflowWrap: 'anywhere',
                        lineBreak: 'anywhere' as any,
                        scrollBehavior: 'auto',
                        textAlign: 'left',
                    }}
                    onScroll={(e) => {
                        if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
                    }}
                    onInput={handleInput}
                    onClick={handleClick}
                    onKeyDown={handleKeyDownInternal}
                    onPaste={handlePaste}
                />
            </div>

            <ChatInputFooterToolbar
                editorRef={editorRef}
                attachBtnRef={attachBtnRef}
                showAttachMenu={showAttachMenu}
                setShowAttachMenu={setShowAttachMenu}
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
                isOffice={isOffice}
                segments={segments}
                setSegments={setSegments}
                queuedComments={queuedComments}
                onAddToQueue={onAddToQueue}
                isDictating={isDictating}
                isTranscribing={isTranscribing}
                canRetryVoice={canRetryVoice}
                retrySecondsLeft={retrySecondsLeft}
                formattedDuration={formattedDuration}
                toggleDictation={toggleDictation}
                onStartLive={onStartLive}
                onStop={onStop}
                handleSendOrQueueAction={handleSendOrQueueAction}
            />
        </div>
    );
};
