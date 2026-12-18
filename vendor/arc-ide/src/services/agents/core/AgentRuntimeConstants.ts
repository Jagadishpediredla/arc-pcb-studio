import { ModelToolCall } from '../types';
import { getArcSystemPrompt } from '../../ai/systemPrompt';

export const ORC_MAX_LOOPS = 30;
export const ORC_MAX_TOOL_CALLS = 100;
export const ORC_REPEAT_WARN_AT = 2;
export const ORC_MAX_REPEATED_CALLS = 3;
export const MAX_OUTPUT_TOKENS_RECOVERY_COUNT = 3;

export const MAX_TOOL_OUTPUT_CHARS = 32000;
export const MAX_TOOL_OUTPUT_LINES = 1000;

export const DEFAULT_ARC_AGENT_SYSTEM_PROMPT = getArcSystemPrompt();

// Default parallel-safe tools classification (read-only operations)
export const PARALLEL_SAFE_TOOL_NAMES = new Set([
  'read_file',
  'read_file_smart',
  'get_file_outline',
  'get_file_read_metadata',
  'inspect_file_tree',
  'code_intel_search_symbols',
  'list_dir',
  'explore_codebase',
  'search',
  'grep_search',
  'os_search_files',
  'read_terminal_output',
  'get_command_status',
  'get_async_command_status',
  'read_global_terminal',
  'ui_navigation_tree',
  'list_connected_boards',
  'list_boards',
  'check_compatibility',
  'query_hardware_expert',
  'manage_web',
  'web_search',
  'googleSearch',
  'fetch_web_page',
  'image_search',
  'read_attachment',
  'arcnet_query',
  'arcnet_search',
  'search_memories',
  'search_knowledge_items',
  'memory_list',
  'memory_search',
  'memory_read',
  'datasheet_hunter',
  'knowledge_web_search',
  'knowledge_arcnet_query',
  'knowledge_docs_search',
  'pico_pin_function',
  'pico_board_specs',
  'pico_peripheral_config',
  'pico_memory_layout',
  'ecad_check_dependencies',
  'ecad_workspace_state',
  'ecad_open_project',
  'ecad_search_symbols',
  'ecad_get_symbol_info',
  'ecad_search_footprints',
  'ecad_get_summary',
  'ecad_run_erc',
  'ecad_run_drc',
  'ecad_visualize',
  'snip_ui',
  'search_ui',
  'search_products',
  'shoppee_search_products',
  'get_product_details',
  'shoppee_get_product_details',
  'compare_products',
  'shoppee_compare_products',
  'shoppee_component_intel',
  'shoppee_component_intel_batch',
  'get_related_products',
  'get_user_orders',
  'get_ordered_items',
  'track_order',
  'get_document_context',
  'read_blocks',
  'get_workbook_context',
  'read_range',
  'read_cells',
  'read_formats',
  'read_sheet_features',
  'get_deck_context',
  'read_slide',
  'read_pages',
  'search_text',
  'get_outline',
  'manage_subagents',
  'update_plan',
  'call_specialist_agent',
  'spawn_subagent_job',
  'check_job_status',
  'list_active_jobs',
  'cancel_job',
  'search_specialist_tools',
  'get_specialist_tool_schema',
  'tool_search',
  'search_components',
  'find_by_name',
  'view_file_outline',
  'view_code_item',
  'list_skills',
  'read_skill',
  'expand_folder',
  'retrieve_local_intelligence',
  'ui_navigate',
  'rag_search',
  'load_guide',
  'list_style_templates',
  'analyze_media',
  'goto_page',
  'list_form_fields',
  'get_orders_in_transit',
  'get_order_history',
  'manage_orders',
  'web_research',
  'deep_web_search',
  'deep_web_fetch',
  'get_order_history'
]);

/**
 * Action-aware parallel safety evaluator (Antigravity / Codex standard).
 */
export function isToolCallParallelSafe(call: ModelToolCall): boolean {
  const name = call.function?.name || '';
  if (PARALLEL_SAFE_TOOL_NAMES.has(name)) {
    return true;
  }

  let args: Record<string, any> = {};
  try {
    args = typeof call.function?.arguments === 'string'
      ? JSON.parse(call.function.arguments)
      : (call.function?.arguments || {});
  } catch {
    return false;
  }

  const action = String(args.action || args.command || args.cmd || '').trim().toLowerCase();
  switch (name) {
    case 'manage_arduino_board':
      return action === 'list' || action === 'search' || action === 'details' || action === 'list_cores' || action === 'installed_cores';
    case 'manage_arduino_sketch':
      return action === 'read' || action === 'list';
    case 'manage_arduino_library':
      return action === 'list' || action === 'search' || action === 'info' || action === 'verify';
    case 'manage_serial':
      return action === 'list' || action === 'ports' || action === 'list_ports' || action === 'scan' || action === 'status' || action === 'task_status' || action === 'list_tasks' || action === 'tasks';
    case 'manage_git':
      return action === 'status' || action === 'log' || action === 'diff';
    case 'manage_memory':
      return action === 'recall' || action === 'search' || action === 'get' || action === 'list';
    case 'memx_tool':
      return action === 'query' || action === 'info';
    case 'manage_bom':
      return action === 'get' || action === 'list' || action === 'read';
    case 'manage_inventory':
      return action === 'get' || action === 'list' || action === 'search';
    case 'manage_cart':
      return action === 'get';
    case 'manage_task':
      return action === 'list' || action === 'all' || action === 'show' || action === 'tasks' || action === 'list_tasks' || action === 'status' || action === 'check' || action === 'get' || action === 'info';
    case 'external_tool_run': {
      const tool = String(args.tool_name || args.tool || '').toLowerCase();
      return tool.includes('status') || tool.includes('search') || tool.includes('get') || tool.includes('read') || tool.includes('list') || tool.includes('probe') || tool.includes('inspect');
    }
    default:
      return false;
  }
}

/**
 * Generates a standard UUID using Web Crypto or fallback
 */
export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Recursively normalizes nested objects and arrays for deterministic JSON signatures.
 * Keys in objects are sorted alphabetically.
 */
export function canonicalizeJSONValue(val: any): any {
  if (val === null || val === undefined) {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => canonicalizeJSONValue(item));
  }
  if (typeof val === 'object') {
    const sorted: Record<string, any> = {};
    const keys = Object.keys(val).sort();
    for (const k of keys) {
      sorted[k] = canonicalizeJSONValue(val[k]);
    }
    return sorted;
  }
  return val;
}

/**
 * Computes deterministic canonical signature for a tool call: "<tool_name>:<sorted_json_args>"
 */
export function toolCallSignature(name: string, args: Record<string, any>): string {
  if (!args || Object.keys(args).length === 0) {
    return `${name}:{}`;
  }
  try {
    const canonical = canonicalizeJSONValue(args);
    return `${name}:${JSON.stringify(canonical)}`;
  } catch {
    return `${name}:${String(args)}`;
  }
}
