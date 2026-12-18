import { MessagePart, AgentStep } from '../../../types';
import { reportShoppeeToolStart, reportShoppeeToolEnd } from '../../ArcWorld/storefront/services/shoppeeActivityBus';
import { isVoiceResponseStep } from '../tools/voiceStepUtils';

const SHOPPEE_TOOLS = new Set([
    'search_products',
    'get_product_details',
    'manage_cart',
    'compare_products',
    'manage_bom',
    'manage_inventory',
    'shoppee_component_intel',
    'show_ui_modal',
    'get_related_products',
    'scrape_url',
]);

const EXECUTION_TOOLS = new Set([
    'manage_arduino_sketch',
    'compile_arduino_sketch',
    'upload_arduino_sketch',
    'arduino_cli',
    'run_terminal_command',
    'execute_shell_command',
    'execute_command',
    'manage_serial',
]);

export function normalizeToolArgs(value: any): any {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value ?? null;
    return Object.keys(value).sort().reduce((acc, key) => {
        acc[key] = value[key];
        return acc;
    }, {} as Record<string, any>);
}

export function hasMeaningfulToolArgs(value: any): boolean {
    if (!value || typeof value !== 'object') return value !== undefined && value !== null && value !== '';
    return Object.keys(value).length > 0;
}

export function determineToolStatus(toolName: string, result: any): 'complete' | 'failed' {
    let status: 'complete' | 'failed' = 'complete';

    if (result) {
        const resultStr = typeof result === 'string' ? result : JSON.stringify(result);
        const lowerResult = resultStr.toLowerCase();

        if (EXECUTION_TOOLS.has(toolName)) {
            if (
                lowerResult.includes('failed') || 
                lowerResult.includes('compile error') || 
                lowerResult.includes('error during') || 
                lowerResult.includes('error:') ||
                lowerResult.includes('fatal error occurred') ||
                lowerResult.includes("can't open sketch") ||
                lowerResult.includes('error occurred')
            ) {
                status = 'failed';
            }
        } else {
            const trimmed = resultStr.trim().toLowerCase();
            if (trimmed.startsWith('error:') || trimmed.startsWith('error ') || trimmed.startsWith('failure:')) {
                status = 'failed';
            }
        }

        if (typeof result === 'object') {
            if (result.success === false || result.status === 'failed' || result.status === 'error') {
                status = 'failed';
            }
        }
    }

    return status;
}

export function upsertToolStep(
    messageParts: MessagePart[],
    toolStep: AgentStep,
    partsOrderCounter: { current: number }
): void {
    const invocationId = toolStep.id || toolStep.details?.invocationId;
    const toolName = toolStep.tool;
    const argsSignature = JSON.stringify(normalizeToolArgs(toolStep.details?.args ?? null));
    const fingerprint = `${toolName}:${argsSignature}`;

    if (toolName && SHOPPEE_TOOLS.has(toolName)) {
        if (toolStep.status === 'running') {
            reportShoppeeToolStart(toolName, toolStep.details?.args);
        } else if (toolStep.status === 'complete' || toolStep.status === 'failed') {
            reportShoppeeToolEnd(toolName, toolStep.details?.args, toolStep.details?.result, toolStep.status === 'failed');
        }
    }

    // Ensure step has ID
    if (!toolStep.id && invocationId) toolStep.id = invocationId;
    if (!toolStep.id) {
        let hash = 0;
        for (let i = 0; i < fingerprint.length; i++) {
            hash = ((hash << 5) - hash) + fingerprint.charCodeAt(i);
            hash = hash & hash;
        }
        toolStep.id = `fp_${Math.abs(hash).toString(36)}`;
    }

    // Search existing tool groups
    for (let i = 0; i < messageParts.length; i++) {
        const part = messageParts[i];
        if (part.type !== 'tool_group') continue;

        const group = part as any;
        let sIdx = group.steps.findIndex((s: any) => (
            Boolean(invocationId && s.id && (
                s.id === invocationId ||
                s.details?.invocationId === invocationId ||
                s.details?.invocation_id === invocationId
            ))
        ));

        if (sIdx === -1 && toolStep.status !== 'running' && hasMeaningfulToolArgs(toolStep.details?.args)) {
            sIdx = group.steps.findIndex((s: any) => (
                s.tool === toolName &&
                s.status === 'running' &&
                JSON.stringify(normalizeToolArgs(s.details?.args ?? null)) === argsSignature
            ));
        }

        if (sIdx === -1 && toolStep.status !== 'running') {
            sIdx = group.steps.findIndex((s: any) => s.tool === toolName && s.status === 'running');
        }

        if (sIdx !== -1) {
            const existing = group.steps[sIdx];
            const startTime = existing.details?.startedAt || existing.startedAt || existing.timestamp || Date.now();
            const realDurationMs = Math.max(1, Date.now() - startTime);

            group.steps[sIdx] = {
                ...existing,
                ...toolStep,
                passIndex: existing.passIndex ?? toolStep.passIndex,
                title: (toolStep.status !== 'running' && existing.title) ? existing.title : toolStep.title,
                timestamp: existing.timestamp || Date.now(),
                details: {
                    ...existing.details,
                    ...(toolStep.details || {}),
                    args: (toolStep.details?.args && Object.keys(toolStep.details.args).length > 0) ? toolStep.details.args : (existing.details?.args || {}),
                    durationMs: toolStep.details?.durationMs ?? realDurationMs,
                },
            };
            if (invocationId && existing.id !== invocationId) {
                group.steps[sIdx].id = invocationId;
            }
            return;
        }
    }

    if (!toolStep.id) {
        toolStep.id = `tool_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        if (!toolStep.details) toolStep.details = {};
        toolStep.details.invocationId = toolStep.id;
    }

    // Voice responses always render as individual standalone cards (never grouped with tools).
    // Enforce:
    // 1. Never render back-to-back voice cards without non-voice tool work in between.
    // 2. Never render more than 3 voice cards for a single user input.
    const incomingIsVoice = isVoiceResponseStep(toolStep);
    if (incomingIsVoice) {
        const resultStr =
            typeof toolStep.details?.result === 'string'
                ? toolStep.details.result
                : JSON.stringify(toolStep.details?.result || '');
        if (resultStr.includes('CRITICAL VIOLATION [') || resultStr.includes('WARNING [BLOCKED')) {
            return;
        }

        let existingVoiceGroupCount = 0;
        for (const p of messageParts) {
            if (
                p.type === 'tool_group' &&
                Array.isArray((p as any).steps) &&
                (p as any).steps.some((s: AgentStep) => isVoiceResponseStep(s))
            ) {
                existingVoiceGroupCount++;
            }
        }
        if (existingVoiceGroupCount >= 3) {
            return;
        }

        // If the most recent tool_group in messageParts is already a voice step (no non-voice tools ran since),
        // suppress the rapid back-to-back duplicate card.
        for (let i = messageParts.length - 1; i >= 0; i--) {
            const p = messageParts[i];
            if (p.type === 'tool_group' && Array.isArray((p as any).steps) && (p as any).steps.length > 0) {
                const lastIsVoice = (p as any).steps.some((s: AgentStep) => isVoiceResponseStep(s));
                if (lastIsVoice) {
                    return;
                }
                break;
            }
        }
    }

    if (!incomingIsVoice) {
        // Consolidate all non-voice tool steps into a single unified tool_group across the turn
        for (let i = messageParts.length - 1; i >= 0; i--) {
            const p = messageParts[i];
            if (p.type === 'tool_group' && Array.isArray((p as any).steps)) {
                const groupHasVoice = (p as any).steps.some((s: AgentStep) => isVoiceResponseStep(s));
                if (!groupHasVoice) {
                    (p as any).steps.push({ ...toolStep });
                    return;
                }
            }
        }
    }

    messageParts.push({
        type: 'tool_group',
        steps: [{ ...toolStep }],
        order: partsOrderCounter.current++,
    });
}

export function completeToolPart(
    messageParts: MessagePart[],
    toolName: string,
    result: any,
    invocationId: string | undefined,
    partsOrderCounter: { current: number }
): void {
    const status = determineToolStatus(toolName, result);

    upsertToolStep(
        messageParts,
        {
            id: invocationId,
            tool: toolName,
            status,
            details: { result, invocationId },
            timestamp: Date.now(),
            type: 'tool',
            title: toolName.replace(/_/g, ' '),
        } as any,
        partsOrderCounter
    );
}
