/**
 * ToolSchemaValidator — Centralized Zod v4 Runtime Validation Engine
 *
 * ARCHITECTURE CONTRACT (MANDATORY FOR ALL FUTURE TOOLS, SUB-AGENTS & MCP SERVERS):
 * Modeled after Anthropic Claude Code & OpenAI Codex CLI schema boundaries.
 * - Uses Zod v4 (`zod`) as the single runtime enforcement layer across:
 *   1. Main Agent Core Tools
 *   2. Specialist Sub-Agent Tools (SHOPPEE, PICO, OFFICE, KNOWLEDGE)
 *   3. Internal & External MCP Servers (arc-debug, arc-ui-navigation, arc-browser, stdio MCPs)
 * - Whenever a new tool, sub-agent tool, or MCP server is added:
 *   1. Define a complete JSON Schema (`type: "object"`, `properties`, `required`, `enum`).
 *   2. Register it in `subAgentToolDefinitions.ts` / `ARC_AGENT_CORE_TOOLS` or via `registerToolSchema()`.
 *   3. Add any cross-field invariants (`.superRefine()`) to `BUILT_IN_ZOD_CONTRACTS` below.
 *
 * Strict portability constraint: 100% pure TypeScript + Zod, zero Node/Electron native deps.
 */

import { z } from 'zod';
import { ToolRegistry } from '../../tools/toolRegistry';
import { ECAD_ZOD_CONTRACTS } from './ecadToolZodContracts';
import { WEB_ZOD_CONTRACTS } from './webToolZodContracts';
import { SPECIALIST_TOOL_CATALOG } from '../specialists/specialistToolCatalog';
import {
  AUTHENTIC_HARDWARE_DEBUG_TOOLS,
  AUTHENTIC_SHOPPEE_TOOLS,
  AUTHENTIC_ECAD_TOOLS,
  AUTHENTIC_KNOWLEDGE_TOOLS,
  AUTHENTIC_MEDIA_TOOLS,
  AUTHENTIC_UI_NAVIGATION_TOOLS,
  AUTHENTIC_MCAD_TOOLS,
  AUTHENTIC_BROWSER_TOOLS,
  AUTHENTIC_WEB_TOOLS,
} from '../../tools/subAgentToolDefinitions';

export interface ToolValidationIssue {
  path: string;
  message: string;
}

export interface ToolValidationOutcome<T = Record<string, any>> {
  valid: boolean;
  data: T;
  error?: string;
  errorCode?: 'invalid_arguments';
  issues?: ToolValidationIssue[];
}

// ============================================================================
// 1. Explicit Built-in Zod v4 Contracts for Critical Tools & Dispatchers
// ============================================================================

const PlanStepSchema = z
  .object({
    step: z.string().trim().min(1, 'Plan step text cannot be empty'),
    status: z.enum(['pending', 'in_progress', 'completed']),
  })
  .passthrough();

const EditEntrySchema = z
  .object({
    old_str: z.string(),
    new_str: z.string().optional(),
    replace_all: z.boolean().optional(),
    regex: z.boolean().optional(),
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
  })
  .passthrough();

export const MCPServerConfigSchema = z
  .object({
    type: z.enum(['stdio', 'http', 'sse']).optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    description: z.string().optional(),
  })
  .passthrough()
  .superRefine((val, ctx) => {
    const isHttp = val.type === 'http' || val.type === 'sse' || (Boolean(val.url) && !val.command);
    if (isHttp) {
      const u = (val.url || '').trim();
      if (!u || (!u.startsWith('http://') && !u.startsWith('https://'))) {
        ctx.addIssue({
          code: 'custom',
          path: ['url'],
          message: 'HTTP/SSE MCP server requires a valid http:// or https:// url',
        });
      }
      return;
    }
    const cmd = (val.command || '').trim();
    if (!cmd) {
      ctx.addIssue({
        code: 'custom',
        path: ['command'],
        message: 'MCP server command is required for stdio transport',
      });
    } else if (cmd === 'arc-internal') {
      ctx.addIssue({
        code: 'custom',
        path: ['command'],
        message: "Mock command 'arc-internal' is forbidden; use a real stdio binary/script or HTTP url",
      });
    }
  });

export const MCPConfigFileSchema = z
  .object({
    mcpServers: z.record(z.string(), MCPServerConfigSchema).default({}),
  })
  .passthrough();

const BUILT_IN_ZOD_CONTRACTS: Record<string, z.ZodTypeAny> = {
  ...ECAD_ZOD_CONTRACTS,
  ...WEB_ZOD_CONTRACTS,
  read_file: z
    .object({
      path: z.string().trim().min(1, 'path must be a non-empty string'),
      start_line: z.number().int().min(1).optional(),
      end_line: z.number().int().min(1).optional(),
      outline: z.boolean().optional(),
      full_file: z.boolean().optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (val.start_line !== undefined && val.end_line !== undefined && val.end_line < val.start_line) {
        ctx.addIssue({ code: 'custom', path: ['end_line'], message: `end_line (${val.end_line}) must be >= start_line (${val.start_line})` });
      }
    }),

  write_file: z.object({
    path: z.string().trim().min(1, 'path must be a non-empty string'),
    content: z.string(),
    overwrite: z.boolean().optional(),
    append: z.boolean().optional(),
  }).passthrough(),

  edit_file: z
    .object({
      path: z.string().trim().min(1, 'path must be a non-empty string'),
      old_str: z.string().optional(),
      new_str: z.string().optional(),
      edits: z.array(EditEntrySchema).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      const hasEditsArray = Array.isArray(val.edits) && val.edits.length > 0;
      const hasSinglePair = val.old_str !== undefined && val.new_str !== undefined;
      if (!hasEditsArray && !hasSinglePair) {
        ctx.addIssue({ code: 'custom', path: ['edits'], message: 'edit_file requires either a non-empty edits[] array or old_str + new_str' });
      }
    }),

  apply_patch: z
    .object({ patch: z.string().optional(), diff: z.string().optional(), input: z.string().optional(), content: z.string().optional() })
    .passthrough()
    .superRefine((val, ctx) => {
      const raw = val.patch ?? val.diff ?? val.input ?? val.content ?? '';
      if (typeof raw !== 'string' || raw.trim().length === 0) {
        ctx.addIssue({ code: 'custom', path: ['patch'], message: 'apply_patch requires a non-empty patch string' });
      }
    }),

  list_dir: z.object({ directory_path: z.string().optional(), path: z.string().optional() }).passthrough(),

  explore_codebase: z.object({
    query: z.string().trim().min(1).optional(),
    pattern: z.string().trim().min(1).optional(),
    directory_path: z.string().optional(),
    path: z.string().optional(),
  }).passthrough(),

  run_terminal_command: z.object({
    command: z.string().trim().min(1, 'command must be a non-empty string'),
    cwd: z.string().optional(),
    shell: z.string().optional(),
    run_in_background: z.boolean().optional(),
    timeout_ms: z.number().int().min(100).max(600000).optional(),
  }).passthrough(),

  git_clone: z.object({ url: z.string().trim().min(1, 'url must be a non-empty string'), folderName: z.string().optional(), path: z.string().optional() }).passthrough(),

  manage_git: z
    .object({
      action: z.enum(['status', 'log', 'diff', 'restore']),
      path: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      revision: z.string().optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if ((val.action === 'diff' || val.action === 'restore') && !val.path) {
        ctx.addIssue({ code: 'custom', path: ['path'], message: `manage_git with action='${val.action}' requires path` });
      }
    }),

  manage_subagents: z
    .object({
      action: z.enum(['call', 'spawn', 'spawn_job', 'status', 'get_status', 'list', 'list_jobs', 'cancel', 'cancel_job', 'await', 'search', 'search_tools', 'borrow_tool', 'schema', 'get_tool_schema', 'run_script']),
      specialist: z.string().optional(),
      intent: z.enum(['TASK', 'QUESTION', 'SHARE_INFO']).optional(),
      message: z.string().optional(),
      tool_name: z.string().optional(),
      query: z.string().optional(),
      job_id: z.string().optional(),
      timeout_ms: z.number().int().min(100).max(600000).optional(),
      filter: z.enum(['all', 'running', 'completed']).optional(),
      script: z.string().optional(),
      language: z.enum(['javascript', 'typescript', 'python', 'js', 'ts', 'py']).optional(),
      timeout_seconds: z.number().int().min(1).max(60).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      if (val.action === 'call' || val.action === 'spawn') {
        if (!val.specialist || !val.specialist.trim()) ctx.addIssue({ code: 'custom', path: ['specialist'], message: `action='${val.action}' requires specialist` });
        if (!val.message || !val.message.trim()) ctx.addIssue({ code: 'custom', path: ['message'], message: `action='${val.action}' requires message` });
      } else if (val.action === 'status' || val.action === 'cancel' || val.action === 'await') {
        const jid = val.job_id || (val as any).jobId || (val as any).id;
        if (!jid || String(jid).trim().length === 0) ctx.addIssue({ code: 'custom', path: ['job_id'], message: `action='${val.action}' requires job_id` });
      } else if (val.action === 'borrow_tool' || val.action === 'get_tool_schema') {
        const tn = val.tool_name || (val as any).tool || (val as any).name;
        if (!tn || String(tn).trim().length === 0) ctx.addIssue({ code: 'custom', path: ['tool_name'], message: `action='${val.action}' requires tool_name` });
      } else if (val.action === 'run_script' && (!val.script || val.script.trim().length === 0)) {
        ctx.addIssue({ code: 'custom', path: ['script'], message: "action='run_script' requires script" });
      }
    }),

  call_specialist_agent: z.object({
    specialist: z.string().trim().min(1, 'specialist is required'),
    intent: z.enum(['TASK', 'QUESTION', 'SHARE_INFO']).optional(),
    message: z.string().trim().min(1, 'message is required'),
    is_async: z.boolean().optional(),
  }).passthrough(),

  spawn_subagent_job: z.object({
    specialist: z.string().trim().min(1, 'specialist is required'),
    intent: z.enum(['TASK', 'QUESTION', 'SHARE_INFO']).optional(),
    message: z.string().trim().min(1, 'message is required'),
  }).passthrough(),

  check_job_status: z.object({ job_id: z.string().trim().min(1) }).passthrough(),
  cancel_job: z.object({ job_id: z.string().trim().min(1) }).passthrough(),
  run_script: z.object({
    script: z.string().trim().min(1, 'script must be a non-empty string'),
    language: z.enum(['javascript', 'typescript', 'python', 'js', 'ts', 'py']).optional(),
    timeout_seconds: z.number().int().min(1).max(60).optional(),
  }).passthrough(),

  update_plan: z.object({
    action: z.enum(['update', 'clear', 'reset']).optional(),
    explanation: z.string().optional(),
    plan: z.array(PlanStepSchema).optional(),
  }).passthrough(),

  tool_search: z
    .object({
      query: z.string().trim().min(1, 'query must be a non-empty string'),
      namespace: z.string().optional(),
      suite: z.string().optional(),
      server: z.string().optional(),
      limit: z.number().int().min(1).max(20).optional(),
      compact: z.boolean().optional(),
      title: z.string().optional(),
    })
    .passthrough(),

  external_tool_run: z
    .object({
      server_name: z.string().optional(),
      server: z.string().optional(),
      suite: z.string().optional(),
      tool_name: z.string().optional(),
      tool: z.string().optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
      args: z.record(z.string(), z.unknown()).optional(),
    })
    .passthrough()
    .superRefine((val, ctx) => {
      const target = val.tool_name || val.tool;
      if (!target || !target.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['tool_name'],
          message: 'external_tool_run requires tool_name',
        });
      }
    }),

  mcad_build: z
    .object({
      script: z.string().trim().min(1, 'mcad_build requires a non-empty Python build123d script'),
      name: z.string().optional(),
      output_dir: z.string().optional(),
      units: z.enum(['mm', 'in']).optional(),
      export_glb: z.boolean().optional(),
    })
    .passthrough(),

  mcad_clearance: z
    .object({
      part1: z.string().trim().min(1, 'mcad_clearance requires part1 path'),
      part2: z.string().trim().min(1, 'mcad_clearance requires part2 path'),
      min_clearance_mm: z.number().finite().min(0).optional(),
    })
    .passthrough(),

  mcad_cross_section: z
    .object({
      model_path: z.string().optional(),
      plane: z.enum(['XY', 'XZ', 'YZ']),
      offset_mm: z.number().finite(),
    })
    .passthrough(),

  mcad_measure: z
    .object({
      model_path: z.string().optional(),
      point_a: z.array(z.number().finite()).min(2).max(3).optional(),
      point_b: z.array(z.number().finite()).min(2).max(3).optional(),
    })
    .passthrough(),

  mcad_export: z
    .object({
      input_path: z.string().optional(),
      format: z.enum(['step', 'stp', 'stl', 'glb', 'gltf', 'dxf', 'svg', 'obj', '3mf']),
      output_path: z.string().optional(),
    })
    .passthrough(),

  mcad_pcb_datums: z
    .object({
      pcb_path: z.string().optional(),
      output_dir: z.string().optional(),
    })
    .passthrough(),

  mcad_plan_enclosure: z
    .object({
      plan: z.record(z.string(), z.any()).optional(),
      pcb_path: z.string().optional(),
      name: z.string().optional(),
      wall_thickness_mm: z.number().finite().min(1.0).max(12.0).optional(),
      output_dir: z.string().optional(),
    })
    .passthrough(),

  mcad_build_and_verify: z
    .object({
      plan: z.record(z.string(), z.any()).optional(),
      plan_path: z.string().optional(),
      script: z.string().optional(),
      name: z.string().optional(),
      pcb_path: z.string().optional(),
      output_dir: z.string().optional(),
      material: z.string().optional(),
      min_wall_mm: z.number().finite().min(0.6).max(10.0).optional(),
    })
    .passthrough(),

  mcad_drc_check: z
    .object({
      model_path: z.string().optional(),
      pcb_path: z.string().optional(),
      material: z.string().optional(),
      min_wall_mm: z.number().finite().min(0.6).max(10.0).optional(),
    })
    .passthrough(),

  mcad_capture_views: z
    .object({
      views: z.array(z.string().trim().min(1)).optional(),
      width: z.number().int().min(160).max(2048).optional(),
      height: z.number().int().min(160).max(2048).optional(),
    })
    .passthrough(),
};

BUILT_IN_ZOD_CONTRACTS.execute_command = BUILT_IN_ZOD_CONTRACTS.run_terminal_command;
BUILT_IN_ZOD_CONTRACTS.execute_async_command = BUILT_IN_ZOD_CONTRACTS.run_terminal_command;
BUILT_IN_ZOD_CONTRACTS.patch_file = BUILT_IN_ZOD_CONTRACTS.apply_patch;
BUILT_IN_ZOD_CONTRACTS.run_external_tool = BUILT_IN_ZOD_CONTRACTS.external_tool_run;
BUILT_IN_ZOD_CONTRACTS.use_mcp_tool = BUILT_IN_ZOD_CONTRACTS.external_tool_run;
BUILT_IN_ZOD_CONTRACTS.search_tools = BUILT_IN_ZOD_CONTRACTS.tool_search;
BUILT_IN_ZOD_CONTRACTS.search_specialist_tools = BUILT_IN_ZOD_CONTRACTS.tool_search;

// ============================================================================
// 2. Dynamic JSON Schema -> Zod v4 Compiler + Schema Registry
// ============================================================================

const registeredJsonSchemas = new Map<string, Record<string, any>>();
const compiledZodCache = new Map<string, z.ZodTypeAny>();
let defaultCatalogSeeded = false;

function ensureDefaultCatalogSeeded(): void {
  if (defaultCatalogSeeded) return;
  defaultCatalogSeeded = true;
  const groups = [
    AUTHENTIC_HARDWARE_DEBUG_TOOLS,
    AUTHENTIC_SHOPPEE_TOOLS,
    AUTHENTIC_ECAD_TOOLS,
    AUTHENTIC_KNOWLEDGE_TOOLS,
    AUTHENTIC_MEDIA_TOOLS,
    AUTHENTIC_UI_NAVIGATION_TOOLS,
    AUTHENTIC_MCAD_TOOLS,
    AUTHENTIC_BROWSER_TOOLS,
    AUTHENTIC_WEB_TOOLS,
    SPECIALIST_TOOL_CATALOG.PICO,
    SPECIALIST_TOOL_CATALOG.OFFICE,
    SPECIALIST_TOOL_CATALOG.SHOPPEE,
  ];
  for (const list of groups) {
    for (const def of list) {
      if (def?.name && def?.parameters && !registeredJsonSchemas.has(def.name)) {
        registeredJsonSchemas.set(def.name, def.parameters);
      }
    }
  }

  // Seed ToolRegistry tools (Core coding, terminal, files, arduino, memx, editor)
  try {
    const tools = ToolRegistry.getTools();
    if (tools && typeof tools.forEach === 'function') {
      tools.forEach((tool: any, name: string) => {
        if (name && tool?.inputSchema && !registeredJsonSchemas.has(name)) {
          registeredJsonSchemas.set(name, tool.inputSchema);
        }
      });
    }
  } catch {}

  // Explicit schema for manage_subagents orchestration
  if (!registeredJsonSchemas.has('manage_subagents')) {
    registeredJsonSchemas.set('manage_subagents', {
      type: 'object',
      properties: {
        title: { type: 'string', description: '2-5 word action label.' },
        action: { type: 'string', enum: ['call', 'spawn', 'status', 'list', 'cancel', 'await', 'search_tools', 'borrow_tool'], description: 'Orchestration action.' },
        specialist: { type: 'string', enum: ['SHOPPEE', 'PICO', 'KNOWLEDGE', 'OFFICE'], description: 'Target specialist.' },
        message: { type: 'string', description: 'Instructions for the specialist.' },
        intent: { type: 'string', description: 'Optional intent tag.' },
        job_id: { type: 'string', description: 'Job ID.' },
        query: { type: 'string', description: 'Search query.' },
        tool_name: { type: 'string', description: 'Tool name.' }
      },
      required: ['title', 'action']
    });
  }
}

/**
 * Registers or updates a JSON Schema for any dynamically discovered tool or MCP tool
 * so `validateToolArgs` validates calls to it with Zod v4 at runtime.
 */
export function registerToolSchema(toolName: string, jsonSchema: Record<string, any>): void {
  if (!toolName || !jsonSchema || typeof jsonSchema !== 'object') return;
  registeredJsonSchemas.set(toolName, jsonSchema);
  compiledZodCache.delete(toolName);
}

/**
 * Batch registers tool definitions (e.g., from an MCP `tools/list` response or specialist).
 */
export function registerToolSchemas(
  tools: Array<{ name: string; parameters?: Record<string, any>; inputSchema?: Record<string, any> }>
): void {
  for (const tool of tools) {
    const schema = tool.parameters || tool.inputSchema;
    if (tool?.name && schema) {
      registerToolSchema(tool.name, schema);
    }
  }
}

/**
 * Returns a registered JSON Schema for the given tool name (seeding built-in sub-agent/MCP catalogs on demand).
 */
export function getRegisteredToolSchema(toolName: string): Record<string, any> | undefined {
  ensureDefaultCatalogSeeded();
  return registeredJsonSchemas.get(toolName);
}

/**
 * Returns a minimal ToolDefinition wrapper suitable for `normalizeAndCoerceToolArgs`.
 */
export function getRegisteredToolDefinition(toolName: string): { name: string; description: string; parameters: any } | undefined {
  const schema = getRegisteredToolSchema(toolName);
  if (!schema) return undefined;
  return {
    name: toolName,
    description: toolName,
    parameters: schema,
  };
}

/**
 * Recursively compiles a standard JSON Schema node into a strict Zod v4 validator.
 */
export function jsonSchemaToZod(schema: Record<string, any> | undefined | null, depth: number = 0): z.ZodTypeAny {
  if (!schema || typeof schema !== 'object' || depth > 8) {
    return z.unknown();
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const allStrings = schema.enum.every((v) => typeof v === 'string');
    if (allStrings) {
      return z.enum(schema.enum as [string, ...string[]]);
    }
    const literals = schema.enum.map((v) => z.literal(v));
    if (literals.length === 1) return literals[0];
    return z.union(literals as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  }

  if (Array.isArray(schema.type) && schema.type.length > 1) {
    const variants = schema.type.map(type => jsonSchemaToZod({ ...schema, type }, depth + 1));
    return z.union(variants as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  }
  const rawType = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  const effectiveType = rawType || (schema.properties ? 'object' : undefined);

  switch (effectiveType) {
    case 'string': {
      let s = z.string();
      if (typeof schema.minLength === 'number') s = s.min(schema.minLength);
      if (typeof schema.maxLength === 'number') s = s.max(schema.maxLength);
      return s;
    }
    case 'integer': {
      let n = z.number().int();
      if (typeof schema.minimum === 'number') n = n.min(schema.minimum);
      if (typeof schema.maximum === 'number') n = n.max(schema.maximum);
      return n;
    }
    case 'number': {
      let n = z.number().finite();
      if (typeof schema.minimum === 'number') n = n.min(schema.minimum);
      if (typeof schema.maximum === 'number') n = n.max(schema.maximum);
      return n;
    }
    case 'boolean':
      return z.boolean();
    case 'null':
      return z.null();
    case 'array': {
      const itemSchema = schema.items ? jsonSchemaToZod(schema.items, depth + 1) : z.unknown();
      let arr = z.array(itemSchema);
      if (typeof schema.minItems === 'number') arr = arr.min(schema.minItems);
      if (typeof schema.maxItems === 'number') arr = arr.max(schema.maxItems);
      return arr;
    }
    case 'object': {
      const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
      const requiredSet = new Set<string>(Array.isArray(schema.required) ? schema.required : []);
      const shape: Record<string, z.ZodTypeAny> = {};

      for (const [key, propDef] of Object.entries(props)) {
        const compiledProp = jsonSchemaToZod(propDef as Record<string, any>, depth + 1);
        shape[key] = requiredSet.has(key) ? compiledProp : compiledProp.optional();
      }
      for (const reqKey of requiredSet) {
        if (!(reqKey in shape)) {
          shape[reqKey] = z.unknown().refine((v) => v !== undefined && v !== null, {
            message: `${reqKey} is required`,
          });
        }
      }

      const obj = z.object(shape);
      return schema.additionalProperties === false ? obj.strict() : obj.passthrough();
    }
    default:
      return z.unknown();
  }
}

function getValidatorForTool(toolName: string, overrideSchema?: Record<string, any>): z.ZodTypeAny | null {
  ensureDefaultCatalogSeeded();
  if (BUILT_IN_ZOD_CONTRACTS[toolName]) {
    return BUILT_IN_ZOD_CONTRACTS[toolName];
  }
  if (overrideSchema && typeof overrideSchema === 'object') {
    const hasProps = overrideSchema.properties && Object.keys(overrideSchema.properties).length > 0;
    const hasReq = Array.isArray(overrideSchema.required) && overrideSchema.required.length > 0;
    if (hasProps || hasReq) {
      return jsonSchemaToZod(overrideSchema);
    }
  }
  const cached = compiledZodCache.get(toolName);
  if (cached) return cached;

  const catalogSchema = registeredJsonSchemas.get(toolName);
  if (catalogSchema) {
    const compiled = jsonSchemaToZod(catalogSchema);
    compiledZodCache.set(toolName, compiled);
    return compiled;
  }
  return null;
}

/**
 * Validates normalized tool arguments using Zod v4 against built-in contracts or registered JSON Schemas.
 */
export function validateToolArgs(
  toolName: string,
  args: Record<string, any>,
  jsonSchema?: Record<string, any>
): ToolValidationOutcome<Record<string, any>> {
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const validator = getValidatorForTool(toolName, jsonSchema);
  if (!validator) {
    return { valid: true, data: safeArgs };
  }

  const parsed = validator.safeParse(safeArgs);
  if (parsed.success) {
    return {
      valid: true,
      data: (parsed.data && typeof parsed.data === 'object' ? parsed.data : safeArgs) as Record<string, any>,
    };
  }

  const issues: ToolValidationIssue[] = parsed.error.issues.slice(0, 6).map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : 'root',
    message: issue.message,
  }));
  const formatted = issues.map((i) => `${i.path}: ${i.message}`).join('; ');

  return {
    valid: false,
    data: safeArgs,
    errorCode: 'invalid_arguments',
    issues,
    error: `Invalid arguments for '${toolName}': ${formatted}`,
  };
}
