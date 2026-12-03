import React from 'react';

export interface NodeConfig {
    icon: string;
    label: string;
    successIcon?: string;
    failureIcon?: string;
}

export interface PipelineVisualizerProps {
    source: NodeConfig;
    target: NodeConfig;
    status: 'running' | 'complete' | 'failed' | 'pending';
    isStreaming?: boolean;
    centerLabels?: {
        running?: string;
        complete?: string;
        failed?: string;
        pending?: string;
    };
    className?: string;
}

/**
 * PipelineVisualizer
 * A reusable A-to-B pipeline visualization with animated SVG flows.
 * Used for Agent Delegation, Hardware Uploads, Serial Monitors, etc.
 */
const PipelineVisualizer: React.FC<PipelineVisualizerProps> = ({
    source,
    target,
    status,
    isStreaming = false,
    centerLabels,
    className = ''
}) => {
    // Resolve status if not actively streaming (i.e. static chat history / system reset)
    let effectiveStatus = status;
    if (!isStreaming && (status === 'running' || status === 'pending')) {
        effectiveStatus = 'failed';
    }

    const isRunning = effectiveStatus === 'running' || (isStreaming && effectiveStatus === 'pending');
    const isComplete = effectiveStatus === 'complete';
    const isFailed = effectiveStatus === 'failed';

    // Animation only runs if we are currently streaming AND the status is active
    const isAnimating = isStreaming && isRunning;
    
    // Default labels if none provided
    const labels = {
        running: isStreaming ? 'Uploading' : 'Running',
        complete: 'Success',
        failed: 'Failed',
        pending: 'Pending',
        ...centerLabels
    };

    const statusText = isRunning ? labels.running : isComplete ? labels.complete : isFailed ? labels.failed : labels.pending;
    
    // Animation/Style states
    const lineStroke = isFailed ? '#f87171' : isComplete ? '#4ade80' : '#818cf8';
    const lineOpacity = isAnimating ? 1 : (isComplete || isFailed ? 0.8 : 0.2);
    const dashArray = isAnimating ? '4 4' : 'none';

    // Determine target icon based on status
    let displayTargetIcon = target.icon;
    if (isComplete) displayTargetIcon = target.successIcon || 'check_circle';
    if (isFailed) displayTargetIcon = target.failureIcon || 'error';

    return (
        <div className={`my-1 pt-6 pb-2 bg-transparent animate-in fade-in duration-500 relative z-10 ${className}`}>
            <div className="flex items-center justify-start w-full max-w-[300px] relative h-10 px-0 group/viz">
                
                {/* 1. Source Node */}
                <div className="relative flex items-center justify-center z-[110] w-8 h-8 shrink-0 group/source transition-transform hover:scale-110 duration-300 cursor-help">
                    <span className={`material-symbols-outlined filled text-[18px] transition-colors duration-500
                        ${isAnimating ? 'text-indigo-400 animate-pulse' : (isComplete ? 'text-emerald-500/40' : 'text-white/20')}`}>
                        {source.icon}
                    </span>
                    <div className="absolute -top-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md bg-black/90 border border-white/10 text-[7px] text-white font-bold uppercase tracking-widest opacity-0 scale-90 group-hover/source:opacity-100 group-hover/source:scale-100 transition-all pointer-events-none whitespace-nowrap z-[1000] shadow-2xl">
                        {source.label}
                    </div>
                </div>

                {/* 2. Flow Line + Centered Status */}
                <div className="flex-1 px-1 self-center h-full flex items-center justify-center relative pointer-events-none min-w-[120px] z-[100]">
                    <svg width="100%" height="2" className="overflow-visible pointer-events-none">
                        <defs>
                            <filter id="glow_pipeline"><feGaussianBlur stdDeviation="1" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
                        </defs>
                        <line x1="0" y1="1" x2="100%" y2="1" stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
                        <line 
                            x1="0" y1="1" x2="100%" y2="1"
                            stroke={lineStroke}
                            strokeWidth="1.2"
                            strokeDasharray={dashArray}
                            strokeLinecap="round"
                            className={isAnimating ? 'animate-flow-dash' : ''}
                            style={{ 
                                opacity: lineOpacity,
                                filter: isAnimating || isComplete ? 'url(#glow_pipeline)' : 'none',
                                transition: 'all 0.5s ease-in-out'
                            }}
                        />
                        {isAnimating && (
                            <circle r="1.5" fill="#fff" className="animate-signal-travel shadow-[0_0_8px_#fff]">
                                <animateMotion dur="1s" repeatCount="indefinite" path="M 0,1 L 100,1" />
                            </circle>
                        )}
                    </svg>

                    <div className="absolute inset-x-0 -top-0.5 flex items-center justify-center z-[105]">
                        <div className={`px-2.5 py-0.5 rounded-full bg-panel border transition-all duration-500 shadow-xl
                            text-[7px] font-black uppercase tracking-[0.2em]
                            ${isAnimating ? 'text-indigo-300 border-indigo-500/30' : 
                              isComplete ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/5' : 
                              isFailed ? 'text-red-400 border-red-500/30 bg-red-500/5' : 
                              'text-white/10 border-white/5'}`}>
                            {statusText}
                        </div>
                    </div>
                </div>

                {/* 3. Target Node */}
                <div className="relative flex items-center justify-center z-[110] w-8 h-8 shrink-0 group/target transition-transform hover:scale-110 duration-300 cursor-help">
                    <span className={`material-symbols-outlined filled transition-all duration-500
                        ${isAnimating ? 'text-indigo-300 text-[18px]' : isComplete ? 'text-emerald-400 text-[20px]' : isFailed ? 'text-red-400 text-[18px]' : 'text-white/10 text-[18px]'}`}>
                        {displayTargetIcon}
                    </span>
                    <div className="absolute -top-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md bg-black/90 border border-white/10 text-[7px] text-white font-bold uppercase tracking-widest opacity-0 scale-90 group-hover/target:opacity-100 group-hover/target:scale-100 transition-all pointer-events-none whitespace-nowrap z-[1000] shadow-2xl">
                        {target.label}
                    </div>
                    {isAnimating && (
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none scale-100">
                           <div className="w-5 h-5 rounded-full border border-indigo-500/5 border-t-indigo-400/30 animate-spin" />
                        </div>
                    )}
                </div>
            </div>

            <style>{`
                @keyframes flow-dash {
                    from { stroke-dashoffset: 20; }
                    to { stroke-dashoffset: 0; }
                }
                .animate-flow-dash {
                    animation: flow-dash 1s linear infinite;
                }
                @keyframes signal-travel {
                    0% { opacity: 0; transform: scale(0.5); }
                    50% { opacity: 1; transform: scale(1); }
                    100% { opacity: 0; transform: scale(0.5); }
                }
                .animate-signal-travel {
                    animation: signal-travel 0.8s ease-in-out infinite;
                }
            `}</style>
        </div>
    );
};

export default PipelineVisualizer;
