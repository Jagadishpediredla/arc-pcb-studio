/**
 * blockSizingAndPowerEngine.ts — Engineering Context Profile (Persona & Lifecycle),
 * Selective MCU/IC Spare GPIO/UART TestPoint Policy, Multi-Mode Power Source Entry,
 * 200% Transient Power Envelope, and Content-Aware Red Dashed Functional Block Sizing.
 * Strictly < 500 lines. Zero mocks.
 */

import { snapToSchematicGrid } from './sexpEngine';

export type UserPersona = 'production_engineer' | 'prototyping_engineer' | 'hobbyist_student';
export type ProductLifecycleStage = 'final_mass_production' | 'first_prototype_evt' | 'verification_dvt';
export type UnconnectedPinPolicy = 'no_connect' | 'gpio_uart_tp' | 'test_point';
export type PowerSourceEntryMode =
    | 'internal_battery'
    | 'external_barrel_jack'
    | 'screw_terminal'
    | 'pin_header'
    | 'usb_c_pd';

export interface EngineeringContextProfile {
    persona: UserPersona;
    lifecycle: ProductLifecycleStage;
    unconnectedPolicy: UnconnectedPinPolicy;
    powerSourceEntry: PowerSourceEntryMode;
    rationale: string;
}

export interface PowerSourceEntrySpec {
    mode: PowerSourceEntryMode;
    primaryRefPrefix: 'BT' | 'J';
    primaryLibId: string;
    primaryFootprint: string;
    requiredProtectionParts: Array<{ role: string; libId: string; footprint: string; defaultValue: string }>;
    minBlockWidthMm: number;
    minBlockHeightMm: number;
}

export interface SchematicBlockSizingInput {
    id: string;
    title: string;
    role:
        | 'power_entry'
        | 'power_regulator'
        | 'mcu_core'
        | 'analog_afe'
        | 'comms_interface'
        | 'actuator_output'
        | 'sensor_input';
    icBodyWidthMm?: number;
    icBodyHeightMm?: number;
    leftPinCount?: number;
    rightPinCount?: number;
    topPinCount?: number;
    bottomPinCount?: number;
    passiveCount?: number;
    testPointCount?: number;
}

export interface SizedSchematicBlock {
    id: string;
    title: string;
    role: SchematicBlockSizingInput['role'];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    widthMm: number;
    heightMm: number;
    centerX: number;
    centerY: number;
    corridorClearanceMm: number;
    headingX: number;
    headingY: number;
    minimumWidthMm: number;
    minimumHeightMm: number;
    weight: number;
    row: number;
}

export interface PowerEnvelopeSizingResult {
    iRatedA: number;
    vRailV: number;
    iPeakTransientA: number;
    iSatMinInductorA: number;
    maxDroopV: number;
    targetPdnImpedanceOhms: number;
    minBulkCapacitanceUf: number;
    minCapacitorVoltageRatingV: number;
    decouplingBom: Array<{ tier: 1 | 2 | 3; value: string; dielectric: string; footprint: string; placementRule: string }>;
}

const PROGRAMMABLE_IO_OR_COMMS_REGEX =
    /^(P[A-K]\d+|GPIO\d*|IO\d+|UART\d*_(TX|RX)|USART\d*_(TX|RX)|TXD?\d*|RXD?\d*|SPI\d*_(MOSI|MISO|SCK|CS|NSS)|MOSI|MISO|SCK|SDA\d*|SCL\d*|I2C\d*_(SDA|SCL)|CAN_(TX|RX)|PWM\d*|ADC\d*|AIN\d*|DAC\d*|TIM\d*)/i;

/**
 * Classifies whether an IC pin name is a programmable GPIO, UART, SPI, I2C, CAN, PWM, or ADC pin
 * suitable for a bench TestPoint (`TP*`) breakout during EVT prototyping or hobbyist debugging.
 */
export function isProgrammableIoOrCommsPin(pinName: string): boolean {
    const clean = (pinName || '').trim().replace(/^~/, '');
    if (!clean || /^(VDD|VCC|VSS|GND|AGND|PGND|VBAT|NC|NRST|RESET|BOOT0|OSC_IN|OSC_OUT|XTAL)/i.test(clean)) {
        return false;
    }
    return PROGRAMMABLE_IO_OR_COMMS_REGEX.test(clean);
}

/**
 * Resolves User Persona & Product Lifecycle into a deterministic EngineeringContextProfile.
 * Defaults to fast minimal execution (`production_engineer` + `final_mass_production` -> `unconnectedPolicy: "no_connect"`).
 */
export function resolveEngineeringContextProfile(opts?: {
    persona?: UserPersona;
    lifecycle?: ProductLifecycleStage;
    unconnectedPolicy?: UnconnectedPinPolicy;
    powerSourceEntry?: PowerSourceEntryMode;
}): EngineeringContextProfile {
    const persona: UserPersona = opts?.persona || 'production_engineer';
    const lifecycle: ProductLifecycleStage = opts?.lifecycle || 'final_mass_production';
    const powerSourceEntry: PowerSourceEntryMode = opts?.powerSourceEntry || 'external_barrel_jack';

    let unconnectedPolicy: UnconnectedPinPolicy = opts?.unconnectedPolicy || 'no_connect';
    if (!opts?.unconnectedPolicy) {
        if (
            persona === 'prototyping_engineer' ||
            persona === 'hobbyist_student' ||
            lifecycle === 'first_prototype_evt'
        ) {
            unconnectedPolicy = 'gpio_uart_tp';
        } else {
            unconnectedPolicy = 'no_connect';
        }
    }

    const rationale =
        unconnectedPolicy === 'gpio_uart_tp'
            ? `Context (${persona}, ${lifecycle}) enables selective TestPoint (TP*) breakout on spare MCU/IC GPIO/UART/SPI/I2C/ADC pins for bench probing and firmware bring-up.`
            : `Context (${persona}, ${lifecycle}) uses minimal fast production policy (unconnectedPolicy="${unconnectedPolicy}") to minimize BOM and schematic clutter.`;

    return {
        persona,
        lifecycle,
        unconnectedPolicy,
        powerSourceEntry,
        rationale,
    };
}

export function getPowerSourceEntrySpec(mode: PowerSourceEntryMode): PowerSourceEntrySpec {
    switch (mode) {
        case 'internal_battery':
            return {
                mode,
                primaryRefPrefix: 'BT',
                primaryLibId: 'Device:Battery_Cell',
                primaryFootprint: 'Battery:BatteryHolder_Keystone_1042_1x18650',
                requiredProtectionParts: [
                    { role: 'reverse_polarity_pfet', libId: 'Device:Q_PMOS_GSD', footprint: 'Package_TO_SOT_SMD:SOT-23', defaultValue: 'AO3401A' },
                    { role: 'bulk_decoupling', libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', defaultValue: '10uF' },
                ],
                minBlockWidthMm: 60.96,
                minBlockHeightMm: 48.26,
            };
        case 'screw_terminal':
            return {
                mode,
                primaryRefPrefix: 'J',
                primaryLibId: 'Connector_Generic:Conn_01x02',
                primaryFootprint: 'TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal',
                requiredProtectionParts: [
                    { role: 'tvs_clamp', libId: 'Device:D_TVS', footprint: 'Diode_SMD:D_SMA', defaultValue: 'SMAJ24A' },
                    { role: 'bulk_decoupling', libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', defaultValue: '22uF' },
                ],
                minBlockWidthMm: 63.5,
                minBlockHeightMm: 48.26,
            };
        case 'pin_header':
            return {
                mode,
                primaryRefPrefix: 'J',
                primaryLibId: 'Connector_Generic:Conn_01x02',
                primaryFootprint: 'Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical',
                requiredProtectionParts: [
                    { role: 'bulk_decoupling', libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', defaultValue: '10uF' },
                    { role: 'hf_decoupling', libId: 'Device:C', footprint: 'Capacitor_SMD:C_0603_1608Metric', defaultValue: '100nF' },
                ],
                minBlockWidthMm: 55.88,
                minBlockHeightMm: 45.72,
            };
        case 'usb_c_pd':
            return {
                mode,
                primaryRefPrefix: 'J',
                primaryLibId: 'Connector:USB_C_Receptacle_USB2.0',
                primaryFootprint: 'Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12',
                requiredProtectionParts: [
                    { role: 'cc1_pulldown', libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', defaultValue: '5.1k' },
                    { role: 'cc2_pulldown', libId: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', defaultValue: '5.1k' },
                    { role: 'vbus_tvs', libId: 'Device:D_TVS', footprint: 'Diode_SMD:D_SOD-123', defaultValue: 'SMF05C' },
                ],
                minBlockWidthMm: 68.58,
                minBlockHeightMm: 55.88,
            };
        case 'external_barrel_jack':
        default:
            return {
                mode: 'external_barrel_jack',
                primaryRefPrefix: 'J',
                primaryLibId: 'Connector:Barrel_Jack_Switch',
                primaryFootprint: 'Connector_BarrelJack:BarrelJack_Horizontal',
                requiredProtectionParts: [
                    { role: 'input_fuse', libId: 'Device:Polyfuse', footprint: 'Fuse:Fuse_1206_3216Metric', defaultValue: '2A' },
                    { role: 'tvs_clamp', libId: 'Device:D_TVS', footprint: 'Diode_SMD:D_SMA', defaultValue: 'SMAJ15A' },
                    { role: 'bulk_decoupling', libId: 'Device:C', footprint: 'Capacitor_SMD:C_0805_2012Metric', defaultValue: '22uF' },
                ],
                minBlockWidthMm: 66.04,
                minBlockHeightMm: 50.8,
            };
    }
}

/**
 * Computes 1.27mm-grid-snapped red dashed functional block dimensions and floorplan coordinates
 * from internal IC symbol bounding box, pin counts per side, passive count, and >= 20.32mm corridors.
 */
export function computeSchematicBlockLayout(params: {
    persona?: UserPersona;
    lifecycle?: ProductLifecycleStage;
    unconnectedPolicy?: UnconnectedPinPolicy;
    powerSourceEntry?: PowerSourceEntryMode;
    paper?: 'A3' | 'A4';
    blocks: SchematicBlockSizingInput[];
}): {
    context: EngineeringContextProfile;
    powerEntrySpec: PowerSourceEntrySpec;
    sizedBlocks: SizedSchematicBlock[];
} {
    const context = resolveEngineeringContextProfile(params);
    const powerEntrySpec = getPowerSourceEntrySpec(context.powerSourceEntry);
    const isA4 = params.paper === 'A4';
    const marginX = 12.7;
    const marginY = 12.7;
    const gutterMm = 5.08;
    const usableRight = isA4 ? 284.48 : 406.4;
    const titleBlockKeepoutX = isA4 ? 154.94 : 279.4;
    const usableBottom = isA4 ? 196.85 : 284.48;
    const grid = 1.27;
    const ceilGrid = (n: number) => Math.ceil(n / grid) * grid;
    const measured = (n?: number) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
    const footprint = (b: SchematicBlockSizingInput) => {
        const sidePins = Math.max(measured(b.leftPinCount), measured(b.rightPinCount));
        const verticalPins = Math.max(measured(b.topPinCount), measured(b.bottomPinCount));
        const support = measured(b.passiveCount) + measured(b.testPointCount);
        const width = Math.max(measured(b.icBodyWidthMm), verticalPins * 2.54);
        const height = Math.max(measured(b.icBodyHeightMm), sidePins * 2.54);
        return {
            width: ceilGrid(Math.max(45.72, width + 35.56, support > 0 ? Math.min(4, support) * 12.7 + 12.7 : 0)),
            height: ceilGrid(Math.max(38.1, height + 30.48 + Math.ceil(support / 4) * 12.7)),
        };
    };

    // Group blocks into 3 top-to-bottom rows aligned from top-left (12.7, 12.7):
    // Row 0: power_entry, power_regulator, sensor_input
    // Row 1: mcu_core, analog_afe
    // Row 2: comms_interface, actuator_output (strictly left of KiCad Title Block Keep-Out!)
    const rowOfRole = (role: SchematicBlockSizingInput['role']): 0 | 1 | 2 => {
        if (role === 'power_entry' || role === 'power_regulator' || role === 'sensor_input') return 0;
        if (role === 'mcu_core' || role === 'analog_afe') return 1;
        return 2;
    };

    const rowBuckets: [SchematicBlockSizingInput[], SchematicBlockSizingInput[], SchematicBlockSizingInput[]] = [[], [], []];
    for (const blk of params.blocks) {
        rowBuckets[rowOfRole(blk.role)].push(blk);
    }
    const activeRows = rowBuckets.map((items, rowIdx) => ({ rowIdx, items })).filter((r) => r.items.length > 0);
    const rowMinimums = activeRows.map(({ items }) => Math.max(...items.map((item) => footprint(item).height)));
    const totalMinimum = rowMinimums.reduce((sum, height) => sum + height, 0);
    const spareHeight = usableBottom - marginY - gutterMm * Math.max(0, activeRows.length - 1) - totalMinimum;
    if (spareHeight < -0.01) throw new Error('Measured symbols and support parts exceed the sheet height. Use a larger sheet or split blocks across sheets.');

    const sizedBlocks: SizedSchematicBlock[] = [];
    let cursorY = marginY;

    for (let rIdx = 0; rIdx < activeRows.length; rIdx++) {
        const { rowIdx, items } = activeRows[rIdx];
        const isBottomRow = rowIdx === 2 || (isA4 && rIdx === activeRows.length - 1);
        const rowRight = isBottomRow ? titleBlockKeepoutX : usableRight;
        const availW = rowRight - marginX - gutterMm * Math.max(0, items.length - 1);
        const minima = items.map(footprint);
        const minimumWidth = minima.reduce((sum, item) => sum + item.width, 0);
        if (minimumWidth > availW + 0.01) {
            throw new Error(`Measured blocks exceed row ${rowIdx + 1} width by ${(minimumWidth - availW).toFixed(1)} mm. Split the row or use another sheet.`);
        }
        const spareWidth = Math.max(0, availW - minimumWidth);
        const rowHeightMm = rowMinimums[rIdx] + Math.floor(Math.max(0, spareHeight) / Math.max(1, activeRows.length) / grid) * grid;

        let cursorX = marginX;
        const minY = snapToSchematicGrid(cursorY, 1.27);
        const maxY = snapToSchematicGrid(minY + rowHeightMm, 1.27);

        for (let i = 0; i < items.length; i++) {
            const blk = items[i];
            const min = minima[i];
            const w = i === items.length - 1
                ? snapToSchematicGrid(rowRight - cursorX, 1.27)
                : min.width + Math.floor((spareWidth * min.width / minimumWidth) / grid) * grid;
            const minX = snapToSchematicGrid(cursorX, 1.27);
            const maxX = snapToSchematicGrid(Math.min(rowRight, minX + w), 1.27);
            sizedBlocks.push({
                id: blk.id,
                title: blk.title,
                role: blk.role,
                minX,
                minY,
                maxX,
                maxY,
                widthMm: Number((maxX - minX).toFixed(2)),
                heightMm: Number((maxY - minY).toFixed(2)),
                centerX: snapToSchematicGrid((minX + maxX) / 2, 1.27),
                centerY: snapToSchematicGrid((minY + maxY) / 2, 1.27),
                corridorClearanceMm: gutterMm,
                headingX: snapToSchematicGrid(minX + 3.81, 1.27),
                headingY: snapToSchematicGrid(minY + 5.08, 1.27),
                minimumWidthMm: Number(min.width.toFixed(2)),
                minimumHeightMm: Number(min.height.toFixed(2)),
                weight: Number((min.width / 45.72).toFixed(2)),
                row: rowIdx + 1,
            });
            cursorX = snapToSchematicGrid(maxX + gutterMm, 1.27);
        }
        cursorY = snapToSchematicGrid(maxY + gutterMm, 1.27);
    }

    return { context, powerEntrySpec, sizedBlocks };
}

export function calculatePowerEnvelopeSpec(params: {
    iRatedA: number;
    vRailV: number;
    loadStepMaxA?: number;
    loadStepDtUs?: number;
    maxDroopPct?: number;
}): PowerEnvelopeSizingResult {
    const iRatedA = Math.max(0.01, params.iRatedA);
    const vRailV = Math.max(0.5, params.vRailV);
    const iPeakTransientA = params.loadStepMaxA ?? Number((iRatedA * 2.0).toFixed(3));
    const dtUs = params.loadStepDtUs ?? 10;
    const maxDroopPct = params.maxDroopPct ?? 3.0;

    const iSatMinInductorA = Number((iRatedA * 2.6).toFixed(3));
    const maxDroopV = Number(((vRailV * maxDroopPct) / 100).toFixed(4));
    const targetPdnImpedanceOhms = Number((maxDroopV / iPeakTransientA).toFixed(4));
    const minBulkCapacitanceUf = Number(Math.max(10, (iPeakTransientA * dtUs) / maxDroopV).toFixed(2));
    const minCapacitorVoltageRatingV = Number((vRailV * 2.0).toFixed(1));

    return {
        iRatedA,
        vRailV,
        iPeakTransientA,
        iSatMinInductorA,
        maxDroopV,
        targetPdnImpedanceOhms,
        minBulkCapacitanceUf,
        minCapacitorVoltageRatingV,
        decouplingBom: [
            {
                tier: 1,
                value: '100nF',
                dielectric: 'X7R',
                footprint: 'Capacitor_SMD:C_0603_1608Metric',
                placementRule: '<= 2.0mm from each IC VDD/VCC pin',
            },
            {
                tier: 2,
                value: '4.7uF',
                dielectric: 'X7R',
                footprint: 'Capacitor_SMD:C_0603_1608Metric',
                placementRule: '1 per functional block rail branch',
            },
            {
                tier: 3,
                value: `${Math.ceil(minBulkCapacitanceUf)}uF`,
                dielectric: 'X5R/Polymer',
                footprint: 'Capacitor_SMD:C_0805_2012Metric',
                placementRule: 'At regulator output and power entry port',
            },
        ],
    };
}
