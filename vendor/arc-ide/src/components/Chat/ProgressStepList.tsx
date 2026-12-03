/**
 * ProgressStepList - Antigravity-style progress display
 * 
 * Shows numbered steps with tool sub-items:
 * 
 * Progress Updates                    Collapse all ▼
 * ─────────────────────────────────────────────────────
 * 1  Researching exact edit approach...
 *    ⊕ Searched web for "Aider AI..."
 *    
 * 2  Implementing search/replace block editing...
 *    📄 Analyzed fileTools.ts#L1-697
 *    Now let me implement the multi-block version...
 */
import React, { useState } from 'react';
import PipelineVisualizer from './PipelineVisualizer';

// Types
export interface ToolSubItem {
    id: string;
    name: string;           // Tool name: read_file, edit_file, etc.
    file?: string;          // Filename
    lineRange?: string;     // "#L1-697" or "lines 1-50"
    linesAdded?: number;    // +114
    linesRemoved?: number;  // -45
    query?: string;         // For search tools
    resultCount?: number;   // Number of results
    status: 'running' | 'complete' | 'failed';
    args?: any;             // Raw arguments object for expandable detailing
    result?: any;           // Raw tool result/output for expandable detailing
    invocationId?: string;   // Stable invocation identity for dedupe/merge
}

export interface ProgressStep {
    id: string;
    number: number;
    title: string;          // "Researching exact edit approach..."
    description?: string;   // Verbose explanation of what's happening
    status: 'running' | 'complete' | 'failed';
    tools: ToolSubItem[];
    isCollapsed?: boolean;
}

function formatToolResult(result: any): string {
    if (!result) return '';
    let parsed = result;
    
    // Loop to resolve double/triple stringified JSON
    let parseAttempts = 0;
    while (typeof parsed === 'string' && parseAttempts < 5) {
        const trimmed = parsed.trim();
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
            try {
                parsed = JSON.parse(trimmed);
                parseAttempts++;
            } catch (e) {
                // If JSON parsing fails due to literal control characters, try to escape them
                try {
                    const sanitized = trimmed
                        .replace(/\r/g, '\\r')
                        .replace(/\n/g, '\\n')
                        .replace(/\t/g, '\\t');
                    parsed = JSON.parse(sanitized);
                    parseAttempts++;
                } catch (e2) {
                    break; // parsing failed completely, keep as-is
                }
            }
        } else {
            break;
        }
    }
    
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.content === 'string') return parsed.content;
        if (typeof parsed.result === 'string') return parsed.result;
        if (typeof parsed.message === 'string') return parsed.message;
    }
    if (typeof parsed === 'string') return parsed;
    return JSON.stringify(parsed, null, 2);
}

// Tool display config - monochromatic grey icons
// Export for use in ChatNode
export const TOOL_DISPLAY: Record<string, { icon: string; verb: string; pastVerb: string }> = {
    // Core File System (Core 5)
    'read_file':              { icon: 'description',      verb: 'Reading',     pastVerb: 'Read' },
    'write_file':             { icon: 'edit_document',   verb: 'Writing',     pastVerb: 'Created' }, // NEW files
    'edit_file':              { icon: 'edit_note',       verb: 'Editing',     pastVerb: 'Edited' }, // EXISTING files
    'list_dir':               { icon: 'folder_open',     verb: 'Listing',     pastVerb: 'Listed' },
    'explore_codebase':       { icon: 'manage_search',   verb: 'Searching',   pastVerb: 'Searched' },

    // Terminal
    'run_terminal_command':   { icon: 'terminal', verb: 'Running',     pastVerb: 'Ran' },
    'read_terminal_output':   { icon: 'wysiwyg', verb: 'Reading',     pastVerb: 'Read' },
    'send_terminal_input':    { icon: 'keyboard_return', verb: 'Sending',     pastVerb: 'Sent' },

    // Arduino & Hardware
    'arduino_cli':            { icon: 'developer_board', verb: 'Arduino CLI', pastVerb: 'Arduino CLI' },
    'manage_arduino_sketch':  { icon: 'code_blocks', verb: 'Managing',    pastVerb: 'Managed' },
    'compile_sketch':         { icon: 'verified',         verb: 'Compiling',   pastVerb: 'Compiled' },
    'compile_arduino_sketch': { icon: 'verified',         verb: 'Compiling',   pastVerb: 'Compiled' },
    'upload_sketch':          { icon: 'bolt',             verb: 'Uploading',   pastVerb: 'Uploaded' },
    'upload_arduino_sketch':  { icon: 'bolt',             verb: 'Uploading',   pastVerb: 'Uploaded' },
    'manage_arduino_board':   { icon: 'memory', verb: 'Configuring', pastVerb: 'Configured' },
    'manage_arduino_library': { icon: 'library_books', verb: 'Managing',    pastVerb: 'Managed' },
    'manage_serial':          { icon: 'usb', verb: 'Serial',      pastVerb: 'Serial' },

    // Debug
    'debug_probe':            { icon: 'bug_report', verb: 'Debugging',   pastVerb: 'Debugged' },
    'analyze_crash_dump':     { icon: 'medical_services', verb: 'Analyzing',   pastVerb: 'Analyzed' },

    // Agent Control
    'task_boundary':          { icon: 'flag', verb: 'Phase',       pastVerb: 'Phase' },
    'manage_task':            { icon: 'task', verb: 'Task',        pastVerb: 'Task' },
    'complete_task':          { icon: 'check_circle', verb: 'Completing',   pastVerb: 'Completed' },

    // Knowledge & Memory
    'manage_memory':          { icon: 'network_intelligence', verb: 'Remembering', pastVerb: 'Remembered' },
    'remember_fact':          { icon: 'network_intelligence', verb: 'Remembering', pastVerb: 'Remembered' },
    'search_memories':        { icon: 'bookmark_manager', verb: 'Recalling', pastVerb: 'Recalled' },
    'delete_memory':          { icon: 'bookmark_remove', verb: 'Forgetting', pastVerb: 'Forgot' },
    'datasheet_hunter':       { icon: 'menu_book', verb: 'Finding',     pastVerb: 'Found' },
    'manage_web':             { icon: 'language', verb: 'Web',         pastVerb: 'Web' },

    // Arcnet
    'arcnet_query':           { icon: 'hub', verb: 'Querying',    pastVerb: 'Queried' },
    'arcnet_link':            { icon: 'link', verb: 'Linking',     pastVerb: 'Linked' },
    'arcnet_learn':           { icon: 'school', verb: 'Learning',    pastVerb: 'Learned' },

    // Shoppee Specialist (ArcWorld Storefront)
    'search_products':        { icon: 'shopping_basket', verb: 'Searching',   pastVerb: 'Searched' },
    'get_product_details':    { icon: 'description',     verb: 'Fetching',    pastVerb: 'Fetched' },
    'manage_cart':            { icon: 'shopping_cart',   verb: 'Cart',        pastVerb: 'Cart' },
    'process_bom':            { icon: 'account_tree',    verb: 'Optimizing',  pastVerb: 'Optimized' },
    'get_related_products':   { icon: 'category',        verb: 'Exploring',   pastVerb: 'Explored' },
    'scrape_url':             { icon: 'public',          verb: 'Scraping',    pastVerb: 'Scraped' },
    'run_script':             { icon: 'play_circle',     verb: 'Executing',   pastVerb: 'Executed' },

    // Voice Companion (Phonon 31M)
    'voice_response':         { icon: 'record_voice_over', verb: 'Speaking',   pastVerb: 'Spoke' },
};

// Shared Tool Styles
export const TOOL_STYLES = `
    .progress-step-list {
        margin: 12px 0;
        border-radius: 8px;
        background: var(--bg-card);
        border: 1px solid rgba(60, 60, 80, 0.3);
        overflow: hidden;
    }
    
    .progress-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 14px;
        background: var(--bg-elevated);
        border-bottom: 1px solid rgba(60, 60, 80, 0.3);
    }
    
    .progress-title {
        font-size: 12px;
        color: #94a3b8;
        font-weight: 500;
    }
    
    .collapse-all-btn {
        background: none;
        border: none;
        color: #64748b;
        font-size: 11px;
        cursor: pointer;
        padding: 4px 8px;
        border-radius: 4px;
    }
    
    .collapse-all-btn:hover {
        background: rgba(255, 255, 255, 0.05);
        color: #94a3b8;
    }
    
    .progress-steps {
        padding: 8px 0;
    }
    
    .progress-step {
        padding: 0 14px;
        margin-bottom: 4px;
    }
    
    .progress-step:last-child {
        margin-bottom: 0;
    }
    
    .step-header {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 6px 0;
        cursor: pointer;
    }
    
    .step-header:hover {
        background: rgba(255, 255, 255, 0.02);
    }
    
    .step-number {
        min-width: 20px;
        color: #64748b;
        font-size: 12px;
        font-weight: 500;
    }
    
    .step-title {
        flex: 1;
        color: #e2e8f0;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.4;
    }
    
    .step-chevron {
        color: #64748b;
        font-size: 10px;
    }
    
    .progress-step.running .step-title {
        color: #60a5fa;
    }
    
    .progress-step.failed .step-title {
        color: #f87171;
    }
    
    .step-content {
        margin-left: 30px;
        padding-bottom: 8px;
    }
    
    .tool-sub-item {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 4px 0;
        font-size: 12px;
        cursor: pointer;
        min-width: 0;
    }
    
    .tool-indicator {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        color: #94a3b8;
        opacity: 0.8;
    }
    
    .tool-expand {
        color: #64748b;
        font-size: 10px;
        margin-left: 4px;
    }
    
    .tool-sub-item-wrapper {
        margin-bottom: 2px;
    }
    
    .tool-text {
        color: #94a3b8;
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
        word-break: break-word;
    }
    
    .tool-changes {
        display: flex;
        gap: 6px;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        font-size: 11px;
    }
    
    .lines-added {
        color: #4ade80;
    }
    
    .lines-removed {
        color: #f87171;
    }
    
    .tool-details {
        margin-left: 24px;
        padding: 8px 12px;
        margin-top: 4px;
        background: var(--bg-panel);
        border-radius: 6px;
        border-left: 2px solid rgba(99, 102, 241, 0.3);
    }
    
    .detail-row {
        font-size: 11px;
        color: #94a3b8;
        padding: 2px 0;
    }
    
    .detail-label {
        color: #64748b;
        margin-right: 6px;
    }
    
    .open-diff-btn {
        background: rgba(59, 130, 246, 0.1);
        border: 1px solid rgba(59, 130, 246, 0.3);
        color: #60a5fa;
        font-size: 10px;
        padding: 4px 10px;
        border-radius: 4px;
        cursor: pointer;
        margin-top: 8px;
    }
    
    .open-diff-btn:hover {
        background: rgba(59, 130, 246, 0.2);
    }
    
    .tool-spinner {
        width: 12px;
        height: 12px;
        border: 2px solid rgba(59, 130, 246, 0.3);
        border-top-color: #3b82f6;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
    }
    
    @keyframes spin {
        to { transform: rotate(360deg); }
    }
    
    .step-description {
        margin-top: 8px;
        padding: 8px 12px;
        background: var(--bg-panel);
        border-radius: 6px;
        color: #94a3b8;
        font-size: 12px;
        line-height: 1.5;
    }
`;

// ToolSubItem Component
export const ToolSubItemComponent: React.FC<{ tool: ToolSubItem; isStreaming?: boolean }> = ({ tool, isStreaming = false }) => {
    const [isExpanded, setIsExpanded] = useState(false);
    const config = TOOL_DISPLAY[tool.name] || { icon: 'smart_toy', verb: 'Running', pastVerb: 'Ran' };
    const verb = tool.status === 'running' ? config.verb : config.pastVerb;

    // Build display text based on tool type
    let displayText = verb;
    if (tool.file) {
        displayText = `${verb} ${tool.file}`;
        if (tool.lineRange) displayText += tool.lineRange;
    } else if (tool.query) {
        displayText = `${verb} "${tool.query.slice(0, 30)}${tool.query.length > 30 ? '...' : ''}"`;
    } else if (tool.name === 'arduino_cli') {
        displayText = tool.args?.command ? `Arduino CLI: ${tool.args.command}` : 'Arduino CLI';
    } else if (tool.name === 'manage_arduino_board') {
        displayText = tool.args?.action ? `Board Manager: ${tool.args.action}` : 'Board Manager';
    } else if (tool.name === 'manage_arduino_library') {
        displayText = tool.args?.action ? `Library Manager: ${tool.args.action}` : 'Library Manager';
    } else {
        displayText = `${verb} (${tool.name})`;
    }

    const hasChanges = tool.linesAdded !== undefined || tool.linesRemoved !== undefined;
    const toolDescription = tool.args?.explanation || tool.args?.description || tool.args?.reason || tool.args?.message;

    // Filter interesting arguments to show (exclude known routing/display args)
    const interestingArgs = tool.args ? [...Object.entries(tool.args).filter(([k]) => !['explanation', 'description', 'reason', 'message', 'query'].includes(k))].sort(([a], [b]) => { const preferredOrder = new Map<string, number>([['path', 0], ['file_path', 1], ['directory_path', 2], ['query', 3], ['pattern', 4], ['start_line', 5], ['end_line', 6], ['offset', 7], ['limit', 8], ['action', 9], ['name', 10], ['content', 11]]); const aRank = preferredOrder.get(a) ?? 100; const bRank = preferredOrder.get(b) ?? 100; if (aRank !== bRank) return aRank - bRank; return a.localeCompare(b); }) : [];

    const isArduinoUpload = (tool.name === 'manage_arduino_sketch' && tool.args?.action === 'upload') || 
                            (tool.name === 'upload_sketch') ||
                            (tool.name === 'upload_arduino_sketch') ||
                            (tool.name === 'arduino_cli' && String(tool.args?.command || '').includes('upload'));

    return (
        <div className="tool-sub-item-wrapper">
            <div className="tool-sub-item hover:text-white transition-colors duration-200" onClick={() => setIsExpanded(!isExpanded)}>
                <span className="tool-indicator">
                    {(isStreaming && tool.status === 'running') ? (
                        <span className="material-symbols-outlined text-[13px] animate-spin">sync</span>
                    ) : (
                        <span className="material-symbols-outlined text-[13px] text-violet-400">
                            {isArduinoUpload ? 'computer_arrow_up' : config.icon}
                        </span>
                    )}
                </span>
                <div className="flex flex-col flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="tool-text">{displayText}</span>
                        {hasChanges && (
                            <span className="tool-changes">
                                {tool.linesAdded !== undefined && <span className="lines-added">+{tool.linesAdded}</span>}
                                {tool.linesRemoved !== undefined && <span className="lines-removed">-{tool.linesRemoved}</span>}
                            </span>
                        )}
                        {(isStreaming && tool.status === 'running') && <span className="tool-spinner" />}
                    </div>
                    {toolDescription && (
                        <div className="mt-1 text-[12px] leading-5 text-text-secondary/90 whitespace-pre-wrap break-words">
                            {toolDescription}
                        </div>
                    )}

                    {/* Inline Pipeline for Hardware */}
                    {isArduinoUpload && (
                        <div className="mt-2 -ml-6">
                            <PipelineVisualizer
                                source={{ icon: 'computer_arrow_up', label: 'IDE' }}
                                target={{ icon: 'memory_alt', label: 'Board' }}
                                status={tool.status as any}
                                isStreaming={isStreaming}
                                centerLabels={{
                                    running: 'Uploading',
                                    complete: 'Success',
                                    failed: 'Failed'
                                }}
                            />
                        </div>
                    )}
                </div>
                <span className="tool-expand material-symbols-outlined" style={{ fontSize: '14px' }}>
                    {isExpanded ? 'expand_more' : 'chevron_right'}
                </span>
            </div>

            {isExpanded && (
                <div className="tool-details animate-in fade-in slide-in-from-top-1 duration-200">
                    {/* Render dynamic arguments */}
                    {interestingArgs.length > 0 && (
                        <div className="mb-3 grid grid-cols-2 gap-x-4 gap-y-1">
                            {interestingArgs.map(([k, v]) => (
                                <div key={k} className="flex items-start text-[10px] break-words">
                                    <span className="text-text-tertiary mr-1 shrink-0">{k}:</span>
                                    <span className="text-violet-200/80 font-sans">
                                        {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                    
                    {/* Running State */}
                    {(isStreaming && tool.status === 'running') && (
                        <div className="flex items-center gap-2 mt-2 px-2 py-1.5 bg-blue-500/10 border border-blue-500/20 rounded-md">
                            <span className="material-symbols-outlined text-xs text-blue-400 animate-spin">sync</span>
                            <span className="text-[10px] text-blue-300">Tool is currently executing...</span>
                        </div>
                    )}

                    {/* Result Output */}
                    {tool.result !== undefined && !(isStreaming && tool.status === 'running') && (
                        <div className="mt-2">
                            <span className="text-[10px] text-text-tertiary uppercase tracking-wider font-semibold mb-1 block">Execution Result</span>
                            <div className="bg-panel border border-white/5 rounded-md p-2.5 max-h-[300px] overflow-y-auto custom-scrollbar">
                                <pre className="text-[10px] text-violet-200/90 font-sans whitespace-pre-wrap break-words m-0">
                                    {formatToolResult(tool.result) || '(No output returned)'}
                                </pre>
                            </div>
                        </div>
                    )}

                    {hasChanges && (
                        <button className="mt-3 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 text-[10px] py-1 px-3 rounded transition-colors">
                            Open visual diff
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

// ... ProgressStepComponent ...
const ProgressStepComponent: React.FC<{
    step: ProgressStep;
    isLast: boolean;
    isStreaming?: boolean;
}> = ({ step, isLast, isStreaming = false }) => {
    const [isCollapsed, setIsCollapsed] = useState(false);

    // A step is visually "active" only when the overall stream is live AND its status is running
    const isActive = isStreaming && step.status === 'running';
    const statusClass = isActive ? 'running' : step.status === 'failed' ? 'failed' : 'complete';

    return (
        <div className={`progress-step ${statusClass}`}>
            <div className="step-header" onClick={() => setIsCollapsed(!isCollapsed)}>
                {/* Status icon — only animated when stream is live */}
                <span style={{ width: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    {isActive ? (
                        <span className="material-symbols-outlined" style={{ fontSize: 14, color: '#60a5fa', animation: 'spin 1s linear infinite' }}>sync</span>
                    ) : step.status === 'failed' ? (
                        <span className="material-symbols-outlined" style={{ fontSize: 14, color: '#f87171' }}>error</span>
                    ) : (
                        <span className="material-symbols-outlined" style={{ fontSize: 14, color: '#4ade80' }}>check_circle</span>
                    )}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <span className="step-title">{step.title}</span>
                    {step.description && (
                        <div style={{ fontSize: 10, color: '#64748b', fontStyle: 'italic', marginTop: 2, lineHeight: 1.3 }}>
                            {step.description}
                        </div>
                    )}
                </div>
                {step.tools.length > 0 && (
                    <span className="step-chevron material-symbols-outlined" style={{ fontSize: '16px' }}>
                        {isCollapsed ? 'chevron_right' : 'expand_more'}
                    </span>
                )}
            </div>

            {!isCollapsed && step.tools.length > 0 && (
                <div className="step-content">
                    {step.tools.map(tool => (
                        <ToolSubItemComponent key={tool.id} tool={tool} isStreaming={isStreaming} />
                    ))}
                </div>
            )}
        </div>
    );
};

// Main ProgressStepList Component
export const ProgressStepList: React.FC<{
    steps: ProgressStep[];
    title?: string;
    isCollapsed?: boolean;
    isStreaming?: boolean;
}> = ({ steps, title, isCollapsed = false, isStreaming = false }) => {
    // Internal state mirrors prop but allows user override
    const [collapsed, setCollapsed] = useState(isCollapsed);

    // Sync from prop when it changes (auto-collapse trigger)
    React.useEffect(() => {
        setCollapsed(isCollapsed);
    }, [isCollapsed]);

    if (steps.length === 0) return null;

    return (
        <div className="progress-step-list">
            {/* Header - Clickable to toggle */}
            <div className="progress-header" onClick={() => setCollapsed(!collapsed)} style={{ cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span className="material-symbols-outlined" style={{ fontSize: '16px', color: '#94a3b8', transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}>
                        expand_more
                    </span>
                    <span className="progress-title">{title || 'Progress Updates'}</span>
                </div>
                <span style={{ fontSize: '10px', color: '#64748b' }}>
                    {steps.length} {steps.length === 1 ? 'step' : 'steps'}
                </span>
            </div>

            {/* Steps - Conditional render based on collapsed state */}
            {!collapsed && (
                <div className="progress-steps animate-in slide-in-from-top-2 duration-200">
                    {steps.map((step, idx) => (
                        <ProgressStepComponent
                            key={step.id}
                            step={step}
                            isLast={idx === steps.length - 1}
                            isStreaming={isStreaming}
                        />
                    ))}
                </div>
            )}

            <style>{TOOL_STYLES}</style>
        </div>
    );
};

export default ProgressStepList;







