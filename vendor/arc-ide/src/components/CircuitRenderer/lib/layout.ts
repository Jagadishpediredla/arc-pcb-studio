import * as dagre from 'dagre';
import { Node, Edge } from '@xyflow/react';

const dagreEngine = (dagre as any).default || dagre;

export const getLayoutedElements = (nodes: Node[], edges: Edge[], direction = 'LR') => {
  const isHorizontal = direction === 'LR';
  const dagreGraph = new dagreEngine.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));
  
  dagreGraph.setGraph({ 
    rankdir: direction, 
    ranksep: 200, 
    nodesep: 150, 
    edgesep: 80,
    ranker: 'network-simplex' 
  });

  nodes.forEach((node) => {
    const w = (node.data?.wid as number) || 160;
    const h = (node.data?.hgt as number) || 120;
    dagreGraph.setNode(node.id, { width: w, height: h });
  });

  edges.forEach((edge) => {
    dagreGraph.setEdge(edge.source, edge.target);
  });

  dagreEngine.layout(dagreGraph);

  const layoutedNodes = nodes.map((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    const w = (node.data?.wid as number) || 160;
    const h = (node.data?.hgt as number) || 120;

    return {
      ...node,
      targetPosition: isHorizontal ? ('left' as any) : ('top' as any),
      sourcePosition: isHorizontal ? ('right' as any) : ('bottom' as any),
      position: {
        x: (nodeWithPosition?.x || 0) - w / 2, 
        y: (nodeWithPosition?.y || 0) - h / 2,
      },
    };
  });

  return { nodes: layoutedNodes, edges };
};
