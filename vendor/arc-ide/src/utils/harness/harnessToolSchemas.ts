import { ToolRegistry } from '../../services/tools/toolRegistry';
import '../../services/tools/definitions';
import { ARC_AGENT_CORE_TOOLS as INVENTORY_ARC_CORE_TOOLS } from '../../services/tools/toolInventory';
import type { HarnessToolInfo, HarnessToolsResult } from './harnessTypes';

export const ARC_AGENT_CORE_TOOLS = INVENTORY_ARC_CORE_TOOLS;

export const EXTRA_CORE_TOOL_SCHEMAS: Record<string, { description: string; parameters: any }> = {
    memx_tool: {
        description: "MEMX Knowledge Capsule Engine: High-performance vector RAG for datasheets, documentation, and transcripts. Use action 'query' to search a single specific .memx capsule by path with exact technical terms (hex addresses, pin names, timing limits, Table numbers), or 'ingest' to convert a document/YouTube URL into a .memx vector capsule.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Querying datasheet capsule'." },
                action: { type: 'string', enum: ['query', 'ingest', 'info'], description: "Action to execute: 'query', 'ingest', or 'info'." },
                capsule_path: { type: 'string', description: "Path or filename of the target .memx file (automatically resolves in ~/.arc/memex/). Required for 'query' and 'info'." },
                query: { type: 'string', description: "Natural language query using exact technical terms (e.g. 'BME280 I2C address 0x76 0x77 SDO pin', 'SPI max clock frequency Table 34'). Exact terms yield highest relevance." },
                source: { type: 'string', description: "File path (.pdf, .docx, .doc, .md, .txt) or YouTube video URL. Required for 'ingest'." },
                limit: { type: 'number', description: "Maximum chunks to retrieve (default: 5, range: 1–20)." },
                min_score: { type: 'number', description: "Minimum cosine similarity score threshold (default: 0.20)." }
            },
            required: ['title', 'action']
        }
    },
    remember_fact: {
        description: "Store a new semantic fact, pinout decision, hardware address, or configuration in long-term project memory across sessions. Recall stored facts anytime with search_memories.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "A short, descriptive title for the memory (e.g. 'BME280 I2C Address Decision')." },
                content: { type: 'string', description: "The detailed content of the memory (e.g. 'SDO is tied to GND for address 0x76 on GPIO8/9')." },
                tags: { type: 'array', items: { type: 'string' }, description: "Optional tags for categorization (e.g. ['i2c', 'pinout', 'sensor'])." }
            },
            required: ['title', 'content']
        }
    },
    memory_list: {
        description: "List files and directories inside the project's local memory store (.adk/memory/), including rollout_summaries/, archives/ (uncompressed compacted chats), and extensions/ad_hoc/notes/.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word action label, e.g. 'Listing project memories'." },
                path: { type: 'string', description: "Optional relative path inside project memory (e.g. 'rollout_summaries', 'archives'). Omit for root." },
                cursor: { type: 'string', description: "Optional pagination cursor returned by a previous call." },
                max_results: { type: 'integer', description: "Maximum entries to return (default: 50, max: 200)." }
            },
            required: ['title']
        }
    },
    memory_search: {
        description: "Search project memory files (rollout_summaries/, uncompressed compaction archives/, ad-hoc notes, raw_memories.md) using fast native substring/window matching. Prefer targeted queries over reading entire files.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word action label, e.g. 'Searching project archives'." },
                queries: { type: 'array', items: { type: 'string' }, description: "One or more search terms or identifiers to match." },
                query: { type: 'string', description: "Single search query shorthand (alternative to queries array)." },
                match_mode: { type: 'string', enum: ['any', 'all_on_same_line', 'all_within_lines'], description: "Match strategy across queries (default: 'any')." },
                line_count: { type: 'integer', description: "Window size in lines when match_mode is 'all_within_lines' (default: 5)." },
                path: { type: 'string', description: "Optional relative subdirectory or file filter (e.g. 'archives', 'rollout_summaries')." },
                context_lines: { type: 'integer', description: "Surrounding context lines to include around each match (default: 2, max: 10)." },
                case_sensitive: { type: 'boolean', description: "Case-sensitive matching (default: false)." },
                normalized: { type: 'boolean', description: "Ignore punctuation/separators during matching (default: false)." },
                cursor: { type: 'string', description: "Optional pagination cursor." },
                max_results: { type: 'integer', description: "Max matches to return (default: 20, max: 100)." }
            },
            required: ['title']
        }
    },
    memory_read: {
        description: "Read a 1-indexed line range from a project memory file (rollout summary, ad-hoc note, or uncompressed compaction archive) for token-efficient progressive disclosure.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word action label, e.g. 'Reading archived span'." },
                path: { type: 'string', description: "Relative path inside project memory (e.g. 'rollout_summaries/abc-auth.md' or 'archives/sess1/chunk_001.md')." },
                line_offset: { type: 'integer', description: "1-indexed starting line number (default: 1)." },
                max_lines: { type: 'integer', description: "Maximum number of lines to return (default: 120)." }
            },
            required: ['title', 'path']
        }
    },
    search_memories: {
        description: "Search exclusively through the project's persistent semantic memories, stored hardware decisions, and saved facts.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching memories'." },
                query: { type: 'string', description: "The search query to match against stored project facts and decisions." },
                top_k: { type: 'number', description: "Number of results to retrieve (default: 5)." }
            },
            required: ['title', 'query']
        }
    },
    search_products: {
        description: "Search electronic components from the Arc Electronics catalog. Returns clean minimal output: id, name, price (in ₹), and in_stock status. Product ID is the single source of truth for all subsequent details and cart actions.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching ESP32 modules'." },
                query: { type: 'string', description: "Use for single product search keyword (e.g. 'ESP32', 'DHT11', 'servo')." },
                queries: { type: 'array', items: { type: 'string' }, description: "Use for multi-product parallel search in 1 turn." },
                in_stock_only: { type: 'boolean', description: 'Return only in-stock items.' },
                limit: { type: 'number', description: 'Max results to return (default: 6).' }
            },
            required: ['title']
        }
    },
    get_product_details: {
        description: "Fetch deep technical specifications, parameter tables, pinouts, feature bullet points, and datasheet URLs for a component by its Product ID (primary) or component name.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Fetching ESP32 specs'." },
                id: { type: 'string', description: "The Product ID from search_products (e.g. '8535891607786' or 'esp32-development-board')." },
                name: { type: 'string', description: "Component name (alternative if ID is unknown)." },
                product_id: { type: 'string', description: "Alias for id." },
                ids: { type: 'array', items: { type: 'string' }, description: "Array of Product IDs or names for batch lookup." }
            },
            required: ['title']
        }
    },
    compare_products: {
        description: "Generate a side-by-side comparison matrix and specs comparison for 2 or more products using their Product IDs or names.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Comparing ESP32 and ESP8266'." },
                ids: { type: 'array', items: { type: 'string' }, description: "List of Product IDs or names to compare." },
                product_ids: { type: 'array', items: { type: 'string' }, description: "Alias for ids." },
                basket_name: { type: 'string', description: "Optional title or basket name for comparison." }
            },
            required: ['title']
        }
    },
    manage_cart: {
        description: "Manage shopping cart / inventory. Actions: 'get', 'add', 'update_qty', 'remove', 'clear', 'checkout'. Supports Product ID or name. Checkout generates a live Arc Electronics checkout session.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Adding ESP32 to cart'." },
                action: { type: 'string', enum: ['add', 'remove', 'get', 'clear', 'update_qty', 'checkout'], description: "Cart action" },
                id: { type: 'string', description: "Target Product ID for 'add', 'remove', or 'update_qty'" },
                name: { type: 'string', description: "Component name (alternative if ID is unknown)" },
                product_id: { type: 'string', description: "Alias for id" },
                part_name: { type: 'string', description: "Alias for name" },
                qty: { type: 'number', description: "Quantity of components (default: 1)" },
                basket_name: { type: 'string', description: "Target basket name (default: 'Main', or 'Inventory')" }
            },
            required: ['title', 'action']
        }
    },
    get_orders_in_transit: {
        description: "Find active customer shipments in transit ('in the middle'). Returns carrier (Delhivery, BlueDart), tracking ID/AWB, current hub location, last milestone checkpoint, tracking URL, and item breakdown. Also accepts a specific 'tracking_id' to directly track checkpoints and live status.",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Checking active shipments', 'Tracking shipment by AWB'." },
                tracking_id: { type: 'string', description: "Optional specific AWB tracking number to inspect checkpoints for" },
                order_id: { type: 'string', description: "Optional specific order ID" },
                user_id: { type: 'string', description: "Optional user ID" }
            },
            required: ['title']
        }
    },
    get_order_history: {
        description: "Retrieve past completed and delivered order history (completely separate from in-transit orders). Supports finding previously ordered older items, delivered date lookup, component name search ('component_query'), price-based filters ('min_price', 'max_price'), and date range ('from_date', 'to_date').",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Querying past orders', 'Finding resistor purchase date'." },
                component_query: { type: 'string', description: "Filter orders by component name or ID (e.g. 'ESP32', 'resistor', 'OLED')" },
                min_price: { type: 'number', description: "Minimum order value in ₹" },
                max_price: { type: 'number', description: "Maximum order value in ₹" },
                from_date: { type: 'string', description: "ISO date filter (start date)" },
                to_date: { type: 'string', description: "ISO date filter (end date)" },
                limit: { type: 'number', description: "Number of orders to return (default: 10)" },
                user_id: { type: 'string', description: "Optional user ID" }
            },
            required: ['title']
        }
    },
    manage_subagents: {
        description: "Orchestrate specialist or background sub-agents (SHOPPEE, PICO, OFFICE).",
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: '2-5 word action label.' },
                action: { type: 'string', enum: ['call', 'spawn', 'status', 'list', 'cancel', 'await', 'search_tools', 'borrow_tool'], description: "Orchestration action." },
                specialist: { type: 'string', enum: ['SHOPPEE', 'PICO', 'OFFICE'], description: "Target specialist (for call/spawn)." },
                message: { type: 'string', description: "Instructions for the specialist." },
                intent: { type: 'string', description: "Optional intent tag (TASK, QUERY, BOM)." },
                job_id: { type: 'string', description: "Job ID (for status/cancel/await)." },
                query: { type: 'string', description: "Search query (for search_tools)." },
                tool_name: { type: 'string', description: "Tool name (for borrow_tool)." }
            },
            required: ['title', 'action']
        }
    },
    tool_search: {
        description: 'Search and inspect parameter schemas for specialized sub-agent tools and connected MCP tools. Use this whenever a task requires capabilities outside your core tools (e.g., silicon debugging, circuit DRC, component procurement, GitHub, or browser automation). Returns the exact JSON parameter schema and invocation format so you can call the tool immediately in your next step.',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching tool catalog', 'Finding MCP tool schema'." },
                query: { type: 'string', description: 'Search keywords matching tool name, description, or parameter fields (e.g. "github pull request", "read registers", "bom price").' },
                namespace: { type: 'string', description: 'Optional filter by tool set or MCP server name (e.g. "arc-debug", "shoppee", "pico", "office", "knowledge").' },
                limit: { type: 'number', description: 'Maximum number of tools to return (default: 8, max: 20).' }
            },
            required: ['title', 'query']
        }
    },
    external_tool_run: {
        description: 'Execute an external tool from connected MCP servers or sub-agent suites (e.g., arc-browser, arc-debug, shoppee, pico, office, media, knowledge).',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Executing browser status', 'Searching Shoppee products'." },
                tool_name: { type: 'string', description: 'Name of the external tool to execute (e.g. "status", "execute", "search_products", "debug_probe")' },
                server_name: { type: 'string', description: 'Optional MCP server or sub-agent suite name (e.g. "arc-browser", "arc-debug", "shoppee", "pico", "office", "arc-ui-navigation")' },
                arguments: { type: 'object', description: 'JSON arguments for the tool' }
            },
            required: ['title', 'tool_name', 'arguments']
        }
    },
    manage_web: {
        description: 'Search public sources or extract readable pages through Arc Cloud. Uses basic search/extraction with structured results.',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: '2-5 word action label.' },
                action: { type: 'string', enum: ['search', 'fetch', 'fetch_url', 'read_url'], description: 'Web action.' },
                url: { type: 'string', description: 'Target URL (for fetch).' },
                query: { type: 'string', description: 'Search query (for search).' },
                maxResults: { type: 'integer', minimum: 1, maximum: 10, description: 'Search results (default 5).' },
                maxLength: { type: 'integer', minimum: 100, maximum: 50000, description: 'Content character limit (default 20000).' }
            },
            required: ['title', 'action']
        }
    },
    datasheet_hunter: {
        description: 'Locate, download, and extract electrical specifications from component datasheets. Supports automatic vectorization into searchable MEMX capsules.',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching ESP32 datasheet', 'Downloading pinout diagram'." },
                query: { type: 'string', description: 'Part number or IC model (e.g. ESP32-S3, STM32F103, DRV8833)' },
                component_name: { type: 'string', description: 'Component brand or category' },
                convert_to_memx: { type: 'boolean', description: 'When true, automatically converts downloaded datasheet PDF into a searchable MEMX vector capsule' }
            },
            required: ['title', 'query']
        }
    },
    call_specialist_agent: {
        description: 'Delegate a domain-specific subtask to a specialist agent (Shoppee, Pico, Office).',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Delegating to Pico specialist', 'Querying Shoppee agent'." },
                agent_id: { type: 'string', enum: ['SHOPPEE', 'PICO', 'OFFICE'], description: 'Target specialist agent' },
                prompt: { type: 'string', description: 'Task prompt and instructions for the specialist agent' }
            },
            required: ['title', 'agent_id', 'prompt']
        }
    },
    load_to_editor: {
        description: 'Open a target source file into the active Monaco code editor tab.',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Opening file in editor'." },
                path: { type: 'string', description: 'Relative or absolute file path to open in editor' },
                line: { type: 'number', description: 'Optional line number to focus' }
            },
            required: ['title', 'path']
        }
    }
};

/**
 * Extracts all currently active tools passed to the inference agent.
 */
export function getActiveToolsInfo(allTools: boolean = false): HarnessToolsResult {
    try {
        const toolsMap = ToolRegistry.getTools();
        const toolsList: HarnessToolInfo[] = [];
        const toolNames: string[] = [];

        for (const name of ARC_AGENT_CORE_TOOLS) {
            const registeredTool = toolsMap.get(name as any);
            if (registeredTool) {
                toolNames.push(name);
                toolsList.push({
                    name,
                    description: registeredTool.description || '',
                    parameters: registeredTool.inputSchema || {},
                });
            } else if (EXTRA_CORE_TOOL_SCHEMAS[name]) {
                toolNames.push(name);
                toolsList.push({
                    name,
                    description: EXTRA_CORE_TOOL_SCHEMAS[name].description,
                    parameters: EXTRA_CORE_TOOL_SCHEMAS[name].parameters,
                });
            }
        }

        if (allTools) {
            for (const [name, tool] of toolsMap.entries()) {
                if (!toolNames.includes(name)) {
                    toolNames.push(name);
                    toolsList.push({
                        name,
                        description: tool.description || '',
                        parameters: tool.inputSchema || {},
                    });
                }
            }
        }

        const activeMode = (typeof localStorage !== 'undefined'
            ? localStorage.getItem('arc-agent-mode') || localStorage.getItem('arc-pillar-mode')
            : null) || 'CODING';

        return {
            status: 'success',
            total_tools: toolsList.length,
            active_mode: activeMode,
            tool_names: toolNames,
            tools: toolsList,
            timestamp: Date.now()
        };
    } catch (err: any) {
        return {
            status: 'error',
            total_tools: 0,
            active_mode: 'UNKNOWN',
            tool_names: [],
            tools: [],
            timestamp: Date.now(),
            error: err?.message || String(err)
        };
    }
}
