import { adkClient } from './adk/adkClient';
import { serverConfig } from './serverConfig';

export interface SystemHealth {
    core: 'online' | 'offline';
    rag: 'online' | 'offline' | 'degraded';
    isReady: boolean;
}

class HealthService {
    /**
     * Get the current unified health of the industrial engine.
     */
    async getStatus(): Promise<SystemHealth> {
        try {
            const health = await adkClient.healthCheck();
            if (!health) {
                return { core: 'offline', rag: 'offline', isReady: false };
            }

            return {
                core: health.services.core,
                rag: health.services.rag,
                isReady: health.services.core === 'online' && health.services.rag === 'online'
            };
        } catch (error) {
            return { core: 'offline', rag: 'offline', isReady: false };
        }
    }

    /**
     * Throw an error with a hint if RAG (Python) is offline.
     */
    async assertRagReady(): Promise<void> {
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 1200);
            const res = await fetch(`${serverConfig.getMemxFactoryUrl()}/api/v1/health`, { method: 'GET', signal: controller.signal });
            clearTimeout(timeout);
            if (res.ok) return;
        } catch {}
        throw new Error("Intelligence Engine (Python) is offline. This feature requires the semantic background service to be running.");
    }
}

export const healthService = new HealthService();
