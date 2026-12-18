import { StoredToolDefinition } from '../../toolDirectoryService';

export const AUTHENTIC_HARDWARE_DEBUG_TOOLS: StoredToolDefinition[] = [
    {
        name: 'set_debug_strategy',
        namespace: 'mcp:hardware_debug',
        description: "Locks in debugging strategy based on user hardware setup: 'basic' (Serial prints) or 'pro' (Hardware Silicon Trace / probe-rs / SWD).",
        parameters: {
            type: 'object',
            required: ['strategy'],
            properties: {
                strategy: { type: 'string', enum: ['basic', 'pro'], description: "Strategy: 'basic' or 'pro'." },
                architecture: { type: 'string', description: "Target MCU: 'avr', 'esp32', 'stm32', 'rp2040', 'arm'." },
                rationale: { type: 'string', description: "Technical justification for selected strategy." }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_start',
        namespace: 'mcp:hardware_debug',
        description: 'Initialize a live JTAG/SWD silicon debugging session via probe-rs.',
        parameters: {
            type: 'object',
            properties: {
                fqbn: { type: 'string', description: 'Fully Qualified Board Name (e.g. "STMicroelectronics:stm32:Nucleo_64").' },
                elf_path: { type: 'string', description: 'Path to compiled firmware ELF binary with DWARF symbols.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_stop',
        namespace: 'mcp:hardware_debug',
        description: 'Terminate active JTAG/SWD silicon debugging session and release hardware probe.',
        parameters: {
            type: 'object',
            properties: {}
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_command',
        namespace: 'mcp:hardware_debug',
        description: 'Send execution control command to target MCU via probe-rs (continue, step_over, step_into, pause, stop).',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['continue', 'step_over', 'step_into', 'pause', 'stop'], description: 'Execution control action.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_set_breakpoints',
        namespace: 'mcp:hardware_debug',
        description: 'Configure hardware silicon breakpoints in flash/SRAM via probe-rs FPB (Flash Patch and Breakpoint unit).',
        parameters: {
            type: 'object',
            properties: {
                breakpoints: {
                    type: 'array',
                    items: {
                        type: 'object',
                        required: ['file', 'line'],
                        properties: {
                            file: { type: 'string', description: 'Source file path.' },
                            line: { type: 'integer', description: 'Source line number.' },
                            active: { type: 'boolean', description: 'Enable/disable state (default true).' }
                        }
                    },
                    description: 'Array of breakpoint specifications.'
                },
                file_path: { type: 'string', description: 'Source file path.' },
                lines: { type: 'array', items: { type: 'integer' }, description: 'Line numbers to set breakpoints on.' },
                enabled: { type: 'boolean', description: 'Enable/disable state (default true).' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_profile',
        namespace: 'mcp:hardware_debug',
        description: 'Detect attached debug probe (ST-Link, J-Link, CMSIS-DAP), verify SWD connection, and determine chip class.',
        parameters: {
            type: 'object',
            properties: {
                fqbn: { type: 'string', description: 'Fully Qualified Board Name.' },
                target: { type: 'string', description: 'Target MCU architecture alias.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_trace',
        namespace: 'mcp:hardware_debug',
        description: 'Set silicon breakpoint, run target to it, and extract local variables, core registers, and call stack unwinds without touching flash.',
        parameters: {
            type: 'object',
            required: ['file', 'line'],
            properties: {
                file: { type: 'string', description: 'Source file path.' },
                line: { type: 'integer', description: 'Line number to break on.' },
                fqbn: { type: 'string', description: 'Fully Qualified Board Name.' },
                elf_path: { type: 'string', description: 'Compiled firmware ELF binary.' },
                timeout_ms: { type: 'number', description: 'Timeout in ms (default 10000).' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_snapshot',
        namespace: 'mcp:hardware_debug',
        description: 'Take a snapshot of memory-mapped peripheral registers, clock gates, and GPIO pins via chip SVD.',
        parameters: {
            type: 'object',
            required: ['peripheral'],
            properties: {
                peripheral: { type: 'string', description: 'Peripheral block name (e.g. "GPIOA", "USART1", "TIM2").' },
                peripherals: { type: 'array', items: { type: 'string' }, description: 'Array of peripheral names.' },
                fqbn: { type: 'string', description: 'Fully Qualified Board Name.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'debug_crash',
        namespace: 'mcp:hardware_debug',
        description: 'Dissect ARM Cortex-M HardFault CFSR/HFSR/MMAR/BFAR registers or ESP32 Guru Meditation panic backtraces from live probe or offline dump.',
        parameters: {
            type: 'object',
            properties: {
                dump: { type: 'string', description: 'Raw crash log text or register dump for offline decoding.' },
                fqbn: { type: 'string', description: 'Target board FQBN for live probe capture.' },
                elf_path: { type: 'string', description: 'Target ELF path for live symbol resolution.' },
                timeout_ms: { type: 'number', description: 'Timeout in ms for live reset catch.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'read_mcu_registers',
        namespace: 'mcp:hardware_debug',
        description: 'Read raw ARM Cortex / RISC-V core registers (PC, SP, LR, R0-R12, xPSR, CFSR, HFSR) when halted.',
        parameters: {
            type: 'object',
            properties: {
                registers: { type: 'array', items: { type: 'string' }, description: 'Register names to read.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    },
    {
        name: 'trace_signals',
        namespace: 'mcp:hardware_debug',
        description: 'Capture live digital logic analyzer wave samples on specified GPIO pins.',
        parameters: {
            type: 'object',
            required: ['pins'],
            properties: {
                pins: { type: 'array', items: { type: 'string' }, description: 'GPIO pins to monitor.' }
            }
        },
        category: 'HARDWARE_DEBUG'
    }
];

export const AUTHENTIC_SHOPPEE_TOOLS: StoredToolDefinition[] = [
    {
        name: 'search_products',
        namespace: 'sub_agent:shoppee',
        description: "Search for electronic components across verified vendors. Supports single 'query' or batch 'queries' array for BOM sourcing in 1 turn.",
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Single component name or part number.' },
                queries: { type: 'array', items: { type: 'string' }, description: 'List of components to search in parallel in 1 turn.' },
                vendor: { type: 'string', description: 'Filter by vendor.' },
                category: { type: 'string', description: 'Filter by category.' },
                min_price: { type: 'number', description: 'Min price in INR.' },
                max_price: { type: 'number', description: 'Max price in INR.' },
                in_stock_only: { type: 'boolean', description: 'In-stock filter.' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'get_product_details',
        namespace: 'sub_agent:shoppee',
        description: "Fetch deep technical specs, parameter tables, datasheet links, and inventory for single 'product_id' or multiple 'product_ids'.",
        parameters: {
            type: 'object',
            properties: {
                product_id: { type: 'string', description: 'Product ID.' },
                product_ids: { type: 'array', items: { type: 'string' }, description: 'Multiple product IDs.' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'show_ui_modal',
        namespace: 'sub_agent:shoppee',
        description: "Pops open an interactive UI view in Arc Electronics: 'product', 'comparison', 'basket', 'inventory', 'bom', 'favorites'.",
        parameters: {
            type: 'object',
            properties: {
                type: { type: 'string', enum: ['product', 'comparison', 'basket', 'inventory', 'bom', 'favorites'] },
                modalType: { type: 'string', enum: ['product', 'comparison', 'basket', 'inventory', 'bom', 'favorites'] },
                id: { type: 'string' },
                ids: { type: 'array', items: { type: 'string' } },
                product_id: { type: 'string' },
                product_ids: { type: 'array', items: { type: 'string' } },
                title: { type: 'string' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'shoppee_component_intel',
        namespace: 'sub_agent:shoppee',
        description: 'Analyze component part number to retrieve datasheet PDF links, manufacturer info, and KiCad 3D footprint availability.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: {
                query: { type: 'string', description: 'Part number.' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'compare_products',
        namespace: 'sub_agent:shoppee',
        description: 'Perform a side-by-side comparison of multiple products (price, vendor, stock, technical specs).',
        parameters: {
            type: 'object',
            properties: {
                ids: { type: 'array', items: { type: 'string' } },
                product_ids: { type: 'array', items: { type: 'string' } },
                basket_name: { type: 'string' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'manage_inventory',
        namespace: 'sub_agent:shoppee',
        description: "CRUD for user's owned parts inventory bin: 'get', 'add', 'remove', 'clear'.",
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['get', 'add', 'remove', 'clear'] }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'manage_cart',
        namespace: 'sub_agent:shoppee',
        description: "CRUD for Shopping Cart: 'add', 'remove', 'clear', 'get', 'update_qty', 'checkout'.",
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['add', 'remove', 'clear', 'get', 'update_qty', 'checkout'] },
                product_id: { type: 'string' },
                qty: { type: 'integer' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'manage_bom',
        namespace: 'sub_agent:shoppee',
        description: "CRUD for the Procurement Bill of Materials (BOM): add, replace, remove, update, get, clear.",
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['add', 'replace', 'remove', 'update', 'get', 'clear'] },
                items: { type: 'array', items: { type: 'object' } },
                index: { type: 'integer' },
                raw_text: { type: 'string' },
                source_file: { type: 'string' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'run_script',
        namespace: 'sub_agent:shoppee',
        description: 'Execute a script in 1 turn to chain multiple tool calls programmatically via the arc object.',
        parameters: {
            type: 'object',
            required: ['script'],
            properties: {
                script: { type: 'string' }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'manage_web',
        namespace: 'sub_agent:shoppee',
        description: 'Web search and scrape utility for component sourcing.',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['search', 'fetch_url', 'read_url', 'download_pdf'] },
                query: { type: 'string' }, url: { type: 'string' }, savePath: { type: 'string' },
                maxResults: { type: 'integer', minimum: 1, maximum: 10 },
                maxLength: { type: 'integer', minimum: 100, maximum: 50000 }
            }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'get_user_orders',
        namespace: 'sub_agent:shoppee',
        description: 'Retrieve all past orders placed by the user in Arc Electronics.',
        parameters: {
            type: 'object',
            properties: { user_id: { type: 'string' } }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'get_ordered_items',
        namespace: 'sub_agent:shoppee',
        description: 'Query all electronic components previously ordered by the user.',
        parameters: {
            type: 'object',
            properties: { query: { type: 'string' }, order_id: { type: 'string' } }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'track_order',
        namespace: 'sub_agent:shoppee',
        description: 'Get live courier checkpoints (Delhivery, BlueDart, Ekart) for any customer order.',
        parameters: {
            type: 'object',
            required: ['order_id'],
            properties: { order_id: { type: 'string' } }
        },
        category: 'SHOPPEE'
    },
    // Test compatibility aliases
    {
        name: 'search_components',
        namespace: 'sub_agent:shoppee',
        description: 'Search electronic components catalog across verified vendors with real-time stock and prices.',
        parameters: {
            type: 'object',
            required: ['query'],
            properties: { query: { type: 'string' } }
        },
        category: 'SHOPPEE'
    },
    {
        name: 'get_bom_quote',
        namespace: 'sub_agent:shoppee',
        description: 'Analyze a bill of materials (BOM), match package/footprints, and quote line items.',
        parameters: {
            type: 'object',
            required: ['bom_text'],
            properties: { bom_text: { type: 'string' } }
        },
        category: 'SHOPPEE'
    }
];

