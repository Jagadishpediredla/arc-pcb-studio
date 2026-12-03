/**
 * ucpCartOrderActions.ts
 * Shopping cart operations, checkout link creation, live shipment tracking,
 * and historical order queries for UCP storefront.
 */

import {
  safeDispatch,
  getStorageItem,
  setStorageItem,
  getProjectStorage,
  setProjectStorage,
  fetchUserOrdersFromRealBackend,
  normalizeProduct,
  extractProductKey,
  globalProductMemoryCache,
} from './ucpStorage';
import { resolveCatalogProduct } from './ucpProductResolver';

export async function handleCartOrderAction(
  action: string,
  input: any,
  cache: Map<string, any> = globalProductMemoryCache
): Promise<any | null> {
  const isInventoryAction = action === 'manage_inventory' || action === 'user_inventory';
  const isCartAction = action === 'manage_cart' || action === 'add_to_cart' || action === 'remove_from_cart' || action === 'clear_cart' || action === 'get_cart' || action === 'checkout';

  // --- TOOL: MANAGE CART ---
  if (isCartAction || isInventoryAction) {
    const { action: cartAction, product_id, productId, id, part_name, name, qty, quantity, basket_name, items } = input || {};
    const bName = isInventoryAction ? 'Inventory' : (basket_name || 'Main');
    const baskets = await getProjectStorage('ucp_baskets', {});
    if (!baskets[bName]) baskets[bName] = { items: [] };

    const targetIdOrName = extractProductKey(input);
    const effectiveQty = qty !== undefined ? Number(qty) : (quantity !== undefined ? Number(quantity) : 1);
    let effectiveAction = cartAction || (action.startsWith('manage_') ? (input?.action || 'get') : action);
    if (effectiveAction === 'add_to_cart') effectiveAction = 'add';
    if (effectiveAction === 'remove_from_cart') effectiveAction = 'remove';
    if (effectiveAction === 'update_cart_qty') effectiveAction = 'update_qty';
    if (effectiveAction === 'clear_cart') effectiveAction = 'clear';
    if (effectiveAction === 'get_cart') effectiveAction = 'get';

    const findProduct = async (key: string) => {
      return resolveCatalogProduct(key, cache);
    };
    if (effectiveAction === 'add') {
      const itemsToAdd = Array.isArray(items) && items.length > 0 
        ? items 
        : [{ product_id: targetIdOrName, qty: effectiveQty }];

      for (const item of itemsToAdd) {
        const rawKey = extractProductKey(item, targetIdOrName);
        const itemQty = item.qty !== undefined ? Number(item.qty) : (item.quantity !== undefined ? Number(item.quantity) : effectiveQty);
        const hit = await findProduct(rawKey);
        const p = hit?.product;
        const matchedVia = hit?.matchedVia || "exact";
        if (!p) {
          return {
            status: "error",
            message: `Cannot add to cart: Product '${rawKey}' was not found in the live Arc Electronics catalog. Please search first using search_products.`
          };
        }

        const normId = p.id;
        const existing = baskets[bName].items.find((it: any) =>
          it.product_id === normId || it.product?.id === normId ||
          (it.product?.handle && p.handle && it.product.handle === p.handle) ||
          (it.product?.name && p.name && it.product.name.toLowerCase() === p.name.toLowerCase())
        );
        if (existing) {
          if (rawKey && !existing.queried_id) existing.queried_id = String(rawKey);
          if (!input?.idempotent) {
            existing.qty = (existing.qty || 0) + itemQty;
          }
        } else {
          baskets[bName].items.push({
            product_id: normId,
            queried_id: rawKey ? String(rawKey) : undefined,
            matched_via: matchedVia,
            product: p,
            qty: itemQty,
            addedAt: new Date().toISOString()
          });
        }

        // Broadcast to live storefront UI cart only for standalone UCP tool adds (not echo syncs)
        if (!input?.skip_event) {
          safeDispatch('arc-add-to-cart', {
            product: p,
            quantity: itemQty
          });
        }
      }
      await setProjectStorage('ucp_baskets', baskets);
      setStorageItem('ucp_product_cache', Object.fromEntries(cache));
      const addItemsOut = baskets[bName].items.map((it: any) => {
        const unitInr = it.product?.price_inr ?? (parseFloat(String(it.product?.price || '0').replace(/[^\d.]/g, '')) || 0);
        return {
          id: it.product_id || it.product?.id,
          handle: it.product?.handle,
          matched_via: it.matched_via || "exact",
          name: it.product?.name || it.product?.title || 'Component',
          qty: it.qty,
          price: it.product?.price || '₹0.00',
          price_inr: unitInr,
        };
      });
      const addSubtotalNum = Number(addItemsOut.reduce((acc: number, it: any) => acc + it.price_inr * (it.qty || 1), 0).toFixed(2));
      return {
        status: "success",
        message: `Added to cart '${bName}'. Total unique items: ${addItemsOut.length}, Subtotal: ₹${addSubtotalNum.toFixed(2)}`,
        output: {
          basket_name: bName,
          total_items: addItemsOut.length,
          subtotal: `₹${addSubtotalNum.toFixed(2)}`,
          subtotal_inr: addSubtotalNum,
          items: addItemsOut
        }
      };
    }

    const matchesBasketItem = (it: any, rawKey: any): boolean => {
      if (!rawKey) return false;
      const k = String(rawKey).trim().toLowerCase();
      if (String(it.queried_id || '').toLowerCase() === k) return true;
      const cached = cache.get(String(rawKey).trim()) || cache.get(k);
      if (cached && (String(it.product_id || '') === String(cached.id) || (cached.handle && String(it.product?.handle || '').toLowerCase() === String(cached.handle).toLowerCase()))) return true;
      return (
        String(it.product_id || '').toLowerCase() === k ||
        String(it.product?.id || '').toLowerCase() === k ||
        String(it.product?.product_id || '').toLowerCase() === k ||
        String(it.product?.handle || '').toLowerCase() === k ||
        (it.product?.name && String(it.product.name).toLowerCase().includes(k)) ||
        (it.product?.title && String(it.product.title).toLowerCase().includes(k))
      );
    };

    const calcBasketSubtotal = (list: any[]) => {
      const num = list.reduce((sum: number, it: any) => {
        const unit = typeof it.product?.price_inr === "number"
          ? it.product.price_inr
          : (parseFloat(String(it.product?.price || "0").replace(/[^\d.]/g, "")) || 0);
        return sum + unit * (Number(it.qty) || 1);
      }, 0);
      const rounded = Number(num.toFixed(2));
      return { subtotal_inr: rounded, subtotal: `₹${rounded.toFixed(2)}` };
    };

    if (effectiveAction === 'update_qty' || effectiveAction === 'update') {
      const rawKey = targetIdOrName;
      const targetIdx = baskets[bName].items.findIndex((it: any) => matchesBasketItem(it, rawKey));
      if (targetIdx >= 0) {
        const nextQty = effectiveQty;
        if (nextQty <= 0) {
          baskets[bName].items.splice(targetIdx, 1);
          await setProjectStorage('ucp_baskets', baskets);
          const sub = calcBasketSubtotal(baskets[bName].items);
          return {
            status: "success",
            message: `Removed '${rawKey}' (qty <= 0) from basket '${bName}'.`,
            output: { basket_name: bName, total_items: baskets[bName].items.length, ...sub }
          };
        }
        baskets[bName].items[targetIdx].qty = nextQty;
        await setProjectStorage('ucp_baskets', baskets);
        const updated = baskets[bName].items[targetIdx];
        const unitInr = typeof updated.product?.price_inr === "number"
          ? updated.product.price_inr
          : (parseFloat(String(updated.product?.price || "0").replace(/[^\d.]/g, "")) || 0);
        const sub = calcBasketSubtotal(baskets[bName].items);
        return {
          status: "success",
          message: `Updated quantity for '${rawKey}' to ${nextQty} in basket '${bName}'. Subtotal: ${sub.subtotal}`,
          output: {
            basket_name: bName,
            item: {
              id: updated.product_id || updated.product?.id,
              handle: updated.product?.handle || updated.product_id,
              name: updated.product?.name || updated.product?.title || "Component",
              qty: nextQty,
              price: updated.product?.price || `₹${unitInr.toFixed(2)}`,
              price_inr: unitInr,
              line_total_inr: Number((unitInr * nextQty).toFixed(2)),
            },
            total_items: baskets[bName].items.length,
            ...sub
          }
        };
      }
      return { status: "error", message: `Product '${rawKey}' not found in basket '${bName}'.` };
    }

    if (effectiveAction === 'remove') {
      const rawKey = targetIdOrName;
      const prevLen = baskets[bName].items.length;
      baskets[bName].items = baskets[bName].items.filter((it: any) => !matchesBasketItem(it, rawKey));
      await setProjectStorage('ucp_baskets', baskets);
      if (baskets[bName].items.length === prevLen) {
        return { status: "error", message: `Product '${rawKey}' not found in basket '${bName}'.` };
      }
      const sub = calcBasketSubtotal(baskets[bName].items);
      return {
        status: "success",
        message: `Removed '${rawKey}' from basket '${bName}'. Remaining: ${baskets[bName].items.length}, Subtotal: ${sub.subtotal}`,
        output: {
          basket_name: bName,
          total_items: baskets[bName].items.length,
          ...sub
        }
      };
    }

    if (effectiveAction === 'clear') {
      baskets[bName].items = [];
      await setProjectStorage('ucp_baskets', baskets);
      return {
        status: "success",
        message: `Basket '${bName}' cleared.`,
        output: {
          basket_name: bName,
          total_items: 0,
          subtotal: "₹0.00",
          subtotal_inr: 0,
          items: []
        }
      };
    }

    if (effectiveAction === 'checkout') {
      const checkoutItems = baskets[bName].items || [];
      if (checkoutItems.length === 0) {
        return {
          status: "error",
          message: `Cannot prepare checkout: Basket '${bName}' is empty.`
        };
      }
      const sub = calcBasketSubtotal(checkoutItems);
      const checkoutUrl = `/electronics/cart`;
      return {
        status: "success",
        message: "Checkout handoff link prepared. No order has been placed and the cart has NOT been cleared; share checkout_url with the user to complete payment.",
        output: {
          action: "checkout",
          checkout_mode: "handoff_link",
          order_placed: false,
          cart_cleared: false,
          basket_name: bName,
          checkout_url: checkoutUrl,
          total_items: checkoutItems.length,
          ...sub,
          note: "Handoff preview only — no purchase was executed and the cart remains intact."
        }
      };
    }

    // Default 'get' action
    let subtotal = 0;
    const cleanItems = baskets[bName].items.map((it: any) => {
      const rawPrice = parseFloat(String(it.product?.price || '0').replace(/[^\d.]/g, ''));
      if (!isNaN(rawPrice)) subtotal += rawPrice * (it.qty || 1);
      return {
        id: it.product_id || it.product?.id,
        handle: it.product?.handle || it.product_id,
        name: it.product?.name || it.product?.title || 'Component',
        qty: it.qty,
        price: it.product?.price || '₹0.00',
        price_inr: it.product?.price_inr ?? (isNaN(rawPrice) ? 0 : rawPrice)
      };
    });

    const header = `BASKET: ${bName} | TOTAL ITEMS: ${cleanItems.length} | SUBTOTAL: ₹${subtotal.toFixed(2)}\nIDX | ID | NAME | QTY | PRICE\n`;
    const rows = cleanItems.map((it: any, i: number) => 
      `${i+1} | ${it.id} | ${it.name.substring(0, 32)} | ${it.qty} | ${it.price}`
    ).join('\n');

    return {
      status: "success",
      output: {
        basket_name: bName,
        total_items: cleanItems.length,
        subtotal: `₹${subtotal.toFixed(2)}`,
        items: cleanItems,
        summary_table: header + rows
      }
    };
  }

  // --- TOOL: SHOW BASKET (VISUAL PUSH) ---
  if (action === 'show_basket') {
    const { basket_name } = input;
    safeDispatch('open-basket-view', { name: basket_name || 'Main' });
    return { status: "success", message: `Opening basket '${basket_name || 'Main'}' on user's screen.` };
  }

  // --- TOOL: GET ORDERS IN TRANSIT ---
  if (action === 'get_orders_in_transit' || action === 'track_order') {
    const orders = await fetchUserOrdersFromRealBackend(input.user_id);
    const targetTrackingOrId = input.tracking_id || input.awb || input.order_id || input.order_number;

    if (targetTrackingOrId) {
      const cleanTarget = String(targetTrackingOrId).trim().toLowerCase();
      const targetOrder = orders.find((ord: any) => 
        ord.orderId?.toLowerCase() === cleanTarget || 
        ord.shopifyOrderNumber?.toLowerCase() === cleanTarget || 
        ord.awb?.toLowerCase() === cleanTarget ||
        (ord.awb && cleanTarget.includes(ord.awb.toLowerCase()))
      );

      if (targetOrder) {
        return {
          status: "success",
          output: {
            order_id: targetOrder.orderId,
            order_number: targetOrder.shopifyOrderNumber || targetOrder.orderId,
            tracking_id: targetOrder.awb,
            awb: targetOrder.awb,
            carrier: targetOrder.carrier,
            status: targetOrder.statusText || targetOrder.status,
            current_location: targetOrder.currentLocation,
            expected_delivery: targetOrder.expectedDelivery,
            tracking_url: targetOrder.trackingUrl || (targetOrder.awb ? `https://www.delhivery.com/track/package/${targetOrder.awb}` : undefined),
            last_checkpoint: targetOrder.lastCheckpoint,
            checkpoints: targetOrder.checkpoints || [],
            total_value: targetOrder.totalValue || `₹${targetOrder.totalAmount || 0}`,
            items: (targetOrder.items || []).map((it: any) => ({
              id: it.id || it.productId,
              name: it.title || it.name,
              qty: it.qty,
              price: it.totalPrice || it.price
            }))
          }
        };
      }

      return {
        status: "not_found",
        message: `No active shipment found matching tracking ID or order ID: '${targetTrackingOrId}'. Please verify the tracking number or check if the order has been delivered and moved to order history.`
      };
    }

    const inTransitOrders = orders.filter((ord: any) => 
      ord.status === 'in_transit' || ord.status === 'shipped' || ord.status === 'dispatched' ||
      (ord.statusText && ord.statusText.toLowerCase().includes('transit'))
    );

    if (inTransitOrders.length === 0) {
      return {
        status: "success",
        output: {
          active_shipments_count: 0,
          total_in_transit_value: "₹0.00",
          orders_in_transit: [],
          message: "No active shipments in transit for this account."
        }
      };
    }

    let totalValueNum = 0;
    inTransitOrders.forEach((ord: any) => {
      const val = typeof ord.totalAmount === 'number' ? ord.totalAmount : parseFloat(String(ord.totalValue || '0').replace(/[^\d.]/g, ''));
      if (!isNaN(val)) totalValueNum += val;
    });

    return {
      status: "success",
      output: {
        active_shipments_count: inTransitOrders.length,
        total_in_transit_value: `₹${totalValueNum.toFixed(2)}`,
        orders_in_transit: inTransitOrders.map((ord: any) => ({
          order_id: ord.orderId,
          order_number: ord.shopifyOrderNumber || ord.orderId,
          order_date: ord.date,
          status: ord.statusText || ord.status,
          carrier: ord.carrier,
          tracking_id: ord.awb,
          awb: ord.awb,
          tracking_url: ord.trackingUrl || (ord.awb ? `https://www.delhivery.com/track/package/${ord.awb}` : undefined),
          current_location: ord.currentLocation,
          expected_delivery: ord.expectedDelivery,
          last_checkpoint: ord.lastCheckpoint,
          checkpoints: ord.checkpoints || [],
          total_value: ord.totalValue || `₹${ord.totalAmount || 0}`,
          items: (ord.items || []).map((it: any) => ({
            id: it.id || it.productId,
            name: it.title || it.name,
            qty: it.qty,
            price: it.totalPrice || it.price
          }))
        }))
      }
    };
  }

  // --- TOOL: GET ORDER HISTORY ---
  if (action === 'get_order_history' || action === 'get_user_orders' || action === 'get_ordered_items') {
    const orders = await fetchUserOrdersFromRealBackend(input.user_id);

    const historyOrders = orders.filter((ord: any) => 
      ord.status === 'delivered' || ord.status === 'completed' || Boolean(ord.deliveredDate) ||
      (ord.statusText && ord.statusText.toLowerCase().includes('delivered'))
    );

    const limit = typeof input.limit === 'number' && input.limit > 0 ? input.limit : 10;
    const fromDate = input.from_date ? new Date(input.from_date).getTime() : null;
    const toDate = input.to_date ? new Date(input.to_date).getTime() : null;
    const minPrice = typeof input.min_price === 'number' ? input.min_price : null;
    const maxPrice = typeof input.max_price === 'number' ? input.max_price : null;
    const compQuery = (input.component_query || input.query || input.part_name || '').toLowerCase().trim();

    let filtered = historyOrders.filter((ord: any) => {
      const targetDateStr = ord.deliveredDate || ord.date;
      if (targetDateStr) {
        const ordTime = new Date(targetDateStr).getTime();
        if (fromDate && !isNaN(fromDate) && ordTime < fromDate) return false;
        if (toDate && !isNaN(toDate) && ordTime > toDate) return false;
      }

      const orderTotal = typeof ord.totalAmount === 'number' 
        ? ord.totalAmount 
        : parseFloat(String(ord.totalValue || '0').replace(/[^\d.]/g, ''));
      if (minPrice !== null && !isNaN(minPrice) && orderTotal < minPrice) return false;
      if (maxPrice !== null && !isNaN(maxPrice) && orderTotal > maxPrice) return false;

      if (compQuery) {
        const hasMatch = (ord.items || []).some((it: any) => 
          (it.title && it.title.toLowerCase().includes(compQuery)) ||
          (it.name && it.name.toLowerCase().includes(compQuery)) ||
          (it.id && it.id.toLowerCase().includes(compQuery)) ||
          (it.productId && it.productId.toLowerCase().includes(compQuery))
        );
        if (!hasMatch) return false;
      }
      return true;
    });

    filtered = filtered.slice(0, limit);

    if (filtered.length === 0) {
      return {
        status: "success",
        output: {
          total_orders: 0,
          ...(compQuery || input.from_date || input.to_date || minPrice !== null || maxPrice !== null
            ? { filters_applied: { ...(compQuery ? { component_query: compQuery } : {}), ...(input.from_date ? { from_date: input.from_date } : {}), ...(input.to_date ? { to_date: input.to_date } : {}), ...(minPrice !== null ? { min_price: minPrice } : {}), ...(maxPrice !== null ? { max_price: maxPrice } : {}) } }
            : {}),
          orders: [],
          message: compQuery 
            ? `No past delivered orders found containing component '${compQuery}'.` 
            : "No past completed or delivered order history found for this account."
        }
      };
    }

    const matchedComponentsSummary: any[] = [];
    if (compQuery) {
      filtered.forEach((ord: any) => {
        (ord.items || []).forEach((it: any) => {
          const itTitle = (it.title || it.name || '').toLowerCase();
          const itId = (it.id || it.productId || '').toLowerCase();
          if (itTitle.includes(compQuery) || itId.includes(compQuery)) {
            matchedComponentsSummary.push({
              component_name: it.title || it.name,
              product_id: it.id || it.productId,
              qty: it.qty,
              unit_price: it.price,
              order_id: ord.orderId,
              order_date: ord.date,
              delivered_date: ord.deliveredDate || ord.completedAt || "Delivered",
              carrier: ord.carrier
            });
          }
        });
      });
    }

    const appliedFilters = {
      ...(compQuery ? { component_query: compQuery } : {}),
      ...(input.from_date ? { from_date: input.from_date } : {}),
      ...(input.to_date ? { to_date: input.to_date } : {}),
      ...(minPrice !== null ? { min_price: minPrice } : {}),
      ...(maxPrice !== null ? { max_price: maxPrice } : {}),
    };
    return {
      status: "success",
      output: {
        total_orders: filtered.length,
        ...(Object.keys(appliedFilters).length > 0 ? { filters_applied: appliedFilters } : {}),
        ...(matchedComponentsSummary.length > 0 ? { matched_components_history: matchedComponentsSummary } : {}),
        orders: filtered.map((ord: any) => ({
          order_id: ord.orderId,
          order_number: ord.shopifyOrderNumber || ord.orderId,
          order_date: ord.date,
          delivered_date: ord.deliveredDate || ord.completedAt || "Delivered",
          status: "Delivered",
          carrier: ord.carrier,
          awb: ord.awb,
          delivered_to: ord.deliveredTo,
          total_value: ord.totalValue || `₹${ord.totalAmount || 0}`,
          items: (ord.items || []).map((it: any) => ({
            id: it.id || it.productId,
            name: it.title || it.name,
            qty: it.qty,
            price: it.totalPrice || it.price
          }))
        }))
      }
    };
  }

  return null;
}
