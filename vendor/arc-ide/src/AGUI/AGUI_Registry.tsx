import React from 'react';

// Given this is a local IDE, direct imports are fine for base components.
import AGUIMetric from './components/AGUI_Metric';

export interface AGUIComponentSource {
  type: string;
  props: any;
}

export const AGUI_REGISTRY: Record<string, React.FC<any>> = {
  metric: AGUIMetric,
  // Future components can be added here
};

export default AGUI_REGISTRY;
