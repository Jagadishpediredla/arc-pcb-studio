import React, { useState, useEffect, useCallback, useRef } from 'react';
import { artifactManager } from '../../services/ArtifactManager';

interface TaskItem {
    id: string;
    text: string;
    status: 'pending' | 'in-progress' | 'completed';
}

interface TaskSection {
    title: string;
    tasks: TaskItem[];
}

const parseTasks = (content: string): TaskSection[] => {
    const lines = content.split('\n');
    const result: TaskSection[] = [];
    let currentSection: TaskSection | null = null;
    let idCounter = 0;

    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('## ')) {
            const title = trimmed.slice(3).trim();
            currentSection = { title, tasks: [] };
            result.push(currentSection);
        } else if (currentSection && trimmed.startsWith('- [')) {
            let status: TaskItem['status'] = 'pending';
            if (trimmed.startsWith('- [x]') || trimmed.startsWith('- [X]')) status = 'completed';
            else if (trimmed.startsWith('- [/]')) status = 'in-progress';
            const text = trimmed.replace(/^- \[[xX/ ]\]\s*/, '');
            if (text) {
                currentSection.tasks.push({ id: String(idCounter++), text, status });
            }
        }
    }

    return result;
};

export const TasksView: React.FC = () => {
    const [sections, setSections] = useState<TaskSection[]>([]);
    const [initialized, setInitialized] = useState(false);
    const [isCompletedCollapsed, setIsCompletedCollapsed] = useState(false);
    const isMounted = useRef(true);

    const loadTasks = useCallback(async () => {
        try {
            const artifact = await artifactManager.getTask();
            if (!isMounted.current) return;
            if (artifact?.content) {
                setSections(parseTasks(artifact.content));
            } else {
                setSections([]);
            }
        } catch {
            // silent — task.md may not exist yet
        }
    }, []);

    useEffect(() => {
        isMounted.current = true;

        loadTasks().finally(() => {
            if (isMounted.current) setInitialized(true);
        });

        const handleArtifactUpdated = (e: Event) => {
            const detail = (e as CustomEvent).detail as { name: string };
            if (detail?.name === 'task.md') {
                loadTasks();
            }
        };

        window.addEventListener('artifact-updated', handleArtifactUpdated);
        return () => {
            isMounted.current = false;
            window.removeEventListener('artifact-updated', handleArtifactUpdated);
        };
    }, [loadTasks]);

    const handleReset = useCallback(async () => {
        const blank = `# Task Tracker\n\n## In Progress\n\n## Pending\n\n## Completed\n`;
        await artifactManager.saveTask(blank, 'Task list reset');
    }, []);

    if (!initialized) return null;

    const inProgressTasks = sections.find(s => s.title.toLowerCase() === 'in progress')?.tasks ?? [];
    const pendingTasks = sections.find(s => s.title.toLowerCase() === 'pending')?.tasks ?? [];
    const completedTasks = sections.find(s => s.title.toLowerCase() === 'completed')?.tasks ?? [];

    const totalTasks = inProgressTasks.length + pendingTasks.length + completedTasks.length;
    const doneTasks = completedTasks.length;

    return (
        <div className="h-full w-full flex flex-col bg-panel select-none">
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-3.5 bg-panel border-b border-white/[0.06] shrink-0">
                <div className="flex items-center gap-2.5">
                    <span className="material-symbols-outlined text-[#7DD3FC] text-[18px]">task_alt</span>
                    <span className="text-[14px] font-semibold tracking-[-0.2px] text-white">Tasks</span>
                    {totalTasks > 0 && (
                        <span className="text-[11px] font-medium text-text-secondary px-2 py-0.5 rounded-full bg-card shadow-sm">
                            {doneTasks}/{totalTasks}
                        </span>
                    )}
                </div>
                <button
                    onClick={handleReset}
                    title="Reset task board"
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium text-text-secondary hover:text-text-primary bg-card hover:bg-elevated transition-colors border-0 cursor-pointer shadow-sm group"
                >
                    <span className="material-symbols-outlined text-[13px] group-hover:rotate-180 transition-transform duration-500">refresh</span>
                    Reset
                </button>
            </div>

            {/* Vertical Flow Content */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-6">
                {totalTasks === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center opacity-40 select-none">
                        <span className="material-symbols-outlined text-4xl mb-2 text-text-secondary">assignment_turned_in</span>
                        <p className="text-[13px] text-text-secondary">No tasks yet</p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-5 max-w-3xl w-full mx-auto">
                        {/* 1. IN PROGRESS SECTION (Top priority, disappears when 0) */}
                        {inProgressTasks.length > 0 && (
                            <div className="flex flex-col gap-2">
                                <div className="flex items-center justify-between px-1">
                                    <div className="flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
                                        <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-400">
                                            In Progress
                                        </span>
                                    </div>
                                    <span className="text-[11px] font-medium text-text-secondary">{inProgressTasks.length}</span>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    {inProgressTasks.map((task) => (
                                        <div
                                            key={task.id}
                                            className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-card hover:bg-[#1C2330] shadow-[0_4px_12px_rgba(0,0,0,0.35)] transition-all border-0"
                                        >
                                            <span className="material-symbols-outlined text-[16px] text-sky-400 shrink-0 animate-spin">
                                                progress_activity
                                            </span>
                                            <span className="text-[13px] font-medium text-[#F1F5F9] leading-snug">
                                                {task.text}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* 2. PENDING SECTION (Disappears when 0) */}
                        {pendingTasks.length > 0 && (
                            <div className="flex flex-col gap-2">
                                <div className="flex items-center justify-between px-1">
                                    <div className="flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-slate-500" />
                                        <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                                            Pending
                                        </span>
                                    </div>
                                    <span className="text-[11px] font-medium text-text-secondary">{pendingTasks.length}</span>
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    {pendingTasks.map((task) => (
                                        <div
                                            key={task.id}
                                            className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-card hover:bg-[#1C2330] shadow-[0_4px_12px_rgba(0,0,0,0.35)] transition-all border-0"
                                        >
                                            <span className="material-symbols-outlined text-[16px] text-text-secondary shrink-0">
                                                radio_button_unchecked
                                            </span>
                                            <span className="text-[13px] font-normal text-text-secondary leading-snug">
                                                {task.text}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* 3. COMPLETED SECTION (Clean vertical list, collapsible, NO strikethrough, crisp green tick) */}
                        {completedTasks.length > 0 && (
                            <div className="flex flex-col gap-2">
                                <button
                                    type="button"
                                    onClick={() => setIsCompletedCollapsed(prev => !prev)}
                                    className="flex items-center justify-between px-1 py-1 bg-transparent border-0 cursor-pointer text-left w-full group/toggle"
                                >
                                    <div className="flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-emerald-400" />
                                        <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                                            Completed
                                        </span>
                                        <span className="text-[11px] font-medium text-text-secondary px-1.5 py-0.2 rounded-md bg-card">
                                            {completedTasks.length}
                                        </span>
                                    </div>
                                    <span className="material-symbols-outlined text-[16px] text-text-secondary group-hover/toggle:text-white transition-colors">
                                        {isCompletedCollapsed ? 'expand_more' : 'expand_less'}
                                    </span>
                                </button>

                                {!isCompletedCollapsed && (
                                    <div className="flex flex-col gap-1.5">
                                        {completedTasks.map((task) => (
                                            <div
                                                key={task.id}
                                                className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-card hover:bg-[#1A202B] shadow-[0_4px_12px_rgba(0,0,0,0.35)] transition-all border-0"
                                            >
                                                <span className="material-symbols-outlined text-[17px] text-emerald-400 shrink-0">
                                                    check_circle
                                                </span>
                                                <span className="text-[13px] font-medium text-[#E2E8F0] leading-snug">
                                                    {task.text}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default TasksView;
