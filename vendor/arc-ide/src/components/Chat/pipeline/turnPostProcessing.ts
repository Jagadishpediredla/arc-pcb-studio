import { chatSessionCache } from '../../../store/chatSessionCache';
import { AIEvents } from '../../../services/aiEventBus';
import { reportShoppeeAgentFinished } from '../../ArcWorld/storefront/services/shoppeeActivityBus';
import { postTurnLinter } from '../../../services/linter/PostTurnLinter';
import { ContentBlock } from '../../../utils/tokenization';

export interface TurnPostProcessingOptions {
    effectiveTurnSessionId: string;
    sessionIdRef: React.MutableRefObject<string>;
    setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
    setReasoningText: React.Dispatch<React.SetStateAction<string>>;
    setCloudRunStatus: React.Dispatch<React.SetStateAction<string>>;
    sidebarId?: string;
    isStoppingRef: React.MutableRefObject<boolean>;
    specialistAgentId?: string;
    modePillar: string;
    chatIdentity: { userId: string; projectId: string };
    activeSessionId: string;
    refreshUsageSummary: (sessionId?: string) => Promise<void>;
    unsubscribe?: (() => void) | null;
    turnStreamBuffer: any;
    pendingCommentsRef: React.MutableRefObject<any[]>;
    popNextQueuedComment: () => { text: string; blocks?: ContentBlock[] } | null;
    handleSend: (text: string, blocks?: ContentBlock[], options?: { fromQueue?: boolean; remainingQueueCount?: number }) => Promise<void>;
    prompt: string;
    userMessageId?: string;
    autoCommitEnabled: boolean;
    autoCommitVCS: (prompt: string, userMessageId: string, streamingMsgId: string | null, preTurnCommitId?: string) => void;
    streamingMsgIdRef: React.MutableRefObject<string | null>;
    preTurnCommitId?: string;
    turnFailed?: boolean;
}

export function handleTurnPostProcessing({
    effectiveTurnSessionId,
    sessionIdRef,
    setIsLoading,
    setReasoningText,
    setCloudRunStatus,
    sidebarId,
    isStoppingRef,
    specialistAgentId,
    modePillar,
    chatIdentity,
    activeSessionId,
    refreshUsageSummary,
    unsubscribe,
    turnStreamBuffer,
    pendingCommentsRef,
    popNextQueuedComment,
    handleSend,
    prompt,
    userMessageId,
    autoCommitEnabled,
    autoCommitVCS,
    streamingMsgIdRef,
    preTurnCommitId,
    turnFailed = false,
}: TurnPostProcessingOptions): void {
    const wasStopping = isStoppingRef.current;

    if (effectiveTurnSessionId) {
        chatSessionCache.setSessionRunning(effectiveTurnSessionId, false);
        chatSessionCache.setAbortController(effectiveTurnSessionId, null);
        chatSessionCache.setStreamingMsgId(effectiveTurnSessionId, null);
    }

    if (sessionIdRef.current === effectiveTurnSessionId) {
        setIsLoading(false);
        setReasoningText('');
        setCloudRunStatus('idle');
    }

    if (sidebarId) AIEvents.agentGeneratingStop(sidebarId);
    isStoppingRef.current = false;

    if (specialistAgentId === 'SHOPPEE' || modePillar === 'SHOPPEE') {
        reportShoppeeAgentFinished();
    }

    // Refresh server-authoritative usage summary
    if (chatIdentity.userId && chatIdentity.projectId) {
        refreshUsageSummary(effectiveTurnSessionId || activeSessionId || undefined).catch(() => {});
    }

    if (unsubscribe) {
        unsubscribe();
    }

    if (typeof (turnStreamBuffer as any).endStream === 'function') {
        (turnStreamBuffer as any).endStream();
    }
    turnStreamBuffer.reset();

    // Auto-invocation for queued comments (do not auto-advance if user explicitly stopped)
    if (!wasStopping && pendingCommentsRef.current.length > 0) {
        const nextComment = popNextQueuedComment();
        if (nextComment) {
            const remainingQueueCount = pendingCommentsRef.current.length;
            setTimeout(() => handleSend(nextComment.text, nextComment.blocks, {
                fromQueue: true,
                remainingQueueCount,
            }), 500);
        }
    }

    // Post-turn linter auto-fix loop (skip on stopped or errored turns)
    const lastPromptWasLintReport = prompt.startsWith('[Arc Lint Report');
    if (!wasStopping && !turnFailed && !lastPromptWasLintReport && pendingCommentsRef.current.length === 0) {
        (async () => {
            const lintReport = await postTurnLinter.runAndGetReport();
            if (lintReport) {
                console.log('[Linter] Issues found, triggering auto-fix loop.');
                setTimeout(() => handleSend(lintReport), 600);
            }
        })();
    }

    // VCS Auto-commit & turn diff tracking
    if (!wasStopping && autoCommitEnabled && prompt.trim() && userMessageId) {
        autoCommitVCS(prompt, userMessageId, streamingMsgIdRef.current, preTurnCommitId);
    }
    streamingMsgIdRef.current = null;
}
