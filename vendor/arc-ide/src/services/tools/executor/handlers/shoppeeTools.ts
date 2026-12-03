const SHOPPEE_TOOLS = new Set([
  // Core 8 Clean Sovereign Tools
  'search_products',
  'get_product_details',
  'compare_products',
  'manage_cart',
  'manage_bom',
  'manage_orders',
  'track_orders',
  'manage_addresses',
  'run_script',
  // Backward compatibility alias mappings
  'shoppee_search_products',
  'search_components',
  'shoppee_get_product_details',
  'shoppee_compare_products',
  'shoppee_manage_cart',
  'add_to_cart',
  'get_user_cart',
  'create_checkout_session',
  'manage_inventory',
  'shoppee_manage_inventory',
  'track_project_inventory',
  'find_missing_project_parts',
  'shoppee_component_intel',
  'get_recommended_alternatives',
  'show_ui_modal',
  'shoppee_show_modal',
  'get_user_orders',
  'get_ordered_items',
  'track_order',
  'get_orders_in_transit',
  'get_order_history',
  'reorder_past_items',
  'get_bom_quote',
  'analyze_project_bom',
  'shoppee_process_bom'
]);

export function canHandleShoppeeTool(toolName: string): boolean {
  return SHOPPEE_TOOLS.has(toolName);
}

export async function handleShoppeeTool(toolName: string, args: any): Promise<string> {
  try {
    // 1. Direct Sovereign Address Management (Pure Go REST API)
    if (toolName === 'manage_addresses') {
      const { cloudGetSavedAddresses, cloudSaveAddress, cloudDeleteAddress } = await import("../../../ecommerce/rtdbCloudClient");
      let storedUid: string | null = null;
      try {
        const userRaw = typeof localStorage !== 'undefined' ? localStorage.getItem("arc-auth-user-json") : null;
        if (userRaw) {
          storedUid = JSON.parse(userRaw)?.uid || null;
        }
      } catch {
        storedUid = null;
      }
      const uid = String(storedUid || args?.user_id || "").trim();
      if (!uid) {
        return JSON.stringify({ status: "error", message: "Authentication required: sign in or provide a valid user_id to manage addresses." }, null, 2);
      }

      const action = args?.action || 'list';
      if (action === 'list') {
        const addrs = await cloudGetSavedAddresses(uid);
        return JSON.stringify({ status: "success", addresses: addrs }, null, 2);
      } else if (action === 'save') {
        const addrId = args.address_id || `addr_${Date.now()}`;
        const newAddr = {
          id: addrId,
          country: 'India',
          fullName: args.full_name || '',
          phone: args.phone || '',
          pincode: args.pincode || '',
          city: args.city || '',
          state: args.state || '',
          addressLine1: args.address_line1 || '',
          addressLine2: args.address_line2 || '',
          isDefault: false
        };
        await cloudSaveAddress(uid, newAddr);
        return JSON.stringify({ status: "success", address: newAddr }, null, 2);
      } else if (action === 'delete') {
        const targetId = String(args?.address_id || "").trim();
        if (!targetId) {
          return JSON.stringify({ status: "error", message: "address_id is required to delete an address." }, null, 2);
        }
        await cloudDeleteAddress(uid, targetId);
        return JSON.stringify({ status: "success", deleted: targetId }, null, 2);
      }
      return JSON.stringify({ status: "error", message: `Unsupported manage_addresses action: ${String(action)}` }, null, 2);
    }

    // 2. Direct In-Process Script Tool
    if (toolName === 'run_script') {
      const { RunScriptTool } = await import("../../definitions/runScriptTool");
      const runner = new RunScriptTool();
      const res = await runner.invoke({ script: args.script, language: args.language, timeout_seconds: args.timeout_seconds });
      return res.content;
    }

    const { executeUcpAction } = await import("../../../../components/ArcWorld/storefront/services/api");

    // 3. Unified manage_orders (in_transit | history | all in parallel)
    if (toolName === 'manage_orders') {
      const hasTransitFilter = Boolean(args?.tracking_id || args?.awb || args?.order_id);
      const hasHistoryFilter = Boolean(
        args?.component_query || args?.min_price !== undefined || args?.max_price !== undefined || args?.from_date || args?.to_date
      );
      const scope = args?.scope || (hasTransitFilter && !hasHistoryFilter ? 'in_transit' : (hasHistoryFilter && !hasTransitFilter ? 'history' : 'all'));
      if (scope === 'in_transit') {
        const res = await executeUcpAction('get_orders_in_transit', args || {});
        return typeof res === "string" ? res : JSON.stringify(res, null, 2);
      }
      if (scope === 'history') {
        const res = await executeUcpAction('get_order_history', args || {});
        return typeof res === "string" ? res : JSON.stringify(res, null, 2);
      }
      const [inTransit, history] = await Promise.all([
        executeUcpAction('get_orders_in_transit', args || {}),
        executeUcpAction('get_order_history', args || {})
      ]);
      return JSON.stringify({
        status: "success",
        scope: "all",
        output: {
          in_transit: (inTransit as any)?.output ?? inTransit,
          history: (history as any)?.output ?? history
        }
      }, null, 2);
    }
    const actionMap: Record<string, string> = {
      shoppee_search_products: "search_products",
      search_components: "search_products",
      shoppee_get_product_details: "get_product_details",
      shoppee_compare_products: "compare_products",
      shoppee_manage_cart: "manage_cart",
      add_to_cart: "manage_cart",
      get_user_cart: "manage_cart",
      create_checkout_session: "manage_cart",
      manage_bom: "manage_bom",
      analyze_project_bom: "manage_bom",
      shoppee_process_bom: "manage_bom",
      get_bom_quote: "manage_bom",
      generate_procurement_quote: "manage_bom",
      manage_inventory: "manage_inventory",
      track_project_inventory: "manage_inventory",
      find_missing_project_parts: "manage_inventory",
      shoppee_manage_inventory: "manage_inventory",
      shoppee_component_intel: "get_product_details",
      get_recommended_alternatives: "get_product_details",
      show_ui_modal: "show_ui_modal",
      shoppee_show_modal: "show_ui_modal",
      reorder_past_items: "manage_cart",
      track_orders: args.action === 'history' || args.component_query ? "get_order_history" : "get_orders_in_transit",
      track_order: "get_orders_in_transit",
      get_user_orders: "get_order_history",
      get_ordered_items: "get_order_history"
    };

    const resolvedAction = actionMap[toolName] || toolName;
    let resolvedArgs = { ...args };
    if (toolName === 'add_to_cart' && !resolvedArgs.action) {
      resolvedArgs.action = 'add';
    } else if (toolName === 'get_user_cart' && !resolvedArgs.action) {
      resolvedArgs.action = 'get';
    } else if (toolName === 'create_checkout_session' && !resolvedArgs.action) {
      resolvedArgs.action = 'checkout';
    } else if (toolName === 'get_bom_quote' && args?.bom_text) {
      resolvedArgs = { action: 'add', raw_text: args.bom_text, ...args };
    }
    const outcome = await executeUcpAction(resolvedAction, resolvedArgs);
    return typeof outcome === "string" ? outcome : JSON.stringify(outcome, null, 2);
  } catch (err: any) {
    return `Error executing shoppee tool '${toolName}': ${err?.message || String(err)}`;
  }
}
