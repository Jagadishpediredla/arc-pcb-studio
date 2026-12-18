import { ChatMessage, ChatAttachment, AgentStep, MessagePart, ChatFileDiffStat } from '../../../types';
import { StreamBuffer } from '../../../hooks/useTokenBuffer';
import { ContentBlock } from '../../../utils/tokenization';

export interface TurnModifiedFile {
    fullPath: string;
    basename: string;
    added: number;
    removed: number;
    status: string;
    isSpecial: boolean;
    wasCreated: boolean;
    hunks: Array<{ oldText: string | null; newText: string }>;
    rawDiff?: string;
}

export interface TurnDiffBlockProps {
    diff?: string;
    hunks?: Array<{ oldText: string | null; newText: string }>;
    defaultExpanded?: boolean;
}

export interface ChatNodeProps {
    message: ChatMessage;
    isLast?: boolean;
    isTurnActive?: boolean;
    streamBuffer?: StreamBuffer;
    onApplyCode?: (code: string, language?: string) => void;
    onRetry?: () => void;
    onContinue?: () => void;
    onDelete?: (id?: string) => void;
    onRestore?: (messageId?: string, commitId?: string) => void;
    onUpdateMessage?: (id: string, newText: string) => void;
    onEdit?: (id: string, text: string) => void;
    onRemoveAttachment?: (messageId: string, attachmentId: string) => void;
    isEditable?: boolean;
    sidebarId?: string;
}
