import React, { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';

export interface ArcSelectOption<T extends string = string> {
    value: T;
    label: string;
    icon?: string;
}

export interface ArcSelectDropdownProps<T extends string = string> {
    value: T;
    onChange: (value: T) => void;
    options: Array<ArcSelectOption<T> | T>;
    placeholder?: string;
    className?: string;
    buttonClassName?: string;
    align?: 'start' | 'center' | 'end';
    disabled?: boolean;
    'aria-label'?: string;
}

export function ArcSelectDropdown<T extends string = string>({
    value,
    onChange,
    options,
    placeholder = 'Select option',
    className = '',
    buttonClassName = '',
    align = 'start',
    disabled = false,
    'aria-label': ariaLabel,
}: ArcSelectDropdownProps<T>) {
    const [open, setOpen] = useState(false);

    const normalizedOptions: ArcSelectOption<T>[] = options.map((opt) => {
        if (typeof opt === 'string') {
            return { value: opt as T, label: opt };
        }
        return opt;
    });

    const currentOption = normalizedOptions.find((opt) => opt.value === value);
    const displayLabel = currentOption ? currentOption.label : placeholder;

    return (
        <DropdownMenu.Root open={open} onOpenChange={setOpen}>
            <DropdownMenu.Trigger asChild disabled={disabled}>
                <button
                    type="button"
                    aria-label={ariaLabel || displayLabel}
                    className={`h-9 px-3 rounded-lg bg-white/5 hover:bg-white/10 active:bg-white/[0.12] text-xs font-medium text-text-primary transition-all flex items-center justify-between gap-2 cursor-pointer border-0 outline-none select-none group disabled:opacity-50 disabled:cursor-not-allowed ${buttonClassName} ${className}`}
                >
                    <span className="truncate flex items-center gap-1.5 min-w-0">
                        {currentOption?.icon && (
                            <span className="material-symbols-outlined text-[15px] text-text-tertiary shrink-0">
                                {currentOption.icon}
                            </span>
                        )}
                        <span className="truncate">{displayLabel}</span>
                    </span>
                    <span
                        className={`material-symbols-outlined text-[16px] text-text-tertiary transition-transform duration-200 shrink-0 ${
                            open ? 'rotate-180 text-primary' : 'rotate-0'
                        }`}
                    >
                        expand_more
                    </span>
                </button>
            </DropdownMenu.Trigger>

            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align={align}
                    sideOffset={6}
                    className="z-50 min-w-[10rem] max-h-72 overflow-y-auto rounded-xl bg-card p-1 text-text-primary shadow-[0_16px_40px_rgba(0,0,0,0.7)] border-0 animate-in fade-in-0 zoom-in-95 outline-none custom-scrollbar"
                >
                    {normalizedOptions.map((opt) => {
                        const isSelected = opt.value === value;
                        return (
                            <DropdownMenu.Item
                                key={opt.value}
                                onSelect={() => onChange(opt.value)}
                                className={`relative flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium outline-none transition-colors border-0 ${
                                    isSelected
                                        ? 'bg-primary/20 text-primary font-semibold'
                                        : 'text-text-secondary hover:bg-white/[0.08] hover:text-text-primary'
                                }`}
                            >
                                <span className="flex items-center gap-2 truncate">
                                    {opt.icon && (
                                        <span className={`material-symbols-outlined text-[15px] shrink-0 ${isSelected ? 'text-primary' : 'text-text-tertiary'}`}>
                                            {opt.icon}
                                        </span>
                                    )}
                                    <span className="truncate">{opt.label}</span>
                                </span>
                                {isSelected && (
                                    <span className="material-symbols-outlined text-[15px] text-primary shrink-0 ml-2">
                                        check
                                    </span>
                                )}
                            </DropdownMenu.Item>
                        );
                    })}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}
