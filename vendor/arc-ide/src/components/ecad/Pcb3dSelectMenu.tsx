import React, { useEffect, useRef, useState } from 'react';

export interface Pcb3dSelectOption<T extends string = string> {
    value: T;
    label: string;
    icon?: string;
    dotColor?: string;
    meta?: string;
}

interface Pcb3dSelectMenuProps<T extends string> {
    value: T;
    options: ReadonlyArray<Pcb3dSelectOption<T>>;
    onChange: (value: T) => void;
    ariaLabel: string;
    className?: string;
}

const MENU_SHADOW = { boxShadow: '0 10px 24px rgba(0, 0, 0, 0.58)' } as const;

export function Pcb3dSelectMenu<T extends string>({
    value,
    options,
    onChange,
    ariaLabel,
    className = '',
}: Pcb3dSelectMenuProps<T>): React.ReactElement {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const active = options.find((o) => o.value === value) ?? options[0];

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        window.addEventListener('mousedown', onDown);
        return () => window.removeEventListener('mousedown', onDown);
    }, [open]);

    return (
        <div ref={wrapRef} className={`relative min-w-0 ${className}`}>
            <button
                type="button"
                aria-label={ariaLabel}
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
                className="w-full h-8 px-2.5 rounded-lg border-0 bg-[#222834] hover:bg-[#283040] text-[#F1F5F9] flex items-center justify-between gap-1.5 cursor-pointer transition-colors"
            >
                <span className="flex items-center gap-1.5 min-w-0">
                    {active?.dotColor && (
                        <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: active.dotColor }}
                        />
                    )}
                    {!active?.dotColor && active?.icon && (
                        <span className="material-symbols-outlined text-[14px] text-[#94A3B8] shrink-0">
                            {active.icon}
                        </span>
                    )}
                    <span className="text-[11.5px] font-medium truncate">
                        {active?.label ?? ''}
                    </span>
                </span>
                <span className="material-symbols-outlined text-[15px] text-[#94A3B8] shrink-0">
                    {open ? 'expand_less' : 'expand_more'}
                </span>
            </button>

            {open && (
                <div
                    className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 rounded-xl bg-[#12161F] p-1 flex flex-col gap-0.5"
                    style={MENU_SHADOW}
                >
                    {options.map((opt) => {
                        const isSel = opt.value === value;
                        return (
                            <button
                                key={opt.value}
                                type="button"
                                onClick={() => {
                                    onChange(opt.value);
                                    setOpen(false);
                                }}
                                className={`w-full px-2.5 py-1.5 rounded-lg border-0 flex items-center justify-between gap-2 cursor-pointer transition-colors text-left ${
                                    isSel
                                        ? 'bg-[#2563EB] text-white'
                                        : 'bg-transparent hover:bg-[#222834] text-[#CBD5E1]'
                                }`}
                            >
                                <span className="flex items-center gap-1.5 min-w-0">
                                    {opt.dotColor && (
                                        <span
                                            className="w-2 h-2 rounded-full shrink-0"
                                            style={{ backgroundColor: opt.dotColor }}
                                        />
                                    )}
                                    {!opt.dotColor && opt.icon && (
                                        <span
                                            className={`material-symbols-outlined text-[14px] shrink-0 ${
                                                isSel ? 'text-white' : 'text-[#94A3B8]'
                                            }`}
                                        >
                                            {opt.icon}
                                        </span>
                                    )}
                                    <span className="text-[11.5px] font-medium truncate">
                                        {opt.label}
                                    </span>
                                </span>
                                {opt.meta && (
                                    <span
                                        className={`font-mono tabular-nums text-[10px] shrink-0 ${
                                            isSel ? 'text-white/80' : 'text-[#64748B]'
                                        }`}
                                    >
                                        {opt.meta}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
