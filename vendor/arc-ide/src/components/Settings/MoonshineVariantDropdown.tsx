import React, { useState, useRef, useEffect } from "react";
import type { MoonshineVariant } from "../../services/voice/whistleService";

interface MoonshineVariantOption {
    id: MoonshineVariant;
    label: string;
    meta: string;
}

const MOONSHINE_VARIANT_OPTIONS: MoonshineVariantOption[] = [
    { id: "tiny", label: "Tiny", meta: "27M · Fast" },
    { id: "small", label: "Small", meta: "120M · Balanced" },
    { id: "medium", label: "Medium", meta: "245M · Best" },
];

interface MoonshineVariantDropdownProps {
    value: MoonshineVariant;
    onChange: (variant: MoonshineVariant) => void;
    compact?: boolean;
}

export const MoonshineVariantDropdown: React.FC<MoonshineVariantDropdownProps> = ({
    value,
    onChange,
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [openUp, setOpenUp] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const selected = MOONSHINE_VARIANT_OPTIONS.find((v) => v.id === value) || MOONSHINE_VARIANT_OPTIONS[1];

    const toggleOpen = () => {
        if (!isOpen && containerRef.current) {
            const rect = containerRef.current.getBoundingClientRect();
            const spaceBelow = window.innerHeight - rect.bottom;
            setOpenUp(spaceBelow < 200 && rect.top > spaceBelow);
        }
        setIsOpen((prev) => !prev);
    };

    useEffect(() => {
        if (!isOpen) return;
        const onPointerDown = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") setIsOpen(false);
        };
        document.addEventListener("mousedown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("mousedown", onPointerDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [isOpen]);

    return (
        <div ref={containerRef} className="relative">
            <button
                type="button"
                onClick={toggleOpen}
                aria-haspopup="listbox"
                aria-expanded={isOpen}
                className="h-8 px-3 text-xs w-[148px] rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary font-medium border-0 shadow-sm transition-colors flex items-center justify-between gap-2 cursor-pointer"
            >
                <span className="truncate">{selected.label}</span>
                <span className={`material-symbols-outlined text-[15px] text-icon-muted transition-transform ${isOpen ? "rotate-180" : ""}`}>
                    expand_more
                </span>
            </button>

            {isOpen && (
                <div
                    role="listbox"
                    className={`absolute right-0 ${openUp ? "bottom-full mb-1.5" : "mt-1.5"} w-48 overflow-hidden rounded-xl bg-elevated shadow-[0_16px_40px_rgba(0,0,0,0.85)] border-0 p-1 z-50`}
                >
                    {MOONSHINE_VARIANT_OPTIONS.map((opt) => {
                        const active = opt.id === value;
                        return (
                            <button
                                key={opt.id}
                                type="button"
                                role="option"
                                aria-selected={active}
                                onClick={() => {
                                    onChange(opt.id);
                                    setIsOpen(false);
                                }}
                                className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-medium border-0 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                                    active
                                        ? "bg-primary text-on-primary"
                                        : "bg-transparent text-text-primary hover:bg-elevated-hover"
                                }`}
                            >
                                <span>{opt.label}</span>
                                <span className={`text-[10px] ${active ? "text-on-primary opacity-80" : "text-text-secondary"}`}>
                                    {opt.meta}
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};
