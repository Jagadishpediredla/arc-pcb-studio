import React from 'react';
import { AGUI_REGISTRY } from '../AGUI_Registry';

interface AGUIRendererProps {
  content: string;
}

export const AGUIRenderer: React.FC<AGUIRendererProps> = ({ content }) => {
  let schema: { type: string; props: any } | null = null;

  try {
    schema = JSON.parse(content);
  } catch (e) {
    return (
      <div className="p-3 my-2 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-[10px] font-sans whitespace-pre-wrap">
        AGUI Parse Error: Invalid JSON
        <div className="mt-1 opacity-60">{content}</div>
      </div>
    );
  }

  if (!schema || !schema.type) {
    return (
      <div className="p-3 my-2 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-[10px] font-sans">
        AGUI Warning: Missing type in schema
      </div>
    );
  }

  const Component = AGUI_REGISTRY[schema.type.toLowerCase()];

  if (!Component) {
    return (
      <div className="p-3 my-2 rounded-xl bg-white/5 border border-white/10 text-white/40 text-[10px] font-sans italic">
        AGUI: Unknown component type "{schema.type}"
      </div>
    );
  }

  return (
    <div className="agui-block-container my-4 transform transition-all animate-in fade-in zoom-in-95 duration-300">
      <Component {...(schema.props || {})} />
    </div>
  );
};

export default AGUIRenderer;
