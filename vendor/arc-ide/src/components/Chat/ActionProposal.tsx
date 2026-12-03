import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Trash2, FilePlus2, CheckCircle2, Loader2 } from 'lucide-react';
import { useStorefront } from '../ArcWorld/storefront/StorefrontContext';
import { executeUcpAction } from '../ArcWorld/storefront/services/api';

/**
 * ACTION PROPOSAL COMPONENT
 * Renders interactive buttons for agent-suggested actions (e.g., Empty Basket, Add to BOM).
 */
export function ActionProposal({ data }: { data: string }) {
    const { handleAgentParseBom, showToast, fetchCart } = useStorefront();
    const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');

    let proposal: any;
    try {
        proposal = JSON.parse(data);
    } catch (e) {
        return <div className="text-red-400 text-[10px] font-sans p-2">Invalid Proposal Data</div>;
    }

    const handleAction = async () => {
        if (status === 'loading' || status === 'success') return;
        
        setStatus('loading');
        try {
            if (proposal.action === 'clear_cart') {
                const res = await executeUcpAction('manage_cart', { action: 'clear', basket_name: proposal.basket_name || 'Main' });
                if (res.status === 'success') {
                    await fetchCart();
                    setStatus('success');
                    showToast("Basket cleared successfully", "success");
                } else {
                    throw new Error(res.message);
                }
            } else if (proposal.action === 'add_to_bom') {
                if (proposal.items && Array.isArray(proposal.items)) {
                    const res = await executeUcpAction('manage_bom', { action: 'add', items: proposal.items });
                    if (res.status === 'success') {
                        setStatus('success');
                        showToast("Items added to BOM manifest", "success");
                    } else {
                        throw new Error(res.message);
                    }
                } else {
                    if (!proposal.text) throw new Error("No BOM text provided");
                    await handleAgentParseBom(proposal.text);
                    setStatus('success');
                    showToast("Items added to BOM manifest", "success");
                }
            } else {
                throw new Error("Unknown action: " + proposal.action);
            }
        } catch (err: any) {
            console.error("Proposal action failed", err);
            setStatus('error');
            showToast(err.message || "Action failed", "info");
            setTimeout(() => setStatus('idle'), 3000);
        }
    };

    const isClear = proposal.action === 'clear_cart';
    
    return (
        <motion.div 
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            className="my-2"
        >
            <button
                onClick={handleAction}
                disabled={status === 'loading'}
                className={`
                    group flex items-center gap-3 px-4 py-2.5 rounded-xl border-0 shadow-card transition-all duration-200 cursor-pointer
                    ${status === 'success' 
                        ? 'bg-status-success-bg text-accent-emerald' 
                        : status === 'error'
                            ? 'bg-status-error-bg text-accent-rose'
                            : isClear
                                ? 'bg-card hover:bg-card-hover text-text-secondary hover:text-text-primary'
                                : 'bg-card hover:bg-card-hover text-primary'
                    }
                `}
            >
                <div className={`
                    w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors
                    ${status === 'success' 
                        ? 'bg-status-success-bg' 
                        : isClear ? 'bg-elevated' : 'bg-primary-soft'}
                `}>
                    {status === 'loading' ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                    ) : status === 'success' ? (
                        <CheckCircle2 className="w-4 h-4" />
                    ) : isClear ? (
                        <Trash2 className="w-4 h-4" />
                    ) : (
                        <FilePlus2 className="w-4 h-4" />
                    )}
                </div>

                <div className="flex flex-col items-start">
                    <span className="text-[11px] font-black uppercase tracking-wider leading-none">
                        {status === 'success' ? 'ACTION COMPLETE' : proposal.label || 'Execute Proposal'}
                    </span>
                    {proposal.text && status === 'idle' && (
                        <span className="text-[9px] text-text-tertiary font-medium truncate max-w-[200px] mt-0.5">
                            {proposal.text.split('\n')[0]}...
                        </span>
                    )}
                </div>

                {status === 'idle' && (
                    <div className="ml-2 w-5 h-5 rounded-full bg-elevated flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                    </div>
                )}
            </button>
        </motion.div>
    );
}
