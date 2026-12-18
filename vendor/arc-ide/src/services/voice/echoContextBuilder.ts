/**
 * echoContextBuilder.ts
 *
 * Manages Echo Agent active state and builds hidden System Context directives
 * (injected above User Message for both local and cloud streaming, never polluting
 * the visible user chat bubble).
 */

import { ChatMessage } from '../../types';
import { formatElapsedAge, getEchoVoiceTelemetry, resetEchoVoiceTelemetry } from './echoTelemetry';
import { SYSTEM_ACTIONS } from '../skills/systemActions';

const LEGACY_STORAGE_KEY = 'arc_echo_agent_active';

let echoAgentActiveRuntime = false;
let echoSpeakerMutedRuntime = false;
let echoMicMutedRuntime = false;
let pendingEchoClosedNotice = false;
const echoInitializedSessions = new Set<string>();

// Clear any legacy persisted Echo flag from prior runs so normal typed chats never boot with Echo stuck ON.
if (typeof localStorage !== 'undefined') {
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {}
}

export async function syncVoiceCompanionSkillFromDisk(): Promise<string> {
  return getVoiceCompanionBlock();
}

if (typeof window !== 'undefined') {
  void syncVoiceCompanionSkillFromDisk();
  window.addEventListener('arc-skills-updated', () => void syncVoiceCompanionSkillFromDisk());
  window.addEventListener('arc-new-skill-created', () => void syncVoiceCompanionSkillFromDisk());
}

export function isEchoAgentActive(): boolean {
  if (typeof window === 'undefined') return echoAgentActiveRuntime;
  return echoAgentActiveRuntime || (window as any).__ARC_ECHO_AGENT_ACTIVE === true;
}

export function setEchoAgentActive(active: boolean): void {
  echoAgentActiveRuntime = Boolean(active);
  if (typeof window !== 'undefined') {
    (window as any).__ARC_ECHO_AGENT_ACTIVE = echoAgentActiveRuntime;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {}
  }
  if (echoAgentActiveRuntime) {
    pendingEchoClosedNotice = false;
    void syncVoiceCompanionSkillFromDisk();
  } else {
    echoSpeakerMutedRuntime = false;
    echoMicMutedRuntime = false;
    resetEchoVoiceTelemetry();
  }
}

export function isEchoSpeakerMuted(): boolean {
  return echoSpeakerMutedRuntime;
}

export function setEchoSpeakerMuted(muted: boolean): void {
  echoSpeakerMutedRuntime = Boolean(muted);
}

export function isEchoMicMuted(): boolean {
  return echoMicMutedRuntime;
}

export function setEchoMicMuted(muted: boolean): void {
  echoMicMutedRuntime = Boolean(muted);
}

export function markEchoClosedPendingNotice(): void {
  pendingEchoClosedNotice = true;
}

export function clearEchoSessionCache(sessionId?: string): void {
  if (sessionId) {
    echoInitializedSessions.delete(sessionId);
  } else {
    echoInitializedSessions.clear();
  }
}

function isStepEchoVoiceCall(step: any): boolean {
  const tool = String(step?.tool || '').trim().toLowerCase();
  if (tool === 'voice_response' || tool === 'voice_output' || tool === 'speak_voice') {
    return true;
  }
  if (tool === 'external_tool_run' || tool === 'run_external_tool' || tool === 'use_mcp_tool') {
    let args = step?.details?.args;
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { args = null; }
    }
    const wrapped = String(args?.tool_name || args?.tool || '').trim().toLowerCase();
    return wrapped === 'voice_response' || wrapped === 'voice_output' || wrapped === 'speak_voice';
  }
  return false;
}

function hasPriorVoiceSkillOrCall(sessionId: string, history: ChatMessage[]): boolean {
  let sawCompactionBoundary = false;

  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.text && (msg.text.includes('<compacted-summary>') || msg.text.includes('## Session Snapshot') || msg.text.includes('<compressed_context>'))) {
      sawCompactionBoundary = true;
      break;
    }
    if (msg.text?.includes('<<SKILL:Voice Companion>>') || msg.text?.includes('<echo_voice_agent_skill>')) {
      echoInitializedSessions.add(sessionId);
      return true;
    }
    const parts = msg.parts || [];
    for (const part of parts) {
      const partText = part.type === 'text' ? (part.content || (part as any).text || '') : '';
      if (partText && (partText.includes('<echo_voice_agent_skill>') || partText.includes('<<SKILL:Voice Companion>>'))) {
        echoInitializedSessions.add(sessionId);
        return true;
      }
      if (part.type === 'tool_group') {
        for (const step of part.steps || []) {
          if (isStepEchoVoiceCall(step)) {
            echoInitializedSessions.add(sessionId);
            return true;
          }
        }
      }
    }
  }

  if (sawCompactionBoundary) {
    echoInitializedSessions.delete(sessionId);
    return false;
  }

  return echoInitializedSessions.has(sessionId);
}

const FULL_ECHO_SKILL_BLOCK = `<echo_voice_agent_skill>
ECHO LIVE VOICE AGENT MODE ACTIVE.
The user is talking with you hands-free in a live voice conversation.

# MANDATORY TOOL: voice_response
Do NOT call \`tool_search\`. Execute directly via \`external_tool_run\`:
\`\`\`json
{
  "title": "Speaking voice response",
  "server_name": "echo_voice",
  "tool_name": "voice_response",
  "arguments": {
    "message": "1 short, natural human sentence (5-15 words, under 90 chars, conversational contractions)."
  }
}
\`\`\`

# STRICT EXECUTION RULES (MANDATORY)
1. SPEAK LIKE A HUMAN TALKING, NEVER TYPING (5–15 WORDS MAX):
   - Direct, natural, casual speech (use contractions: "I'm", "it's", "can't", "let's").
   - 1 single short sentence, 5 to 15 words (<90 chars). Never output 2 lines or read raw code/syntax aloud.
2. DEFAULT IS 1 VOICE CALL — NEVER SPEAK FOR EVERY SMALL TOOL:
   - Run tools/checks SILENTLY first; call \`voice_response\` ONCE at the end.
   - If no tools needed, call \`voice_response\` ONCE and stop. Never speak before and after a quick tool.
3. >=12s GAP & HEAVY WORK FOR 2ND/3RD CALL (MAX 3 PER TURN):
   - Rapid or consecutive voice calls are hard-blocked. Max 3 calls per user turn.
</echo_voice_agent_skill>`;

export function getVoiceCompanionBlock(): string {
  const voiceAction = SYSTEM_ACTIONS.find(a => a.id === '/voice');
  const directives = voiceAction?.directives?.trim() || FULL_ECHO_SKILL_BLOCK;
  if (directives.includes('<echo_voice_agent_skill>')) {
    return directives;
  }
  return `<echo_voice_agent_skill>\n${directives}\n</echo_voice_agent_skill>`;
}

const buildCompactEchoDirective = () => {
  const telemetry = getEchoVoiceTelemetry();
  return `<echo_voice_turn_directive>
[ECHO LIVE VOICE ACTIVE — Echo skill is already loaded in chat history | calls_since_user_input=${telemetry.callsSinceLastUserTurn}/3 | tools_since_prev_speak=${telemetry.nonVoiceToolsSinceLastSpeak} | last_user_input=${formatElapsedAge(telemetry.elapsedSinceLastUserTurnMs)} | prev_voice_call=${formatElapsedAge(telemetry.elapsedSinceLastVoiceCallMs)}]
Echo skill is already loaded above — use it directly without re-reading it. STRICT RULES: (1) Speak in a **natural human talking manner** (not typing style): **1 short conversational sentence, 5 to 15 words, under 90 chars, never 2 lines**. (2) **Default is 1 \`voice_response\` call** at the end — NEVER speak before/after a single quick tool like \`read_file\`. (3) **Never call \`voice_response\` rapidly**: a 2nd or 3rd call (absolute max 3 per user input) is ONLY allowed after a **big time gap (>=12s)** AND after a tool finishes **very big work**. Do NOT call \`tool_search\`.
</echo_voice_turn_directive>`;
};

/**
 * Returns hidden System Context text to inject into `delta` (above User Message),
 * or empty string when Echo is inactive and no close notice is pending.
 */
export function buildEchoSystemContext(sessionId: string, history: ChatMessage[]): string {
  if (isEchoAgentActive()) {
    const alreadyInitialized = hasPriorVoiceSkillOrCall(sessionId, history);
    if (!alreadyInitialized) {
      echoInitializedSessions.add(sessionId);
      return getVoiceCompanionBlock();
    }
    return buildCompactEchoDirective();
  }

  if (pendingEchoClosedNotice) {
    pendingEchoClosedNotice = false;
    return `<echo_voice_turn_directive>
[SYSTEM NOTICE: NORMAL CODING MODE — ECHO VOICE TERMINATED]
The user is now in normal coding mode. DO NOT use the \`voice_response\` tool (or \`external_tool_run\` with \`echo_voice\`) and DO NOT speak in voice-assistant style anymore. Respond now as a normal coding agent using text, markdown, and code.
</echo_voice_turn_directive>`;
  }

  return '';
}
