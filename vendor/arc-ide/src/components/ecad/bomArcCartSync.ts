/**
 * Duplicate-aware local ARC Electronics cart synchronization & BOM Manager upload.
 * Reads the user's local cart copy (`arc_web_cart` / `ucp_cart_items`) to avoid
 * adding duplicate components and syncs delta quantities cleanly.
 */
import type { NormalizedProduct } from '../../services/ecommerce/catalog';
import { executeUcpAction } from '../ArcWorld/storefront/services/api';
import type { CartItem } from '../electronics/web/storefrontTypes';
import type { EcadProjectInfo } from '../../stores/ecadStore';
import type { BomRow } from './bomDataModel';
import { buildBomFileBaseName } from './bomDataModel';
import type { ArcBomMatch } from './bomArcMatcher';

export interface DuplicateSafeCartPlanItem {
    row: BomRow;
    product: NormalizedProduct;
    requiredQty: number;
    existingInCart: number;
    deltaToAdd: number;
    alreadySatisfied: boolean;
}

export interface CartSyncOutcome {
    addedLineCount: number;
    addedUnitCount: number;
    skippedAlreadyInCart: number;
    cart: CartItem[];
}

function normalizeTitle(t: unknown): string {
    return String(t || '').replace(/[\[\]]/g, '').trim().toLowerCase();
}

// --- DUPLICATE-AWARE LOCAL ARC ELECTRONICS CART INTEGRATION ---

export function matchesLocalCartItem(item: CartItem, prod: NormalizedProduct | any): boolean {
    if (!item || !prod) return false;
    const prodIds = [prod.id, prod.product_id, prod.variantId, prod.variant_id, prod.handle, prod.sku]
        .filter(Boolean)
        .map((x) => String(x).trim());
    const itemIds = [item.id, item.variantId, (item as any).handle, item.sku]
        .filter(Boolean)
        .map((x) => String(x).trim());
    if (prodIds.some((id) => itemIds.includes(id))) return true;
    const pTitle = normalizeTitle(prod.title || prod.name);
    const iTitle = normalizeTitle(item.title);
    return Boolean(pTitle && iTitle && pTitle === iTitle);
}

export function readLocalArcCart(): CartItem[] {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
    try {
        const raw = localStorage.getItem('arc_web_cart');
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;

        // Fallback check on legacy UCP cart mirror if arc_web_cart is empty
        const ucpRaw = localStorage.getItem('ucp_cart_items');
        const ucpParsed = ucpRaw ? JSON.parse(ucpRaw) : [];
        if (Array.isArray(ucpParsed) && ucpParsed.length > 0) {
            return ucpParsed.map((it: any) => ({
                id: String(it.id || it.product?.id || ''),
                variantId: String(it.product?.variantId || it.id || ''),
                sku: String(it.product?.sku || ''),
                title: String(it.product?.title || it.title || 'Component'),
                price: String(it.product?.price || '₹0'),
                numericPrice: Number(it.product?.numericPrice || 0),
                baseNumericPrice: Number(it.product?.numericPrice || 0),
                qty: Number(it.qty || it.quantity || 1),
                image: String(it.product?.image || ''),
                link: String(it.product?.link || ''),
                inStock: true,
            }));
        }
    } catch {
        // ignore corrupt localStorage
    }
    return [];
}

export function getCartQtyForProduct(product: NormalizedProduct | undefined, cart: CartItem[]): number {
    if (!product) return 0;
    return cart.reduce((sum, item) => (matchesLocalCartItem(item, product) ? sum + (Number(item.qty) || 0) : sum), 0);
}

export function planDuplicateSafeCartAdds(
    entries: Array<{ row: BomRow; product: NormalizedProduct }>,
    currentCart: CartItem[]
): DuplicateSafeCartPlanItem[] {
    // Accumulate required qty if multiple BOM rows resolve to the same ARC product SKU
    const simulatedCartQty = new Map<string, number>();
    return entries.map(({ row, product }) => {
        const key = String(product.id || product.handle || product.title);
        const existingInCart = simulatedCartQty.has(key)
            ? (simulatedCartQty.get(key) as number)
            : getCartQtyForProduct(product, currentCart);
        const requiredQty = Math.max(1, row.qty);
        const deltaToAdd = Math.max(0, requiredQty - existingInCart);
        simulatedCartQty.set(key, existingInCart + deltaToAdd);
        return {
            row,
            product,
            requiredQty,
            existingInCart,
            deltaToAdd,
            alreadySatisfied: deltaToAdd === 0,
        };
    });
}

export async function addMatchedItemsToArcCart(
    entries: Array<{ row: BomRow; product: NormalizedProduct }>
): Promise<CartSyncOutcome> {
    const currentCart = readLocalArcCart();
    const plan = planDuplicateSafeCartAdds(entries, currentCart);

    let nextCart = [...currentCart];
    let addedLineCount = 0;
    let addedUnitCount = 0;
    let skippedAlreadyInCart = 0;
    const newlyTouchedIds: string[] = [];
    const ucpAdds: Array<{ product_id: string; qty: number }> = [];

    for (const step of plan) {
        if (step.alreadySatisfied || step.deltaToAdd <= 0) {
            skippedAlreadyInCart += 1;
            continue;
        }
        const prod = step.product;
        const prodId = String(prod.id || prod.variantId || prod.handle);
        const existingIdx = nextCart.findIndex((item) => matchesLocalCartItem(item, prod));

        if (existingIdx >= 0) {
            const targetId = nextCart[existingIdx].id;
            nextCart = nextCart.map((item, idx) =>
                idx === existingIdx ? { ...item, qty: (Number(item.qty) || 0) + step.deltaToAdd } : item
            );
            newlyTouchedIds.push(targetId);
        } else {
            nextCart.push({
                id: prodId,
                variantId: prod.variantId || prodId,
                sku: prod.sku || '',
                title: prod.title,
                price: prod.price || `₹${prod.numericPrice}`,
                numericPrice: prod.numericPrice || 0,
                baseNumericPrice: prod.baseNumericPrice || prod.numericPrice || 0,
                qty: step.deltaToAdd,
                image: prod.image || prod.images?.[0] || '',
                link: prod.link || '',
                inStock: prod.inStock !== false,
            });
            newlyTouchedIds.push(prodId);
        }

        addedLineCount += 1;
        addedUnitCount += step.deltaToAdd;
        ucpAdds.push({ product_id: prodId, qty: step.deltaToAdd });
    }

    if (addedUnitCount > 0 && typeof window !== 'undefined') {
        try {
            localStorage.setItem('arc_web_cart', JSON.stringify(nextCart));
            const rawSel = localStorage.getItem('arc_web_cart_selected');
            const prevSel: string[] = rawSel ? JSON.parse(rawSel) : [];
            const mergedSel = Array.from(new Set([...(Array.isArray(prevSel) ? prevSel : []), ...newlyTouchedIds]));
            localStorage.setItem('arc_web_cart_selected', JSON.stringify(mergedSel));
        } catch {
            // ignore storage quota errors
        }
        window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: { cart: nextCart } }));

        // Mirror to UCP project basket (skip_event avoids double-add if storefront is mounted)
        executeUcpAction('add_to_cart', {
            basket_name: 'Main',
            items: ucpAdds,
            skip_event: true,
        }).catch(() => {});
    }

    return {
        addedLineCount,
        addedUnitCount,
        skippedAlreadyInCart,
        cart: nextCart,
    };
}

export async function sendBomToArcBomManager(
    project: EcadProjectInfo | null,
    rows: BomRow[],
    matches: Record<string, ArcBomMatch>
): Promise<{ status: string; message?: string }> {
    const fileName = `${buildBomFileBaseName(project)}.xlsx`;
    const items = rows.map((row) => {
        const m = matches[row.key];
        return {
            part_name: row.displayName,
            name: row.displayName,
            qty: row.qty,
            designator: row.refs.join(', '),
            mpn: row.value,
            notes: `${row.libId || row.shortLibId} | ${row.shortFootprint}`,
            ...(m?.product?.id ? { product_id: m.product.id, handle: m.product.handle } : {}),
        };
    });

    const res = await executeUcpAction('manage_bom', {
        action: 'replace',
        items,
        source_file: {
            file_name: fileName,
            file_type: 'ecad_bom',
            uploaded_at: new Date().toISOString(),
            row_count: rows.length,
        },
    });

    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-open-bom', {}));
    }
    return res;
}
