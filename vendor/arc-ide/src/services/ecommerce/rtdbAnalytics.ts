import { FulfillmentOrder, UserOrderStats, ComponentOrderStats } from "./types";

export function isOrderToday(dateStr: string): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() &&
         d.getMonth() === now.getMonth() &&
         d.getDate() === now.getDate();
}

export function isOrderYesterday(dateStr: string): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  const yest = new Date();
  yest.setDate(yest.getDate() - 1);
  return d.getFullYear() === yest.getFullYear() &&
         d.getMonth() === yest.getMonth() &&
         d.getDate() === yest.getDate();
}

export function isOrderLastWeek(dateStr: string): boolean {
  if (!dateStr) return false;
  const d = new Date(dateStr).getTime();
  const weekAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);
  return d >= weekAgo;
}

export function filterOrdersByDate(
  orders: FulfillmentOrder[],
  timeframe: "ALL" | "TODAY" | "YESTERDAY" | "WEEK"
): FulfillmentOrder[] {
  if (timeframe === "ALL") return orders;
  if (timeframe === "TODAY") return orders.filter(o => isOrderToday(o.date));
  if (timeframe === "YESTERDAY") return orders.filter(o => isOrderYesterday(o.date));
  if (timeframe === "WEEK") return orders.filter(o => isOrderLastWeek(o.date));
  return orders;
}

export function computeOrdersPerUser(orders: FulfillmentOrder[]): UserOrderStats[] {
  const map = new Map<string, UserOrderStats>();
  orders.forEach(o => {
    const key = o.shippingAddress?.phone || o.userId || o.orderId;
    const existing = map.get(key);
    const spent = o.total || 0;
    if (existing) {
      existing.orderCount += 1;
      existing.totalSpent += spent;
      if (new Date(o.date).getTime() > new Date(existing.lastOrderDate).getTime()) {
        existing.lastOrderDate = o.date;
      }
    } else {
      map.set(key, {
        userId: o.userId || key,
        name: o.shippingAddress?.fullName || o.userDisplayName || "Customer",
        email: o.userEmail || "Google Account",
        phone: o.shippingAddress?.phone || o.phone || "N/A",
        city: o.shippingAddress?.city || "India",
        orderCount: 1,
        totalSpent: spent,
        lastOrderDate: o.date
      });
    }
  });
  return Array.from(map.values()).sort((a, b) => b.totalSpent - a.totalSpent);
}

export function computeMostOrderedComponents(orders: FulfillmentOrder[]): ComponentOrderStats[] {
  const map = new Map<string, ComponentOrderStats>();
  orders.forEach(order => {
    (order.items || []).forEach(item => {
      const key = item.variantId || item.id || item.title;
      const existing = map.get(key);
      const qty = item.qty || 1;
      const unitPrice = item.numericPrice || (parseFloat(item.price.replace(/[^\d.]/g, "")) || 0);
      const itemRev = unitPrice * qty;

      if (existing) {
        existing.totalQuantity += qty;
        existing.totalRevenue += itemRev;
        existing.orderOccurrences += 1;
      } else {
        map.set(key, {
          id: item.id,
          variantId: item.variantId,
          title: item.title,
          image: item.image,
          totalQuantity: qty,
          totalRevenue: itemRev,
          unitPrice,
          orderOccurrences: 1
        });
      }
    });
  });
  return Array.from(map.values()).sort((a, b) => b.totalQuantity - a.totalQuantity);
}
