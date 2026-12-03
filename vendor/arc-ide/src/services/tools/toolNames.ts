/**
 * ToolNames - Complete unified tool name definitions
 * 
 * This follows the ADK Engine Registry (Source of Truth)
 */

/**
 * Tool categories for grouping
 */
export enum ToolCategory {
    FileSystem = 'File System',
    Arduino = 'Arduino',
    DataCore = 'DataCore',
    SubAgents = 'Sub-Agents',
    Web = 'Web',
    Git = 'Git',
    VCS = 'VCS',
    Task = 'Task',
    Knowledge = 'Knowledge',
    Terminal = 'Terminal',
    UIDesigner = 'UI Designer',
    Office = 'Office',
    Shoppee = 'Shoppee',
    KiCad = 'KiCad',
    Circuit = 'Circuit',
    Voice = 'Voice',
    Media = 'Media & Vision',
    UINavigation = 'UI Navigation',
}

/**
 * Complete enum of ALL tool names from ADK Engine Registry
 */
export enum ToolName {
    // === CategoryFileSystem ===
    ListDir = 'list_dir',
    ReadFile = 'read_file',
    WriteFile = 'write_file',
    EditFile = 'edit_file',
    ExploreCodebase = 'explore_codebase',
    LoadToEditor = 'load_to_editor',
    ManageProject = 'manage_project',

    // === CategoryArduino & Embedded Debug ===
    ManageArduinoSketch = 'manage_arduino_sketch',
    ManageArduinoLibrary = 'manage_arduino_library',
    ManageArduinoBoard = 'manage_arduino_board',
    ManageSerial = 'manage_serial',
    ArduinoCli = 'arduino_cli',
    // Niche Hardware Debug MCP Tools (probe-rs SWD/JTAG & Silicon Trace)
    SetDebugStrategy = 'set_debug_strategy',
    DebugStart = 'debug_start',
    DebugStop = 'debug_stop',
    DebugCommand = 'debug_command',
    DebugSetBreakpoints = 'debug_set_breakpoints',
    DebugProfile = 'debug_profile',
    DebugTrace = 'debug_trace',
    DebugCrash = 'debug_crash',
    DebugSnapshot = 'debug_snapshot',
    ReadMcuRegisters = 'read_mcu_registers',
    TraceSignals = 'trace_signals',
    DebugProbe = 'debug_probe', // Deprecated alias (use write_file / edit_file)

    // === CategoryTerminal ===
    RunTerminalCommand = 'run_terminal_command',
    ReadTerminalOutput = 'read_terminal_output',
    SendTerminalInput = 'send_terminal_input',
    ReadGlobalTerminal = 'read_global_terminal',
    CloseTerminal = 'close_terminal',
    RunParallelCommands = 'run_parallel_commands',
    CheckTerminalJob = 'check_terminal_job',
    CommandStatus = 'command_status',

    // === CategoryTask ===
    ChangeMode = 'change_mode',
    ManageTask = 'manage_task',
    TaskBoundary = 'task_boundary',
    CompleteTask = 'complete_task',
    WriteTaskFile = 'write_task_file',
    ManageTodos = 'manage_todos',
    SaveTask = 'save_task',
    SavePlan = 'save_plan',

    // === CategoryWeb ===
    ManageWeb = 'manage_web',
    SetPreference = 'set_preference',
    DatasheetHunter = 'datasheet_hunter',
    ReadWebPage = 'read_web_page',
    GoogleSearch = 'google_search',
    DeepWebSearch = 'deep_web_search',
    DeepWebFetch = 'deep_web_fetch',
    DownloadFile = 'download_file',
    GitClone = 'git_clone',

    // === CategoryKnowledge ===
    ArcnetQuery = 'arcnet_query',
    ArcnetLearn = 'arcnet_learn',
    ArcnetLink = 'arcnet_link',
    RagSearch = 'rag_search',
    MemxTool = 'memx_tool',
    CallSpecialistAgent = 'call_specialist_agent',
    KnowledgeAssistant = 'knowledge_assistant',
    RememberFact = 'remember_fact',
    SearchMemories = 'search_memories',
    DeleteMemory = 'delete_memory',
    MemoryList = 'memory_list',
    MemorySearch = 'memory_search',
    MemoryRead = 'memory_read',

    // === CategoryUIDesigner ===
    GenerateUiInterface = 'generate_ui_interface',

    // === Others/UI ===
    AnalyzeCrashDump = 'analyze_crash_dump',
    McpCallTool = 'mcp_call_tool',
    AddMCPServer = 'add_mcp_server',
    ExternalToolRun = 'external_tool_run',
    UseMCPTool = 'use_mcp_tool',
    ListMCPTools = 'list_mcp_tools',
    ToolSearch = 'tool_search',
    ManagePreferences = 'manage_preferences',
    DataCoreListSessions = 'datacore_list_sessions',
    DataCoreGetSessionStats = 'datacore_get_session_stats',
    DataCoreRunRhaiScript = 'datacore_run_rhai_script',
    DataCoreGetPythonEnv = 'datacore_get_python_env',
    DataCoreRunPython = 'datacore_run_python',
    DataCoreIngestMemex = 'datacore_ingest_memex',

    // === CategoryIntegration ===

    // === CategoryOffice ===
    OfficeApply = 'office_apply',
    OfficeScan = 'office_scan',
    OfficeSlidesInit = 'office_slides_init',
    OfficeSlidesUpdateTheme = 'office_slides_update_theme',
    OfficeSlidesCrud = 'office_slides_crud',
    OfficeSlidesEditContent = 'office_slides_edit_content',
    OfficeAssetManager = 'office_asset_manager',
    WordGetOutline = 'word_get_outline',
    WordNavigateToPage = 'word_navigate_to_page',
    WordReadPage = 'word_read_page',
    WordEditPage = 'word_edit_page',
    WordAddPage = 'word_add_page',
    WordExportDocx = 'word_export_docx',

    // --- Slides / PPT Suite ---
    PptGetOutline = 'ppt_get_outline',
    PptAddSlide = 'ppt_add_slide',
    PptDeleteSlide = 'ppt_delete_slide',
    PptUpdateSlide = 'ppt_update_slide',
    PptAddComponent = 'ppt_add_component',
    PptUpdateComponent = 'ppt_update_component',
    PptDeleteComponent = 'ppt_delete_component',
    PptApplyTheme = 'ppt_apply_theme',

    // --- Sheets ---
    SheetsReadRange = 'sheets_read_range',
    SheetsEditRange = 'sheets_edit_range',
    SheetsGetTabs = 'sheets_get_tabs',
    SheetsAddTab = 'sheets_add_tab',
    SheetsDeleteTab = 'sheets_delete_tab',

    // --- Office Unified Tools ---
    OfficeSetMargins = 'office_set_margins',
    OfficeSetPageNumbers = 'office_set_page_numbers',

    // === CategoryKiCad (Native KiCad ECAD & MCP Tools) ===
    EcadCheckDependencies = 'ecad_check_dependencies',
    EcadWorkspaceState    = 'ecad_workspace_state',
    EcadOpenProject       = 'ecad_open_project',
    EcadSearchSymbols     = 'ecad_search_symbols',
    EcadGetSymbolInfo     = 'ecad_get_symbol_info',
    EcadSearchFootprints  = 'ecad_search_footprints',
    EcadGetSummary        = 'ecad_get_summary',
    EcadRunErc            = 'ecad_run_erc',
    EcadRunDrc            = 'ecad_run_drc',
    EcadCreateSchematic   = 'ecad_create_schematic',
    EcadPlaceComponent    = 'ecad_place_component',
    EcadEditComponent     = 'ecad_edit_component',
    EcadConnectWire       = 'ecad_connect_wire',
    EcadEditPcb           = 'ecad_edit_pcb',
    EcadExport            = 'ecad_export',
    EcadMcpCall           = 'ecad_mcp_call',
    EcadVisualize         = 'ecad_visualize',
    EcadManageComponent   = 'ecad_manage_component',
    EcadManageLayout      = 'ecad_manage_layout',
    PicoSwitchMode        = 'pico_switch_mode',
    PicoLoadSkill         = 'pico_load_skill',

    // === CategoryShoppee ===
    ShoppeeSearchProducts = 'search_products',
    ShoppeeGetProductDetails = 'get_product_details',
    ShoppeeShowUIModal = 'show_ui_modal',
    ShoppeeComponentIntel = 'shoppee_component_intel',
    ShoppeeCompareProducts = 'compare_products',
    ShoppeeManageInventory = 'manage_inventory',
    ShoppeeManageCart = 'manage_cart',
    ShoppeeManageBom = 'manage_bom',
    ShoppeeGetRelatedProducts = 'get_related_products',
    ShoppeeOrdersInTransit = 'get_orders_in_transit',
    ShoppeeOrderHistory = 'get_order_history',
    ShoppeeGetUserOrders = 'get_user_orders',
    ShoppeeGetOrderedItems = 'get_ordered_items',
    ShoppeeTrackOrder = 'track_order',
    ShoppeeTrackOrders = 'track_orders',
    ShoppeeManageAddresses = 'manage_addresses',
    ShoppeeScrapeUrl = 'scrape_url',
    RunScript = 'run_script',

    // === CategoryCircuit (Unified Circuit JSON & Routing Agent) ===
    CircuitQuery    = 'circuit_query',
    CircuitSearch   = 'circuit_search',
    CircuitEdit     = 'circuit_edit',
    CircuitGenerate = 'circuit_generate',

    // === CategoryVoice (Phonon 31M On-Device TTS Agent Response) ===
    VoiceResponse   = 'voice_response',

    // === CategoryMedia (Video Intelligence & Visual Reconstruction) ===
    VideoProbe        = 'video_probe',
    VideoScenes       = 'video_scenes',
    VideoContactSheet = 'video_contact_sheet',
    VideoFrame        = 'video_frame',

    // === CategoryUINavigation (Dynamic UI Navigation & Workspace Panes) ===
    SearchUI = 'search_ui',
    UIAction = 'ui_action',
    SnipUI = 'snip_ui',
}

/**
 * Category mapping for all tools
 */
export const toolCategories: Record<string, ToolCategory> = {
    [ToolName.ListDir]: ToolCategory.FileSystem,
    [ToolName.ReadFile]: ToolCategory.FileSystem,
    [ToolName.WriteFile]: ToolCategory.FileSystem,
    [ToolName.EditFile]: ToolCategory.FileSystem,
    [ToolName.ExploreCodebase]: ToolCategory.FileSystem,
    [ToolName.LoadToEditor]: ToolCategory.FileSystem,
    [ToolName.ManageProject]: ToolCategory.FileSystem,

    [ToolName.ManageArduinoSketch]: ToolCategory.Arduino,
    [ToolName.ManageArduinoLibrary]: ToolCategory.Arduino,
    [ToolName.ManageArduinoBoard]: ToolCategory.Arduino,
    [ToolName.ManageSerial]: ToolCategory.Arduino,
    [ToolName.ArduinoCli]: ToolCategory.Arduino,
    [ToolName.SetDebugStrategy]: ToolCategory.Arduino,
    [ToolName.DebugStart]: ToolCategory.Arduino,
    [ToolName.DebugStop]: ToolCategory.Arduino,
    [ToolName.DebugCommand]: ToolCategory.Arduino,
    [ToolName.DebugSetBreakpoints]: ToolCategory.Arduino,
    [ToolName.DebugProfile]: ToolCategory.Arduino,
    [ToolName.DebugTrace]: ToolCategory.Arduino,
    [ToolName.DebugCrash]: ToolCategory.Arduino,
    [ToolName.DebugSnapshot]: ToolCategory.Arduino,
    [ToolName.ReadMcuRegisters]: ToolCategory.Arduino,
    [ToolName.TraceSignals]: ToolCategory.Arduino,
    [ToolName.DebugProbe]: ToolCategory.Arduino,

    [ToolName.RunTerminalCommand]: ToolCategory.Terminal,
    [ToolName.ReadTerminalOutput]: ToolCategory.Terminal,
    [ToolName.SendTerminalInput]: ToolCategory.Terminal,

    [ToolName.ManageTask]: ToolCategory.Task,
    [ToolName.TaskBoundary]: ToolCategory.Task,
    [ToolName.CompleteTask]: ToolCategory.Task,
    [ToolName.ChangeMode]: ToolCategory.Task,

    [ToolName.ManageWeb]: ToolCategory.Web,
    [ToolName.DatasheetHunter]: ToolCategory.Knowledge,

    [ToolName.ArcnetQuery]: ToolCategory.Knowledge,
    [ToolName.ArcnetLearn]: ToolCategory.Knowledge,
    [ToolName.ArcnetLink]: ToolCategory.Knowledge,
    [ToolName.RagSearch]: ToolCategory.Knowledge,
    [ToolName.MemxTool]: ToolCategory.Knowledge,
    [ToolName.CallSpecialistAgent]: ToolCategory.SubAgents,
    [ToolName.KnowledgeAssistant]: ToolCategory.Knowledge,
    [ToolName.RememberFact]: ToolCategory.Knowledge,
    [ToolName.SearchMemories]: ToolCategory.Knowledge,
    [ToolName.DeleteMemory]: ToolCategory.Knowledge,

    [ToolName.AnalyzeCrashDump]: ToolCategory.Arduino,
    [ToolName.GenerateUiInterface]: ToolCategory.UIDesigner,
    
    [ToolName.CloseTerminal]: ToolCategory.Terminal,
    [ToolName.RunParallelCommands]: ToolCategory.Terminal,
    [ToolName.CheckTerminalJob]: ToolCategory.Terminal,
    [ToolName.CommandStatus]: ToolCategory.Terminal,
    
    [ToolName.WriteTaskFile]: ToolCategory.Task,
    [ToolName.ManageTodos]: ToolCategory.Task,
    [ToolName.SaveTask]: ToolCategory.Task,
    [ToolName.SavePlan]: ToolCategory.Task,
    [ToolName.RunScript]: ToolCategory.Task,
    
    [ToolName.ReadWebPage]: ToolCategory.Web,
    [ToolName.GoogleSearch]: ToolCategory.Web,
    [ToolName.DownloadFile]: ToolCategory.Web,
    [ToolName.GitClone]: ToolCategory.Web,
    
    [ToolName.McpCallTool]: ToolCategory.Task,
    [ToolName.AddMCPServer]: ToolCategory.Task,
    [ToolName.ExternalToolRun]: ToolCategory.Task,
    [ToolName.UseMCPTool]: ToolCategory.Task,
    [ToolName.ListMCPTools]: ToolCategory.Task,
    [ToolName.ToolSearch]: ToolCategory.SubAgents,
    
    [ToolName.ManagePreferences]: ToolCategory.FileSystem,
    [ToolName.SetPreference]: ToolCategory.FileSystem,
    
    [ToolName.DataCoreListSessions]: ToolCategory.DataCore,
    [ToolName.DataCoreGetSessionStats]: ToolCategory.DataCore,
    [ToolName.DataCoreRunRhaiScript]: ToolCategory.DataCore,
    [ToolName.DataCoreGetPythonEnv]: ToolCategory.DataCore,
    [ToolName.DataCoreRunPython]: ToolCategory.DataCore,
    [ToolName.DataCoreIngestMemex]: ToolCategory.DataCore,

    [ToolName.OfficeApply]: ToolCategory.Office,
    [ToolName.OfficeScan]: ToolCategory.Office,
    [ToolName.OfficeSlidesInit]: ToolCategory.Office,
    [ToolName.OfficeSlidesUpdateTheme]: ToolCategory.Office,
    [ToolName.OfficeSlidesCrud]: ToolCategory.Office,
    [ToolName.OfficeSlidesEditContent]: ToolCategory.Office,
    [ToolName.OfficeAssetManager]: ToolCategory.Office,
    [ToolName.WordGetOutline]: ToolCategory.Office,
    [ToolName.WordNavigateToPage]: ToolCategory.Office,
    [ToolName.WordReadPage]: ToolCategory.Office,
    [ToolName.WordEditPage]: ToolCategory.Office,
    [ToolName.WordAddPage]: ToolCategory.Office,
    [ToolName.WordExportDocx]: ToolCategory.Office,

    [ToolName.PptGetOutline]: ToolCategory.Office,
    [ToolName.PptAddSlide]: ToolCategory.Office,
    [ToolName.PptDeleteSlide]: ToolCategory.Office,
    [ToolName.PptUpdateSlide]: ToolCategory.Office,
    [ToolName.PptAddComponent]: ToolCategory.Office,
    [ToolName.PptUpdateComponent]: ToolCategory.Office,
    [ToolName.PptDeleteComponent]: ToolCategory.Office,
    [ToolName.PptApplyTheme]: ToolCategory.Office,

    [ToolName.SheetsReadRange]: ToolCategory.Office,
    [ToolName.SheetsEditRange]: ToolCategory.Office,
    [ToolName.SheetsGetTabs]: ToolCategory.Office,
    [ToolName.SheetsAddTab]: ToolCategory.Office,
    [ToolName.SheetsDeleteTab]: ToolCategory.Office,

    [ToolName.OfficeSetMargins]: ToolCategory.Office,
    [ToolName.OfficeSetPageNumbers]: ToolCategory.Office,

    [ToolName.EcadCheckDependencies]: ToolCategory.KiCad,
    [ToolName.EcadOpenProject]:       ToolCategory.KiCad,
    [ToolName.EcadSearchSymbols]:     ToolCategory.KiCad,
    [ToolName.EcadGetSymbolInfo]:     ToolCategory.KiCad,
    [ToolName.EcadSearchFootprints]:  ToolCategory.KiCad,
    [ToolName.EcadGetSummary]:        ToolCategory.KiCad,
    [ToolName.EcadRunErc]:            ToolCategory.KiCad,
    [ToolName.EcadRunDrc]:            ToolCategory.KiCad,
    [ToolName.EcadCreateSchematic]:   ToolCategory.KiCad,
    [ToolName.EcadPlaceComponent]:    ToolCategory.KiCad,
    [ToolName.EcadEditComponent]:     ToolCategory.KiCad,
    [ToolName.EcadConnectWire]:       ToolCategory.KiCad,
    [ToolName.EcadEditPcb]:           ToolCategory.KiCad,
    [ToolName.EcadExport]:            ToolCategory.KiCad,
    [ToolName.EcadMcpCall]:           ToolCategory.KiCad,
    [ToolName.EcadVisualize]:         ToolCategory.KiCad,
    [ToolName.EcadManageComponent]:   ToolCategory.KiCad,
    [ToolName.EcadManageLayout]:      ToolCategory.KiCad,
    [ToolName.PicoSwitchMode]:        ToolCategory.KiCad,
    [ToolName.PicoLoadSkill]:         ToolCategory.KiCad,

    [ToolName.ShoppeeSearchProducts]: ToolCategory.Shoppee,
    [ToolName.ShoppeeGetProductDetails]: ToolCategory.Shoppee,
    [ToolName.ShoppeeShowUIModal]: ToolCategory.Shoppee,
    [ToolName.ShoppeeCompareProducts]: ToolCategory.Shoppee,
    [ToolName.ShoppeeManageInventory]: ToolCategory.Shoppee,
    [ToolName.ShoppeeManageCart]: ToolCategory.Shoppee,
    [ToolName.ShoppeeManageBom]: ToolCategory.Shoppee,
    [ToolName.ShoppeeGetRelatedProducts]: ToolCategory.Shoppee,
    [ToolName.ShoppeeOrdersInTransit]: ToolCategory.Shoppee,
    [ToolName.ShoppeeOrderHistory]: ToolCategory.Shoppee,
    [ToolName.ShoppeeGetUserOrders]: ToolCategory.Shoppee,
    [ToolName.ShoppeeGetOrderedItems]: ToolCategory.Shoppee,
    [ToolName.ShoppeeTrackOrder]: ToolCategory.Shoppee,
    [ToolName.ShoppeeTrackOrders]: ToolCategory.Shoppee,
    [ToolName.ShoppeeManageAddresses]: ToolCategory.Shoppee,
    [ToolName.ShoppeeScrapeUrl]: ToolCategory.Shoppee,
    [ToolName.ShoppeeComponentIntel]: ToolCategory.Shoppee,

    [ToolName.CircuitQuery]:    ToolCategory.Circuit,
    [ToolName.CircuitSearch]:   ToolCategory.Circuit,
    [ToolName.CircuitEdit]:     ToolCategory.Circuit,
    [ToolName.CircuitGenerate]: ToolCategory.Circuit,

    [ToolName.VoiceResponse]:   ToolCategory.Voice,

    [ToolName.VideoProbe]:        ToolCategory.Media,
    [ToolName.VideoScenes]:       ToolCategory.Media,
    [ToolName.VideoContactSheet]: ToolCategory.Media,
    [ToolName.VideoFrame]:        ToolCategory.Media,

    [ToolName.SearchUI]: ToolCategory.UINavigation,
    [ToolName.UIAction]: ToolCategory.UINavigation,
    [ToolName.SnipUI]: ToolCategory.UINavigation,
};

/**
 * Get category for a tool
 */
export function getToolCategory(toolName: string): ToolCategory | undefined {
    return toolCategories[toolName];
}

/**
 * Get all tools in a category
 */
export function getToolsForCategory(category: ToolCategory): ToolName[] {
    return Object.entries(toolCategories)
        .filter(([_, cat]) => cat === category)
        .map(([name]) => name as ToolName);
}

/**
 * Get all tool names as list
 */
export function getAllToolNames(): ToolName[] {
    return Object.values(ToolName);
}

/**
 * Total tool count
 */
export const TOTAL_TOOLS = Object.keys(ToolName).length;

/**
 * Category icons and labels for UI
 */
export const CATEGORY_INFO: Record<ToolCategory, { icon: string; label: string; color: string }> = {
    [ToolCategory.FileSystem]: { icon: '📁', label: 'File Operations', color: 'text-primary' },
    [ToolCategory.Arduino]: { icon: '🔧', label: 'Arduino', color: 'text-cyan-400' },
    [ToolCategory.DataCore]: { icon: '📊', label: 'DataCore', color: 'text-sky-300' },
    [ToolCategory.SubAgents]: { icon: '??', label: 'Sub-Agents', color: 'text-indigo-300' },
    [ToolCategory.Web]: { icon: '🌐', label: 'Web & External', color: 'text-green-400' },
    [ToolCategory.Git]: { icon: '📦', label: 'Git', color: 'text-orange-400' },
    [ToolCategory.VCS]: { icon: '📸', label: 'Version Control', color: 'text-purple-400' },
    [ToolCategory.Task]: { icon: '📋', label: 'Agent Tasks', color: 'text-pink-400' },
    [ToolCategory.Knowledge]: { icon: '📚', label: 'Knowledge Base', color: 'text-blue-400' },
    [ToolCategory.Terminal]: { icon: '💻', label: 'Terminal', color: 'text-gray-300' },
    [ToolCategory.UIDesigner]: { icon: '🎨', label: 'UI Designer', color: 'text-pink-400' },
    [ToolCategory.Office]: { icon: '📄', label: 'Office Suite', color: 'text-indigo-400' },
    [ToolCategory.Shoppee]: { icon: '🛒', label: 'Shoppee', color: 'text-orange-500' },
    [ToolCategory.KiCad]: { icon: '⚡', label: 'KiCad Schematic', color: 'text-green-400' },
    [ToolCategory.Circuit]: { icon: '🔌', label: 'Circuit Designer', color: 'text-cyan-400' },
    [ToolCategory.Voice]: { icon: '🎙️', label: 'Voice Response', color: 'text-rose-400' },
    [ToolCategory.Media]: { icon: '🎬', label: 'Media & Vision', color: 'text-indigo-400' },
    [ToolCategory.UINavigation]: { icon: '🧭', label: 'UI Navigation', color: 'text-sky-400' },
};

/**
 * Get all tools grouped by category (for dynamic UI rendering)
 */
export function getToolsGroupedByCategory(): Map<ToolCategory, ToolName[]> {
    const grouped = new Map<ToolCategory, ToolName[]>();

    for (const category of Object.values(ToolCategory)) {
        const tools = getToolsForCategory(category);
        if (tools.length > 0) {
            grouped.set(category, tools);
        }
    }

    return grouped;
}
