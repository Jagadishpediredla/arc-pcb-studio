import { useEffect } from 'react';
import {
    healingRegistry,
    generateErrorSignature,
    formatSteeringAutoHealPrompt,
    formatDiagnosticInputPrompt,
} from '../../../utils/generativeUiHealing';
import { arcToast } from '../../../utils/toast';

export interface UseChatAutoHealOptions {
    isActive?: boolean;
    handleSend: (text: string, blocks?: any[]) => void | Promise<void>;
    handleAddToQueue: (text: string) => Promise<void>;
    isLoading: boolean;
}

export function useChatAutoHeal({
    isActive = true,
    handleSend,
    handleAddToQueue,
    isLoading,
}: UseChatAutoHealOptions): void {

    useEffect(() => {
        if (!isActive) return;
        const handleRemoteRequest = (e: CustomEvent) => {
            const { text, blocks } = e.detail || {};
            if (text || (Array.isArray(blocks) && blocks.length > 0)) handleSend(text || "", blocks);
        };

        window.addEventListener('remote-chat-request' as any, handleRemoteRequest);
        return () => window.removeEventListener('remote-chat-request' as any, handleRemoteRequest);
    }, [handleSend, isActive]);

    // Auto-Heal Listener: Automatically catch failed UI render blocks (<viz>, <chart>, <html_render>, <mermaid>)
    // and route based on agent lifecycle:
    // 1. If agent is currently active/streaming (isLoading === true):
    //    inject into agent's active comment/steering queue so agent self-heals in its next turn without interrupting user.
    // 2. If agent has completed/idle (isLoading === false):
    //    populate diagnostic error into chat input box for user review WITHOUT auto-sending (prevents race conditions / infinite loops).
    // Loop prevention: 1 attempt max per error signature cache.
    useEffect(() => {
        if (!isActive) return;
        const handleAutoHealRender = (e: any) => {
            const { error, rawSnippet, type, manual, signature: customSignature } = e.detail || {};
            if (!error) return;

            const lower = String(error).toLowerCase();
            if (
                lower.includes('resizeobserver') ||
                lower.includes('undelivered') ||
                lower.includes('loop limit exceeded') ||
                lower.includes('plugins') ||
                lower.includes('__tauri_internals__') ||
                lower.includes('mcp-bridge')
            ) {
                return;
            }

            const signature = customSignature || generateErrorSignature(type, rawSnippet, error);

            // Deduplication & loop prevention: strictly limit automatic heals to 1 per signature
            if (!manual && !healingRegistry.canAutoHeal(signature, 1)) {
                console.warn('[AutoHeal] Skipping: Maximum auto-heal attempts reached for signature:', signature);
                return;
            }

            if (!manual) {
                healingRegistry.recordAttempt(signature);
            }

            console.log(`[AutoHeal] Handling render failure (isLoading=${isLoading}, manual=${Boolean(manual)}):`, type, error);

            if (isLoading) {
                // Agent is currently streaming/working:
                // Dispatch directly into active comment/steering queue
                const steeringPrompt = formatSteeringAutoHealPrompt({ error, rawSnippet, type });
                void handleAddToQueue(steeringPrompt);
                arcToast.info('Render issue queued for agent self-healing');
            } else {
                // Agent has already completed/idle:
                // Populate into chat input area for user review, DO NOT auto-send to prevent race conditions!
                const diagnosticPrompt = formatDiagnosticInputPrompt({ error, rawSnippet, type });
                window.dispatchEvent(new CustomEvent('chat-prefill-input', {
                    detail: {
                        text: diagnosticPrompt,
                        autoSend: false, // CRITICAL: NEVER auto-send when idle
                        replace: false,
                        source: 'auto-heal'
                    }
                }));
                arcToast.info(
                    manual ? 'Diagnostic details added to chat input' : 'Render issue detected. Diagnostic details added to chat input for review'
                );
            }
        };

        window.addEventListener('arc-auto-heal-render' as any, handleAutoHealRender);
        return () => window.removeEventListener('arc-auto-heal-render' as any, handleAutoHealRender);
    }, [handleAddToQueue, isLoading, isActive]);
}
