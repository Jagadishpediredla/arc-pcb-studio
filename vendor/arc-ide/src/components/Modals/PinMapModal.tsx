import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { localADK, type RealPinMap } from '../../services/local_adk';

interface PinMapModalProps {
    isOpen: boolean;
    onClose: () => void;
    boardName: string;
    boardFQBN?: string;
}

const typeColors: Record<string, string> = {
    digital: 'bg-gray-500',
    analog: 'bg-purple-500',
    pwm: 'bg-yellow-500',
    uart: 'bg-red-500',
    i2c: 'bg-cyan-500',
    spi: 'bg-pink-500',
    led: 'bg-green-500',
    touch: 'bg-indigo-500',
    dac: 'bg-teal-500',
};

export const PinMapModal: React.FC<PinMapModalProps> = ({ isOpen, onClose, boardName, boardFQBN }) => {
    const [pinMap, setPinMap] = useState<RealPinMap | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<string>('all');

    useEffect(() => {
        if (!isOpen || !boardFQBN) return;
        let cancelled = false;

        const load = async () => {
            setLoading(true);
            setError(null);
            try {
                const info = await localADK.getRealPinMap(boardFQBN);
                if (!cancelled) setPinMap(info);
            } catch (e: any) {
                if (!cancelled) {
                    setPinMap(null);
                    setError(e?.message || String(e));
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        void load();
        return () => { cancelled = true; };
    }, [isOpen, boardFQBN]);

    const filteredPins = useMemo(() => {
        const pins = pinMap?.pins || [];
        if (filter === 'all') return pins;
        return pins.filter(pin => pin.types.includes(filter));
    }, [pinMap, filter]);

    if (!isOpen) return null;

    return createPortal(
        <div className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-md flex items-center justify-center font-display p-4" onClick={onClose}>
            <div className="w-[960px] h-[720px] max-w-full max-h-[90vh] bg-panel border-0 rounded-2xl shadow-[0_25px_60px_rgba(0,0,0,0.85)] overflow-hidden flex flex-col select-none" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between px-6 py-4 bg-card border-0">
                    <div>
                        <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2.5">
                            <span className="material-symbols-outlined text-primary text-lg">memory</span>
                            Pin Map - {pinMap?.boardName || boardName}
                        </h3>
                        <p className="text-xs text-text-tertiary mt-0.5 font-sans">{pinMap?.fqbn || boardFQBN || 'No board selected'}</p>
                    </div>
                    <button onClick={onClose} className="w-8 h-8 rounded-lg flex items-center justify-center bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-colors cursor-pointer">
                        <span className="material-symbols-outlined text-base">close</span>
                    </button>
                </div>

                {loading && (
                    <div className="flex-1 flex items-center justify-center">
                        <span className="material-symbols-outlined animate-spin text-4xl text-primary">sync</span>
                    </div>
                )}

                {!loading && error && (
                    <div className="flex-1 flex items-center justify-center flex-col gap-4">
                        <span className="material-symbols-outlined text-4xl text-red-400">error</span>
                        <p className="text-red-400">{error}</p>
                    </div>
                )}

                {!loading && !error && pinMap?.status !== 'real' && (
                    <div className="flex-1 flex flex-col items-center justify-center gap-4 px-8 text-center">
                        <span className="material-symbols-outlined text-5xl text-text-tertiary">hide_source</span>
                        <div className="text-text-primary text-lg font-semibold">Pin map unavailable for this board</div>
                        <div className="text-sm text-text-secondary max-w-2xl">This view now shows only parsed data from real board/platform files. No generated fallback is used.</div>
                        {pinMap?.notes?.length ? <div className="text-xs text-text-tertiary">{pinMap.notes.join(' ')}</div> : null}
                    </div>
                )}

                {!loading && !error && pinMap?.status === 'real' && (
                    <>
                        <div className="px-6 py-2.5 bg-panel border-0 flex items-center justify-between gap-4 text-xs flex-wrap">
                            <div className="text-text-secondary font-medium">{filteredPins.length} parsed pins</div>
                        </div>

                        <div className="px-6 py-2.5 bg-card border-0 flex items-center gap-1.5 flex-wrap">
                            {['all', 'digital', 'analog', 'pwm', 'uart', 'i2c', 'spi'].map(key => (
                                <button
                                    key={key}
                                    onClick={() => setFilter(key)}
                                    className={`px-3 py-1 text-[11px] font-medium rounded-lg transition-colors border-0 cursor-pointer ${filter === key ? 'bg-primary text-on-primary shadow-sm' : 'bg-elevated text-text-secondary hover:bg-[#262E3E] hover:text-text-primary'}`}
                                >
                                    {key.toUpperCase()}
                                </button>
                            ))}
                        </div>

                        {pinMap.notes?.length ? (
                            <div className="px-6 py-2 text-[11px] text-text-tertiary border-0 bg-panel">{pinMap.notes.join(' ')}</div>
                        ) : null}

                        <div className="flex-1 overflow-auto custom-scrollbar p-6 bg-panel">
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                                {filteredPins.map(pin => (
                                    <div key={`${pin.number}-${pin.name}`} className="rounded-xl border-0 bg-card hover:bg-card-hover p-4 shadow-md shadow-black/30 transition-colors">
                                        <div className="flex items-start justify-between gap-3 mb-2.5">
                                            <div>
                                                <div className="text-base font-semibold text-text-primary leading-tight">{pin.name}</div>
                                                <div className="text-xs text-text-tertiary font-sans mt-0.5">Pin {pin.number}</div>
                                            </div>
                                            <div className="flex flex-wrap gap-1 justify-end">
                                                {pin.types.map(type => (
                                                    <span key={type} className={`px-2 py-0.5 rounded-md text-[10px] font-medium text-text-primary shadow-xs ${typeColors[type] || 'bg-slate-500'}`}>{type}</span>
                                                ))}
                                            </div>
                                        </div>
                                        {pin.aliases.length > 0 && <div className="text-[11px] text-text-secondary mb-1">Aliases: {pin.aliases.join(', ')}</div>}
                                        {pin.functions.length > 0 && <div className="text-[11px] text-text-tertiary">Functions: {pin.functions.join(', ')}</div>}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>,
        document.body
    );
};
