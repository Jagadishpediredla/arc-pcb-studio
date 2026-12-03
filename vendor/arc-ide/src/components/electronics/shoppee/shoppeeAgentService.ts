import { ShoppeeWebTools, ShoppeeToolResult, BomItem } from './shoppeeWebTools';
import { NormalizedProduct } from '../../../services/ecommerce';
import { SHOPPEE_SYSTEM_PROMPT, SHOPPEE_TOOL_SCHEMAS } from './shoppeePrompt';
import { serverConfig } from '../../../services/serverConfig';

export interface AgentLogStep {
  id: string;
  tool: string;
  title: string;
  status: 'running' | 'complete' | 'failed';
  timestamp: string;
  details?: any;
}

export interface AgentMessage {
  id: string;
  sender: 'user' | 'shoppee';
  text: string;
  timestamp: string;
  products?: NormalizedProduct[];
  comparisonMatrix?: any[];
  bomQuote?: any;
  actionPills?: { label: string; action: () => void }[];
}

// ── PROVIDER REGISTRY & FALLBACK CONFIGURATION ──
interface InferenceEndpoint {
  name: string;
  url: string;
  apiKey: string;
  model: string;
  headers?: Record<string, string>;
  timeoutMs: number;
}

const getInferenceEndpoints = (): InferenceEndpoint[] => [
  // Arc Cloud Engine Server (Dynamic Single Source of Truth)
  {
    name: 'Arc Cloud Engine',
    url: `${serverConfig.getActiveBaseUrl()}/v1/chat/completions`,
    apiKey: 'local',
    model: 'shoppee-specialist',
    timeoutMs: 15000
  }
];

export async function extractProductsFromText(text: string): Promise<NormalizedProduct[]> {
  try {
    // 1. Check for XML <suggest>...</suggest> tags first
    const suggestRegex = /<suggest>([\s\S]*?)<\/suggest>/gi;
    let match: RegExpExecArray | null;
    const ids: string[] = [];
    while ((match = suggestRegex.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(match[1]);
        if (parsed.id) ids.push(parsed.id);
      } catch {}
    }

    if (ids.length > 0) {
      const fetched: NormalizedProduct[] = [];
      for (const id of ids.slice(0, 4)) {
        const r = await ShoppeeWebTools.getProductDetails({ productId: id });
        if (r.status === 'success' && r.data?.product) {
          fetched.push(r.data.product);
        }
      }
      if (fetched.length > 0) return fetched;
    }

    // 2. Keyword fallback match
    const keywordMatches = text.match(/\b(ESP32(?:-S3|-C3|-CAM|-WROOM|-WROVER)?|RP2040|Raspberry Pi Pico|Arduino (?:Uno|Nano|Mega)|L298N|DRV8833|BME280|DHT11|DHT22|OLED 0\.96|SG90|MG995|MPU6050|NRF24L01|SIM800L|HC-SR04|STM32(?:F103)?)\b/gi);
    if (!keywordMatches || keywordMatches.length === 0) return [];

    const uniqueParts = Array.from(new Set(keywordMatches.map(m => m.trim()))).slice(0, 4);
    const fetched: NormalizedProduct[] = [];

    for (const part of uniqueParts) {
      const res = await ShoppeeWebTools.searchProducts({ query: part, limit: 1 });
      const found = res.data?.results?.[part]?.[0];
      if (found) {
        fetched.push(found);
      }
    }
    return fetched;
  } catch {
    return [];
  }
}

export class ShoppeeAgentService {
  /**
   * Primary entry point for Shoppee agent turns.
   * Runs an autonomous multi-turn tool calling orchestration loop.
   */
  public static async executeAgentTurn(params: {
    prompt: string;
    model?: string;
    cart: any[];
    onUpdateCart: (nextCart: any[]) => void;
    onLogStep: (step: AgentLogStep) => void;
    onStreamChunk?: (accumulatedText: string) => void;
    onSelectProduct?: (product: NormalizedProduct) => void;
    onOpenCartModal?: () => void;
    userId?: string;
    sessionId?: string;
  }): Promise<AgentMessage> {
    const {
      prompt,
      cart,
      onUpdateCart,
      onLogStep,
      onStreamChunk,
      onSelectProduct,
      onOpenCartModal,
    } = params;

    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const msgId = `msg_${Date.now()}`;
    const userId = params.userId || localStorage.getItem('arc_active_uid') || 'web_shopper';

    // Try live LLM inference with tool calling across available providers
    for (const endpoint of getInferenceEndpoints()) {
      if (!endpoint.apiKey) continue;
      try {
        const result = await this.runToolCallingLoop({
          endpoint,
          prompt,
          cart,
          onUpdateCart,
          onLogStep,
          onStreamChunk,
          onSelectProduct,
          onOpenCartModal,
          userId,
          msgId,
          timestamp
        });

        if (result && result.text && result.text.trim().length > 0) {
          return result;
        }
      } catch (err: any) {
        console.warn(`[ShoppeeService] ${endpoint.name} failed:`, err?.message || err);
      }
    }

    // High-fidelity local fallback if all providers are unreachable
    return await this.executeLocalFallbackTurn({
      prompt,
      cart,
      onUpdateCart,
      onLogStep,
      onSelectProduct,
      onOpenCartModal,
      userId,
      msgId,
      timestamp
    });
  }

  /**
   * Multi-turn autonomous tool calling loop
   */
  private static async runToolCallingLoop(params: {
    endpoint: InferenceEndpoint;
    prompt: string;
    cart: any[];
    onUpdateCart: (nextCart: any[]) => void;
    onLogStep: (step: AgentLogStep) => void;
    onStreamChunk?: (accumulatedText: string) => void;
    onSelectProduct?: (product: NormalizedProduct) => void;
    onOpenCartModal?: () => void;
    userId: string;
    msgId: string;
    timestamp: string;
  }): Promise<AgentMessage | null> {
    const {
      endpoint,
      prompt,
      cart,
      onUpdateCart,
      onLogStep,
      onStreamChunk,
      onSelectProduct,
      onOpenCartModal,
      userId,
      msgId,
      timestamp
    } = params;

    const messages: any[] = [
      { role: 'system', content: SHOPPEE_SYSTEM_PROMPT },
      { role: 'user', content: prompt }
    ];

    let lastToolProducts: NormalizedProduct[] = [];
    let bomQuoteData: any = null;
    let comparisonData: any = null;
    let turnCount = 0;
    const maxTurns = 5;

    while (turnCount < maxTurns) {
      turnCount++;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), endpoint.timeoutMs);

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(endpoint.apiKey !== 'local' ? { 'Authorization': `Bearer ${endpoint.apiKey}` } : {}),
        ...(endpoint.headers || {})
      };

      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: endpoint.model,
          messages,
          tools: SHOPPEE_TOOL_SCHEMAS,
          tool_choice: 'auto',
          temperature: 0.3
        }),
        signal: controller.signal
      });

      clearTimeout(timeout);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from ${endpoint.name}`);
      }

      const data = await response.json();
      const choice = data.choices?.[0];
      const assistantMessage = choice?.message;

      if (!assistantMessage) {
        throw new Error('Empty message in response');
      }

      messages.push(assistantMessage);

      // Check if the model wants to call tools
      if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
        for (const toolCall of assistantMessage.tool_calls) {
          const fnName = toolCall.function?.name || '';
          let args: any = {};
          try {
            args = JSON.parse(toolCall.function?.arguments || '{}');
          } catch {}

          const invocationId = toolCall.id || `call_${Date.now()}`;
          const cleanTitle = fnName.replace(/_/g, ' ');

          onLogStep({
            id: invocationId,
            tool: fnName,
            title: `Running ${cleanTitle}...`,
            status: 'running',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          });

          // Execute tool on web client
          const toolResult = await ShoppeeWebTools.executeTool(fnName, args, {
            cart,
            onUpdateCart,
            onOpenCartModal,
            onSelectProduct,
            userId
          });

          // Collect structured items for UI cards
          if (toolResult.status === 'success' && toolResult.data) {
            if (toolResult.data.products && Array.isArray(toolResult.data.products)) {
              lastToolProducts = [...lastToolProducts, ...toolResult.data.products];
            } else if (toolResult.data.product) {
              lastToolProducts = [...lastToolProducts, toolResult.data.product];
            } else if (toolResult.data.results) {
              const flat = Object.values(toolResult.data.results).flat() as NormalizedProduct[];
              if (flat.length > 0) lastToolProducts = [...lastToolProducts, ...flat];
            }

            if (fnName === 'calculate_bom_quote' || toolResult.toolName === 'calculate_bom_quote') {
              bomQuoteData = toolResult.data;
            }
            if (fnName === 'compare_products' || toolResult.toolName === 'compare_products') {
              comparisonData = toolResult.data?.matrix;
            }
          }

          onLogStep({
            id: invocationId,
            tool: fnName,
            title: `Completed ${cleanTitle}`,
            status: toolResult.status === 'success' ? 'complete' : 'failed',
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            details: toolResult.data
          });

          // Feed tool execution outcome back into conversation
          messages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: JSON.stringify(toolResult.data || { status: toolResult.status, message: toolResult.message })
          });
        }

        // Loop continues to let model process tool outputs
        continue;
      }

      // Final textual response received
      const finalContent = (assistantMessage.content || '').trim();
      if (onStreamChunk) onStreamChunk(finalContent);

      let finalProducts = lastToolProducts;
      if (finalProducts.length === 0) {
        finalProducts = await extractProductsFromText(finalContent);
      }

      return {
        id: msgId,
        sender: 'shoppee',
        text: finalContent,
        timestamp,
        products: finalProducts.length > 0 ? finalProducts.slice(0, 6) : undefined,
        bomQuote: bomQuoteData,
        comparisonMatrix: comparisonData
      };
    }

    return null;
  }

  /**
   * Resilient local tool execution engine if all remote LLMs fail or network is offline
   */
  private static async executeLocalFallbackTurn(params: {
    prompt: string;
    cart: any[];
    onUpdateCart: (nextCart: any[]) => void;
    onLogStep: (step: AgentLogStep) => void;
    onSelectProduct?: (p: NormalizedProduct) => void;
    onOpenCartModal?: () => void;
    userId: string;
    msgId: string;
    timestamp: string;
  }): Promise<AgentMessage> {
    const { prompt, onUpdateCart, onLogStep, onSelectProduct, onOpenCartModal, userId, msgId, timestamp } = params;
    let { cart } = params;
    const lower = prompt.toLowerCase();

    const log = (id: string, tool: string, title: string, status: 'running' | 'complete' | 'failed', details?: any) => {
      onLogStep({
        id,
        tool,
        title,
        status,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        details
      });
    };

    // 1. Cart Management
    if (lower.includes('cart') || lower.includes('checkout') || lower.startsWith('/cart')) {
      if (lower.includes('clear') || lower.includes('empty')) {
        log('step_cart_clear', 'manage_cart', 'Clearing hardware cart...', 'running');
        ShoppeeWebTools.manageCart('clear', cart, onUpdateCart);
        log('step_cart_clear', 'manage_cart', 'Hardware cart cleared', 'complete');
        return {
          id: msgId,
          sender: 'shoppee',
          text: '🛒 **Hardware Cart Cleared**.\nAll components have been removed from your active basket.',
          timestamp
        };
      }

      log('step_cart_get', 'manage_cart', 'Inspecting cart contents & calculating subtotal...', 'running');
      const res = ShoppeeWebTools.manageCart('get', cart, onUpdateCart);
      log('step_cart_get', 'manage_cart', `Retrieved ${res.data.totalItems} cart items`, 'complete');

      if (cart.length === 0) {
        return {
          id: msgId,
          sender: 'shoppee',
          text: '🛒 **Your hardware cart is currently empty**.\n\nYou can ask me to search for microcontrollers, sensors, or add parts to your cart (e.g. *"Search ESP32-S3 and add to cart"*).',
          timestamp
        };
      }

      const total = cart.reduce((acc, it) => acc + (it.numericPrice * it.qty), 0);
      const shipping = total >= 499 ? 0 : 49;
      const grandTotal = total + shipping;
      const cartLines = cart.map(it => `• **${it.qty}x** ${it.title} — **${it.price}**`).join('\n');

      return {
        id: msgId,
        sender: 'shoppee',
        text: `🛒 **Active Hardware Cart (${cart.length} items)**:\n\n${cartLines}\n\n---\n**Parts Subtotal**: ₹${total.toFixed(2)}\n**Estimated Shipping**: ₹${shipping.toFixed(2)} ${shipping === 0 ? '*(🎉 Free Shipping Unlocked!)*' : ''}\n**Grand Total**: **₹${grandTotal.toFixed(2)}**\n\nWould you like to proceed to checkout?`,
        timestamp
      };
    }

    // 2. Comparison Audit
    if (lower.includes('compare') || lower.startsWith('/compare') || lower.includes('vs')) {
      log('step_compare', 'compare_products', 'Fetching component parameters for side-by-side audit...', 'running');
      let queries = ['esp32', 'pico'];
      if (lower.includes('arduino') && lower.includes('esp32')) queries = ['arduino uno', 'esp32'];
      else if (lower.includes('rp2040') || lower.includes('pico')) queries = ['esp32-s3', 'raspberry pi pico'];
      else if (lower.includes('sensor')) queries = ['dht11', 'dht22'];

      const compRes = await ShoppeeWebTools.compareProducts(queries);
      log('step_compare', 'compare_products', `Compared ${compRes.data?.count || 2} components successfully`, 'complete');

      const p1 = compRes.data?.products?.[0];
      const p2 = compRes.data?.products?.[1];

      let cardXml = '';
      if (p1) {
        cardXml += `\n\n<suggest>{"id":"${p1.id}","title":"${p1.title}","price":"${p1.price}","source":"Arc Electronics","image":"${p1.image}","link":"/electronics/p/${p1.id}"}</suggest>`;
      }
      if (p2) {
        cardXml += `\n\n<suggest>{"id":"${p2.id}","title":"${p2.title}","price":"${p2.price}","source":"Arc Electronics","image":"${p2.image}","link":"/electronics/p/${p2.id}"}</suggest>`;
      }

      return {
        id: msgId,
        sender: 'shoppee',
        text: `⚖️ **Component Comparison Audit**:\n\nHere is a side-by-side spec and price overview for **${queries.join(' vs ')}** from Arc Electronics:${cardXml}`,
        timestamp,
        products: compRes.data?.products || [],
        comparisonMatrix: compRes.data?.matrix
      };
    }

    // 3. BOM Manifest
    if (lower.includes('bom') || lower.startsWith('/bom') || lower.includes('manifest') || lower.includes('project parts') || lower.includes('bill of materials')) {
      log('step_bom_parse', 'manage_bom', 'Parsing hardware Bill of Materials & resolving SKUs...', 'running');
      let bomText = prompt;
      if (!bomText.includes('\n') && (lower.includes('quadcopter') || lower.includes('drone'))) {
        bomText = "1x Flight Controller ESP32\n4x Brushless Motor\n4x ESC 30A\n1x LiPo Battery 3S\n1x Transmitter Receiver";
      } else if (!bomText.includes('\n') && (lower.includes('weather') || lower.includes('station') || lower.includes('plant'))) {
        bomText = "1x ESP32 NodeMCU\n1x DHT22 Temperature Sensor\n1x Capacitive Soil Moisture Sensor\n1x 0.96 OLED Display\n1x 5V Relay Module";
      } else if (!bomText.includes('\n') && (lower.includes('robot') || lower.includes('car'))) {
        bomText = "1x Arduino Uno R3\n1x L298N Motor Driver\n2x TT Gear Motor with Wheel\n1x HC-SR04 Ultrasonic Sensor\n1x SG90 Servo Motor";
      }

      const bomRes = await ShoppeeWebTools.manageBom({ action: 'parse', rawText: bomText });
      const items: BomItem[] = bomRes.data?.items || [];
      const quoteRes = ShoppeeWebTools.calculateBomQuote(items);
      const foundProducts = items.map(it => it.resolvedProduct).filter(Boolean) as NormalizedProduct[];
      const quote = quoteRes.data;

      const basketXml = foundProducts.length > 0
        ? `\n\n<basket>{"id":"Project BOM Basket","items":${JSON.stringify(foundProducts.map(p => p.id))}}</basket>`
        : '';

      return {
        id: msgId,
        sender: 'shoppee',
        text: `📋 **Hardware Bill of Materials (BOM) Processed**:\n\n• **Total Line Items**: ${items.length}\n• **Resolved Parts**: ${quote.totalResolvedParts}\n• **Parts Subtotal**: ${quote.partsSubtotal}\n• **Shipping**: ${quote.estimatedShipping}\n• **Grand Total**: **${quote.grandTotal}**\n\n${quote.savingsTip}${basketXml}`,
        timestamp,
        products: foundProducts,
        bomQuote: quote
      };
    }

    // 4. Component Intel / Pinout Query
    if (lower.includes('pinout') || lower.includes('datasheet') || lower.includes('voltage') || lower.includes('spec')) {
      const partMatch = prompt.replace(/(pinout|datasheet|voltage|specs|spec|what is|tell me about)/gi, '').trim() || 'ESP32';
      log('step_intel', 'shoppee_component_intel', `Fetching pinouts and voltage specs for ${partMatch}...`, 'running');
      const intelRes = await ShoppeeWebTools.getComponentIntel(partMatch);
      log('step_intel', 'shoppee_component_intel', `Retrieved specs for ${partMatch}`, 'complete');

      const intel = intelRes.data;
      const searchRes = await ShoppeeWebTools.searchProducts({ query: partMatch, limit: 1 });
      const found = searchRes.data?.results?.[partMatch]?.[0];

      let cardXml = '';
      if (found) {
        cardXml = `\n\n<suggest>{"id":"${found.id}","title":"${found.title}","price":"${found.price}","source":"Arc Electronics","image":"${found.image}","link":"/electronics/p/${found.id}"}</suggest>`;
      }

      return {
        id: msgId,
        sender: 'shoppee',
        text: `⚡ **Technical Intel: ${intel.title}**\n\n• **Operating Voltage**: ${intel.operatingVoltage}\n• **Logic Level**: ${intel.logicLevel}\n• **Recommended Peripherals**: ${intel.recommendedPeripherals.join(', ')}\n\n> [!NOTE]\n> ${intel.safetyTip}${cardXml}`,
        timestamp,
        products: found ? [found] : []
      };
    }

    // 5. Default Catalog Search
    log('step_search', 'search_products', `Searching Arc Electronics catalog for "${prompt}"...`, 'running');
    const searchRes = await ShoppeeWebTools.searchProducts({ query: prompt, limit: 4 });
    const results = searchRes.data?.results?.[prompt] || [];
    log('step_search', 'search_products', `Found ${results.length} matched components`, 'complete');

    if (results.length === 0) {
      return {
        id: msgId,
        sender: 'shoppee',
        text: `🔍 No exact components found for **"${prompt}"** in our active catalog.\n\nTry searching for standard keywords like *"ESP32-S3"*, *"OLED Display"*, *"L298N"*, or *"BME280"*!`,
        timestamp
      };
    }

    let cardsXml = '';
    results.slice(0, 3).forEach((p: NormalizedProduct) => {
      cardsXml += `\n\n<suggest>{"id":"${p.id}","title":"${p.title}","price":"${p.price}","source":"Arc Electronics","image":"${p.image}","link":"/electronics/p/${p.id}"}</suggest>`;
    });

    return {
      id: msgId,
      sender: 'shoppee',
      text: `🔍 Here are the best matches for **"${prompt}"** from Arc Electronics:${cardsXml}`,
      timestamp,
      products: results
    };
  }
}
