import React, { useState, memo } from 'react';
import { TaskStep } from '../../types';

interface TaskStatusWidgetProps {
    mode: 'PLANNING' | 'EXECUTION' | 'VERIFICATION' | 'THINKING';
    taskName: string;
    taskStatus: string;
    taskSummary?: string | null;
    thinkingTime?: number;
    filesEdited?: string[];
    steps?: TaskStep[];
    onClear?: () => void;
}

export const TaskStatusWidget: React.FC<TaskStatusWidgetProps> = memo(({
    mode,
    taskName,
    taskStatus,
    taskSummary,
    thinkingTime,
    filesEdited = [],
    steps = [],
    onClear
}) => {
    const [isExpanded, setIsExpanded] = useState(false);

    // Dynamic gradient based on app theme (using CSS variables)
    // We treat all modes with the unified professional app theme now, 
    // distinguishing mainly by icon/label text, not heavy background colors.
    const getModeMeta = () => {
        switch (mode) {
            case 'THINKING': return { icon: '💭', label: 'THINKING' };
            case 'PLANNING': return { icon: '🤔', label: 'PLANNING' };
            case 'EXECUTION': return { icon: '🔨', label: 'EXECUTION' };
            case 'VERIFICATION': return { icon: '✅', label: 'VERIFICATION' };
            default: return { icon: '🤖', label: 'AGENT' };
        }
    };

    const meta = getModeMeta();

    return (
        <div style={{
            margin: '4px 0 8px 0',
            padding: '12px',
            // Global App Theme Gradient
            background: 'linear-gradient(135deg, rgba(var(--primary-rgb), 0.08) 0%, rgba(var(--primary-rgb), 0.02) 100%)',
            border: '1px solid var(--border-dim)',
            borderRadius: '8px',
            fontSize: '13px',
            color: 'var(--text-main)',
            fontFamily: "'Inter', 'Segoe UI', sans-serif",
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
            backdropFilter: 'blur(4px)'
        }}>
            {/* Header */}
            <div
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', cursor: 'pointer' }}
                onClick={() => setIsExpanded(!isExpanded)}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>{meta.icon}</span>
                    <span style={{
                        fontWeight: '600',
                        fontSize: '11px',
                        letterSpacing: '0.8px',
                        textTransform: 'uppercase',
                        color: 'rgba(var(--primary-rgb), 1)'
                    }}>
                        {meta.label}
                    </span>
                    {thinkingTime && mode === 'THINKING' && (
                        <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                            {thinkingTime}s
                        </span>
                    )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {/* Clear Button */}
                    {onClear && (
                        <div
                            onClick={(e) => { e.stopPropagation(); onClear(); }}
                            data-tooltip="Clear Task"
                            className="hover-lift"
                            style={{
                                cursor: 'pointer',
                                fontSize: '16px',
                                color: 'var(--text-tertiary)',
                                padding: '2px 6px',
                                display: 'flex',
                                alignItems: 'center'
                            }}
                        >
                            ×
                        </div>
                    )}

                    {/* Expand/Collapse Chevron */}
                    <div style={{
                        color: 'var(--text-secondary)',
                        transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s ease',
                        fontSize: '12px'
                    }}>
                        ▼
                    </div>
                </div>
            </div>

            {/* Task Name & Summary */}
            <div style={{ fontWeight: '500', marginBottom: '4px', fontSize: '13px', color: 'var(--text-main)' }}>
                {taskName}
            </div>

            {taskSummary && (
                <div style={{ color: 'var(--text-secondary)', fontSize: '12px', marginBottom: '8px', lineHeight: '1.4' }}>
                    {taskSummary}
                </div>
            )}

            {/* EXPANDABLE CONTENT */}
            {isExpanded && (
                <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                    {/* Files Edited */}
                    {filesEdited.length > 0 && (
                        <div style={{ marginBottom: '12px' }}>
                            <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                                Files Modified
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                {filesEdited.map((file, i) => (
                                    <span key={i} style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '5px',
                                        padding: '4px 8px',
                                        backgroundColor: 'rgba(0,0,0,0.2)',
                                        border: '1px solid rgba(255,255,255,0.05)',
                                        borderRadius: '4px',
                                        fontSize: '11px',
                                        color: 'var(--text-secondary)',
                                        fontFamily: 'sans-serif'
                                    }}>
                                        <span style={{ opacity: 0.7 }}>📄</span>
                                        {file.split('/').pop()}
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Full Progress History */}
                    {steps.length > 0 && (
                        <div>
                            <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                                Execution Log
                            </div>
                            <div style={{
                                borderLeft: '1px solid rgba(var(--primary-rgb), 0.2)',
                                paddingLeft: '12px',
                                marginLeft: '4px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '8px'
                            }}>
                                {steps.map((step) => (
                                    <div key={step.id} style={{
                                        display: 'flex',
                                        alignItems: 'flex-start',
                                        gap: '8px',
                                        fontSize: '12px',
                                        opacity: step.status === 'done' ? 0.7 : 1
                                    }}>
                                        <span style={{
                                            color: step.status === 'done' ? 'var(--accent-green)' :
                                                step.status === 'error' ? 'var(--accent-rose)' :
                                                    'var(--primary)',
                                            fontWeight: 'bold',
                                            paddingTop: '1px'
                                        }}>
                                            {step.status === 'done' ? '✓' : step.status === 'error' ? '!' : '•'}
                                        </span>
                                        <span style={{ color: step.status === 'running' ? 'var(--text-main)' : 'var(--text-secondary)' }}>
                                            {step.description}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Condensed Status Footer (Always Visible) */}
            <div style={{
                marginTop: '8px',
                paddingTop: '8px',
                borderTop: isExpanded ? 'none' : '1px solid rgba(255,255,255,0.05)',
                color: 'var(--text-secondary)',
                fontSize: '11px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
            }}>
                <span style={{
                    display: 'inline-block',
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    backgroundColor: 'rgba(var(--primary-rgb), 1)',
                    boxShadow: mode === 'EXECUTION' ? '0 0 8px rgba(var(--primary-rgb), 0.6)' : 'none',
                    animation: mode === 'EXECUTION' || mode === 'THINKING' ? 'pulse 2s infinite' : 'none'
                }}></span>
                <span style={{ fontFamily: 'sans-serif', opacity: 0.9 }}>
                    {taskStatus}
                </span>

                {/* Micro-progress indicator if steps exist and not expanded */}
                {!isExpanded && steps.length > 0 && (
                    <span style={{ marginLeft: 'auto', fontSize: '10px', opacity: 0.5 }}>
                        {steps.filter(s => s.status === 'done').length}/{steps.length}
                    </span>
                )}
            </div>

            <style>{`
                @keyframes pulse {
                    0% { opacity: 0.5; transform: scale(0.95); }
                    50% { opacity: 1; transform: scale(1.05); }
                    100% { opacity: 0.5; transform: scale(0.95); }
                }
                .hover-lift:hover { transform: scale(1.1); }
            `}</style>
        </div>
    );
});
