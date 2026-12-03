import { useState, useCallback, useMemo } from 'react';
import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { arcToast } from '../../../utils/toast';
import { skillsService, SkillItem } from '../../../services/skills/skillsService';
import { customSlashService, CustomSlashItem, estimateTokenCount } from '../../../services/customSlashCommands';
import { localADK } from '../../../services/local_adk';
import { SYSTEM_ACTIONS, SystemActionDef } from '../../../services/skills/systemActions';
import { FullPaneState } from './MemoryVaultFullPane';

export function useVaultActions(
    searchQuery: string,
    setFullPaneState: React.Dispatch<React.SetStateAction<FullPaneState>>
) {
    const [skillsList, setSkillsList] = useState<SkillItem[]>([]);
    const [isLoadingSkills, setIsLoadingSkills] = useState(false);
    const [skillEditForm, setSkillEditForm] = useState({
        name: '',
        title: '',
        description: '',
        body: ''
    });

    const [rulesList, setRulesList] = useState<CustomSlashItem[]>([]);
    const [ruleEditForm, setRuleEditForm] = useState({
        name: '',
        label: '',
        content: ''
    });

    const loadSkills = useCallback(async () => {
        setIsLoadingSkills(true);
        try {
            const currentDir = await localADK.getCurrentDirectory().catch(() => '');
            const scanned = await skillsService.scanSkills(currentDir || undefined, true);
            setSkillsList(scanned);
        } catch (err) {
            console.error('[MemoryVault] Failed to load skills:', err);
        } finally {
            setIsLoadingSkills(false);
        }
    }, []);

    const loadRules = useCallback(() => {
        const rules = customSlashService.getRules();
        setRulesList(rules || []);
    }, []);

    const handleMentionSkill = (e: React.MouseEvent, skill: SkillItem) => {
        e.stopPropagation();
        const skillLocation = skill.location || `~/.arc/skills/${skill.name}/SKILL.xml`;
        const inlinePreview = skill.body ? `\n\n<skill_directives name="${skill.name}">\n${skill.body.trim()}\n</skill_directives>` : '';
        window.dispatchEvent(
            new CustomEvent('mention-to-ai', {
                detail: {
                    type: 'command',
                    label: skill.title || skill.name,
                    content: `[SKILL ATTACHED: ${skill.title || skill.name}]\nLocation: ${skillLocation}\nDescription: ${skill.description}\nDirective: Apply the attached skill directives directly (or use 'read_file' on "${skillLocation}" if additional file inspection is needed).${inlinePreview}`,
                    source: 'slash-skill',
                    icon: skill.icon || 'smart_toy',
                    color: skill.color || '#a855f7',
                    metadata: {
                        icon: skill.icon || 'smart_toy',
                        color: skill.color || '#a855f7',
                        source: 'slash-skill'
                    }
                }
            })
        );
        arcToast.success(`Tagged /skill:${skill.name} into AI Chat`);
    };

    const handleMentionSystemAction = (e: React.MouseEvent, action: SystemActionDef) => {
        e.stopPropagation();
        window.dispatchEvent(
            new CustomEvent('mention-to-ai', {
                detail: {
                    type: 'command',
                    label: action.label,
                    content: action.directives || action.command,
                    source: 'slash-command',
                    icon: action.icon,
                    color: action.color,
                    metadata: {
                        icon: action.icon,
                        color: action.color,
                        source: 'slash-command'
                    }
                }
            })
        );
        arcToast.success(`Tagged ${action.command} into AI Chat`);
    };

    const handleMentionRule = (e: React.MouseEvent, rule: CustomSlashItem) => {
        e.stopPropagation();
        window.dispatchEvent(
            new CustomEvent('mention-to-ai', {
                detail: {
                    type: 'command',
                    label: rule.label,
                    content: `<<RULE:${rule.name}>>\n${rule.content}\n<<END>>`,
                    source: 'slash-rule',
                    icon: rule.icon || 'verified_user',
                    color: rule.color || '#10b981',
                    metadata: {
                        icon: rule.icon || 'verified_user',
                        color: rule.color || '#10b981',
                        source: 'slash-rule'
                    }
                }
            })
        );
        arcToast.success(`Tagged /rule:${rule.name} into AI Chat`);
    };

    const filteredSkills = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return skillsList;
        return skillsList.filter(s => 
            s.title.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q) ||
            s.id.toLowerCase().includes(q)
        );
    }, [skillsList, searchQuery]);

    const filteredSystemActions = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return SYSTEM_ACTIONS;
        return SYSTEM_ACTIONS.filter(a =>
            a.label.toLowerCase().includes(q) ||
            a.command.toLowerCase().includes(q) ||
            a.desc.toLowerCase().includes(q) ||
            a.category.toLowerCase().includes(q)
        );
    }, [searchQuery]);

    const filteredRules = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return rulesList;
        return rulesList.filter(r => 
            r.name.toLowerCase().includes(q) ||
            r.label.toLowerCase().includes(q) ||
            (r.content || '').toLowerCase().includes(q)
        );
    }, [rulesList, searchQuery]);

    const handleSaveSkill = async () => {
        const cleanTitle = skillEditForm.title.trim();
        const cleanDesc = skillEditForm.description.trim();
        const cleanBody = skillEditForm.body.trim();
        if (!cleanTitle || !cleanDesc || !cleanBody) {
            arcToast.error('Please fill all three fields to save the skill');
            return;
        }

        const rawSlug = skillEditForm.name || cleanTitle.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        const cleanName = (rawSlug.slice(0, 32) || 'custom-skill').toLowerCase();

        try {
            await skillsService.createSkill({
                name: cleanName,
                title: cleanTitle,
                description: skillEditForm.description.trim() || `${cleanTitle} action directives`,
                body: skillEditForm.body.trim(),
                scope: 'global',
                projectPath: undefined
            });

            await customSlashService.saveItem({
                id: `/skill:${cleanName}`,
                name: cleanName,
                label: cleanTitle,
                desc: skillEditForm.description.trim() || `${cleanTitle} action directives`,
                content: skillEditForm.body.trim(),
                type: 'skill',
                icon: 'smart_toy',
                color: '#a855f7'
            });

            arcToast.success(`Saved skill /skill:${cleanName}`);
            setFullPaneState({ mode: 'none' });
            await loadSkills();
        } catch (err: any) {
            console.error('[MemoryVault] Save skill error:', err);
            arcToast.error(err?.toString() || 'Failed to save skill');
        }
    };

    const handleDeleteSkill = async (skill: SkillItem) => {
        try {
            await customSlashService.deleteItem(skill.id);
            if (skill.fullPath) {
                await invoke('delete_file', { path: skill.fullPath }).catch(() => {});
            }
            arcToast.success(`Deleted skill ${skill.name}`);
            setFullPaneState({ mode: 'none' });
            await loadSkills();
        } catch (err: any) {
            console.error('[MemoryVault] Delete skill failed:', err);
            arcToast.error('Failed to delete skill');
        }
    };

    const handleSaveRule = async () => {
        const cleanLabel = ruleEditForm.label.trim();
        const cleanContent = ruleEditForm.content.trim();
        if (!cleanLabel || !cleanContent) {
            arcToast.error('Please fill all fields to save the rule');
            return;
        }

        const rawSlug = ruleEditForm.name || cleanLabel.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
        const cleanName = (rawSlug.slice(0, 32) || 'custom-rule').toLowerCase();

        const tokens = estimateTokenCount(ruleEditForm.content);
        if (tokens > 2000) {
            arcToast.error(`Directive exceeds 2000 token limit (${tokens}/2000)`);
            return;
        }

        try {
            await customSlashService.saveItem({
                id: `/rule:${cleanName}`,
                name: cleanName,
                label: cleanLabel,
                desc: ruleEditForm.content.split('\n')[0].slice(0, 60),
                content: ruleEditForm.content.trim(),
                type: 'rule',
                icon: 'gavel',
                color: '#8b5cf6'
            });

            arcToast.success(`Saved rule /rule:${cleanName}`);
            setFullPaneState({ mode: 'none' });
            loadRules();
        } catch (err: any) {
            console.error('[MemoryVault] Save rule failed:', err);
            arcToast.error('Failed to save rule');
        }
    };

    const handleDeleteRule = async (rule: CustomSlashItem) => {
        try {
            const ok = await customSlashService.deleteItem(rule.id);
            if (ok) {
                arcToast.success(`Deleted rule ${rule.name}`);
                setFullPaneState({ mode: 'none' });
                loadRules();
            } else {
                arcToast.error('Built-in rules cannot be deleted');
            }
        } catch (err: any) {
            console.error('[MemoryVault] Delete rule failed:', err);
            arcToast.error('Failed to delete rule');
        }
    };

    return {
        skillsList,
        isLoadingSkills,
        skillEditForm,
        setSkillEditForm,
        rulesList,
        ruleEditForm,
        setRuleEditForm,
        loadSkills,
        loadRules,
        handleMentionSkill,
        handleMentionSystemAction,
        handleMentionRule,
        filteredSkills,
        filteredSystemActions,
        filteredRules,
        handleSaveSkill,
        handleDeleteSkill,
        handleSaveRule,
        handleDeleteRule,
    };
}
