import { ArcAutonomyMode, ArcConfig } from './arcConfigTypes';

export function normalizeAutonomyMode(raw: unknown): ArcAutonomyMode {
    const value = String(raw || '').trim();
    if (value === 'autonomous' || value === 'full-auto') return 'autonomous';
    if (value === 'restricted' || value === 'manual' || value === 'always_ask' || value === 'no') {
        return 'restricted';
    }
    return 'auto_choose';
}

export function normalizeSttVariant(raw: unknown): 'tiny' | 'small' | 'medium' {
    const value = String(raw || '').trim().toLowerCase();
    if (value === 'tiny' || value === 'medium') return value;
    return 'small';
}

export function normalizeVoiceEngine(raw: unknown): 'cloud' | 'local' {
    return raw === 'cloud' ? 'cloud' : 'local';
}

function setLS(key: string, value: string): void {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(key, value);
    } catch {}
}

function removeLS(key: string): void {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.removeItem(key);
    } catch {}
}

function buildSidebarExtensionsStoragePayload(visibleIds: string[]): string {
    const enabled = new Set(visibleIds || []);
    const items = [
        { id: 'circuit', icon: 'developer_board', label: 'Pico', visible: enabled.has('circuit') },
        { id: 'office', icon: 'article', label: 'Arc Office', visible: enabled.has('office') },
    ];
    return JSON.stringify(items);
}

/**
 * Scans existing localStorage keys once when ~/.arc/config.toml does not exist yet.
 */
export function readLegacyLocalStorage(): Partial<ArcConfig> {
    if (typeof localStorage === 'undefined') return {};

    const res: any = {
        agent: {},
        editor: {},
        appearance: {},
        workspace: {},
        audio: {},
        voice: {},
        business: {},
    };

    try {
        // Agent
        const selectedModel = localStorage.getItem('arc_selected_model');
        if (selectedModel) res.agent.model = selectedModel;

        const autonomy = localStorage.getItem('arc-agent-autonomy');
        if (autonomy) res.agent.autonomy_mode = normalizeAutonomyMode(autonomy);

        const openRouterKey = localStorage.getItem('openrouter_api_key');
        if (openRouterKey) res.agent.openrouter_api_key = openRouterKey;

        const toolApproval = localStorage.getItem('arc_tool_approval_mode');
        if (toolApproval === 'auto' || toolApproval === 'selected') res.agent.tool_approval_mode = toolApproval;

        const queueMode = localStorage.getItem('arc_agent_queue_mode');
        if (queueMode === 'queue' || queueMode === 'immediate') res.agent.queue_mode = queueMode;

        const shiftMode = localStorage.getItem('arc_subagent_shift_mode');
        if (shiftMode === 'auto_shift' || shiftMode === 'keep_main_agent') {
            res.agent.subagent_shift_mode = shiftMode;
        }

        const respStyle = localStorage.getItem('arc-response-style');
        if (respStyle === 'creative' || respStyle === 'balanced' || respStyle === 'precise') {
            res.agent.response_style = respStyle;
        }

        const pruning = localStorage.getItem('arc-context-pruning');
        if (pruning !== null) res.agent.context_pruning = pruning !== 'false';

        const intentSuggestions = localStorage.getItem('arc-enable_intent_suggestions');
        if (intentSuggestions !== null) res.agent.enable_intent_suggestions = intentSuggestions !== 'false';

        const showTranscripts = localStorage.getItem('arc_voice_show_transcripts');
        if (showTranscripts !== null) res.agent.show_transcripts = showTranscripts !== 'false';

        const sttProvider = localStorage.getItem('arc_voice_stt_provider');
        if (sttProvider) {
            res.agent.voice_stt_provider = sttProvider === 'deepgram' ? 'cloud' : sttProvider;
        }

        const restrictedRaw = localStorage.getItem('arc-agent-restricted-tools');
        if (restrictedRaw) {
            const arr = JSON.parse(restrictedRaw);
            if (Array.isArray(arr)) res.agent.restricted_tools = arr;
        }
        const hilRaw = localStorage.getItem('arc-agent-hil-whitelist');
        if (hilRaw) {
            const arr = JSON.parse(hilRaw);
            if (Array.isArray(arr)) res.agent.hil_whitelist = arr;
        }
        const allowedToolsRaw = localStorage.getItem('arc_allowed_tools');
        if (allowedToolsRaw) {
            const arr = JSON.parse(allowedToolsRaw);
            if (Array.isArray(arr)) res.agent.allowed_tools = arr;
        }

        // Editor
        const fontSize = localStorage.getItem('arc-editor-font-size');
        if (fontSize) res.editor.font_size = Number(fontSize) || 14;

        const showMinimap = localStorage.getItem('arc-editor-show-minimap');
        if (showMinimap !== null) res.editor.show_minimap = showMinimap === 'true';

        // Appearance
        const theme = localStorage.getItem('arc-theme-id');
        if (theme) res.appearance.theme = theme;

        const customPrimary = localStorage.getItem('arc-theme-custom-primary');
        if (customPrimary) res.appearance.custom_primary_accent = customPrimary;

        const customSecondary = localStorage.getItem('arc-theme-custom-secondary');
        if (customSecondary) res.appearance.custom_secondary_accent = customSecondary;

        const bgStyle = localStorage.getItem('arc-bg-style');
        if (bgStyle === 'gradient' || bgStyle === 'solid') res.appearance.bg_style = bgStyle;

        const fsChat = localStorage.getItem('arc-fullscreen-chat-enabled');
        if (fsChat !== null) res.appearance.fullscreen_chat = fsChat !== 'false';

        const bypass = localStorage.getItem('arc-bypass-splash-screen');
        if (bypass !== null) res.appearance.bypass_splash = bypass === 'true';

        const runBg = localStorage.getItem('arc-run-in-background');
        if (runBg !== null) res.appearance.run_in_background = runBg !== 'false';

        const launchMode = localStorage.getItem('arc-app-mode');
        if (launchMode === 'agent' || launchMode === 'code') res.appearance.default_launch_mode = launchMode;

        // Workspace
        const sidebarRaw = localStorage.getItem('arc-sidebar-extensions');
        if (sidebarRaw) {
            const parsed = JSON.parse(sidebarRaw);
            if (Array.isArray(parsed)) {
                res.workspace.sidebar_extensions = parsed
                    .filter((item: any) => item && item.visible && typeof item.id === 'string')
                    .map((item: any) => item.id);
            }
        }

        // Audio
        const audioMaster = localStorage.getItem('arc_audio_cues_enabled');
        if (audioMaster !== null) res.audio.master_enabled = audioMaster !== 'false';
        const audioVol = localStorage.getItem('arc_audio_cues_volume');
        if (audioVol !== null && Number.isFinite(Number(audioVol))) {
            res.audio.volume = Math.round(Number(audioVol) * 100);
        }
        const audioBoard = localStorage.getItem('arc_sound_board_events');
        if (audioBoard !== null) res.audio.board_events = audioBoard !== 'false';
        const audioBuild = localStorage.getItem('arc_sound_build_events');
        if (audioBuild !== null) res.audio.build_events = audioBuild !== 'false';
        const audioAgent = localStorage.getItem('arc_sound_agent_completion');
        if (audioAgent !== null) res.audio.agent_completion = audioAgent !== 'false';
        const audioBgOnly = localStorage.getItem('arc_sound_agent_background_only');
        if (audioBgOnly !== null) res.audio.agent_background_only = audioBgOnly === 'true';
        const audioEcho = localStorage.getItem('arc_sound_echo_events');
        if (audioEcho !== null) res.audio.echo_events = audioEcho !== 'false';

        // Voice
        const sttEng = localStorage.getItem('arc_stt_engine');
        if (sttEng === 'cloud' || sttEng === 'local') res.voice.stt_engine = sttEng;
        const ttsEng = localStorage.getItem('arc_tts_engine');
        if (ttsEng === 'cloud' || ttsEng === 'local') res.voice.tts_engine = ttsEng;
        const voiceEng = localStorage.getItem('arc_voice_engine');
        if (voiceEng === 'cloud' || voiceEng === 'local' || voiceEng === 'off') res.voice.engine_mode = voiceEng;
        const sttVar = localStorage.getItem('arc_stt_model_variant');
        if (sttVar) res.voice.stt_variant = normalizeSttVariant(sttVar);
        const sttThreads = Number(localStorage.getItem('arc_stt_threads'));
        if (Number.isFinite(sttThreads) && sttThreads > 0) res.voice.stt_threads = sttThreads;
        const sttNorm = localStorage.getItem('arc_stt_normalize_terms');
        if (sttNorm !== null) res.voice.stt_normalize_terms = sttNorm !== 'false';
        const sttTtl = localStorage.getItem('arc_stt_keep_warm_ttl_secs');
        if (sttTtl !== null && Number.isFinite(Number(sttTtl))) res.voice.stt_keep_warm_ttl_secs = Number(sttTtl);
        const localTtsVoice = localStorage.getItem('arc_local_tts_voice');
        if (localTtsVoice) res.voice.local_tts_voice = localTtsVoice;
        const googleTtsVoice = localStorage.getItem('arc_google_tts_voice');
        if (googleTtsVoice) res.voice.google_tts_voice = googleTtsVoice;
        const googleTtsSpeed = localStorage.getItem('arc_google_tts_speed');
        if (googleTtsSpeed !== null && Number.isFinite(Number(googleTtsSpeed))) {
            res.voice.google_tts_speed = Number(googleTtsSpeed);
        }

        // Business
        const profileRaw = localStorage.getItem('arc_saved_profile');
        if (profileRaw) {
            const parsed = JSON.parse(profileRaw);
            if (parsed.companyName) res.business.company_name = parsed.companyName;
            if (parsed.fullName) res.business.full_name = parsed.fullName;
            if (parsed.phone) res.business.phone = parsed.phone;
            if (parsed.gstin) res.business.gstin = parsed.gstin;
        }
    } catch {}

    return res;
}

/**
 * Synchronizes a single ArcConfig section/key into its corresponding localStorage cache key(s).
 */
export function syncKeyToLocalStorage(section: string, key: string, value: any): void {
    if (typeof localStorage === 'undefined') return;

    if (section === 'agent') {
        if (key === 'model' && value) setLS('arc_selected_model', String(value));
        if (key === 'autonomy_mode') setLS('arc-agent-autonomy', normalizeAutonomyMode(value));
        if (key === 'tool_approval_mode') setLS('arc_tool_approval_mode', String(value));
        if (key === 'queue_mode') setLS('arc_agent_queue_mode', String(value));
        if (key === 'subagent_shift_mode') setLS('arc_subagent_shift_mode', String(value));
        if (key === 'response_style') setLS('arc-response-style', String(value));
        if (key === 'context_pruning') setLS('arc-context-pruning', String(Boolean(value)));
        if (key === 'enable_intent_suggestions') setLS('arc-enable_intent_suggestions', String(Boolean(value)));
        if (key === 'show_transcripts') setLS('arc_voice_show_transcripts', String(Boolean(value)));
        if (key === 'voice_stt_provider') setLS('arc_voice_stt_provider', String(value));
        if (key === 'openrouter_api_key') {
            if (value) setLS('openrouter_api_key', String(value));
            else removeLS('openrouter_api_key');
        }
        if (key === 'restricted_tools' && Array.isArray(value)) {
            setLS('arc-agent-restricted-tools', JSON.stringify(value));
        }
        if (key === 'hil_whitelist' && Array.isArray(value)) {
            setLS('arc-agent-hil-whitelist', JSON.stringify(value));
        }
        if (key === 'allowed_tools' && Array.isArray(value) && value.length > 0) {
            setLS('arc_allowed_tools', JSON.stringify(value));
        }
        return;
    }

    if (section === 'editor') {
        if (key === 'font_size') setLS('arc-editor-font-size', String(value));
        if (key === 'show_minimap') setLS('arc-editor-show-minimap', String(Boolean(value)));
        return;
    }

    if (section === 'appearance') {
        if (key === 'theme' && value) setLS('arc-theme-id', String(value));
        if (key === 'custom_primary_accent') {
            if (value) setLS('arc-theme-custom-primary', String(value));
            else removeLS('arc-theme-custom-primary');
        }
        if (key === 'custom_secondary_accent') {
            if (value) setLS('arc-theme-custom-secondary', String(value));
            else removeLS('arc-theme-custom-secondary');
        }
        if (key === 'bg_style') setLS('arc-bg-style', value === 'solid' ? 'solid' : 'gradient');
        if (key === 'fullscreen_chat') setLS('arc-fullscreen-chat-enabled', String(Boolean(value)));
        if (key === 'bypass_splash') setLS('arc-bypass-splash-screen', String(Boolean(value)));
        if (key === 'run_in_background') setLS('arc-run-in-background', String(Boolean(value)));
        if (key === 'default_launch_mode' && value) {
            setLS('arc-app-mode', String(value));
            setLS('arc-last-primary-mode', String(value));
        }
        return;
    }

    if (section === 'workspace') {
        if (key === 'sidebar_extensions' && Array.isArray(value)) {
            setLS('arc-sidebar-extensions', buildSidebarExtensionsStoragePayload(value));
        }
        return;
    }

    if (section === 'audio') {
        if (key === 'master_enabled') setLS('arc_audio_cues_enabled', String(Boolean(value)));
        if (key === 'volume') setLS('arc_audio_cues_volume', String(Math.max(0, Math.min(1, Number(value) / 100))));
        if (key === 'board_events') setLS('arc_sound_board_events', String(Boolean(value)));
        if (key === 'build_events') setLS('arc_sound_build_events', String(Boolean(value)));
        if (key === 'agent_completion') setLS('arc_sound_agent_completion', String(Boolean(value)));
        if (key === 'agent_background_only') setLS('arc_sound_agent_background_only', String(Boolean(value)));
        if (key === 'echo_events') setLS('arc_sound_echo_events', String(Boolean(value)));
        return;
    }

    if (section === 'voice') {
        if (key === 'engine_mode') setLS('arc_voice_engine', String(value));
        if (key === 'stt_engine') setLS('arc_stt_engine', normalizeVoiceEngine(value));
        if (key === 'tts_engine') setLS('arc_tts_engine', normalizeVoiceEngine(value));
        if (key === 'stt_variant') setLS('arc_stt_model_variant', normalizeSttVariant(value));
        if (key === 'stt_threads') setLS('arc_stt_threads', String(Number(value) || 4));
        if (key === 'stt_normalize_terms') setLS('arc_stt_normalize_terms', String(Boolean(value)));
        if (key === 'stt_keep_warm_ttl_secs') setLS('arc_stt_keep_warm_ttl_secs', String(Number(value) || 0));
        if (key === 'local_tts_voice' && value) setLS('arc_local_tts_voice', String(value));
        if (key === 'google_tts_voice' && value) setLS('arc_google_tts_voice', String(value));
        if (key === 'google_tts_speed') setLS('arc_google_tts_speed', Number(value || 1.0).toFixed(2));
    }
}

/**
 * Synchronizes an entire ArcConfig snapshot back to localStorage for fast synchronous reads on next boot.
 */
export function syncConfigToLocalStorage(cfg: ArcConfig): void {
    if (typeof localStorage === 'undefined') return;
    const sections: Array<keyof ArcConfig> = ['agent', 'editor', 'appearance', 'workspace', 'audio', 'voice'];
    for (const section of sections) {
        const group = cfg[section];
        if (!group || typeof group !== 'object') continue;
        for (const [key, value] of Object.entries(group)) {
            syncKeyToLocalStorage(section, key, value);
        }
    }
}
