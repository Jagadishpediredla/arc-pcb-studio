/**
 * ModelStore — Global Zustand store for the user-selected LLM model.
 *
 * Single source of truth across CODING, SHOPPEE, OFFICE, PICO agents.
 * Synchronized with Cloud Run SSOT (via modelStore service) and supports
 * custom models added dynamically by the user with localStorage persistence.
 */

import { create } from 'zustand';
import { safeLocalStorageSet } from '../utils/lifecycleDisposable';
import { getModels, getDefaultModel, subscribeToModelStore } from '../services/modelStore';
import { arcConfigManager } from '../services/config/arcConfigManager';

const STORAGE_KEY = 'arc_selected_model';
const CUSTOM_MODELS_STORAGE_KEY = 'arc_custom_models';

export interface ModelItem {
    id: string;
    name: string;
    category?: string;
    provider?: string;
    isCustom?: boolean;
}

interface ModelState {
    selectedModel: string;
    customModels: ModelItem[];
    availableModels: ModelItem[];
    setSelectedModel: (model: string) => void;
    setAvailableModels: (models: ModelItem[]) => void;
    addCustomModel: (modelId: string, customName?: string) => ModelItem;
    renameCustomModel: (oldModelId: string, newModelId: string, newName?: string) => ModelItem | null;
    removeCustomModel: (modelId: string) => void;
}

function inferProviderFromId(modelId: string, explicitProvider?: string): string {
    if (explicitProvider && explicitProvider.trim()) return explicitProvider.trim().toLowerCase();
    const id = modelId.trim().toLowerCase();
    if (id.startsWith('gemini-') || id.startsWith('google/')) return 'google';
    if (id.startsWith('deepseek-ai/') || id.startsWith('nvidia/') || id.startsWith('zai-org/')) return 'river';
    if (!id.includes('/') && id.includes(':free')) return 'tokenharbor';
    return 'openrouter';
}

function loadCustomModels(): ModelItem[] {
    if (typeof localStorage === 'undefined') return [];
    try {
        const raw = localStorage.getItem(CUSTOM_MODELS_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed.filter((m: any) => m && typeof m.id === 'string' && !m.id.includes('flm::'));
            }
        }
    } catch (e) {
        console.warn('[ModelStore] Failed to load custom models from localStorage:', e);
    }
    return [];
}

function saveCustomModels(models: ModelItem[]): void {
    if (typeof localStorage === 'undefined') return;
    try {
        safeLocalStorageSet(CUSTOM_MODELS_STORAGE_KEY, JSON.stringify(models));
    } catch (e) {
        console.warn('[ModelStore] Failed to save custom models to localStorage:', e);
    }
}

const initialCustom = loadCustomModels();

function getInitialModels(): ModelItem[] {
    const cloudModels = getModels();
    const seenIds = new Set<string>();
    const res: ModelItem[] = [];

    if (cloudModels && cloudModels.length > 0) {
        for (const m of cloudModels) {
            if (!m?.id || m.id.includes('flm::')) continue;
            if (!seenIds.has(m.id)) {
                seenIds.add(m.id);
                res.push({
                    id: m.id,
                    name: m.name,
                    category: m.category,
                    provider: inferProviderFromId(m.id, m.provider),
                    isCustom: false,
                });
            }
        }
    }

    for (const c of initialCustom) {
        if (!seenIds.has(c.id)) {
            seenIds.add(c.id);
            res.push({ ...c, isCustom: true });
        }
    }
    return res;
}

const initialAvailable = getInitialModels();
const rawStoredModel = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
const sanitizedStoredModel = rawStoredModel && !rawStoredModel.includes('flm::') && rawStoredModel !== 'agnes-3.0-flash'
    ? rawStoredModel
    : null;
const initialSelected = sanitizedStoredModel || getDefaultModel() || initialAvailable[0]?.id || '';

if (typeof localStorage !== 'undefined' && rawStoredModel !== initialSelected && initialSelected) {
    try {
        safeLocalStorageSet(STORAGE_KEY, initialSelected);
    } catch {}
}

export const useModelStore = create<ModelState>((set, get) => ({
    selectedModel: initialSelected,
    customModels: initialCustom,
    availableModels: initialAvailable,

    setSelectedModel: (model) => {
        if (!model || model.includes('flm::') || model === 'agnes-3.0-flash') return;
        if (typeof localStorage !== 'undefined') {
            safeLocalStorageSet(STORAGE_KEY, model);
        }
        arcConfigManager.set('agent', 'model', model);
        set({ selectedModel: model });
    },

    setAvailableModels: (models) => {
        const custom = get().customModels;
        const seenIds = new Set<string>();
        const merged: ModelItem[] = [];

        // Cloud Engine models
        for (const m of models) {
            if (!m?.id || m.id.includes('flm::')) continue;
            if (!seenIds.has(m.id)) {
                seenIds.add(m.id);
                merged.push({
                    id: m.id,
                    name: m.name,
                    category: m.category,
                    provider: inferProviderFromId(m.id, m.provider),
                    isCustom: false,
                });
            }
        }

        // Custom models preserved
        for (const c of custom) {
            if (!seenIds.has(c.id)) {
                seenIds.add(c.id);
                merged.push({ ...c, isCustom: true });
            }
        }

        set({ availableModels: merged });
    },

    addCustomModel: (modelId: string, customName?: string) => {
        const trimmedId = modelId.trim();
        if (!trimmedId) {
            throw new Error('Model ID cannot be empty');
        }

        const provider = inferProviderFromId(trimmedId);
        const isGoogle = provider === 'google';
        const isFree = trimmedId.includes(':free');
        const defaultName = customName?.trim() || trimmedId.split('/').pop()?.replace(':free', '') || trimmedId;

        const newModel: ModelItem = {
            id: trimmedId,
            name: defaultName,
            category: isGoogle ? 'Google GenAI' : isFree ? 'OpenRouter Free' : 'Custom Model',
            provider,
            isCustom: true,
        };

        const existingCustom = loadCustomModels().filter(m => m.id !== trimmedId);
        const updatedCustom = [newModel, ...existingCustom];
        saveCustomModels(updatedCustom);

        set(state => {
            const filteredAvailable = state.availableModels.filter(m => m.id !== trimmedId);
            return {
                customModels: updatedCustom,
                availableModels: [newModel, ...filteredAvailable],
                selectedModel: trimmedId,
            };
        });

        if (typeof localStorage !== 'undefined') {
            safeLocalStorageSet(STORAGE_KEY, trimmedId);
        }

        return newModel;
    },

    renameCustomModel: (oldModelId: string, newModelId: string, newName?: string) => {
        const trimmedOld = oldModelId.trim();
        const trimmedNew = newModelId.trim() || trimmedOld;
        if (!trimmedOld || !trimmedNew) return null;

        const existingList = loadCustomModels();
        const target = existingList.find(m => m.id === trimmedOld);
        if (!target) return null;

        const provider = inferProviderFromId(trimmedNew, target.provider);
        const updatedItem: ModelItem = {
            ...target,
            id: trimmedNew,
            name: newName?.trim() || target.name || trimmedNew,
            provider,
            isCustom: true,
        };

        const updatedCustom = existingList
            .filter(m => m.id !== trimmedOld && m.id !== trimmedNew);
        updatedCustom.unshift(updatedItem);
        saveCustomModels(updatedCustom);

        set(state => {
            const nextAvailable = state.availableModels.map(m =>
                m.id === trimmedOld ? updatedItem : m
            );
            const nextSelected = state.selectedModel === trimmedOld ? trimmedNew : state.selectedModel;
            if (typeof localStorage !== 'undefined' && nextSelected) {
                safeLocalStorageSet(STORAGE_KEY, nextSelected);
            }
            return {
                customModels: updatedCustom,
                availableModels: nextAvailable,
                selectedModel: nextSelected,
            };
        });

        return updatedItem;
    },

    removeCustomModel: (modelId: string) => {
        const trimmedId = modelId.trim();
        const updatedCustom = loadCustomModels().filter(m => m.id !== trimmedId);
        saveCustomModels(updatedCustom);

        set(state => {
            const updatedAvailable = state.availableModels.filter(m => m.id !== trimmedId);
            const newSelected = state.selectedModel === trimmedId
                ? (getDefaultModel() || updatedAvailable[0]?.id || '')
                : state.selectedModel;

            if (typeof localStorage !== 'undefined' && newSelected) {
                safeLocalStorageSet(STORAGE_KEY, newSelected);
            }

            return {
                customModels: updatedCustom,
                availableModels: updatedAvailable,
                selectedModel: newSelected,
            };
        });
    },
}));

// Sync with Cloud Run models updates
if (typeof window !== 'undefined') {
    subscribeToModelStore(() => {
        const cloudModels = getModels();
        if (cloudModels && cloudModels.length > 0) {
            const state = useModelStore.getState();
            state.setAvailableModels(cloudModels.map(m => ({
                id: m.id,
                name: m.name,
                category: m.category,
                provider: m.provider,
                isCustom: false,
            })));
            const current = state.selectedModel;
            const isValidCloud = cloudModels.some(m => m.id === current);
            const isValidCustom = state.customModels.some(c => c.id === current);
            if (!isValidCloud && !isValidCustom) {
                const fallback = getDefaultModel() || cloudModels[0]?.id;
                if (fallback) {
                    state.setSelectedModel(fallback);
                }
            }
        }
    });
}
