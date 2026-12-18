
import React from 'react';

export interface FileStore {
    files: Record<string, SketchFile>;
    fileTree: FileNode[];
    activeFile: string;
    openedFiles: string[];
    dirtyFiles: Set<string>;
    isFilesReady: boolean;
    isActiveFileReady: boolean;
    vcsStatus: Record<string, string>;
    syncFiles: () => Promise<void>;
    handleFileChange: (fileId: string) => void;
    handleUpdateFileContent: (fileId: string, content: string) => void;
    handleCreateFile: (fileName?: string) => Promise<string | undefined>;
    handleCreateFileAt: (parentPath: string, fileName: string, content?: string) => Promise<string>;
    handleCreateFolderAt: (parentPath: string, folderName: string) => Promise<string>;
    handleRenamePath: (oldPath: string, newName: string) => Promise<string>;
    handleDeleteFile: (fileId: string) => Promise<void>;
    handleSaveFile: (fileId?: string) => Promise<boolean>;
    handleCloseFile: (fileId: string) => void;
    handleSaveAs: (newName?: string) => Promise<boolean>;
    handleImportFile: (event: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
    addExternalFile: (filePath: string, content: string) => void;
    handleCreateProject: (projectName?: string, boardName?: string) => Promise<void>;
    setOpenedFiles: (files: string[]) => void;
    setActiveFile: (fileId: string) => void;
    handleOpenVirtualBrowser: (url?: string) => void;
    setFiles: React.Dispatch<React.SetStateAction<Record<string, SketchFile>>>;
}

export interface FileTab {
    id: string;
    name: string;
    active: boolean;
}

export interface TerminalTab {
    id: string;
    name: string;
    active: boolean;
}

export interface CodeLine {
    number: number;
    content: React.ReactNode;
}

export interface ChatAttachment {
    id: string;
    type: 'image' | 'file' | 'code' | 'video';
    name: string;
    content: string;
    path?: string;
    mimeType?: string;
    metadata?: Record<string, any>;
}

// ============================================================================
// MESSAGE PARTS — Interleaved text + tool rendering (AG-UI pattern)
// ============================================================================

export type MessagePart =
    | { type: 'text';       content: string; order: number; passIndex?: number; thought?: boolean; thoughtSignature?: string }
    | { type: 'thought';    content: string; order: number; passIndex?: number; collapsed?: boolean; duration?: number }
    | { type: 'tool_group'; steps: AgentStep[]; order: number }
    | { type: 'interrupt';  content: string; order: number; passIndex?: number; id?: string; timestamp?: number }
    | { type: 'phase';      content: string; order: number; passIndex?: number };

export interface ChatMessage {
    id: string;
    role: 'user' | 'model' | 'function';
    text: string;
    timestamp: number;
    sequence?: number;
    isError?: boolean;
    toolCalls?: any[];
    toolResults?: any[];
    attachments?: ChatAttachment[];
    blocks?: any[];
    thought?: string;
    agentName?: string;
    usage?: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cachedTokens?: number;
        normal_input?: number;
        cached_input?: number;
        output_tokens?: number;
        estimatedCost?: number;
        providerCallCount?: number;
        byModel?: Record<string, { promptTokens: number; completionTokens: number; totalTokens: number }>;
        totalLatencySec?: number;
        provider?: string;
        model?: string;
    };
    thinking?: string;
    reasoning?: string;
    steps?: AgentStep[];
    isStreaming?: boolean;
    /** Set to true when the stream was cut short by a network error so UI can show a Continue button */
    isInterrupted?: boolean;
    /** Total turn elapsed execution duration in milliseconds */
    durationMs?: number;
    commitId?: string;
    /** File diff statistics for this turn (DeepSeek/Codex style tracking) */
    diffStats?: ChatFileDiffStat[];
    /** The final summary from `complete_task` — rendered as a special highlighted card at the bottom of the message */
    taskSummary?: string;
    /** For error messages: the last user text to replay on retry */
    retryText?: string;
    /** Ordered interleaved parts: text segments and tool groups in generation order */
    parts?: MessagePart[];
    /** The actual error message associated with this failed stream */
    errorMessage?: string;
    /** Marks a unified Codex-style compaction checkpoint message (replaces archived older turns in UI/prompt) */
    isCompactionCheckpoint?: boolean;
    /** Metadata linking a compaction checkpoint to its hidden uncompressed archive inside <project>/.adk/memory/archives/ */
    compactionMeta?: {
        archivePath?: string;
        archivedMessageCount?: number;
        originalTokens?: number;
        compressedTokens?: number;
        compactedAt?: number;
    };
}

export interface ChatFileDiffHunk {
    oldText: string | null;
    newText: string;
}

export interface ChatFileDiffStat {
    path: string;
    basename?: string;
    added: number;
    removed: number;
    status?: string;
    diff?: string;
    hunks?: ChatFileDiffHunk[];
}

// ============================================================================
// AGENT STEP - Copilot-style step visualization
// ============================================================================

export type AgentStepType = 'plan' | 'tool' | 'verify' | 'final' | 'error' | 'text' | 'mode_change' | 'file_edit' | 'build' | 'upload';

export interface AgentStep {
    id: string;
    type: AgentStepType;
    title: string;
    thought?: string;
    details?: any;
    status: 'pending' | 'running' | 'complete' | 'failed';
    timestamp: number;
    tool?: string;
    passIndex?: number;
    tokensIn?: number;
    tokensOut?: number;
}

// ============================================================================
// TASK-BASED RENDERING - Antigravity-style structured display
// ============================================================================

export type TaskStep = {
    id: number;
    description: string;
    status: 'pending' | 'running' | 'done' | 'error';
    tool?: string;
    result?: string;
};

export type TaskBlock = {
    id: string;
    taskName: string;
    taskSummary: string;
    status: 'thinking' | 'executing' | 'complete' | 'error';
    thinkingTime?: number;
    thinkingContent?: string;
    thinkingExpanded?: boolean;
    filesEdited: string[];
    steps: TaskStep[];
    startTime: number;
    endTime?: number;
};

// --- REAL BACKEND & FILESYSTEM TYPES ---

export interface SketchFile {
    id: string;
    name: string;
    content: string;
    binaryContent?: Uint8Array | null;
    isLoaded?: boolean;
    language: 'cpp' | 'h' | 'ino' | 'json' | 'markdown' | 'text' | 'pdf';
    parentId: string;
    updatedAt: number;
    path?: string;
}

export interface FileNode {
    id: string;
    name: string;
    type: 'folder' | 'file' | 'ino';
    children?: FileNode[];
    isOpen?: boolean;
    parentId?: string;
    path?: string;
    isDataVault?: boolean;
}

export interface BuildResult {
    id: string;
    status: 'success' | 'failed';
    sketch: string;
    board: string;
    boardFQBN?: string;
    timestamp: string;
    duration: string;
    flash?: string;
    sram?: string;
    hash: string;
    output?: string;
    binPath?: string;
    sizeBytes?: number;
    canFlash?: boolean;
}

export interface BuildArtifact {
    id: string;
    sketch_name: string;
    board_fqbn: string;
    board_name: string;
    timestamp: number;
    bin_path: string;
    size_bytes: number;
    compile_log: string;
    success: boolean;
}

export interface Commit {
    id: string;
    hash: string;
    message: string;
    timestamp: number;
    author: string;
    branch: string;
    tags?: string[];
    filesSnapshot: Record<string, SketchFile>;
}

export interface FirmwareItem {
    id: string;
    name: string;
    url: string;
    board: string;
    timestamp: number;
    size: number;
}

// --- BOARD CONFIG OPTIONS ---

export interface BoardConfigValue {
    value: string;
    value_label: string;
    selected: boolean;
}

export interface BoardConfigOption {
    option: string;
    option_label: string;
    values: BoardConfigValue[];
}

export interface BoardDetails {
    fqbn: string;
    name: string;
    config_options: BoardConfigOption[];
}

// --- LOCAL ADK / GO BACKEND TYPES ---

export interface LocalPort {
    path: string;
    manufacturer: string;
    serialNumber: string;
    productId: string;
    vendorId: string;
    fqbn?: string;
    isUsb?: boolean;
    isBluetooth?: boolean;
}

export interface ADKResponse {
    success: boolean;
    output: string;
    binaryPath?: string;
}

// --- CLI / MCP TYPES ---

export interface CLILibrary {
    name: string;
    version: string;
    sentence: string;
    paragraph?: string;
    types?: string[];
    author: string;
    maintainer?: string;
    website: string;
    architectures: string[];
    installed?: boolean;
    installedVersion?: string;
    availableVersion?: string;
    category?: string;
}

export interface RealPinMap {
    pins: { 
        pin: string; 
        name?: string; 
        number?: string | number; 
        function: string; 
        functions?: string[]; 
        type: string; 
        types?: string[]; 
        aliases?: string[];
    }[];
    board: string;
    boardName?: string;
    fqbn?: string;
    status?: 'success' | 'failed' | 'partial' | 'real';
    notes?: string[];
    sourceFiles?: string[];
}

export interface StructuredBoardDetails {
    name: string;
    fqbn: string;
    platform: any;
    cpu: any;
    usb?: { vid: string; pid: string };
    config_options: any[];
    configOptions?: any[];
}

export interface DataLiveSample {
    timestamp_ms: number;
    values: number[];
}

export interface DataLiveSnapshot {
    session_id: string;
    sample_count: number;
    elapsed_ms: number;
    channel_count: number;
    channel_names: string[];
    csv_size_bytes: number;
    samples: DataLiveSample[];
    last_error?: string;
}

export interface DataSessionFileInfo {
    name: string;
    path: string;
    size_bytes: number;
    created_at: number;
    modified_at?: number;
}

export interface DataSessionMeta {
    id: string;
    name: string;
    status: 'running' | 'stopped';
    port?: string;
    created_at: number;
    sample_count: number;
    channel_count: number;
    channel_names: string[];
    csv_size_bytes: number;
}

export interface DataSessionStats {
    session_id: string;
    sample_count: number;
    duration_s: number;
    channel_count: number;
    channel_names: string[];
    csv_size_bytes: number;
    parquet_size_bytes?: number;
    channels: { channel: string; min: number; max: number; mean: number }[];
}

export interface PolarsProfileResult {
    column_count: number;
    row_count: number;
    numeric_columns: { column: string; dtype: string; min: number; max: number; mean: number; std: number }[];
}

export interface RhaiAnalysisResult {
    output_json: any;
}

export interface BoardPackage {
    name: string;
    id: string;
    version: string;
    latest: string;
    latestVersion?: string;
    installed: boolean;
    installedVersion?: string;
    maintainer: string;
    author?: string;
    website: string;
    help: { online: string };
    architecture: string;
    boards?: { name: string; fqbn: string }[];
}

export interface MCPTool {
    name: string;
    description: string;
    inputSchema?: any;
}

// --- AG-UI DYNAMIC CONTROL PANEL TYPES ---

export type WidgetType = 'slider' | 'gauge' | 'button' | 'toggle' | 'display' | 'chart' | 'color';

export interface WidgetTemplate {
    id: string;
    label: string;
    icon: string;
    baseType: WidgetType;
    defaultW: number;
    defaultH: number;
    defaultProps: any;
}

export interface ControlWidget {
    id: string;
    type: WidgetType;
    label: string;
    x: number;
    y: number;
    w: number;
    h: number;
    binding?: string;
    props: {
        min?: number;
        max?: number;
        value?: number | string | boolean;
        unit?: string;
        color?: string;
        sendOnChange?: boolean;
        icon?: string;
    };
}

export interface ControlPanelState {
    title: string;
    layout: 'canvas';
    widgets: ControlWidget[];
}

export interface SettingsAreaProps {
    isOpen: boolean;
    onClose: () => void;
    currentThemeId: string;
    onThemeChange: (theme: string) => void;
    showMinimap: boolean;
    onToggleMinimap: (show: boolean) => void;
    onScanSketchbook: () => Promise<void>;
    currentProjectPath?: string;
    sketchbookPath?: string;
    onFlashFirmware?: (url: string, board: string) => void;
    networkState?: any;
}

export interface FooterProps {
    onToggleTerminal?: () => void;
    isTerminalOpen?: boolean;
    isEditorView?: boolean;
    onOpenProblems?: () => void;
    cursorPosition?: { line: number, col: number };
    chatHistoryLength?: number;
    recentLogs?: string[];
    onClearLogs?: () => void;
    connectedBoard?: string;
    isConnectedToActivePort?: boolean;
    networkStatus?: 'connected' | 'reconnecting' | 'offline' | 'engine-down' | 'degraded';
    latencyMs?: number;
    engineVersion?: string;
    isRagUp?: boolean;
    totalChunks?: number;
    vectorizedChunks?: number;
    totalFiles?: number;
    projectMemories?: number;
    globalMemories?: number;
    probeConnected?: boolean;
    probeName?: string;
    errorCount?: number;
    warningCount?: number;
}

export interface OfficeState {
    type: 'word' | 'sheets' | 'slides';
    docSlug: string;
    page: number | string;
    heading: string;
}

export interface UIState {
    activeView: string;
    activeFile: string;
    selectedBoard: string;
    selectedBoardFQBN: string;
    runTarget: 'local' | 'cloud';
    isTerminalOpen: boolean;
    selectedWidgetId: string | null;
    connectedPort: string | null;
    baudRate: number | string;
    uiDesignerCode?: AIDesignerState;
    officeState?: OfficeState;
    ecadContext?: {
        projectName?: string;
        projectRoot?: string;
        rootSchPath?: string | null;
        pcbPath?: string | null;
        activeTab?: string;
        activeSheet?: string | null;
        selectedRef?: string | null;
        selectedNet?: string | null;
        ercStatus?: string;
        drcStatus?: string;
    };
}

export type AppMode = 'code' | 'control' | 'circuit' | 'mcad' | 'command-center' | 'features' | 'ui-designer' | 'hardware' | 'knowledge' | 'office' | 'source-control' | 'extensions' | 'agent' | 'terminal' | 'tasks' | 'debugger';

export type TileId = 'command-center' | 'code' | 'control' | 'terminal' | 'tasks' | 'hardware' | 'source-control' | 'circuit' | 'mcad' | 'knowledge' | 'office' | 'extensions' | 'search' | 'debugger' | 'tools';

export interface AgentPaneNode {
    type: 'pane';
    id: string;
    tiles: TileId[];
    activeTile: TileId;
}

export interface AgentSplitNode {
    type: 'split';
    id: string;
    direction: 'horizontal' | 'vertical';
    splitRatio: number;
    first: AgentLayoutNode;
    second: AgentLayoutNode;
}

export type AgentLayoutNode = AgentPaneNode | AgentSplitNode;

export interface AIDesignerState {
    html: string;
    css: string;
    js: string;
    lastGenerated?: number;
}

export interface USBPMetadata {
    unit?: string;
    min?: number;
    max?: number;
    raw?: string;
}

export interface USBPMessage {
    type: 'TELEMETRY' | 'COMMAND' | 'REQUEST' | 'RESPONSE';
    key: string;
    value: any;
    id?: string;
    port?: string;
    meta?: USBPMetadata;
    timestamp: number;
}


export interface PendingUSBPCommand {
    id: string;
    port: string;
    key: string;
    value: any;
    source: 'ui' | 'ai' | 'terminal' | 'system';
    status: 'pending' | 'confirmed' | 'failed' | 'timeout';
    createdAt: number;
    updatedAt: number;
    matchedAt?: number;
}

export interface HardwareRuntimeValue {
    key: string;
    value: any;
    port?: string;
    meta?: USBPMetadata;
    lastUpdated: number;
    source: 'telemetry' | 'command';
}

export interface HardwareRuntimeSnapshot {
    port: string | null;
    baud: number | null;
    connected: boolean;
    streaming: boolean;
    lastTelemetryAt: number | null;
    values: Record<string, HardwareRuntimeValue>;
    pendingCommands: PendingUSBPCommand[];
}

export interface CLIProgrammer {
    id: string;
    name: string;
}

export interface CLIBoard {
    name: string;
    fqbn: string;
    version?: string;
}

// --- CLI BOARD DETAILS ---

export interface CLIBoardDetails {
    name: string;
    fqbn: string;
    platform: {
        ID: string;
        installed: string;
        latest: string;
        name: string;
        version: string;
        architecture: string;
    };
    cpu: {
        name: string;
        architecture: string;
        core: string;
        variant: string;
    };
    usb?: {
        vid: string;
        pid: string;
    };
    config_options: {
        option: string;
        value?: string;
        values?: { value: string, selected?: boolean }[];
    }[];
    programmers?: CLIProgrammer[];
}

// --- GRAPH ENGINE TYPES ---

export interface GraphCheckpoint<State> {
    threadId: string;
    step: number;
    state: State;
    node: string;
    timestamp: number;
}

// --- THEME TYPES ---

export type ThemeTextureKind = 'mezzotint' | 'diamond-dots' | 'hatching' | 'flow-lines';

export interface ThemeAtmosphere {
    /** Ordered 5-stop color ramp for textured royal atmosphere & preview swatches */
    stops: readonly string[];
    /** Subtle architectural texture motif rendered on ambient layers & swatches */
    texture: ThemeTextureKind;
    /** Subtle top-edge tonal glow weight on floating panels (0..1) */
    panelGlow?: number;
}

export interface AppTheme {
    id: string;
    name: string;
    type: 'dark' | 'light';
    collection?: 'royal' | 'standard';
    atmosphere?: ThemeAtmosphere;
    colors: Record<string, string>;
    monacoTheme: string;
}

// --- OTA TYPES ---

export interface OTADevice {
    id: string;
    name: string;
    version: number;
    ip: string;
    online: boolean;
}

// --- AGENT WORKFLOW TYPES ---

export interface AgentLog {
    id: number;
    timestamp: string;
    message: string;
    type: 'info' | 'warning' | 'error' | 'success';
    agentName?: string;
}

export interface AgentConfig {
    model: string;
    temperature: number;
    systemPrompt: string;
    tools: string[];
}

export interface Agent {
    id: string;
    name: string;
    role: string;
    description?: string;
    type?: string;
    status: 'idle' | 'working' | 'complete' | 'failed';
    icon?: string;
    color: string;
    lastAction: string;
    progress: number;
    logs: AgentLog[];
    config?: AgentConfig;
}

export interface AgentTaskPlan {
    id: string;
    role: string;
    description: string;
    status: 'pending' | 'working' | 'complete' | 'failed';
}

// --- HARDWARE DEBUG TYPES ---

export interface DebugBreakpoint {
    file: string;
    line: number;
    active: boolean;
}

export interface DebugVariable {
    name: string;
    value: string;
    type?: string;
    address?: string;
}

export interface DebugSession {
    isActive: boolean;
    strategy: 'basic' | 'pro';
    haltedFile?: string;
    haltedLine?: number;
    locals: DebugVariable[];
    backtrace: string[];
    breakpoints: DebugBreakpoint[];
    error?: string;
}

export interface HardwareDebugState {
    session: DebugSession;
    isProPossible: boolean;
    probeConnected: boolean;
    probeName?: string;
}

// --- COMPILER / UPLOAD PROGRESS TYPES ---

export type CompilerStage = 'idle' | 'compiling' | 'uploading' | 'success' | 'error';

export interface CompilerProgressInfo {
    active: boolean;
    operation: 'verify' | 'upload' | null;
    stage: CompilerStage;
    board: string;
    port?: string;
    sketchName?: string;
    elapsedSeconds: number;
    currentStep: string;
    progressPercent?: number;
    errorSummary?: string;
    durationMs?: number;
    flashStats?: { used: number; max: number; percent?: number };
    ramStats?: { used: number; max: number; percent?: number };
    initiator?: 'user' | 'ai';
    hidePopup?: boolean;
}

