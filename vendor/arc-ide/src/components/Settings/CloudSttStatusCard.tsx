/**
 * CloudSttStatusCard.tsx
 *
 * Compact, borderless opaque status panel for Cloud STT (NVIDIA Nemotron 3.5 ASR 0.6B).
 * Displays live server readiness from GET /v1/stt/status and real last-turn latency/rate.
 */

import React, { useEffect, useState } from 'react';
import { adkClient } from '../../services/adk/adkClient';
import type { CloudSttServerStatus } from '../../services/adk/client/adkServicesApi';
import {
    CLOUD_STT_STATS_EVENT,
    getLastCloudSttTelemetry,
    type CloudSttTelemetry,
} from '../../services/voice/cloudNemotronStream';

interface CloudSttStatusCardProps {
    compact?: boolean;
}

export const CloudSttStatusCard: React.FC<CloudSttStatusCardProps> = ({ compact = false }) => {
    const [serverStatus, setServerStatus] = useState<CloudSttServerStatus | null>(null);
    const [telemetry, setTelemetry] = useState<CloudSttTelemetry | null>(() => getLastCloudSttTelemetry());

    useEffect(() => {
        let mounted = true;
        void adkClient.getCloudSttStatus().then((st) => {
            if (mounted && st) setServerStatus(st);
        });

        const onStats = (ev: Event) => {
            const detail = (ev as CustomEvent<CloudSttTelemetry>).detail;
            if (detail) setTelemetry(detail);
        };
        window.addEventListener(CLOUD_STT_STATS_EVENT, onStats);
        return () => {
            mounted = false;
            window.removeEventListener(CLOUD_STT_STATS_EVENT, onStats);
        };
    }, []);

    const isOnline = serverStatus ? serverStatus.ready : true;
    const latencyMs =
        telemetry && telemetry.lastLatencyMs > 0
            ? telemetry.lastLatencyMs
            : serverStatus?.avg_latency_ms || 0;

    if (compact) {
        return (
            <div className="flex items-center justify-between gap-2 h-8">
                <div className="flex items-center gap-1.5 min-w-0">
                    <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isOnline ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                    />
                    <span className="text-[12px] font-medium text-text-primary truncate">
                        Nemotron 3.5 ASR 0.6B
                    </span>
                </div>
                <span
                    className="h-6 px-2 rounded-[8px] text-[11px] font-mono text-slate-300 flex items-center shrink-0"
                    style={{ backgroundColor: '#222834' }}
                >
                    {latencyMs > 0 ? `${(latencyMs / 1000).toFixed(2)}s` : 'VAD-Gated'}
                </span>
            </div>
        );
    }

    return (
        <div
            className="p-3 rounded-[10px] border-0 flex flex-col gap-2.5"
            style={{ backgroundColor: '#12161F' }}
        >
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isOnline ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                    />
                    <span className="text-[12.5px] font-semibold text-white truncate">
                        NVIDIA Nemotron 3.5 ASR 0.6B
                    </span>
                </div>
                <span
                    className="px-2 py-0.5 rounded-[6px] text-[10.5px] font-mono text-slate-300 shrink-0"
                    style={{ backgroundColor: '#222834' }}
                >
                    $0.012/hr
                </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
                <div
                    className="px-2.5 py-2 rounded-[8px] flex flex-col gap-0.5"
                    style={{ backgroundColor: '#161B24' }}
                >
                    <span className="text-[10px] font-medium text-slate-400 uppercase tracking-wider">
                        Languages
                    </span>
                    <span className="text-[12px] font-semibold text-slate-100">40+ Auto</span>
                </div>
                <div
                    className="px-2.5 py-2 rounded-[8px] flex flex-col gap-0.5"
                    style={{ backgroundColor: '#161B24' }}
                >
                    <span className="text-[10px] font-medium text-slate-400 uppercase tracking-wider">
                        Mode
                    </span>
                    <span className="text-[12px] font-semibold text-slate-100">VAD-Gated</span>
                </div>
                <div
                    className="px-2.5 py-2 rounded-[8px] flex flex-col gap-0.5"
                    style={{ backgroundColor: '#161B24' }}
                >
                    <span className="text-[10px] font-medium text-slate-400 uppercase tracking-wider">
                        Latency
                    </span>
                    <span className="text-[12px] font-mono font-semibold text-slate-100">
                        {latencyMs > 0 ? `${latencyMs}ms` : 'On-Demand'}
                    </span>
                </div>
            </div>
        </div>
    );
};
