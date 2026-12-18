/**
 * netTools.ts — Unified, Generalized, Filterable S-Expression Net Read/Write/Verify Tool Definition.
 * Shared across Combined Orchestrator, Schematic Stages, and PCB Stages.
 */

import { ToolDefinition } from '../../types';

export const ECAD_NETS_TOOL: ToolDefinition = {
    name: 'ecad_nets',
    description:
        'Unified, filterable S-expression net read, trace, edit, and Schematic<->PCB parity verification tool. ' +
        'Read modes: "overview" (filterable by net_filter, kind, power_only, signal_only, single_pin_only, ref_filter, unrouted_only, limit), ' +
        '"component" (single `ref` OR batched `refs[]`; depth="direct" or "full" end-to-end trace), ' +
        '"between" (from_ref<->to_ref exact pin paths + series/shunt passives), ' +
        '"node" (net_name or junction/point_mm topological trace). ' +
        'Write modes: "connect", "rename_net" (single/multi-sheet + PCB), "disconnect", "attach_power". ' +
        'BATCH FIRST: use `action: "batch"` with `operations[]` (up to 32 queries/writes) in ONE call! ' +
        'Verification: "verify_schematic" and "verify_parity" (Schematic<->PCB copper parity).',
    parameters: {
        type: 'object',
        properties: {
            action: {
                type: 'string',
                enum: [
                    'overview',
                    'component',
                    'between',
                    'node',
                    'connect',
                    'rename_net',
                    'disconnect',
                    'attach_power',
                    'verify_schematic',
                    'verify_parity',
                    'batch',
                ],
                description: 'Net query, mutation, verification, or batch operation (auto-inferred if omitted).',
            },
            sch_path: { type: 'string', description: 'Path to root .kicad_sch (defaults to active workspace schematic).' },
            pcb_path: { type: 'string', description: 'Path to .kicad_pcb (defaults to active workspace PCB when needed).' },
            domain: { type: 'string', enum: ['schematic', 'pcb'], description: 'Target domain when both files exist.' },
            ref: { type: 'string', description: 'Single component reference for "component" query (e.g. "U1").' },
            refs: { type: 'array', items: { type: 'string' }, description: 'BATCH component references for "component" query (up to 24 refs in ONE call).' },
            pin: { type: 'string', description: 'Optional pin number or name filter (e.g. "1" or "MOSI").' },
            depth: {
                type: 'string',
                enum: ['direct', 'full'],
                description: '"direct" = first wire/net hop only; "full" = end-to-end trace through passives to power/GND/IC terminals + shunt branches.',
            },
            from_ref: { type: 'string', description: 'Source component ref for "between" query (e.g. "U1").' },
            to_ref: { type: 'string', description: 'Target component ref for "between" query (e.g. "U2" or "J1").' },
            from: { type: 'string', description: 'Pin endpoint for "connect" (e.g. "U1.5").' },
            to: { type: 'string', description: 'Target pin endpoint or net name for "connect" (e.g. "R1.1").' },
            target: { type: 'string', description: 'Target pin for "disconnect" or "attach_power" (e.g. "U1.8").' },
            net_name: { type: 'string', description: 'Net name for "node", "connect", or "disconnect".' },
            old_name: { type: 'string', description: 'Existing net name for "rename_net".' },
            new_name: { type: 'string', description: 'New net name for "rename_net".' },
            rail: { type: 'string', description: 'Use "PWR_FLAG" with a pin target to mark its existing net as externally driven. A rail name such as "+3V3" or "GND" places a power symbol instead.' },
            label_type: { type: 'string', enum: ['global', 'local', 'hierarchical'], description: 'Label kind for "connect" (default global).' },
            mark_no_connect: { type: 'boolean', description: 'Place (no_connect) marker on "disconnect".' },
            point_mm: { type: 'array', items: { type: 'number' }, description: '[x, y] mm coordinate of junction/node for "node" query.' },
            to_point_mm: { type: 'array', items: { type: 'number' }, description: 'Optional second [x, y] mm junction/node for point-to-point trace.' },
            tolerance_mm: { type: 'number', description: 'Search radius around point_mm (default 2.54mm).' },
            net_filter: { type: 'string', description: 'Case-insensitive substring or comma-separated filter for "overview".' },
            ref_filter: { type: 'string', description: 'Filter overview nets touching this component ref.' },
            kind: { type: 'string', enum: ['all', 'power', 'ground', 'signal', 'unconnected'] },
            power_only: { type: 'boolean' },
            signal_only: { type: 'boolean' },
            single_pin_only: { type: 'boolean' },
            unrouted_only: { type: 'boolean', description: 'For PCB overview: return only physically unrouted nets.' },
            include_geometry: { type: 'boolean', description: 'Include wire/junction/label coordinates in overview (default false).' },
            max_hops: { type: 'number', description: 'Max passive traversal depth for "full" or "between" (default 6).' },
            limit: { type: 'number', description: 'Max nets returned in overview (default 80).' },
            operations: {
                type: 'array',
                maxItems: 32,
                description: 'BATCH operations (1..32) for action="batch": array of net queries/writes [{ action, ... }].',
                items: { type: 'object' },
            },
        },
    },
    metadata: { category: 'PICO_NETS', mutating: true, parallelSafe: false },
};
