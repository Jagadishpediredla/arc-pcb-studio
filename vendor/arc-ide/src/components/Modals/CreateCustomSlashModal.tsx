import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { CustomSlashItem, customSlashService, estimateTokenCount } from '../../services/customSlashCommands';
import { skillsService } from '../../services/skills/skillsService';
import { localADK } from '../../services/local_adk';
import { arcToast } from '../../utils/toast';
import { ConfirmationModal } from './ConfirmationModal';

interface CreateCustomSlashModalProps {
    isOpen: boolean;
    initialItem?: CustomSlashItem | null;
    initialType?: 'rule' | 'skill';
    onClose: () => void;
    onSaved?: (item: CustomSlashItem) => void;
}

export const CreateCustomSlashModal: React.FC<CreateCustomSlashModalProps> = ({
    isOpen,
    initialItem,
    initialType = 'rule',
    onClose,
    onSaved
}) => {
    const isEditing = !!initialItem && !customSlashService.isBuiltin(initialItem.id);

    const [type, setType] = useState<'rule' | 'skill'>('rule');
    const [scope, setScope] = useState<'global' | 'project'>('global');
    const [name, setName] = useState('');
    const [label, setLabel] = useState('');
    const [desc, setDesc] = useState('');
    const [content, setContent] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    useEffect(() => {
        if (isOpen) {
            if (initialItem) {
                setType(initialItem.type);
                setScope(initialItem.scope || (initialItem.location?.startsWith('~') ? 'global' : 'project'));
                setName(initialItem.name);
                setLabel(initialItem.label || '');
                setDesc(initialItem.desc || '');
                setContent(initialItem.content || '');
            } else {
                setType(initialType);
                setScope('global');
                setName('');
                setLabel('');
                setDesc('');
                setContent('');
            }
        }
    }, [isOpen, initialItem, initialType]);

    const estimatedTokens = useMemo(() => estimateTokenCount(content), [content]);
    const isTokenLimitExceeded = estimatedTokens > 2000;

    if (!isOpen) return null;

    const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const cleaned = e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
        setName(cleaned);
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = name.trim();
        const trimmedLabel = label.trim() || trimmedName.split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        const trimmedDesc = desc.trim() || (type === 'rule' ? `${trimmedLabel} directive rule` : `${trimmedLabel} action skill`);
        const trimmedContent = content.trim();

        if (!trimmedName) {
            arcToast.error('Please enter a unique identifier name');
            return;
        }
        if (trimmedName.length < 3) {
            arcToast.error('Name must be at least 3 characters');
            return;
        }
        if (!trimmedContent) {
            arcToast.error('Please enter directive instructions');
            return;
        }
        if (isTokenLimitExceeded) {
            arcToast.error(`Directive exceeds 2000 tokens limit (${estimatedTokens}/2000)`);
            return;
        }

        setIsSaving(true);
        try {
            const commandId = `/${type}:${trimmedName}`;
            let saved: CustomSlashItem;

            if (type === 'skill') {
                const currentDir = await localADK.getCurrentDirectory().catch(() => '');
                const effectiveProjectPath = scope === 'project' ? currentDir || undefined : undefined;

                const createdSkill = await skillsService.createSkill({
                    name: trimmedName,
                    title: trimmedLabel,
                    description: trimmedDesc,
                    body: trimmedContent,
                    scope,
                    projectPath: effectiveProjectPath,
                    category: 'custom',
                    icon: 'smart_toy',
                    color: '#c084fc'
                });

                saved = await customSlashService.saveItem({
                    id: commandId,
                    name: trimmedName,
                    label: trimmedLabel,
                    desc: trimmedDesc,
                    content: trimmedContent,
                    type: 'skill',
                    icon: 'smart_toy',
                    color: '#c084fc',
                    scope,
                    location: createdSkill.location
                }, isEditing ? initialItem?.id : undefined);

                arcToast.success(`Skill saved: ${createdSkill.location}`);
            } else {
                saved = await customSlashService.saveItem({
                    id: commandId,
                    name: trimmedName,
                    label: trimmedLabel,
                    desc: trimmedDesc,
                    content: trimmedContent,
                    type: 'rule',
                    icon: trimmedName.toLowerCase().includes('ui') ? 'palette' : 'memory',
                    color: trimmedName.toLowerCase().includes('ui') ? '#3b82f6' : '#10b981',
                    scope
                }, isEditing ? initialItem?.id : undefined);

                arcToast.success(`Rule saved: ${saved.location || commandId}`);
            }

            if (onSaved) onSaved(saved);
            onClose();
        } catch (err: any) {
            console.error('[CreateCustomSlashModal] Save failed:', err);
            arcToast.error(err?.message || 'Failed to save directive');
        } finally {
            setIsSaving(false);
        }
    };

    const handleDelete = () => {
        if (!initialItem) return;
        setShowDeleteConfirm(true);
    };

    const confirmDelete = async () => {
        if (!initialItem) return;
        setIsDeleting(true);
        try {
            await customSlashService.deleteItem(initialItem.id);
            arcToast.info(`Deleted ${initialItem.id}`);
            setShowDeleteConfirm(false);
            onClose();
        } catch (err: any) {
            arcToast.error(err?.message || 'Failed to delete directive');
        } finally {
            setIsDeleting(false);
        }
    };

    const modalContent = (
        <div 
            className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in duration-150 select-none"
            onClick={onClose}
        >
            <div 
                className="bg-card w-[620px] max-w-[94vw] rounded-2xl shadow-panel-floating border-0 flex flex-col overflow-hidden text-text-primary animate-in zoom-in-95 duration-150"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="px-5 py-4 bg-panel border-0 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                        <span 
                            className="material-symbols-outlined text-[20px]"
                            style={{ color: type === 'rule' ? '#34d399' : '#c084fc' }}
                        >
                            {type === 'rule' ? 'verified_user' : 'smart_toy'}
                        </span>
                        <h2 className="text-sm font-semibold text-text-primary tracking-tight">
                            {isEditing ? `Edit ${type === 'rule' ? 'Rule' : 'Skill'}` : `New ${type === 'rule' ? 'Rule' : 'Skill'}`}
                        </h2>
                    </div>
                    <button 
                        type="button"
                        onClick={onClose}
                        className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-bg-hover text-text-secondary hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[16px]">close</span>
                    </button>
                </div>

                {/* Form */}
                <form onSubmit={handleSave} className="p-5 space-y-3.5">
                    {/* Category & Scope Dual Selector */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-[11px] font-medium text-text-secondary block mb-1.5">
                                Category
                            </label>
                            <div className="flex gap-1.5 p-1 bg-panel rounded-xl">
                                <button
                                    type="button"
                                    onClick={() => setType('rule')}
                                    className={`flex-1 py-1 px-2.5 rounded-lg text-xs font-semibold border-0 transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                                        type === 'rule'
                                            ? 'bg-card text-emerald-400 shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary bg-transparent'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[15px]">verified_user</span>
                                    <span>Rule</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setType('skill')}
                                    className={`flex-1 py-1 px-2.5 rounded-lg text-xs font-semibold border-0 transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                                        type === 'skill'
                                            ? 'bg-card text-purple-300 shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary bg-transparent'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[15px]">smart_toy</span>
                                    <span>Skill</span>
                                </button>
                            </div>
                        </div>

                        <div>
                            <label className="text-[11px] font-medium text-text-secondary block mb-1.5">
                                Scope & Storage Location
                            </label>
                            <div className="flex gap-1.5 p-1 bg-panel rounded-xl">
                                <button
                                    type="button"
                                    onClick={() => setScope('global')}
                                    className={`flex-1 py-1 px-2.5 rounded-lg text-xs font-semibold border-0 transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                                        scope === 'global'
                                            ? 'bg-card text-blue-400 shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary bg-transparent'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[15px]">public</span>
                                    <span>Global (~/.arc)</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setScope('project')}
                                    className={`flex-1 py-1 px-2.5 rounded-lg text-xs font-semibold border-0 transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                                        scope === 'project'
                                            ? 'bg-card text-blue-400 shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary bg-transparent'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[15px]">folder</span>
                                    <span>Project (.arc)</span>
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Name (Slug) & Display Title */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <div className="flex items-center justify-between mb-1">
                                <label className="text-[11px] font-medium text-text-secondary">
                                    Slug Identifier
                                </label>
                                <span className="text-[10px] text-text-tertiary font-sans">{name.length}/32</span>
                            </div>
                            <div className="relative flex items-center">
                                <span className="absolute left-2.5 text-xs font-sans text-text-tertiary select-none">
                                    /{type}:
                                </span>
                                <input
                                    type="text"
                                    value={name}
                                    onChange={handleNameChange}
                                    placeholder="slug-name"
                                    maxLength={32}
                                    autoFocus
                                    required
                                    className="w-full bg-panel border-0 rounded-lg pl-14 pr-3 py-1.5 text-xs font-sans text-text-primary placeholder:text-zinc-600 focus:outline-none transition-colors"
                                />
                            </div>
                        </div>

                        <div>
                            <label className="text-[11px] font-medium text-text-secondary block mb-1">
                                Display Title
                            </label>
                            <input
                                type="text"
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder={type === 'rule' ? "UI & Command Panel Standards" : "Custom Driver Protocol"}
                                maxLength={50}
                                required
                                className="w-full bg-panel border-0 rounded-lg px-3 py-1.5 text-xs font-sans text-text-primary placeholder:text-zinc-600 focus:outline-none transition-colors"
                            />
                        </div>
                    </div>

                    {/* Trigger Description */}
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="text-[11px] font-medium text-text-secondary">
                                Description & When to Trigger
                            </label>
                            <span className="text-[10px] text-text-tertiary font-sans">{desc.length}/300</span>
                        </div>
                        <input
                            type="text"
                            value={desc}
                            onChange={(e) => setDesc(e.target.value)}
                            placeholder="Concise 1-line description of when the agent should trigger this directive..."
                            maxLength={300}
                            className="w-full bg-panel border-0 rounded-lg px-3 py-1.5 text-xs font-sans text-text-primary placeholder:text-zinc-600 focus:outline-none transition-colors"
                        />
                    </div>

                    {/* Instructions Content */}
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <label className="text-[11px] font-medium text-text-secondary">
                                Directives / Content Body (Markdown)
                            </label>
                            <span className={`text-[10px] font-sans ${
                                isTokenLimitExceeded 
                                    ? 'text-red-400 font-semibold' 
                                    : estimatedTokens > 1800 
                                        ? 'text-amber-400' 
                                        : 'text-text-tertiary'
                            }`}>
                                {estimatedTokens} / 2000 tokens
                            </span>
                        </div>
                        <textarea
                            value={content}
                            onChange={(e) => setContent(e.target.value)}
                            placeholder={type === 'rule' 
                                ? "Specify exact rules, constraints, and architecture standards..." 
                                : "Specify deep instructions, actionable recipes, and methods for this skill..."}
                            rows={7}
                            required
                            className="w-full bg-panel border-0 rounded-xl p-3 text-xs leading-relaxed text-text-primary placeholder:text-zinc-600 focus:outline-none transition-colors resize-none font-sans custom-scrollbar"
                        />
                        {isTokenLimitExceeded && (
                            <p className="text-[11px] text-red-400 mt-1 flex items-center gap-1 font-medium">
                                <span className="material-symbols-outlined text-[13px]">warning</span>
                                Directive exceeds 2000 tokens limit.
                            </p>
                        )}
                    </div>

                    {/* Footer Actions */}
                    <div className="pt-2 flex items-center justify-between border-0">
                        {isEditing ? (
                            <button
                                type="button"
                                onClick={handleDelete}
                                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-red-400 hover:text-text-primary hover:bg-red-500/20 border-0 transition-colors cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-[14px]">delete</span>
                                <span>Delete</span>
                            </button>
                        ) : <div />}

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={onClose}
                                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={isSaving || isTokenLimitExceeded || !name.trim() || !content.trim()}
                                className="px-5 py-1.5 rounded-lg text-xs font-semibold bg-primary hover:bg-blue-500 text-on-primary transition-all disabled:opacity-40 disabled:cursor-not-allowed border-0 cursor-pointer shadow-sm"
                            >
                                {isSaving ? 'Saving...' : 'Save Directive'}
                            </button>
                        </div>
                    </div>
                </form>
            </div>
            <ConfirmationModal
                isOpen={showDeleteConfirm}
                onClose={() => !isDeleting && setShowDeleteConfirm(false)}
                onConfirm={() => void confirmDelete()}
                title={`Delete ${initialItem?.type === 'skill' ? 'Skill' : 'Rule'}`}
                message={initialItem ? `Delete ${initialItem.id}?` : ''}
                confirmLabel="Delete"
                variant="danger"
                isProcessing={isDeleting}
            />
        </div>
    );

    return createPortal(modalContent, document.body);
};
