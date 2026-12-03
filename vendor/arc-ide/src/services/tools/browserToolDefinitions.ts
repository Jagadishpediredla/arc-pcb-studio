/**
 * browserToolDefinitions.ts — Official JSON Schema Catalog for `arc-browser` MCP Server (12 Core Tools)
 *
 * Ensures every OpenCode Browse / Arc Browser MCP tool has an accurate, non-colliding
 * JSON Schema supporting BOTH `target: "embedded"` (IDE WebView2 CDP :9422) AND
 * `target: "external"` (OpenCode Browse extension + relay :19988).
 */

import type { StoredToolDefinition } from './toolDirectoryService';

export const AUTHENTIC_BROWSER_TOOLS: StoredToolDefinition[] = [
  {
    name: 'execute',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description:
      'Executes Playwright/JavaScript automation (`page`, `snapshot()`, `ref()`, `browse.*`), direct URL navigation, or structured multi-step `actions` in the embedded Arc Browser (`target: "embedded"`, default) or external Chrome/Edge/Brave (`target: "external"`).',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description:
            'Playwright/JavaScript snippet (`page.goto`, `page.waitForSelector`, `page.fill`, `page.click`, `snapshot()`, `ref("e1").click()`, etc.).',
        },
        script: {
          type: 'string',
          description: 'Alias for `code`.',
        },
        url: {
          type: 'string',
          description: 'Direct http/https URL to navigate to before running code/actions.',
        },
        actions: {
          type: 'array',
          description:
            'Structured sequential browser actions (executed across navigations in 1 turn): `{ type: "goto"|"wait"|"waitForSelector"|"click"|"fill"|"type"|"press"|"select"|"hover"|"scroll"|"snapshot"|"extract", url?, selector?, ref?, value?, key?, ms?, dx?, dy?, script? }`.',
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: [
                  'goto',
                  'wait',
                  'waitForTimeout',
                  'waitForSelector',
                  'click',
                  'fill',
                  'type',
                  'press',
                  'select',
                  'hover',
                  'scroll',
                  'snapshot',
                  'extract',
                ],
              },
              url: { type: 'string' },
              selector: { type: 'string' },
              ref: { type: 'string' },
              value: { type: ['string', 'boolean'] },
              key: { type: 'string' },
              ms: { type: 'number' },
              timeoutMs: { type: 'number' },
              dx: { type: 'number' },
              dy: { type: 'number' },
              script: { type: 'string' },
            },
          },
        },
        wait_for: {
          type: ['string', 'object'],
          description: 'Optional selector string or `{ selector?, text?, url?, timeoutMs? }` to wait for after navigation.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
          description: 'Target browser plane: "embedded" (IDE tab, default) or "external" (desktop Chrome/Edge/Brave).',
        },
        tab: {
          type: ['string', 'integer'],
          description: 'Optional tab handle (`tabId` for embedded, numeric/chosen `tab` id for external).',
        },
        session: {
          type: 'string',
          description: 'Alias for `tab` / external browser session identifier.',
        },
        target_url: {
          type: 'string',
          description: 'Optional target URL filter for external session.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Overall execution timeout in milliseconds.',
        },
      },
    },
  },
  {
    name: 'status',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description:
      'Inspects the active browser plane: returns current URL, title, headings, selector-rich interactive elements with `ref` IDs (embedded), or relay + connected browser extension setup/pairing status (external).',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
          description: 'Browser target ("embedded" default or "external").',
        },
        tab: {
          type: ['string', 'integer'],
          description: 'Optional tab ID to inspect.',
        },
        setup: {
          type: 'boolean',
          description: 'When true (or target external), includes OpenCode Browse CLI/extension setup & pairing detection.',
        },
        autoSetup: {
          type: 'boolean',
          description: 'When true with external target, ensures relay warmup & non-interactive `browse install --no-open --no-wait` verification.',
        },
      },
    },
  },
  {
    name: 'session_new',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Creates and activates a new browser tab/session at a validated HTTP/HTTPS URL.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Initial HTTP/HTTPS URL to open (default: https://www.google.com).',
        },
        id: {
          type: 'string',
          description: 'Optional custom slug/tab ID for external named sessions (e.g. "work-mail").',
        },
        browser: {
          type: 'string',
          description: 'Optional connected external browser ID/name from `status`.',
        },
        allowedOrigins: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional allowed origins/domains boundary for the new tab.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
          description: 'Browser target ("embedded" default or "external").',
        },
      },
    },
  },
  {
    name: 'session_allowlist',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Configures the domain allowlist for the active embedded or external browser automation session.',
    parameters: {
      type: 'object',
      properties: {
        domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowed domain hostnames or origin patterns (e.g. ["example.com", "*.docs.rs"]).',
        },
        allowedOrigins: {
          type: 'array',
          items: { type: 'string' },
          description: 'Alias for `domains`.',
        },
        domain: {
          type: 'string',
          description: 'Single domain hostname to allow.',
        },
        tabId: {
          type: ['string', 'integer'],
          description: 'Optional tab ID scope.',
        },
        session_id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'session_list',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Lists open browser tabs or sessions with IDs for `session_use` and `session_delete`.',
    parameters: {
      type: 'object',
      properties: {
        group: {
          type: 'string',
          description: 'Optional external tab group filter.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'session_use',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Switches the active browser session or tab to the specified `tabId` / `session_id` / `id`.',
    parameters: {
      type: 'object',
      properties: {
        tabId: {
          type: ['string', 'integer'],
          description: 'Target tab ID to activate.',
        },
        session_id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        tab: {
          type: ['string', 'integer'],
          description: 'Alias for tabId.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'session_reset',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Resets the active browser automation session tracking and allowlists.',
    parameters: {
      type: 'object',
      properties: {
        closeTabs: {
          type: 'boolean',
          description: 'When true, also closes automation tabs created in this session.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'session_delete',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Closes and deletes a browser tab/session by `tabId`, `session_id`, `id`, or `tab`.',
    parameters: {
      type: 'object',
      properties: {
        tabId: {
          type: ['string', 'integer'],
          description: 'Tab ID to close.',
        },
        session_id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        tab: {
          type: ['string', 'integer'],
          description: 'Alias for tabId.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'session_adopt',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Adopts an existing open browser tab into the active automation session.',
    parameters: {
      type: 'object',
      properties: {
        tabId: {
          type: ['string', 'integer'],
          description: 'Tab ID to adopt (defaults to currently open/active tab).',
        },
        session_id: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        targetId: {
          type: 'string',
          description: 'Alias for tabId.',
        },
        id: {
          type: ['string', 'integer'],
          description: 'Alias for tabId.',
        },
        url: {
          type: 'string',
          description: 'Optional URL substring to match an open tab to adopt.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'network',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Inspects resource timing on the embedded page or starts/checks/stops CDP network capture on an external tab.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'status', 'stop', 'cancel'],
          description: 'Network capture operation (defaults to "status").',
        },
        tabId: {
          type: ['string', 'integer'],
          description: 'Optional tab ID.',
        },
        tab: {
          type: ['string', 'integer'],
          description: 'Alias for tabId.',
        },
        urlFilter: {
          type: 'string',
          description: 'External start: capture only URLs containing this text.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'recording',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Starts, checks, stops, or cancels external Chrome CDP screencast recording. Requires target external.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'stop', 'status', 'cancel'],
          description: 'Recording control action (defaults to "status").',
        },
        tabId: {
          type: ['string', 'integer'],
          description: 'External tab ID to record.',
        },
        tab: {
          type: ['string', 'integer'],
          description: 'Alias for tabId.',
        },
        path: {
          type: 'string',
          description: 'Start: output path (.mkv, .webm, or .mp4).',
        },
        frameRate: {
          type: 'integer',
          description: 'Start: frames per second (default 30).',
        },
        quality: {
          type: 'integer',
          description: 'Start: JPEG quality (default 90).',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
  {
    name: 'tabs_cleanup',
    namespace: 'mcp:arc-browser',
    category: 'BROWSER',
    description: 'Cleans up idle or orphaned browser automation tabs.',
    parameters: {
      type: 'object',
      properties: {
        idleMinutes: {
          type: 'number',
          minimum: 0,
          description: 'Close automation tabs idle at least this many minutes (default: 30).',
        },
        group: {
          type: 'string',
          description: 'Optional external group label to clean up.',
        },
        tabs: {
          type: 'array',
          items: { type: ['string', 'integer'] },
          description: 'Optional explicit tab IDs to close.',
        },
        target: {
          type: 'string',
          enum: ['embedded', 'external'],
        },
      },
    },
  },
];
