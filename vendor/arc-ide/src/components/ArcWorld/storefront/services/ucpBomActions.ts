/**
 * ucpBomActions.ts
 * Bill of Materials (BOM) processing, sourcing quotes, inventory tracking,
 * and component delta calculation for UCP storefront.
 */

import { invoke } from '@tauri-apps/api/core';
import {
  safeDispatch,
  getProjectStorage,
  setProjectStorage,
  setStorageItem,
  getProjectFilePath,
  normalizeProduct,
  globalProductMemoryCache,
} from './ucpStorage';
import { resolveCatalogProduct } from './ucpProductResolver';

export async function handleBomAction(
  action: string,
  input: any,
  cache: Map<string, any> = globalProductMemoryCache
): Promise<any | null> {
  // --- TOOL: SHOW BASKET MODAL (AUTOMATED UI POPUP & MATH) ---
  if (action === 'show_basket_modal') {
    const ids = input.product_ids || input.items || [];
    const resolveProduct = (id: string) => {
      let item = cache.get(id);
      if (!item) {
        const allProducts = Array.from(cache.values());
        item = allProducts.find((x: any) => x.id === id || x.product_id === id || x.variant_id === id || x.handle === id);
      }
      return item;
    };
    const productsList = ids.map(resolveProduct).filter(Boolean);

    let subtotal = 0;
    const vendorCounts: Record<string, number> = {};

    productsList.forEach((p: any) => {
      const rawPrice = parseFloat(String(p.price || '0').replace(/[^\d.]/g, ''));
      if (!isNaN(rawPrice)) subtotal += rawPrice;
      const vendor = p.source || p.vendor || 'Vendor';
      vendorCounts[vendor] = (vendorCounts[vendor] || 0) + 1;
    });

    const basketPayload = {
      title: input.basket_name || "Project Procurement Basket",
      products: productsList,
      subtotal: `₹${subtotal.toFixed(2)}`,
      total_items: productsList.length,
      vendor_distribution: vendorCounts
    };

    safeDispatch('open-basket-inspect', basketPayload);

    return { 
      status: "success", 
      output: { 
        basket_name: basketPayload.title,
        total_items: basketPayload.total_items,
        subtotal: basketPayload.subtotal,
        vendor_distribution: vendorCounts,
        modal_opened: true 
      } 
    };
  }

  // --- TOOL: CALCULATE BOM QUOTE (AUTOMATED MATH & VENDOR CONSOLIDATION) ---
  if (action === 'calculate_bom_quote') {
    const ids = input.product_ids || [];
    const productsList = ids.map((id: string) => cache.get(id)).filter(Boolean);

    let totalAmount = 0;
    const vendorGroups: Record<string, any[]> = {};

    productsList.forEach((p: any) => {
      const rawPrice = parseFloat(String(p.price || '0').replace(/[^\d.]/g, ''));
      if (!isNaN(rawPrice)) totalAmount += rawPrice;
      const v = p.source || p.vendor || 'Vendor';
      if (!vendorGroups[v]) vendorGroups[v] = [];
      vendorGroups[v].push({ id: p.id, title: p.title, price: p.price });
    });

    const vendorCount = Object.keys(vendorGroups).length;
    const estimatedShippingCost = vendorCount * 60; // Estimated ₹60 per vendor

    return {
      status: "success",
      output: {
        total_items: productsList.length,
        parts_subtotal: `₹${totalAmount.toFixed(2)}`,
        estimated_shipping: `₹${estimatedShippingCost}`,
        estimated_grand_total: `₹${(totalAmount + estimatedShippingCost).toFixed(2)}`,
        unique_vendors_count: vendorCount,
        vendor_breakdown: vendorGroups,
        consolidation_tip: vendorCount > 1 
          ? `Sourcing all items from a single vendor like '${Object.keys(vendorGroups)[0]}' can save approx ₹${(vendorCount - 1) * 60} in shipping fees.`
          : "All parts consolidated under 1 vendor! Optimal shipping cost."
      }
    };
  }

  // --- TOOL: MANAGE USER INVENTORY (OWNED PARTS BIN) ---
  if (action === 'manage_inventory' || action === 'user_inventory') {
    const { action: invAction, items: newItems, index } = input;
    const inv = await getProjectStorage('ucp_user_inventory', { items: [] });

    if (invAction === 'add') {
      const itemsToAdd = newItems || [];
      itemsToAdd.forEach((item: any) => {
        const existingIndex = inv.items.findIndex((x: any) => 
          (x.product_id && x.product_id === item.product_id) || 
          (x.part_name && x.part_name.toLowerCase() === (item.part_name || '').toLowerCase())
        );
        if (existingIndex >= 0) {
          inv.items[existingIndex].qty = (inv.items[existingIndex].qty || 1) + (item.qty || 1);
        } else {
          inv.items.push({
            part_name: item.part_name || "Component",
            qty: item.qty || 1,
            product_id: item.product_id || null,
            specs: item.specs || {}
          });
        }
      });
      await setProjectStorage('ucp_user_inventory', inv);
      return { status: "success", output: { message: `Added ${itemsToAdd.length} items to user inventory.`, total_owned_parts: inv.items.length, inventory: inv.items } };
    }

    if (invAction === 'remove' && index !== undefined) {
      const removed = inv.items.splice(index - 1, 1);
      await setProjectStorage('ucp_user_inventory', inv);
      return { status: "success", output: { message: `Removed item ${index}`, removed_item: removed[0], inventory: inv.items } };
    }

    if (invAction === 'clear') {
      inv.items = [];
      await setProjectStorage('ucp_user_inventory', inv);
      return { status: "success", output: { message: "User inventory cleared.", inventory: [] } };
    }

    return { status: "success", output: { total_owned_parts: inv.items.length, inventory: inv.items } };
  }

  // --- TOOL: CALCULATE BOM DELTA (NEEDS TO BUY = BOM - OWNED INVENTORY) ---
  if (action === 'calculate_bom_delta') {
    const requiredItems = input.required_items || input.items || [];
    const inv = await getProjectStorage('ucp_user_inventory', { items: [] });
    const ownedList = inv.items || [];

    const alreadyOwned: any[] = [];
    const missingParts: any[] = [];
    let missingSubtotal = 0;

    requiredItems.forEach((req: any) => {
      const reqName = (req.part_name || req.name || req.title || '').toLowerCase();
      const reqQty = req.qty || 1;

      const ownedMatch = ownedList.find((o: any) => 
        (req.product_id && o.product_id === req.product_id) ||
        (o.part_name && reqName.includes(o.part_name.toLowerCase())) ||
        (o.part_name && o.part_name.toLowerCase().includes(reqName))
      );

      if (ownedMatch && ownedMatch.qty >= reqQty) {
        alreadyOwned.push({
          part_name: req.part_name || req.title,
          required_qty: reqQty,
          owned_qty: ownedMatch.qty,
          status: "FULLY_OWNED_IN_STOCK"
        });
      } else if (ownedMatch && ownedMatch.qty < reqQty) {
        const deltaQty = reqQty - ownedMatch.qty;
        alreadyOwned.push({
          part_name: req.part_name || req.title,
          required_qty: reqQty,
          owned_qty: ownedMatch.qty,
          status: "PARTIALLY_OWNED"
        });
        missingParts.push({
          part_name: req.part_name || req.title,
          needed_qty: deltaQty,
          product_id: req.product_id || null
        });
      } else {
        missingParts.push({
          part_name: req.part_name || req.title,
          needed_qty: reqQty,
          product_id: req.product_id || null
        });
      }
    });

    missingParts.forEach((m: any) => {
      if (m.product_id) {
        const p: any = cache.get(m.product_id);
        if (p && p.price) {
          const rawPrice = parseFloat(String(p.price).replace(/[^\d.]/g, ''));
          if (!isNaN(rawPrice)) missingSubtotal += rawPrice * m.needed_qty;
        }
      }
    });

    return {
      status: "success",
      output: {
        project_name: input.project_name || "Project Sourcing Audit",
        already_owned_components: alreadyOwned,
        missing_components_to_buy: missingParts,
        missing_parts_subtotal: `₹${missingSubtotal.toFixed(2)}`,
        saving_summary: `${alreadyOwned.length} of ${requiredItems.length} components already in user's stock! You only need to buy ${missingParts.length} parts.`
      }
    };
  }

  // --- TOOL: SHOW INVENTORY MODAL (POPUP ON MAIN SCREEN) ---
  if (action === 'show_inventory_modal') {
    const inv = await getProjectStorage('ucp_user_inventory', { items: [] });
    safeDispatch('open-inventory-inspect', inv);
    return { status: "success", output: { message: "Displaying user inventory modal on screen.", total_owned_parts: inv.items.length } };
  }

  // --- TOOL: MANAGE BOM (CRUD + SSOT FILE MANIFEST) ---
  if (action === 'manage_bom' || action === 'process_bom') {
    const { action: bomAction, items: newItems, index, raw_text, silent, source_file } = input;
    const bom = await getProjectStorage('ucp_bom_manifest', { items: [] });
    if (!Array.isArray(bom.items)) bom.items = [];

    if (raw_text !== undefined) {
      bom.raw_text = raw_text;
    }
    if (source_file !== undefined) {
      bom.source_file = source_file;
    }

    if (bomAction === 'add' || bomAction === 'replace' || action === 'process_bom') {
      if (action === 'process_bom' || bomAction === 'replace') {
        bom.items = [];
      }

      const itemsToProcess = Array.isArray(newItems) ? newItems : [];
      const resolvedPromises = itemsToProcess.map(async (rawItem: any) => {
        const partName = String(rawItem?.part_name || rawItem?.name || rawItem?.title || rawItem?.handle || rawItem?.id || "").trim();
        const item = {
          ...rawItem,
          part_name: partName,
          name: partName,
          qty: Math.max(1, Number(rawItem?.qty ?? rawItem?.quantity ?? 1) || 1),
        };
        const cleanLookup = String(rawItem?.product_id || rawItem?.id || rawItem?.handle || partName)
          .split("\n")[0]
          .trim()
          .replace(/^(\d+)[xX\*]?\s+/, "")
          .replace(/^(QTY|Quantity|Part|Item):?\s+/i, "");

        if (!cleanLookup) {
          return { ...item, status: "not_found", product_id: null };
        }
        const hit = await resolveCatalogProduct(cleanLookup, cache);
        if (hit?.product) {
          const p = hit.product;
          return {
            ...item,
            product_id: p.id,
            handle: p.handle,
            matched_name: p.name,
            price: p.price,
            price_inr: p.price_inr ?? (parseFloat(String(p.price || "0").replace(/[^\d.]/g, "")) || 0),
            image: p.image || '',
            in_stock: p.in_stock,
            matched_via: hit.matchedVia,
            status: "found",
          };
        }
        return { ...item, status: "not_found", product_id: null };
      });
      const resolvedItems = (await Promise.all(resolvedPromises)).filter(Boolean);
      for (const nextIt of resolvedItems) {
        const matchIdx = bom.items.findIndex((existing: any) =>
          (nextIt.product_id && existing.product_id && String(existing.product_id) === String(nextIt.product_id)) ||
          (existing.part_name && nextIt.part_name && existing.part_name.toLowerCase() === nextIt.part_name.toLowerCase())
        );
        if (matchIdx >= 0 && bomAction === 'add') {
          bom.items[matchIdx] = {
            ...bom.items[matchIdx],
            ...nextIt,
            qty: (Number(bom.items[matchIdx].qty) || 1) + (Number(nextIt.qty) || 1),
          };
        } else {
          bom.items.push(nextIt);
        }
      }
      setStorageItem('ucp_product_cache', Object.fromEntries(cache));
    } else if (bomAction === 'remove') {
      const findBomIndex = (target: any): number => {
        const key = String(target?.product_id || target?.id || target?.handle || target?.part_name || target?.name || target?.title || '').trim().toLowerCase();
        if (!key) return -1;
        const exactIdx = bom.items.findIndex((it: any) =>
          (it.product_id && String(it.product_id).toLowerCase() === key) ||
          (it.handle && String(it.handle).toLowerCase() === key) ||
          (it.part_name && String(it.part_name).toLowerCase() === key) ||
          (it.name && String(it.name).toLowerCase() === key) ||
          (it.matched_name && String(it.matched_name).toLowerCase() === key)
        );
        if (exactIdx >= 0) return exactIdx;
        return bom.items.findIndex((it: any) => {
          const hay = `${it.handle || ''} ${it.part_name || ''} ${it.name || ''} ${it.matched_name || ''}`.toLowerCase();
          return hay.includes(key) || (it.part_name && key.includes(String(it.part_name).toLowerCase()));
        });
      };
      if (Number.isInteger(index)) {
        if (index < 1 || index > bom.items.length) {
          return { status: "error", message: `Invalid BOM index ${index}. Valid range: 1..${bom.items.length}.` };
        }
        bom.items.splice(index - 1, 1);
      } else {
        const targets = Array.isArray(newItems) && newItems.length > 0 ? newItems : [input];
        let removedCount = 0;
        for (const t of targets) {
          const idx = findBomIndex(t);
          if (idx >= 0) {
            bom.items.splice(idx, 1);
            removedCount++;
          }
        }
        if (removedCount === 0) {
          return { status: "error", message: `No matching BOM item found to remove. Valid index range: 1..${bom.items.length}.` };
        }
      }
    } else if (bomAction === 'update') {
      const findBomIndex = (target: any): number => {
        const key = String(target?.product_id || target?.id || target?.handle || target?.part_name || target?.name || target?.title || '').trim().toLowerCase();
        if (!key) return -1;
        const exactIdx = bom.items.findIndex((it: any) =>
          (it.product_id && String(it.product_id).toLowerCase() === key) ||
          (it.handle && String(it.handle).toLowerCase() === key) ||
          (it.part_name && String(it.part_name).toLowerCase() === key) ||
          (it.name && String(it.name).toLowerCase() === key) ||
          (it.matched_name && String(it.matched_name).toLowerCase() === key)
        );
        if (exactIdx >= 0) return exactIdx;
        return bom.items.findIndex((it: any) => {
          const hay = `${it.handle || ''} ${it.part_name || ''} ${it.name || ''} ${it.matched_name || ''}`.toLowerCase();
          return hay.includes(key) || (it.part_name && key.includes(String(it.part_name).toLowerCase()));
        });
      };
      if (Number.isInteger(index)) {
        if (index < 1 || index > bom.items.length) {
          return { status: "error", message: `Invalid BOM index ${index}. Valid range: 1..${bom.items.length}.` };
        }
        const update = newItems?.[0] || (input?.qty !== undefined ? { qty: input.qty, notes: input.notes } : null);
        if (!update) {
          return { status: "error", message: "manage_bom action='update' requires 'items' or 'qty'." };
        }
        const nextQty = update.qty !== undefined ? Number(update.qty) : Number(bom.items[index - 1].qty || 1);
        if (nextQty <= 0) {
          bom.items.splice(index - 1, 1);
        } else {
          const updName = update.part_name || update.name || update.title || bom.items[index - 1].part_name || bom.items[index - 1].name;
          bom.items[index - 1] = { ...bom.items[index - 1], ...update, qty: nextQty, part_name: updName, name: updName };
        }
      } else {
        const updates = Array.isArray(newItems) && newItems.length > 0 ? newItems : (input?.part_name || input?.name ? [input] : []);
        if (updates.length === 0) {
          return { status: "error", message: `manage_bom action='update' requires 'index' (1..${bom.items.length}) or 'items' with part_name.` };
        }
        let updatedCount = 0;
        for (const upd of updates) {
          const idx = findBomIndex(upd);
          if (idx >= 0) {
            const nextQty = upd.qty !== undefined ? Number(upd.qty) : Number(bom.items[idx].qty || 1);
            if (nextQty <= 0) {
              bom.items.splice(idx, 1);
            } else {
              const updName = upd.part_name || upd.name || upd.title || bom.items[idx].part_name || bom.items[idx].name;
              bom.items[idx] = { ...bom.items[idx], ...upd, qty: nextQty, part_name: updName, name: updName };
            }
            updatedCount++;
          }
        }
        if (updatedCount === 0) {
          return { status: "error", message: `No matching BOM item found to update. Valid index range: 1..${bom.items.length}.` };
        }
      }
    } else if (bomAction === 'clear') {
      bom.items = [];
      bom.raw_text = "";
      delete bom.source_file;
    }

    // Always keep raw_text as a clean derived view of items[] unless caller explicitly passed fresh raw_text
    if ((bomAction === 'add' || bomAction === 'replace' || bomAction === 'update' || bomAction === 'remove' || action === 'process_bom') && raw_text === undefined) {
      bom.raw_text = (bom.items || []).map((it: any) => `${it.qty || 1}x ${it.matched_name || it.part_name || it.name || 'Unknown'}`).join('\n');
    }

    if (bomAction !== 'get') {
      bom.updated_at = new Date().toISOString();
      await setProjectStorage('ucp_bom_manifest', bom, silent);
    }

    const bomFilePath = getProjectFilePath('ucp_bom_manifest');
    const foundCount = (bom.items || []).filter((i: any) => i.status === "found").length;
    const derivedRawText = (bom.items || []).map((it: any) => `${it.qty || 1}x ${it.matched_name || it.part_name || it.name || 'Unknown'}`).join('\n');

    // Auto-net BOM against owned Inventory (SSOT across ucp_baskets.Inventory + legacy ucp_user_inventory)
    const ssotBaskets = await getProjectStorage('ucp_baskets', {});
    const legacyInv = await getProjectStorage('ucp_user_inventory', { items: [] });
    const ownedItems = [
      ...(Array.isArray(ssotBaskets?.Inventory?.items) ? ssotBaskets.Inventory.items : []),
      ...(Array.isArray(legacyInv?.items) ? legacyInv.items : []),
    ];
    let grossTotalInr = 0;
    let netToBuyTotalInr = 0;
    const enrichedItems = (bom.items || []).map((it: any) => {
      const unitInr = typeof it.price_inr === "number" ? it.price_inr : (parseFloat(String(it.price || "0").replace(/[^\d.]/g, "")) || 0);
      const qty = Math.max(1, Number(it.qty || 1));
      const itKeys = [it.product_id, it.handle, it.matched_name, it.part_name, it.name].filter(Boolean).map((s: any) => String(s).toLowerCase());
      const ownedQty = ownedItems.reduce((sum: number, o: any) => {
        const oKeys = [o.product_id, o.product?.id, o.product?.handle, o.product?.name, o.part_name, o.name].filter(Boolean).map((s: any) => String(s).toLowerCase());
        return itKeys.some((k) => oKeys.includes(k)) ? sum + (Number(o.qty || 0) || 0) : sum;
      }, 0);
      const qtyToBuy = Math.max(0, qty - ownedQty);
      grossTotalInr += unitInr * qty;
      netToBuyTotalInr += unitInr * qtyToBuy;
      return { ...it, price_inr: unitInr, owned_qty: ownedQty, qty_to_buy: qtyToBuy };
    });
    const verifiedAt = new Date().toISOString();

    const notFoundCount = enrichedItems.length - foundCount;
    const totalsComplete = notFoundCount === 0;
    const pricingMeta = {
      not_found_count: notFoundCount,
      totals_complete: totalsComplete,
      pricing_status: totalsComplete ? "complete" : "provisional",
      ...(notFoundCount > 0
        ? { warning: `${notFoundCount} BOM item(s) could not be matched in catalog (priced at ₹0); totals are provisional until resolved.` }
        : {}),
      ...(bom.source_file ? { source_file: bom.source_file } : {}),
    };

    if (bomAction === 'get') {
      const header = "IDX | PART | QTY | OWNED | TO_BUY | UNIT_INR | STATUS | HANDLE\n";
      const rows = enrichedItems.map((it: any, i: number) =>
        `${i + 1} | ${it.matched_name || it.part_name || it.name || 'Unknown'} | ${it.qty} | ${it.owned_qty} | ${it.qty_to_buy} | ${it.price_inr} | ${it.status || 'unknown'} | ${it.handle || it.product_id || '---'}`
      ).join('\n');
      return {
        status: "success",
        output: {
          total_items: enrichedItems.length,
          found_count: foundCount,
          ...pricingMeta,
          gross_total_inr: Number(grossTotalInr.toFixed(2)),
          net_to_buy_total_inr: Number(netToBuyTotalInr.toFixed(2)),
          live_verified_at: verifiedAt,
          bom_file_path: bomFilePath,
          raw_text: derivedRawText.slice(0, 4000),
          table: header + rows,
          items: enrichedItems
        }
      };
    }

    return {
      status: "success",
      message: `BOM ${bomAction || "processed"} (Total: ${enrichedItems.length}, Resolved: ${foundCount}, Gross: ₹${grossTotalInr.toFixed(0)}, Net to buy: ₹${netToBuyTotalInr.toFixed(0)}${totalsComplete ? "" : " [PROVISIONAL: unmatched items priced at ₹0]"})`,
      output: {
        total_items: enrichedItems.length,
        found_count: foundCount,
        ...pricingMeta,
        gross_total_inr: Number(grossTotalInr.toFixed(2)),
        net_to_buy_total_inr: Number(netToBuyTotalInr.toFixed(2)),
        live_verified_at: verifiedAt,
        bom_file_path: bomFilePath,
        items: enrichedItems
      }
    };
  }

  // --- TOOL: AGENT PARSE BOM (LLM EMULATION) ---
  if (action === 'agent_parse_bom') {
    const text = input.bom_text || '';
    const lines = text.split('\n').filter((l: string) => l.trim());
    const items = lines.map((line: string) => {
      const match = line.match(/^(\d+)[xX]?\s+(.+)$/) || [null, "1", line.trim()];
      return {
        part_name: match[2],
        qty: parseInt(match[1] || "1", 10)
      };
    });
    return { status: "success", output: { items } };
  }

  return null;
}
