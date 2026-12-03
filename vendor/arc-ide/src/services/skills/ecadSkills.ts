/**
 * ecadSkills.ts — Modular Built-in ECAD Skills for Production Schematic,
 * 200% Load / Transient Power Architecture, and DFM PCB Layout.
 */

export interface BuiltinSkillSeed {
    name: string;
    title: string;
    description: string;
    category: string;
    icon: string;
    color: string;
    body: string;
}

export const ECAD_BUILTIN_SKILLS: BuiltinSkillSeed[] = [
    {
        name: 'ecad-power-transient',
        title: 'ECAD 200% Load & Transient Power Base',
        description:
            '200% load regulation envelope, mandatory transient step dI/dt hold-up sizing, 3-tier decoupling hierarchy, IPC-2152 traces, and off-board AWG selection.',
        category: 'hardware',
        icon: 'bolt',
        color: '#f59e0b',
        body: `# 200% Load Regulation & Steep Transient (dI/dt) Power Standard Base

MANDATORY ENGINEERING CONTRACT FOR EVERY POWER RAIL:
1. Dual-Envelope Specification: Always declare BOTH Continuous Rated Current (I_rated) AND Peak 200% Transient Current (I_peak = 2.0 * I_rated) with rise time (dI/dt in A/us) and max allowed voltage droop (<= 3% or <= 5%) using ecad_get_summary({ file, power_envelope: { i_rated_a, v_rail_v, load_step_max_a, load_step_dt_us, copper_oz } }).
2. Inductor & Magnetics Margin: Size buck/boost inductors for I_sat >= 2.6 * I_rated (1.3x headroom above 200% peak) so core inductance does not collapse on surge.
3. Three-Tier Decoupling & Hold-Up Capacitor Hierarchy (ALL rated >= 2.0 * V_rail):
   - Tier 1 (HF Bypass, <= 2 mm from IC VIN/VDD & GND pins): 100 nF 0402/0603 X7R MLCC per supply pin pair.
   - Tier 2 (Mid-Frequency Switching Loop, <= 5 mm from VIN/SW/GND): 2x 10 uF–22 uF 0805/1206 X5R/X7R MLCC in parallel for lower ESL.
   - Tier 3 (Transient Bulk Hold-Up, <= 15 mm from load & regulator): Low-ESR Polymer/Electrolytic >= C_min = (Delta_I * t_resp) / Delta_V_droop * 1.5x margin.
4. IPC-2152 Copper Traces, Planes & Parallel Vias:
   - Never route 200% power rails through single thin signal tracks. Use wide solid copper zones/polygons and >= max(2, ceil(I_peak / 1.5A)) parallel 0.3 mm/0.6 mm vias per layer transition.
   - Keep switching hot-loop (Cin - HighSide/LowSide FET - GND) tight on the same side before branching out to load.
5. Precision Feedback & Off-Board Wiring:
   - Route voltage feedback (VFB / VSENSE) as a Kelvin pair tapped at the load bulk capacitor terminals, completely away from SW inductor magnetic fields.
   - Specify off-board harness wire gauge from the 200% peak ampacity table (<=3.5A: 22AWG, <=5.5A: 20AWG, <=9A: 18AWG, <=13A: 16AWG, <=20A: 14AWG, <=30A: 12AWG).`,
    },
    {
        name: 'ecad-schematic-layout',
        title: 'ECAD Block-Based Modular Schematic Architecture',
        description:
            'Autonomous block partitioning, official KiCad net labels for wire-reduction, companion passive auto-sizing, 2.54 mm grid alignment, and zero-ERC verification.',
        category: 'hardware',
        icon: 'account_tree',
        color: '#22d3ee',
        body: `# Clean Block-Based Schematic Layout & Net-Label Architecture

1. Autonomous Subsystem & Block Partitioning:
   - Partition every schematic into named functional blocks with explicit bounding boxes and left-justified bold headers:
     [BLOCK 1: POWER SUPPLY & PROTECTION] -> [BLOCK 2: MCU CORE & CLOCK/RESET] -> [BLOCK 3: FIELDBUS / COMMS] -> [BLOCK 4: SENSORS & TELEMETRY] -> [BLOCK 5: ISOLATED I/O & ACTUATION].
   - Block-based scoping allows isolated reading and targeted editing without cross-sheet cascades.

2. Clean Official Net Labels (Wire-Reduction in UI):
   - Never draw long, tangled diagonal or multi-bend wires running between distant blocks.
   - Attach short horizontal pin stubs (5.08 mm–10.16 mm) with standard KiCad Net Labels (VBUS, +3V3, GND, I2C_SDA, I2C_SCL, RS485_TX, RS485_RX, CAN_TX, CAN_RX).
   - This keeps individual blocks clean, modular, and instantly readable in the UI without spiderweb clutter.

3. Autonomous Companion Passives & Sizing:
   - Decoupling: exactly 1x 100nF MLCC per VDD/VDDA power pin pair (<2 mm from pin) + 10uF bulk ceramic per rail.
   - Timing & Reset: 10k pull-up + 100nF cap debounce on NRST/EN; crystal oscillator with twin 18pF–22pF load caps.
   - Bus Pull-ups & Termination: 4.7k on I2C lines; 120R differential termination + failsafe biasing on RS-485; split termination (60R+60R+4.7nF) on CAN; 5.1k CC1/CC2 pull-downs on USB-C.
   - Protection: TVS diodes on all external connector ports; flyback diodes across inductive loads.

4. Pin Contract & Topological Verification:
   - Snap all pins to the 2.54 mm KiCad grid; split collinear wire segments at all T-junctions so vertices share explicit junction dots.
   - Place (no_connect) on every single unassigned IC or connector pin.
   - Verify 0 ERC errors and 0 warnings via kicad-cli sch erc before visual sign-off.`,
    },
    {
        name: 'ecad-pcb-dfm',
        title: 'ECAD PCB Layout, DFM & Visual QA',
        description:
            'Courtyard enforcement, KiCad .kicad_dru fabrication profiles (JLCPCB/PCBWay), unbroken GND plane, thermal via stitching, and visual violation-focus QA.',
        category: 'hardware',
        icon: 'layers',
        color: '#34d399',
        body: `# Production PCB Layout, DFM Rules & Visual Inspection Loop

1. Pre-Sync Gate:
   - Never call sync_from_schematic until ecad_run_erc returns 0 ERC errors, 0 overlaps, 0 floating pins, and 0 dangling wires.
2. Stackup, Board Outline & DFM Rules:
   - Enforce JLCPCB/PCBWay minimums via ecad_edit_pcb(action='set_design_rules', params={ dfm_profile: 'jlcpcb_2layer' | 'jlcpcb_4layer' }) and validate via ecad_run_drc({ pcb_path, schematic_parity: true, dfm_profile }).
   - Keep board-edge copper clearance >= 0.35 mm, courtyard clearance >= 0.25 mm, annular ring >= 0.15 mm, and zero silkscreen over exposed solder pads.
3. Component Placement Order:
   - Anchor fixed mechanical parts first (connectors, plus optional M3/M2.5/M2 mounting holes ONLY when enclosure/standoffs require them — never auto-add unnecessary corner holes on compact/header boards) -> Place switching regulators, MOSFETs & inductors tightly (shortest high-dI/dt loop) -> Place Tier-1 100nF MLCCs < 2 mm from IC power pins -> Place Tier-2/3 bulk caps & MCU/analog blocks separated from SW magnetic noise.
4. Reference Plane & Copper Pour Integrity:
   - Maintain a continuous, unsplit GND reference plane on B.Cu (2-layer) or In1.Cu (4-layer). Never slot the GND plane underneath high-speed or transient return paths.
   - Add targeted GND stitching vias deliberately ONLY near decoupling capacitor GND pads, thermal pads, high-current switching stages, or RF ground fences — avoid blind dense via grids on simple boards.
5. Closed-Loop Visual QA (ecad_visualize + snip_ui):
   - When ERC or DRC reports errors, inspect exact coordinates via ecad_visualize({ focus_violation: 'erc' | 'drc', violation_index: 0, capture: true }).
   - Before final export, capture Top/Bottom 2D copper + 3D views (ecad_visualize with capture: true) to verify zero tombstone risk, clean silkscreen orientation, and 3D Z-height clearance.`,
    },
];
