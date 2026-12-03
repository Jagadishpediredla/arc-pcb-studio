/**
 * canonicalAgentNames.ts
 *
 * Single source of truth for Arc IDE agent identities, display labels,
 * session IDs, and tool namespaces. Prevents duplicate aliases or mixed
 * storefront/tile names across chat UI, session explorer, and MCP tools.
 */

export type CanonicalSpecialistId = 'SHOPPEE' | 'PICO' | 'OFFICE';

export interface CanonicalAgentMeta {
  readonly id: CanonicalSpecialistId;
  readonly namespace: 'shoppee' | 'pico' | 'office';
  readonly displayName: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly icon: string;
  readonly explorerIcon: string;
  readonly color: string;
  readonly tileId: 'extensions' | 'circuit' | 'office';
  readonly description: string;
}

export const MAIN_AGENT_META = {
  id: 'MAIN' as const,
  displayName: 'Arc Agent',
  icon: 'smart_toy',
  color: 'text-blue-400',
} as const;

export const CANONICAL_SPECIALIST_IDS: readonly CanonicalSpecialistId[] = [
  'SHOPPEE',
  'PICO',
  'OFFICE',
] as const;

export const CANONICAL_SPECIALIST_NAMESPACES: readonly ('shoppee' | 'pico' | 'office')[] = [
  'shoppee',
  'pico',
  'office',
] as const;

export const CANONICAL_AGENTS: Record<CanonicalSpecialistId, CanonicalAgentMeta> = {
  SHOPPEE: {
    id: 'SHOPPEE',
    namespace: 'shoppee',
    displayName: 'Shoppee Agent',
    sessionId: 'spec_shoppee_primary',
    projectId: 'global::__shoppee__',
    icon: 'shopping_bag',
    explorerIcon: 'shopping_bag',
    color: 'text-amber-400',
    tileId: 'extensions',
    description: 'Shoppee Agent — Component procurement, pricing, BOM verification, and inventory',
  },
  PICO: {
    id: 'PICO',
    namespace: 'pico',
    displayName: 'Pico',
    sessionId: 'spec_pico_arc_circuit_primary',
    projectId: 'global::__arc_circuit_pico__',
    icon: 'memory',
    explorerIcon: 'developer_board',
    color: 'text-cyan-400',
    tileId: 'circuit',
    description: 'Pico — Native KiCad ECAD schematics, PCB layout, 3D/2D export, netlists, ERC & DRC',
  },
  OFFICE: {
    id: 'OFFICE',
    namespace: 'office',
    displayName: 'Office Agent',
    sessionId: 'spec_office_primary',
    projectId: 'global::__office__',
    icon: 'description',
    explorerIcon: 'article',
    color: 'text-blue-400',
    tileId: 'office',
    description: 'Office Agent — Docs, Sheets, Slides, and PDF automation',
  },
};

export function normalizeCanonicalSpecialist(specialist?: string | null): CanonicalSpecialistId | null {
  const upper = (specialist || '').trim().toUpperCase();
  if (upper === 'SHOPPEE' || upper === 'PICO' || upper === 'OFFICE') {
    return upper;
  }
  return null;
}

export function getCanonicalAgentMeta(specialist?: string | null): CanonicalAgentMeta | null {
  const key = normalizeCanonicalSpecialist(specialist);
  return key ? CANONICAL_AGENTS[key] : null;
}
