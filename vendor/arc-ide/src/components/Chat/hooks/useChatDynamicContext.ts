import { useRef, useEffect } from 'react';
import { ChatMessage } from '../../../types';
import { updateHistoryContext, updateMemoryContext } from '../../../services/contextWindowStore';

export interface UseChatDynamicContextOptions {
    history: ChatMessage[];
}

export interface UseChatDynamicContextReturn {
    pendingDynamicSkillsRef: React.MutableRefObject<Array<{ name: string; location: string; description: string }>>;
    pendingDynamicMCPRef: React.MutableRefObject<Array<{ name: string; description: string; toolCount: number }>>;
}

export function useChatDynamicContext({
    history,
}: UseChatDynamicContextOptions): UseChatDynamicContextReturn {
    const pendingDynamicSkillsRef = useRef<Array<{ name: string; location: string; description: string }>>([]);
    const pendingDynamicMCPRef = useRef<Array<{ name: string; description: string; toolCount: number }>>([]);

    useEffect(() => {
        const handleNewSkillCreated = (e: any) => {
            if (e.detail?.skill) {
                pendingDynamicSkillsRef.current.push({
                    name: e.detail.skill.name,
                    location: e.detail.skill.location,
                    description: e.detail.skill.description
                });
            }
        };

        const handleMcpUpdated = (e: any) => {
            if (e.detail?.name) {
                pendingDynamicMCPRef.current.push({
                    name: e.detail.name,
                    description: e.detail.config?.description || e.detail.name,
                    toolCount: e.detail.toolCount || 0
                });
            }
        };

        window.addEventListener('arc-new-skill-created', handleNewSkillCreated);
        window.addEventListener('arc-mcp-server-updated', handleMcpUpdated);

        return () => {
            window.removeEventListener('arc-new-skill-created', handleNewSkillCreated);
            window.removeEventListener('arc-mcp-server-updated', handleMcpUpdated);
        };
    }, []);

    // Sync history & memory text to context store on history change
    useEffect(() => {
        if (!history || history.length === 0) {
            updateHistoryContext('');
            updateMemoryContext('');
            return;
        }

        let historyText = '';
        let memoryText = '';

        history.forEach(m => {
            const chatContent = m.parts?.map(p => (p as any).content || (p as any).text || '').join('') || m.text || '';
            historyText += chatContent + '\n';

            if (m.blocks && m.blocks.length > 0) {
                m.blocks.forEach(b => {
                    memoryText += (b.content || '') + '\n';
                });
            }
        });

        updateHistoryContext(historyText);
        updateMemoryContext(memoryText);
    }, [history]);

    return {
        pendingDynamicSkillsRef,
        pendingDynamicMCPRef,
    };
}
