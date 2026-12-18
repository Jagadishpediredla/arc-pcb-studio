import { invoke } from '@tauri-apps/api/core';
import type { IToolExecutor } from '@arc-ide/services/agents/types';
import { PICO_TOOLS } from '@arc-ide/services/agents/specialists/picoTools';
import { useEcadStore } from '@arc-ide/stores/ecadStore';

/**
 * Standalone Tauri Tool Executor for PicoAgent.
 * Routes ECAD, Schematic, PCB, 3D, and filesystem tools directly to the
 * pure-Rust in-process backend with zero external CLI dependencies.
 */
export class StandalonePicoToolExecutor implements IToolExecutor {
  private availableTools: Set<string>;

  constructor() {
    this.availableTools = new Set<string>([
      ...PICO_TOOLS.map((t) => t.name),
      'read_file',
      'write_file',
      'file_exists',
      'list_directory',
      'delete_file',
      'create_directory',
      'reveal_in_explorer',
      'ecad_open_project',
      'ecad_load_sample_project',
      'ecad_run_erc',
      'ecad_run_drc',
      'ecad_get_components_and_nets',
      'ecad_inspect_schematic',
      'ecad_get_schematic_ast',
      'ecad_plan_schematic_sheet',
      'ecad_build_schematic_block',
      'ecad_apply_schematic_plan',
      'ecad_optimize_schematic_labels',
      'ecad_edit_schematic_sexpr',
      'ecad_interactive_sch_edit',
      'ecad_create_pcb_from_schematic',
      'ecad_auto_layout_and_route',
      'ecad_verify_pcb_copper_drc',
      'ecad_nudge_overlapping_footprints',
      'ecad_auto_arrange_pcb_3d',
      'ecad_lint_and_sync_pcb_json',
      'ecad_generate_dfm_dru',
      'ecad_export_fab_package',
      'arc_pcb_evaluate_and_orchestrate',
      'arc_pcb_lint_and_snapshot_raw_sexpr',
      'arc_pcb_get_board_info',
      'arc_pcb_edit_and_verify',
    ]);
  }

  hasTool(toolName: string): boolean {
    return (
      this.availableTools.has(toolName) ||
      toolName.startsWith('ecad_') ||
      toolName.startsWith('arc_pcb_')
    );
  }

  getAvailableTools(): string[] {
    return Array.from(this.availableTools);
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>
  ): Promise<string | Record<string, any>> {
    if (toolName === 'use_mcp_tool' && args?.tool_name) {
      return this.executeTool(
        String(args.tool_name),
        (args.arguments as Record<string, any>) || {}
      );
    }

    if (toolName === 'tool_search') {
      const q = String(args?.query || '').toLowerCase();
      const matches = Array.from(this.availableTools).filter((n) =>
        n.toLowerCase().includes(q)
      );
      return { tools: matches };
    }

    const activeProject = useEcadStore.getState().project;
    const payload: Record<string, any> = { ...(args || {}) };

    // Normalize common parameter aliases so Tauri camelCase Rust args always match cleanly
    const dirOfPath = (p?: string) => (typeof p === 'string' && /[\\/]/.test(p) ? p.replace(/[\\/][^\\/]*$/, '') : undefined);
    if (toolName === 'ecad_run_erc') {
      payload.schPath = payload.schPath || payload.sch_path || payload.file || activeProject?.root_sch_path;
      payload.projectRoot = payload.projectRoot || payload.project_root || dirOfPath(payload.schPath) || activeProject?.project_root;
    } else if (toolName === 'ecad_run_drc') {
      payload.pcbPath = payload.pcbPath || payload.pcb_path || payload.file || activeProject?.pcb_path;
      payload.projectRoot = payload.projectRoot || payload.project_root || dirOfPath(payload.pcbPath) || activeProject?.project_root;
    } else if (toolName === 'ecad_inspect_schematic' || toolName === 'ecad_get_schematic_ast') {
      payload.schPath = payload.schPath || payload.sch_path || payload.file || activeProject?.root_sch_path;
    } else if (toolName === 'ecad_get_components_and_nets') {
      payload.projectRoot = payload.projectRoot || payload.project_root || activeProject?.project_root;
      payload.rootSchPath = payload.rootSchPath || payload.root_sch_path || activeProject?.root_sch_path;
    } else if (toolName === 'ecad_verify_pcb_copper_drc') {
      payload.pcbPath = payload.pcbPath || payload.pcb_path || payload.file || activeProject?.pcb_path;
    } else if (toolName === 'ecad_export_fab_package') {
      payload.projectRoot = payload.projectRoot || payload.project_root || activeProject?.project_root;
      payload.pcbPath = payload.pcbPath || payload.pcb_path || activeProject?.pcb_path;
      payload.schPath = payload.schPath || payload.sch_path || activeProject?.root_sch_path;
    } else if (toolName === 'read_file' || toolName === 'write_file' || toolName === 'file_exists') {
      if (!payload.path && payload.file_path) payload.path = payload.file_path;
    }

    try {
      const result = await invoke<any>(toolName, payload);
      return result ?? { ok: true };
    } catch (err: any) {
      return {
        error: true,
        tool: toolName,
        message: err?.message || String(err),
      };
    }
  }
}
