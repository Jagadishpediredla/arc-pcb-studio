export type ArcTierKind = 'comet' | 'cosmos' | 'stellar' | 'pulsar';

export interface ArcTierModelDef {
    id: string;
    name: string;
    tag: string;
    kind: ArcTierKind;
    section: 'comet' | 'intelligence';
    description: string;
    tagClassName: string;
    selectedCardClassName: string;
    accentDotClassName: string;
}

export const ARC_TIER_MODELS: ArcTierModelDef[] = [
    {
        id: 'arc-pulsar',
        name: 'ARC Pulsar',
        tag: 'FLAGSHIP TIER',
        kind: 'pulsar',
        section: 'intelligence',
        description: 'Deep reasoning, complex engineering, autonomous agentic tasks.',
        tagClassName: 'text-amber-300 bg-amber-500/15 ring-amber-400/30',
        selectedCardClassName: 'bg-amber-500/[0.12] ring-amber-400/55 shadow-[0_0_22px_rgba(251,191,36,0.16)]',
        accentDotClassName: 'bg-amber-400',
    },
    {
        id: 'arc-stellar',
        name: 'ARC Stellar',
        tag: 'ADVANCED TIER',
        kind: 'stellar',
        section: 'intelligence',
        description: 'Strong coding, analysis, reasoning and complex problem solving.',
        tagClassName: 'text-purple-300 bg-purple-500/15 ring-purple-400/25',
        selectedCardClassName: 'bg-purple-500/[0.13] ring-purple-400/55 shadow-[0_0_20px_rgba(192,132,252,0.16)]',
        accentDotClassName: 'bg-purple-400',
    },
    {
        id: 'arc-cosmos',
        name: 'ARC Cosmos',
        tag: 'STANDARD TIER',
        kind: 'cosmos',
        section: 'intelligence',
        description: 'Balanced everyday AI for coding, research and assistance.',
        tagClassName: 'text-indigo-300 bg-indigo-500/15 ring-indigo-400/25',
        selectedCardClassName: 'bg-indigo-500/[0.13] ring-indigo-400/55 shadow-[0_0_20px_rgba(129,140,248,0.14)]',
        accentDotClassName: 'bg-indigo-400',
    },
    {
        id: 'arc-comet',
        name: 'ARC Comet',
        tag: 'FAST TIER',
        kind: 'comet',
        section: 'comet',
        description: 'Quick responses, simple coding, low-latency tasks.',
        tagClassName: 'text-sky-300 bg-sky-500/15 ring-sky-400/25',
        selectedCardClassName: 'bg-sky-500/[0.13] ring-sky-400/55 shadow-[0_0_20px_rgba(56,189,248,0.14)]',
        accentDotClassName: 'bg-sky-400',
    },
];

const ARC_TIER_IDS = new Set(ARC_TIER_MODELS.map((m) => m.id));

export function isArcTierModelId(modelId?: string | null): boolean {
    return Boolean(modelId && ARC_TIER_IDS.has(modelId.trim()));
}

export function getArcTierModel(modelId?: string | null): ArcTierModelDef | undefined {
    if (!modelId) return undefined;
    const norm = modelId.trim().toLowerCase();
    return ARC_TIER_MODELS.find((m) => m.id === norm);
}

export function resolveModelDisplayName(
    selectedModel: string,
    availableModels: Array<{ id: string; name: string }>
): string {
    const tier = getArcTierModel(selectedModel);
    if (tier) return tier.name;
    const raw = availableModels.find((m) => m.id === selectedModel)?.name || selectedModel || 'Model';
    return raw.replace(/\s*\([^)]*\)/g, '').trim() || raw;
}
