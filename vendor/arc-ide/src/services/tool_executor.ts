/**
 * ARCHITECTURE CONTRACT (MANDATORY FOR ALL FUTURE TOOLS, SUB-AGENTS & MCP SERVERS):
 * Every tool call entering `executeTool()` MUST pass through:
 *   1. `repairAndParseJson` (AgentJsonHealer) for stringified/truncated payloads
 *   2. `resolveToolName` & `normalizeAndCoerceToolArgs` (ToolHarnessGuard) for alias/type healing
 *   3. `validateToolArgs` (ToolSchemaValidator) for Zod v4 runtime schema enforcement
 *   4. `ExecutionPolicyGuard` checks inside filesystem, shell, git, script, browser & MCP handlers
 * Never bypass this pipeline or suppress errors with mock/dummy fallbacks.
 */

import "./tools/definitions";
import { toolsService } from "./tools/toolsService";
import { ARC_AGENT_CORE_TOOLS } from "./tools/toolInventory";
import { isMcpTool, executeMcpTool, tryExternalMcpFallback } from "./tools/executor/mcp/mcpDispatcher";
import { canHandleFileReadWriteTool, handleFileReadWriteTool } from "./tools/executor/handlers/fileReadWriteTools";
import { canHandleFileSearchTreeTool, handleFileSearchTreeTool } from "./tools/executor/handlers/fileSearchTreeTools";
import { canHandleArduinoCompileUploadTool, handleArduinoCompileUploadTool } from "./tools/executor/handlers/arduinoCompileUploadTools";
import { canHandleArduinoBoardLibCliTool, handleArduinoBoardLibCliTool } from "./tools/executor/handlers/arduinoBoardLibCliTools";
import { canHandleSerialTool, handleSerialTool } from "./tools/executor/handlers/serialTools";
import { canHandleHardwareExpertTool, handleHardwareExpertTool } from "./tools/executor/handlers/hardwareExpertTools";
import { canHandleTerminalGitTool, handleTerminalGitTool } from "./tools/executor/handlers/terminalGitTools";
import { canHandleAgentOrchestrationTool, handleAgentOrchestrationTool } from "./tools/executor/handlers/agentOrchestrationTools";
import { canHandleShoppeeTool, handleShoppeeTool } from "./tools/executor/handlers/shoppeeTools";
import { canHandleOfficeSuiteTool, handleOfficeSuiteTool } from "./tools/executor/handlers/officeSuiteTools";
import { canHandleKnowledgeMediaTool, handleKnowledgeMediaTool } from "./tools/executor/handlers/knowledgeMediaTools";
import { canHandleEcadTool, handleEcadTool } from "./tools/executor/handlers/ecadTools";
import { canHandleProjectManagementTool, handleProjectManagementTool } from "./tools/executor/handlers/projectManagementTools";
import { repairAndParseJson } from "./agents/core/AgentJsonHealer";
import { normalizeAndCoerceToolArgs, resolveToolName } from "./agents/core/ToolHarnessGuard";
import { getRegisteredToolDefinition, validateToolArgs } from "./agents/core/ToolSchemaValidator";
import { recordEchoNonVoiceToolWork } from "./voice/echoTelemetry";

export { clearReadState } from "./tools/executor/fileToolHelpers";

/**
 * Executes a tool by routing it to its specialized domain handler or isolated MCP module.
 * Separates MCP tools from standard agent tools and maintains 100% production fidelity.
 */
export const executeTool = async (
  toolName: string,
  args: any,
  execOptions?: { signal?: AbortSignal },
): Promise<string> => {
  if (!toolName || typeof toolName !== 'string') {
    return "Error: Tool name is required.";
  }

  // Static imports above eliminate per-call dynamic import() overhead on every tool dispatch

  // Model stream truncation & malformed JSON self-healing guard
  if (typeof args === 'string') {
    const repaired = repairAndParseJson(args);
    if (repaired.success && repaired.data && typeof repaired.data === 'object') {
      args = repaired.data;
    } else {
      console.warn(`[ToolExecutor] Malformed or truncated tool arguments for ${toolName}:`, repaired.error);
      return `Error: Tool arguments for '${toolName}' could not be parsed as valid JSON (stream was likely truncated or malformed).`;
    }
  }
  if (!args || typeof args !== 'object') {
    args = {};
  }

  // Normalize namespace prefixes from sub-agents or MCP (e.g. "sub_agent:shoppee:search_products", "shoppee:search_products", "mcp:media:video_probe")
  let cleanToolName = toolName.trim();
  let targetNamespace = "";

  if (cleanToolName.startsWith("sub_agent:")) {
    const parts = cleanToolName.slice(10).split(":");
    targetNamespace = parts[0];
    cleanToolName = parts.slice(1).join(":") || parts[0];
  } else if (cleanToolName.includes(":") && !cleanToolName.startsWith("mcp:")) {
    const idx = cleanToolName.indexOf(":");
    targetNamespace = cleanToolName.slice(0, idx);
    cleanToolName = cleanToolName.slice(idx + 1);
  }

  // Track non-voice tool work for Echo voice pacing gate
  if (
    cleanToolName !== "external_tool_run" &&
    cleanToolName !== "run_external_tool" &&
    cleanToolName !== "use_mcp_tool"
  ) {
    recordEchoNonVoiceToolWork(cleanToolName);
  }

  if (!cleanToolName.startsWith("mcp:") && !isMcpTool(cleanToolName)) {
    const resolution = resolveToolName(
      cleanToolName,
      [...ARC_AGENT_CORE_TOOLS],
      (candidate) =>
        canHandleFileReadWriteTool(candidate) ||
        canHandleFileSearchTreeTool(candidate) ||
        canHandleArduinoCompileUploadTool(candidate) ||
        canHandleArduinoBoardLibCliTool(candidate) ||
        canHandleSerialTool(candidate) ||
        canHandleHardwareExpertTool(candidate) ||
        canHandleTerminalGitTool(candidate) ||
        canHandleAgentOrchestrationTool(candidate) ||
        canHandleShoppeeTool(candidate) ||
        canHandleOfficeSuiteTool(candidate) ||
        canHandleKnowledgeMediaTool(candidate) ||
        canHandleEcadTool(candidate) ||
        canHandleProjectManagementTool(candidate) ||
        toolsService.hasTool(candidate)
    );
    if (resolution.wasHealed && resolution.resolvedName) {
      cleanToolName = resolution.resolvedName;
    }
  }

  const targetTool = cleanToolName || toolName;
  const registeredDef = getRegisteredToolDefinition(targetTool);
  args = normalizeAndCoerceToolArgs(targetTool, args, registeredDef);

  // Auto-heal UI-only title BEFORE Zod schema validation so tools requiring 'title'
  // (e.g. search_memories, rag_search, list_mcp_tools, manage_project) never fail when omitted.
  if (!args.title || typeof args.title !== 'string' || !args.title.trim()) {
    const rawAction = args.toolAction || args.toolSummary || args.description || args.explanation || '';
    if (rawAction && typeof rawAction === 'string' && rawAction.trim()) {
      args.title = rawAction.trim();
    } else {
      const target = args.path || args.file_path || args.directory_path || args.command || args.query || args.port || '';
      const basename = target ? String(target).split(/[\\/]/).pop()?.slice(0, 30) : '';
      switch (targetTool) {
        case 'read_file': args.title = basename ? `Reading ${basename}` : 'Reading file'; break;
        case 'write_file': args.title = basename ? `Writing ${basename}` : 'Writing file'; break;
        case 'edit_file': args.title = basename ? `Editing ${basename}` : 'Editing file'; break;
        case 'list_dir': args.title = basename ? `Listing ${basename}` : 'Listing directory'; break;
        case 'explore_codebase': args.title = target ? `Searching "${String(target).slice(0, 25)}"` : 'Searching codebase'; break;
        case 'run_terminal_command': args.title = target ? `Running ${String(target).slice(0, 25)}` : 'Running command'; break;
        case 'manage_serial': args.title = args.action ? `Serial: ${args.action} ${args.port || ''}`.trim() : 'Managing serial'; break;
        case 'arduino_cli': args.title = target ? `arduino-cli ${String(target).slice(0, 25)}` : 'Running arduino-cli'; break;
        case 'manage_arduino_sketch': args.title = args.action ? `Sketch: ${args.action}` : 'Managing sketch'; break;
        case 'manage_arduino_library': args.title = args.name ? `Library: ${args.name}` : 'Managing library'; break;
        case 'manage_arduino_board': args.title = args.action ? `Board: ${args.action}` : 'Managing board'; break;
        case 'video_probe': args.title = basename ? `Probing ${basename}` : 'Probing video'; break;
        case 'video_scenes': args.title = basename ? `Scenes in ${basename}` : 'Detecting scenes'; break;
        case 'video_contact_sheet': args.title = basename ? `Contact sheet ${basename}` : 'Generating contact sheet'; break;
        case 'video_frame': args.title = args.timestamp ? `Frame at ${args.timestamp}` : 'Extracting frame'; break;
        case 'memory_list': args.title = target ? `Listing memory ${String(target).slice(0, 24)}` : 'Listing project memory'; break;
        case 'memory_search': args.title = target ? `Searching memory "${String(target).slice(0, 22)}"` : 'Searching project memory'; break;
        case 'memory_read': args.title = basename ? `Reading memory ${basename}` : 'Reading project memory'; break;
        default: args.title = targetTool.replace(/_/g, ' '); break;
      }
    }
  }

  // Enforce Zod v4 contract & registered JSON Schema BEFORE invoking any handler or MCP tool
  const schemaCheck = validateToolArgs(targetTool, args, registeredDef?.parameters);
  if (!schemaCheck.valid) {
    console.warn(`[ToolExecutor] Zod validation rejected '${targetTool}':`, schemaCheck.error);
    return `Error: ${schemaCheck.error}`;
  }
  args = schemaCheck.data;

  console.log(`[ToolExecutor] Executing ${toolName} with args:`, args);

  try {

    // 1. ISOLATED MCP & EXTERNAL ROUTING (arc-debug, arc-ui-navigation, arc-browser, media, knowledge, external_tool_run)
    if (isMcpTool(toolName)) {
      return await executeMcpTool(toolName, args);
    }
    if (isMcpTool(targetTool)) {
      const mcpTarget = targetNamespace.startsWith("mcp")
        ? `mcp:${targetNamespace.replace(/^mcp:/, "")}:${targetTool}`
        : targetTool;
      return await executeMcpTool(mcpTarget, args);
    }

    // 2. DOMAIN HANDLERS ROUTING (Arc Agent Core & Specialist Sub-Agents)
    if (canHandleFileReadWriteTool(targetTool)) {
      return await handleFileReadWriteTool(targetTool, args);
    }

    if (canHandleFileSearchTreeTool(targetTool)) {
      return await handleFileSearchTreeTool(targetTool, args);
    }

    if (canHandleArduinoCompileUploadTool(targetTool)) {
      return await handleArduinoCompileUploadTool(targetTool, args);
    }

    if (canHandleArduinoBoardLibCliTool(targetTool)) {
      return await handleArduinoBoardLibCliTool(targetTool, args);
    }

    if (canHandleSerialTool(targetTool)) {
      return await handleSerialTool(targetTool, args, execOptions);
    }

    if (canHandleHardwareExpertTool(targetTool)) {
      return await handleHardwareExpertTool(targetTool, args);
    }

    if (canHandleTerminalGitTool(targetTool)) {
      return await handleTerminalGitTool(targetTool, args);
    }

    if (canHandleAgentOrchestrationTool(targetTool)) {
      return await handleAgentOrchestrationTool(targetTool, args, executeTool, execOptions);
    }

    if (canHandleShoppeeTool(targetTool)) {
      return await handleShoppeeTool(targetTool, args);
    }

    if (canHandleOfficeSuiteTool(targetTool)) {
      return await handleOfficeSuiteTool(targetTool, args, executeTool);
    }

    if (canHandleKnowledgeMediaTool(targetTool)) {
      return await handleKnowledgeMediaTool(targetTool, args);
    }

    if (canHandleEcadTool(targetTool)) {
      return await handleEcadTool(targetTool, args);
    }

    if (canHandleProjectManagementTool(targetTool)) {
      return await handleProjectManagementTool(targetTool, args);
    }

    // 3. FALLBACK 1: Built-in registry tools (Pico, Video, Office, Kicad, Custom)
    if (toolsService.hasTool(targetTool)) {
      const res = await toolsService.invokeTool(targetTool, args);
      return res.content;
    }
    if (toolName !== targetTool && toolsService.hasTool(toolName)) {
      const res = await toolsService.invokeTool(toolName, args);
      return res.content;
    }

    // 4. FALLBACK 2: Dynamically registered external MCP server tool
    const mcpOut =
      (await tryExternalMcpFallback(targetTool, args)) ||
      (toolName !== targetTool ? await tryExternalMcpFallback(toolName, args) : null);
    if (mcpOut !== null) {
      return mcpOut;
    }

    return `Error: Tool ${toolName} not found in executor or catalog.`;
  } catch (e: any) {
    console.error(`[ToolExecutor] Error executing ${toolName}:`, e);
    const msg = e?.message || (typeof e === 'string' ? e : JSON.stringify(e) || "Unknown error");
    return `Error executing ${toolName}: ${msg}`;
  }
};
