import React from 'react';
import { BaseEdge, EdgeProps, getSmoothStepPath, useReactFlow, useStore, EdgeLabelRenderer } from '@xyflow/react';

export function CustomEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  sourceHandleId,
  targetHandleId,
  style,
  markerEnd,
  data,
  selected,
  animated
}: EdgeProps) {
  const { setEdges } = useReactFlow();
  const zoom = useStore((s) => s.transform[2]);
  
  // Use independent X and Y offsets. Fallback to older 'offset' if it exists.
  const offsetX = (data?.offsetX as number) ?? (data?.offset as number) ?? 0;
  const offsetY = (data?.offsetY as number) ?? (data?.offset as number) ?? 0;
  
  // Strict 90-degree orthogonal Manhattan route (borderRadius: 0 ensures pure perpendicular turns)
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 0,
    centerX: (sourceX + targetX) / 2 + offsetX,
    centerY: (sourceY + targetY) / 2 + offsetY,
  });

  const handlePointerDown = (e: React.PointerEvent<SVGPathElement | SVGCircleElement>) => {
    e.stopPropagation();
    
    // Select this edge
    setEdges((eds) => eds.map(edge => ({
      ...edge,
      selected: edge.id === id ? true : false
    })));

    const startX = e.clientX;
    const startY = e.clientY;
    const startOffsetX = offsetX;
    const startOffsetY = offsetY;
    let dir: 'h' | 'v' | null = null;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const currentX = moveEvent.clientX;
      const currentY = moveEvent.clientY;
      const dx = (currentX - startX) / zoom;
      const dy = (currentY - startY) / zoom;
      
      // Dynamic detection of drag direction
      if (!dir) {
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
        }
      }

      if (dir === 'h') {
        const snappedOffset = Math.round((startOffsetX + dx) / 10) * 10;
        setEdges((eds) => eds.map(edge => edge.id === id ? { ...edge, data: { ...edge.data, offsetX: snappedOffset } } : edge));
      } else if (dir === 'v') {
        const snappedOffset = Math.round((startOffsetY + dy) / 10) * 10;
        setEdges((eds) => eds.map(edge => edge.id === id ? { ...edge, data: { ...edge.data, offsetY: snappedOffset } } : edge));
      }
    };
    
    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
    
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  };

  return (
    <>
      <BaseEdge 
        id={id}
        path={edgePath} 
        markerEnd={markerEnd} 
        style={{
          ...style,
          strokeWidth: selected ? 3.5 : 2,
          filter: selected ? 'drop-shadow(0px 0px 8px rgba(59, 130, 246, 0.8))' : 'drop-shadow(0px 1px 2px rgba(0,0,0,0.4))',
          strokeDasharray: animated ? '4 4' : 'none',
          animation: animated ? 'dashdraw 2.5s linear infinite' : 'none',
          opacity: (data as any)?.isDimmed ? 0.15 : 1,
          stroke: (data as any)?.isDimmed ? '#475569' : style?.stroke
        }} 
      />
      <path
        d={edgePath}
        fill="none"
        strokeOpacity={0}
        strokeWidth={10}
        className="react-flow__edge-interaction"
        onPointerDown={handlePointerDown}
        style={{ cursor: 'pointer', pointerEvents: 'stroke' }}
      />
      {selected && (
        <>
          <circle 
            cx={labelX} 
            cy={labelY} 
            r={5} 
            fill="#3b82f6" 
            stroke="#ffffff"
            strokeWidth={2}
            style={{ cursor: 'move', pointerEvents: 'all' }}
            onPointerDown={handlePointerDown}
          />
          <EdgeLabelRenderer>
            <div
              style={{
                position: 'absolute',
                transform: `translate(-50%, -150%) translate(${labelX}px, ${labelY}px)`,
                pointerEvents: 'none',
              }}
              className="nodrag nopan bg-card border-0 text-text-primary text-[11px] font-medium px-2.5 py-1 rounded-lg shadow-xl whitespace-nowrap flex items-center gap-1.5 z-50"
            >
              <span className="text-blue-400 font-semibold">{sourceHandleId}</span>
              <span className="text-slate-500">→</span>
              <span className="text-blue-400 font-semibold">{targetHandleId}</span>
            </div>
          </EdgeLabelRenderer>
        </>
      )}
    </>
  );
}
