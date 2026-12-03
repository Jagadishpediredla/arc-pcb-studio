import React, { useEffect, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { ArcElectronicsWeb } from '../electronics/ArcElectronicsWeb';
import { ArcControllerActivationPage } from '../electronics/ArcControllerActivationPage';

/**
 * ArcWorld - Autonomous Shopping Environment
 * Embedded natively via MemoryRouter (zero unmounting, 0ms tab switches, zero screen blinking)
 */
export const ArcWorld: React.FC = () => {
    const [view, setView] = useState<'store' | 'activate'>('store');

    useEffect(() => {
        window.dispatchEvent(new CustomEvent('arcworld-tab-opened'));
    }, []);

    return (
        <div className="flex flex-col h-full w-full bg-app text-text-primary overflow-hidden select-none">
            <MemoryRouter>
                {view === 'activate' ? (
                    <ArcControllerActivationPage onBack={() => setView('store')} />
                ) : (
                    <ArcElectronicsWeb onOpenActivation={() => setView('activate')} />
                )}
            </MemoryRouter>
        </div>
    );
};

export default ArcWorld;
