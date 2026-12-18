import { AgentStep } from '../../../types';
import { SubAgentDraft } from '../../../services/agents/orchestration/SubAgentDraftManager';
import { extractActiveToolTitle } from '../../../services/tools/toolTitleSchema';

export interface DeriveChatActivityLabelInput {
    isActivelyStreaming: boolean;
    messageSteps?: AgentStep[];
    messageParts?: any[];
    activeSubAgentDraft?: SubAgentDraft;
}

function formatSpecialistPrefix(specialist?: string): string {
    const clean = (specialist || '').trim();
    if (!clean) return 'Sub-Agent';
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
}

export function deriveChatActivityLabel({
    isActivelyStreaming,
    messageSteps,
    messageParts,
    activeSubAgentDraft,
}: DeriveChatActivityLabelInput): string {
    if (!isActivelyStreaming) return '';

    const allSteps: any[] = [];
    if (Array.isArray(messageSteps)) allSteps.push(...messageSteps);
    if (Array.isArray(messageParts)) {
        for (const part of messageParts) {
            if (part?.type === 'tool_group' && Array.isArray(part.steps)) {
                allSteps.push(...part.steps);
            }
        }
    }

    const runningStep = allSteps
        .slice()
        .reverse()
        .find((s) => s?.status === 'running' || s?.status === 'pending');

    if (runningStep) {
        const args = runningStep.details?.args || {};
        const toolName = runningStep.tool || runningStep.name || '';

        if (
            (toolName === 'manage_subagents' || toolName === 'call_specialist_agent') &&
            activeSubAgentDraft &&
            activeSubAgentDraft.status === 'running' &&
            activeSubAgentDraft.toolSteps.length > 0
        ) {
            const latestSubStep = activeSubAgentDraft.toolSteps[activeSubAgentDraft.toolSteps.length - 1];
            const subDesc = (latestSubStep?.description || '').trim();
            if (subDesc) {
                return `${formatSpecialistPrefix(activeSubAgentDraft.specialist)}: ${subDesc}`;
            }
        }

        const explicitFromArgs = extractActiveToolTitle(args);
        if (explicitFromArgs) {
            return explicitFromArgs;
        }

        const stepTitle = typeof runningStep.title === 'string' ? runningStep.title.trim() : '';
        if (stepTitle) {
            return stepTitle;
        }

        const p =
            args.path ||
            args.file_path ||
            args.filename ||
            args.file ||
            args.sch_path ||
            args.pcb_path ||
            args.query;
        const fname = p ? String(p).split(/[\\/]/).pop() : '';

        if (toolName === 'write_file' || toolName === 'edit_file') {
            const lines = typeof args.content === 'string' ? args.content.split('\n').length : 0;
            return lines > 0 ? `Writing ${fname || 'file'} (${lines} lines)` : `Editing ${fname || 'file'}`;
        }
        if (toolName === 'compile_sketch' || toolName === 'arduino_cli') {
            return `Compiling firmware (${args.board || 'ESP32-S3'})`;
        }
        if (toolName === 'datasheet_hunter' || toolName === 'search_datasheet') {
            return `Searching datasheet (${args.part_number || args.query || 'IC'})`;
        }
        if (toolName === 'memx_tool') {
            return 'Querying MEMX knowledge capsule';
        }
        if (toolName === 'ecad_connect_wire') {
            return args.net_name
                ? `Wiring Net ${args.net_name} (${args.ref || ''}:${args.pin || ''})`
                : 'Connecting schematic wires';
        }
        if (toolName === 'ecad_place_component') {
            return `Placing ${args.ref || ''} (${args.value || args.lib_id || 'part'})`;
        }
        if (toolName === 'ecad_run_erc' || toolName === 'ecad_run_drc') {
            return toolName === 'ecad_run_erc'
                ? 'Running Electrical Rules Check'
                : 'Running Design Rules Check';
        }
        if (toolName === 'call_specialist_agent' || toolName === 'manage_subagents') {
            return `Delegating to ${args.specialist || 'specialist'} sub-agent`;
        }
        if (fname) return `${toolName.replace(/_/g, ' ')} · ${fname}`;
        return toolName ? toolName.replace(/_/g, ' ') : 'Thinking';
    }

    if (activeSubAgentDraft && activeSubAgentDraft.status === 'running') {
        const prefix = formatSpecialistPrefix(activeSubAgentDraft.specialist);
        const latestSubStep = activeSubAgentDraft.toolSteps[activeSubAgentDraft.toolSteps.length - 1];
        if (latestSubStep?.description) {
            return `${prefix}: ${latestSubStep.description}`;
        }
        return `${prefix} · Thinking`;
    }

    return 'Thinking';
}
