import { CloudFallbackAdapter } from './CloudFallbackAdapter';
import { serverConfig } from '../../serverConfig';
import type { IBYOKProviderClient } from '../types';

let globalCloudClient: IBYOKProviderClient | null = null;

export const BYOK_PROVIDER_DEFAULTS: Record<'openrouter' | 'tokenharbor' | 'river', any> = {
    openrouter: { provider: 'openrouter', apiKey: '', defaultModel: 'deepseek/deepseek-v3.2' },
    tokenharbor: { provider: 'tokenharbor', apiKey: '', defaultModel: 'deepseek-v4.1-flash:free' },
    river: { provider: 'river', apiKey: '', baseUrl: '', defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash' }
};

export function getDefaultBYOKProvider(): IBYOKProviderClient {
    if (globalCloudClient) {
        return globalCloudClient;
    }
    globalCloudClient = new CloudFallbackAdapter({
        cloudUrl: serverConfig.getActiveBaseUrl(),
        defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash'
    });
    return globalCloudClient;
}
