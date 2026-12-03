import { invoke } from '@tauri-apps/api/core';
import { ChatAttachment, UIState } from '../../../types';
import { ModePillarId, SpecialistAgentId } from '../constants/cloudTools';
import { serialService } from '../../../services/SerialService';
import { getVisibleCommandPanelContext, isArcBrowserActive } from './visibleUiContext';
import { buildPicoFirmwareContextBlock } from '../../../services/agents/specialists/picoFirmwareContext';

export interface BuildContextualPromptOptions {
    prompt: string;
    attachments?: ChatAttachment[];
    specialistAgentId?: SpecialistAgentId;
    modePillar: ModePillarId;
}
import { computePicoSystemContextDelta, resetEcadRasterCache, buildEcadContextBlock } from './picoContextDelta';
import { buildMcadContextBlock, shouldInjectMcadContext } from './mcadContextDelta';
import { readUpcomingSuggestionsSetting } from '../../../utils/upcomingSuggestions';

export { computePicoSystemContextDelta, resetEcadRasterCache, buildEcadContextBlock, buildMcadContextBlock };

export function buildContextualPrompt({
    prompt,
    attachments,
    specialistAgentId,
    modePillar,
}: BuildContextualPromptOptions): string {
    let contextualPrompt = prompt;

    // Attachment citations (images, files, documents, videos) for the agent
    if (attachments && attachments.length > 0) {
        const citations = attachments
            .map(a => {
                if ((a.type as string) === 'video') {
                    const vPath = a.path || a.content || a.name;
                    return `[Attached Video: "${a.name}"${vPath ? ` saved at ${vPath}` : ''}]`;
                }
                const tag = a.type === 'image' ? 'Attached Image' : 'Attached File';
                return `[${tag}: ${a.name}${a.path ? ` saved at ${a.path}` : ''}]`;
            })
            .join('\n\n');

        if (
            citations &&
            !contextualPrompt.includes('[Attached Video:') &&
            !contextualPrompt.includes('[Attached Image:') &&
            !contextualPrompt.includes('[Attached File:')
        ) {
            contextualPrompt = `${contextualPrompt}\n\n${citations}`;
        }
    }

    if (specialistAgentId === 'OFFICE' || modePillar === 'OFFICE') {
        try {
            const tabs = (window as any).aiOfficeTabs?.listSync?.() || [];
            const active = tabs.find((t: any) => t.active);
            if (active) {
                const kindName = active.kind === 'sheets'
                    ? 'Excel Spreadsheet'
                    : active.kind === 'slides'
                    ? 'PowerPoint Presentation'
                    : active.kind === 'pdf'
                    ? 'PDF Viewer'
                    : 'Word Document';
                const prefix = `[Active Office Context: Tab=${kindName}, Title="${active.title || 'Untitled'}"]\n`;
                if (!contextualPrompt.includes('[Active Office Context')) {
                    contextualPrompt = prefix + contextualPrompt;
                }
            }
        } catch {}
    }

    if (specialistAgentId === 'PICO' || modePillar === 'PICO') {
        const picoDelta = computePicoSystemContextDelta();
        if (picoDelta) {
            if (!contextualPrompt.includes('<ecad_context>') && !contextualPrompt.includes('<pico_workspace_status>')) {
                contextualPrompt = `${picoDelta}\n\n${contextualPrompt}`;
            }
        }
    }

    if (shouldInjectMcadContext(contextualPrompt)) {
        const mcadBlock = buildMcadContextBlock();
        if (mcadBlock && !contextualPrompt.includes('<mcad_context>')) {
            contextualPrompt = `${mcadBlock}\n${contextualPrompt}`;
        }
    }

    return contextualPrompt;
}

export function buildBrowserContextBlock(): string {
    if (typeof localStorage === 'undefined') return '';
    try {
        const tabsJson = localStorage.getItem('arc:browser_tabs_v2');
        const activeTabId = localStorage.getItem('arc:browser_active_tab_id_v2') || 'tab-1';
        if (!tabsJson) return '';
        const tabs: Array<{ id: string; url: string; title: string }> = JSON.parse(tabsJson);
        if (!Array.isArray(tabs) || tabs.length === 0) return '';
        const active = tabs.find(t => t.id === activeTabId) || tabs[0];
        if (!active || !active.url) return '';

        return (
            `<arc_browser_context>\n` +
            `  active_tab: "${active.title || 'Web Page'}" (id: ${active.id})\n` +
            `  url: ${active.url}\n` +
            `  all_open_tabs: ${tabs.map(t => `"${t.title}" (${t.url})`).join(' | ')}\n` +
            `  directive: The user is browsing in the Arc Browser. If they ask about this webpage, link, or web content, answer with reference to this live active page.\n` +
            `</arc_browser_context>\n\n`
        );
    } catch {
        return '';
    }
}


export interface ComputeDeltaContextOptions {
    contextualPrompt: string;
    modePillar: ModePillarId;
    specialistAgentId?: SpecialistAgentId;
    activeFile: string;
    projectPath: string;
    sessionId: string;
    uiState?: UIState;
    isInitialTurn: boolean;
    pendingDynamicSkills: Array<{ name: string; location: string; description: string }>;
    pendingDynamicMCP: Array<{ name: string; description: string; toolCount: number }>;
    attachments?: ChatAttachment[];
}

export async function computeDeltaContext({
    contextualPrompt,
    modePillar,
    specialistAgentId,
    activeFile,
    projectPath,
    sessionId,
    uiState,
    isInitialTurn,
    pendingDynamicSkills,
    pendingDynamicMCP,
    attachments,
}: ComputeDeltaContextOptions): Promise<string> {
    let delta = '';

    const SPECIALIST_AGENTS = new Set(['SHOPPEE', 'PICO', 'OFFICE', 'DATACORE', 'SENSOR', 'PLAN']);
    const shouldSkipRaster = SPECIALIST_AGENTS.has(modePillar) || !!specialistAgentId;

    if (!shouldSkipRaster) {
        try {
            const detectedPortsJson = JSON.stringify(serialService.getSerialMetadata());
            const lastDataAge = serialService.isActive() ? serialService.getLastDataAge() : -1;
            const uiContext = getVisibleCommandPanelContext(uiState, activeFile);

            delta = await invoke('compute_delta', {
                query: contextualPrompt,
                currentMode: modePillar,
                activeFile: activeFile || '',
                projectPath: projectPath || '',
                sessionId: sessionId,
                board: uiState?.selectedBoard || '',
                fqbn: uiState?.selectedBoardFQBN || '',
                port: uiState?.connectedPort || '',
                isSerialOn: serialService.isActive(),
                isConnected: serialService.connected,
                detectedPortsJson,
                lastDataAge: lastDataAge >= 0 ? lastDataAge : null,
                officeType: modePillar === 'OFFICE' ? (uiState?.officeState?.type || null) : null,
                officeDoc: modePillar === 'OFFICE' ? (uiState?.officeState?.docSlug || null) : null,
                officePage: modePillar === 'OFFICE' ? (uiState?.officeState?.page?.toString() || null) : null,
                officeHeading: modePillar === 'OFFICE' ? (uiState?.officeState?.heading || null) : null,
                activeTile: uiContext.activeTile,
                tileDetails: uiContext.tileDetails,
                isInitialTurn,
                upcomingSuggestionsEnabled: readUpcomingSuggestionsSetting(),
            });
        } catch (e) {
            console.error('[Raster] Failed to compute delta:', e);
        }
    }

    if (pendingDynamicSkills.length > 0) {
        const newSkillNotices = pendingDynamicSkills.map(s =>
            `[NEW SKILL REGISTERED]\nName: ${s.name}\nLocation: ${s.location}\nDescription: ${s.description}\nDirective: This skill was registered mid-session. Use 'read_file' to inspect it if needed.`
        ).join('\n\n');
        delta = delta ? `${delta}\n\n${newSkillNotices}` : newSkillNotices;
    }

    if (pendingDynamicMCP.length > 0) {
        const newMcpNotices = pendingDynamicMCP.map(m =>
            `[NEW MCP SERVER CONNECTED]\nServer: ${m.name}\nDescription: ${m.description}\nTools: ${m.toolCount} tool(s) available.\nDirective: This MCP server was connected mid-session. Use 'tool_search(namespace="${m.name}")' to discover and inspect its tools.`
        ).join('\n\n');
        delta = delta ? `${delta}\n\n${newMcpNotices}` : newMcpNotices;
    }

    // 1. Video Attachments — Agent session artifact location + Video & Image MCP tools
    const videoAttachments = (attachments || []).filter(a => (a.type as string) === 'video' || (a.mimeType && a.mimeType.startsWith('video/')));
    if (videoAttachments.length > 0) {
        const videoDirectives = videoAttachments.map(v => {
            const vPath = v.path || (typeof v.content === 'string' && (v.content.includes('/') || v.content.includes('\\')) ? v.content : '') || v.name;
            return (
                `<system_directive source="video_attachment">\n` +
                `Attached Video: "${v.name}"\n` +
                `File Location: ${vPath}\n` +
                `Directive: The user attached a video for this turn, stored in the agent session artifacts directory above.\n` +
                `You MUST use the Video & Image Intelligence skill and the 'media' MCP server tools to inspect and analyze this video:\n` +
                `- Use 'probe_video_metadata(video_path="${vPath}")' to inspect duration, fps, resolution, audio streams, and codecs.\n` +
                `- Use 'extract_video_frame(video_path="${vPath}", timestamp_seconds=N)' to extract keyframes at target timestamps.\n` +
                `- Use 'analyze_visual_content(image_path="<frame_path>")' to run visual analysis on extracted frames.\n` +
                `Reconstruct the chronological timeline, inspect component markings (BOM), reverse-engineer circuit wiring topology, or answer inquiries based on visual evidence.\n` +
                `</system_directive>`
            );
        }).join('\n\n');
        delta = delta ? `${delta}\n\n${videoDirectives}` : videoDirectives;
    }

    // 2. Image & Screenshot Attachments — Agent session artifact location + Media MCP / Vision tools
    const imageAttachments = (attachments || []).filter(a => a.type === 'image' || (a.mimeType && a.mimeType.startsWith('image/')));
    if (imageAttachments.length > 0) {
        const imageDirectives = imageAttachments.map(img => {
            const imgPath = img.path || (typeof img.content === 'string' && (img.content.includes('/') || img.content.includes('\\')) ? img.content : '') || img.name;
            const isScreenshot = img.name?.toLowerCase().includes('screenshot') || (img as any).metadata?.source === 'screenshot';
            return (
                `<system_directive source="${isScreenshot ? 'screenshot_capture' : 'image_attachment'}">\n` +
                `Attached ${isScreenshot ? 'Screenshot' : 'Image'}: "${img.name}"\n` +
                `File Location: ${imgPath}\n` +
                `Directive: The user attached a visual asset / screen capture, stored in the agent session artifacts directory above.\n` +
                `You MUST inspect and analyze this visual asset using the 'media' MCP server tools and multimodal vision analysis:\n` +
                `- Use 'inspect_image_details' or 'analyze_visual_content(image_path="${imgPath}")' to examine circuit schematics, pinout connections, PCB silkscreens, waveforms, or UI layouts.\n` +
                `- Extract component markings, pin numbers, and electrical ratings with exact visual grounding.\n` +
                `</system_directive>`
            );
        }).join('\n\n');
        delta = delta ? `${delta}\n\n${imageDirectives}` : imageDirectives;
    }

    // 3. Document / Data File Attachments (PDF, Excel .xlsx/.xls, Word .docx/.doc, CSV, data tables)
    const fileAttachments = (attachments || []).filter(a => a.type === 'file' || (a.type as string) === 'document');
    if (fileAttachments.length > 0) {
        const fileDirectives = fileAttachments.map(f => {
            const fPath = f.path || (typeof f.content === 'string' && (f.content.includes('/') || f.content.includes('\\')) ? f.content : '') || f.name;
            const ext = f.name?.split('.').pop()?.toLowerCase() || '';
            const isExcel = ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'tsv';
            const isPdf = ext === 'pdf';
            const isDocx = ext === 'docx' || ext === 'doc';
            const typeLabel = isExcel ? 'Excel Spreadsheet / Data Table' : isPdf ? 'PDF Document' : isDocx ? 'Word Document' : 'Document File';
            const meta = (f as any).metadata || {};

            let companionInfo = '';
            if (meta.markdownPath) {
                companionInfo = `Extracted Markdown Path: ${meta.markdownPath}\nTotal Chunks: ${meta.totalChunks || 'N/A'}, Total Pages: ${meta.totalPages || 'N/A'}\n`;
            }

            return (
                `<system_directive source="file_attachment">\n` +
                `Attached Document/File: "${f.name}"\n` +
                `File Location: ${fPath}\n` +
                `Document Type: ${typeLabel}\n` +
                companionInfo +
                `Directive: The user attached a ${typeLabel}, stored in the agent session artifacts directory above.\n` +
                `To extract, read, and reason over this document:\n` +
                `- Use 'memx_tool(action="ingest", file_path="${fPath}")' to ingest and vectorize this document into a high-performance searchable knowledge capsule.\n` +
                `- Use 'memx_tool(action="query", query="<question>")' to perform deep semantic search over specific tables, pinouts, limits, and sections.\n` +
                `- If an extracted companion Markdown file is provided (${meta.markdownPath || 'available'}), use 'read_file' to inspect the complete decompiled document and table structures directly.\n` +
                `${isExcel ? `- For Excel (.xlsx, .xls) and CSV spreadsheets, inspect individual sheets, columns, and rows to extract structured parameters.\n` : ''}` +
                `Complete the user's request using the ingested RAG knowledge, markdown structure, and extracted data.\n` +
                `</system_directive>`
            );
        }).join('\n\n');
        delta = delta ? `${delta}\n\n${fileDirectives}` : fileDirectives;
    }

    // 4. YouTube Video Attachments
    const youtubeAttachments = (attachments || []).filter(a =>
        a.name?.toLowerCase().includes('youtube') ||
        (a as any).metadata?.source === 'youtube-memx' ||
        (a.content && (a.content.includes('youtu.be') || a.content.includes('youtube.com')))
    );
    if (youtubeAttachments.length > 0) {
        const ytDirectives = youtubeAttachments.map(yt => {
            const meta = (yt as any).metadata || {};
            return (
                `<system_directive source="youtube_attachment">\n` +
                `Attached YouTube Resource: "${yt.name}"\n` +
                `${yt.path ? `Transcript Artifact Path: ${yt.path}\n` : ''}` +
                `${meta.capsulePath ? `MEMX Capsule Path: ${meta.capsulePath}\n` : ''}` +
                `Directive: The user attached YouTube video context, ingested into the agent session artifacts.\n` +
                `- Use 'memx_tool(action="query", capsule_path="${meta.capsulePath || ''}", query="<question>")' to query timestamps, spoken explanations, and code snippets from the video transcript.\n` +
                `- Read the companion transcript markdown file using 'read_file' for full textual review.\n` +
                `</system_directive>`
            );
        }).join('\n\n');
        delta = delta ? `${delta}\n\n${ytDirectives}` : ytDirectives;
    }

    // 5. Web Link Attachments
    const webAttachments = (attachments || []).filter(a =>
        a.type === 'link' || (a as any).metadata?.source === 'web' ||
        (typeof a.content === 'string' && a.content.startsWith('http') && !a.content.includes('youtube.com') && !a.content.includes('youtu.be'))
    );
    if (webAttachments.length > 0) {
        const webDirectives = webAttachments.map(w => {
            const url = (w as any).metadata?.url || w.content;
            return (
                `<system_directive source="web_link_attachment">\n` +
                `Attached Web Link: "${w.name}"\n` +
                `URL: ${url}\n` +
                `Directive: The user attached an external web resource. Use web tools or fetch to inspect the documentation, API, or webpage content as needed.\n` +
                `</system_directive>`
            );
        }).join('\n\n');
        delta = delta ? `${delta}\n\n${webDirectives}` : webDirectives;
    }

    // 6. Arc Browser Active Web Page Context:
    // ONLY include when Arc Browser is ACTUALLY the currently visible view (active tab in command panel)!
    // If user is viewing code (e.g. esp_blink.ino), electronics, or circuit, browser is in the background and must NOT be sent.
    const isSpecialistSession = Boolean(specialistAgentId) || ['PICO', 'OFFICE', 'SHOPPEE', 'DATACORE', 'SENSOR', 'PLAN'].includes(modePillar);
    if (!isSpecialistSession && isArcBrowserActive(activeFile)) {
        try {
            const browserBlock = buildBrowserContextBlock();
            if (browserBlock && !delta.includes('<arc_browser_context>')) {
                delta = delta ? `${delta}\n\n${browserBlock}` : browserBlock;
            }
        } catch {}
    }

    return delta;
}
