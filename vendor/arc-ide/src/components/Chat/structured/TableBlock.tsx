import React, { useRef, useState } from 'react';

export const handleTagBlock = (type: string, content: string, label: string, metadata: any = {}) => {
    if (typeof window === "undefined") return;

    window.dispatchEvent(new CustomEvent('mention-to-ai', {
        detail: {
            type,
            content: content.trim(),
            label,
            metadata: {
                ...metadata,
                source: 'chat'
            }
        }
    }));
};

export const TableBlock: React.FC<{ children: any }> = ({ children }) => {
    const tableRef = useRef<HTMLDivElement>(null);
    const [tagged, setTagged] = useState(false);

    const handleTag = () => {
        if (!tableRef.current) return;
        const rows: string[] = [];
        const trs = tableRef.current.querySelectorAll('tr');
        trs.forEach(tr => {
            const cells: string[] = [];
            tr.querySelectorAll('th, td').forEach(cell => {
                cells.push((cell.textContent || '').trim().replace(/\|/g, '\\|'));
            });
            if (cells.length > 0) {
                rows.push('| ' + cells.join(' | ') + ' |');
            }
        });

        let markdownTable = '';
        if (rows.length > 0) {
            const colCount = (rows[0].match(/\|/g) || []).length - 1;
            const separator = '| ' + Array(Math.max(colCount, 1)).fill('---').join(' | ') + ' |';
            if (rows.length > 1) {
                markdownTable = [rows[0], separator, ...rows.slice(1)].join('\n');
            } else {
                markdownTable = rows.join('\n');
            }
        } else {
            markdownTable = tableRef.current.innerText || '';
        }

        handleTagBlock('table', markdownTable, 'Table Data');
        setTagged(true);
        setTimeout(() => setTagged(false), 2000);
    };

    return (
        <div className="group/table-container relative rounded-xl bg-card bg-[image:var(--gradient-card)] border-0 my-3.5 shadow-card w-full">
            {/* Floating Top-Right Tag Option on Hover */}
            <div className="absolute top-2.5 right-2.5 opacity-0 group-hover/table-container:opacity-100 transition-opacity z-30 pointer-events-auto">
                <button
                    type="button"
                    onClick={handleTag}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary hover:text-text-primary shadow-sm border-0 transition-colors cursor-pointer text-[11px] font-medium select-none outline-none leading-none"
                    aria-label="Tag Table"
                >
                    <span className="material-symbols-outlined text-[13px] text-cyan-400 leading-none flex items-center justify-center shrink-0">
                        {tagged ? 'check' : 'add'}
                    </span>
                    <span className="text-[11px] font-medium leading-none flex items-center shrink-0">{tagged ? 'Tagged' : 'Tag'}</span>
                </button>
            </div>

            {/* Scrollable table container */}
            <div ref={tableRef} className="overflow-x-auto overflow-y-hidden w-full max-w-full basket-scroll-x rounded-xl overscroll-x-contain pb-1.5">
                <table className="w-full max-w-full text-left border-collapse text-[13px] table-auto">
                    {children}
                </table>
            </div>
        </div>
    );
};
