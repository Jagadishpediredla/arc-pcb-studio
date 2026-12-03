import type { McadPartMeta } from './mcadMeshBatcher';

export interface MentionMcadPartInput {
  part: McadPartMeta;
  modelUrl?: string | null;
  assemblyDimensions?: { x: number; y: number; z: number } | null;
  customPrompt?: string;
}

export function mentionMcadPartToArc(input: MentionMcadPartInput): void {
  if (typeof window === 'undefined') return;
  const { part, modelUrl, assemblyDimensions, customPrompt } = input;

  const dims = `${part.size.x.toFixed(1)} × ${part.size.y.toFixed(1)} × ${part.size.z.toFixed(1)} mm`;
  const center = `(${part.center.x.toFixed(1)}, ${part.center.y.toFixed(1)}, ${part.center.z.toFixed(1)}) mm`;
  const asmText = assemblyDimensions
    ? ` | Assembly: ${assemblyDimensions.x} × ${assemblyDimensions.y} × ${assemblyDimensions.z} mm`
    : '';

  const contextValue = [
    customPrompt ? customPrompt.trim() : `Inspect or modify CAD part "${part.name}" (${part.role}).`,
    `Part Bounds: ${dims}, Center: ${center}${asmText}`,
    modelUrl && !modelUrl.startsWith('blob:') ? `Model: ${modelUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  window.dispatchEvent(new CustomEvent('arc-open-chat'));
  window.dispatchEvent(
    new CustomEvent('mention-to-ai', {
      detail: {
        type: 'mcad-part',
        label: part.name,
        source: 'mcad',
        icon: 'view_in_ar',
        color: '#38BDF8',
        value: contextValue,
      },
    })
  );
}
