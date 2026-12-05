/**
 * resolveActiveProvider.ts
 *
 * Resolves the active model and routes inference directly through Arc Cloud Engine
 * (which securely owns all provider connections, API keys, and routing).
 */

import { CloudFallbackAdapter } from './CloudFallbackAdapter';
import { serverConfig } from '../../serverConfig';
import type { IBYOKProviderClient } from '../types';

export interface ActiveProviderResolution {
    provider: IBYOKProviderClient;
    model: string;
    providerName: string;
}

export function resolveProviderForModel(modelId: string, explicitProvider?: string): string {
    if (explicitProvider && explicitProvider.trim()) {
        return explicitProvider.trim().toLowerCase();
    }
    const m = (modelId || '').trim();
    if (m.startsWith('deepseek-ai/') || m.startsWith('nvidia/') || m.startsWith('zai-org/')) {
        return 'river';
    }
    if (!m.includes('/') && m.includes(':free')) {
        return 'tokenharbor';
    }
    return 'openrouter';
}

export async function resolveActiveBYOKProvider(sessionId?: string): Promise<ActiveProviderResolution> {
    let selectedModel = '';
    let explicitProvider: string | undefined;

    try {
        const [{ useModelStore }, { getDefaultModel }] = await Promise.all([
            import('../../../store/ModelStore'),
            import('../../modelStore'),
        ]);
        const state = useModelStore.getState();
        selectedModel = state.selectedModel || getDefaultModel() || '';
        const matched = state.availableModels.find((m) => m.id === selectedModel);
        explicitProvider = matched?.provider;
    } catch {
        // Fallback for isolated non-store environments
    }

    if (!selectedModel) {
        selectedModel = 'meta/muse-spark-1.3-contributor';
    }

    const activeProvider = resolveProviderForModel(selectedModel, explicitProvider);

    const client = new CloudFallbackAdapter({
        cloudUrl: serverConfig.getActiveBaseUrl(),
        conversationId: sessionId || 'subagent-session',
        defaultModel: selectedModel
    });

    return {
        provider: client,
        model: selectedModel,
        providerName: activeProvider,
    };
}
