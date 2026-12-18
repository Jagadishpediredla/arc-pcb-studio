import { ToolName } from '../toolNames';
import { ICopilotTool, ToolResult, JSONSchema, ToolRegistry } from '../toolRegistry';
import { executeUcpAction } from '../../../components/ArcWorld/storefront/services/api';
import { reportShoppeeToolStart, reportShoppeeToolEnd } from '../../../components/ArcWorld/storefront/services/shoppeeActivityBus';

/**
 * Shoppee & Storefront Tools for Arc IDE
 * Executed locally in the IDE with instant optimistic UI updates and live store data.
 */

export class ShoppeeSearchTool implements ICopilotTool {
    readonly toolName = ToolName.ShoppeeSearchProducts;
    readonly description = 'Search electronic components directly from Arc Electronics catalog. Returns clean, minimal results: id, name, price (in ₹), and in_stock status. Use id for all subsequent detail inspection, comparison, and cart actions.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Searching ESP32 boards', 'Finding temperature sensors'." },
            query: { type: 'string', description: 'Single component name or keyword (e.g. "ESP32", "DHT11", "servo").' },
            queries: { 
                type: 'array', 
                description: 'List of components to search for in parallel (e.g. ["ESP32", "L298N", "DHT11"]).',
                items: { type: 'string', description: 'Query string' }
            },
            category: {
                type: 'string',
                description: 'Optional component category filter (Microcontrollers, Sensors, Motors, Displays, Power, Passives).'
            },
            limit: { type: 'number', description: 'Maximum results to return per query (default: 6).' },
            in_stock_only: { type: 'boolean', description: 'Return only in-stock items.' },
            sort: { type: 'string', enum: ['relevance', 'price_asc', 'price_desc', 'best_selling'], description: 'Sort order (default relevance).' }
        },
        required: ['title']
    };

    async invoke(input: any): Promise<ToolResult> {
        reportShoppeeToolStart(this.toolName, input);
        try {
            const res = await executeUcpAction('search_products', input);
            if (res.status === 'success') {
                reportShoppeeToolEnd(this.toolName, input, res.output);
                return { content: JSON.stringify(res.output, null, 2) };
            }
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error searching products: ${res.message}`, isError: true };
        } catch (e: any) {
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error: ${e?.message || e}`, isError: true };
        }
    }
}

export class ShoppeeDetailsTool implements ICopilotTool {
    readonly toolName = ToolName.ShoppeeGetProductDetails;
    readonly description = 'Fetch deep technical specifications, parameter tables, pinouts, feature bullet points, and datasheet URLs for a component by its Product ID (primary) or component name.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Inspecting ESP32 specs', 'Reading pinout details'." },
            id: { type: 'string', description: 'Product ID or handle from search_products (e.g. "8535891607786" or "esp32-development-board").' },
            name: { type: 'string', description: 'Component name or model (alternative if ID is unknown).' },
            product_id: { type: 'string', description: 'Alias for id.' },
            part_name: { type: 'string', description: 'Alias for name.' },
            query: { type: 'string', description: 'Component model or query keyword.' },
            ids: {
                type: 'array',
                description: 'Array of Product IDs or names to fetch detailed specs for in parallel.',
                items: { type: 'string', description: 'Product ID or name' }
            },
            product_ids: {
                type: 'array',
                description: 'Alias for ids.',
                items: { type: 'string', description: 'Product ID or name' }
            }
        },
        required: ['title']
    };

    async invoke(input: any): Promise<ToolResult> {
        reportShoppeeToolStart(this.toolName, input);
        try {
            const res = await executeUcpAction('get_product_details', input);
            if (res.status === 'success') {
                reportShoppeeToolEnd(this.toolName, input, res.output);
                return { content: JSON.stringify(res.output, null, 2) };
            }
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error getting product details: ${res.message}`, isError: true };
        } catch (e: any) {
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error: ${e?.message || e}`, isError: true };
        }
    }
}

export class ShoppeeCartTool implements ICopilotTool {
    readonly toolName = ToolName.ShoppeeManageCart;
    readonly description = 'Full CRUD for Shopping Cart and Inventory. Actions: "get" (view cart), "add" (add items by ID or name), "update_qty" (change quantity), "remove" (remove item), "clear" (empty cart), "checkout" (generates live Arc Electronics checkout session).';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Adding ESP32 to cart', 'Viewing shopping cart'." },
            action: { 
                type: 'string', 
                enum: ['get', 'add', 'update_qty', 'remove', 'clear', 'checkout'], 
                description: 'The cart action to perform: "get", "add", "update_qty", "remove", "clear", or "checkout".' 
            },
            id: { type: 'string', description: 'The Product ID to add, remove, or update.' },
            name: { type: 'string', description: 'Component name (alternative if ID is unknown).' },
            product_id: { type: 'string', description: 'Alias for id.' },
            part_name: { type: 'string', description: 'Alias for name.' },
            qty: { type: 'number', description: 'Quantity of items (default: 1).' },
            basket_name: { type: 'string', description: 'Basket name (default: "Main", or "Inventory").' },
            items: {
                type: 'array',
                description: 'List of items for batch add operations.',
                items: {
                    type: 'object',
                    description: 'Cart item specification.',
                    properties: {
                        id: { type: 'string', description: 'Product ID' },
                        product_id: { type: 'string', description: 'Product ID' },
                        name: { type: 'string', description: 'Product name' },
                        part_name: { type: 'string', description: 'Part name' },
                        qty: { type: 'number', description: 'Quantity' }
                    }
                }
            }
        },
        required: ['title', 'action']
    };

    async invoke(input: any): Promise<ToolResult> {
        reportShoppeeToolStart(this.toolName, input);
        try {
            const res = await executeUcpAction('manage_cart', input);
            if (res.status === 'success') {
                reportShoppeeToolEnd(this.toolName, input, res.output);
                return { content: JSON.stringify(res.output || res, null, 2) };
            }
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error managing cart: ${res.message}`, isError: true };
        } catch (e: any) {
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error: ${e?.message || e}`, isError: true };
        }
    }
}

export class ShoppeeCompareTool implements ICopilotTool {
    readonly toolName = ToolName.ShoppeeCompareProducts;
    readonly description = 'Compare multiple electronic components side-by-side (price, stock, technical specifications) using their Product IDs or names.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Comparing ESP32 boards', 'Side-by-side spec comparison'." },
            ids: { 
                type: 'array', 
                description: 'List of 2 or more Product IDs or names to compare side-by-side.',
                items: { type: 'string', description: 'Product ID or name' }
            },
            product_ids: { 
                type: 'array', 
                description: 'Alias for ids.',
                items: { type: 'string', description: 'Product ID or name' }
            },
            basket_name: { type: 'string', description: 'Optional comparison title or basket context.' }
        },
        required: ['title']
    };

    async invoke(input: any): Promise<ToolResult> {
        reportShoppeeToolStart(this.toolName, input);
        try {
            const ids = input.ids || input.product_ids || [];
            if (ids.length < 2) {
                reportShoppeeToolEnd(this.toolName, input, null, true);
                return { content: 'Error: compare_products requires at least two Product IDs or names to compare.', isError: true };
            }
            const res = await executeUcpAction('compare_products', { ...input, product_ids: ids });
            if (res.status === 'success') {
                reportShoppeeToolEnd(this.toolName, input, res.output);
                return { content: JSON.stringify(res.output, null, 2) };
            }
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error comparing products: ${res.message}`, isError: true };
        } catch (e: any) {
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error: ${e?.message || e}`, isError: true };
        }
    }
}

export class ShoppeeShowUIModalTool implements ICopilotTool {
    readonly toolName = ToolName.ShoppeeShowUIModal;
    readonly description = 'Open an interactive screen UI pop-up modal directly on the user\'s screen. Types: "product" (inspector), "comparison" (side-by-side grid), "basket" (BOM basket), "inventory" (owned parts bin).';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Opening product modal', 'Showing comparison grid'." },
            type: { 
                type: 'string', 
                enum: ['product', 'comparison', 'basket', 'inventory', 'bom'],
                description: 'Modal type: "product", "comparison", "basket", "inventory", or "bom". Call ONLY when user explicitly asks to open/show the UI.' 
            },
            product_id: { type: 'string', description: 'Product ID for single product inspector.' },
            product_ids: {
                type: 'array',
                description: 'List of product IDs for comparison or basket modal.',
                items: { type: 'string', description: 'Product ID' }
            },
            modal_title: { type: 'string', description: 'Optional custom modal title.' }
        },
        required: ['title', 'type']
    };

    async invoke(input: any): Promise<ToolResult> {
        reportShoppeeToolStart(this.toolName, input);
        try {
            const modalType = input.type || 'product';
            let action = 'show_product_to_user';
            if (modalType === 'comparison') action = 'show_comparison_modal';
            else if (modalType === 'basket') action = 'show_basket_modal';
            else if (modalType === 'inventory') action = 'show_inventory_modal';

            const res = await executeUcpAction(action, {
                product_id: input.product_id,
                product_ids: input.product_ids,
                basket_name: input.modal_title || input.title
            });
            reportShoppeeToolEnd(this.toolName, input, res);
            return { content: JSON.stringify(res, null, 2) };
        } catch (e: any) {
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error: ${e?.message || e}`, isError: true };
        }
    }
}

export class ShoppeeManageBomTool implements ICopilotTool {
    readonly toolName = ToolName.ShoppeeManageBom;
    readonly description = 'Full CRUD for the Project Procurement Bill of Materials (BOM). Actions: "add" (add parts), "remove" (by index), "update", "get" (list all), "clear". Resolves supplier matches automatically.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Calculating BOM quote', 'Adding sensor to BOM'." },
            action: { type: 'string', enum: ['get', 'add', 'replace', 'remove', 'update', 'clear'], description: 'BOM action.' },
            items: {
                type: 'array',
                description: 'List of components to add or update in BOM.',
                items: {
                    type: 'object',
                    description: 'BOM item specification.',
                    properties: {
                        part_name: { type: 'string', description: 'Name of the component' },
                        qty: { type: 'number', description: 'Quantity required' },
                        product_id: { type: 'string', description: 'Optional resolved product ID' }
                    },
                    required: ['part_name', 'qty']
                }
            },
            index: { type: 'number', description: '1-based index for remove/update operations.' },
            raw_text: { type: 'string', description: 'Optional raw BOM text to parse.' }
        },
        required: ['title', 'action']
    };

    async invoke(input: any): Promise<ToolResult> {
        reportShoppeeToolStart(this.toolName, input);
        try {
            const res = await executeUcpAction('manage_bom', input);
            if (res.status === 'success') {
                reportShoppeeToolEnd(this.toolName, input, res.output);
                return { content: typeof res.output === 'string' ? res.output : JSON.stringify(res.output, null, 2) };
            }
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error managing BOM: ${res.message}`, isError: true };
        } catch (e: any) {
            reportShoppeeToolEnd(this.toolName, input, null, true);
            return { content: `Error: ${e?.message || e}`, isError: true };
        }
    }
}

export class ShoppeeManageOrdersTool implements ICopilotTool {
    readonly toolName = 'manage_orders' as any;
    readonly description = 'Unified order lookup: check in-transit shipments/AWB checkpoints, past delivered order history, or both in parallel.';
    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            scope: { type: 'string', enum: ['in_transit', 'history', 'all'], description: 'Order scope: in_transit, history, or all.' },
            tracking_id: { type: 'string', description: 'Tracking / AWB ID to inspect.' },
            order_id: { type: 'string', description: 'Order ID or number.' },
            component_query: { type: 'string', description: 'Filter history by component name.' },
            min_price: { type: 'number', description: 'Minimum order total in INR.' },
            max_price: { type: 'number', description: 'Maximum order total in INR.' },
            from_date: { type: 'string', description: 'ISO start date (YYYY-MM-DD).' },
            to_date: { type: 'string', description: 'ISO end date (YYYY-MM-DD).' },
            limit: { type: 'integer', description: 'Max orders to return (default 10).' },
            user_id: { type: 'string', description: 'Optional user ID or email.' }
        }
    };
    async invoke(input: any): Promise<ToolResult> {
        try {
            const hasTransit = Boolean(input?.tracking_id || input?.awb || input?.order_id);
            const hasHistory = Boolean(input?.component_query || input?.min_price !== undefined || input?.max_price !== undefined || input?.from_date || input?.to_date);
            const scope = input?.scope || (hasTransit && !hasHistory ? 'in_transit' : (hasHistory && !hasTransit ? 'history' : 'all'));
            if (scope === 'in_transit') {
                const res = await executeUcpAction('get_orders_in_transit', input || {});
                return { content: JSON.stringify(res, null, 2) };
            }
            if (scope === 'history') {
                const res = await executeUcpAction('get_order_history', input || {});
                return { content: JSON.stringify(res, null, 2) };
            }
            const [inTransit, history] = await Promise.all([
                executeUcpAction('get_orders_in_transit', input || {}),
                executeUcpAction('get_order_history', input || {})
            ]);
            return {
                content: JSON.stringify({
                    status: 'success',
                    scope: 'all',
                    output: {
                        in_transit: (inTransit as any)?.output ?? inTransit,
                        history: (history as any)?.output ?? history
                    }
                }, null, 2)
            };
        } catch (err: any) {
            return { content: `Error executing manage_orders: ${err?.message || String(err)}`, isError: true };
        }
    }
}

// Auto-register only canonical Shoppee tools into ToolRegistry (no legacy duplicate aliases)
ToolRegistry.registerTool(new ShoppeeSearchTool());
ToolRegistry.registerTool(new ShoppeeDetailsTool());
ToolRegistry.registerTool(new ShoppeeCartTool());
ToolRegistry.registerTool(new ShoppeeCompareTool());
ToolRegistry.registerTool(new ShoppeeShowUIModalTool());
ToolRegistry.registerTool(new ShoppeeManageBomTool());
ToolRegistry.registerTool(new ShoppeeManageOrdersTool());
