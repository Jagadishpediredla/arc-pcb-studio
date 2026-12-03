export type ArcAutonomyMode = 'autonomous' | 'auto_choose' | 'restricted';

export interface ArcAgentConfig {
    model: string;
    default_subagent_model: string;
    autonomy_mode: ArcAutonomyMode;
    tool_approval_mode: 'auto' | 'selected';
    queue_mode: 'queue' | 'immediate';
    subagent_shift_mode: 'auto_shift' | 'keep_main_agent';
    response_style: 'creative' | 'balanced' | 'precise';
    context_pruning: boolean;
    enable_intent_suggestions: boolean;
    voice_stt_provider: 'local' | 'cloud' | 'auto';
    voice_stt_model: string;
    show_transcripts: boolean;
    openrouter_api_key: string;
    restricted_tools: string[];
    hil_whitelist: string[];
    allowed_tools: string[];
}

export interface ArcEditorConfig {
    font_size: number;
    show_minimap: boolean;
    tab_size: number;
    word_wrap: 'on' | 'off' | 'wordWrapColumn' | 'bounded';
    format_on_save: boolean;
    line_numbers: 'on' | 'off' | 'relative';
}

export interface ArcAppearanceConfig {
    theme: string;
    custom_primary_accent: string;
    custom_secondary_accent: string;
    bg_style: 'gradient' | 'solid';
    fullscreen_chat: boolean;
    bypass_splash: boolean;
    run_in_background: boolean;
    default_launch_mode: 'agent' | 'code';
}

export interface ArcWorkspaceConfig {
    sketchbook_path: string;
    cli_path: string;
    board_manager_urls: string[];
    sidebar_extensions: string[];
}

export interface ArcAudioConfig {
    master_enabled: boolean;
    volume: number;
    board_events: boolean;
    build_events: boolean;
    agent_completion: boolean;
    agent_background_only: boolean;
    echo_events: boolean;
}

export interface ArcVoiceConfig {
    engine_mode: 'cloud' | 'local' | 'off';
    stt_engine: 'cloud' | 'local';
    tts_engine: 'cloud' | 'local';
    stt_variant: 'tiny' | 'small' | 'medium';
    stt_threads: number;
    stt_normalize_terms: boolean;
    stt_keep_warm_ttl_secs: number;
    tts_speaker_id: number;
    tts_speed: number;
    local_tts_voice: string;
    google_tts_voice: string;
    google_tts_speed: number;
    speech_to_text: boolean;
    text_to_speech: boolean;
}

export interface ArcBusinessConfig {
    company_name: string;
    full_name: string;
    phone: string;
    gstin: string;
    delivery_notes: string;
}

export interface ArcConfig {
    version: string;
    agent: ArcAgentConfig;
    editor: ArcEditorConfig;
    appearance: ArcAppearanceConfig;
    workspace: ArcWorkspaceConfig;
    audio: ArcAudioConfig;
    voice: ArcVoiceConfig;
    business: ArcBusinessConfig;
}

export const DEFAULT_ARC_CONFIG: ArcConfig = {
    version: '1.0',
    agent: {
        model: 'deepseek/deepseek-v4.1-flash',
        default_subagent_model: 'xiaomi/mimo-v2.6-flash',
        autonomy_mode: 'auto_choose',
        tool_approval_mode: 'auto',
        queue_mode: 'queue',
        subagent_shift_mode: 'auto_shift',
        response_style: 'balanced',
        context_pruning: true,
        enable_intent_suggestions: true,
        voice_stt_provider: 'local',
        voice_stt_model: 'moonshine-small',
        show_transcripts: true,
        openrouter_api_key: '',
        restricted_tools: [],
        hil_whitelist: [],
        allowed_tools: [],
    },
    editor: {
        font_size: 14,
        show_minimap: false,
        tab_size: 4,
        word_wrap: 'on',
        format_on_save: true,
        line_numbers: 'on',
    },
    appearance: {
        theme: 'codex-dark',
        custom_primary_accent: '',
        custom_secondary_accent: '',
        bg_style: 'gradient',
        fullscreen_chat: true,
        bypass_splash: false,
        run_in_background: true,
        default_launch_mode: 'agent',
    },
    workspace: {
        sketchbook_path: 'C:/Users/jagadeesh/Documents/Arduino',
        cli_path: '',
        board_manager_urls: [
            'https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json',
            'https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json',
        ],
        sidebar_extensions: ['office'],
    },
    audio: {
        master_enabled: true,
        volume: 80,
        board_events: true,
        build_events: true,
        agent_completion: true,
        agent_background_only: false,
        echo_events: true,
    },
    voice: {
        engine_mode: 'local',
        stt_engine: 'local',
        tts_engine: 'local',
        stt_variant: 'small',
        stt_threads: 4,
        stt_normalize_terms: true,
        stt_keep_warm_ttl_secs: 120,
        tts_speaker_id: 0,
        tts_speed: 1.0,
        local_tts_voice: 'Easton',
        google_tts_voice: 'Kore',
        google_tts_speed: 1.0,
        speech_to_text: true,
        text_to_speech: true,
    },
    business: {
        company_name: '',
        full_name: '',
        phone: '',
        gstin: '',
        delivery_notes: '',
    },
};

export function cloneArcConfig(cfg: ArcConfig): ArcConfig {
    return {
        version: cfg.version,
        agent: {
            ...cfg.agent,
            restricted_tools: [...(cfg.agent.restricted_tools || [])],
            hil_whitelist: [...(cfg.agent.hil_whitelist || [])],
            allowed_tools: [...(cfg.agent.allowed_tools || [])],
        },
        editor: { ...cfg.editor },
        appearance: { ...cfg.appearance },
        workspace: {
            ...cfg.workspace,
            board_manager_urls: [...(cfg.workspace.board_manager_urls || [])],
            sidebar_extensions: [...(cfg.workspace.sidebar_extensions || [])],
        },
        audio: { ...cfg.audio },
        voice: { ...cfg.voice },
        business: { ...cfg.business },
    };
}
