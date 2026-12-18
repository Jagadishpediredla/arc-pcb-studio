import React from 'react';
import { MonoIcon } from '../../../utils/fileIcons';

export const ALERT_TAG_REGEX = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|BOX)\]\s*/i;

export const extractText = (node: any): string => {
    if (typeof node === 'string') return node;
    if (typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(extractText).join('');
    if (node?.props?.children) return extractText(node.props.children);
    return '';
};

export const cleanAlertChildren = (node: any): any => {
    if (node == null || typeof node === 'boolean') return node;

    if (typeof node === 'string') {
        return node.replace(ALERT_TAG_REGEX, '');
    }

    if (typeof node === 'number') {
        return node;
    }

    if (Array.isArray(node)) {
        if (node.length === 0) return node;
        let stripped = false;
        return node.map((item) => {
            if (stripped) return item;
            const itemText = extractText(item);
            if (ALERT_TAG_REGEX.test(itemText)) {
                stripped = true;
                return cleanAlertChildren(item);
            }
            return item;
        });
    }

    if (React.isValidElement(node) && (node.props as any)?.children !== undefined) {
        const childContent = (node.props as any).children;
        return React.cloneElement(node, {
            ...(node.props as any),
            children: cleanAlertChildren(childContent),
        } as any);
    }

    return node;
};

const ALERT_CONFIG: Record<string, { icon: string; bg: string; text: string; label: string }> = {
    NOTE: { icon: 'info', bg: 'bg-card', text: 'text-text-primary', label: 'NOTE' },
    INFO: { icon: 'info', bg: 'bg-card', text: 'text-text-primary', label: 'INFO' },
    BOX: { icon: 'dashboard', bg: 'bg-card', text: 'text-text-primary', label: 'OVERVIEW' },
    TIP: { icon: 'lightbulb', bg: 'bg-card', text: 'text-emerald-400', label: 'TIP' },
    IMPORTANT: { icon: 'bolt', bg: 'bg-card', text: 'text-amber-400', label: 'IMPORTANT' },
    WARNING: { icon: 'warning', bg: 'bg-card', text: 'text-amber-400', label: 'WARNING' },
    CAUTION: { icon: 'shield', bg: 'bg-card', text: 'text-rose-400', label: 'CAUTION' },
};

export const AlertBox: React.FC<{ type: string; children: React.ReactNode }> = ({ type, children }) => {
    const cfg = ALERT_CONFIG[type] || ALERT_CONFIG.NOTE;
    return (
        <div data-alert-card="true" className={`my-2 rounded-xl border-0 ${cfg.bg} px-3.5 py-2.5 text-[13px] shadow-md select-text`}>
            <div className={`flex items-center gap-1.5 mb-1 text-[10.5px] font-bold uppercase tracking-wider ${cfg.text}`}>
                <MonoIcon name={cfg.icon} size={14} className={cfg.text} />
                <span>{cfg.label}</span>
            </div>
            <div className="leading-[1.55] text-text-primary not-italic space-y-1">{children}</div>
        </div>
    );
};
