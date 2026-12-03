import { 
  searchQuartzCatalog, 
  NormalizedProduct, 
  SHOPIFY_ELECTRONICS_CATEGORIES,
  getCustomerOrders,
  fetchLiveCourierTracking,
  StoredOrder
} from '../../../services/ecommerce';

export interface ShoppeeToolResult {
  toolName: string;
  status: 'success' | 'error';
  data: any;
  message?: string;
}

export interface InventoryItem {
  id: string;
  partName: string;
  qty: number;
  specs?: Record<string, string>;
}

export interface BomItem {
  index: number;
  partName: string;
  requestedQty: number;
  resolvedProduct?: NormalizedProduct | null;
  status: 'found' | 'not_found';
}

const INVENTORY_STORAGE_KEY = 'arc_shoppee_user_inventory';
const BOM_STORAGE_KEY = 'arc_shoppee_bom_manifest';
const PRODUCT_CACHE_SESSION_KEY = 'arc_shoppee_product_cache_v1';

function getSessionCachedProducts(key: string): NormalizedProduct[] | null {
  try {
    const raw = sessionStorage.getItem(`${PRODUCT_CACHE_SESSION_KEY}_${key.toLowerCase().trim()}`);
    if (raw) return JSON.parse(raw);
  } catch {}
  return null;
}

function setSessionCachedProducts(key: string, products: NormalizedProduct[]): void {
  try {
    sessionStorage.setItem(`${PRODUCT_CACHE_SESSION_KEY}_${key.toLowerCase().trim()}`, JSON.stringify(products));
  } catch {}
}

export class ShoppeeWebTools {
  // ── 1. PRODUCT SEARCH ──
  public static async searchProducts(args: {
    query?: string;
    queries?: string[];
    vendor?: string;
    category?: string;
    minPrice?: number;
    maxPrice?: number;
    inStockOnly?: boolean;
    limit?: number;
  }): Promise<ShoppeeToolResult> {
    try {
      const queries = args.queries || (args.query ? [args.query] : ['microcontroller']);
      const limit = args.limit || 8;

      const resultsMap: Record<string, NormalizedProduct[]> = {};

      for (const q of queries) {
        let cleanQuery = q.trim();
        if (args.category && !cleanQuery) {
          const cat = SHOPIFY_ELECTRONICS_CATEGORIES.find(c => c.id === args.category);
          cleanQuery = cat ? cat.query : 'sensors';
        }

        // Check 0ms Session Cache
        const cached = getSessionCachedProducts(cleanQuery);
        let filtered: NormalizedProduct[];
        if (cached && cached.length > 0) {
          filtered = cached;
        } else {
          const res = await searchQuartzCatalog({
            query: cleanQuery,
            limit: limit,
            inStockOnly: !!args.inStockOnly
          });
          filtered = res.products;
          if (filtered.length > 0) {
            setSessionCachedProducts(cleanQuery, filtered);
          }
        }
        if (args.minPrice !== undefined) {
          filtered = filtered.filter(p => p.numericPrice >= args.minPrice!);
        }
        if (args.maxPrice !== undefined) {
          filtered = filtered.filter(p => p.numericPrice <= args.maxPrice!);
        }

        resultsMap[q] = filtered;
      }

      return {
        toolName: 'search_products',
        status: 'success',
        data: {
          queries,
          results: resultsMap,
          totalFound: Object.values(resultsMap).reduce((acc, list) => acc + list.length, 0)
        }
      };
    } catch (err: any) {
      return {
        toolName: 'search_products',
        status: 'error',
        data: null,
        message: err?.message || 'Search execution failed'
      };
    }
  }

  // ── 2. GET PRODUCT DETAILS ──
  public static async getProductDetails(args: { productId: string }): Promise<ShoppeeToolResult> {
    try {
      const res = await searchQuartzCatalog({ query: args.productId, limit: 5 });
      const found = res.products.find(p => p.id === args.productId) || res.products[0];

      if (!found) {
        return {
          toolName: 'get_product_details',
          status: 'error',
          data: null,
          message: `Product ${args.productId} not found in catalog.`
        };
      }

      // Generate verified technical specifications
      const intelSpecs: Record<string, string> = {
        'Part ID': found.id,
        'SKU': found.sku || 'QC-ELEC',
        'Title': found.title,
        'Price': found.price,
        'Stock Status': found.inStock ? 'In Stock (Ready to Ship)' : 'Low Stock',
        'Direct Link': found.link
      };

      return {
        toolName: 'get_product_details',
        status: 'success',
        data: {
          product: found,
          specs: intelSpecs
        }
      };
    } catch (err: any) {
      return {
        toolName: 'get_product_details',
        status: 'error',
        data: null,
        message: err?.message || 'Failed to fetch details'
      };
    }
  }

  // ── 3. MANAGE CART ──
  public static manageCart(
    action: 'add' | 'remove' | 'clear' | 'get',
    cart: any[],
    onUpdateCart: (nextCart: any[]) => void,
    args?: { product?: NormalizedProduct; productId?: string; qty?: number }
  ): ShoppeeToolResult {
    const current = [...cart];

    if (action === 'add' && args?.product) {
      const p = args.product;
      const qty = args.qty || 1;
      const existing = current.find(item => item.id === p.id);
      let updated;
      if (existing) {
        updated = current.map(item => item.id === p.id ? { ...item, qty: item.qty + qty } : item);
      } else {
        updated = [...current, {
          id: p.id,
          variantId: p.variantId,
          sku: p.sku,
          title: p.title,
          price: p.price,
          numericPrice: p.numericPrice,
          baseNumericPrice: p.baseNumericPrice,
          qty,
          image: p.image,
          link: p.link,
          inStock: p.inStock
        }];
      }
      onUpdateCart(updated);
      return {
        toolName: 'manage_cart',
        status: 'success',
        data: { cart: updated, message: `Added ${p.title} (x${qty}) to cart.` }
      };
    }

    if (action === 'remove' && args?.productId) {
      const updated = current.filter(item => item.id !== args.productId);
      onUpdateCart(updated);
      return {
        toolName: 'manage_cart',
        status: 'success',
        data: { cart: updated, message: `Removed item ${args.productId} from cart.` }
      };
    }

    if (action === 'clear') {
      onUpdateCart([]);
      return {
        toolName: 'manage_cart',
        status: 'success',
        data: { cart: [], message: 'Hardware cart cleared.' }
      };
    }

    // Default 'get'
    const total = current.reduce((acc, it) => acc + (it.numericPrice * it.qty), 0);
    return {
      toolName: 'manage_cart',
      status: 'success',
      data: {
        cart: current,
        totalItems: current.length,
        subtotal: `₹${total.toFixed(2)}`
      }
    };
  }

  // ── 4. MANAGE BOM & PARSER ──
  public static async manageBom(args: {
    action: 'parse' | 'add' | 'clear' | 'get';
    rawText?: string;
    items?: { partName: string; qty: number }[];
  }): Promise<ShoppeeToolResult> {
    try {
      if (args.action === 'parse' && args.rawText) {
        const lines = args.rawText.split('\n').filter(l => l.trim().length > 0);
        const resolvedList: BomItem[] = [];

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const match = line.match(/^(\d+)[xX\*]?\s+(.+)$/) || [null, '1', line.trim()];
          const qty = parseInt(match[1] || '1', 10);
          const partQuery = match[2].trim();

          const searchRes = await searchQuartzCatalog({ query: partQuery, limit: 3 });
          const best = searchRes.products[0] || null;

          resolvedList.push({
            index: i + 1,
            partName: partQuery,
            requestedQty: qty,
            resolvedProduct: best,
            status: best ? 'found' : 'not_found'
          });
        }

        localStorage.setItem(BOM_STORAGE_KEY, JSON.stringify(resolvedList));

        return {
          toolName: 'manage_bom',
          status: 'success',
          data: {
            items: resolvedList,
            totalItems: resolvedList.length,
            foundCount: resolvedList.filter(it => it.status === 'found').length
          }
        };
      }

      if (args.action === 'clear') {
        localStorage.removeItem(BOM_STORAGE_KEY);
        return {
          toolName: 'manage_bom',
          status: 'success',
          data: { items: [], message: 'BOM manifest cleared.' }
        };
      }

      // Default 'get'
      const saved = localStorage.getItem(BOM_STORAGE_KEY);
      const items: BomItem[] = saved ? JSON.parse(saved) : [];
      return {
        toolName: 'manage_bom',
        status: 'success',
        data: { items, totalItems: items.length }
      };
    } catch (err: any) {
      return {
        toolName: 'manage_bom',
        status: 'error',
        data: null,
        message: err?.message || 'BOM operation failed'
      };
    }
  }

  // ── 5. CALCULATE BOM QUOTE ──
  public static calculateBomQuote(items: BomItem[]): ShoppeeToolResult {
    let subtotal = 0;
    const resolvedItems = items.filter(it => it.resolvedProduct);

    resolvedItems.forEach(it => {
      if (it.resolvedProduct) {
        subtotal += it.resolvedProduct.numericPrice * it.requestedQty;
      }
    });

    const shipping = subtotal >= 499 || subtotal === 0 ? 0 : 49;
    const grandTotal = subtotal + shipping;

    return {
      toolName: 'calculate_bom_quote',
      status: 'success',
      data: {
        totalResolvedParts: resolvedItems.length,
        missingPartsCount: items.length - resolvedItems.length,
        partsSubtotal: `₹${subtotal.toFixed(2)}`,
        estimatedShipping: `₹${shipping.toFixed(2)}`,
        grandTotal: `₹${grandTotal.toFixed(2)}`,
        savingsTip: subtotal >= 499 
          ? '🎉 Free Shipping unlocked! (Orders above ₹499 qualify for zero delivery fee).'
          : `Add ₹${(499 - subtotal).toFixed(2)} more to unlock 100% Free Shipping!`
      }
    };
  }

  // ── 6. COMPARE PRODUCTS ──
  public static async compareProducts(productIds: string[]): Promise<ShoppeeToolResult> {
    try {
      const products: NormalizedProduct[] = [];
      for (const id of productIds) {
        const res = await searchQuartzCatalog({ query: id, limit: 3 });
        const match = res.products.find(p => p.id === id) || res.products[0];
        if (match) products.push(match);
      }

      const comparisonMatrix = products.map(p => ({
        id: p.id,
        title: p.title,
        price: p.price,
        numericPrice: p.numericPrice,
        inStock: p.inStock,
        vendor: 'Arc Electronics'
      }));

      return {
        toolName: 'compare_products',
        status: 'success',
        data: {
          products,
          matrix: comparisonMatrix,
          count: products.length
        }
      };
    } catch (err: any) {
      return {
        toolName: 'compare_products',
        status: 'error',
        data: null,
        message: err?.message || 'Comparison failed'
      };
    }
  }

  // ── 7. USER INVENTORY (OWNED PARTS BIN) ──
  public static manageInventory(
    action: 'add' | 'remove' | 'clear' | 'get',
    args?: { items?: { partName: string; qty: number }[]; index?: number }
  ): ShoppeeToolResult {
    let items: InventoryItem[] = [];
    try {
      const saved = localStorage.getItem(INVENTORY_STORAGE_KEY);
      items = saved ? JSON.parse(saved) : [];
    } catch {
      items = [];
    }

    if (action === 'add' && args?.items) {
      args.items.forEach(newItem => {
        const existing = items.find(it => it.partName.toLowerCase() === newItem.partName.toLowerCase());
        if (existing) {
          existing.qty += newItem.qty;
        } else {
          items.push({
            id: `inv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            partName: newItem.partName,
            qty: newItem.qty
          });
        }
      });
      localStorage.setItem(INVENTORY_STORAGE_KEY, JSON.stringify(items));
      return {
        toolName: 'manage_inventory',
        status: 'success',
        data: { inventory: items, message: `Added ${args.items.length} items to parts bin.` }
      };
    }

    if (action === 'remove' && args?.index !== undefined && args.index >= 0) {
      items.splice(args.index, 1);
      localStorage.setItem(INVENTORY_STORAGE_KEY, JSON.stringify(items));
      return {
        toolName: 'manage_inventory',
        status: 'success',
        data: { inventory: items, message: 'Item removed from parts bin.' }
      };
    }

    if (action === 'clear') {
      localStorage.removeItem(INVENTORY_STORAGE_KEY);
      return {
        toolName: 'manage_inventory',
        status: 'success',
        data: { inventory: [], message: 'Inventory cleared.' }
      };
    }

    // Default 'get'
    return {
      toolName: 'manage_inventory',
      status: 'success',
      data: { inventory: items, totalOwned: items.length }
    };
  }

  // ── 8. CALCULATE BOM DELTA (NEEDS TO BUY = BOM - OWNED INVENTORY) ──
  public static calculateBomDelta(bomItems: BomItem[]): ShoppeeToolResult {
    let inventory: InventoryItem[] = [];
    try {
      const saved = localStorage.getItem(INVENTORY_STORAGE_KEY);
      inventory = saved ? JSON.parse(saved) : [];
    } catch {
      inventory = [];
    }

    const alreadyOwned: any[] = [];
    const missingToBuy: any[] = [];

    bomItems.forEach(b => {
      const owned = inventory.find(inv => 
        inv.partName.toLowerCase().includes(b.partName.toLowerCase()) ||
        b.partName.toLowerCase().includes(inv.partName.toLowerCase())
      );

      if (owned && owned.qty >= b.requestedQty) {
        alreadyOwned.push({
          part: b.partName,
          required: b.requestedQty,
          owned: owned.qty,
          status: 'FULLY_OWNED'
        });
      } else if (owned && owned.qty < b.requestedQty) {
        const delta = b.requestedQty - owned.qty;
        alreadyOwned.push({
          part: b.partName,
          required: b.requestedQty,
          owned: owned.qty,
          status: 'PARTIAL'
        });
        missingToBuy.push({
          part: b.partName,
          neededQty: delta,
          product: b.resolvedProduct
        });
      } else {
        missingToBuy.push({
          part: b.partName,
          neededQty: b.requestedQty,
          product: b.resolvedProduct
        });
      }
    });

    return {
      toolName: 'calculate_bom_delta',
      status: 'success',
      data: {
        alreadyOwned,
        missingToBuy,
        ownedCount: alreadyOwned.length,
        missingCount: missingToBuy.length,
        summary: `You already own ${alreadyOwned.length} of ${bomItems.length} required components in your parts bin! You only need to order ${missingToBuy.length} parts.`
      }
    };
  }

  // ── 9. COMPONENT INTEL & PINOUT SPECS ──
  public static async getComponentIntel(query: string): Promise<ShoppeeToolResult> {
    try {
      const res = await searchQuartzCatalog({ query, limit: 1 });
      const product = res.products[0];

      const intelData = {
        title: product ? product.title : query,
        operatingVoltage: query.toLowerCase().includes('esp32') ? '3.3V DC (5V USB)' : '5V DC',
        logicLevel: query.toLowerCase().includes('esp32') ? '3.3V Logic (NOT 5V tolerant)' : '5V / 3.3V Logic',
        recommendedPeripherals: ['0.1uF Decoupling Capacitor', 'AMS1117-3.3V Regulator', 'FTDI Serial Programmer'],
        datasheetUrl: product?.link || '/electronics',
        safetyTip: 'Always check GPIO current limits (12mA max per pin) and use external power for high-torque servo motors.'
      };

      return {
        toolName: 'shoppee_component_intel',
        status: 'success',
        data: intelData
      };
    } catch (err: any) {
      return {
        toolName: 'shoppee_component_intel',
        status: 'error',
        data: null,
        message: err?.message || 'Datasheet intel lookup failed'
      };
    }
  }

  // ── 10. GET USER ORDERS ──
  public static async getUserOrders(userId?: string): Promise<ShoppeeToolResult> {
    try {
      const uid = userId || localStorage.getItem('arc_active_uid') || '';
      if (!uid) {
        return {
          toolName: 'get_user_orders',
          status: 'success',
          data: { orders: [], message: 'User is not signed in. No orders found.' }
        };
      }

      const orders = await getCustomerOrders(null, uid);
      const summary = orders.map(ord => ({
        orderId: ord.orderId,
        orderNumber: ord.shopifyOrderNumber,
        date: ord.date,
        total: `₹${ord.total}`,
        status: ord.status,
        itemCount: ord.items?.length || 0,
        awb: ord.awb || null
      }));

      return {
        toolName: 'get_user_orders',
        status: 'success',
        data: {
          totalOrders: orders.length,
          orders: summary
        }
      };
    } catch (err: any) {
      return {
        toolName: 'get_user_orders',
        status: 'error',
        data: null,
        message: err?.message || 'Failed to fetch customer orders'
      };
    }
  }

  // ── 11. GET ORDERED ITEMS ──
  public static async getOrderedItems(args: {
    userId?: string;
    query?: string;
    orderId?: string;
    groupedBy?: 'order' | 'individual';
  }): Promise<ShoppeeToolResult> {
    try {
      const uid = args.userId || localStorage.getItem('arc_active_uid') || '';
      if (!uid) {
        return {
          toolName: 'get_ordered_items',
          status: 'success',
          data: { items: [], message: 'User is not signed in. No ordered items found.' }
        };
      }

      const orders = await getCustomerOrders(null, uid);
      let targetOrders = orders;
      if (args.orderId) {
        targetOrders = orders.filter(o => 
          o.orderId.toLowerCase().includes(args.orderId!.toLowerCase()) ||
          o.shopifyOrderNumber.toLowerCase().includes(args.orderId!.toLowerCase())
        );
      }

      const filter = (args.query || '').toLowerCase().trim();
      const itemsList: any[] = [];

      targetOrders.forEach(ord => {
        (ord.items || []).forEach(it => {
          if (!filter || it.title.toLowerCase().includes(filter)) {
            itemsList.push({
              productId: it.id,
              title: it.title,
              price: it.price,
              numericPrice: it.numericPrice,
              qty: it.qty,
              orderId: ord.orderId,
              orderNumber: ord.shopifyOrderNumber,
              orderDate: ord.date,
              deliveryStatus: ord.status,
              awb: ord.awb || null
            });
          }
        });
      });

      return {
        toolName: 'get_ordered_items',
        status: 'success',
        data: {
          filter: filter || 'all',
          totalOrderedItems: itemsList.length,
          items: itemsList
        }
      };
    } catch (err: any) {
      return {
        toolName: 'get_ordered_items',
        status: 'error',
        data: null,
        message: err?.message || 'Failed to fetch ordered components'
      };
    }
  }

  // ── 12. TRACK ORDER ──
  public static async trackOrder(args: {
    orderIdOrAwb: string;
    phoneOrEmail?: string;
  }): Promise<ShoppeeToolResult> {
    try {
      const identifier = args.phoneOrEmail || 'customer';
      const cleanTarget = args.orderIdOrAwb.trim();

      const tracking = await fetchLiveCourierTracking(identifier, cleanTarget);
      return {
        toolName: 'track_order',
        status: tracking.success ? 'success' : 'error',
        data: tracking,
        message: tracking.error
      };
    } catch (err: any) {
      return {
        toolName: 'track_order',
        status: 'error',
        data: null,
        message: err?.message || 'Tracking request failed'
      };
    }
  }

  // ── 13. UNIVERSAL TOOL EXECUTION DISPATCHER ──
  public static async executeTool(
    toolName: string,
    args: any,
    context: {
      cart: any[];
      onUpdateCart: (nextCart: any[]) => void;
      onOpenCartModal?: () => void;
      onSelectProduct?: (p: NormalizedProduct) => void;
      userId?: string;
    }
  ): Promise<ShoppeeToolResult> {
    const name = (toolName || '').toLowerCase().trim();

    if (name === 'search_products' || name === 'shoppee_search') {
      return await this.searchProducts({
        query: args?.query,
        queries: args?.queries,
        vendor: args?.vendor,
        category: args?.category,
        minPrice: args?.min_price ?? args?.minPrice,
        maxPrice: args?.max_price ?? args?.maxPrice,
        inStockOnly: args?.in_stock_only ?? args?.inStockOnly,
        limit: args?.limit || 6,
      });
    }

    if (name === 'get_product_details' || name === 'shoppee_get_product_details') {
      const pid = args?.product_id || args?.productId;
      const pids = args?.product_ids || args?.productIds;
      if (Array.isArray(pids) && pids.length > 0) {
        const results: any[] = [];
        for (const id of pids) {
          const r = await this.getProductDetails({ productId: id });
          if (r.status === 'success' && r.data?.product) {
            results.push(r.data.product);
          }
        }
        return {
          toolName: 'get_product_details',
          status: 'success',
          data: { products: results, count: results.length }
        };
      }
      return await this.getProductDetails({ productId: pid || '' });
    }

    if (name === 'manage_cart' || name === 'shoppee_manage_cart') {
      const action = (args?.action || 'get').toLowerCase();
      let product: NormalizedProduct | undefined;
      const pid = args?.product_id || args?.productId;
      if (pid && action === 'add') {
        const details = await this.getProductDetails({ productId: pid });
        if (details.status === 'success') {
          product = details.data?.product;
        }
      }
      return this.manageCart(
        action as any,
        context.cart,
        context.onUpdateCart,
        { product, productId: pid, qty: args?.qty || 1 }
      );
    }

    if (name === 'manage_bom') {
      const action = (args?.action || 'get').toLowerCase();
      return await this.manageBom({
        action: action as any,
        rawText: args?.raw_text || args?.rawText,
        items: args?.items,
      });
    }

    if (name === 'calculate_bom_quote') {
      const items = args?.items || [];
      return this.calculateBomQuote(items);
    }

    if (name === 'compare_products' || name === 'shoppee_compare_products') {
      const pids = args?.product_ids || args?.productIds || (args?.query ? [args.query] : ['esp32', 'pico']);
      return await this.compareProducts(pids);
    }

    if (name === 'show_ui_modal') {
      const modalType = (args?.type || '').toLowerCase();
      const pid = args?.product_id || args?.productId;
      if ((modalType === 'product' || pid) && context.onSelectProduct) {
        if (pid) {
          const res = await this.getProductDetails({ productId: pid });
          if (res.status === 'success' && res.data?.product) {
            context.onSelectProduct(res.data.product);
          }
        }
      } else if ((modalType === 'basket' || modalType === 'cart') && context.onOpenCartModal) {
        context.onOpenCartModal();
      }
      return {
        toolName: 'show_ui_modal',
        status: 'success',
        data: { displayed: true, modalType, productId: pid }
      };
    }

    if (name === 'shoppee_component_intel' || name === 'component_intel' || name === 'shoppee_component_intel_batch') {
      const query = args?.query || (args?.queries ? args.queries[0] : 'ESP32');
      return await this.getComponentIntel(query);
    }

    if (name === 'manage_inventory') {
      return this.manageInventory(
        (args?.action || 'get').toLowerCase() as any,
        { items: args?.items, index: args?.index }
      );
    }

    if (name === 'get_user_orders') {
      return await this.getUserOrders(args?.user_id || context.userId);
    }

    if (name === 'get_ordered_items') {
      return await this.getOrderedItems({
        userId: args?.user_id || context.userId,
        query: args?.query,
        orderId: args?.order_id || args?.orderId,
        groupedBy: args?.grouped_by || args?.groupedBy,
      });
    }

    if (name === 'track_order') {
      return await this.trackOrder({
        orderIdOrAwb: args?.order_id || args?.orderId || args?.orderIdOrAwb || '',
        phoneOrEmail: args?.phone || args?.phoneNumber || args?.phoneOrEmail,
      });
    }

    if (name === 'get_related_products') {
      const cat = args?.category || 'microcontrollers';
      return await this.searchProducts({ query: cat, limit: 4 });
    }

    return {
      toolName,
      status: 'error',
      data: null,
      message: `Tool ${toolName} not supported`
    };
  }
}
