import React, { RefObject } from 'react';
import { InlineTooltip } from '@arc-ide/components/Common/InlineTooltip';
import { ContentBlock } from '@arc-ide/utils/tokenization';
import { ModelSelectorDropdown } from './StudioChatInputAttachMenu';
import { ModelItem } from '@arc-ide/store/ModelStore';
import { resolveModelDisplayName } from '@arc-ide/constants/arcTierModels';
import { extractTextFromNodes } from '@arc-ide/components/Chat/input/chatInputTokens';
import { VoiceWaveBars } from '@arc-ide/components/Chat/input/VoiceWaveBars';

export interface ChatInputFooterToolbarProps {
  editorRef: RefObject<HTMLDivElement | null>;
  attachBtnRef: RefObject<HTMLButtonElement | null>;
  showAttachMenu: boolean;
  setShowAttachMenu: (val: boolean) => void;
  slashBtnRef: RefObject<HTMLButtonElement | null>;
  showSlashMenu: boolean;
  setShowSlashMenu: (val: boolean) => void;
  atBtnRef: RefObject<HTMLButtonElement | null>;
  showAtMenu: boolean;
  setShowAtMenu: (val: boolean) => void;
  setAtMenuSearch: (val: string) => void;
  setShowChatPicker: (val: boolean) => void;
  setShowFilePicker: (val: boolean) => void;
  modelBtnRef: RefObject<HTMLButtonElement | null>;
  modelMenuRef: RefObject<HTMLDivElement | null>;
  showModelMenu: boolean;
  setShowModelMenu: (val: boolean) => void;
  availableModels: ModelItem[] | Array<{ id: string; name: string; category?: string; provider?: string; isCustom?: boolean }>;
  selectedModel: string;
  onModelChange: (model: string) => void;
  handleRefreshModels: () => void;
  isRefreshingModels: boolean;
  isLoading: boolean;
  isOffice: boolean;
  segments: (string | ContentBlock)[];
  setSegments: React.Dispatch<React.SetStateAction<(string | ContentBlock)[]>>;
  queuedComments: Array<{ id: string; text: string; blocks?: ContentBlock[] }>;
  onAddToQueue: (text: string, blocks?: ContentBlock[]) => void;
  isDictating: boolean;
  isTranscribing: boolean;
  canRetryVoice: boolean;
  retrySecondsLeft: number;
  formattedDuration: string;
  toggleDictation: () => void;
  onStartLive?: () => void;
  onStop?: () => void;
  handleSendOrQueueAction: () => void;
}

export const ChatInputFooterToolbar: React.FC<ChatInputFooterToolbarProps> = ({
  editorRef,
  attachBtnRef,
  showAttachMenu,
  setShowAttachMenu,
  setShowSlashMenu,
  setShowAtMenu,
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
  segments,
  setSegments,
  queuedComments,
  onAddToQueue,
  isDictating,
  isTranscribing,
  canRetryVoice,
  retrySecondsLeft,
  formattedDuration,
  toggleDictation,
  onStop,
  handleSendOrQueueAction,
}) => {
  const hasEditorOrSegmentContent =
    isDictating ||
    !segments.every((s) => (typeof s === 'string' ? s.trim() === '' : false)) ||
    Boolean(editorRef.current && extractTextFromNodes(Array.from(editorRef.current.childNodes)).trim() !== '');

  return (
    <div className="flex items-center justify-between px-0.5 pb-0.5 mt-2.5">
      {/* Left: Plus (Image & File only) + Model Selector — no / slash or @ context buttons */}
      <div className="flex items-center gap-0.5 bg-bg-hover rounded-lg px-1 py-0.5 h-[32px] border-0">
        <div className="relative flex items-center justify-center">
          <InlineTooltip label="Attach Image or File" align="left">
            <button
              ref={attachBtnRef as any}
              type="button"
              onClick={() => {
                setShowAttachMenu(!showAttachMenu);
                setShowSlashMenu(false);
                setShowAtMenu(false);
                setShowModelMenu(false);
              }}
              className={`w-[26px] h-[26px] flex items-center justify-center rounded-md text-icon-secondary hover:text-text-primary hover:bg-bg-active ${
                showAttachMenu ? 'bg-bg-active text-text-primary' : 'bg-transparent'
              } transition-all border-0 cursor-pointer`}
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
            </button>
          </InlineTooltip>
        </div>

        <div className="w-[1px] h-4 bg-border-dim mx-0.5" />

        <div className="relative flex items-center justify-center">
          <InlineTooltip label="Switch AI Model" align="left">
            <button
              ref={modelBtnRef as any}
              type="button"
              onClick={() => setShowModelMenu(!showModelMenu)}
              className={`flex items-center justify-center h-[26px] gap-1 px-1.5 rounded-md text-[11px] font-medium transition-colors border-0 cursor-pointer ${
                showModelMenu
                  ? 'bg-bg-active text-text-primary'
                  : 'bg-transparent text-text-secondary hover:text-text-primary hover:bg-bg-active'
              }`}
            >
              <span className="truncate max-w-[130px] font-bold">
                {resolveModelDisplayName(selectedModel, availableModels)}
              </span>
              <span className="material-symbols-outlined text-[12px] text-icon-muted">
                {showModelMenu ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
              </span>
            </button>
          </InlineTooltip>
          <ModelSelectorDropdown
            showModelMenu={showModelMenu}
            setShowModelMenu={setShowModelMenu}
            modelMenuRef={modelMenuRef}
            selectedModel={selectedModel}
            availableModels={availableModels}
            onModelChange={onModelChange}
            handleRefreshModels={handleRefreshModels}
            isRefreshingModels={isRefreshingModels}
          />
        </div>
      </div>

      {/* Right: Queue + Direct Cloud Voice Input + Send / Stop */}
      <div className="flex items-center gap-1.5">
        {isLoading && (
          <InlineTooltip label="Queue Instruction">
            <button
              id="chat-comment-button"
              type="button"
              onClick={() => {
                const textSegments = segments.filter((s) => typeof s === 'string') as string[];
                const blockSegments = segments.filter((s) => typeof s !== 'string') as ContentBlock[];
                const fullText = textSegments.join(' ').trim();
                if (fullText || blockSegments.length > 0) {
                  onAddToQueue(fullText, blockSegments);
                  setSegments(['']);
                }
              }}
              disabled={segments.every((s) => (typeof s === 'string' ? s.trim() === '' : false))}
              className="w-[28px] h-[28px] rounded-full flex items-center justify-center hover:bg-bg-hover transition-colors relative group border-0 bg-transparent cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px] text-primary-bright group-hover:scale-110 transition-transform">
                add_comment
              </span>
              {queuedComments.length > 0 && (
                <span className="absolute -top-1 -right-1 bg-primary text-on-primary text-[9px] rounded-full w-3.5 h-3.5 flex items-center justify-center font-bold shadow-card">
                  {queuedComments.length}
                </span>
              )}
            </button>
          </InlineTooltip>
        )}

        {isDictating && (
          <span className="text-[11px] font-mono font-medium text-text-secondary select-none px-1 tracking-tight">
            {formattedDuration}
          </span>
        )}

        {canRetryVoice && !isDictating && !isTranscribing && (
          <span className="text-[11px] font-mono font-medium text-accent-amber select-none px-1 tracking-tight">
            {retrySecondsLeft}s
          </span>
        )}

        <InlineTooltip
          label={
            isTranscribing
              ? 'Transcribing...'
              : isDictating
              ? 'Stop Voice Input'
              : canRetryVoice
              ? `Retry Transcription (${retrySecondsLeft}s)`
              : 'Voice Input (Cloud)'
          }
        >
          <button
            id="chat-voice-button"
            type="button"
            onClick={toggleDictation}
            disabled={isTranscribing}
            className={`w-[28px] h-[28px] rounded-full flex items-center justify-center group transition-colors border-0 cursor-pointer ${
              isDictating
                ? 'bg-[#EA4335] hover:bg-[#D9383E] text-white shadow-sm'
                : isTranscribing
                ? 'bg-elevated text-primary-bright cursor-wait shadow-sm'
                : canRetryVoice
                ? 'bg-elevated hover:bg-elevated-hover text-accent-amber shadow-sm'
                : 'text-icon-secondary hover:text-text-primary hover:bg-bg-hover bg-transparent'
            }`}
          >
            {isDictating ? (
              <VoiceWaveBars />
            ) : (
              <span
                className={`material-symbols-outlined text-[16px] ${
                  isTranscribing
                    ? 'text-primary-bright animate-spin'
                    : canRetryVoice
                    ? 'text-accent-amber group-hover:rotate-180 transition-transform duration-300'
                    : 'group-hover:scale-110 transition-transform'
                }`}
              >
                {isTranscribing ? 'progress_activity' : canRetryVoice ? 'replay' : 'mic'}
              </span>
            )}
          </button>
        </InlineTooltip>

        <div className="flex items-center gap-1">
          {isLoading && !hasEditorOrSegmentContent ? (
            <InlineTooltip label="Stop Generation">
              <button
                type="button"
                aria-label="Stop Generation"
                onClick={onStop}
                className="w-[28px] h-[28px] rounded-full flex items-center justify-center hover:bg-status-error-bg transition-colors group border-0 bg-transparent cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px] text-accent-rose group-hover:scale-110 transition-transform">
                  stop_circle
                </span>
              </button>
            </InlineTooltip>
          ) : (
            <InlineTooltip
              label={
                isDictating
                  ? isLoading
                    ? 'Finish Voice & Add to Queue (Enter)'
                    : 'Finish Voice & Send (Enter)'
                  : isLoading
                  ? 'Send Intermediary Message (Enter)'
                  : 'Send Message (Enter)'
              }
            >
              <button
                id="chat-send-button"
                type="button"
                onClick={handleSendOrQueueAction}
                disabled={!hasEditorOrSegmentContent}
                className={`w-[28px] h-[28px] rounded-full flex items-center justify-center group transition-colors border-0 cursor-pointer ${
                  hasEditorOrSegmentContent
                    ? isLoading
                      ? 'bg-[#F59E0B] hover:bg-[#D97706] text-[#090B0E]'
                      : 'hover:bg-bg-hover text-text-primary bg-transparent'
                    : 'text-text-tertiary disabled:opacity-50 bg-transparent'
                }`}
              >
                <span
                  className={`material-symbols-outlined text-[16px] pl-[1px] ${
                    hasEditorOrSegmentContent ? 'group-hover:scale-110 transition-transform' : ''
                  }`}
                >
                  send
                </span>
              </button>
            </InlineTooltip>
          )}
        </div>
      </div>
    </div>
  );
};
