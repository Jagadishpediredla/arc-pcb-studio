import React, { useState, useRef, useEffect } from 'react';
import {
    GOOGLE_TTS_VOICES,
    type GoogleTtsVoiceId,
    type GoogleTtsVoiceOption,
} from '../../services/voice/cloudTtsPreferences';

interface GoogleVoiceDropdownProps {
    value: GoogleTtsVoiceId;
    onChange: (voiceId: GoogleTtsVoiceId) => void;
    voices?: GoogleTtsVoiceOption[];
    compact?: boolean;
}

export const GoogleVoiceDropdown: React.FC<GoogleVoiceDropdownProps> = ({
    value,
    onChange,
    voices = GOOGLE_TTS_VOICES,
    compact = false,
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [openUp, setOpenUp] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const selected = voices.find((v) => v.id === value) || voices[0];

    const toggleOpen = () => {
        if (!isOpen && containerRef.current) {
            const rect = containerRef.current.getBoundingClientRect();
            const spaceBelow = window.innerHeight - rect.bottom;
            setOpenUp(spaceBelow < 260 && rect.top > spaceBelow);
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
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [isOpen]);

    return (
        <div ref={containerRef} className="relative">
            <button
                type="button"
                onClick={toggleOpen}
                className="h-8 px-3 text-xs w-[148px] rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary font-medium border-0 shadow-sm transition-colors flex items-center justify-between gap-2 cursor-pointer"
            >
                <span className="truncate">{selected?.name || value}</span>
                <span className={`material-symbols-outlined text-[15px] text-icon-muted transition-transform ${isOpen ? 'rotate-180' : ''}`}>
                    expand_more
                </span>
            </button>

            {isOpen && (
                <div
                    role="listbox"
                    className={`absolute right-0 ${openUp ? 'bottom-full mb-1.5' : 'mt-1.5'} w-52 max-h-60 overflow-y-auto custom-scrollbar rounded-xl bg-elevated shadow-[0_16px_40px_rgba(0,0,0,0.85)] border-0 p-1 z-50`}
                >
                    {voices.map((v) => {
                        const active = v.id === value;
                        return (
                            <button
                                key={v.id}
                                type="button"
                                role="option"
                                aria-selected={active}
                                onClick={() => {
                                    onChange(v.id);
                                    setIsOpen(false);
                                }}
                                className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-medium border-0 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                                    active
                                        ? 'bg-primary text-on-primary'
                                        : 'bg-transparent text-text-primary hover:bg-elevated-hover'
                                }`}
                            >
                                <span className="flex items-center gap-1.5 truncate">
                                    <span>{v.name}</span>
                                    <span className={`text-[10px] ${active ? 'text-on-primary opacity-80' : 'text-text-secondary'}`}>
                                        {v.style}
                                    </span>
                                </span>
                                {active && (
                                    <span className="material-symbols-outlined text-[14px]">check</span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};
