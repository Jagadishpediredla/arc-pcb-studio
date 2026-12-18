import React, { useState } from 'react';
import { SystemActionDef } from '../../../services/skills/systemActions';
import { SkillItem } from '../../../services/skills/skillsService';
import { CustomSlashItem } from '../../../services/customSlashCommands';
import { FullPaneState } from './MemoryVaultFullPane';
import { RulesTabIcon } from './VaultIcons';
import { CreateCustomSlashModal } from '../CreateCustomSlashModal';

export interface VaultActionsTabProps {
    filteredSystemActions: SystemActionDef[];
    setFullPaneState: (s: FullPaneState) => void;
    handleMentionSystemAction: (e: React.MouseEvent, action: SystemActionDef) => void;
    filteredSkills: SkillItem[];
    isLoadingSkills: boolean;
    setSkillEditForm: (f: { name: string; title: string; description: string; body: string }) => void;
    handleMentionSkill: (e: React.MouseEvent, skill: SkillItem) => void;
    filteredRules: CustomSlashItem[];
    setRuleEditForm: (f: { name: string; label: string; content: string }) => void;
    handleMentionRule: (e: React.MouseEvent, rule: CustomSlashItem) => void;
    loadSkills?: () => Promise<void>;
    loadRules?: () => void;
}

export const VaultActionsTab: React.FC<VaultActionsTabProps> = React.memo(({
    filteredSystemActions,
    setFullPaneState,
    handleMentionSystemAction,
    filteredSkills,
    isLoadingSkills,
    setSkillEditForm,
    handleMentionSkill,
    filteredRules,
    setRuleEditForm,
    handleMentionRule,
    loadSkills,
    loadRules,
}) => {
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [createModalType, setCreateModalType] = useState<'rule' | 'skill'>('skill');
    const [createModalItem, setCreateModalItem] = useState<CustomSlashItem | null>(null);
    return (
        <div className="flex-1 min-h-0 h-full flex flex-col overflow-y-auto custom-scrollbar space-y-6 pr-2">
            {/* SECTION 1: SYSTEM ACTIONS */}
            <div className="space-y-3">
                <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-text-primary tracking-tight">
                        System Actions
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-card text-text-secondary font-sans text-[10px]">
                        {filteredSystemActions.length}
                    </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {filteredSystemActions.map((action) => (
                        <div
                            key={action.id}
                            onClick={() => setFullPaneState({ mode: 'system_action_view', action })}
                            className="p-3.5 rounded-xl bg-card hover:bg-card-hover cursor-pointer transition-all border-0 flex flex-col justify-between shadow-sm group"
                        >
                            <div>
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2.5 min-w-0">
                                        <span 
                                            className="material-symbols-outlined text-[18px] shrink-0"
                                            style={{ color: action.color }}
                                        >
                                            {action.icon}
                                        </span>
                                        <span className="text-xs font-semibold text-text-primary truncate font-sans">
                                            {action.label}
                                        </span>
                                    </div>

                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleMentionSystemAction(e, action);
                                        }}
                                        title="Mention in Chat"
                                        className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 p-1 text-purple-400 hover:text-purple-300 font-bold text-sm bg-transparent border-0 cursor-pointer shrink-0"
                                    >
                                        @
                                    </button>
                                </div>

                                <div className="text-xs text-text-secondary mt-2 line-clamp-2 leading-relaxed font-sans">
                                    {action.desc}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {/* SECTION 2: AGENT SKILLS */}
            <div className="space-y-3 pt-2">
                <div className="flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-text-primary tracking-tight">
                            Agent Skills
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-card text-purple-300 font-sans text-[10px] font-bold">
                            {filteredSkills.length}
                        </span>
                    </div>
                    <button
                        onClick={() => {
                            setCreateModalType('skill');
                            setCreateModalItem(null);
                            setIsCreateModalOpen(true);
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white transition-colors flex items-center gap-1.5 border-0 cursor-pointer shadow-md"
                    >
                        <span className="material-symbols-outlined text-[16px]">add</span>
                        <span>New Skill</span>
                    </button>
                </div>

                {isLoadingSkills ? (
                    <div className="flex items-center justify-center py-10 text-text-secondary text-xs font-sans">
                        <span className="material-symbols-outlined text-[20px] animate-spin mr-2">refresh</span>
                        Loading skills...
                    </div>
                ) : filteredSkills.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-text-secondary bg-card/40 rounded-xl">
                        <span className="material-symbols-outlined text-[28px] text-slate-600 mb-1.5">smart_toy</span>
                        <span className="text-xs font-medium text-text-secondary font-sans">No custom skills created yet</span>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                        {filteredSkills.map((skill) => (
                            <div
                                key={skill.id}
                                onClick={() => {
                                    setSkillEditForm({
                                        name: skill.name,
                                        title: skill.title,
                                        description: skill.description,
                                        body: skill.body || ''
                                    });
                                    setFullPaneState({ mode: 'skill_edit', isNew: false, skill });
                                }}
                                className="p-3.5 rounded-xl bg-card hover:bg-card-hover cursor-pointer transition-all border-0 flex flex-col justify-between shadow-sm group"
                            >
                                <div>
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <span className="material-symbols-outlined text-[18px] text-purple-400 shrink-0">
                                                {skill.icon || 'bolt'}
                                            </span>
                                            <span className="text-xs font-semibold text-text-primary truncate font-sans">
                                                {skill.title}
                                            </span>
                                        </div>

                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleMentionSkill(e, skill);
                                            }}
                                            title="Mention in Chat"
                                            className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 p-1 text-purple-400 hover:text-purple-300 font-bold text-sm bg-transparent border-0 cursor-pointer shrink-0"
                                        >
                                            @
                                        </button>
                                    </div>

                                    <div className="text-xs text-text-secondary mt-2 line-clamp-2 leading-relaxed font-sans">
                                        {skill.description}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* SECTION 3: WORKSPACE RULES */}
            <div className="space-y-3 pt-2">
                <div className="flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-text-primary tracking-tight">
                            Workspace Rules
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-card text-emerald-300 font-sans text-[10px] font-bold">
                            {filteredRules.length}
                        </span>
                    </div>
                    <button
                        onClick={() => {
                            setCreateModalType('rule');
                            setCreateModalItem(null);
                            setIsCreateModalOpen(true);
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white transition-colors flex items-center gap-1.5 border-0 cursor-pointer shadow-md"
                    >
                        <span className="material-symbols-outlined text-[16px]">add</span>
                        <span>New Rule</span>
                    </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {filteredRules.map((rule) => (
                        <div
                            key={rule.id}
                            onClick={() => {
                                setRuleEditForm({
                                    name: rule.name,
                                    label: rule.label,
                                    content: rule.content
                                });
                                setFullPaneState({ mode: 'rule_edit', isNew: false, rule });
                            }}
                            className="p-3.5 rounded-xl bg-card hover:bg-card-hover cursor-pointer transition-all border-0 flex flex-col justify-between shadow-sm group"
                        >
                            <div>
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2.5 min-w-0">
                                        <RulesTabIcon size={18} className="text-emerald-400 shrink-0" />
                                        <span className="text-xs font-semibold text-text-primary truncate font-sans">
                                            {rule.label}
                                        </span>
                                    </div>

                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleMentionRule(e, rule);
                                        }}
                                        title="Mention in Chat"
                                        className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 p-1 text-purple-400 hover:text-purple-300 font-bold text-sm bg-transparent border-0 cursor-pointer shrink-0"
                                    >
                                        @
                                    </button>
                                </div>

                                <div className="text-xs text-text-secondary mt-2 line-clamp-2 leading-relaxed font-sans">
                                    {rule.content}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {/* Unified Modal Dialog for Creating/Editing Skills and Rules */}
            {isCreateModalOpen && (
                <CreateCustomSlashModal
                    isOpen={isCreateModalOpen}
                    initialType={createModalType}
                    initialItem={createModalItem}
                    onClose={() => setIsCreateModalOpen(false)}
                    onSaved={async () => {
                        if (loadSkills) await loadSkills();
                        if (loadRules) loadRules();
                    }}
                />
            )}
        </div>
    );
});
