/**
 * Production TTL + LRU + in-flight deduplication cache for read-only ECAD tools.
 * Eliminates repeated multi-second KiCad library/CLI/netlist scans while
 * invalidating project-scoped caches immediately on any schematic/PCB mutation.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const LIB_CACHE_TTL_MS = 5 * 60 * 1000;
const LIB_CACHE_MAX_ENTRIES = 300;

const PROJECT_READ_TTL_MS = 30 * 1000;
const PROJECT_READ_MAX_ENTRIES = 96;

const DEP_CHECK_TTL_MS = 5 * 60 * 1000;

const LIBRARY_MCP_TOOLS = new Set([
  'kicad_search_symbols',
  'kicad_search_footprints',
  'kicad_get_symbol_info',
]);

const PROJECT_READ_MCP_TOOLS = new Set([
  'kicad_get_schematic_summary',
  'kicad_list_nets',
]);

export const ECAD_NETS_READ_ACTIONS = new Set([
  'overview',
  'summary',
  'list',
  'inspect',
  'component',
  'between',
  'node',
  'point',
  'junction',
  'unconnected',
  'verify_schematic',
  'verify_parity',
]);

const libCache = new Map<string, CacheEntry<string>>();
const projectMcpCache = new Map<string, CacheEntry<string>>();
const netsReadCache = new Map<string, CacheEntry<any>>();
const inflight = new Map<string, Promise<any>>();

let depCache: CacheEntry<any> | null = null;
let depInflight: Promise<any> | null = null;

function stableSerialize(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableSerialize).join(',') + ']';
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableSerialize(obj[k])).join(',') + '}';
}

function getLru<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    map.delete(key);
    return undefined;
  }
  // Refresh LRU recency
  map.delete(key);
  map.set(key, hit);
  return hit.value;
}

function setLru<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number, maxEntries: number): void {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function isErrorText(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;
  if (/^Error\b/i.test(trimmed)) return true;
  if (trimmed.startsWith('{') && /"error"\s*:/.test(trimmed) && /"ok"\s*:\s*false/.test(trimmed)) return true;
  return false;
}

export async function cachedEcadDependencyCheck<T>(
  loader: () => Promise<T>,
  forceRefresh = false,
): Promise<T> {
  if (!forceRefresh && depCache && Date.now() <= depCache.expiresAt) {
    return depCache.value as T;
  }
  if (!forceRefresh && depInflight) {
    return depInflight as Promise<T>;
  }
  const promise = loader()
    .then((result) => {
      if (result && typeof result === 'object') {
        depCache = { value: result, expiresAt: Date.now() + DEP_CHECK_TTL_MS };
      }
      return result;
    })
    .finally(() => {
      if (depInflight === promise) depInflight = null;
    });
  depInflight = promise;
  return promise;
}

export function invalidateEcadDependencyCache(): void {
  depCache = null;
}

export async function cachedKicadMcpRead(
  toolName: string,
  cleanArgs: Record<string, any>,
  loader: () => Promise<string>,
): Promise<string> {
  const isLib = LIBRARY_MCP_TOOLS.has(toolName);
  const isProjRead = PROJECT_READ_MCP_TOOLS.has(toolName) && !cleanArgs?.run_erc;
  if (!isLib && !isProjRead) {
    return loader();
  }

  const targetMap = isLib ? libCache : projectMcpCache;
  const ttlMs = isLib ? LIB_CACHE_TTL_MS : PROJECT_READ_TTL_MS;
  const maxEntries = isLib ? LIB_CACHE_MAX_ENTRIES : PROJECT_READ_MAX_ENTRIES;
  const key = `mcp:${toolName}:${stableSerialize(cleanArgs)}`;

  const cached = getLru(targetMap, key);
  if (cached !== undefined) {
    return cached;
  }

  const pending = inflight.get(key);
  if (pending) {
    return pending as Promise<string>;
  }

  const promise = loader()
    .then((res) => {
      if (typeof res === 'string' && !isErrorText(res)) {
        setLru(targetMap, key, res, ttlMs, maxEntries);
      }
      return res;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

export async function cachedEcadNetsRead<T>(
  rawParams: Record<string, any>,
  loader: () => Promise<T>,
): Promise<T> {
  const action = String(rawParams?.action || 'overview').trim().toLowerCase();
  if (!ECAD_NETS_READ_ACTIONS.has(action) || rawParams?.force_refresh === true) {
    return loader();
  }

  const key = `nets:${stableSerialize(rawParams)}`;
  const cached = getLru(netsReadCache, key);
  if (cached !== undefined) {
    return cached as T;
  }

  const pending = inflight.get(key);
  if (pending) {
    return pending as Promise<T>;
  }

  const promise = loader()
    .then((res: any) => {
      const isWrapperErr =
        Boolean(res?.__rawError) ||
        (typeof res?.__rawString === 'string' && isErrorText(res.__rawString));
      if (res && typeof res === 'object' && !isWrapperErr && res.ok !== false && !res.error) {
        setLru(netsReadCache, key, res, PROJECT_READ_TTL_MS, PROJECT_READ_MAX_ENTRIES);
      }
      return res as T;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

const inspectSchCache = new Map<string, CacheEntry<any>>();

export async function cachedEcadInspectSchematic<T>(
  schPath: string | undefined,
  loader: () => Promise<T>,
): Promise<T> {
  if (!schPath) return loader();
  const key = `inspect_sch:${schPath.replace(/\\/g, '/').toLowerCase()}`;
  const cached = getLru(inspectSchCache, key);
  if (cached !== undefined) {
    return cached as T;
  }
  const pending = inflight.get(key);
  if (pending) {
    return pending as Promise<T>;
  }
  const promise = loader()
    .then((res: any) => {
      if (res && typeof res === 'object' && Array.isArray(res.components) && !res.error) {
        setLru(inspectSchCache, key, res, PROJECT_READ_TTL_MS, PROJECT_READ_MAX_ENTRIES);
      }
      return res as T;
    })
    .finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

export function invalidateEcadProjectReadCache(): void {
  projectMcpCache.clear();
  netsReadCache.clear();
  inspectSchCache.clear();
}

export function isEcadProjectFilePath(filePath?: string | null): boolean {
  if (!filePath || typeof filePath !== 'string') return false;
  return /\.(kicad_sch|kicad_pcb|kicad_pro)$/i.test(filePath) || /(?:^|[\\/])kicad\.json$/i.test(filePath);
}

export function clearAllEcadToolCaches(): void {
  libCache.clear();
  projectMcpCache.clear();
  netsReadCache.clear();
  inspectSchCache.clear();
  inflight.clear();
  depCache = null;
  depInflight = null;
}
