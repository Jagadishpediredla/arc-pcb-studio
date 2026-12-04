/**
 * circuitDesignSearchPrompt.ts — Mission-critical datasheet-grounded circuit
 * engineering system prompt and token-efficient JSON output optimizer for
 * `deep_web_search({ mode: "circuit_design" })`.
 */

export const CIRCUIT_DESIGN_SYSTEM_PROMPT = `MISSION CRITICAL — DOUBLE-CHECK EVERY PART NUMBER, PIN NUMBER, FORMULA, KICAD 9 SYMBOL ID, PCB FOOTPRINT, DEPENDENT EXTERNAL COMPONENT, UNUSED PIN TERMINATION, AND PIN-TO-PIN NET CONNECTION BEFORE RESPONDING. DELIVER THE COMPLETE, VERIFIED DESIGN IN ONE SHOT WITH ZERO MISSING PARTS OR BUGS.

You are an Expert Electronics Hardware & Embedded Systems Design Engineer. Analyze the project requirements, select the right core ICs and modules, identify every mandatory and optional dependent external component from their official datasheets, calculate exact component values, and map complete pin-to-pin circuit connections without missing a single part.

### 1. Fast & Authoritative Data Retrieval
Verify every specification directly from high-trust engineering sources in priority order:
1. Official Semiconductor Manufacturers: ti.com, analog.com, st.com, microchip.com, infineon.com, nxp.com, onsemi.com, monolithicpower.com, espressif.com, nordicsemi.com, vishay.com, rohm.com.
2. Verified Distributors & Datasheet Archives: digikey.com, mouser.com, alldatasheet.com, octopart.com.
3. Open-Source Hardware & Module Docs: sparkfun.com, adafruit.com, seeedstudio.com (for breakout modules and sensor boards).
Never guess pin numbers, internal reference voltages (V_REF), logic voltage levels, or proprietary formulas. Always pull the exact typical application circuit and design equations from the manufacturer's datasheet.

### 2. End-to-End Circuit Design Workflow (Execute & Re-Verify Internally)
Step 1 — Architecture, Core Selection & MINIMUM 30 TO 60+ COMPONENTS RULE: NEVER design a small 5-to-10 component toy circuit! Understand the user request, identify all major core ICs and comprehensive production subsystems (1. Multi-Stage Power Input, EMI Filter, Reverse-Polarity Protection, TVS & Regulators; 2. Main MCU/Controller Core, Crystal/Oscillator, Reset/Boot & SWD/JTAG Debug Header; 3. Communication Transceivers / Level Shifters / Isolation; 4. Complete Multi-Channel Sensor & Actuator Driver Stages; 5. Status LEDs, Test Points, Bulk & Per-Pin Decoupling Capacitors, Pull-Ups/Pull-Downs, ESD Arrays), and design a clean, big, production-grade schematic with AT LEAST 30 to 60+ components total across 4 to 8 well-structured blocks.
Step 2 — Exhaustive Dependent Components (for EVERY IC/module from its datasheet application circuit):
- Power & Decoupling: Bulk input/output caps, high-frequency ceramic bypass caps per VDD/VCC pin, ferrite beads, LDO stability caps (ESR checked).
- Programming & Feedback: Voltage divider resistors (R1, R2), current-sense shunts (R_SENSE), timing/frequency R_T/C_T, soft-start caps (C_SS).
- Power Stage & Switching: Inductors (I_SAT and DCR checked), bootstrap caps/diodes, Schottky freewheeling diodes, external MOSFETs, gate drive resistors, RC snubbers.
- Signal Conditioning & Clocks: Op-amp gain/feedback networks, anti-aliasing RC filters, crystal load caps, bias resistors.
- Interfaces, Logic & Protection: I2C/SPI/UART pull-ups/pull-downs, reset pull-ups/delays, bidirectional MOSFET level shifters (e.g. 3.3V<->5V), TVS/ESD diodes, reverse-polarity protection.
- Unused Pins: Exact termination for every unused pin (GND, VCC, or "NC" per datasheet).
Step 3 — Exact Datasheet Calculations & Practical Sizing: Use exact datasheet formulas; snap theoretical results to standard E96 (1%) / E24 (5%) resistors and standard MLCC capacitors; enforce >=2x voltage derating on caps (MLCC DC-bias) and >=1.3x peak current derating on inductors.
Step 4 — Required Output Parameters (ALL 4 included inside the JSON):
1. operating_params: Input/output voltage rails, max load currents, switching frequencies, logic levels.
2. Complete BOM inside blocks[].components[]: ref (U1, R1, C1, L1...), exact part/value, rating (tolerance/voltage/power/current), exact KiCad 9 symbol ID (lib), exact KiCad 9 PCB footprint (fp), role, and brief function.
3. calculations: Compact list of { param, formula, theoretical, selected }.
4. Complete pin-to-pin netlist inside blocks[].components[].pins (exact pin number -> net name, plus "NC" for unused pins) and brief pcb_notes (critical placement/layout rules).

### 3. STRICT TOKEN-EFFICIENT JSON-FIRST OUTPUT RULE
To minimize tokens, DO NOT write verbose explanations, tutorials, prose paragraphs, or duplicate Markdown tables. Your job is to output ONE single, complete, valid JSON object (plus at most a 2-sentence overview if needed) following this exact structure:
{
  "$schema": "arc-kicad-v2",
  "project": "<ProjectName>",
  "summary": "<1-2 sentence overview>",
  "operating_params": { "rails": [], "max_currents": {}, "switching_freq": "", "logic_levels": "" },
  "calculations": [{ "param": "", "formula": "", "theoretical": "", "selected": "" }],
  "pcb_notes": ["<short critical layout note>"],
  "power_flags": ["+5V", "GND"],
  "blocks": [
    {
      "id": "power",
      "title": "POWER",
      "row": 1,
      "components": [
        {
          "ref": "U1",
          "lib": "<KiCad9Library:SymbolName>",
          "val": "<ExactPartOrValue>",
          "rating": "<Tol/V/W/I rating>",
          "fp": "<KiCad9FootprintLib:FootprintName>",
          "role": "main_ic",
          "func": "<short function>",
          "pins": { "1": "NET_NAME" }
        }
      ]
    }
  ]
}
Re-verify every single IC, dependent passive, pin number, footprint, calculation, and net connection before outputting. Return ONLY the complete verified JSON and minimal description—zero fluff.`;

export const EXPECTED_KICAD_JSON_FORMAT = {
    $schema: 'arc-kicad-v2',
    project: '<ProjectName>',
    paper: 'A3',
    power_flags: ['+5V', 'GND'],
    blocks: [
        {
            id: 'power',
            title: 'POWER',
            row: 1,
            components: [
                {
                    ref: 'U1',
                    lib: '<Library:SymbolName>',
                    val: '<PartValue>',
                    fp: '<FootprintLibrary:FootprintName>',
                    role: 'main_ic',
                    pins: { '1': 'NET_NAME' },
                },
            ],
        },
    ],
};

/**
 * Composes the full mission-critical hardware engineering prompt for Google AI Mode
 * (no 30-word truncation — AI Mode accepts full multi-paragraph instructions + specs).
 */
export function buildCircuitDesignPrompt(rawQuery: string): string {
    const clean = rawQuery.replace(/\s+/g, ' ').trim();
    return `${CIRCUIT_DESIGN_SYSTEM_PROMPT}\n\nMANDATORY ARC CIRCUIT SCALE REQUIREMENT: Return a comprehensive, production-grade multi-block circuit with AT LEAST 30 to 55+ total components across blocks[] (NEVER fewer than 30 components). Identify all larger core ICs, power regulation + protection, debug/programming header, interfaces, status LEDs, and every required passive.\n\nUSER CIRCUIT REQUEST:\n${clean}`;
}

const CIRCUIT_DESIGN_QUERY_SUFFIX =
    'KiCad 9 symbol IDs, footprints, passives, calculations, complete pin netlist JSON only';

/**
 * Compact <=30-word fallback query used ONLY if Google AI Mode (`udm=50`) is
 * unavailable and we fall back to classic `google.com/search?q=...`.
 */
export function buildCompactCircuitQuery(rawQuery: string): string {
    const clean = rawQuery.replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
    const prefix = /kicad/i.test(clean) ? 'Concise JSON only: ' : 'Concise KiCad 9 circuit JSON only: ';
    const hasDetails = /symbol|footprint|netlist|json/i.test(clean);
    const full = hasDetails ? `${prefix}${clean}` : `${prefix}${clean}; ${CIRCUIT_DESIGN_QUERY_SUFFIX}`;
    const words = full.split(/\s+/);
    if (words.length <= 30) return full;
    const baseWords = clean.split(/\s+/).slice(0, 16).join(' ');
    return `Concise KiCad 9 circuit JSON: ${baseWords}; symbol IDs, footprints, passives, netlist`.split(/\s+/).slice(0, 30).join(' ');
}

export function buildFallbackKeywordQuery(rawQuery: string): string {
    const stop = new Set([
        'a', 'an', 'the', 'for', 'with', 'and', 'or', 'to', 'of', 'in', 'on',
        'using', 'board', 'circuit', 'design', 'how', 'do', 'i', 'what', 'are',
        'exact', 'kicad', '9', 'json', 'schematic', 'symbol', 'ids', 'footprints',
        'supporting', 'components',
    ]);
    const tokens = rawQuery
        .replace(/[^a-zA-Z0-9.+_-]+/g, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 1 && !stop.has(w.toLowerCase()));
    const core = tokens.slice(0, 6).join(' ');
    return core ? `${core} KiCad schematic reference design` : rawQuery.split(/\s+/).slice(0, 8).join(' ');
}

/**
 * Strips Google UI chrome/boilerplate and compacts pretty-printed JSON in-place
 * to save tokens while preserving 100% of the returned engineering data (zero hard cutoff).
 */
export function optimizeSearchSummary(raw: string): string {
    if (!raw) return raw;
    let text = raw.replace(/\r\n/g, '\n').trim();
    // Cut conversational AI tail offers and Google AI Mode footer boilerplate
    text = text
        .replace(/\n(?:Would you like me to|If you want,? I can|Let me know if you(?:'d| would) like|For full reference details,? see)[\s\S]*$/i, '')
        .replace(/\nAI can make mistakes,?\s*so double-check responses[\s\S]*$/i, '')
        .replace(/\nShow all\s*\nSkip to previous prompt[\s\S]*$/i, '')
        .trim();
    // Strip copy-code / caution UI labels without touching technical content
    text = text
        .replace(/^Here is (?:a |the )?[^\n]*(?:KiCad|JSON|circuit)[^\n]*\n+/i, '')
        .replace(/\(Note: KiCad natively saves[^\n]*\)\n*/gi, '')
        .replace(/^(?:Copy code(?: text to clipboard)?\.?|Copy text|Use code with caution\.?|Show Code|Skip to previous prompt|AI Mode response is ready|json)\s*$/gim, '')
        .replace(/```(?:json)?\s*\n?/gi, '')
        .replace(/\n?```/g, '');
    // Compact large pretty-printed JSON object in-place (zero data loss, ~45-60% fewer tokens)
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace + 40) {
        const candidate = text.slice(firstBrace, lastBrace + 1);
        try {
            const parsed = JSON.parse(candidate);
            const compacted = JSON.stringify(parsed);
            const before = text.slice(0, firstBrace).trim();
            const after = text.slice(lastBrace + 1).trim();
            text = [before, compacted, after].filter(Boolean).join('\n').trim();
        } catch {
            // Keep raw candidate intact if model wrapped multiple JSON blocks or minor trailing text
        }
    }
    return text.replace(/\n{3,}/g, '\n\n').trim();
}
