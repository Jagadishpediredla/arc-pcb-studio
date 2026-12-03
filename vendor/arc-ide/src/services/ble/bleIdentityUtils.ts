import { PairedDeviceEntry } from './bleTypes';

export function extractMacSuffix(name?: string | null): string | null {
  const trimmed = (name || '').trim();
  const match = trimmed.match(/-([0-9A-F]{4})$/i);
  return match ? match[1].toUpperCase() : null;
}

export function namesMatchBle(a?: string | null, b?: string | null): boolean {
  const na = (a || '').trim().toLowerCase();
  const nb = (b || '').trim().toLowerCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = extractMacSuffix(na);
  const sb = extractMacSuffix(nb);
  if (sa && sb && sa === sb) return true;
  if (na.startsWith(`${nb}-`) && /^[0-9a-f]{4}$/i.test(na.slice(nb.length + 1))) return true;
  if (nb.startsWith(`${na}-`) && /^[0-9a-f]{4}$/i.test(nb.slice(na.length + 1))) return true;
  return false;
}

export function isSamePhysicalBleChip(
  a: Partial<PairedDeviceEntry>,
  b: Partial<PairedDeviceEntry>
): boolean {
  const addrA = (a.address || '').trim().toUpperCase();
  const addrB = (b.address || '').trim().toUpperCase();
  if (addrA && addrB && addrA !== '00:00:00:00:00:00' && addrA === addrB) {
    return true;
  }
  const serA = (a.usbSerial || '').trim().toUpperCase();
  const serB = (b.usbSerial || '').trim().toUpperCase();
  if (serA && serB && serA === serB) {
    return true;
  }
  return namesMatchBle(a.name, b.name);
}

export function pickCanonicalBleName(a?: string, b?: string): string {
  const na = (a || '').trim();
  const nb = (b || '').trim();
  const aHasSuffix = Boolean(extractMacSuffix(na));
  const bHasSuffix = Boolean(extractMacSuffix(nb));
  if (bHasSuffix && !aHasSuffix) return nb;
  if (aHasSuffix && !bHasSuffix) return na;
  return nb || na;
}

export function deduplicatePairedEntries(entries: PairedDeviceEntry[]): PairedDeviceEntry[] {
  const merged: PairedDeviceEntry[] = [];
  for (const item of entries) {
    if (!item || !item.name) continue;
    const existing = merged.find(e => isSamePhysicalBleChip(e, item));
    if (existing) {
      const bestName = pickCanonicalBleName(existing.name, item.name);
      existing.name = bestName;
      existing.id = bestName;
      if (item.pass) existing.pass = item.pass;
      if (item.address && item.address !== '00:00:00:00:00:00') existing.address = item.address;
      if (item.fqbn) existing.fqbn = item.fqbn;
      if (item.board) existing.board = item.board;
      if (item.comPort) existing.comPort = item.comPort;
      if (item.usbSerial) existing.usbSerial = item.usbSerial;
      if (item.vendorId) existing.vendorId = item.vendorId;
      if (item.productId) existing.productId = item.productId;
      if ((item.lastSeen || 0) > (existing.lastSeen || 0)) {
        existing.lastSeen = item.lastSeen;
      }
    } else {
      merged.push({
        ...item,
        id: item.name,
        name: item.name.trim()
      });
    }
  }
  return merged;
}
