import { z } from 'zod';
import { PCB_EDIT_ACTIONS as NATIVE_PCB_EDIT_ACTIONS } from '../specialists/pico/pcb/pcbTools';
import { listSchematicStages } from '../specialists/pico/schematic/schematicStages';

const schematicText = z.string().trim().min(1);
const schematicComponent = z.preprocess((input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const part = input as Record<string, unknown>;
  return { ...part, lib_id: part.lib_id ?? part.lib, value: part.value ?? part.val,
    footprint: part.footprint ?? part.fp };
}, z.object({
  ref: schematicText,
  lib_id: schematicText,
  value: z.string(),
  footprint: z.string().nullable().optional(),
  pins: z.record(schematicText, z.string()).optional(),
}).passthrough());

const schematicBlock = z.preprocess((input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const block = input as Record<string, unknown>;
  return { ...block, block_id: block.block_id ?? block.id,
    power_flag_nets: block.power_flag_nets ?? block.power_flags };
}, z.object({
  components: z.array(schematicComponent).min(1, 'Add at least one component before compiling this block'),
}).passthrough());

const schematicPin = z.string().trim().regex(/^[^.\s]+\.[^.\s]+$/, 'Use a pin endpoint such as J1.1, or omit checks');
const schematicConnectionCheck = z.object({
  from: schematicPin,
  to: schematicPin,
  different_nets: z.boolean().optional(),
}).strict();

const PCB_EDIT_ACTIONS = [
  ...NATIVE_PCB_EDIT_ACTIONS,
  'sync_from_schematic',
  'set_board_size',
  'set_copper_layers',
  'set_design_rules',
  'add_footprint',
  'place_footprint',
  'flip_footprint',
  'route_trace',
  'add_via',
  'add_copper_zone',
  'refill_zones',
  'delete_traces',
  'set_silkscreen_text',
  'add_pin1_marker',
  'lint_board',
  'auto_repair_board',
  'evaluate_stage_gate',
  'run_full_pipeline',
] as const;

const PCB_STAGE_ALIASES = new Set([
  'stage_1_board_sync_dfm',
  'stage_2_floorplan_placement',
  'stage_3_power_return_planes',
  'stage_4_signal_routing',
  'stage_5_verification_drc_export',
  'stage_1',
  'stage_2',
  'stage_3',
  'stage_4',
  'stage_5',
  '1',
  '2',
  '3',
  '4',
  '5',
]);

const SCHEMATIC_STAGE_ALIASES = new Set([
  ...listSchematicStages().map(stage => stage.id),
  'stage_1_ground_parts',
  'stage_2_compile_schematic',
  'stage_3_verify_erc',
  'stage_1_specs_architecture',
  'stage_2_symbol_part_selection',
  'stage_3_placement_layout',
  'stage_3_placement_grid_discipline',
  'stage_4_wiring_connectivity',
  'stage_4_wiring_net_topology',
  'stage_5_verification_erc_gate',
  'stage_1',
  'stage_2',
  'stage_3',
  'stage_4',
  'stage_5',
  '1',
  '2',
  '3',
  '4',
  '5',
]);

const EXPORT_TARGETS = [
  'sch_svg', 'sch_pdf', 'pcb_svg', 'pcb_glb', 'gerbers', 'bom_csv', 'pos_csv',
  'bom',
  'netlist',
  'pdf_sch',
  'svg_sch',
  'gerber',
  'drill',
  'step',
  'vrml',
  'pos',
  'pdf_pcb',
  'svg_pcb',
  'jlcpcb_fastfab',
] as const;

const PCB_EXPORT_TARGETS = new Set<string>([
  'pcb_svg', 'pcb_glb', 'gerbers', 'pos_csv',
  'gerber',
  'drill',
  'step',
  'vrml',
  'pos',
  'pdf_pcb',
  'svg_pcb',
  'jlcpcb_fastfab',
]);

const OrthogonalAngleSchema = z
  .number()
  .finite()
  .refine((v) => [0, 90, 180, 270].includes(((v % 360) + 360) % 360), {
    message: 'angle must be orthogonal (0, 90, 180, or 270 degrees)',
  });

export const ECAD_ZOD_CONTRACTS: Record<string, z.ZodTypeAny> = {
  pico_switch_mode: z
    .object({
      target_mode: z.enum(['schematic', 'pcb', 'orchestrator']).optional(),
      mode: z.enum(['schematic', 'pcb', 'orchestrator']).optional(),
      stage: z.string().trim().min(1).optional(),
      reason: z.string().optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      const mode = val.target_mode ?? val.mode;
      if (!mode) {
        ctx.addIssue({
          code: 'custom',
          path: ['target_mode'],
          message: 'pico_switch_mode requires target_mode in ["schematic", "pcb", "orchestrator"]',
        });
        return;
      }
      if (val.stage) {
        const clean = val.stage.trim().toLowerCase();
        if (mode === 'pcb' && !PCB_STAGE_ALIASES.has(clean)) {
          ctx.addIssue({
            code: 'custom',
            path: ['stage'],
            message: `Invalid PCB stage '${val.stage}'. Expected stage_1_board_sync_dfm..stage_5_verification_drc_export`,
          });
        } else if (mode === 'schematic' && !SCHEMATIC_STAGE_ALIASES.has(clean)) {
          ctx.addIssue({
            code: 'custom',
            path: ['stage'],
            message: `Invalid Schematic stage '${val.stage}'. Expected stage_1_ground_parts..stage_3_verify_erc (or 1..3)`,
          });
        }
      }
    }),

  pico_load_skill: z
    .object({
      subsystem: z.enum(['schematic', 'pcb']),
      stage: z.string().trim().min(1).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.stage) return;
      const clean = val.stage.trim().toLowerCase();
      if (val.subsystem === 'pcb' && !PCB_STAGE_ALIASES.has(clean)) {
        ctx.addIssue({
          code: 'custom',
          path: ['stage'],
          message: `Invalid PCB stage '${val.stage}' for pico_load_skill`,
        });
      } else if (val.subsystem === 'schematic' && !SCHEMATIC_STAGE_ALIASES.has(clean)) {
        ctx.addIssue({
          code: 'custom',
          path: ['stage'],
          message: `Invalid Schematic stage '${val.stage}' for pico_load_skill`,
        });
      }
    }),

  ecad_check_dependencies: z
    .object({
      level: z.enum(['summary', 'full']).optional(),
    })
    .passthrough(),

  ecad_workspace_state: z
    .object({
      action: z.enum(['get', 'switch_tab']).optional(),
      tab: z.enum(['schematic', 'pcb_2d', 'pcb_3d', 'pcb', '3d']).optional(),
      sheet_index: z.number().int().min(0).optional(),
      directory: z.string().optional(),
    })
    .passthrough(),

  ecad_open_project: z
    .object({
      path: z.string().trim().min(1, 'path must be a non-empty string').optional(),
      project_path: z.string().trim().min(1).optional(),
      file: z.string().trim().min(1).optional(),
      preferred_tab: z.enum(['schematic', 'pcb_2d', 'pcb_3d']).optional(),
      sheet_index: z.number().int().min(0).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.path && !val.project_path && !val.file) {
        ctx.addIssue({
          code: 'custom',
          path: ['path'],
          message: 'ecad_open_project requires path (to .kicad_pro, .kicad_sch, .kicad_pcb, or folder)',
        });
      }
    }),

  ecad_search_symbols: z
    .object({
      query: z.string().trim().min(1, 'query must be a non-empty search string'),
      library: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .passthrough(),

  ecad_get_symbol_info: z
    .object({
      lib_id: z.string().trim().min(1, 'lib_id is required (e.g. Device:R or Regulator_Linear:AMS1117-3.3)'),
    })
    .passthrough(),

  ecad_search_footprints: z
    .object({
      query: z.string().trim().min(1, 'query must be a non-empty footprint search string'),
      library: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .passthrough(),

  ecad_get_summary: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
      pcb_path: z.string().trim().min(1).optional(),
      level: z.enum(['summary', 'standard', 'pins', 'full']).optional(),
      ref: z.string().optional(),
      refs: z.array(z.string().trim().min(1)).max(40).optional(),
      power_envelope: z.record(z.string(), z.unknown()).optional(),
    })
    .passthrough(),

  ecad_research_supporting_components: z
    .object({
      architectures: z.array(z.string()).optional(),
      subsystems: z.array(z.string()).optional(),
      interfaces: z.array(z.string()).optional(),
      requirements: z.string().optional(),
      sch_path: z.string().optional(),
      vcc_v: z.number().finite().positive().optional(),
      debounce_ms: z.number().finite().positive().optional(),
      crystal_cl_pf: z.number().finite().positive().optional(),
      i2c_speed_khz: z.number().finite().positive().optional(),
    })
    .passthrough(),
  ecad_calculate_power_envelope: z
    .object({
      i_rated_a: z.number().finite().positive('i_rated_a must be > 0').optional(),
      iRatedA: z.number().finite().positive().optional(),
      v_rail_v: z.number().finite().positive('v_rail_v must be > 0').optional(),
      vRailV: z.number().finite().positive().optional(),
      load_step_max_a: z.number().finite().positive().optional(),
      load_step_dt_us: z.number().finite().positive().optional(),
      response_window_us: z.number().finite().positive().optional(),
      max_droop_pct: z.number().finite().positive().max(50).optional(),
      copper_oz: z.union([z.literal(1), z.literal(2)]).optional(),
      file: z.string().optional(),
      sch_path: z.string().optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (val.i_rated_a === undefined && val.iRatedA === undefined) {
        ctx.addIssue({ code: 'custom', path: ['i_rated_a'], message: 'ecad_calculate_power_envelope requires i_rated_a' });
      }
      if (val.v_rail_v === undefined && val.vRailV === undefined) {
        ctx.addIssue({ code: 'custom', path: ['v_rail_v'], message: 'ecad_calculate_power_envelope requires v_rail_v' });
      }
    }),

  ecad_get_schematic_ast: z
    .object({
      sch_path: z.string().trim().min(1).optional(),
      file: z.string().trim().min(1).optional(),
      include_nets: z.boolean().optional(),
      ref: z.string().trim().min(1).optional(),
    })
    .passthrough(),

  ecad_lookup_library: z.preprocess(
    (raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
      const obj: Record<string, any> = { ...(raw as Record<string, any>) };
      const normKind = (k: unknown) => {
        if (typeof k !== 'string') return k;
        const s = k.trim().toLowerCase();
        if (s === 'symbols' || s === 'sym') return 'symbol';
        if (s === 'footprints' || s === 'fp') return 'footprint';
        if (s === 'all' || s === 'any') return 'both';
        return s;
      };
      if (obj.kind !== undefined) obj.kind = normKind(obj.kind);
      if (obj.type !== undefined) obj.type = normKind(obj.type);
      if (Array.isArray(obj.queries)) {
        obj.queries = obj.queries.map((q: any) =>
          q && typeof q === 'object' && !Array.isArray(q)
            ? { ...q, ...(q.kind !== undefined ? { kind: normKind(q.kind) } : {}), ...(q.type !== undefined ? { type: normKind(q.type) } : {}) }
            : q
        );
      }
      if (Array.isArray(obj.verify)) {
        obj.verify = obj.verify.map((v: any) => {
          if (typeof v === 'string') return { lib_id: v.trim() };
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            return {
              ...v,
              lib_id: v.lib_id ?? v.libId ?? v.symbol ?? v.symbol_id,
              footprint: v.footprint ?? v.fp,
            };
          }
          return v;
        });
      }
      return obj;
    },
    z
    .object({
      query: z.string().trim().min(1).optional(),
      queries: z.array(z.union([z.string().trim().min(1), z.record(z.string(), z.unknown())])).min(1).max(16).optional(),
      lib_id: z.string().trim().min(1).optional(),
      lib_ids: z.array(z.string().trim().min(1)).min(1).max(24).optional(),
      symbol_id: z.string().trim().min(1).optional(),
      verify: z.array(z.record(z.string(), z.unknown())).min(1).max(32).optional(),
      kind: z.enum(['both', 'symbol', 'footprint']).optional(),
      type: z.enum(['both', 'symbol', 'footprint']).optional(),
      include_pins: z.boolean().optional(),
      category: z.string().optional(),
      max_results: z.number().int().min(1).max(20).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.query && !val.lib_id && !val.symbol_id && !val.queries?.length && !val.lib_ids?.length && !val.verify?.length) {
        ctx.addIssue({ code: 'custom', path: ['query'], message: 'ecad_lookup_library requires query, queries[], lib_id, lib_ids[], or verify[]' });
      }
    })
  ),
  ecad_apply_schematic_plan: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
      paper: z.enum(['A4', 'A3', 'A2', 'A1', 'A0']).optional(),
      title: z.string().optional(),
      blocks: z.array(schematicBlock).optional(),
      sheets: z.array(z.object({
        name: schematicText,
        filename: schematicText.optional(),
        blocks: z.array(schematicBlock).optional(),
      }).passthrough()).optional(),
      compact_frames: z.boolean().optional(),
      checks: z.array(schematicConnectionCheck).optional(),
      include_preview: z.boolean().optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.file && !val.sch_path) {
        ctx.addIssue({ code: 'custom', path: ['file'], message: 'ecad_apply_schematic_plan requires file' });
      }
      if ((!val.blocks || val.blocks.length === 0) && (!val.sheets || val.sheets.length === 0)) {
        ctx.addIssue({ code: 'custom', path: ['blocks'], message: 'ecad_apply_schematic_plan requires blocks or sheets' });
      }
    }),
  ecad_plan_schematic_sheet: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
      paper: z.string().optional(),
      title: z.string().optional(),
      blocks: z.array(z.record(z.string(), z.unknown())),
    })
    .passthrough(),
  ecad_plan_hierarchical_sheets: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
      paper: z.string().optional(),
      title: z.string().optional(),
      sheets: z.array(z.record(z.string(), z.unknown())),
    })
    .passthrough(),
  ecad_build_schematic_block: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
      block_id: z.string().optional(),
      title: z.string().optional(),
      components: z.array(schematicComponent).min(1, 'Add at least one component before building this block'),
    })
    .passthrough(),
  ecad_optimize_schematic_labels: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
    })
    .passthrough(),
  ecad_snip_view: z
    .object({
      file: z.string().trim().min(1).optional(),
      mode: z.enum(['sheet', 'block', 'component', 'board', 'pcb_2d', 'pcb_3d', 'schematic']).optional(),
      view: z.enum(['schematic', 'pcb_2d', 'pcb_3d']).optional(),
      views: z.array(z.record(z.string(), z.unknown())).min(1).max(6).optional(),
      block: z.string().optional(),
      ref: z.string().optional(),
      sheet_name: z.string().optional(),
      sheet_index: z.number().optional(),
      side: z.enum(['top', 'bottom', 'all']).optional(),
      layers: z.array(z.string()).optional(),
      layer_mode: z.enum(['all', 'shift', 'separate']).optional(),
      preset: z.string().optional(),
      xray: z.boolean().optional(),
      spotlight: z.boolean().optional(),
      compare: z.enum(['3d_pcb', 'pcb_layers', 'off']).optional(),
      left_layer: z.string().optional(),
      right_layer: z.string().optional(),
      position_mm: z.array(z.number()).length(2).optional(),
      offset_mm: z.number().optional(),
      pan_mm: z.array(z.number()).length(2).optional(),
      azimuth_deg: z.number().optional(),
      elevation_deg: z.number().optional(),
      delta_azimuth_deg: z.number().optional(),
      delta_elevation_deg: z.number().optional(),
      zoom: z.number().optional(),
      capture: z.boolean().optional(),
      surroundings_mm: z.number().optional(),
      max_width: z.number().optional(),
    })
    .passthrough(),
  ecad_audit_hierarchical_sheets: z
    .object({
      file: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
    })
    .passthrough(),
  ecad_size_schematic_blocks: z
    .object({ blocks: z.array(z.record(z.string(), z.unknown())) })
    .passthrough(),
  ecad_verify_subcircuit_vectors: z
    .object({ sch_path: z.string().trim().min(1).optional(), file: z.string().trim().min(1).optional() })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.sch_path && !val.file) ctx.addIssue({ code: 'custom', path: ['sch_path'], message: 'ecad_verify_subcircuit_vectors requires sch_path' });
    }),
  ecad_lint_and_repair_schematic: z
    .object({ sch_path: z.string().trim().min(1).optional(), file: z.string().trim().min(1).optional(), auto_repair: z.boolean().optional() })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.sch_path && !val.file) ctx.addIssue({ code: 'custom', path: ['sch_path'], message: 'ecad_lint_and_repair_schematic requires sch_path' });
    }),
  ecad_run_erc: z
    .object({
      sch_path: z.string().trim().min(1).optional(),
      file: z.string().trim().min(1).optional(),
      project_root: z.string().optional(),
      level: z.enum(['summary', 'standard', 'full']).optional(),
      auto_repair: z.boolean().optional(),
      lint_and_repair: z.boolean().optional(),
      unconnected_policy: z.enum(['ignore', 'no_connect']).optional(),
    })
    .passthrough(),

  ecad_run_drc: z
    .object({
      pcb_path: z.string().trim().min(1).optional(),
      file: z.string().trim().min(1).optional(),
      project_root: z.string().optional(),
      level: z.enum(['summary', 'standard', 'full']).optional(),
      refill_zones: z.boolean().optional(),
      schematic_parity: z.boolean().optional(),
      copper_oz: z.union([z.literal(1), z.literal(2)]).optional(),
      high_current_nets: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .passthrough(),

  ecad_create_schematic: z
    .object({
      project_name: z.string().trim().min(1).optional(),
      name: z.string().trim().min(1).optional(),
      directory: z.string().trim().min(1).optional(),
      file_path: z.string().trim().min(1).optional(),
      file: z.string().trim().min(1).optional(),
      paper: z.enum(['A4', 'A3']).optional(),
      overwrite: z.boolean().optional(),
      create_project: z.boolean().optional(),
      create_pcb: z.boolean().optional(),
      open_in_editor: z.boolean().optional(),
      board_width_mm: z.number().finite().positive().max(1000).optional(),
      board_height_mm: z.number().finite().positive().max(1000).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (!val.file_path && !val.file && !val.project_name && !val.name) {
        ctx.addIssue({ code: 'custom', path: ['project_name'], message: 'ecad_create_schematic requires project_name (or file_path)' });
      }
    }),

  ecad_place_component: z
    .object({
      file: z.string().trim().min(1, 'file is required'),
      lib_id: z.string().trim().min(1, 'lib_id is required'),
      ref: z.string().trim().min(1, 'ref is required'),
      value: z.string().trim().min(1, 'value is required'),
      x: z.number().finite(),
      y: z.number().finite(),
      angle: OrthogonalAngleSchema.optional(),
      footprint: z.string().optional(),
    })
    .passthrough(),

  ecad_edit_component: z
    .object({
      file: z.string().trim().min(1, 'file is required'),
      ref: z.string().trim().min(1, 'ref is required'),
      action: z.enum(['update', 'move_rotate', 'delete']),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
      angle: OrthogonalAngleSchema.optional(),
      value: z.string().optional(),
      footprint: z.string().optional(),
      new_ref: z.string().optional(),
    })
    .passthrough(),

  ecad_connect_wire: z
    .object({
      file: z.string().trim().min(1).optional(),
      mode: z.enum(['pin_to_pin', 'pin_to_net', 'add_no_connect', 'add_label', 'add_wire', 'add_text', 'add_box', 'frame_block']).optional(),
      refs: z.array(z.string().trim().min(1)).min(1).optional(),
      connections: z.array(z.record(z.string(), z.unknown())).min(1).optional(),
      from_ref: z.string().optional(),
      from_pin: z.string().optional(),
      to_ref: z.string().optional(),
      to_pin: z.string().optional(),
      ref: z.string().optional(),
      pin: z.string().optional(),
      net_name: z.string().optional(),
      label_type: z.enum(['local', 'global', 'hierarchical']).optional(),
      text: z.string().optional(),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
      x2: z.number().finite().optional(),
      y2: z.number().finite().optional(),
      size: z.number().finite().positive().optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (Array.isArray(val.connections)) return;
      if (!val.file) {
        ctx.addIssue({ code: 'custom', path: ['file'], message: 'ecad_connect_wire requires file (or connections[])' });
      }
      if (!val.mode) {
        ctx.addIssue({ code: 'custom', path: ['mode'], message: 'ecad_connect_wire requires mode (or connections[])' });
      } else if (val.mode === 'pin_to_pin' && (!val.from_ref || !val.from_pin || !val.to_ref || !val.to_pin)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mode'],
          message: "mode='pin_to_pin' requires from_ref, from_pin, to_ref, and to_pin",
        });
      } else if (val.mode === 'pin_to_net' && (!val.ref || !val.pin || !val.net_name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mode'],
          message: "mode='pin_to_net' requires ref, pin, and net_name",
        });
      } else if (val.mode === 'frame_block' && (!val.text?.trim() || !val.refs?.length)) {
        ctx.addIssue({ code: 'custom', path: ['mode'], message: "frame_block requires a heading in text and at least one reference in refs" });
      }
    }),

  ecad_edit_pcb: z
    .object({
      pcb_path: z.string().trim().min(1, 'pcb_path must be a non-empty .kicad_pcb path'),
      action: z.enum(PCB_EDIT_ACTIONS),
      params: z.record(z.string(), z.unknown()).optional(),
      steps: z.array(z.record(z.string(), z.unknown())).min(1).max(20).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      const p: Record<string, any> = { ...val, ...(val.params || {}) };
      if (p.bypass_gate === true) {
        ctx.addIssue({ code: 'custom', path: ['params', 'bypass_gate'], message: 'Electrical/manufacturing gates cannot be bypassed by a tool call' });
      }
      if (val.action === 'batch') {
        const steps = Array.isArray(p.steps) ? p.steps : [];
        if (steps.length === 0 || steps.length > 20) {
          ctx.addIssue({ code: 'custom', path: ['steps'], message: 'ecad_edit_pcb(action="batch") requires 1..20 steps[]' });
        }
        for (let i = 0; i < steps.length; i++) {
          const sp = steps[i] as Record<string, any>;
          if (!sp?.action || typeof sp.action !== 'string') {
            ctx.addIssue({ code: 'custom', path: ['steps', i, 'action'], message: `Batch step ${i} requires action` });
          }
          if (sp?.bypass_gate === true || sp?.params?.bypass_gate === true) {
            ctx.addIssue({ code: 'custom', path: ['steps', i, 'bypass_gate'], message: 'Electrical/manufacturing gates cannot be bypassed inside batch steps' });
          }
        }
      }
      if (val.action === 'autoroute') {
        for (const [field, min, max] of [['timeout_secs', 5, 300], ['max_passes', 1, 100]] as const) {
          if (p[field] !== undefined && (!Number.isInteger(p[field]) || p[field] < min || p[field] > max)) {
            ctx.addIssue({ code: 'custom', path: ['params', field], message: `${field} must be an integer between ${min} and ${max}` });
          }
        }
        if (p.apply !== undefined && typeof p.apply !== 'boolean') {
          ctx.addIssue({ code: 'custom', path: ['params', 'apply'], message: 'apply must be boolean' });
        }
      }
      if (val.action === 'set_board_size') {
        const bw = p.width_mm ?? p.width;
        const bh = p.height_mm ?? p.height;
        if (bw !== undefined && (!Number.isFinite(Number(bw)) || Number(bw) <= 0)) {
          ctx.addIssue({ code: 'custom', path: ['params', 'width_mm'], message: 'width_mm must be > 0' });
        }
        if (bh !== undefined && (!Number.isFinite(Number(bh)) || Number(bh) <= 0)) {
          ctx.addIssue({ code: 'custom', path: ['params', 'height_mm'], message: 'height_mm must be > 0' });
        }
      } else if (val.action === 'set_copper_layers' && p.layers !== undefined) {
        const layers = Number(p.layers);
        if (!Number.isInteger(layers) || layers < 2 || layers % 2 !== 0) {
          ctx.addIssue({ code: 'custom', path: ['params', 'layers'], message: 'layers must be an even integer >= 2 (e.g. 2, 4, 6)' });
        }
      } else if (val.action === 'route_trace') {
        const w = p.width_mm ?? p.track_width_mm ?? p.width;
        if (w !== undefined && (!Number.isFinite(Number(w)) || Number(w) < 0.1)) {
          ctx.addIssue({ code: 'custom', path: ['params', 'width_mm'], message: 'route_trace width_mm must be >= 0.10mm' });
        }
        const x1 = p.x1_mm ?? p.x1;
        const y1 = p.y1_mm ?? p.y1;
        const x2 = p.x2_mm ?? p.x2;
        const y2 = p.y2_mm ?? p.y2;
        if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined) {
          const len = Math.hypot(Number(x2) - Number(x1), Number(y2) - Number(y1));
          if (len < 0.01) {
            ctx.addIssue({ code: 'custom', path: ['params'], message: 'route_trace start and end coordinates cannot be identical (zero-length segment)' });
          }
        }
      } else if (val.action === 'add_via') {
        const drill = p.drill_mm ?? p.via_drill_mm ?? p.drill;
        const size = p.size_mm ?? p.diameter_mm ?? p.via_diameter_mm ?? p.size;
        if (drill !== undefined && (!Number.isFinite(Number(drill)) || Number(drill) < 0.15)) {
          ctx.addIssue({ code: 'custom', path: ['params', 'drill_mm'], message: 'add_via drill_mm must be >= 0.15mm' });
        }
        if (drill !== undefined && size !== undefined && Number(size) <= Number(drill)) {
          ctx.addIssue({ code: 'custom', path: ['params', 'size_mm'], message: `add_via size_mm (${size}) must exceed drill_mm (${drill})` });
        }
      } else if (val.action === 'evaluate_stage_gate' && typeof p.stage === 'string') {
        const clean = p.stage.trim().toLowerCase();
        if (!PCB_STAGE_ALIASES.has(clean)) {
          ctx.addIssue({ code: 'custom', path: ['params', 'stage'], message: `Invalid PCB stage '${p.stage}' for evaluate_stage_gate` });
        }
      }
    }),

  ecad_export: z
    .object({
      target: z.enum(EXPORT_TARGETS).optional(),
      format: z.enum(EXPORT_TARGETS).optional(),
      targets: z.array(z.enum(EXPORT_TARGETS)).min(1).max(10).optional(),
      project_root: z.string().trim().min(1).optional(),
      sch_path: z.string().trim().min(1).optional(),
      target_path: z.string().trim().min(1).optional(),
      pcb_path: z.string().trim().min(1).optional(),
      output_dir: z.string().optional(),
      layers: z.array(z.string()).optional(),
      bypass_gate: z.literal(false).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      const list = val.targets?.length ? val.targets : (val.target ?? val.format ? [val.target ?? val.format!] : []);
      if (list.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['target'], message: 'ecad_export requires target or targets[]' });
        return;
      }
      const pcbTarget = list.find((t) => PCB_EXPORT_TARGETS.has(t));
      if (pcbTarget && !val.pcb_path && !val.project_root) {
        ctx.addIssue({
          code: 'custom',
          path: ['pcb_path'],
          message: `ecad_export(target='${pcbTarget}') requires pcb_path or project_root`,
        });
      }
    }),

  ecad_manage_component: z
    .object({
      file: z.string().trim().min(1).optional(),
      action: z.enum(['fetch', 'batch_fetch', 'write', 'batch_write', 'delete', 'batch_delete']),
      target: z.string().trim().min(1).optional(),
      targets: z.array(z.string().trim().min(1)).min(1).max(32).optional(),
      patch: z.record(z.string(), z.unknown()).optional(),
      updates: z.array(z.record(z.string(), z.unknown())).min(1).max(32).optional(),
    })
    .passthrough(),

  ecad_manage_layout: z
    .object({
      file: z.string().trim().min(1).optional(),
      action: z.enum(['list_structure', 'inspect_layout', 'get_spatial_info', 'spatial_info', 'move_group', 'add_sheet', 'edit_sheet', 'rename_sheet', 'delete_sheet', 'add_block', 'edit_block', 'rename_block', 'delete_block', 'move_block', 'move_label', 'move_wire', 'tidy_labels', 'batch']),
      operations: z.array(z.record(z.string(), z.unknown())).min(1).max(24).optional(),
    })
    .passthrough(),

  ecad_nets: z
    .object({
      action: z.enum(['overview', 'summary', 'list', 'inspect', 'component', 'between', 'node', 'point', 'junction', 'unconnected', 'connect', 'rename_net', 'disconnect', 'attach_power', 'verify_schematic', 'verify_parity', 'batch']).optional(),
      refs: z.array(z.string().trim().min(1)).min(1).max(24).optional(),
      operations: z.array(z.record(z.string(), z.unknown())).min(1).max(32).optional(),
    })
    .passthrough(),

  ecad_mcp_call: z
    .object({
      tool_name: z.string().trim().min(1, 'tool_name must be a non-empty MCP tool identifier'),
      arguments: z.record(z.string(), z.unknown()).optional(),
    })
    .passthrough(),

  ecad_visualize: z
    .object({
      file: z.string().optional(),
      project_path: z.string().optional(),
      tab: z.enum(['schematic', 'pcb_2d', 'pcb_3d', 'sch', '2d', 'pcb', '3d', '3d_view']).optional(),
      side: z.enum(['top', 'bottom', 'all']).optional(),
      layer_mode: z.enum(['all', 'shift', 'separate']).optional(),
      focus_violation: z.enum(['erc', 'drc']).optional(),
      violation_index: z.number().int().min(0).optional(),
      focus_coords: z.array(z.number().finite()).min(2).max(3).optional(),
      zoom: z.number().finite().positive().optional(),
    })
    .passthrough(),
};
