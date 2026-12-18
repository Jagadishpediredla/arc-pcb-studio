import { localADK } from '../../../local_adk';
import { usbpBridge } from '../../../adk/usbp_bridge';
import { useFileZustandStore } from '../../../../store/FileStore';
import { notifyMonacoUpdate } from '../../../fileSync';
import {
  safeInvoke,
  resolveWorkspacePath,
  requireArg
} from '../toolExecutorContext';
import { clearReadState } from '../fileToolHelpers';
import { detectActiveSketchPath } from './arduinoHelpers';

const HARDWARE_EXPERT_TOOLS = new Set([
  'debug_probe',
  'inject_serial_listener',
  'send_serial_command',
  'check_compatibility',
  'query_hardware_expert'
]);

export function canHandleHardwareExpertTool(toolName: string): boolean {
  return HARDWARE_EXPERT_TOOLS.has(toolName);
}

export async function handleHardwareExpertTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'debug_probe': {
      const rawSketch = requireArg(args, "sketch") || requireArg(args, "path") || requireArg(args, "file") || requireArg(args, "file_path");
      const action = String(args?.action || "inject").trim().toLowerCase();
      const rawProbe = requireArg(args, "probe_code") || requireArg(args, "probe");
      const variable = requireArg(args, "variable");
      const label = requireArg(args, "label");
      const injectLine = Number(args?.inject_line || args?.line || 0);

      let resolvedPath = rawSketch ? await resolveWorkspacePath(rawSketch) : "";
      if (!resolvedPath) {
        const activeProjectRoot = await resolveWorkspacePath(".");
        resolvedPath = await detectActiveSketchPath(activeProjectRoot);
      }
      if (!resolvedPath) {
        return "Error: debug_probe requires 'path' (or an active sketch in the workspace).";
      }

      const content = await safeInvoke<string>("read_file", { path: resolvedPath });
      const normalizedLines = content.split("\n").map((line) => line.replace(/^\s*\d+:\s?/, ""));

      if (action === "list") {
        const probes: Array<{ line: number; code: string }> = [];
        normalizedLines.forEach((line, idx) => {
          if (line.includes("[ARC_PROBE]")) {
            probes.push({ line: idx + 1, code: line.trim() });
          }
        });
        if (probes.length === 0) {
          return `No [ARC_PROBE] statements found in ${rawSketch || resolvedPath}.`;
        }
        return `Found ${probes.length} [ARC_PROBE] statement(s) in ${rawSketch || resolvedPath}:\n` +
          probes.map((p) => `  Line ${p.line}: ${p.code}`).join("\n");
      }

      if (action === "clean" || action === "remove") {
        const beforeCount = normalizedLines.length;
        const cleanedLines = normalizedLines.filter((line) => !line.includes("[ARC_PROBE]"));
        const removedCount = beforeCount - cleanedLines.length;
        const nextContent = cleanedLines.join("\n");
        await safeInvoke("write_file", { path: resolvedPath, content: nextContent });
        clearReadState(resolvedPath);
        try {
          useFileZustandStore.getState().applyExternalOrAiFileChange(resolvedPath, nextContent, { openInEditor: false });
        } catch {}
        notifyMonacoUpdate(resolvedPath, nextContent);
        return `OK: Removed ${removedCount} [ARC_PROBE] statement(s) from ${rawSketch || resolvedPath}`;
      }

      let probe = rawProbe;
      if (!probe && (variable || label)) {
        const tag = label || variable;
        probe = variable
          ? `Serial.print("[ARC_PROBE] ${tag}: "); Serial.println(${variable}); // [ARC_PROBE]`
          : `Serial.println("[ARC_PROBE] ${tag}"); // [ARC_PROBE]`;
      } else if (probe && !probe.includes("[ARC_PROBE]")) {
        probe = `${probe} // [ARC_PROBE]`;
      }

      if (!probe) return "Error: debug_probe requires 'probe_code' (or 'variable'/'label') when action is 'inject'.";

      const lines = [...normalizedLines];
      if (injectLine > 0 && injectLine <= lines.length + 1) {
        lines.splice(injectLine - 1, 0, probe);
      } else {
        const setupIdx = lines.findIndex((line) => line.includes("void setup()"));
        if (setupIdx >= 0) {
          const braceOffset = lines.slice(setupIdx).findIndex((line) => line.includes("{"));
          if (braceOffset >= 0) {
            lines.splice(setupIdx + braceOffset + 1, 0, `  ${probe}`);
          } else {
            lines.splice(setupIdx + 1, 0, `  ${probe}`);
          }
        } else {
          lines.push("", probe);
        }
      }

      const nextContent = lines.join("\n");
      await safeInvoke("write_file", { path: resolvedPath, content: nextContent });
      clearReadState(resolvedPath);
      try {
        useFileZustandStore.getState().applyExternalOrAiFileChange(resolvedPath, nextContent, { openInEditor: false });
      } catch {}
      notifyMonacoUpdate(resolvedPath, nextContent);
      return `OK: Debug probe injected into ${rawSketch || resolvedPath}${injectLine > 0 ? ` at line ${injectLine}` : " in setup()"}`;
    }

    case 'inject_serial_listener':
      return "Serial monitoring is integrated into the UI. Use the Serial Monitor panel to view and send data.";

    case 'send_serial_command': {
      const { serialService } = await import('../../../SerialService');
      const targetPort = String(args?.port || serialService.port || '').trim();
      const cmd = String(args?.command ?? '').trim();
      if (!targetPort) {
        return "Error: No serial port specified and no active port is connected.";
      }
      if (!cmd) {
        return "Error: send_serial_command requires a non-empty 'command'.";
      }
      if (!serialService.isPortOpen(targetPort)) {
        const baud = Number(args?.baud_rate || args?.baud || serialService.baud || 115200);
        const conn = await serialService.connect(targetPort, baud, 'agent-serial-tool');
        if (!conn.success) {
          return `Error: Could not open ${targetPort}: ${conn.error || 'unknown error'}`;
        }
      }
      const sent = await usbpBridge.sendRaw(targetPort, cmd, "terminal");
      return sent ? `OK: Sent '${cmd}' to ${targetPort}` : `Error: Failed to send '${cmd}' to ${targetPort}`;
    }

    case 'check_compatibility': {
      try {
        const libs = await localADK.searchLibraries(args?.library);
        const lib = libs.find(
          (l) =>
            l.name.toLowerCase() ===
            String(args?.library || "").toLowerCase(),
        );
        if (lib && lib.architectures) {
          const boardArch = args?.board?.split(":")[1] || "unknown";
          const isCompatible =
            lib.architectures.includes("*") ||
            lib.architectures.includes(boardArch);
          return `${args?.library} is ${isCompatible ? "compatible" : "NOT compatible"} with ${args?.board}. Supported architectures: ${lib.architectures.join(", ")}`;
        }
        return `Could not determine compatibility for ${args?.library}`;
      } catch (e: any) {
        return `Error checking compatibility: ${e?.message || e}`;
      }
    }

    case 'query_hardware_expert': {
      try {
        let libInfo = "";
        if (
          String(args?.query || "")
            .toLowerCase()
            .includes("library") ||
          String(args?.query || "")
            .toLowerCase()
            .includes("lib")
        ) {
          const libs = await localADK.searchLibraries(
            String(args?.query || "").split(" ")[0],
          );
          if (libs?.length > 0) {
            libInfo = `\n\n**Related Libraries:**\n${libs
              .slice(0, 3)
              .map(
                (l: any) =>
                  `- ${l.name}: ${l.sentence || l.description || "No description"}`,
              )
              .join("\n")}`;
          }
        }

        let boardInfo = "";
        if (
          String(args?.query || "")
            .toLowerCase()
            .includes("pin") ||
          String(args?.query || "")
            .toLowerCase()
            .includes("board")
        ) {
          try {
            const boards = await localADK.listBoards();
            if (boards?.length > 0) {
              boardInfo = `\n\n**Connected Boards:**\n${boards.map((b: any) => `- ${b.name} on ${b.address || b.port || "unknown"} (${b.fqbn})`).join("\n")}`;
            }
          } catch {}
        }

        return `**Local Hardware Context Results:**\nNo local RAG index is used in Arc IDE. Knowledge retrieval is handled by ADK cloud RAG.\n${libInfo}${boardInfo}`;
      } catch (err: any) {
        return `Error: query_hardware_expert failed: ${err?.message || err}`;
      }
    }

    default:
      return `Error: Unknown hardware expert tool '${toolName}'.`;
  }
}
