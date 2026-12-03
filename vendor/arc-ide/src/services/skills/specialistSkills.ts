/**
 * specialistSkills.ts — Built-in Isolated Skills for Arc IDE Specialist Sub-Agents
 * (Pico ECAD, Shoppee Procurement, Office Document Intelligence).
 *
 * Each specialist has its own isolated directory:
 * - Global: ~/.arc/skills/agents/<specialist_id>/<skill_name>/SKILL.md
 * - Project: <project_root>/.arc/skills/agents/<specialist_id>/<skill_name>/SKILL.md
 */

import { BuiltinSkillSeed, ECAD_BUILTIN_SKILLS } from './ecadSkills';

export const ECAD_HIGH_SPEED_ROUTING_SKILL: BuiltinSkillSeed = {
    name: 'ecad-high-speed-routing',
    title: 'ECAD High-Speed Differential & Return-Path Routing',
    description:
        'Controlled impedance (50Ω single-ended, 90Ω/100Ω diff pairs), uninterrupted GND return paths, stitching via arrays, skew length matching, and stub mitigation.',
    category: 'hardware',
    icon: 'alt_route',
    color: '#06b6d4',
    body: `# High-Speed Differential Pairs & Return-Path Integrity Standard

1. Controlled Impedance Targets (Default 4-Layer JLC2313 / FR4, er=4.5):
   - Single-Ended 50Ω: 0.20 mm (7.8 mil) trace width over solid In1.Cu GND plane (0.1 mm prepreg).
   - Differential 90Ω (USB 2.0 / USB 3.x): 0.16 mm trace width, 0.18 mm intra-pair gap.
   - Differential 100Ω (Ethernet / PCIe / LVDS): 0.14 mm trace width, 0.20 mm intra-pair gap.

2. Return Path & Unsplit Reference Plane:
   - EVERY high-speed signal (USB, SPI > 20MHz, QSPI, RMII/RGMII, CLK) MUST have an unbroken, adjacent GND reference plane directly beneath it on the nearest copper layer.
   - NEVER route a high-speed trace or differential pair across a plane split, slot, or cutout.
   - When transitioning layers, place a GND stitching via within <= 0.5 mm of each signal via to provide a continuous high-frequency return path.

3. Skew & Length Matching:
   - Match intra-pair lengths for differential pairs to <= 0.15 mm (<= 1 ps skew budget) before the destination pins.
   - For parallel buses (QSPI, SDIO 4-bit), match data lines to clock trace within <= 1.0 mm total delta.
   - Apply smooth trombone/accordion meanders with bend radius >= 3x trace width and spacing >= 3x trace width to avoid self-coupling.

4. Component Placement & Hot-Loops:
   - Place ESD protection diodes (TVS) < 1.5 mm from the physical connector pins, with traces flowing directly through the TVS pads before reaching MCU pins.
   - Place crystal oscillators and matching load capacitors (12pF–18pF) directly touching MCU XI/XO pins on F.Cu, surrounded by a solid GND guard ring with zero signal tracks underneath.

## Reference Documentation (Read on-demand via read_file):
- \`documentation/hardware/kicad_design_rules.md\` (Trace width matrix, via annular rings, clearance rules)
- \`documentation/hardware/pcb_fabrication_specs.md\` (Gerber X2 output, drill separation, silkscreen rules)`,
};

export const PICO_SPECIALIST_SKILLS: BuiltinSkillSeed[] = [
    ...ECAD_BUILTIN_SKILLS,
    ECAD_HIGH_SPEED_ROUTING_SKILL,
];

export const SHOPPEE_SPECIALIST_SKILLS: BuiltinSkillSeed[] = [
    {
        name: 'jlcpcb-parts-sourcing',
        title: 'JLCPCB SMT Parts Sourcing & Stock Verification',
        description:
            'Identify JLCPCB "Basic" vs "Extended" SMT library components, extract exact LCSC part numbers (CXXXXX), minimize feeder setup fees, and verify real-time inventory.',
        category: 'procurement',
        icon: 'storefront',
        color: '#f59e0b',
        body: `# JLCPCB SMT Parts Sourcing & Feeder Optimization

1. Basic vs. Extended Parts Selection:
   - Prioritize JLCPCB "Basic" parts for all standard passives (0603/0805 resistors, 100nF/10uF capacitors, common diodes, SOT-23 transistors) to avoid per-part extended feeder setup fees ($3.00/part).
   - Always record the exact LCSC Part Number (e.g. C25804, C1525, C2040) in component attributes.

2. Stock & Minimum Order Thresholds:
   - Check real-time in-stock quantity before recommending a part; verify stock > 500 units for production runs.
   - Flag obsolete (EOL) or Not Recommended for New Designs (NRND) parts immediately and recommend active drop-in replacements.`,
    },
    {
        name: 'bom-alternatives-optimizer',
        title: 'BOM Pin-Compatible Second-Sourcing & Optimization',
        description:
            'Identify drop-in second-source alternatives, package compatibility (SOIC-8, QFN-32, SOT-223), voltage/temperature grade compliance, and cost minimization.',
        category: 'procurement',
        icon: 'swap_horiz',
        color: '#10b981',
        body: `# BOM Second-Sourcing & Cross-Reference Optimization

1. Pin-to-Pin Compatibility Check:
   - Ensure alternative ICs share identical pinout, voltage range, logic thresholds, and enable/shutdown active polarities.
   - Verify thermal pad (EP / Exposed Pad) electrical connection (GND vs floating) before approving footprint equivalence.

2. Passive Package Consolidation:
   - Consolidate BOM line items by standardizing on fewer resistor/capacitor values (e.g. 10k 1%, 1k 1%, 100nF 50V, 10uF 25V) to reduce reel count and setup overhead.`,
    },
];

export const OFFICE_SPECIALIST_SKILLS: BuiltinSkillSeed[] = [
    {
        name: 'office-formula-intelligence',
        title: 'GenOffice Spreadsheet Formula & Modeling Intelligence',
        description:
            'Dynamic array formulas (XLOOKUP, FILTER, UNIQUE, SORT), nested financial models, robust error handling (IFERROR), and high-performance cell computation.',
        category: 'office',
        icon: 'table_chart',
        color: '#10b981',
        body: `# GenOffice Spreadsheet Modeling & Formula Standard

1. Formula Architecture:
   - Prefer modern XLOOKUP over legacy VLOOKUP/HLOOKUP for exact-match multi-column lookups.
   - Wrap risky calculations in IFERROR(..., "-") to prevent ugly #N/A or #DIV/0! cascades.
   - Use SUMIFS, COUNTIFS, and AVERAGEIFS with explicit ranges rather than full-column references (A:A) for fast recalculation.

## Reference Documentation (Read on-demand via read_file):
- \`documentation/office/sheets_formula_reference.md\` (XLOOKUP, matrix operations, statistical models)`,
    },
    {
        name: 'office-slide-design',
        title: 'GenOffice Presentation Design & Visual Structure',
        description:
            'Professional executive slide deck architecture, consistent color palette hierarchy, high-contrast typography, and concise 1-idea-per-slide layout.',
        category: 'office',
        icon: 'slideshow',
        color: '#f97316',
        body: `# GenOffice Slide Deck Visual Design Standard

1. Visual Hierarchy:
   - 1 Idea Per Slide: Keep slides focused with a clear takeaway headline (18pt–24pt bold).
   - Use 3-column card layouts or horizontal process flows rather than dense bulleted paragraphs.
   - Maintain 100% solid dark or clean corporate light backgrounds with consistent theme tokens.

## Reference Documentation (Read on-demand via read_file):
- \`documentation/office/slides_layout_system.md\` (Canvas coordinate space, typography scale, component layering)
- \`documentation/office/word_restricted_html.md\` (Permitted semantic HTML tokens, formatting tags)`,
    },
];

export const SPECIALIST_BUILTIN_SKILLS: Record<string, BuiltinSkillSeed[]> = {
    pico: PICO_SPECIALIST_SKILLS,
    shoppee: SHOPPEE_SPECIALIST_SKILLS,
    office: OFFICE_SPECIALIST_SKILLS,
};
