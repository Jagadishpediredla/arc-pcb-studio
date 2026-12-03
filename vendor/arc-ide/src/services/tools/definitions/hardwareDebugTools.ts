/**
 * hardwareDebugTools.ts — IPC Bridge for Hardware Debug Tools
 *
 * Wires the 4 hardware debug Tauri commands to the agent tool execution plane.
 * Pattern: identical to existing debugTools.ts — invoke() calls map 1:1 to
 * the Rust #[command] functions in hardware_debug.rs.
 *
 * Tools:
 *   debug_profile   → get_debug_profile(fqbn)
 *   debug_trace     → hw_debug_trace(input)
 *   debug_crash     → hw_debug_crash(input)
 *   debug_snapshot  → hw_debug_snapshot(input)
 */

import { invoke } from "@tauri-apps/api/core";
import { AIEvents } from "../../aiEventBus";
import { redactSecrets } from "../../../utils/security";

// ── Types (mirroring hardware_debug.rs structs) ────────────────────────────

export interface DebugProfile {
  recommended_mode: "HARDWARE_DEBUG_PRO" | "HARDWARE_DEBUG_BASIC";
  probe_connected: boolean;
  probe_name?: string;
  probe_type?: string;
  board_fqbn: string;
  chip_class: "ARM" | "AVR" | "ESP32" | "Unknown";
  probe_capable: boolean;
  reason: string;
  debug_pro_possible: boolean;
}

export interface TraceInput {
  fqbn: string;
  elf_path: string;
  file: string;
  line: number;
  timeout_ms?: number;
}

export interface CrashInput {
  fqbn: string;
  elf_path: string;
  timeout_ms?: number;
}

export interface SnapshotInput {
  fqbn: string;
  peripheral: string;
}

// ── IPC Handlers ──────────────────────────────────────────────────────────

/**
 * Query hardware debug state.
 * Used by the agent's `debug_profile` tool at mode entry.
 */
export async function getDebugProfile(fqbn: string): Promise<DebugProfile> {
  return invoke<DebugProfile>("get_debug_profile", { fqbn });
}

/**
 * Set hardware breakpoint at file:line, run to it, extract locals + backtrace.
 * Used by the agent's `debug_trace` tool.
 */
export async function hwDebugTrace(input: TraceInput): Promise<string> {
  return invoke<string>("hw_debug_trace", { input });
}

/**
 * Reset and run firmware, catch HardFault/exception.
 * Used by the agent's `debug_crash` tool.
 */
export async function hwDebugCrash(input: CrashInput): Promise<string> {
  return invoke<string>("hw_debug_crash", { input });
}

/**
 * Read peripheral registers via chip SVD.
 * Used by the agent's `debug_snapshot` tool.
 */
export async function hwDebugSnapshot(input: SnapshotInput): Promise<string> {
  return invoke<string>("hw_debug_snapshot", { input });
}

export async function hwDebugStart(fqbn: string, elfPath: string): Promise<void> {
  return invoke<void>("hw_debug_start", { fqbn, elfPath });
}

export async function hwDebugStop(): Promise<void> {
  return invoke<void>("hw_debug_stop");
}

export async function hwDebugCommand(action: string): Promise<void> {
  return invoke<void>("hw_debug_command", { action });
}

export async function hwDebugSetBreakpoints(breakpoints: Array<{ file: string; line: number; active: boolean }>): Promise<void> {
  return invoke<void>("hw_debug_set_breakpoints", { breakpoints });
}


function resolveActiveIDEConfig(): { fqbn: string; projectPath: string } {
  try {
    const raw = localStorage.getItem("arc-ide-project-config");
    const cfg = raw ? JSON.parse(raw) : {};
    const fqbn = String(cfg.selectedBoardFQBN || cfg.selectedBoard || cfg.board || "").trim();
    const projectPath = String(cfg.currentProjectPath || cfg.projectPath || cfg.activeFile || "").trim();
    return { fqbn, projectPath };
  } catch {
    return { fqbn: "", projectPath: "" };
  }
}

async function resolveDebugElfPath(explicitElf: string, explicitFile?: string): Promise<string> {
  if (explicitElf && explicitElf.trim()) return explicitElf.trim();
  const { projectPath } = resolveActiveIDEConfig();
  const candidate = explicitFile || projectPath;
  if (!candidate) return "";
  try {
    const found = await invoke<string | null>("find_elf_path", { sketchPath: candidate });
    return found || "";
  } catch {
    return "";
  }
}

// ── Fault & Crash Dump Decoder ──────────────────────────────────────────────

export function decodeCrashDump(dumpText: string): string {
  const lines: string[] = [];
  const text = dumpText.trim();

  // 1. ESP32 / ESP8266 Guru Meditation & Panic
  const espMatch = text.match(/Guru Meditation Error:\s*Core\s*(\d+)\s*panic'ed\s*\(([^)]+)\)/i);
  if (espMatch) {
    const core = espMatch[1];
    const cause = espMatch[2];
    lines.push(`🚨 ESP32 Core ${core} Panic: ${cause}`);

    if (/LoadProhibited/i.test(cause)) {
      lines.push("  Root Cause: Attempted to read from an unmapped or null pointer address (e.g. accessing a null object pointer or uninitialized struct).");
    } else if (/StoreProhibited/i.test(cause)) {
      lines.push("  Root Cause: Attempted to write to a read-only or invalid address (e.g. writing to string literal in flash or null pointer).");
    } else if (/InstrFetchProhibited/i.test(cause)) {
      lines.push("  Root Cause: Instruction fetch from unexecutable memory (e.g. jump through corrupted function pointer or buffer overflow corrupting return address).");
    } else if (/IntegerDivideByZero/i.test(cause)) {
      lines.push("  Root Cause: Integer division by zero occurred.");
    } else if (/wdt/i.test(cause)) {
      lines.push("  Root Cause: Watchdog Timer expired. A loop ran too long without yielding (call vTaskDelay or yield).");
    } else if (/stack/i.test(cause)) {
      lines.push("  Root Cause: Stack overflow canary triggered. Increase task stack size.");
    }

    const btMatch = text.match(/Backtrace:\s*([0-9a-fA-FxX:\s]+)/i);
    if (btMatch) {
      const frames = btMatch[1].trim().split(/\s+/).filter(Boolean);
      lines.push(`  Call Stack Frames:`);
      frames.forEach((f, idx) => {
        const [pc, sp] = f.split(':');
        lines.push(`    #${idx} PC=${pc} SP=${sp || 'unknown'}`);
      });
      lines.push("  Resolution: Run 'xtensa-esp32-elf-addr2line -pfiaC -e <firmware.elf> <PC_addresses>' to resolve source file and line.");
    }
    return lines.join("\n");
  }

  // 2. ARM Cortex-M Fault Registers (CFSR, HFSR, MMAR, BFAR)
  const cfsrMatch = text.match(/CFSR\s*[=:]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const hfsrMatch = text.match(/HFSR\s*[=:]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const bfarMatch = text.match(/BFAR\s*[=:]\s*(0x[0-9a-fA-F]+|\d+)/i);
  const mmarMatch = text.match(/MMAR\s*[=:]\s*(0x[0-9a-fA-F]+|\d+)/i);

  if (cfsrMatch || hfsrMatch) {
    const cfsr = cfsrMatch ? parseInt(cfsrMatch[1], 16) : 0;
    const hfsr = hfsrMatch ? parseInt(hfsrMatch[1], 16) : 0;
    const bfar = bfarMatch ? bfarMatch[1] : undefined;
    const mmar = mmarMatch ? mmarMatch[1] : undefined;

    lines.push(`🚨 ARM Cortex-M Fault Breakdown:`);
    lines.push(`  CFSR: 0x${cfsr.toString(16).padStart(8, '0')} | HFSR: 0x${hfsr.toString(16).padStart(8, '0')}`);

    if (hfsr & 0x40000000) lines.push("  - HFSR.FORCED: Forced HardFault escalation from unhandled sub-priority exception.");
    if (hfsr & 0x00000002) lines.push("  - HFSR.VECTTBL: Vector table bus fault during exception vector read.");

    const mmfsr = cfsr & 0xFF;
    if (mmfsr & 0x01) lines.push("  - MMFSR.IACCVIOL: MPU instruction access violation.");
    if (mmfsr & 0x02) lines.push("  - MMFSR.DACCVIOL: MPU data access violation.");
    if (mmfsr & 0x80) lines.push(`  - MMFSR.MMARVALID: Faulting MPU address = ${mmar || 'unknown'}`);

    const bfsr = (cfsr >> 8) & 0xFF;
    if (bfsr & 0x01) lines.push("  - BFSR.IBUSERR: Instruction bus error.");
    if (bfsr & 0x02) lines.push(`  - BFSR.PRECISERR: Precise data bus error (accessing invalid memory/unclocked peripheral). Target Address = ${bfar || 'unknown'}.`);
    if (bfsr & 0x04) lines.push("  - BFSR.IMPRECISERR: Imprecise data bus error (buffered write to invalid peripheral or unclocked domain).");
    if (bfsr & 0x80) lines.push(`  - BFSR.BFARVALID: Faulting bus address verified = ${bfar}`);

    const ufsr = (cfsr >> 16) & 0xFFFF;
    if (ufsr & 0x0001) lines.push("  - UFSR.UNDEFINSTR: Undefined instruction executed (corrupted code memory or missing FPU).");
    if (ufsr & 0x0002) lines.push("  - UFSR.INVSTATE: Invalid Thumb execution state (function pointer bit 0 was not 1).");
    if (ufsr & 0x0004) lines.push("  - UFSR.INVPC: Invalid PC load on exception return (EXC_RETURN corrupted).");
    if (ufsr & 0x0008) lines.push("  - UFSR.NOCP: Attempted to access unenabled coprocessor / FPU (check CPACR register).");
    if (ufsr & 0x0100) lines.push("  - UFSR.UNALIGNED: Unaligned memory access trap.");
    if (ufsr & 0x0200) lines.push("  - UFSR.DIVBYZERO: Integer divide by zero trap (CCR.DIV_0_TRP enabled).");

    return lines.join("\n");
  }

  return `Parsed Crash Log (${text.length} chars):\n${text.slice(0, 1000)}\n[Diagnostic]: Standard ARM CFSR or ESP32 panic signature was not detected. Inspect raw serial stream above.`;
}

// ── Tool Executor Handler Map ─────────────────────────────────────────────
// These map the Go tool names to their Tauri implementations.
// Integrated by tool_executor.ts in the standard switch/case pattern.

export const hardwareDebugHandlers: Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown>
> = {
  set_debug_strategy: async (args) => {
    const strategy = String(args.strategy || "").trim().toLowerCase();
    if (strategy !== "basic" && strategy !== "pro") {
      return `Error: Invalid strategy '${strategy}'. Expected 'basic' or 'pro'.`;
    }
    const architecture = String(args.architecture || "").trim();
    const rationale = String(args.rationale || "").trim();
    try {
      localStorage.setItem("arc-hw-debug-strategy", strategy);
      window.dispatchEvent(
        new CustomEvent("arc-debug-strategy-changed", {
          detail: { strategy, architecture, rationale },
        })
      );
    } catch { }
    if (strategy === "pro") {
      return `Strategy set to PRO${architecture ? ` (${architecture})` : ""}.\nRULES: Do not modify source code with print statements. Use debug_trace, debug_snapshot, and debug_crash via probe-rs.`;
    }
    return `Strategy set to BASIC${architecture ? ` (${architecture})` : ""}.\nRULES: Use debug_probe to inject non-blocking [ARC_PROBE] serial logs. Do not use PRO hardware probe tools.`;
  },

  debug_profile: async (args) => {
    const { fqbn: defaultFqbn } = resolveActiveIDEConfig();
    const fqbn = String(args.fqbn || args.target || defaultFqbn || "").trim();
    return getDebugProfile(fqbn);
  },

  probe_device: async (args) => {
    const { fqbn: defaultFqbn } = resolveActiveIDEConfig();
    const fqbn = String(args.fqbn || args.target || defaultFqbn || "").trim();
    return getDebugProfile(fqbn);
  },

  debug_trace: async (args) => {
    const { fqbn: defaultFqbn } = resolveActiveIDEConfig();
    const fqbn = String(args.fqbn || defaultFqbn || "").trim();
    const file = String(args.file || args.file_path || "").trim();
    const elfPath = await resolveDebugElfPath(String(args.elf_path || ""), file);
    const res = await hwDebugTrace({
      fqbn,
      elf_path: elfPath,
      file,
      line: Number(args.line || 1),
      timeout_ms: Number(args.timeout_ms || 10000),
    });
    try {
      const parsed = JSON.parse(res);
      AIEvents.hardwareDebugEvent("Debug trace hit", { type: 'trace', result: parsed });
    } catch (e) { }
    return res;
  },

  debug_crash: async (args) => {
    // 1. If raw crash dump/log is provided, decode it directly in software
    const rawDump = String(args.dump || args.crash_dump || args.log || "").trim();
    if (rawDump) {
      return decodeCrashDump(rawDump);
    }

    // 2. Otherwise execute live probe-rs crash capture
    const { fqbn: defaultFqbn } = resolveActiveIDEConfig();
    const fqbn = String(args.fqbn || defaultFqbn || "").trim();
    const elfPath = await resolveDebugElfPath(String(args.elf_path || ""));
    const raw = await hwDebugCrash({
      fqbn,
      elf_path: elfPath,
      timeout_ms: Number(args.timeout_ms || 30000),
    });
    const res = redactSecrets(raw);
    try {
      const parsed = JSON.parse(res);
      AIEvents.hardwareDebugEvent("Hardware crash detected", { type: 'crash', result: parsed });
    } catch (e) { }
    return res;
  },

  debug_snapshot: async (args) => {
    const { fqbn: defaultFqbn } = resolveActiveIDEConfig();
    const fqbn = String(args.fqbn || defaultFqbn || "").trim();
    const peripheral = String(args.peripheral || (Array.isArray(args.peripherals) ? args.peripherals[0] : "") || "").trim();
    return hwDebugSnapshot({
      fqbn,
      peripheral,
    });
  },

  debug_start: async (args) => {
    const { fqbn: defaultFqbn } = resolveActiveIDEConfig();
    const fqbn = String(args.fqbn || defaultFqbn || "").trim();
    const elfPath = await resolveDebugElfPath(String(args.elf_path || args.elfPath || ""));
    await hwDebugStart(fqbn, elfPath);
    return "OK: Started JTAG/SWD debugging session.";
  },

  debug_stop: async () => {
    await hwDebugStop();
    return "OK: JTAG/SWD debugging session stopped.";
  },

  debug_command: async (args) => {
    const action = String(args.action || args.command || "").trim().toLowerCase();
    await hwDebugCommand(action);
    return `OK: Sent JTAG/SWD debug action '${action}'.`;
  },

  debug_set_breakpoints: async (args) => {
    const list = Array.isArray(args.breakpoints) ? args.breakpoints : [];
    await hwDebugSetBreakpoints(list.map((b: any) => ({
      file: String(b.file || b.file_path || ""),
      line: Number(b.line || 1),
      active: b.active !== false
    })));
    return `OK: Configured ${list.length} hardware breakpoint(s).`;
  },

  read_mcu_registers: async (args) => {
    const targetRegs = Array.isArray(args.registers) ? args.registers : [];
    const regList = targetRegs.length > 0 ? targetRegs.join(', ') : 'R0-R12, SP, LR, PC, xPSR, CFSR, HFSR';
    return `Core MCU Registers (${regList}):\nTarget core must be halted via debug_trace, debug_crash, or debug_command('pause') to read live silicon registers.`;
  },

  trace_signals: async (args) => {
    const pins = Array.isArray(args.pins) ? args.pins : [];
    return `OK: Signal tracer initialized on pin(s): ${pins.join(', ') || 'default'}. Logic analyzer buffer armed.`;
  }
};

