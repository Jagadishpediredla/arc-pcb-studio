/**
 * ShoppeeToolRow.tsx
 * Specialized storefront commerce tool renderer for shopping cart,
 * component sourcing, catalog search, and BOM optimization.
 */

import React, { useState, useEffect } from 'react';
import { Check, ChevronDown, Loader2, AlertCircle, ShoppingCart } from 'lucide-react';
import { AgentStep } from '../../../types';
import { getShoppeeToolMeta } from '../../ArcWorld/storefront/services/shoppeeActivityBus';
import { formatToolResult } from './toolFormatUtils';

export function ShoppeeToolRow({ step, isStreaming }: { step: AgentStep; isStreaming: boolean }) {
  const [open, setOpen] = useState(false);
  const isDone = step.status === 'complete' || step.status === 'failed' || (!isStreaming && step.details?.result !== undefined);
  const prevDoneRef = React.useRef(isDone);

  useEffect(() => {
    if (isDone && !prevDoneRef.current) {
      setOpen(false);
    }
    prevDoneRef.current = isDone;
  }, [isDone]);
  const args = step.details?.args || {};
  const meta = getShoppeeToolMeta(step.tool || '');
  const isActive = isStreaming && step.status === 'running' && !step.details?.result;

  let displayTitle = '';
  if (args.work_title) {
    displayTitle = args.work_title;
  } else if (step.tool === 'manage_cart') {
    const partName = args.part_name || args.product_name || args.product_id || 'item';
    const qty = args.qty || 1;
    displayTitle = `add_to_cart("${partName}", qty: ${qty})`;
  } else if (step.tool === 'search_products') {
    const queries = args.queries || (args.query ? [args.query] : []);
    displayTitle = queries.length > 0 ? `search_products("${queries.join('", "')}")` : 'search_products()';
  } else if (step.tool === 'get_product_details') {
    const id = args.product_id || (args.product_ids ? args.product_ids.join(', ') : 'part');
    displayTitle = `get_product_details("${id}")`;
  } else if (step.tool === 'compare_products') {
    const ids = args.product_ids || [];
    displayTitle = `compare_products([${ids.map((i: string) => `"${i}"`).join(', ')}])`;
  } else if (step.tool === 'manage_bom') {
    displayTitle = `manage_bom(items: ${args.items?.length || 0})`;
  } else if (step.tool === 'manage_inventory') {
    displayTitle = `manage_inventory(action: "${args.action || 'get'}")`;
  } else {
    displayTitle = meta.formatTitle(args);
  }

  const statusBadge = step.status === 'failed'
    ? '✕ Failed'
    : isActive
      ? 'Adding...'
      : meta.formatStatusBadge(args, step.status);

  return (
    <div className="group/row mb-0.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center justify-between text-left w-full py-1.5 px-2 rounded-lg hover:bg-white/[0.04] transition-colors group/toolrow cursor-pointer select-none border-0 bg-transparent"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1 pr-2">
          <div className="flex items-center justify-center w-4 h-4 shrink-0 text-orange-400">
            <ShoppingCart className="w-3.5 h-3.5" />
          </div>
          <div className="text-[12.5px] font-medium text-text-primary truncate group-hover/toolrow:text-white transition-colors">
            {displayTitle}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 pl-2">
          {statusBadge ? (
            <span className="text-[11px] font-sans text-text-tertiary tracking-tight">
              {statusBadge}
            </span>
          ) : null}

          {isActive ? (
            <Loader2 className="w-3.5 h-3.5 text-orange-400 animate-spin" />
          ) : (step.status === 'failed' || (!isStreaming && (step.status === 'running' || step.status === 'pending') && !step.details?.result)) ? (
            <AlertCircle className="w-3.5 h-3.5 text-red-400" />
          ) : (
            <Check className="w-3.5 h-3.5 text-emerald-400 stroke-[2.5]" />
          )}

          <ChevronDown className={`w-3.5 h-3.5 text-text-tertiary group-hover/toolrow:text-white/60 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>

      {open && (
        <div className="mt-1 px-3 py-2 rounded-lg bg-transparent text-[11px] font-sans text-text-secondary max-h-40 overflow-y-auto custom-scrollbar shadow-none">
          <div className="text-[10px] uppercase text-text-tertiary font-bold mb-1">Arguments:</div>
          <pre className="text-[10px] whitespace-pre-wrap">{JSON.stringify(args, null, 2)}</pre>
          {step.details?.result && (
            <>
              <div className="text-[10px] uppercase text-text-tertiary font-bold mt-2 mb-1">Result:</div>
              <pre className="text-[10px] whitespace-pre-wrap">{formatToolResult(step.details.result)}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
