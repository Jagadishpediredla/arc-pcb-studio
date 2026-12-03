import { ContentBlock } from '../utils/tokenization';
export type { ContentBlock };
import { localADK } from './local_adk';

/**
 * Creates reference-based ContentBlocks for serial, output, and chat history.
 * Writes large raw buffers to disk (.arc/logs/ or .adk/sessions/) and passes 
 * disk paths and metadata instructions to LLM prompts to prevent context window bloat.
 */
export async function createSerialLogReference(logs: string[]): Promise<ContentBlock> {
    const lines = logs || [];
    let logPath = 'serial_monitor.log';

    try {
        const root = await localADK.getCurrentDirectory();
        if (root) {
            const logsDir = `${root}\\.arc\\logs`;
            if (!(await localADK.fileExists(logsDir))) {
                await localADK.createFile(logsDir, 'folder').catch(() => {});
            }
            logPath = `${logsDir}\\serial_monitor.log`;
            await localADK.saveFile(logPath, lines.join('\n')).catch(() => {});
        }
    } catch (e) {
        console.warn('[ReferenceContext] Failed to write serial log to disk, using relative path:', e);
    }

    return {
        type: 'serial',
        label: '@serial',
        content: `[Reference Serial Log: "${logPath}"] (${lines.length} lines captured). The assistant should inspect this log file on disk using read_file or grep tools rather than dumping raw log streams into context.`,
        metadata: {
            source: 'terminal',
            path: logPath,
            lineCount: lines.length
        }
    };
}

export async function createOutputLogReference(logs: string[]): Promise<ContentBlock> {
    const lines = logs || [];
    let logPath = 'build_output.log';

    try {
        const root = await localADK.getCurrentDirectory();
        if (root) {
            const logsDir = `${root}\\.arc\\logs`;
            if (!(await localADK.fileExists(logsDir))) {
                await localADK.createFile(logsDir, 'folder').catch(() => {});
            }
            logPath = `${logsDir}\\build_output.log`;
            await localADK.saveFile(logPath, lines.join('\n')).catch(() => {});
        }
    } catch (e) {
        console.warn('[ReferenceContext] Failed to write build output log to disk, using relative path:', e);
    }

    return {
        type: 'terminal-output',
        label: '@output',
        content: `[Reference Build Output: "${logPath}"] (${lines.length} lines captured). The assistant should inspect this build output file on disk using read_file or grep tools if compiler diagnostics or tool errors are needed.`,
        metadata: {
            source: 'terminal',
            path: logPath,
            lineCount: lines.length
        }
    };
}

export async function createChatHistoryReference(session: {
    id: string;
    name: string;
    project_id?: string;
    agent?: string;
}): Promise<ContentBlock> {
    let sessionPath = `session_${session.id}.json`;

    try {
        const root = await localADK.getCurrentDirectory();
        if (root) {
            sessionPath = `${root}\\.adk\\sessions\\${session.id}\\session.json`;
        }
    } catch (e) {
        console.warn('[ReferenceContext] Failed to resolve session path:', e);
    }

    const persona = getSessionPersona(session);
    const title = session.name || 'Chat';
    const agent = persona.label;
    const proj = session.project_id || 'active';

    return {
        type: 'chat',
        label: `@chat: ${title.length > 20 ? title.substring(0, 17) + '...' : title}`,
        content: `[Reference Conversation History: "${sessionPath}"] (Title: "${title}", Session ID: "${session.id}", Project: "${proj}", Agent: "${agent}"). The assistant can read this conversation log file on disk using read_file if historical context or earlier decisions are required.`,
        metadata: {
            source: 'chat',
            path: sessionPath,
            sessionId: session.id,
            projectId: proj,
            agent
        }
    };
}

export function getSessionPersona(session: { project_id?: string; name?: string }) {
    const pid = (session.project_id || '').toLowerCase();
    const name = (session.name || '').toLowerCase();

    if (pid.includes('::__office__') || pid.includes('office') || name.includes('[office]') || name.includes('office')) {
        return { icon: 'article', label: 'Office', color: '#c084fc' };
    }
    if (pid.includes('::__shoppee__') || pid.includes('shoppee') || pid.includes('shopping') || name.includes('[shoppee]') || name.includes('shopee')) {
        return { icon: 'shopping_bag', label: 'Shopee', color: '#fbbf24' };
    }
    if (pid.includes('pico') || name.includes('pico')) {
        return { icon: 'memory', label: 'Pico', color: '#ec4899' };
    }
    return { icon: 'code', label: 'Code', color: '#38bdf8' };
}
