import { useState, useEffect } from 'react';

export interface ShoppeeItemChip {
  id: string;
  name: string;
  image?: string;
  icon?: string;
  isHighlighted?: boolean;
}

export interface ShoppeeAgentStep {
  id: string;
  tool: string;
  category: string;
  title: string;
  status: 'running' | 'complete' | 'failed';
  timestamp: number;
}

export interface ShoppeeActivityState {
  isRunning: boolean;
  agentName: string;
  toolName: string;
  toolCategory: string;
  workTitle: string;
  activeItemName?: string;
  itemChips: ShoppeeItemChip[];
  steps: ShoppeeAgentStep[];
}

// Tool Category & Human-readable metadata dictionary
export const SHOPPEE_TOOL_META: Record<string, {
  category: string;
  icon: string;
  statusVerb: string;
  formatTitle: (args: any) => string;
  formatStatusBadge: (args: any, status?: string) => string;
}> = {
  search_products: {
    category: 'Component Sourcing',
    icon: 'search',
    statusVerb: 'Searching',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const queries = args?.queries || (args?.query ? [args.query] : []);
      if (queries.length > 0) return `Searching for ${queries.join(', ')}...`;
      return 'Searching component catalog...';
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Searching...' : '✓ Found',
  },
  get_product_details: {
    category: 'Datasheet & Specs',
    icon: 'description',
    statusVerb: 'Inspecting',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const id = args?.product_id || (args?.product_ids ? args.product_ids.join(', ') : 'component');
      return `Fetching technical specs for ${id}...`;
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Inspecting...' : '✓ Verified',
  },
  manage_cart: {
    category: 'Hardware Cart',
    icon: 'shopping_bag',
    statusVerb: 'Cart Update',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const action = args?.action || 'add';
      const partName = args?.part_name || args?.product_name || args?.product_id || 'component';
      const qty = args?.qty || 1;
      if (action === 'add' || action === 'add_to_cart') {
        return `Adding ${partName} to cart (qty: ${qty})...`;
      }
      if (action === 'remove' || action === 'remove_from_cart') {
        return `Removing ${partName} from cart...`;
      }
      if (action === 'checkout') {
        return 'Initiating hardware cart checkout...';
      }
      if (action === 'clear' || action === 'clear_cart') {
        return 'Clearing hardware cart...';
      }
      return `Managing hardware cart (${action})...`;
    },
    formatStatusBadge: (args: any, status?: string) => {
      if (status === 'running') return 'Updating...';
      const action = args?.action || 'add';
      if (action === 'add' || action === 'add_to_cart') return '✓ Added';
      if (action === 'remove') return '✓ Removed';
      if (action === 'checkout') return '✓ Checkout Ready';
      return '✓ Updated';
    },
  },
  compare_products: {
    category: 'Spec Comparison',
    icon: 'compare_arrows',
    statusVerb: 'Comparing',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const count = args?.product_ids?.length || 2;
      return `Comparing ${count} components across vendors...`;
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Comparing...' : '✓ Compared',
  },
  manage_bom: {
    category: 'BOM Optimization',
    icon: 'receipt_long',
    statusVerb: 'Optimizing BOM',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const count = args?.items?.length || 0;
      return count > 0 ? `Optimizing Project BOM (${count} components)...` : 'Optimizing Project BOM...';
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Optimizing...' : '✓ Sourced',
  },
  manage_inventory: {
    category: 'Owned Inventory',
    icon: 'inventory_2',
    statusVerb: 'Auditing Stock',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const action = args?.action || 'get';
      return `Auditing owned inventory bin (${action})...`;
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Auditing...' : '✓ Audited',
  },
  shoppee_component_intel: {
    category: 'Intel & Footprints',
    icon: 'memory',
    statusVerb: 'Resolving Intel',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const q = args?.query || (args?.queries ? args.queries.join(', ') : 'part');
      return `Resolving datasheets & KiCad footprints for ${q}...`;
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Resolving...' : '✓ Intel Ready',
  },
  show_ui_modal: {
    category: 'Interactive UI',
    icon: 'open_in_new',
    statusVerb: 'Opening Modal',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      if (args?.title) return args.title;
      const type = args?.type || 'product';
      return `Opening ${type} inspector on screen...`;
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Opening...' : '✓ Displayed',
  },
  get_related_products: {
    category: 'Recommendations',
    icon: 'auto_awesome',
    statusVerb: 'Suggesting',
    formatTitle: (args: any) => {
      if (args?.work_title) return args.work_title;
      return `Finding related parts for ${args?.category || 'component'}...`;
    },
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Suggesting...' : '✓ Recommended',
  },
};

export function getShoppeeToolMeta(toolName: string) {
  return SHOPPEE_TOOL_META[toolName] || {
    category: 'Shopee Specialist',
    icon: 'bolt',
    statusVerb: 'Processing',
    formatTitle: (args: any) => args?.work_title || args?.title || `${toolName.replace(/_/g, ' ')}...`,
    formatStatusBadge: (_args: any, status?: string) => status === 'running' ? 'Working...' : '✓ Done',
  };
}

let globalState: ShoppeeActivityState = {
  isRunning: false,
  agentName: 'Shopee Agent',
  toolName: '',
  toolCategory: '',
  workTitle: 'Ready',
  activeItemName: undefined,
  itemChips: [],
  steps: [],
};

const listeners = new Set<(state: ShoppeeActivityState) => void>();

function notify() {
  listeners.forEach(fn => fn(globalState));
}

export function updateShoppeeActivity(partial: Partial<ShoppeeActivityState>) {
  globalState = {
    ...globalState,
    ...partial,
  };
  notify();
  // Also dispatch window event for non-react listeners
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('shoppee-activity-updated', { detail: globalState }));
  }
}

export function reportShoppeeToolStart(toolName: string, args: any) {
  const meta = getShoppeeToolMeta(toolName);
  const title = meta.formatTitle(args);
  
  // Extract item names for chips
  const newChips: ShoppeeItemChip[] = [...globalState.itemChips];
  let activePart: string | undefined = undefined;

  if (toolName === 'search_products') {
    const queries: string[] = args?.queries || (args?.query ? [args.query] : []);
    queries.forEach(q => {
      if (!newChips.some(c => c.name.toLowerCase() === q.toLowerCase())) {
        newChips.push({ id: q, name: q, image: args?.image, isHighlighted: true });
      }
    });
    activePart = queries[0];
  } else if (toolName === 'manage_cart') {
    const part = args?.part_name || args?.product_name || args?.product_id;
    if (part) {
      activePart = part;
      const existing = newChips.find(c => c.name.toLowerCase() === part.toLowerCase() || c.id === part);
      if (existing) {
        if (args?.image) existing.image = args.image;
        newChips.forEach(c => { c.isHighlighted = (c === existing); });
      } else {
        newChips.forEach(c => { c.isHighlighted = false; });
        newChips.push({ id: part, name: part, image: args?.image, isHighlighted: true });
      }
    }
  } else if (toolName === 'manage_bom') {
    const items = args?.items || [];
    items.forEach((item: any) => {
      const name = item.part_name || item.name || item.product_id;
      if (name && !newChips.some(c => c.name.toLowerCase() === name.toLowerCase())) {
        newChips.push({ id: name, name, image: item.image });
      }
    });
  }

  const step: ShoppeeAgentStep = {
    id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    tool: toolName,
    category: meta.category,
    title,
    status: 'running',
    timestamp: Date.now(),
  };

  updateShoppeeActivity({
    isRunning: true,
    toolName,
    toolCategory: meta.category,
    workTitle: title,
    activeItemName: activePart,
    itemChips: newChips.slice(-6), // keep last 6 relevant chips
    steps: [...globalState.steps, step],
  });
}

export function reportShoppeeToolEnd(toolName: string, args: any, result?: any, isError?: boolean) {
  const meta = getShoppeeToolMeta(toolName);
  const steps = globalState.steps.map(s => {
    if (s.tool === toolName && s.status === 'running') {
      return {
        ...s,
        status: (isError ? 'failed' : 'complete') as 'complete' | 'failed',
      };
    }
    return s;
  });

  updateShoppeeActivity({
    steps,
  });
}

export function reportShoppeeAgentFinished() {
  updateShoppeeActivity({
    isRunning: false,
    workTitle: 'Tasks completed',
    activeItemName: undefined,
  });
}

export function useShoppeeAgentActivity(): ShoppeeActivityState {
  const [state, setState] = useState<ShoppeeActivityState>(globalState);

  useEffect(() => {
    listeners.add(setState);
    return () => {
      listeners.delete(setState);
    };
  }, []);

  return state;
}
