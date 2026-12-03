/**
 * Unified Tools Index
 * 
 * Single entry point for all agent tools.
 * Import this file to register all tools.
 */

// Core exports
export * from './toolNames';
export * from './toolRegistry';
export * from './toolsService';

// Import all UNIFIED tool modules
import './definitions/fileTools';      // read, patch, write, list_dir, search
import './definitions/arduinoTools';   // manage_sketch, manage_library, manage_board
import './definitions/webTools';       // manage_web
import './definitions/datasheetTools'; // datasheet_hunter
import './definitions/terminalTools';  // run_terminal_command, read_terminal_output, send_terminal_input
import './definitions/taskTools';      // task_boundary, manage_task, complete_task
import './definitions/runScriptTool';  // run_script (Programmatic Python & JS execution with arc.* bridge)
import './definitions/debugTools';     // debug_probe
import './definitions/modeTools';      // switch_mode
import './definitions/uiDesignerTools'; // generate_ui_interface
import './definitions/knowledgeTools';  // rag_search
import './definitions/memxTool';       // memx_tool (Industrial MEMX Vector Ingestion & Query)
import { officeActionBridge } from '../ai/officeActionBridge';
import './definitions/officeTools';    // office_apply, office_scan
import './definitions/shoppeeTools';   // shoppee_search, shoppee_cart, shoppee_bom
import './definitions/circuitTools';        // circuit_query, circuit_search, circuit_edit, circuit_generate (unified JSON)
import './definitions/ecadTools';           // Native KiCad ECAD & MCP tools
import './definitions/voiceTools';          // voice_response (Phonon 31M On-Device TTS Agent Voice)
import './definitions/videoTools';          // video_probe, video_scenes, video_contact_sheet, video_frame
import './definitions/mcpTools';            // add_mcp_server, external_tool_run, list_mcp_tools (External Tools Gateway)

// Re-export for convenience
export { ToolRegistry } from './toolRegistry';
export { ToolsService } from './toolsService';
export { ToolName, ToolCategory, TOTAL_TOOLS, CATEGORY_INFO, getToolsGroupedByCategory, getToolCategory, getToolsForCategory } from './toolNames';
