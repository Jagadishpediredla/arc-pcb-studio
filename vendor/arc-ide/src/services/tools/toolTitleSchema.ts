export const TOOL_TITLE_PROPERTY = {
    type: 'string',
    description: 'Required 3-4 word present-tense action label shown to the user while this tool runs (e.g. "Reading serial monitor", "Compiling ESP32 firmware").'
} as const;

export const TOOL_TITLE_EXCLUDED_TOOLS = new Set<string>([
    'voice_response',
    'voice_output',
    'speak_voice',
]);

export function applyTitleToJsonSchema(
    schema: Record<string, any> | undefined | null,
    options: { toolName?: string; requireTitle?: boolean } = {}
): Record<string, any> | undefined | null {
    if (!schema || typeof schema !== 'object' || schema.type !== 'object') {
        return schema;
    }
    const toolName = (options.toolName || '').trim().toLowerCase();
    if (TOOL_TITLE_EXCLUDED_TOOLS.has(toolName)) {
        return schema;
    }

    const cloned = JSON.parse(JSON.stringify(schema));
    if (!cloned.properties || typeof cloned.properties !== 'object') {
        cloned.properties = {};
    }
    if (!cloned.properties.title) {
        cloned.properties.title = { ...TOOL_TITLE_PROPERTY };
    } else if (!cloned.properties.title.description) {
        cloned.properties.title = {
            ...cloned.properties.title,
            description: TOOL_TITLE_PROPERTY.description,
        };
    }

    const requireTitle = options.requireTitle !== false;
    if (requireTitle) {
        if (!Array.isArray(cloned.required)) {
            cloned.required = ['title'];
        } else if (!cloned.required.includes('title')) {
            cloned.required = ['title', ...cloned.required];
        }
    }
    return cloned;
}

export function withToolTitleSchema<T extends Record<string, any>>(
    tool: T,
    options: { requireTitle?: boolean } = {}
): T {
    if (!tool || typeof tool !== 'object') return tool;
    const toolName = String(tool.name || tool.toolName || '').trim();
    const schemaKey = tool.parameters ? 'parameters' : tool.inputSchema ? 'inputSchema' : null;
    if (!schemaKey) return tool;

    const nextSchema = applyTitleToJsonSchema(tool[schemaKey], {
        toolName,
        requireTitle: options.requireTitle,
    });
    if (nextSchema === tool[schemaKey]) return tool;
    const proto = Object.getPrototypeOf(tool);
    if (proto && proto !== Object.prototype) {
        return Object.assign(Object.create(proto), tool, {
            [schemaKey]: nextSchema,
        });
    }
    return {
        ...tool,
        [schemaKey]: nextSchema,
    };
}

export function withRequiredToolTitleParameters<T extends Record<string, any>>(
    tools: readonly T[],
    options: { requireTitle?: boolean } = {}
): T[] {
    return tools.map((tool) => withToolTitleSchema(tool, options));
}

export function extractActiveToolTitle(
    args?: Record<string, any>,
    fallbackTitle?: string
): string {
    if (args && typeof args === 'object') {
        const raw = args.title || args.toolAction || args.toolSummary || args.description;
        if (typeof raw === 'string' && raw.trim()) {
            return raw.replace(/\s+/g, ' ').trim();
        }
    }
    if (typeof fallbackTitle === 'string' && fallbackTitle.trim()) {
        return fallbackTitle.replace(/\s+/g, ' ').trim();
    }
    return '';
}
