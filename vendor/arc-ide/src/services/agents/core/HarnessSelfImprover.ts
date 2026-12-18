/**
 * HarnessSelfImprover — Recursive Self-Improvement & Mistake Reduction Engine
 * 
 * Inspired by Google Cloud AI Research's Harness² (Recursive Agent Harnessing in an Open World).
 * Pure TypeScript with standard Web APIs. Zero Node/Electron native dependencies.
 * Fully compatible with arc-ide (Desktop) and arc-mobile.
 * 
 * Core Capabilities:
 * 1. Contrastive Learning (Propose-Probe-Compose): Captures tool failures, contrasts them with
 *    subsequent successful resolutions, and automatically extracts concise, actionable lessons.
 * 2. Persistent Cross-Session Memory: Stores verified lessons in localStorage / persistent store
 *    so ARC agents never repeat past mistakes across app restarts.
 * 3. Proactive Guardrails: Pre-flight parameter inspection (e.g., protecting reserved ESP32 flash
 *    pins GPIO 6-11, path normalization, type coercion).
 * 4. Dynamic Prompt Guidance: Injects relevant learned lessons directly into the active prompt
 *    to steer the model away from known failure modes.
 */

import {
    ModelMessage,
    ModelToolCall,
    ToolExecutionOutcome,
    ToolDefinition
} from '../types';
import { safeGetStorageItem, safeSetStorageItem } from './safeStorage';

export interface HarnessLesson {
    id: string;
    toolName: string;
    triggerPattern: string;    // Substring or pattern from the error
    preventiveGuidance: string; // Actionable instruction for the model
    confidence: number;        // Incremented when successfully applied
    createdAt: number;
    lastAppliedAt: number;
}

export interface GuardrailCheckResult {
    passed: boolean;
    modifiedArgs?: Record<string, any>;
    errorMessage?: string;
}

const STORAGE_KEY = 'arc_harness_lessons_v1';
const MAX_LESSONS_PER_TOOL = 5;
const MAX_TOTAL_LESSONS = 50;

// Reserved ESP32 SPI Flash Pins that must never be toggled as standard GPIO
const ESP32_RESERVED_FLASH_PINS = new Set([6, 7, 8, 9, 10, 11]);

export class HarnessSelfImprover {
    private lessons: Map<string, HarnessLesson[]> = new Map(); // toolName -> lessons
    private pendingFailures: Map<string, { toolName: string; args: any; error: string; time: number }> = new Map();

    constructor() {
        this.loadLessons();
    }

    // =========================================================================
    // Persistence Layer (localStorage + in-memory fallback)
    // =========================================================================

    private loadLessons(): void {
        try {
            const raw = safeGetStorageItem(STORAGE_KEY);
            if (raw) {
                const parsed: HarnessLesson[] = JSON.parse(raw);
                for (const lesson of parsed) {
                    const list = this.lessons.get(lesson.toolName) || [];
                    list.push(lesson);
                    this.lessons.set(lesson.toolName, list);
                }
            }
        } catch {
            // Ignore parse errors, proceed with empty in-memory state
        }

        // Seed with core high-value hardware engineering guardrails if empty
        if (this.lessons.size === 0) {
            this.seedDefaultLessons();
        }
    }

    private saveLessons(): void {
        const allLessons: HarnessLesson[] = [];
        for (const list of this.lessons.values()) {
            allLessons.push(...list);
        }
        safeSetStorageItem(STORAGE_KEY, JSON.stringify(allLessons));
    }

    private seedDefaultLessons(): void {
        const defaults: HarnessLesson[] = [
            {
                id: 'seed-esp32-flash-pins',
                toolName: 'write_digital_pin',
                triggerPattern: 'reserved_pin',
                preventiveGuidance: 'Never toggle GPIO 6-11 on ESP32 boards; they are connected directly to integrated SPI Flash memory.',
                confidence: 5,
                createdAt: Date.now(),
                lastAppliedAt: Date.now()
            },
            {
                id: 'seed-compile-fqbn',
                toolName: 'compile_sketch',
                triggerPattern: 'board_not_found',
                preventiveGuidance: 'Verify the full board FQBN (e.g. esp32:esp32:esp32s3 or STMicroelectronics:stm32:GenF1) before compilation.',
                confidence: 5,
                createdAt: Date.now(),
                lastAppliedAt: Date.now()
            },
            {
                id: 'seed-read-file-range',
                toolName: 'read_file',
                triggerPattern: 'file_too_large',
                preventiveGuidance: 'When inspecting large source files (>1000 lines), always provide StartLine and EndLine to view relevant slices.',
                confidence: 5,
                createdAt: Date.now(),
                lastAppliedAt: Date.now()
            }
        ];

        for (const l of defaults) {
            const list = this.lessons.get(l.toolName) || [];
            list.push(l);
            this.lessons.set(l.toolName, list);
        }
        this.saveLessons();
    }

    // =========================================================================
    // Contrastive Learning: Record Tool Outcomes & Extract Lessons
    // =========================================================================

    /**
     * Records tool execution outcome. If an error occurs, it is staged.
     * When a subsequent call for that tool succeeds, a lesson is synthesized.
     */
    recordToolOutcome(
        toolCall: ModelToolCall,
        outcome: ToolExecutionOutcome,
        sessionID: string = 'default'
    ): void {
        const toolName = toolCall.function.name;
        const key = `${sessionID}:${toolName}`;

        let args: any = {};
        try {
            args = typeof toolCall.function.arguments === 'string'
                ? JSON.parse(toolCall.function.arguments)
                : toolCall.function.arguments;
        } catch {
            args = {};
        }

        const isError = outcome.success === false || outcome.status === 'error' || Boolean(outcome.isRetryableError);
        if (isError) {
            const errorMsg = String(outcome.error || outcome.message || outcome.rawOutput || '');
            if (errorMsg) {
                this.pendingFailures.set(key, {
                    toolName,
                    args,
                    error: errorMsg.slice(0, 500),
                    time: Date.now()
                });
            }
        } else if (outcome.success === true || outcome.status === 'success') {
            const pending = this.pendingFailures.get(key);
            if (pending && Date.now() - pending.time < 300000) { // within 5 minutes
                // Success occurred after a failure on the same tool -> Synthesize contrastive lesson
                this.synthesizeLesson(pending, args);
                this.pendingFailures.delete(key);
            }
        }
    }

    /**
     * Synthesizes a contrastive lesson by comparing failed args vs successful args.
     */
    private synthesizeLesson(
        failed: { toolName: string; args: any; error: string },
        successfulArgs: any
    ): void {
        const toolName = failed.toolName;
        let guidance = '';

        // Case 1: Compilation or build error
        if (toolName.includes('compile') || toolName.includes('build')) {
            if (failed.error.includes('No such file') || failed.error.includes('header')) {
                guidance = `For ${toolName}: ensure all required header libraries are included and installed before running build.`;
            } else if (failed.error.includes('FQBN') || failed.error.includes('board')) {
                guidance = `For ${toolName}: verify board FQBN string matches connected device core specification.`;
            }
        }

        // Case 2: Pin configuration or hardware access
        if (toolName.includes('pin') || toolName.includes('gpio') || toolName.includes('analog')) {
            if (failed.error.includes('pin') || failed.error.includes('invalid')) {
                guidance = `For ${toolName}: verify pin number is physically accessible and not reserved for boot or internal flash.`;
            }
        }

        // Case 3: File / Path access
        if (toolName.includes('file') || toolName.includes('edit')) {
            if (failed.error.includes('TargetContent') || failed.error.includes('not found')) {
                guidance = `For ${toolName}: ensure TargetContent exactly matches existing file lines including exact indentation and whitespace.`;
            }
        }

        // Fallback generic guidance from error extraction
        if (!guidance) {
            const cleanErr = failed.error.replace(/\s+/g, ' ').slice(0, 100);
            guidance = `When calling ${toolName}: avoid previous failure (${cleanErr}). Check argument parameters carefully.`;
        }

        const newLesson: HarnessLesson = {
            id: `lesson-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            toolName,
            triggerPattern: failed.error.slice(0, 60),
            preventiveGuidance: guidance,
            confidence: 1,
            createdAt: Date.now(),
            lastAppliedAt: Date.now()
        };

        const list = this.lessons.get(toolName) || [];
        // Check for duplicate guidance
        const existing = list.find(l => l.preventiveGuidance === guidance);
        if (existing) {
            existing.confidence++;
            existing.lastAppliedAt = Date.now();
        } else {
            list.unshift(newLesson);
            if (list.length > MAX_LESSONS_PER_TOOL) {
                list.pop();
            }
            this.lessons.set(toolName, list);
        }

        this.saveLessons();
    }

    // =========================================================================
    // Pre-flight Guardrails: Validate Tool Calls Prior to Execution
    // =========================================================================

    /**
     * Intercepts and validates a tool call before it reaches disk, compiler, or hardware.
     */
    validateToolCall(toolCall: ModelToolCall): GuardrailCheckResult {
        const name = toolCall.function.name;
        let args: any = {};
        try {
            args = typeof toolCall.function.arguments === 'string'
                ? JSON.parse(toolCall.function.arguments)
                : toolCall.function.arguments;
        } catch {
            return { passed: true }; // Let JSON healer handle malformed strings
        }

        // Guardrail 1: Protected Flash Pins on ESP32
        if (name === 'write_digital_pin' || name === 'read_digital_pin' || name === 'read_analog_pin') {
            const pinNum = Number(args.pin ?? args.pinNumber);
            if (!isNaN(pinNum) && ESP32_RESERVED_FLASH_PINS.has(pinNum)) {
                return {
                    passed: false,
                    errorMessage: `Guardrail Violation: GPIO ${pinNum} is permanently bonded to SPI Flash on ESP32/ESP8266. Accessing it will crash the bootloader.`
                };
            }
        }

        let modified = false;

        // Guardrail 2: Automatic Type Coercion for Pin Numbers
        if (args.pin && typeof args.pin === 'string' && /^\d+$/.test(args.pin)) {
            args.pin = parseInt(args.pin, 10);
            modified = true;
        }

        // Guardrail 3: Safe Path Normalization
        if (args.TargetFile && typeof args.TargetFile === 'string') {
            args.TargetFile = args.TargetFile.replace(/\\/g, '/');
            modified = true;
        }

        if (modified) {
            return { passed: true, modifiedArgs: args };
        }

        return { passed: true };
    }

    // =========================================================================
    // Dynamic Prompt Injection: Inject Top Learned Lessons into Context
    // =========================================================================

    /**
     * Builds a compact, high-impact guidance block for tools available in the current turn.
     */
    getGuidanceForTools(availableTools: ToolDefinition[], failedToolNames?: Set<string>): string {
        const activeNames = new Set(availableTools.map(t => t.name));
        const matchedLessons: HarnessLesson[] = [];

        for (const [toolName, list] of this.lessons.entries()) {
            if (activeNames.has(toolName)) {
                if (failedToolNames && !failedToolNames.has(toolName)) {
                    continue;
                }
                for (const lesson of list) {
                    matchedLessons.push(lesson);
                }
            }
        }

        if (matchedLessons.length === 0) {
            return '';
        }

        // Sort by confidence and recency, take top 4
        matchedLessons.sort((a, b) => b.confidence - a.confidence || b.lastAppliedAt - a.lastAppliedAt);
        const top = matchedLessons.slice(0, 4);

        const lines = top.map(l => `- [${l.toolName}]: ${l.preventiveGuidance}`);
        return `\n<harness_self_correction_guidance>\nLearned Engineering Rules & Pitfall Preventions:\n${lines.join('\n')}\n</harness_self_correction_guidance>\n`;
    }

    /**
     * Returns statistics on active learned lessons.
     */
    getStats(): { totalLessons: number; toolsCovered: number } {
        let total = 0;
        for (const list of this.lessons.values()) {
            total += list.length;
        }
        return {
            totalLessons: total,
            toolsCovered: this.lessons.size
        };
    }

    /**
     * Clears all learned lessons (resets to default seeds).
     */
    reset(): void {
        this.lessons.clear();
        this.pendingFailures.clear();
        this.seedDefaultLessons();
    }
}

// Export singleton instance for app-wide use
export const harnessSelfImprover = new HarnessSelfImprover();
