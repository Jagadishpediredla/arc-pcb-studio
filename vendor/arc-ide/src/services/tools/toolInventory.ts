/**
 * toolInventory.ts — Single Source of Truth (SSOT) Master Tool Inventory
 *
 * ARCHITECTURE CONTRACT FOR ANY FUTURE TOOLS / SUB-AGENTS / MCP SERVERS:
 * - Whenever adding a tool to `ARC_AGENT_CORE_TOOLS` or any specialist list below:
 *   1. Define its full JSON Schema in `subAgentToolDefinitions.ts` (or register it via
 *      `ToolSchemaValidator.registerToolSchema`) so Zod v4 validates every invocation.
 *   2. Route execution through `tool_executor.ts` / `mcpDispatcher.ts` — never bypass Zod validation.
 *   3. Enforce `ExecutionPolicyGuard` checks for paths, shell commands, URLs, and scripts.
 *
 * Categories:
 * 1. ARC_AGENT_CORE_TOOLS (25 tools) — Pure coding, files, compiler, hardware, terminal, knowledge
 * 2. HARDWARE_DEBUG_TOOLS (5 tools) — Specialized probe & trace tools added in debug mode
 * 3. SHOPPEE_AGENT_TOOLS (13 tools) — Electronics procurement & BOM commerce
 * 4. PICO_AGENT_TOOLS (20 tools) — KiCad schematic generation & ERC
 * 5. OFFICE_AGENT_TOOLS — Word, Sheets, Slides & PDF manipulation
 */

export interface ToolMetadata {
    name: string;
    label: string;
    owner: 'arc-agent' | 'hardware-debug' | 'shoppee' | 'pico' | 'office';
    category: string;
    icon: string;
    description: string;
}

/**
 * 1. ARC AGENT CORE TOOLS (25 Tools)
 * Exactly the tools passed to Arc Master Orchestrator in coding / default mode.
 * Contains ZERO Shoppee, ZERO Pico, and ZERO Office tools.
 */
export const ARC_AGENT_CORE_TOOLS: readonly string[] = [
    // File System (6)
    'read_file',
    'edit_file',
    'write_file',
    'list_dir',
    'explore_codebase',
    'manage_project',
    // Arduino & Toolchain (4)
    'arduino_cli',
    'manage_arduino_board',
    'manage_arduino_library',
    'manage_arduino_sketch',
    // Hardware & Serial Telemetry (1)
    'manage_serial',
    // Terminal (3)
    'run_terminal_command',
    'read_terminal_output',
    'send_terminal_input',
    // Web & Datasheets (2)
    'manage_web',
    'datasheet_hunter',
    // Memory & Knowledge RAG (5)
    'remember_fact',
    'memory_list',
    'memory_search',
    'memory_read',
    'memx_tool',
    // Orchestration & Multi-Agent (2)
    'call_specialist_agent',
    'manage_subagents',
    // Execution, Editor & Direct UI Control (4)
    'run_script',
    'load_to_editor',
    'search_ui',
    'ui_action',
    // Dynamic Extensibility (2)
    'tool_search',
    'external_tool_run',
] as const;

/**
 * 2. ARC-DEBUG MCP SERVER TOOLS (Standard MCP Architecture)
 * Embedded Hardware Debugging & Silicon Trace (managed via mcp:arc-debug).
 */
export const ARC_DEBUG_MCP_TOOLS: readonly string[] = [
    'set_debug_strategy',
    'debug_probe',
    'debug_profile',
    'debug_trace',
    'debug_snapshot',
    'debug_crash',
] as const;
export const HARDWARE_DEBUG_TOOLS = ARC_DEBUG_MCP_TOOLS;

/**
 * 3. SHOPPEE AGENT TOOLS (13 Tools)
 * Dedicated component procurement, BOM, and cart tools for Shoppee Agent.
 */
export const SHOPPEE_AGENT_TOOLS: readonly string[] = [
    'search_products',
    'get_product_details',
    'compare_products',
    'manage_cart',
    'manage_inventory',
    'manage_bom',
    'get_orders_in_transit',
    'get_order_history',
    'get_user_orders',
    'get_ordered_items',
    'track_order',
    'shoppee_component_intel',
    'show_ui_modal',
] as const;

/**
 * 4. PICO AGENT TOOLS (17 Native KiCad ECAD & Visual Snip Tools)
 * Native KiCad CLI + S-expression AST + bundled Python pcbnew MCP workflow.
 */
export const PICO_AGENT_TOOLS: readonly string[] = [
    'ecad_check_dependencies',
    'ecad_workspace_state',
    'ecad_open_project',
    'ecad_search_symbols',
    'ecad_get_symbol_info',
    'ecad_search_footprints',
    'ecad_get_summary',
    'ecad_run_erc',
    'ecad_run_drc',
    'ecad_create_schematic',
    'ecad_place_component',
    'ecad_edit_component',
    'ecad_connect_wire',
    'ecad_edit_pcb',
    'ecad_export',
    'ecad_mcp_call',
    'ecad_visualize',
    'snip_ui',
] as const;

/**
 * Master Metadata Directory for all tools
 */
export const MASTER_TOOL_DIRECTORY: Record<string, ToolMetadata> = {
    // --- ARC AGENT CORE ---
    read_file: { name: 'read_file', label: 'Read File', owner: 'arc-agent', category: 'File System', icon: 'description', description: 'Inspect and read source code, documents, and configuration files.' },
    edit_file: { name: 'edit_file', label: 'Edit File', owner: 'arc-agent', category: 'File System', icon: 'edit_note', description: 'Make targeted string replacements and code patches in existing files.' },
    write_file: { name: 'write_file', label: 'Write File', owner: 'arc-agent', category: 'File System', icon: 'note_add', description: 'Create new files or overwrite existing files on disk.' },
    list_dir: { name: 'list_dir', label: 'List Directory', owner: 'arc-agent', category: 'File System', icon: 'folder_open', description: 'List files and subdirectories within workspace paths.' },
    explore_codebase: { name: 'explore_codebase', label: 'Explore Codebase', owner: 'arc-agent', category: 'File System', icon: 'manage_search', description: 'Search keywords, symbols, and regex patterns across the codebase.' },
    
    arduino_cli: { name: 'arduino_cli', label: 'Arduino CLI', owner: 'arc-agent', category: 'Arduino', icon: 'memory', description: 'Compile, verify, and lint hardware sketches and libraries.' },
    manage_arduino_board: { name: 'manage_arduino_board', label: 'Manage Boards', owner: 'arc-agent', category: 'Arduino', icon: 'developer_board', description: 'List, install, and detect board packages and FQBNs.' },
    manage_arduino_library: { name: 'manage_arduino_library', label: 'Manage Libraries', owner: 'arc-agent', category: 'Arduino', icon: 'library_books', description: 'Search, install, and update Arduino platform libraries.' },
    manage_arduino_sketch: { name: 'manage_arduino_sketch', label: 'Manage Sketches', owner: 'arc-agent', category: 'Arduino', icon: 'code', description: 'Create and archive Arduino and embedded sketch projects.' },
    
    manage_serial: { name: 'manage_serial', label: 'Manage Serial', owner: 'arc-agent', category: 'Hardware', icon: 'cable', description: 'Open ports and read/write real-time serial telemetry and USBP messages.' },
    
    run_terminal_command: { name: 'run_terminal_command', label: 'Run Terminal Command', owner: 'arc-agent', category: 'Terminal', icon: 'terminal', description: 'Execute shell and PowerShell commands on the host machine.' },
    read_terminal_output: { name: 'read_terminal_output', label: 'Read Terminal Output', owner: 'arc-agent', category: 'Terminal', icon: 'output', description: 'Inspect background task output logs and shell exit statuses.' },
    send_terminal_input: { name: 'send_terminal_input', label: 'Send Terminal Input', owner: 'arc-agent', category: 'Terminal', icon: 'keyboard', description: 'Send interactive inputs and keystrokes to running shells.' },
    
    manage_web: { name: 'manage_web', label: 'Web Search & Browse', owner: 'arc-agent', category: 'Web & RAG', icon: 'language', description: 'Perform technical web searches and inspect online references.' },
    deep_web_search: { name: 'deep_web_search', label: 'Deep Technical Research', owner: 'arc-agent', category: 'Web & RAG', icon: 'travel_explore', description: 'Consult grounded technical intelligence for hardware datasheets, errata, official PDF downloads, YouTube engineering analysis, circuit topologies, and component pinouts.' },
    deep_web_fetch: { name: 'deep_web_fetch', label: 'Deep Page Fetch', owner: 'arc-agent', category: 'Web & RAG', icon: 'description', description: 'Fetch technical documentation, repository wikis, or articles and extract clean structured Markdown with code and tables.' },
    datasheet_hunter: { name: 'datasheet_hunter', label: 'Datasheet Hunter', owner: 'arc-agent', category: 'Web & RAG', icon: 'find_in_page', description: 'Retrieve pinout tables, register maps, and electrical specs.' },
    
    remember_fact: { name: 'remember_fact', label: 'Remember Fact', owner: 'arc-agent', category: 'Memory', icon: 'psychology', description: 'Persist core user preferences and design decisions to project memory & ad-hoc notes.' },
    memory_list: { name: 'memory_list', label: 'List Memory Files', owner: 'arc-agent', category: 'Memory', icon: 'folder_open', description: 'List rollout summaries, ad-hoc notes, and archived compaction chunks in project memory.' },
    memory_search: { name: 'memory_search', label: 'Search Project Memory', owner: 'arc-agent', category: 'Memory', icon: 'manage_search', description: 'Search across cross-chat project memories and uncompressed compacted history archives.' },
    memory_read: { name: 'memory_read', label: 'Read Memory Slice', owner: 'arc-agent', category: 'Memory', icon: 'description', description: 'Read a 1-indexed line range from a project memory summary or archived chat chunk.' },
    memx_tool: { name: 'memx_tool', label: 'MEMX Vector RAG', owner: 'arc-agent', category: 'Memory', icon: 'database', description: 'Vector similarity search across technical document capsules.' },
    
    call_specialist_agent: { name: 'call_specialist_agent', label: 'Call Specialist Agent', owner: 'arc-agent', category: 'Agents', icon: 'smart_toy', description: 'Delegate sub-tasks to dedicated specialist agent loops.' },
    manage_subagents: { name: 'manage_subagents', label: 'Manage Sub-Agents', owner: 'arc-agent', category: 'Agents', icon: 'hub', description: 'Spawn, monitor, and coordinate parallel worker agents.' },
    
    run_script: { name: 'run_script', label: 'Run Scratch Script', owner: 'arc-agent', category: 'Execution', icon: 'javascript', description: 'Execute temporary Python or Node test scripts in memory.' },
    load_to_editor: { name: 'load_to_editor', label: 'Load to Editor', owner: 'arc-agent', category: 'Editor', icon: 'open_in_browser', description: 'Open workspace files directly into the active editor tabs.' },
    search_ui: { name: 'search_ui', label: 'Search IDE UI', owner: 'arc-agent', category: 'UI Control', icon: 'manage_search', description: 'Discover interactive IDE controls, tabs, and live @eN refs across active or background tiles.' },
    ui_action: { name: 'ui_action', label: 'Execute UI Action', owner: 'arc-agent', category: 'UI Control', icon: 'touch_app', description: 'Navigate IDE panels, click @eN controls, fill inputs, or silently mount background tiles.' },
    snip_ui: { name: 'snip_ui', label: 'Snip IDE UI', owner: 'arc-agent', category: 'UI Control', icon: 'screenshot_monitor', description: 'Capture visual JPEG screenshot of any IDE panel, canvas, or workspace tile.' },
    
    tool_search: { name: 'tool_search', label: 'Tool Search', owner: 'arc-agent', category: 'Extensions', icon: 'search', description: 'Discover dynamically available tools and MCP server capabilities.' },
    external_tool_run: { name: 'external_tool_run', label: 'External Tool Run', owner: 'arc-agent', category: 'Extensions', icon: 'extension', description: 'Execute external tools exposed by sub-agents and connected MCP servers.' },

    // --- HARDWARE DEBUG SPECIALIST ---
    debug_probe: { name: 'debug_probe', label: 'Debug Probe', owner: 'hardware-debug', category: 'Debug', icon: 'troubleshoot', description: 'Inspect hardware registers, pin levels, and memory buses.' },
    debug_profile: { name: 'debug_profile', label: 'Debug Profile', owner: 'hardware-debug', category: 'Debug', icon: 'speed', description: 'Profile loop timings, ISR execution durations, and heap usage.' },
    debug_trace: { name: 'debug_trace', label: 'Debug Trace', owner: 'hardware-debug', category: 'Debug', icon: 'timeline', description: 'Stream logic analyzer and oscilloscope waveforms.' },
    debug_snapshot: { name: 'debug_snapshot', label: 'Debug Snapshot', owner: 'hardware-debug', category: 'Debug', icon: 'photo_camera', description: 'Capture full MCU register snapshot at a given breakpoint.' },
    debug_crash: { name: 'debug_crash', label: 'Debug Crash Dump', owner: 'hardware-debug', category: 'Debug', icon: 'bug_report', description: 'Analyze hard fault register dumps and stack backtraces.' },

    // --- SHOPPEE AGENT ---
    search_products: { name: 'search_products', label: 'Search Products', owner: 'shoppee', category: 'Commerce', icon: 'storefront', description: 'Query Shopify electronics catalog for components and modules.' },
    get_product_details: { name: 'get_product_details', label: 'Product Specs', owner: 'shoppee', category: 'Commerce', icon: 'info', description: 'Fetch component prices, pinouts, and stock availability.' },
    compare_products: { name: 'compare_products', label: 'Compare Products', owner: 'shoppee', category: 'Commerce', icon: 'compare_arrows', description: 'Compare alternate ICs, boards, and pricing options.' },
    manage_cart: { name: 'manage_cart', label: 'Manage Cart', owner: 'shoppee', category: 'Commerce', icon: 'shopping_cart', description: 'Manage component Bill of Materials shopping cart and checkout.' },
    manage_inventory: { name: 'manage_inventory', label: 'Manage Inventory', owner: 'shoppee', category: 'Commerce', icon: 'inventory_2', description: 'Track local workshop component stock levels.' },
    manage_bom: { name: 'manage_bom', label: 'Manage BOM', owner: 'shoppee', category: 'Commerce', icon: 'list_alt', description: 'Extract and reconcile project bill of materials.' },
    get_orders_in_transit: { name: 'get_orders_in_transit', label: 'Orders in Transit', owner: 'shoppee', category: 'Commerce', icon: 'local_shipping', description: 'Check real-time order tracking and shipment statuses.' },
    get_order_history: { name: 'get_order_history', label: 'Order History', owner: 'shoppee', category: 'Commerce', icon: 'receipt_long', description: 'Inspect past component order invoices and records.' },
    get_user_orders: { name: 'get_user_orders', label: 'User Orders', owner: 'shoppee', category: 'Commerce', icon: 'shopping_bag', description: 'Retrieve user account order history.' },
    get_ordered_items: { name: 'get_ordered_items', label: 'Ordered Items', owner: 'shoppee', category: 'Commerce', icon: 'category', description: 'Inspect individual line items from past orders.' },
    track_order: { name: 'track_order', label: 'Track Order', owner: 'shoppee', category: 'Commerce', icon: 'map', description: 'Live courier tracking for dispatched components.' },
    shoppee_component_intel: { name: 'shoppee_component_intel', label: 'Component Intel', owner: 'shoppee', category: 'Commerce', icon: 'psychology_alt', description: 'Cross-reference component lifecycle and second sources.' },
    show_ui_modal: { name: 'show_ui_modal', label: 'Show Commerce Modal', owner: 'shoppee', category: 'Commerce', icon: 'web_asset', description: 'Render interactive component selection and checkout dialogs.' },
};
