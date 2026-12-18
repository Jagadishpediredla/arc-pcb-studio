import { ContentBlock } from '../../../utils/tokenization';
import { ModelItem } from '../../../store/ModelStore';
import { ChatMessage } from '../../../types';

export const MAX_BLOCK_CHARS = 20000;
export const MAX_TERMINAL_BLOCK_CHARS = 12000;
export const MAX_CHAT_MESSAGE_CHARS = 60000;

export function truncateBlockContent(content: string, limit: number, label: string): string {
    if (!content || content.length <= limit) return content;
    const head = content.slice(0, limit);
    return `${head}\n\n[${label} truncated: original length ${content.length} chars, sent first ${limit} chars]`;
}

export interface ChatInputAreaProps {
    variant?: 'default' | 'datacore' | 'shoppee';
    isActive?: boolean;
    isHeroState?: boolean;
    sessionId?: string;
    projectId?: string;
    chatHistory?: ChatMessage[];
    sidebarId?: string;
    onSend: (text: string, blocks?: ContentBlock[]) => void;
    onStop?: () => void;
    onStartLive?: () => void;
    isLoading: boolean;
    fileMetadata: Array<{ path: string; name: string }>;
    terminalLogs: string[];
    queuedComments: Array<{ id: string; text: string; blocks?: ContentBlock[] }>;
    onDeleteComment: (id: string) => void;
    onEditComment: (id: string, newText: string) => void;
    onSendImmediateComment: (id: string) => void;
    onAddToQueue: (text: string, blocks?: ContentBlock[], options?: { forceImmediate?: boolean }) => void;
    queueMode?: 'queue' | 'immediate';
    onReorderComments?: (newOrder: Array<{ id: string; text: string; blocks?: ContentBlock[] }>) => void;
    selectedModel: string;
    availableModels: ModelItem[] | Array<{ id: string; name: string; category?: string; provider?: string; isCustom?: boolean }>;
    onModelChange: (model: string) => void;
    isCentered?: boolean;
    isOfficeAgent?: boolean;
    specialistAgentId?: string;
    onAddYouTubeContext?: (url: string) => void;
    enableIntentSuggestions?: boolean;
}
