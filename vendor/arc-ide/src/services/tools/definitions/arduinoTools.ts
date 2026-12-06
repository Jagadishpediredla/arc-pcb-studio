/**
 * Arduino & Hardware Tools — Universal Agent Tool Definitions
 * 
 * Strict Architecture:
 * - Unifies Copilot ToolRegistry invocations with executeTool in tool_executor.ts.
 * - Provides rich JSONSchema definitions, descriptive enums, and complete parameter typing.
 * - Full support for non-blocking asynchronous background execution:
 *   - wait_ms_before_async: if task completes in time, returns synchronously; otherwise pivots to background task.
 *   - is_background: immediately dispatches task in background and returns task ticket with task_id.
 *   - Reactive wake-up notification injected on finish.
 */

import { ToolName } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { executeTool } from '../../tool_executor';

// =============================================================================
// 1. ARDUINO SKETCH MANAGEMENT (Compile, Upload, Verify, Clean, Export)
// =============================================================================
export class ManageArduinoSketchTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ManageArduinoSketch;
    readonly description = 'Compile, upload, verify, clean, or export an Arduino sketch (.ino). Requires "path".';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            action: { type: 'string', enum: ['compile', 'upload', 'verify', 'clean', 'export_bin'], description: 'Sketch action.' },
            path: { type: 'string', description: 'Target .ino file or sketch folder path.' },
            board: { type: 'string', description: 'Target FQBN (e.g. esp32:esp32:esp32).' },
            port: { type: 'string', description: 'Serial port for upload (e.g. COM9).' },
            output_dir: { type: 'string', description: 'Output directory for binaries.' },
            is_background: { type: 'boolean', description: 'Run asynchronously and return task ticket.' },
            clean_build: { type: 'boolean', description: 'Rebuild without cached objects.' },
            verbose: { type: 'boolean', description: 'Verbose build/upload output.' }
        },
        required: ['title', 'action', 'path']
    };

    async invoke(input: any, _signal?: AbortSignal): Promise<ToolResult> {
        try {
            const res = await executeTool('manage_arduino_sketch', input);
            const isErr = typeof res === 'string' && (res.startsWith('Error') || res.includes('"status":"failed"'));
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 2. BOARD MANAGEMENT (List, Catalog, Search, 1-Click 3rd-Party Install, URLs, Details)
// =============================================================================
export class ManageArduinoBoardTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ManageArduinoBoard;
    readonly description = 'List, search, inspect, install Arduino boards/cores, or get/set Arduino Tools board configuration options (e.g. CDCOnBoot=cdc, USBMode, UploadMode, PartitionScheme) with live UI sync.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            action: {
                type: 'string',
                enum: [
                    'list',
                    'board_info',
                    'get_config',
                    'set_config',
                    'reset_config',
                    'select_board',
                    'search',
                    'list_catalog',
                    'install_core',
                    'uninstall_core',
                    'list_cores',
                    'list_urls',
                    'add_url',
                    'remove_url',
                    'update_index',
                    'upgrade_cores',
                    'details'
                ],
                description: 'Board, core, or Arduino Tools config action.'
            },
            query: { type: 'string', description: 'Core ID, alias (e.g. "stm32", "esp32", "rp2040", "teensy"), or search query.' },
            core: { type: 'string', description: 'Target core ID (e.g. "STMicroelectronics:stm32" or "esp32:esp32").' },
            fqbn: { type: 'string', description: 'Board FQBN (e.g. "esp32:esp32:esp32s3"). Defaults to active selected board for get_config/set_config/reset_config/details.' },
            options: { type: 'object', description: '[set_config] Key-value map of Arduino Tools board options (e.g. {"CDCOnBoot":"cdc","UploadMode":"cdc"}).' },
            option: { type: 'string', description: '[set_config] Single option key (alternative to options map, e.g. "CDCOnBoot").' },
            value: { type: 'string', description: '[set_config] Single option value (used with option, e.g. "cdc").' },
            programmer: { type: 'string', description: '[set_config] Optional programmer ID.' },
            version: { type: 'string', description: 'Optional specific core version for install_core.' },
            index_url: { type: 'string', description: 'Optional custom package_*_index.json URL for install_core / add_url / remove_url.' },
            url: { type: 'string', description: 'Board Manager JSON URL for add_url / remove_url.' },
            port: { type: 'string', description: 'Optional serial port filter for board_info.' }
        },
        required: ['title', 'action']
    };

    async invoke(input: any, _signal?: AbortSignal): Promise<ToolResult> {
        try {
            const res = await executeTool('manage_arduino_board', input);
            const isErr = typeof res === 'string' && (res.startsWith('Error') || res.includes('"status": "failed"') || res.includes('"status":"failed"'));
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 3. LIBRARY MANAGEMENT (Install, Uninstall, Upgrade, Index Sync, ZIP, Git, Search, Info)
// =============================================================================
export class ManageArduinoLibraryTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ManageArduinoLibrary;
    readonly description = 'Install (registry, ZIP, or Git URL), upgrade, sync index, search, verify, list, inspect, or uninstall Arduino libraries.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            action: {
                type: 'string',
                enum: ['install', 'search', 'verify', 'list', 'info', 'uninstall', 'upgrade', 'update_index', 'install_zip', 'install_git'],
                description: 'Library action.'
            },
            query: { type: 'string', description: 'Library name or search query.' },
            version: { type: 'string', description: 'Optional version for install (e.g. "6.21.3").' },
            zip_path: { type: 'string', description: 'Path to local .zip library for install_zip.' },
            git_url: { type: 'string', description: 'HTTPS Git repository URL for install_git.' }
        },
        required: ['title', 'action']
    };

    async invoke(input: any): Promise<ToolResult> {
        try {
            const res = await executeTool('manage_arduino_library', input);
            const isErr = typeof res === 'string' && (res.startsWith('Error') || res.includes('"status": "failed"') || res.includes('"status":"failed"'));
            return { content: res, isError: isErr };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 4. SERIAL MONITOR & EXTENDED LOGGING TOOL
// =============================================================================
export class ManageSerialTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ManageSerial;

    readonly description = 'Read/write UART serial ports, log continuous streams to file, or manage background serial tasks.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            action: {
                type: 'string',
                enum: ['read', 'write', 'write_read', 'start_logging', 'stop_logging', 'list', 'status', 'kill', 'list_tasks'],
                description: 'Serial action.'
            },
            port: { type: 'string', description: 'Serial port (auto-detected if omitted).' },
            baud: { type: 'integer', description: 'Baud rate (auto-detected if omitted).' },
            data: { type: 'string', description: '[write, write_read] Text/command to send.' },
            duration_ms: { type: 'integer', description: '[read, write_read] Capture ms (100-600000, default 5000).' },
            stop_pattern: { type: 'string', description: '[read, write_read] Stop early when substring appears.' },
            is_background: { type: 'boolean', description: 'Run capture asynchronously and return task_id.' },
            task_id: { type: 'string', description: '[status, kill] Background serial task ID.' },
            file: { type: 'string', description: 'Optional log file path.' }
        },
        required: ['title', 'action']
    };

    async invoke(input: any, _signal?: AbortSignal): Promise<ToolResult> {
        try {
            const res = await executeTool('manage_serial', {
                ...input,
                duration_ms: input.duration_ms ?? input.timeout_ms
            });
            const isError = typeof res === 'string' && res.startsWith('Error');
            return { content: res, isError };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// 5. ARDUINO CLI — RAW COMMAND PASSTHROUGH
// =============================================================================
export class ArduinoCLITool implements ICopilotTool<{}> {
    readonly toolName = ToolName.ArduinoCli;
    readonly description = 'Run raw arduino-cli subcommands not covered by manage_arduino_* tools.';

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: '2-5 word action label.' },
            command: { type: 'string', description: 'arduino-cli subcommand and flags (omit "arduino-cli").' },
            is_background: { type: 'boolean', description: 'Run asynchronously and return task ticket.' }
        },
        required: ['title', 'command']
    };

    async invoke(input: any, _signal?: AbortSignal): Promise<ToolResult> {
        try {
            const res = await executeTool('arduino_cli', input);
            const isError = typeof res === 'string' && (res.startsWith('Error') || res.includes('arduino-cli exited with code'));
            return { content: res, isError };
        } catch (e: any) {
            return { content: `Error: ${e.message}`, isError: true };
        }
    }
}

// =============================================================================
// REGISTER ALL TOOLS
// =============================================================================
ToolRegistry.registerTool(new ManageArduinoSketchTool());
ToolRegistry.registerTool(new ManageArduinoLibraryTool());
ToolRegistry.registerTool(new ManageArduinoBoardTool());
ToolRegistry.registerTool(new ManageSerialTool());
ToolRegistry.registerTool(new ArduinoCLITool());
