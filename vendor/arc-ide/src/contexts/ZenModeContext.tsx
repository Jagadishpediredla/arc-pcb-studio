// Zen Mode Context - Global toggle for cloud sync and polling
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

interface ZenModeContextType {
    zenModeEnabled: boolean;
    setZenModeEnabled: (enabled: boolean) => void;
    toggleZenMode: () => void;
}

const ZenModeContext = createContext<ZenModeContextType>({
    zenModeEnabled: false,
    setZenModeEnabled: () => { },
    toggleZenMode: () => { },
});

export const useZenMode = () => useContext(ZenModeContext);

export const ZenModeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // Persist to localStorage - DEFAULT TO TRUE (Zen Mode ON by default, no cloud sync)
    const [zenModeEnabled, setZenModeEnabledState] = useState<boolean>(() => {
        const saved = localStorage.getItem('aura-zen-mode');
        // If never set, default to true (Zen Mode on)
        return saved === null ? true : saved === 'true';
    });

    const setZenModeEnabled = useCallback((enabled: boolean) => {
        setZenModeEnabledState(enabled);
        localStorage.setItem('aura-zen-mode', String(enabled));

        // Dispatch event for services to respond
        window.dispatchEvent(new CustomEvent('zen-mode-change', { detail: { enabled } }));

        console.log(`[ZenMode] ${enabled ? '🧘 Enabled - Cloud sync disabled' : '☁️ Disabled - Cloud sync active'}`);
    }, []);

    const toggleZenMode = useCallback(() => {
        setZenModeEnabled(!zenModeEnabled);
    }, [zenModeEnabled, setZenModeEnabled]);

    return (
        <ZenModeContext.Provider value={{ zenModeEnabled, setZenModeEnabled, toggleZenMode }}>
            {children}
        </ZenModeContext.Provider>
    );
};

export default ZenModeContext;
