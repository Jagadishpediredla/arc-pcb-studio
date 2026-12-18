import React from 'react';
import { arcToast } from '../../../utils/toast';
import { SkillItem } from '../../../services/skills/skillsService';
import { CustomSlashItem, customSlashService, estimateTokenCount } from '../../../services/customSlashCommands';
import { SystemActionDef } from '../../../services/skills/systemActions';

export type FullPaneState =
    | { mode: 'none' }
    | { mode: 'skill_edit'; isNew: boolean; skill?: SkillItem }
    | { mode: 'system_action_view'; action: SystemActionDef }
    | { mode: 'rule_edit'; isNew: boolean; rule?: CustomSlashItem };

export interface MemoryVaultFullPaneProps {
    fullPaneState: FullPaneState;
    activeTab?: string;
    onBack: () => void;
    skillEditForm: {
        name: string;
        title: string;
        description: string;
        body: string;
    };
    setSkillEditForm: React.Dispatch<React.SetStateAction<{
        name: string;
        title: string;
        description: string;
        body: string;
    }>>;
    ruleEditForm: {
        name: string;
        label: string;
        content: string;
    };
    setRuleEditForm: React.Dispatch<React.SetStateAction<{
        name: string;
        label: string;
        content: string;
    }>>;
    onSaveSkill: () => void;
    onDeleteSkill: (skill: SkillItem) => void;
    onSaveRule: () => void;
    onDeleteRule: (rule: CustomSlashItem) => void;
    onMentionSkill: (e: React.MouseEvent, skill: SkillItem) => void;
    onMentionSystemAction: (e: React.MouseEvent, action: SystemActionDef) => void;
    onMentionRule: (e: React.MouseEvent, rule: CustomSlashItem) => void;
}


const BackArrowIcon: React.FC<{ size?: number; className?: string }> = ({ size = 16, className = '' }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <line x1="19" y1="12" x2="5" y2="12" />
        <polyline points="12 19 5 12 12 5" />
    </svg>
);

const TrashBinIcon: React.FC<{ size?: number; className?: string }> = ({ size = 15, className = '' }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        <line x1="10" y1="11" x2="10" y2="17" />
        <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
);

const SaveDiskIcon: React.FC<{ size?: number; className?: string }> = ({ size = 15, className = '' }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
        <polyline points="17 21 17 13 7 13 7 21" />
        <polyline points="7 3 7 8 15 8" />
    </svg>
);

const CopyClipboardIcon: React.FC<{ size?: number; className?: string }> = ({ size = 15, className = '' }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
);

export const MemoryVaultFullPane: React.FC<MemoryVaultFullPaneProps> = ({
    fullPaneState,
    activeTab,
    onBack,
    skillEditForm,
    setSkillEditForm,
    ruleEditForm,
    setRuleEditForm,
    onSaveSkill,
    onDeleteSkill,
    onSaveRule,
    onDeleteRule,
    onMentionSkill,
    onMentionSystemAction,
    onMentionRule
}) => {
    if (fullPaneState.mode === 'none') return null;

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden animate-in fade-in duration-150">
            {/* Top Nav Bar inside Full Pane */}
            <div className="flex items-center justify-between pb-4 shrink-0 border-b border-border-dim mb-4">
                <button
                    onClick={onBack}
                    title="Back to Actions"
                    className="w-8 h-8 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center cursor-pointer border-0 transition-colors shadow-sm"
                >
                    <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                </button>

                {/* Action Buttons */}
                {fullPaneState.mode === 'skill_edit' && (
                    <div className="flex items-center gap-2">
                        <button
                            onClick={(e) => onMentionSkill(e, (fullPaneState.skill || {
                                id: `/skill:${skillEditForm.name || 'custom'}`,
                                name: skillEditForm.name || 'custom',
                                title: skillEditForm.title,
                                description: skillEditForm.description,
                                body: skillEditForm.body
                            }) as SkillItem)}
                            title="Add to Chat (@)"
                            className="w-8 h-8 rounded-lg bg-card hover:bg-purple-600 hover:text-text-primary text-purple-400 flex items-center justify-center cursor-pointer border-0 transition-colors shadow-sm"
                        >
                            <span className="font-bold text-sm">@</span>
                        </button>
                        {!fullPaneState.isNew && fullPaneState.skill && (
                            <button
                                onClick={() => onDeleteSkill(fullPaneState.skill!)}
                                title="Delete Skill"
                                className="w-8 h-8 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 flex items-center justify-center cursor-pointer border-0 transition-colors"
                            >
                                <span className="material-symbols-outlined text-[17px]">delete</span>
                            </button>
                        )}
                        <button
                            onClick={onSaveSkill}
                            disabled={!skillEditForm.title.trim() || !skillEditForm.description.trim() || !skillEditForm.body.trim()}
                            title="Save Skill"
                            className="w-8 h-8 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-40 disabled:hover:bg-purple-600 text-white flex items-center justify-center cursor-pointer border-0 shadow-md transition-colors"
                        >
                            <span className="material-symbols-outlined text-[17px]">save</span>
                        </button>
                    </div>
                )}

                {fullPaneState.mode === 'rule_edit' && (
                    <div className="flex items-center gap-2">
                        <button
                            onClick={(e) => onMentionRule(e, (fullPaneState.rule || {
                                id: `/rule:${ruleEditForm.name || 'custom'}`,
                                name: ruleEditForm.name || 'custom',
                                label: ruleEditForm.label,
                                content: ruleEditForm.content,
                                type: 'rule'
                            }) as CustomSlashItem)}
                            title="Add to Chat (@)"
                            className="w-8 h-8 rounded-lg bg-card hover:bg-purple-600 hover:text-text-primary text-purple-400 flex items-center justify-center cursor-pointer border-0 transition-colors shadow-sm"
                        >
                            <span className="font-bold text-sm">@</span>
                        </button>
                        {!fullPaneState.isNew && fullPaneState.rule && !customSlashService.isBuiltin(fullPaneState.rule.id) && (
                            <button
                                onClick={() => onDeleteRule(fullPaneState.rule!)}
                                title="Delete Rule"
                                className="w-8 h-8 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-400 flex items-center justify-center cursor-pointer border-0 transition-colors"
                            >
                                <span className="material-symbols-outlined text-[17px]">delete</span>
                            </button>
                        )}
                        <button
                            onClick={onSaveRule}
                            disabled={!ruleEditForm.label.trim() || !ruleEditForm.content.trim()}
                            title="Save Rule"
                            className="w-8 h-8 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-40 disabled:hover:bg-purple-600 text-white flex items-center justify-center cursor-pointer border-0 shadow-md transition-colors"
                        >
                            <span className="material-symbols-outlined text-[17px]">save</span>
                        </button>
                    </div>
                )}

                {fullPaneState.mode === 'system_action_view' && (
                    <div className="flex items-center gap-2">
                        <button
                            onClick={(e) => onMentionSystemAction(e, fullPaneState.action)}
                            title="Add to Chat (@)"
                            className="w-8 h-8 rounded-lg bg-card hover:bg-purple-600 hover:text-text-primary text-purple-400 flex items-center justify-center cursor-pointer border-0 transition-colors shadow-sm"
                        >
                            <span className="font-bold text-sm">@</span>
                        </button>
                        <button
                            onClick={() => {
                                navigator.clipboard.writeText(fullPaneState.action.directives);
                                arcToast.success('Copied directives to clipboard');
                            }}
                            title="Copy Directives"
                            className="w-8 h-8 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center cursor-pointer border-0 transition-colors"
                        >
                            <CopyClipboardIcon size={15} />
                        </button>
                    </div>
                )}
            </div>

            {/* Full Pane Body */}
            <div className="flex-1 min-h-0 h-full flex flex-col overflow-hidden">
                {/* 1. SKILL EDIT FULL PANE */}
                {fullPaneState.mode === 'skill_edit' && (
                    <div className="flex-1 min-h-0 h-full flex flex-col space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 shrink-0">
                            <div className="bg-card p-3.5 rounded-xl shadow-sm border-0">
                                <label className="text-xs font-semibold text-text-secondary block mb-1.5">
                                    Title
                                </label>
                                <input
                                    type="text"
                                    value={skillEditForm.title}
                                    onChange={(e) => setSkillEditForm(p => ({ ...p, title: e.target.value }))}
                                    placeholder="Skill name" autoFocus={true}
                                    className="w-full bg-panel px-3 py-2 rounded-lg border-0 text-xs text-text-primary outline-none placeholder:text-zinc-600 placeholder:font-normal focus:ring-1 focus:ring-purple-500/50"
                                />
                            </div>

                            <div className="bg-card p-3.5 rounded-xl shadow-sm border-0">
                                <label className="text-xs font-semibold text-text-secondary block mb-1.5">
                                    Description
                                </label>
                                <input
                                    type="text"
                                    value={skillEditForm.description}
                                    onChange={(e) => setSkillEditForm(p => ({ ...p, description: e.target.value }))}
                                    placeholder="Brief description"
                                    className="w-full bg-panel px-3 py-2 rounded-lg border-0 text-xs text-text-primary outline-none placeholder:text-zinc-600 placeholder:font-normal focus:ring-1 focus:ring-purple-500/50"
                                />
                            </div>
                        </div>

                        <div className="flex-1 min-h-0 flex flex-col bg-card p-4 rounded-xl shadow-sm border-0">
                            <label className="text-xs font-semibold text-text-secondary block mb-2 shrink-0">
                                Directives & Instructions
                            </label>
                            <textarea
                                value={skillEditForm.body}
                                onChange={(e) => setSkillEditForm(p => ({ ...p, body: e.target.value }))}
                                placeholder="Directive instructions..."
                                className="w-full flex-1 min-h-0 bg-panel p-3.5 rounded-xl border-0 text-xs text-text-primary outline-none font-sans leading-relaxed resize-none custom-scrollbar placeholder:text-zinc-600 placeholder:font-normal focus:ring-1 focus:ring-purple-500/50"
                            />
                        </div>
                    </div>
                )}

                {/* 2. SYSTEM ACTION VIEW FULL PANE */}
                {fullPaneState.mode === 'system_action_view' && (
                    <div className="flex-1 min-h-0 h-full flex flex-col space-y-3">
                        {/* Header Banner */}
                        <div className="shrink-0 bg-card p-4 rounded-xl shadow-sm border-0 flex items-center justify-between">
                            <div className="flex items-center gap-3.5 min-w-0">
                                <div 
                                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-sm"
                                    style={{ backgroundColor: `${fullPaneState.action.color}20`, color: fullPaneState.action.color }}
                                >
                                    <span className="material-symbols-outlined text-[22px]">
                                        {fullPaneState.action.icon}
                                    </span>
                                </div>
                                <div className="flex flex-col min-w-0">
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-semibold text-text-primary tracking-tight">
                                            {fullPaneState.action.label}
                                        </span>
                                        <span 
                                            className="px-2 py-0.5 rounded-md font-sans text-[11px] font-bold"
                                            style={{ backgroundColor: `${fullPaneState.action.color}25`, color: fullPaneState.action.color }}
                                        >
                                            {fullPaneState.action.command}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-md bg-panel text-text-secondary text-[10px] font-medium">
                                            {fullPaneState.action.category}
                                        </span>
                                    </div>
                                    <span className="text-xs text-text-secondary mt-0.5 leading-relaxed font-sans truncate">
                                        {fullPaneState.action.desc}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {/* Read-Only Directives Pane */}
                        <div className="flex-1 min-h-0 flex flex-col bg-card p-4 rounded-xl shadow-sm border-0">
                            <span className="text-xs font-semibold text-text-secondary block mb-2.5 shrink-0">
                                Core Directives & System Behavior
                            </span>
                            <div 
                                tabIndex={0}
                                className="flex-1 min-h-0 bg-panel p-4 rounded-xl border-0 overflow-y-auto custom-scrollbar select-text text-xs text-text-primary font-sans leading-relaxed whitespace-pre-wrap outline-none"
                            >
                                {fullPaneState.action.directives}
                            </div>
                        </div>
                    </div>
                )}

                {/* 3. RULE EDIT FULL PANE */}
                {fullPaneState.mode === 'rule_edit' && (
                    <div className="flex-1 min-h-0 h-full flex flex-col space-y-3">
                        <div className="bg-card p-3.5 rounded-xl shadow-sm border-0 shrink-0">
                            <label className="text-xs font-semibold text-text-secondary block mb-1.5">
                                Rule Name
                            </label>
                            <input
                                type="text"
                                value={ruleEditForm.label}
                                onChange={(e) => setRuleEditForm(p => ({ ...p, label: e.target.value }))}
                                placeholder="Rule name" autoFocus={true}
                                className="w-full bg-panel px-3 py-2 rounded-lg border-0 text-xs text-text-primary outline-none placeholder:text-zinc-600 placeholder:font-normal focus:ring-1 focus:ring-purple-500/50"
                            />
                        </div>

                        <div className="flex-1 min-h-0 flex flex-col bg-card p-4 rounded-xl shadow-sm border-0">
                            <div className="flex items-center justify-between mb-2 shrink-0">
                                <label className="text-xs font-semibold text-text-secondary">
                                    Directive Text
                                </label>
                                <span className="text-[11px] text-text-secondary font-sans">
                                    {estimateTokenCount(ruleEditForm.content)} / 2000 tokens
                                </span>
                            </div>
                            <textarea
                                value={ruleEditForm.content}
                                onChange={(e) => setRuleEditForm(p => ({ ...p, content: e.target.value }))}
                                placeholder="Directive instructions..."
                                className="w-full flex-1 min-h-0 bg-panel p-3.5 rounded-xl border-0 text-xs text-text-primary outline-none font-sans leading-relaxed resize-none custom-scrollbar placeholder:text-zinc-600 placeholder:font-normal focus:ring-1 focus:ring-purple-500/50"
                            />
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
