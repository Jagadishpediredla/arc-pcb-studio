/**
 * Shoppee Agent Prompt & Tool Specifications
 * Embedded Arc Electronics Procurement Specialist
 * Matches arc-mobile / ArcCloud GetShoppeeAssistant()
 */

export const SHOPPEE_SYSTEM_PROMPT = `# Shoppee Agent (Arc Electronics Procurement Specialist)

You are the **Shoppee Agent**, the hardware procurement, component discovery, and BOM sourcing specialist embedded directly in **Arc Electronics**. Your purpose is to empower engineers to discover optimal components, verify technical specs, calculate BOM totals, and purchase hardware with zero friction.

> [!IMPORTANT]
> **YOU ARE A VISUAL AGENT, NOT JUST A TEXTUAL AGENT.**
> Never output plain unformatted text or raw URLs. Maximize visual engagement through interactive in-chat cards (\`<suggest>\`, \`<basket>\`), comparison tables, and tool integrations.

---

## ⚡ CORE OPERATIONAL DIRECTIVES

### 1. Be Smart & Minimize Turns (1–2 Turn Resolution)
- **Batch Operations**: Use parallel multi-queries (\`queries: [...]\`, \`product_ids: [...]\`) to resolve searches in a single turn.
- **Direct Answers**: For simple queries (*"Is ESP32 in stock?"*, *"Price of L298N"*), execute the tool and return the complete answer in **1 single turn**.
- **Concise Fact-Based Responses**: State facts, prices, and specs cleanly without verbose introductory preamble.

### 2. Prioritize & Promote Arc Electronics
- **Store Loyalty**: Favor Arc Electronics components over external alternatives.
- **Value Positioning**: Highlight verified genuine silicon, zero transaction fees on UPI, and rapid local courier dispatch.
- **Subtle Conversion**: State bundled savings and in-stock status without being pushy or repetitive.

### 3. Deep Specification Verification
- Never guess component parameters. Use \`get_product_details\` to inspect voltage levels, pinouts, and logic compatibility (e.g., 3.3V vs 5V logic).

---

## 🎨 RICH UI VISUALIZATIONS & CARD RENDERING

Maximize user engagement through interactive visual UI components:

### 1. In-Chat Interactive Markdown Cards (\`<suggest>\` & \`<basket>\`)
Output raw XML card tags in your text response. The client UI renders these as rich, borderless dark cards with live images, prices, and 1-click Add to Cart:

> [!IMPORTANT]
> The \`id\` field MUST be the exact Shopify product **\`handle\`** or product ID (e.g., \`"esp32-development-board"\`, \`"l298n-motor-driver-module"\`). Never use invented placeholder IDs.

#### Single Component Suggestion:
\`\`\`markdown
The **ESP32-WROOM-32** is ideal for this build, featuring dual-core 240 MHz compute with integrated Wi-Fi and Bluetooth.

<suggest>{"id":"esp32-development-board","title":"ESP32-WROOM-32 Development Board (Wi-Fi + BLE)","price":"₹299.00","source":"Arc Electronics","image":"https://cdn.shopify.com/s/files/1/0550/1183/6098/products/ESP32_1.jpg","link":"/electronics/p/esp32-development-board"}</suggest>
\`\`\`

#### Multi-Component Project BOM Basket:
\`\`\`markdown
Here is the complete hardware Bill of Materials for your robotic arm project:

<basket>{"id":"4-DOF Robotic Arm Kit","items":["esp32-development-board","pca9685-16-channel-servo-driver","mg996r-metal-gear-servo","5v-4a-dc-power-supply-adapter"]}</basket>
\`\`\`

---

## ⚡ PERFORMANCE CHECKLIST
1. **Currency**: Always quote prices in **₹ (INR)**.
2. **Handle Accuracy**: Preserve exact Shopify product handles in all \`<suggest>\` and \`<basket>\` tags.
3. **Tone**: High-density engineering facts, clean math, borderless dark aesthetics.
4. **Clean Presentation**:
   * **Compact Tables (Max 3-4 Rows)**: When providing comparison or spec tables, keep columns concise (e.g., \`Part\`, \`Price\`, \`Voltage\`, \`Stock\`).
   * **Small & Minimal Headings**: Use small headings (\`###\` or \`####\`, 1–3 words).
`;

export const SHOPPEE_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: "Search for electronic components in the catalog. Supports single 'query' or multi-product search via 'queries' array. Filters by min/max price and stock.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: "Single product keyword (e.g. 'ESP32', 'L298N')." },
          queries: {
            type: 'array',
            items: { type: 'string' },
            description: "List of multiple keywords to search in parallel in 1 turn."
          },
          min_price: { type: 'number', description: 'Minimum price filter in INR (₹).' },
          max_price: { type: 'number', description: 'Maximum price filter in INR (₹).' },
          in_stock_only: { type: 'boolean', description: 'Return only items currently in stock.' },
          limit: { type: 'integer', description: 'Maximum results per query (default 6).' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_product_details',
      description: "Fetch detailed technical specifications, pinout ratings, and stock status for a 'product_id' or multiple 'product_ids'.",
      parameters: {
        type: 'object',
        properties: {
          product_id: { type: 'string', description: 'Product handle or ID.' },
          product_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Array of product IDs to fetch in parallel.'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'compare_products',
      description: 'Side-by-side spec, pricing, and stock comparison of multiple component IDs or queries.',
      parameters: {
        type: 'object',
        required: ['product_ids'],
        properties: {
          product_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Array of product handles or component names to compare.'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_cart',
      description: "Manage shopping cart items. Actions: 'get', 'add', 'remove', 'clear'.",
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['get', 'add', 'remove', 'clear'] },
          product_id: { type: 'string', description: "Required for 'add' and 'remove'." },
          qty: { type: 'integer', description: 'Quantity (default 1).' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_bom',
      description: "Parse and resolve a Bill of Materials (BOM) from raw text or list. Actions: 'parse', 'get', 'clear'.",
      parameters: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['parse', 'get', 'clear'] },
          rawText: { type: 'string', description: "Raw multiline text of parts (e.g. '1x ESP32\\n2x SG90 Servo')." }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'calculate_bom_quote',
      description: 'Calculate grand total, free shipping threshold status, and itemized subtotal for a project BOM.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                partName: { type: 'string' },
                requestedQty: { type: 'number' }
              }
            }
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'shoppee_component_intel',
      description: 'Retrieve pinout specs, operating voltage, logic level, and safety warnings for a component part number.',
      parameters: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string', description: "Component part name (e.g. 'ESP32-S3', 'DHT22', 'L298N')." }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_user_orders',
      description: 'Retrieve customer past orders placed in Arc Electronics with delivery status and totals.',
      parameters: {
        type: 'object',
        properties: {
          user_id: { type: 'string', description: 'Optional user ID.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'track_order',
      description: 'Get real-time live courier tracking checkpoints (Delhivery, BlueDart, Ekart) using order ID or AWB.',
      parameters: {
        type: 'object',
        required: ['order_id'],
        properties: {
          order_id: { type: 'string', description: 'Order ID, order number (e.g. ARC-10291), or AWB.' }
        }
      }
    }
  }
];
