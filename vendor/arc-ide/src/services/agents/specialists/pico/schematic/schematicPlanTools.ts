/**
 * schematicPlanTools.ts — Declarative Schematic JSON Compiler & Legacy Plan Tool Definitions.
 *
 * Primary active tool: `ecad_apply_schematic_plan` (one-shot single-sheet & hierarchical compiler).
 * Legacy granular planning tools (`ecad_plan_schematic_sheet`, `ecad_plan_hierarchical_sheets`,
 * `ecad_build_schematic_block`) remain exported under LEGACY_SCHEMATIC_PLAN_TOOLS for tool_search/compat.
 */

import { ToolDefinition } from '../../../types';

const BLOCK_COMPONENT_SCHEMA = {
    type: 'object',
    required: ['ref', 'lib_id', 'value', 'pins'],
    properties: {
        ref: { type: 'string', description: 'Reference designator (e.g. "U1", "R1", "C1", "J1").' },
        lib_id: { type: 'string', description: 'Verified KiCad symbol lib_id (e.g. "Regulator_Linear:AMS1117-3.3", "Device:C").' },
        value: { type: 'string', description: 'Component value (e.g. "10uF", "10k", "AMS1117-3.3").' },
        footprint: {
            type: 'string',
            description: 'Verified KiCad footprint (optional if symbol library carries a default footprint).'
        },
        at_mm: { type: 'array', items: { type: 'number' }, description: 'Optional explicit [x, y] mm override inside the frame.' },
        grid_col: { type: 'number', description: 'Optional 0-based KiCad alignment grid column (17.78 mm = 7 x 2.54 mm pitch).' },
        grid_row: { type: 'number', description: 'Optional 0-based KiCad alignment grid row (15.24 mm = 6 x 2.54 mm pitch).' },
        dx_grid: { type: 'number', description: 'Optional relative horizontal nudge in 50-mil grid increments (1 grid = 1.27 mm).' },
        dy_grid: { type: 'number', description: 'Optional relative vertical nudge in 50-mil grid increments (1 grid = 1.27 mm).' },
        dx_mm: { type: 'number', description: 'Optional relative horizontal nudge in mm.' },
        dy_mm: { type: 'number', description: 'Optional relative vertical nudge in mm.' },
        angle: { type: 'number', description: 'Optional symbol rotation override in degrees (auto-solved by polarity & flow if omitted).' },
        role: {
            type: 'string',
            enum: ['input', 'input_series', 'main_ic', 'series', 'pullup', 'shunt', 'pulldown', 'output', 'testpoint'],
            description:
                'Semantic lane hint (auto-inferred if omitted): input=left entry connector, input_series=fuse/diode/filter between input & IC, main_ic=center IC, series=right series passive/LED, pullup=top rail pull-up, shunt/pulldown=bottom GND decoupling/clamp, output=right connector, testpoint=top-right TP.'
        },
        pins: {
            type: 'object',
            description: 'Map of pin number (or pin name) -> net name (e.g. {"1": "GND", "2": "+3V3", "3": "+5V"}). Use "NC" or omit for no_connect.'
        }
    }
};

const BLOCK_SPEC_PROPERTIES = {
    block_id: { type: 'string', description: 'Short block identifier (e.g. "power", "mcu", "sensors").' },
    title: { type: 'string', description: 'Human-readable heading (auto-draws aligned red frame).' },
    row: { type: 'number', enum: [1, 2, 3], description: 'Optional layout row (1=Power/Input, 2=MCU/Core, 3=Comms/Output).' },
    weight: { type: 'number', description: 'Optional relative width multiplier (default auto-sized).' },
    power_flag_nets: {
        type: 'array',
        items: { type: 'string' },
        description: 'Declare all externally powered rails in the power-entry block, including passive-only rails such as a relay coil supply. The compiler can infer undriven nets with power-input pins.'
    },
    hierarchical_nets: {
        type: 'array',
        items: { type: 'string' },
        description: 'Net names that cross to a parent sheet (emitted as KiCad hierarchical_label instead of global_label).'
    },
    notes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional concise engineering notes placed cleanly inside the bottom of the block.'
    },
    components: {
        type: 'array',
        minItems: 1,
        description: 'Semantic component list with pin-to-net connectivity map.',
        items: BLOCK_COMPONENT_SCHEMA
    }
};

const HIERARCHICAL_SHEET_PORT_SCHEMA = {
    type: 'object',
    required: ['name'],
    properties: {
        name: { type: 'string', description: 'Signal/bus net name (e.g. "SPI_SCK", "UART_TX").' },
        direction: { type: 'string', enum: ['input', 'output', 'bidirectional', 'passive'] },
        side: { type: 'string', enum: ['left', 'right'] }
    }
};

export const ECAD_APPLY_SCHEMATIC_PLAN_TOOL: ToolDefinition = {
    name: 'ecad_apply_schematic_plan',
    description:
        'PRIMARY Stage 2 One-Shot Declarative Schematic Compiler: Create or update an entire single-sheet (`blocks`) or multi-sheet hierarchical (`sheets`) KiCad 9 schematic atomically in ONE call on the 2.54 mm grid. Automatically initializes missing .kicad_sch/.kicad_pro files, infers PWR_FLAG drivers for externally fed power_in rails, auto-allocates Row 1-3 red dashed frames or blue hierarchical sheets, aligns parts, routes orthogonal A* wires & rail buses, resolves label collisions, validates pin checks, and opens Circuit.',
    parameters: {
        type: 'object',
        required: ['file'],
        properties: {
            file: { type: 'string', description: 'Target root .kicad_sch file path (created automatically if missing).' },
            paper: { type: 'string', enum: ['A3', 'A4', 'A2', 'A1', 'A0'], description: 'Sheet paper size (default A3).' },
            title: { type: 'string', description: 'Schematic title block name.' },
            compact_frames: { type: 'boolean', description: 'Fit frames cleanly with uniform row heights. Defaults to true.' },
            include_preview: { type: 'boolean', description: 'Return one rendered Circuit sheet image with the compact receipt.' },
            checks: {
                type: 'array',
                description: 'Optional exact pin-pair assertions, e.g. {"from":"J1.1","to":"U1.2"}. Omit when unused. Use pin endpoints rather than net names or counts.',
                items: {
                    type: 'object',
                    required: ['from', 'to'],
                    properties: {
                        from: { type: 'string', description: 'First ref.pin using the verified pin number.' },
                        to: { type: 'string', description: 'Second ref.pin using the verified pin number.' },
                        different_nets: { type: 'boolean', description: 'True for pins that must be on separate nets.' }
                    }
                }
            },
            blocks: {
                type: 'array',
                minItems: 1,
                maxItems: 16,
                description: 'Functional blocks for single-sheet compilation (or blocks placed on root sheet alongside hierarchical sheets).',
                items: { type: 'object', required: ['components'], properties: BLOCK_SPEC_PROPERTIES }
            },
            sheets: {
                type: 'array',
                minItems: 1,
                maxItems: 16,
                description: 'Optional hierarchical child sheets for multi-sheet designs (>8 blocks). Creates root blue (sheet ...) blocks AND compiles each child .kicad_sch atomically.',
                items: {
                    type: 'object',
                    required: ['name', 'filename'],
                    properties: {
                        name: { type: 'string', description: 'Display name (e.g. "Power Supply").' },
                        filename: { type: 'string', description: 'Child filename (e.g. "power_supply.kicad_sch").' },
                        row: { type: 'number', enum: [1, 2, 3], description: 'Optional layout row on root sheet.' },
                        ports: {
                            type: 'array',
                            description: 'Signals crossing between parent and child sheet.',
                            items: HIERARCHICAL_SHEET_PORT_SCHEMA
                        },
                        blocks: {
                            type: 'array',
                            description: 'Functional blocks compiled into this child .kicad_sch sheet.',
                            items: { type: 'object', required: ['components'], properties: BLOCK_SPEC_PROPERTIES }
                        }
                    }
                }
            }
        }
    },
    metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
};

export const SCHEMATIC_PLAN_TOOLS: ToolDefinition[] = [
    ECAD_APPLY_SCHEMATIC_PLAN_TOOL,
];

export const LEGACY_SCHEMATIC_PLAN_TOOLS: ToolDefinition[] = [
    {
        name: 'ecad_plan_schematic_sheet',
        description:
            'Legacy incremental helper: Partition an A3/A4 schematic into aligned Row 1-3 red dashed functional block frames. Prefer ecad_apply_schematic_plan for one-shot creation.',
        parameters: {
            type: 'object',
            required: ['file', 'blocks'],
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                paper: { type: 'string', enum: ['A3', 'A4', 'A2', 'A1'], description: 'Sheet paper size (default A3).' },
                title: { type: 'string', description: 'Schematic title block name.' },
                level: { type: 'string', enum: ['compact', 'full'], description: 'Compact returns the saved block IDs, headings, and bounds.' },
                blocks: {
                    type: 'array',
                    description: 'Semantic functional blocks (e.g. Power Supply, MCU Core, Sensors, Comms).',
                    items: {
                        type: 'object',
                        required: ['id', 'title'],
                        properties: {
                            id: { type: 'string', description: 'Short block ID (e.g. "power", "mcu", "usb").' },
                            title: { type: 'string', description: 'Block heading (e.g. "1. POWER SUPPLY (5V -> 3V3)").' },
                            row: { type: 'number', enum: [1, 2, 3], description: 'Optional row (1=Power/Input, 2=MCU/Core, 3=Comms/Output).' },
                            weight: { type: 'number', description: 'Relative width from block sizing (default 1.0).' },
                            estimated_parts: { type: 'number', description: 'Optional rough part count.' }
                        }
                    }
                }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_plan_hierarchical_sheets',
        description:
            'Legacy incremental helper: Draw blue KiCad 9 hierarchical (sheet ...) blocks on root schematic. Prefer ecad_apply_schematic_plan with `sheets` for one-shot multi-sheet compilation.',
        parameters: {
            type: 'object',
            required: ['file', 'sheets'],
            properties: {
                file: { type: 'string', description: 'Path to root .kicad_sch file.' },
                paper: { type: 'string', enum: ['A3', 'A4'], description: 'Sheet paper size (default A3).' },
                title: { type: 'string', description: 'Root schematic title.' },
                sheets: {
                    type: 'array',
                    description: 'Child sheets to create and link on the root schematic.',
                    items: {
                        type: 'object',
                        required: ['name', 'filename'],
                        properties: {
                            name: { type: 'string', description: 'Display name (e.g. "Power Supply").' },
                            filename: { type: 'string', description: 'Child filename (e.g. "power_supply.kicad_sch").' },
                            row: { type: 'number', enum: [1, 2, 3], description: 'Optional layout row.' },
                            ports: {
                                type: 'array',
                                description: 'Signals crossing between parent and child sheet.',
                                items: HIERARCHICAL_SHEET_PORT_SCHEMA
                            }
                        }
                    }
                }
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    },
    {
        name: 'ecad_build_schematic_block',
        description:
            'Legacy single-block builder: Place and wire one functional block. Prefer ecad_apply_schematic_plan for atomic multi-block compilation.',
        parameters: {
            type: 'object',
            required: ['file', 'components'],
            properties: {
                file: { type: 'string', description: 'Path to .kicad_sch file.' },
                ...BLOCK_SPEC_PROPERTIES
            }
        },
        metadata: { category: 'PICO_SCHEMATIC', mutating: true, parallelSafe: false }
    }
];
