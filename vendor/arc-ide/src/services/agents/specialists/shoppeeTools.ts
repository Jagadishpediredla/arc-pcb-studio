/**
 * ShoppeeAgent Tool Definitions — 9 Lean, Zero-Duplicate Procurement Tools
 * Pure TypeScript, zero Node/Electron dependencies (arc-ide + arc-mobile).
 */

import type { ToolDefinition } from '../types';

export const SHOPPEE_TOOLS: ToolDefinition[] = [
    {
        name: 'search_products',
        description: 'Search the Arc Electronics catalog. Pass queries[] to search multiple parts in parallel in 1 turn.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Single part query (e.g. "ESP32-S3", "SG90 servo").' },
                queries: { type: 'array', items: { type: 'string' }, description: 'Parallel multi-part search list.' },
                in_stock_only: { type: 'boolean', description: 'Only return in-stock items.' },
                sort: { type: 'string', enum: ['relevance', 'price_asc', 'price_desc', 'best_selling'], description: 'Sort order (default relevance).' },
                limit: { type: 'integer', description: 'Max results per query (default 10).' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: true }
    },
    {
        name: 'get_product_details',
        description: 'Fetch deep technical specs, pinout, voltage/current ratings, datasheet URL, and alternatives. Pass ids[] for batch lookup.',
        parameters: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'Single product ID, handle, or exact title.' },
                ids: { type: 'array', items: { type: 'string' }, description: 'Batch list of product IDs, handles, or titles.' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: true }
    },
    {
        name: 'compare_products',
        description: 'Build a side-by-side price/spec comparison matrix for 2+ products without shifting the user UI.',
        parameters: {
            type: 'object',
            required: ['ids'],
            properties: {
                ids: { type: 'array', items: { type: 'string' }, description: '2+ product IDs, handles, or names to compare.' },
                basket_name: { type: 'string', description: 'Optional basket label.' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: true }
    },
    {
        name: 'manage_cart',
        description: 'Full CRUD + checkout for Shopping Cart (basket_name="Main") and Owned Inventory Bin (basket_name="Inventory"). Supports bulk items[].',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['add', 'get', 'update_qty', 'remove', 'clear', 'checkout'], description: 'Cart or inventory operation. Note: "checkout" generates a non-purchasing handoff link (/electronics/cart) and does NOT place an order or clear the cart.' },
                id: { type: 'string', description: 'Product ID or handle.' },
                name: { type: 'string', description: 'Product title fallback when ID is unknown.' },
                qty: { type: 'integer', description: 'Quantity (default 1; <=0 removes on update_qty).' },
                basket_name: { type: 'string', description: '"Main" (shopping cart, default) or "Inventory" (owned parts).' },
                items: {
                    type: 'array',
                    description: 'Bulk items for add/update_qty/remove.',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            name: { type: 'string' },
                            qty: { type: 'integer' }
                        }
                    }
                }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: true, parallelSafe: false }
    },
    {
        name: 'manage_bom',
        description: 'Manage the active Project BOM (add/get/update/remove/clear) with live catalog pricing and stock matching.',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['add', 'get', 'update', 'remove', 'clear', 'replace'], description: 'BOM operation. Use replace when restructuring or normalizing the full manifest.' },
                items: {
                    type: 'array',
                    description: 'Parts to add or update.',
                    items: {
                        type: 'object',
                        properties: {
                            name: { type: 'string' },
                            qty: { type: 'integer' },
                            notes: { type: 'string' }
                        }
                    }
                },
                index: { type: 'integer', description: '1-based item index (from manage_bom get) for update/remove.' },
                qty: { type: 'integer', description: 'Direct quantity override for action="update" with index (no items[] restatement needed; <=0 removes line).' },
                notes: { type: 'string', description: 'Optional note update for action="update" with index.' },
                raw_text: { type: 'string', description: 'Optional raw BOM text lines to parse and price.' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: true, parallelSafe: false }
    },
    {
        name: 'show_ui_modal',
        description: 'Open an in-IDE storefront view or modal ONLY when the user explicitly asks to open/show/view a product, comparison, cart basket, inventory, or BOM on screen. Never call unsolicited.',
        parameters: {
            type: 'object',
            required: ['type'],
            properties: {
                type: { type: 'string', enum: ['product', 'comparison', 'basket', 'inventory', 'bom'], description: 'Modal or Profile view type.' },
                id: { type: 'string', description: 'Product ID or handle (for type="product").' },
                ids: { type: 'array', items: { type: 'string' }, description: 'Product IDs/handles (for comparison/basket).' },
                title: { type: 'string', description: 'Optional modal title.' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: false }
    },
    {
        name: 'manage_orders',
        description: 'Unified order lookup: check in-transit shipments/AWB checkpoints, past delivered order history, or both in 1 call.',
        parameters: {
            type: 'object',
            properties: {
                scope: { type: 'string', enum: ['in_transit', 'history', 'all'], description: '"in_transit" for active shipments, "history" for delivered orders, "all" (default) for both in parallel.' },
                tracking_id: { type: 'string', description: 'Optional courier AWB number to track live checkpoints.' },
                order_id: { type: 'string', description: 'Optional specific order ID.' },
                component_query: { type: 'string', description: 'Filter past orders containing this component name/ID.' },
                min_price: { type: 'number', description: 'Min order total in ₹ (history).' },
                max_price: { type: 'number', description: 'Max order total in ₹ (history).' },
                from_date: { type: 'string', description: 'ISO start date YYYY-MM-DD (history).' },
                to_date: { type: 'string', description: 'ISO end date YYYY-MM-DD (history).' },
                limit: { type: 'integer', description: 'Max history orders to return (default 10).' },
                user_id: { type: 'string', description: 'Optional user ID or email.' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: true }
    },
    {
        name: 'web_research',
        description: 'Grounded technical research and live documentation fetch: datasheets, pinouts, electrical ratings, errata, circuit topologies, or URL markdown extraction.',
        parameters: {
            type: 'object',
            required: ['action'],
            properties: {
                action: { type: 'string', enum: ['search', 'fetch'], description: '"search" for grounded technical search; "fetch" to extract clean Markdown from a URL.' },
                query: { type: 'string', description: 'Detailed technical search query (required when action="search").' },
                url: { type: 'string', description: 'Target HTTP(S) URL (required when action="fetch").' },
                maxLength: { type: 'integer', description: 'Max extracted chars for fetch (default 25000).' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: true }
    },
    {
        name: 'run_script',
        description: 'Run an in-process JavaScript or Python script chaining arc.* tools at 0ms local latency (e.g. search -> filter -> compare -> add to cart/BOM in 1 turn).',
        parameters: {
            type: 'object',
            required: ['script'],
            properties: {
                script: { type: 'string', description: 'JS (default) or Python script calling arc.<tool_name>(args).' },
                language: { type: 'string', enum: ['javascript', 'python'], description: 'Runtime language (default "javascript").' },
                timeout_seconds: { type: 'number', description: 'Timeout in seconds (default 60).' }
            }
        },
        metadata: { category: 'SHOPPEE', mutating: false, parallelSafe: false }
    }
];
