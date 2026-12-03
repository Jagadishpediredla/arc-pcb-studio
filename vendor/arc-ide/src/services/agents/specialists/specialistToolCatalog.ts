import type { ToolDefinition } from '../types';
import { withRequiredToolTitleParameters } from '../../tools/toolTitleSchema';
import { OFFICE_MINIMAL_DEFAULT_TOOLS, OFFICE_TOOLS } from './officeTools';
import { PICO_DEFAULT_SCHEMATIC_TOOLS, PICO_TOOLS, sharedPicoStageManager } from './picoTools';
import { SHOPPEE_TOOLS } from './shoppeeTools';

function uniqueTools(tools: ToolDefinition[]): ToolDefinition[] {
    const byName = new Map<string, ToolDefinition>();
    for (const tool of tools) {
        if (!byName.has(tool.name)) byName.set(tool.name, tool);
    }
    return [...byName.values()];
}

export const SPECIALIST_TOOL_CATALOG = {
    SHOPPEE: withRequiredToolTitleParameters(SHOPPEE_TOOLS, { requireTitle: true }),
    PICO: withRequiredToolTitleParameters(
        uniqueTools([...PICO_TOOLS, ...sharedPicoStageManager.getAllTools(), ...PICO_DEFAULT_SCHEMATIC_TOOLS]),
        { requireTitle: true }
    ),
    OFFICE: withRequiredToolTitleParameters(
        uniqueTools([...OFFICE_TOOLS, ...OFFICE_MINIMAL_DEFAULT_TOOLS]),
        { requireTitle: true }
    ),
};

export const HARDWARE_DEBUG_TOOLS: ToolDefinition[] = [
    {
        name: 'set_debug_strategy',
        description: "MANDATORY FIRST CALL: Locks in the hardware debugging strategy based on the user's hardware setup. Use 'basic' for software prints on AVR/Arduino. Use 'pro' if a hardware probe is attached for silicon trace. MUST be called before debugging.",
        parameters: {
            type: 'object',
            required: ['strategy'],
            properties: {
                strategy: {
                    type: 'string',
                    enum: ['basic', 'pro'],
                    description: "Target strategy: 'basic' (Serial prints / AVR / 100% boards) or 'pro' (Hardware Silicon Trace / probe-rs / SWD / JTAG)."
                },
                architecture: {
                    type: 'string',
                    description: "Target MCU architecture: 'avr', 'esp32', 'stm32', 'rp2040', 'arm'."
                }
            }
        },
        metadata: {
            category: 'HARDWARE_DEBUG',
            mutating: false,
            parallelSafe: false,
            isMcp: true,
            mcpServer: 'hardware_debug'
        }
    },
    {
        name: 'debug_probe',
        description: 'Inject or clean non-blocking [ARC_PROBE] Serial.println diagnostic statements at specific file:line targets in an Arduino/C++ sketch without breaking millis() timing loops.',
        parameters: {
            type: 'object',
            required: ['file_path'],
            properties: {
                file_path: { type: 'string', description: 'Workspace-relative or absolute path to sketch file.' },
                action: {
                    type: 'string',
                    enum: ['inject', 'clean'],
                    description: "Operation mode: 'inject' (default) to insert an [ARC_PROBE] Serial.println statement, or 'clean' to remove all injected [ARC_PROBE] lines from the file."
                },
                probe_code: { type: 'string', description: 'Debug code to inject (Serial.println statements).' },
                inject_line: { type: 'integer', description: 'Line number to inject at (0 = setup start).' }
            }
        },
        metadata: {
            category: 'HARDWARE_DEBUG',
            mutating: true,
            parallelSafe: false,
            isMcp: true,
            mcpServer: 'hardware_debug'
        }
    },
    {
        name: 'debug_profile',
        description: 'Query current hardware debug capabilities. Returns whether a hardware debug probe (ST-Link/J-Link) is connected, the board chip class (ARM/AVR/ESP32), and which debug mode is recommended. Always call this first when entering Hardware Debug mode.',
        parameters: {
            type: 'object',
            properties: {
                fqbn: { type: 'string', description: 'Optional FQBN override. If empty, uses the currently selected board.' }
            }
        },
        metadata: {
            category: 'HARDWARE_DEBUG',
            mutating: false,
            parallelSafe: false,
            isMcp: true,
            mcpServer: 'hardware_debug'
        }
    },
    {
        name: 'debug_trace',
        description: 'Silicon Trace (probe-rs / SWD / JTAG): Set a hardware breakpoint at a specific source file + line. Attaches debug probe, flashes debug ELF, runs CPU, waits until hit, then extracts local variables and call stack without source modification.',
        parameters: {
            type: 'object',
            required: ['file', 'line'],
            properties: {
                file: { type: 'string', description: "Source file path relative to project root, e.g. 'src/main.cpp'." },
                line: { type: 'integer', description: 'Line number where the hardware breakpoint should be set (1-indexed).' },
                timeout_ms: { type: 'integer', description: 'Max milliseconds to wait for breakpoint to hit (default 10000, max 60000).' }
            }
        },
        metadata: {
            category: 'HARDWARE_DEBUG',
            mutating: false,
            parallelSafe: false,
            isMcp: true,
            mcpServer: 'hardware_debug'
        }
    },
    {
        name: 'debug_snapshot',
        description: 'SVD Peripheral Snapshot: Read and decode hardware peripheral registers via CMSIS-SVD register maps. Decodes peripheral bits for I2C, SPI, GPIO, UART, Timers, or DMA to spot misconfigured bits or bus lockups. Does not work on AVR boards.',
        parameters: {
            type: 'object',
            required: ['peripheral'],
            properties: {
                peripheral: { type: 'string', description: "Peripheral name from chip SVD, e.g. 'I2C1', 'GPIOA', 'SPI1', 'USART2'. Case-insensitive." }
            }
        },
        metadata: {
            category: 'HARDWARE_DEBUG',
            mutating: false,
            parallelSafe: false,
            isMcp: true,
            mcpServer: 'hardware_debug'
        }
    },
    {
        name: 'debug_crash',
        description: 'Hardware Fault & Backtrace Decoder: Run firmware and automatically catch HardFault, MemFault, or Panic. Halts target on crash, reads core registers (PC, LR, SP, CFSR, HFSR, BFAR, EXCCAUSE), and reconstructs exact source file:line call stack.',
        parameters: {
            type: 'object',
            properties: {
                timeout_ms: { type: 'integer', description: 'Max milliseconds to wait for a crash/exception (default 30000, max 60000).' }
            }
        },
        metadata: {
            category: 'HARDWARE_DEBUG',
            mutating: false,
            parallelSafe: false,
            isMcp: true,
            mcpServer: 'hardware_debug'
        }
    }
];

export const KNOWLEDGE_TOOLS: ToolDefinition[] = [
    {
        name: 'knowledge_web_search',
        description: "Run shared web retrieval for the knowledge agent. Actions: 'search' (Tavily web search) and 'read_url' (page extraction).",
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: {
                    type: 'string',
                    enum: ['search', 'read_url'],
                    description: "Action: 'search' or 'read_url'."
                },
                query: { type: 'string', description: "Search query string (required for 'search')." },
                url: { type: 'string', description: "URL to fetch content from (required for 'read_url')." }
            }
        },
        metadata: {
            category: 'KNOWLEDGE',
            mutating: false,
            parallelSafe: true
        }
    },
    {
        name: 'knowledge_arcnet_query',
        description: 'Search the shared ArcNet semantic knowledge store for previously learned solutions, findings, and reusable engineering patterns.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Search query string.' },
                type: {
                    type: 'string',
                    enum: ['problem', 'solution', 'finding', 'component', 'observation', 'all'],
                    description: 'Optional record kind filter: problem, solution, finding, component, observation.'
                },
                limit: { type: 'integer', description: 'Maximum number of matches to return. Default 5.' }
            }
        },
        metadata: {
            category: 'KNOWLEDGE',
            mutating: false,
            parallelSafe: true
        }
    },
    {
        name: 'knowledge_docs_search',
        description: 'Search shared embedded knowledge documents from the unified global document store.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Specific search query for shared technical documents.' },
                category: {
                    type: 'string',
                    enum: ['library', 'hardware', 'protocol', 'sensor', 'all'],
                    description: 'Optional filter: library, hardware, protocol, sensor, or all.'
                },
                limit: { type: 'integer', description: 'Maximum number of matches to return. Default 5.' }
            }
        },
        metadata: {
            category: 'KNOWLEDGE',
            mutating: false,
            parallelSafe: true
        }
    }
];
