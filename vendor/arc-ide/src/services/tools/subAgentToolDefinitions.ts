/**
 * Sub-Agent Authentic Tool Definitions Barrel
 * Domain-separated under `./definitions/subAgents/`.
 */
import { withRequiredToolTitleParameters } from './toolTitleSchema';

export { AUTHENTIC_BROWSER_TOOLS } from './browserToolDefinitions';
export const AUTHENTIC_WEB_TOOLS = withRequiredToolTitleParameters([
    {
        name: 'web_search',
        description: 'Search public web sources using the local unlimited browser engine with Arc Cloud and local fallback.',
        parameters: {
            type: 'object', required: ['query'],
            properties: {
                query: { type: 'string', minLength: 1, maxLength: 2000 },
                maxResults: { type: 'integer', minimum: 1, maximum: 10 }
            }
        }
    },
    {
        name: 'web_fetch',
        description: 'Extract readable content from a public URL using the local browser engine with Arc Cloud and local fallback.',
        parameters: {
            type: 'object', required: ['url'],
            properties: {
                url: { type: 'string', minLength: 1, maxLength: 4096 },
                maxLength: { type: 'integer', minimum: 100, maximum: 50000 }
            }
        }
    },
    {
        name: 'deep_web_search',
        description: 'Unlimited grounded web research via the background Arc Browser (Google AI Mode / AI Overview, citations, organic results, and direct PDF datasheets). Pass mode="circuit_design" for mission-critical datasheet-grounded KiCad 9 circuit JSON research.',
        parameters: {
            type: 'object', required: ['query'],
            properties: {
                query: { type: 'string', minLength: 1, maxLength: 6000 },
                mode: { type: 'string', enum: ['general', 'circuit_design', 'circuit'] }
            }
        }
    },
    {
        name: 'deep_web_fetch',
        description: 'Fetch live JS-rendered documentation or articles via the background Arc Browser and return structured Markdown.',
        parameters: {
            type: 'object', required: ['url'],
            properties: {
                url: { type: 'string', minLength: 1, maxLength: 4096 },
                maxLength: { type: 'integer', minimum: 100, maximum: 50000 }
            }
        }
    }
], { requireTitle: true });
export {
    AUTHENTIC_HARDWARE_DEBUG_TOOLS,
    AUTHENTIC_SHOPPEE_TOOLS,
} from './definitions/subAgents/hardwareShopeeTools';
export {
    AUTHENTIC_ECAD_TOOLS,
    AUTHENTIC_CIRCUIT_TOOLS,
} from './definitions/subAgents/ecadTools';
export {
    AUTHENTIC_OFFICE_TOOLS,
    AUTHENTIC_KNOWLEDGE_TOOLS,
    AUTHENTIC_MEDIA_TOOLS,
    AUTHENTIC_UI_NAVIGATION_TOOLS,
    AUTHENTIC_MCAD_TOOLS,
} from './definitions/subAgents/workspaceAgentTools';
