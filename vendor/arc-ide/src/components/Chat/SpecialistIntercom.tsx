import React, { useState, useEffect, memo } from 'react';
import { adkClient } from '../../services/adk/adkClient';
import { AgentStep } from '../../types';
import PipelineVisualizer from './PipelineVisualizer';
import { TaskStatusWidget } from './TaskStatusWidget';

interface SpecialistIntercomProps {
    parentInvocationId: string;
    specialistName?: string;
}

/**
 * SpecialistIntercom
 * 
 * A dedicated UI bridge for agent-to-agent delegation.
 * This component listens for asynchronous events from the specialist sub-agent
 * (AgentStart, Progress, ToolCall, ToolResult, AgentComplete) and renders 
 * them in a unified, expandable intercom window.
 */
export const SpecialistIntercom: React.FC<SpecialistIntercomProps> = memo(({ 
    parentInvocationId, 
    specialistName = 'Specialist Agent' 
}) => {
    const [status, setStatus] = useState<'IDLE' | 'BUSY' | 'COMPLETE' | 'ERROR'>('IDLE');
    const [steps, setSteps] = useState<AgentStep[]>([]);
    const [isExpanded, setIsExpanded] = useState(false);
    const [agentId, setAgentId] = useState<string>('');
    const [currentTask, setCurrentTask] = useState<string>('Delegating task...');

    useEffect(() => {
        if (!parentInvocationId) return;

        // --- Event Bus Listeners ---
        
        // 1. Agent Start
        const unsubStart = adkClient.onEvent('agent:start', (payload: any) => {
            const meta = payload?.metadata || payload?.Metadata;
            if (meta?.parent_invocation_id === parentInvocationId || payload?.invocation_id === parentInvocationId) {
                setStatus('BUSY');
                setAgentId(meta?.agent_id || meta?.specialist_name || 'specialist');
                // Auto-expand when a specialist starts working
                setIsExpanded(true);
            }
        });

        // 2. Progress / Thinking
        const unsubProgress = adkClient.onEvent('progress', (payload: any) => {
            const meta = payload?.metadata || payload?.Metadata;
            if (meta?.parent_invocation_id === parentInvocationId) {
                setStatus('BUSY');
                const progressText = payload.message || 
                                     payload.content?.parts?.[0]?.text || 
                                     payload.Content?.Parts?.[0]?.Text || 
                                     '';
                if (progressText) setCurrentTask(progressText);
            }
        });

        // 3. Tool Calls
        const unsubToolCall = adkClient.onEvent('tool:call', (payload: any) => {
            const meta = payload?.metadata || payload?.Metadata;
            if (meta?.parent_invocation_id === parentInvocationId) {
                const toolName = payload.name || 
                                 payload.tool_name || 
                                 payload.content?.parts?.[0]?.function_call?.name || 
                                 payload.Content?.Parts?.[0]?.FunctionCall?.Name || 
                                 'tool';
                const id = meta?.step_id || meta?.stepInvocationID || payload.invocation_id || `tool-${Date.now()}`;
                
                setSteps(prev => {
                    if (prev.some(s => s.id === id)) return prev;
                    return [
                        ...prev,
                        {
                            id,
                            type: 'tool',
                            tool: toolName,
                            title: `Calling ${toolName}`,
                            status: 'running',
                            timestamp: Date.now()
                        }
                    ];
                });
            }
        });

        // 4. Tool Results
        const unsubToolResult = adkClient.onEvent('tool:result', (payload: any) => {
            const meta = payload?.metadata || payload?.Metadata;
            if (meta?.parent_invocation_id === parentInvocationId) {
                const id = meta?.step_id || meta?.stepInvocationID || payload.invocation_id;
                const result = payload.result || 
                               payload.content?.parts?.[0]?.function_response?.response || 
                               payload.Content?.Parts?.[0]?.FunctionResponse?.Response;
                const resultStr = typeof result === 'object' ? JSON.stringify(result) : String(result || '');
                setSteps(prev => prev.map(s => 
                    s.id === id ? { ...s, status: 'complete', details: resultStr } : s
                ));
            }
        });

        // 5. Agent Completion
        const unsubComplete = adkClient.onEvent('agent:complete', (payload: any) => {
            const meta = payload?.metadata || payload?.Metadata;
            if (meta?.parent_invocation_id === parentInvocationId) {
                setStatus('COMPLETE');
                setCurrentTask('Task completed.');
                // Auto-collapse after a delay on completion? 
                // The user said "It will just automatically close", but usually a small delay is better.
                setTimeout(() => setIsExpanded(false), 3000);
            }
        });

        // 6. Error Handling
        const unsubError = adkClient.onEvent('error', (payload: any) => {
            const meta = payload?.metadata || payload?.Metadata;
            if (meta?.parent_invocation_id === parentInvocationId) {
                setStatus('ERROR');
                setCurrentTask('Delegation failed.');
            }
        });

        return () => {
            unsubStart();
            unsubProgress();
            unsubToolCall();
            unsubToolResult();
            unsubComplete();
            unsubError();
        };
    }, [parentInvocationId]);

    if (status === 'IDLE' && steps.length === 0) return null;

    const getAgentIcon = (id: string) => {
        const lower = id.toLowerCase();
        if (lower.includes('shoppee')) return 'shopping_bag';
        if (lower.includes('datacore') || lower.includes('knowledge')) return 'database';
        if (lower.includes('office')) return 'description';
        if (lower.includes('sensor')) return 'sensors';
        if (lower.includes('pico')) return 'memory';
        return 'robot_2';
    };

    return (
        <div className={`specialist-intercom-wrapper my-3 relative group/intercom ${status === 'IDLE' ? 'opacity-0 h-0 pointer-events-none' : 'opacity-100'}`}>
            <style>{`
                .specialist-intercom-wrapper {
                    transition: all 0.4s cubic-bezier(0.16, 1, 0.3, 1);
                }
                .agent-intercom-glass {
                    background: linear-gradient(135deg, rgba(255,255,255,0.03) 0%, rgba(255,255,255,0.01) 100%);
                    backdrop-filter: blur(20px);
                    border: 1px solid rgba(255,255,255,0.08);
                    box-shadow: 0 8px 32px -8px rgba(0,0,0,0.5);
                }
                .intercom-expand-btn {
                    transition: transform 0.3s ease;
                }
                .intercom-expanded {
                    max-height: 500px;
                    opacity: 1;
                }
                .intercom-collapsed {
                    max-height: 0;
                    opacity: 0;
                    overflow: hidden;
                }
                @keyframes pulse-ring {
                    0% { transform: scale(0.95); opacity: 0.5; }
                    50% { transform: scale(1.05); opacity: 0.8; }
                    100% { transform: scale(0.95); opacity: 0.5; }
                }
                .animate-pulse-ring {
                    animation: pulse-ring 2s infinite;
                }
            `}</style>

            {/* Main Header / Visualization Area */}
            <div className="agent-intercom-glass rounded-xl overflow-hidden p-2 transition-all hover:border-white/20">
                <div className="flex items-center justify-between px-2 mb-1">
                    <div className="flex items-center gap-2">
                        <div className={`w-1.5 h-1.5 rounded-full ${status === 'BUSY' ? 'bg-primary animate-pulse' : (status === 'COMPLETE' ? 'bg-green-400' : 'bg-red-400')}`} />
                        <span className="text-[10px] font-bold uppercase tracking-widest text-text-tertiary">Agent Delegation</span>
                    </div>
                    <button 
                        onClick={() => setIsExpanded(!isExpanded)}
                        className="w-5 h-5 flex items-center justify-center rounded-md hover:bg-bg-hover text-icon-muted hover:text-text-primary transition-all"
                    >
                        <span className={`material-symbols-outlined text-sm intercom-expand-btn ${isExpanded ? 'rotate-180' : ''}`}>
                            expand_more
                        </span>
                    </button>
                </div>

                {/* Delegation Flow Visualizer */}
                <PipelineVisualizer
                    source={{ icon: 'robot_2', label: 'Arc Agent' }}
                    target={{ 
                        icon: getAgentIcon(agentId || specialistName), 
                        label: specialistName,
                        successIcon: 'check_circle',
                        failureIcon: 'error'
                    }}
                    status={status === 'COMPLETE' ? 'complete' : status === 'ERROR' ? 'failed' : 'running'}
                    isStreaming={status === 'BUSY'}
                    centerLabels={{
                        running: 'Intercom Live'
                    }}
                />

                {/* Status Message Line */}
                <div className="px-3 py-1 flex items-center gap-2">
                    <span className="text-[11px] text-text-secondary font-medium truncate">{currentTask}</span>
                    {status === 'BUSY' && <div className="flex gap-1 shrink-0"><div className="w-0.5 h-0.5 rounded-full bg-primary animate-bounce" style={{animationDelay: '0ms'}} /><div className="w-0.5 h-0.5 rounded-full bg-primary animate-bounce" style={{animationDelay: '200ms'}} /><div className="w-0.5 h-0.5 rounded-full bg-primary animate-bounce" style={{animationDelay: '400ms'}} /></div>}
                </div>

                {/* Expandable Detail Section */}
                <div className={`transition-all duration-500 ease-in-out ${isExpanded ? 'intercom-expanded border-t border-white/5 mt-2' : 'intercom-collapsed'}`}>
                    <div className="p-3 space-y-3">
                        {/* Thinking Stream Placeholder (if we have direct thought logs) */}
                        {status === 'BUSY' && steps.length === 0 && (
                            <div className="flex flex-col gap-2 opacity-60">
                                <div className="h-2 w-3/4 bg-white/5 rounded-full animate-pulse" />
                                <div className="h-2 w-1/2 bg-white/5 rounded-full animate-pulse" />
                            </div>
                        )}

                        {/* Step List */}
                        <div className="space-y-2">
                            {steps.map((step, idx) => (
                                <div key={step.id} className="flex items-start gap-3 group/step animate-in slide-in-from-left-2 duration-300" style={{animationDelay: `${idx * 100}ms`}}>
                                    <div className="mt-1 flex flex-col items-center gap-1 shrink-0">
                                        <div className={`w-4 h-4 rounded-md flex items-center justify-center border ${
                                            step.status === 'running' 
                                                ? 'bg-primary/20 border-primary/40 text-primary animate-pulse' 
                                                : 'bg-green-500/20 border-green-500/40 text-green-400'
                                        }`}>
                                            <span className="material-symbols-outlined text-[10px]">
                                                {step.type === 'tool' ? 'construction' : 'bolt'}
                                            </span>
                                        </div>
                                        {idx < steps.length - 1 && <div className="w-px h-full min-h-[12px] bg-white/5" />}
                                    </div>
                                    <div className="flex-1 min-w-0 pb-1">
                                        <div className="flex items-center justify-between">
                                            <span className={`text-[11px] font-bold ${step.status === 'running' ? 'text-primary' : 'text-text-primary'}`}>
                                                {step.title}
                                            </span>
                                            <span className="text-[9px] font-sans text-text-tertiary">
                                                {new Date(step.timestamp).toLocaleTimeString([], { hour12: false, minute: '2-digit', second: '2-digit' })}
                                            </span>
                                        </div>
                                        {step.details && typeof step.details === 'string' && step.details.length > 0 && (
                                            <div className="mt-1 text-[10px] text-text-tertiary font-sans line-clamp-1 group-hover/step:line-clamp-none transition-all">
                                                {step.details}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>

                        {/* Final Verification State */}
                        {status === 'COMPLETE' && (
                            <div className="flex items-center gap-2 py-2 px-3 rounded-lg bg-green-500/5 border border-green-500/10 text-green-400/80 animate-in zoom-in-95 duration-500">
                                <span className="material-symbols-outlined text-sm">verified</span>
                                <span className="text-[10px] font-bold uppercase tracking-wider">Payload Verified & Integrated</span>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
});
