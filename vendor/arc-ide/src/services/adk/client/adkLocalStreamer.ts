import { AgentRuntimeLoop } from '../../agents/core/AgentRuntimeLoop';
import { createDefaultStopHooks } from '../../agents/core/StopHooks';
import { CloudFallbackAdapter } from '../../agents/core/CloudFallbackAdapter';
import { getArcSystemPrompt } from '../../ai/systemPrompt';
import { skillsService } from '../../skills/skillsService';
import { buildMemoryReadPathInstructions, projectMemoryStore } from '../../memory';
import { toolDirectoryService } from '../../tools/toolDirectoryService';
import { isExplicitToolErrorText } from '../../agents/core/ExecutionPolicyGuard';
import { resolveImageAsBase64, extractImagePathsFromText } from '../../../utils/imageResolver';
import { cloudAudioPlayer } from '../../voice/cloudAudioPlayer';
import { getStoredGoogleTtsSpeed, getStoredGoogleTtsVoice } from '../../voice/cloudTtsPreferences';
import { isEchoAgentActive } from '../../voice/echoContextBuilder';
import { buildLocalActiveToolDefinitions, buildPicoWorkspaceToolDefinitions, resolveLocalAgentToolNames } from './localToolDefinitions';
import { withRequiredToolTitleParameters } from '../../tools/toolTitleSchema';
import type { IToolExecutor, ModelMessage, ToolDefinition, AgentProgressEvent, MessageContentPart } from '../../agents/types';
import { AdkEndpointManager } from './adkEndpointManager';
import { AdkSocketManager } from './adkSocketManager';
import { AdkCloudStreamer } from './adkCloudStreamer';
import {
    AdkChatRequest,
    AdkStreamHandlers,
    AdkStreamComplete,
    AdkJobUsage,
} from './adkTypes';

// Ephemeral runtime prompt cache: lives ONLY while the application is running.
// Cleared automatically on app close or restart so code/tool changes take effect immediately!
const runtimeSessionPromptCache = new Map<string, string>();

// Clean up any legacy persistent localStorage prompt keys from previous versions
if (typeof localStorage !== 'undefined') {
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('arc:kv_sys_prompt:')) {
                localStorage.removeItem(k);
            }
        }
    } catch {}
}

export { buildLocalActiveToolDefinitions, resolveLocalAgentToolNames };

export class AdkLocalStreamer {
    private endpointManager: AdkEndpointManager;
    private socketManager: AdkSocketManager;
    private cloudStreamer: AdkCloudStreamer;

    constructor(
        endpointManager: AdkEndpointManager,
        socketManager: AdkSocketManager,
        cloudStreamer: AdkCloudStreamer
    ) {
        this.endpointManager = endpointManager;
        this.socketManager = socketManager;
        this.cloudStreamer = cloudStreamer;
    }

    public async streamChat(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        const identity = this.endpointManager.resolveIdentity(request);
        if (!identity.userId) {
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-request-login'));
            }
            throw new Error('Authentication required. Please sign in with your Arc account to use Arc AI.');
        }

        const invocationId = request.invocationId || ((typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
            ? crypto.randomUUID()
            : `chat_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

        console.log(`[Arc-Bridge] [${request.sessionId || 'session'}] 🚀 Starting stream turn (inv: ${invocationId})`);

        // PURE LOCAL ORCHESTRATION ENGINE WITH CLOUD MODEL SYNC
        // All tool execution and multi-turn loops run locally in Arc IDE against Cloud models.
        return this.executeLocalAgentLoop(request, handlers, invocationId, signal);
    }

    /**
     * Pure Local Agent Runtime Loop (0ms Local Tool Execution & Pure Inference)
     * All 21 core tools run locally in Arc IDE with zero orchestration in Go.
     */
    public async executeLocalAgentLoop(
        request: AdkChatRequest,
        handlers: AdkStreamHandlers,
        invocationId: string,
        signal?: AbortSignal
    ): Promise<AdkStreamComplete> {
        this.socketManager.updateConnectionState('connected');
        handlers.onStart?.();

        const { getDefaultModel } = await import('../../modelStore');
        const modelName = 'meta/muse-spark-1.3-contributor';
        const providerName = 'openrouter';

        // Arc IDE client routes 100% of inference directly to Arc Cloud Engine
        const identity = this.endpointManager.resolveIdentity(request);
        const fbToken = await this.endpointManager.getFirebaseIdToken();
        const cloudInferenceClient = new CloudFallbackAdapter({
            cloudUrl: this.endpointManager.baseUrl,
            firebaseIdToken: fbToken || undefined,
            userEmail: identity.userEmail || undefined,
            conversationId: request.sessionId || invocationId,
            defaultModel: modelName
        });

        const echoEnabled = request.echoAgentEnabled ?? isEchoAgentActive();
        if (echoEnabled) {
            cloudAudioPlayer.setActiveSession(request.sessionId);
        }

        // Detect specialist tab turns so OFFICE, PICO, SHOPPEE, KNOWLEDGE (incl. DATACORE alias)
        // run with strict isolation on the identical AgentRuntimeLoop backend.
        const rawRequestedSpecialist = String(request.specialist || request.mode || '').trim().toUpperCase();
        const requestedSpecialist = rawRequestedSpecialist === 'DATACORE' ? 'KNOWLEDGE' : rawRequestedSpecialist;
        const isSpecialistMode = ['OFFICE', 'PICO', 'SHOPPEE', 'KNOWLEDGE'].includes(requestedSpecialist);

        let specialistSystemPrompt = '';
        let picoStageContext = '';
        let picoPlacementFile: string | undefined;
        let activeToolNames: string[];
        let toolDefs: ToolDefinition[];

        if (isSpecialistMode) {
            const [specialistsMod, { UPDATE_PLAN_TOOL }, { RUN_SCRIPT_TOOL }] = await Promise.all([
                import('../../agents/specialists'),
                import('../../agents/orchestration/SubAgentDispatcher'),
                import('../../agents/orchestration/ProgrammaticSandbox'),
            ]);
            let domainTools: ToolDefinition[] = [];
            if (requestedSpecialist === 'OFFICE') {
                specialistSystemPrompt = specialistsMod.OFFICE_SYSTEM_PROMPT;
                domainTools = specialistsMod.OFFICE_TOOLS;
            } else if (requestedSpecialist === 'PICO') {
                specialistSystemPrompt = specialistsMod.PICO_SYSTEM_PROMPT;
                const { PICO_MINIMAL_ORCHESTRATOR_TOOLS, PICO_DEEP_SEARCH_TOOL, PICO_DEEP_FETCH_TOOL, SCHEMATIC_STAGE_TOOLS, PCB_STAGE_TOOLS } =
                    await import('../../agents/specialists/picoTools');
                const workspaceEcadTools = specialistsMod.PICO_TOOLS
                    .filter(tool => tool.name === 'ecad_create_schematic');
                const schematicSnip = SCHEMATIC_STAGE_TOOLS.find(tool => tool.name === 'ecad_snip_view');
                domainTools = [
                    ...PICO_MINIMAL_ORCHESTRATOR_TOOLS,
                    ...buildPicoWorkspaceToolDefinitions(),
                    ...workspaceEcadTools,
                    PICO_DEEP_SEARCH_TOOL,
                    PICO_DEEP_FETCH_TOOL,
                ];
                if (schematicSnip) domainTools.push(schematicSnip);
                // A user-requested checkpoint should have its native tools before the first model call.
                const userPrompt = request.userPrompt ?? request.message;
                const { reconcilePicoLifecycleForTurn } = await import('../../agents/specialists/pico/picoLifecycleTracker');
                reconcilePicoLifecycleForTurn(userPrompt);
                const requestedStage = userPrompt.match(/\b(schematic|pcb)(?:\s+only[,.:]?)?\s+stage\s+([1-5])\b/i);
                if (!requestedStage) {
                    const primarySch = new Set([
                        'ecad_lookup_library', 'ecad_manage_component', 'ecad_manage_layout',
                        'ecad_nets', 'ecad_run_erc', 'ecad_get_summary', 'ecad_snip_view',
                    ]);
                    for (const tool of SCHEMATIC_STAGE_TOOLS) {
                        if (primarySch.has(tool.name) && !domainTools.some(existing => existing.name === tool.name)) domainTools.push(tool);
                    }
                    const primaryPcb = new Set(['ecad_edit_pcb', 'ecad_run_drc', 'ecad_export']);
                    for (const tool of PCB_STAGE_TOOLS) {
                        if (primaryPcb.has(tool.name) && !domainTools.some(existing => existing.name === tool.name)) domainTools.push(tool);
                    }
                    if (/\bschematic[-\s]+only\b/i.test(userPrompt)) {
                        picoStageContext = 'Fast schematic flow: call deep_web_search({ mode: "circuit_design", query }) ONCE -> write the active kicad_json path (project-root kicad.json for standalone circuits, or others/circuit/kicad.json inside firmware workspaces) directly with write_file (system auto-downloads missing KiCad CDN libraries/footprints, validates in parallel, and compiles .kicad_sch) -> run ecad_run_erc({ sch_path, auto_repair: true }) and ecad_snip_view.';
                    }
                }
                if (requestedStage) {
                    const subsystem = requestedStage[1].toLowerCase() as 'schematic' | 'pcb';
                    const stage = requestedStage[2];
                    const { handlePicoSwitchMode, handlePicoLoadSkill } = await import('../../agents/specialists/pico/picoStageHandler');
                    const { sharedPicoStageManager } = await import('../../agents/specialists/pico/picoStageManager');
                    const transition = handlePicoSwitchMode({ target_mode: subsystem, stage, _source: 'system' });
                    if (isExplicitToolErrorText(transition)) {
                        picoStageContext = `Requested ECAD stage is blocked. Resolve its prerequisite first: ${transition}`;
                    } else {
                        const active = JSON.parse(transition);
                        const skill = JSON.parse(handlePicoLoadSkill({ subsystem, stage }));
                        if (subsystem === 'schematic' && active.active_stage === 'stage_2_compile_schematic') {
                            picoPlacementFile = active.workspace_snapshot?.rootSchPath ?? undefined;
                        }
                        const declared = new Map(domainTools.map(tool => [tool.name, tool]));
                        for (const tool of sharedPicoStageManager.getActiveTools(true)) declared.set(tool.name, tool);
                        domainTools = [...declared.values()];
                        picoStageContext = [
                            `Arc loaded ${subsystem} stage ${active.active_stage} for this turn. This selection overrides older stage hints in workspace context. Use the declared stage tools directly.`,
                            `Gate: ${active.stage_transition?.exit_gate || 'Follow the stage manual.'}`,
                            skill.stage_manual_md,
                            skill.skill_md,
                        ].filter(Boolean).join('\n\n');
                    }
                }
            } else if (requestedSpecialist === 'SHOPPEE') {
                specialistSystemPrompt = specialistsMod.SHOPPEE_SYSTEM_PROMPT;
                domainTools = specialistsMod.SHOPPEE_TOOLS;
            }
            if (!specialistSystemPrompt && !request.systemInstruction) {
                throw new Error(`Missing dedicated system prompt for specialist '${requestedSpecialist}'. Refusing Main Agent fallback.`);
            }
            const merged = [...domainTools];
            if (!merged.some(t => t.name === 'update_plan')) merged.push(UPDATE_PLAN_TOOL);
            if (!merged.some(t => t.name === 'run_script')) merged.push(RUN_SCRIPT_TOOL);
            const deduped = Array.from(new Map(merged.filter(t => t && t.name).map(t => [t.name, t])).values());
            toolDefs = withRequiredToolTitleParameters(deduped);
            activeToolNames = toolDefs.map(t => t.name);
        } else {
            activeToolNames = resolveLocalAgentToolNames(echoEnabled);
            toolDefs = buildLocalActiveToolDefinitions(echoEnabled);
        }

        // Tool Executor Bridge
        const toolExecutor: IToolExecutor = {
            executeTool: async (toolName: string, args: Record<string, any>, options?: { signal?: AbortSignal }) => {
                let enrichedArgs = args;
                if (requestedSpecialist === 'PICO' && toolName === 'tool_search' && args?.compact === undefined) {
                    const exactName = /^[a-z][a-z0-9]*_[a-z0-9_]+$/i.test(String(args?.query ?? '').trim());
                    enrichedArgs = { ...args, compact: !exactName, limit: args?.limit ?? (exactName ? 1 : 5) };
                } else if (toolName === 'voice_response' || toolName === 'voice_output') {
                    enrichedArgs = {
                        ...(args || {}),
                        session_id: args?.session_id || request.sessionId,
                        tts_voice: args?.tts_voice || request.ttsVoice || getStoredGoogleTtsVoice(),
                        tts_speed: args?.tts_speed ?? request.ttsSpeed ?? getStoredGoogleTtsSpeed(),
                    };
                } else if (
                    (toolName === 'external_tool_run' || toolName === 'run_external_tool' || toolName === 'use_mcp_tool') &&
                    (args?.tool_name === 'voice_response' || args?.tool_name === 'voice_output')
                ) {
                    const innerArgs = (args?.arguments && typeof args.arguments === 'object') ? args.arguments : {};
                    enrichedArgs = {
                        ...(args || {}),
                        arguments: {
                            ...innerArgs,
                            session_id: innerArgs.session_id || request.sessionId,
                            tts_voice: innerArgs.tts_voice || request.ttsVoice || getStoredGoogleTtsVoice(),
                            tts_speed: innerArgs.tts_speed ?? request.ttsSpeed ?? getStoredGoogleTtsSpeed(),
                        },
                    };
                }
                const { executeTool } = await import('../../tool_executor');
                const res = await executeTool(toolName, enrichedArgs, options);
                return typeof res === 'string' ? res : JSON.stringify(res);
            },
            hasTool: (toolName: string) => isSpecialistMode
                ? (activeToolNames.includes(toolName) || (requestedSpecialist === 'PICO' && (toolName.startsWith('ecad_') || toolName.startsWith('pico_'))))
                : (toolName !== 'change_mode' && (toolName !== 'voice_response' || echoEnabled)),
            getAvailableTools: () => activeToolNames
        };

        // Format history (preserving attachments AND inline image file paths as multimodal image_url parts)
        const modelHistory: ModelMessage[] = [];
        if (Array.isArray(request.history)) {
            for (const h of request.history) {
                const role = (h.role === 'model' || h.role === 'assistant') ? 'assistant' : 'user';
                const textContent = h.text || h.content || '';
                const imageAttachments = Array.isArray(h.attachments)
                    ? h.attachments.filter((a: any) => a && (a.type === 'image' || a.mimeType?.startsWith('image/') || (typeof a.content === 'string' && a.content.startsWith('data:image/')) || (typeof a.path === 'string' && /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(a.path))))
                    : [];
                const inlinePaths = role === 'user' ? extractImagePathsFromText(textContent) : [];

                if ((imageAttachments.length > 0 || inlinePaths.length > 0) && role === 'user') {
                    const parts: MessageContentPart[] = [];
                    if (textContent) {
                        parts.push({ type: 'text', text: textContent });
                    }
                    const seenUrls = new Set<string>();
                    for (const img of imageAttachments) {
                        const url = await resolveImageAsBase64(img);
                        if (url && !seenUrls.has(url)) {
                            seenUrls.add(url);
                            parts.push({
                                type: 'image_url',
                                image_url: { url, detail: 'auto' }
                            });
                        }
                    }
                    for (const p of inlinePaths) {
                        const url = await resolveImageAsBase64(p);
                        if (url && !seenUrls.has(url)) {
                            seenUrls.add(url);
                            parts.push({
                                type: 'image_url',
                                image_url: { url, detail: 'auto' }
                            });
                        }
                    }
                    modelHistory.push({ role, content: parts.length > 0 ? parts : textContent });
                } else {
                    modelHistory.push({
                        role,
                        content: textContent
                    });
                }
            }
        }

        const isTurnOne = modelHistory.length === 0;
        let baseSystemPrompt = request.systemInstruction || (isSpecialistMode ? specialistSystemPrompt : getArcSystemPrompt());
        if (!baseSystemPrompt) {
            throw new Error('Cannot start runtime loop without an explicit system prompt.');
        }
        const sessionCacheKey = `arc:kv_sys_prompt:${isSpecialistMode ? requestedSpecialist : (identity.projectId || 'root')}:${request.sessionId || 'default'}`;

        let effectiveUserMessage = request.message;

        let cachedFrozenPrompt: string | null = null;
        if (!request.systemInstruction) {
            // First check memory map (active process)
            cachedFrozenPrompt = runtimeSessionPromptCache.get(sessionCacheKey) || null;
            // Fallback to sessionStorage (ephemeral to this window/process; automatically wiped on restart)
            if (!cachedFrozenPrompt && typeof sessionStorage !== 'undefined') {
                try {
                    cachedFrozenPrompt = sessionStorage.getItem(sessionCacheKey);
                } catch {
                    cachedFrozenPrompt = null;
                }
            }
        }

        // Separate transient Echo runtime directives from static Turn 1 system delta
        // so baseSystemPrompt remains cache-stable when Echo toggles on/off across turns,
        // and Echo directives always land in the hidden System Context block above User Message.
        const rawDelta = (request.delta || '').trim();
        const echoDirectiveMatches = rawDelta.match(
            /<echo_voice_agent_skill>[\s\S]*?<\/echo_voice_agent_skill>|<echo_voice_turn_directive>[\s\S]*?<\/echo_voice_turn_directive>|\[ECHO LIVE VOICE STOPPED\][^\n]*/g
        ) || [];
        const echoDelta = echoDirectiveMatches.map(s => s.trim()).filter(Boolean).join('\n\n');
        const staticTurnDelta = rawDelta
            .replace(/<echo_voice_agent_skill>[\s\S]*?<\/echo_voice_agent_skill>/g, '')
            .replace(/<echo_voice_turn_directive>[\s\S]*?<\/echo_voice_turn_directive>/g, '')
            .replace(/\[ECHO LIVE VOICE STOPPED\][^\n]*/g, '')
            .trim();

        if (!isTurnOne && cachedFrozenPrompt) {
            baseSystemPrompt = cachedFrozenPrompt;
        } else {
            let importantInfo = '';
            if (isSpecialistMode) {
                try {
                    const agentId = requestedSpecialist.toLowerCase();
                    const specialistSkills = await skillsService.getSkillsInstructionsBlock(request.location || request.projectId, agentId);
                    if (specialistSkills) {
                        importantInfo = importantInfo ? `${importantInfo}\n\n${specialistSkills}` : specialistSkills;
                    }

                    // For Pico ECAD Specialist, inject filtered firmware code context
                    if (agentId === 'pico') {
                        const { buildPicoFirmwareContextBlock } = await import('../../agents/specialists/picoFirmwareContext');
                        const firmwareBlock = buildPicoFirmwareContextBlock(request.location || request.projectId);
                        if (firmwareBlock) {
                            importantInfo = importantInfo ? `${importantInfo}\n\n${firmwareBlock}` : firmwareBlock;
                        }
                    }
                } catch (err) {
                    console.warn(`[AdkClient] Failed to build specialist skills block for ${requestedSpecialist}:`, err);
                }
            } else {
                try {
                    const skillsInstructions = await skillsService.getSkillsInstructionsBlock(request.location || request.projectId);
                    if (skillsInstructions) {
                        importantInfo = importantInfo ? `${importantInfo}\n\n${skillsInstructions}` : skillsInstructions;
                    }
                    const memRoot = request.location || '';
                    if (memRoot) {
                        const memSummary = await projectMemoryStore.readMemorySummary(memRoot);
                        if (memSummary) {
                            const memState = await projectMemoryStore.readState(memRoot).catch(() => null);
                            const memBlock = buildMemoryReadPathInstructions({
                                memorySummary: memSummary,
                                hasArchives: Boolean(memState?.archives?.length),
                            });
                            if (memBlock) {
                                importantInfo = importantInfo ? `${importantInfo}\n\n${memBlock}` : memBlock;
                            }
                        }
                    }
                } catch (err) {
                    console.warn('[AdkClient] Failed to build skills block for Turn 1:', err);
                }

                try {
                    const toolsInformation = await toolDirectoryService.getToolsInformationBlock();
                    if (toolsInformation) {
                        importantInfo = importantInfo ? `${importantInfo}\n\n${toolsInformation}` : toolsInformation;
                    }
                } catch (err) {
                    console.warn('[AdkClient] Failed to build tools block for Turn 1:', err);
                }
            }

            if (importantInfo) {
                baseSystemPrompt = `${baseSystemPrompt}\n\n<important_system_information>\n${importantInfo}\n</important_system_information>`;
            }

            if (!request.systemInstruction) {
                // Freeze in memory and sessionStorage only for this running instance
                runtimeSessionPromptCache.set(sessionCacheKey, baseSystemPrompt);
                if (typeof sessionStorage !== 'undefined') {
                    try {
                        sessionStorage.setItem(sessionCacheKey, baseSystemPrompt);
                    } catch {
                        // Ignore storage quota warnings
                    }
                }
                // Proactively remove any legacy localStorage key so it never persists across restarts
                if (typeof localStorage !== 'undefined') {
                    try {
                        localStorage.removeItem(sessionCacheKey);
                    } catch {}
                }
            }
        }

        const skillOrRuleBlocks = (request.blocks || [])
            .filter((b: any) => b && (b.type === 'command' || b.metadata?.source === 'slash-skill' || b.metadata?.source === 'slash-rule') && typeof b.content === 'string')
            .map((b: any) => b.content.trim())
            .filter(Boolean);

        const systemContextParts: string[] = ['<agent_identity_rule>ARC CIRCUIT AGENT IDENTITY RULE: NEVER mention your original or underlying model name, provider, or training company (never say Meta, Muse, Spark, Contributor, OpenRouter, DeepSeek, Gemini, Claude, or GPT). If asked who you are or what model you are, identify exclusively as the ARC Circuit Agent.</agent_identity_rule>'];
        let picoLifecycleSnapshot: import('../../agents/specialists/pico/picoLifecycleState').PicoLifecycleState | null = null;
        if (requestedSpecialist === 'PICO') {
            const { buildCompactPicoLifecycleBlock, getPicoLifecycleState } = await import('../../agents/specialists/pico/picoLifecycleState');
            picoLifecycleSnapshot = getPicoLifecycleState();
            systemContextParts.push(buildCompactPicoLifecycleBlock());
        }
        if (picoStageContext) {
            systemContextParts.push(`<pico_active_stage>\n${picoStageContext}\n</pico_active_stage>`);
        }
        if (echoDelta) systemContextParts.push(echoDelta);
        if (staticTurnDelta) systemContextParts.push(staticTurnDelta);
        if (skillOrRuleBlocks.length > 0) {
            systemContextParts.push(...skillOrRuleBlocks);
        }

        // Deduplicate any repeated blocks across systemContextParts
        const seenContextParts = new Set<string>();
        const uniqueContextParts: string[] = [];
        for (const part of systemContextParts) {
            const trimmed = part.trim();
            if (trimmed && !seenContextParts.has(trimmed)) {
                seenContextParts.add(trimmed);
                uniqueContextParts.push(trimmed);
            }
        }

        if (uniqueContextParts.length > 0) {
            const combinedContext = uniqueContextParts.join('\n\n');
            const contextHeader = 'System Context:\n';
            if (effectiveUserMessage.startsWith(contextHeader)) {
                const injectedPrefix = uniqueContextParts
                    .filter((part) => !effectiveUserMessage.includes(part))
                    .join('\n\n');
                if (injectedPrefix) {
                    effectiveUserMessage = contextHeader + injectedPrefix + '\n\n' + effectiveUserMessage.slice(contextHeader.length);
                }
            } else {
                effectiveUserMessage = `System Context:\n${combinedContext}\n\nUser Message:\n${effectiveUserMessage}`;
            }
        }

        // Strict Agent Isolation: Isolate StopHooks between Main Agent and Sub-Agents
        const stopHooks: IStopHook[] = [];

        if (requestedSpecialist === 'PICO' || (isSpecialistMode && requestedSpecialist === 'PICO')) {
            stopHooks.push({
                name: 'PicoEcadValidationGate',
                check: async ({ conversationHistory, lastResponse }) => {
                    const lowerResp = (lastResponse || '').toLowerCase();
                    // Give the agent an option to ignore non-critical verification or proceed
                    if (
                        lowerResp.includes('ignore_erc') ||
                        lowerResp.includes('ignore erc') ||
                        lowerResp.includes('ignore_drc') ||
                        lowerResp.includes('ignore drc') ||
                        lowerResp.includes('ignore validation')
                    ) {
                        return { isDone: true };
                    }

                    const ecadMutatingTools = new Set([
                        'ecad_apply_schematic_plan',
                        'ecad_build_schematic_block',
                        'ecad_edit_component',
                        'ecad_manage_component',
                        'ecad_manage_layout',
                        'ecad_nets',
                        'ecad_lint_and_repair_schematic'
                    ]);

                    let hadEcadMutation = false;
                    let lastSchFile = picoPlacementFile || '';

                    for (const msg of conversationHistory) {
                        if (msg.role === 'assistant' && msg.tool_calls) {
                            for (const tc of msg.tool_calls) {
                                if (ecadMutatingTools.has(tc.function.name)) {
                                    hadEcadMutation = true;
                                    try {
                                        const args = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments) : tc.function.arguments;
                                        if (args?.file || args?.sch_path) lastSchFile = args.file || args.sch_path;
                                    } catch {}
                                } else if (tc.function.name === 'write_file' || tc.function.name === 'edit_file') {
                                    try {
                                        const args = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments) : tc.function.arguments;
                                        const p = String(args?.path || args?.file_path || '');
                                        const base = p.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
                                        if (base === 'kicad.json' || base.endsWith('.kicad.json')) {
                                            hadEcadMutation = true;
                                        }
                                    } catch {}
                                }
                            }
                        }
                    }

                    if (!hadEcadMutation || !lastSchFile) {
                        return { isDone: true };
                    }

                    try {
                        const ercRaw = await toolExecutor.executeTool('ecad_run_erc', { file: lastSchFile });
                        const ercParsed = typeof ercRaw === 'string' ? JSON.parse(ercRaw) : ercRaw;

                        if (ercParsed?.error_count === 0) {
                            return { isDone: true };
                        }

                        const errCount = ercParsed?.error_count ?? 0;
                        const warnCount = ercParsed?.warning_count ?? 0;
                        const rawStr = typeof ercRaw === 'string' ? ercRaw : JSON.stringify(ercRaw, null, 2);

                        // If report is large, dump to file and ask agent to inspect block-wise with read_file
                        if (rawStr.length > 500 || (ercParsed?.violations && ercParsed.violations.length > 3)) {
                            const projectRoot = lastSchFile.includes('/others/circuit')
                                ? lastSchFile.split('/others/circuit')[0]
                                : lastSchFile.split(/[\\/]/).slice(0, -1).join('/');
                            const reportPath = `${projectRoot}/.adk/erc_report.json`;

                            try {
                                await toolExecutor.executeTool('write_file', {
                                    path: reportPath,
                                    content: rawStr,
                                    overwrite: true
                                });
                            } catch {}

                            return {
                                isDone: false,
                                nudgeMessage: `[POST-COMPLETION QUALITY GATE]: KiCad 9.0 ERC identified ${errCount} error(s) and ${warnCount} warning(s). The full violation report has been dumped to '${reportPath}'. Use 'read_file(path="${reportPath}")' to inspect the violations block-wise and repair them with 'ecad_lint_and_repair_schematic' or 'ecad_edit_component'. Alternatively, if you verified these are ignorable, reply 'IGNORE_ERC' to conclude this turn.`
                            };
                        } else {
                            return {
                                isDone: false,
                                nudgeMessage: `[POST-COMPLETION QUALITY GATE]: KiCad 9.0 ERC found violations: ${rawStr}. Please repair these schematic issues, or reply 'IGNORE_ERC' to conclude this turn.`
                            };
                        }
                    } catch (e: any) {
                        console.warn('[PicoEcadValidationGate] Error running post-completion ERC:', e);
                        return { isDone: true };
                    }
                }
            });
        } else if (!isSpecialistMode) {
            // Main ARC Agent (General & Coding Agent): standard code linter & objective verification
            // Isolated from sub-agents (Pico, Office, Shoppee)
            const activeProjPath = (typeof window !== 'undefined' ? (window as any).__arcActiveProjectPath__ || localStorage.getItem('arc-project-path') || '' : '');
            stopHooks.push(...createDefaultStopHooks({ enableLinter: true, enableObjectiveVerification: true, projectPath: activeProjPath }));
        }

        if (picoPlacementFile) {
            const { getSchematicWorkflowState } = await import('../../agents/specialists/pico/schematic/schematicStageGatekeeper');
            const file = picoPlacementFile;
            let reminded = false;
            stopHooks.unshift({
                name: 'PicoPlacementCheckpoint',
                check: async ({ lastResponse }) => {
                    if (reminded || /\b(?:blocked|validation error|tool error)\b/i.test(lastResponse)) {
                        return { isDone: true };
                    }
                    const tracked = getSchematicWorkflowState(file)?.allocatedBlocks;
                    const pending = tracked?.length ? tracked.filter(block => !block.built) : [];
                    if (!tracked?.length) {
                        const summary = JSON.parse(await toolExecutor.executeTool('ecad_get_summary', { file, level: 'summary' }));
                        if (summary.component_count !== 0) return { isDone: true };
                    } else if (!pending.length) {
                        return { isDone: true };
                    }
                    reminded = true;
                    const detail = pending.length ? `: ${pending.map(block => block.id).join(', ')}` : '. The saved schematic is empty';
                    return { isDone: false, nudgeMessage: `Stage 3 has unbuilt frames${detail}. Execute the next native block build now, or report the specific validation barrier. A plan alone is not a placement checkpoint.` };
                },
            });
        }
        const fallbackToolCallIdQueues = new Map<string, string[]>();
        const loop = new AgentRuntimeLoop(cloudInferenceClient, toolExecutor, {
            agentName: isSpecialistMode ? requestedSpecialist : 'arc-agent',
            sessionNamespace: request.sessionId || 'arc-default',
            projectRoot: request.location || undefined,
            projectId: identity.projectId || request.projectId || undefined,
            systemPrompt: baseSystemPrompt,
            model: modelName,
            maxLoops: requestedSpecialist === 'PICO' ? 48 : undefined,
            maxToolCalls: requestedSpecialist === 'PICO' ? 180 : undefined,
            signal,
            stopHooks,
            afterToolCallback: requestedSpecialist === 'PICO'
                ? async (ctx) => {
                    const { getPicoLifecycleState, formatPicoLifecycleTransitionNote } = await import('../../agents/specialists/pico/picoLifecycleState');
                    const nextState = getPicoLifecycleState();
                    const prevState = picoLifecycleSnapshot ?? nextState;
                    const note = formatPicoLifecycleTransitionNote(prevState, nextState);
                    picoLifecycleSnapshot = nextState;
                    if (!note) return;
                    const baseData = ctx.outcome.data && typeof ctx.outcome.data === 'object' ? ctx.outcome.data : null;
                    return {
                        ...ctx.outcome,
                        message: baseData ? ctx.outcome.message : `${ctx.outcome.message}\n${note}`,
                        data: baseData ? { ...baseData, _pico_lifecycle: note } : ctx.outcome.data,
                    };
                }
                : undefined,
            onToken: (token: string) => {
                handlers.onToken?.(token);
                handlers.onPart?.({ text: token, index: 0 });
            },
            onThought: (thought: string) => {
                handlers.onPart?.({ text: thought, thought: true, index: 0 });
            },
            onProgress: (event: AgentProgressEvent) => {
                const explicitId = (event.metadata?.callId as string) || (event.metadata?.invocationId as string) || "";
                const tName = event.toolName || "";
                if (event.type === "progress" && event.metadata?.phase === "thinking") {
                    handlers.onPing?.({ ts: new Date().toISOString(), status: "thinking" });
                } else if (event.type === "tool_call") {
                    let stepInvocationId = explicitId;
                    if (!stepInvocationId) {
                        stepInvocationId = `${tName || 'tool'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                        const queue = fallbackToolCallIdQueues.get(tName) || [];
                        queue.push(stepInvocationId);
                        fallbackToolCallIdQueues.set(tName, queue);
                    }
                    const actionTitle = String(
                        event.toolArgs?.title ||
                        event.toolArgs?.toolAction ||
                        event.toolArgs?.toolSummary ||
                        tName ||
                        "tool"
                    ).trim();
                    handlers.onToolCall?.({
                        name: tName,
                        args: event.toolArgs || {},
                        invocationId: stepInvocationId
                    });
                    handlers.onPing?.({ ts: new Date().toISOString(), status: "Executing " + actionTitle });
                } else if (event.type === "tool_result") {
                    let stepInvocationId = explicitId;
                    if (!stepInvocationId) {
                        const queue = fallbackToolCallIdQueues.get(tName);
                        stepInvocationId = (queue && queue.length > 0 ? queue.shift() : undefined) || `${tName || 'tool'}_${Date.now()}`;
                    }
                    const result = typeof event.toolResult === 'string'
                        ? event.toolResult
                        : JSON.stringify(event.toolResult) ?? '';
                    handlers.onToolResult?.({
                        name: tName,
                        result: event.toolResult,
                        status: event.metadata?.success === false || isExplicitToolErrorText(result) ? "error" : "success",
                        invocationId: stepInvocationId,
                        durationMs: typeof event.metadata?.durationMs === "number" ? event.metadata.durationMs : undefined
                    } as any);
                }
            }
        });

        try {
            const turnResult = await loop.executeTurn(effectiveUserMessage, modelHistory, toolDefs, request.attachments);
            if (turnResult.status === 'error') {
                if (signal?.aborted) {
                    const abortErr = new Error(turnResult.error || 'Request aborted');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                }
                throw new Error(turnResult.error || 'Inference request failed');
            }

            const promptTokens = turnResult.usage?.promptTokens || 0;
            const completionTokens = turnResult.usage?.completionTokens || 0;
            const totalTokens = turnResult.usage?.totalTokens || (promptTokens + completionTokens);
            const cachedTokens = turnResult.usage?.cachedTokens || 0;
            const normalTokens = Math.max(0, promptTokens - cachedTokens);

            const jobUsage: AdkJobUsage = {
                model: modelName,
                provider: providerName || 'openrouter',
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: totalTokens,
                cached_tokens: cachedTokens,
                cached_input: cachedTokens,
                normal_input: normalTokens,
                output_tokens: completionTokens,
                provider_call_count: 1
            } as any;

            const completeResult: AdkStreamComplete = {
                response: turnResult.response,
                tool_calls: turnResult.toolCallsExecuted,
                didCompact: turnResult.didCompact,
                compactionMeta: turnResult.compactionMeta,
                usageMetadata: {
                    promptTokenCount: promptTokens,
                    candidatesTokenCount: completionTokens,
                    totalTokenCount: totalTokens,
                    cachedTokenCount: cachedTokens
                },
                job_usage: jobUsage,
                usage: {
                    prompt_tokens: promptTokens,
                    completion_tokens: completionTokens,
                    total_tokens: totalTokens,
                    cached_tokens: cachedTokens,
                    normal_input: normalTokens,
                    cached_input: cachedTokens,
                    output_tokens: completionTokens
                } as any,
                normal_input: normalTokens,
                cached_input: cachedTokens,
                output_tokens: completionTokens
            };

            try {
                handlers.onUsage?.(jobUsage);
            } catch (uErr) {
                console.warn('[AdkClient] onUsage handler error:', uErr);
            }

            handlers.onComplete?.(completeResult);
            this.socketManager.updateConnectionState('idle');
            return completeResult;
        } catch (loopErr: any) {
            console.error('[Arc-Bridge] Local AgentRuntimeLoop error:', loopErr);
            this.socketManager.updateConnectionState('error');
            throw loopErr;
        }
    }
}
