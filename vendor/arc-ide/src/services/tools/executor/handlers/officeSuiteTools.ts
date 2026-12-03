import { resolveWorkspacePath } from '../toolExecutorContext';

const OFFICE_SUITE_TOOLS = new Set([
  // Docs
  'get_document_context',
  'read_blocks',
  'insert_content',
  'replace_blocks',
  'apply_commands',
  'insert_image',
  'insert_chart',
  'edit_chart',
  // Sheets
  'get_workbook_context',
  'read_range',
  'read_cells',
  'read_formats',
  'read_sheet_features',
  'load_guide',
  'propose_operations',
  // Slides
  'get_deck_context',
  'read_slide',
  'ask_clarification',
  'plan_deck',
  'generate_deck',
  'regenerate_slide',
  'delete_slide',
  'execute_slide_script',
  'insert_web_image',
  'generate_image',
  'analyze_media',
  'save_style_template',
  'list_style_templates',
  'add_slide',
  'add_text_box',
  'add_shape',
  'add_chart',
  'add_smartart',
  'add_table',
  'edit_table_cell',
  'edit_table_structure',
  'edit_table_style',
  'set_slide_background',
  'delete_element',
  'ungroup_element',
  // PDF
  'read_pages',
  'search_text',
  'goto_page',
  'markup_text',
  'list_form_fields',
  'fill_form_field',
  'rotate_page',
  'delete_page',
  'get_outline',
  // Shared
  'read_attachment'
]);

export function canHandleOfficeSuiteTool(toolName: string): boolean {
  return OFFICE_SUITE_TOOLS.has(toolName);
}

export async function handleOfficeSuiteTool(
  toolName: string,
  args: any,
  executeToolFn?: (name: string, a: any) => Promise<string>
): Promise<string> {
  const attachPath = args?.path || args?.file_path || args?.name || '';
  if (attachPath && toolName === 'read_attachment') {
    const resolved = await resolveWorkspacePath(attachPath);
    if (resolved) {
      if (executeToolFn) {
        return await executeToolFn("read_file", { path: resolved });
      }
      const { executeTool } = await import('../../../tool_executor');
      return await executeTool("read_file", { path: resolved });
    }
  }

  if (toolName === 'read_pages' || toolName === 'search_text' ||
      toolName === 'get_outline' || toolName === 'list_form_fields') {
    const { readOfficePdf } = await import('./officePdfTools');
    return await readOfficePdf(toolName, args);
  }
  return `Error: '${toolName}' requires a live GenOffice document tool connection. Use the assistant inside the corresponding Office editor.`;
}
