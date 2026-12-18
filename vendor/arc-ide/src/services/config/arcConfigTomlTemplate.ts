import { ArcConfig } from './arcConfigTypes';

/**
 * Serializes an ArcConfig object to a fully annotated, human- and agent-readable TOML format.
 */
export function serializeArcConfigToToml(cfg: ArcConfig): string {
    const quote = (s: string) => JSON.stringify(s || '');
    const stringArray = (arr: string[]) =>
        `[${(arr || []).map((item) => quote(item)).join(', ')}]`;
    const num = (v: unknown, fallback: number) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    };

    return `# ==============================================================================
# ARC IDE UNIFIED CONFIGURATION FILE (~/.arc/config.toml)
# ==============================================================================
# Authoritative settings file for Arc IDE, its agents, and its runtime.
# Changes made in Settings or directly in this file stay synchronized automatically.
# ==============================================================================

version = ${quote(cfg.version || '1.0')}

# ------------------------------------------------------------------------------
# [agent] - AI Agent, Reasoning & Autonomy Settings
# ------------------------------------------------------------------------------
[agent]
model = ${quote(cfg.agent.model)}
default_subagent_model = ${quote(cfg.agent.default_subagent_model)}

# Options: "autonomous", "auto_choose", "restricted"
autonomy_mode = ${quote(cfg.agent.autonomy_mode)}

# Options: "auto", "selected"
tool_approval_mode = ${quote(cfg.agent.tool_approval_mode)}

# Options: "queue", "immediate"
queue_mode = ${quote(cfg.agent.queue_mode)}

# Options: "auto_shift", "keep_main_agent"
subagent_shift_mode = ${quote(cfg.agent.subagent_shift_mode)}

# Options: "creative", "balanced", "precise"
response_style = ${quote(cfg.agent.response_style)}

context_pruning = ${Boolean(cfg.agent.context_pruning)}
enable_intent_suggestions = ${Boolean(cfg.agent.enable_intent_suggestions)}

# Options: "local", "cloud", "auto"
voice_stt_provider = ${quote(cfg.agent.voice_stt_provider)}
voice_stt_model = ${quote(cfg.agent.voice_stt_model)}
show_transcripts = ${Boolean(cfg.agent.show_transcripts)}
openrouter_api_key = ${quote(cfg.agent.openrouter_api_key)}
restricted_tools = ${stringArray(cfg.agent.restricted_tools)}
hil_whitelist = ${stringArray(cfg.agent.hil_whitelist)}
allowed_tools = ${stringArray(cfg.agent.allowed_tools)}

# ------------------------------------------------------------------------------
# [editor] - Code Editor & Monaco Environment
# ------------------------------------------------------------------------------
[editor]
font_size = ${num(cfg.editor.font_size, 14)}
show_minimap = ${Boolean(cfg.editor.show_minimap)}
tab_size = ${num(cfg.editor.tab_size, 4)}
word_wrap = ${quote(cfg.editor.word_wrap)}
format_on_save = ${Boolean(cfg.editor.format_on_save)}
line_numbers = ${quote(cfg.editor.line_numbers)}

# ------------------------------------------------------------------------------
# [appearance] - Theme, Accents & Display Shell
# ------------------------------------------------------------------------------
[appearance]
theme = ${quote(cfg.appearance.theme)}
custom_primary_accent = ${quote(cfg.appearance.custom_primary_accent)}
custom_secondary_accent = ${quote(cfg.appearance.custom_secondary_accent)}

# Background atmosphere: "gradient" or "solid"
bg_style = ${quote(cfg.appearance.bg_style || 'gradient')}
fullscreen_chat = ${Boolean(cfg.appearance.fullscreen_chat)}
bypass_splash = ${Boolean(cfg.appearance.bypass_splash)}
run_in_background = ${Boolean(cfg.appearance.run_in_background)}

# Options: "agent", "code"
default_launch_mode = ${quote(cfg.appearance.default_launch_mode)}

# ------------------------------------------------------------------------------
# [workspace] - Project Paths, Toolchains & Extensions
# ------------------------------------------------------------------------------
[workspace]
sketchbook_path = ${quote(cfg.workspace.sketchbook_path)}
cli_path = ${quote(cfg.workspace.cli_path)}
board_manager_urls = [
${(cfg.workspace.board_manager_urls || []).map((url) => `    ${quote(url)}`).join(',\n')}
]
sidebar_extensions = ${stringArray(cfg.workspace.sidebar_extensions)}

# ------------------------------------------------------------------------------
# [audio] - UI Sound Effects & Event Feedback
# ------------------------------------------------------------------------------
[audio]
master_enabled = ${Boolean(cfg.audio.master_enabled)}
volume = ${num(cfg.audio.volume, 80)}
board_events = ${Boolean(cfg.audio.board_events)}
build_events = ${Boolean(cfg.audio.build_events)}
agent_completion = ${Boolean(cfg.audio.agent_completion)}
agent_background_only = ${Boolean(cfg.audio.agent_background_only)}
echo_events = ${Boolean(cfg.audio.echo_events)}

# ------------------------------------------------------------------------------
# [voice] - Text-to-Speech & Speech-to-Text Engines
# ------------------------------------------------------------------------------
[voice]
engine_mode = ${quote(cfg.voice.engine_mode)}
stt_engine = ${quote(cfg.voice.stt_engine)}
tts_engine = ${quote(cfg.voice.tts_engine)}
stt_variant = ${quote(cfg.voice.stt_variant)}
stt_threads = ${num(cfg.voice.stt_threads, 4)}
stt_normalize_terms = ${Boolean(cfg.voice.stt_normalize_terms)}
stt_keep_warm_ttl_secs = ${num(cfg.voice.stt_keep_warm_ttl_secs, 120)}
tts_speaker_id = ${num(cfg.voice.tts_speaker_id, 0)}
tts_speed = ${num(cfg.voice.tts_speed, 1.0)}
local_tts_voice = ${quote(cfg.voice.local_tts_voice)}
google_tts_voice = ${quote(cfg.voice.google_tts_voice)}
google_tts_speed = ${num(cfg.voice.google_tts_speed, 1.0)}
speech_to_text = ${Boolean(cfg.voice.speech_to_text)}
text_to_speech = ${Boolean(cfg.voice.text_to_speech)}

# ------------------------------------------------------------------------------
# [business] - Business Profile, Billing & Procurement Settings
# ------------------------------------------------------------------------------
[business]
company_name = ${quote(cfg.business.company_name)}
full_name = ${quote(cfg.business.full_name)}
phone = ${quote(cfg.business.phone)}
gstin = ${quote(cfg.business.gstin)}
delivery_notes = ${quote(cfg.business.delivery_notes)}
`;
}
