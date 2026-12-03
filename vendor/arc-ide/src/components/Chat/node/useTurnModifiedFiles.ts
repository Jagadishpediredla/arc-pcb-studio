import { useMemo } from 'react';
import { ChatMessage } from '../../../types';
import { TurnModifiedFile } from './ChatNodeTypes';

export function useTurnModifiedFiles(message: ChatMessage) {
    const modifiedFilesData = useMemo(() => {
        const filesMap = new Map<string, TurnModifiedFile>();
        
        const addFileStats = (
            path: string, 
            added: number, 
            removed: number, 
            isCreated: boolean, 
            status?: string, 
            hunks?: Array<{ oldText: string | null; newText: string }>,
            rawDiff?: string
        ) => {
            if (!path) return;
            const normPath = path.replace(/\\/g, '/');
            if (normPath.split('/').some(seg => seg.startsWith('.') && seg !== '.' && seg !== '..' && seg !== '.gitignore' && seg !== '.env')) {
                return;
            }
            if (normPath.includes('/build/') || normPath.startsWith('build/') || normPath.endsWith('project.json') || normPath.endsWith('configured.json')) {
                return;
            }
            const basename = path.split(/[/\\]/).pop() || path;
            const isSpecial = path.toLowerCase().endsWith('control_panel.html') || 
                             path.toLowerCase().includes('circuit') || 
                             path.toLowerCase().includes('board.json');
            
            const existing = filesMap.get(path) || { 
                fullPath: path, 
                basename, 
                added: 0, 
                removed: 0, 
                status: status || (isCreated ? 'A' : 'M'), 
                isSpecial, 
                wasCreated: isCreated, 
                hunks: [], 
                rawDiff: '' 
            };
            if (isCreated) {
                existing.wasCreated = true;
                existing.status = 'A';
                existing.added = Math.max(existing.added, added);
                existing.removed = 0;
            } else {
                if (existing.wasCreated) {
                    existing.added = Math.max(0, existing.added + added - removed);
                    existing.removed = 0;
                } else {
                    existing.added += added;
                    existing.removed += removed;
                }
            }
            if (status) existing.status = status;
            if (hunks && hunks.length > 0) {
                existing.hunks.push(...hunks);
            }
            if (rawDiff) {
                existing.rawDiff = (existing.rawDiff ? existing.rawDiff + '\n' : '') + rawDiff;
            }
            filesMap.set(path, existing);
        };

        if (Array.isArray(message.diffStats) && message.diffStats.length > 0) {
            message.diffStats.forEach(st => {
                const isCreated = st.status === 'A' || st.status === '??';
                addFileStats(st.path, st.added, st.removed, isCreated, st.status, st.hunks, st.diff);
            });
        }

        if (Array.isArray(message.steps)) {
            message.steps.forEach(step => {
                if (step.type === 'file_edit' && step.details?.path) {
                    addFileStats(step.details.path, step.details.added || 0, step.details.removed || 0, false, undefined, undefined, step.details.diff);
                }
            });
        }

        if (Array.isArray(message.parts)) {
            message.parts.forEach((part: any) => {
                if (part.type === 'tool_group' && Array.isArray(part.steps)) {
                    part.steps.forEach((step: any) => {
                        const toolName = String(step.tool || step.title || '').trim().toLowerCase();
                        if (['write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content'].includes(toolName)) {
                            const path = step.details?.args?.path || step.details?.args?.TargetFile || step.details?.path;
                            if (path) {
                                let added = 0;
                                let removed = 0;
                                const isCreated = toolName === 'write_file' || toolName === 'write_to_file';
                                const hunks: Array<{ oldText: string | null; newText: string }> = [];

                                if (toolName === 'replace_file_content') {
                                    const oldContent = step.details?.args?.TargetContent;
                                    const newContent = step.details?.args?.ReplacementContent || '';
                                    if (oldContent !== undefined) {
                                        hunks.push({ oldText: oldContent, newText: newContent });
                                    }
                                } else if (toolName === 'multi_replace_file_content' && Array.isArray(step.details?.args?.ReplacementChunks)) {
                                    step.details.args.ReplacementChunks.forEach((chunk: any) => {
                                        hunks.push({ oldText: chunk.TargetContent ?? null, newText: chunk.ReplacementContent || '' });
                                    });
                                } else if (isCreated) {
                                    const c = step.details?.args?.CodeContent || step.details?.args?.content || '';
                                    if (c) {
                                        hunks.push({ oldText: null, newText: c });
                                    }
                                }

                                if (step.details?.args?.ReplacementContent) {
                                    added = step.details.args.ReplacementContent.split(/\r?\n/).length;
                                } else if (step.details?.args?.content) {
                                    added = step.details.args.content.split(/\r?\n/).length;
                                } else if (step.details?.args?.CodeContent) {
                                    added = step.details.args.CodeContent.split(/\r?\n/).length;
                                }
                                
                                if (step.details?.args?.TargetContent) {
                                    removed = step.details.args.TargetContent.split(/\r?\n/).length;
                                }
                                if (Array.isArray(step.details?.args?.ReplacementChunks)) {
                                    step.details.args.ReplacementChunks.forEach((chunk: any) => {
                                        if (chunk.ReplacementContent) {
                                            added += chunk.ReplacementContent.split(/\r?\n/).length;
                                        }
                                        if (chunk.TargetContent) {
                                            removed += chunk.TargetContent.split(/\r?\n/).length;
                                        }
                                    });
                                }

                                const resultStr = String(step.details?.result || '');
                                if (resultStr) {
                                    const wroteMatch = resultStr.match(/Wrote (\d+) lines/i);
                                    if (wroteMatch) {
                                        added = parseInt(wroteMatch[1], 10);
                                    }
                                    const editsMatch = resultStr.match(/Successfully applied (\d+) edits/i);
                                    if (editsMatch && added === 0) {
                                        added = parseInt(editsMatch[1], 10);
                                    }
                                    try {
                                        if (resultStr.includes('EDIT_RESULT')) {
                                            const stats = JSON.parse(resultStr);
                                            if (stats.type === 'EDIT_RESULT') {
                                                added = stats.added || added;
                                                removed = stats.removed || removed;
                                            }
                                        }
                                    } catch (e) {}
                                }

                                addFileStats(path, added, removed, isCreated, undefined, hunks.length > 0 ? hunks : undefined, step.details?.diff);
                            }
                        }
                    });
                }
            });
        }
        
        const all = Array.from(filesMap.values());
        return {
            special: all.filter(f => f.isSpecial),
            other: all.filter(f => !f.isSpecial)
        };
    }, [message.steps, message.parts, message.diffStats]);

    const modifiedFiles = useMemo(() => [...modifiedFilesData.special, ...modifiedFilesData.other], [modifiedFilesData]);

    const { totalAdded, totalRemoved } = useMemo(() => {
        let added = 0;
        let removed = 0;
        modifiedFiles.forEach(f => {
            added += f.added;
            removed += f.removed;
        });
        return { totalAdded: added, totalRemoved: removed };
    }, [modifiedFiles]);

    return {
        modifiedFilesData,
        modifiedFiles,
        totalAdded,
        totalRemoved
    };
}
