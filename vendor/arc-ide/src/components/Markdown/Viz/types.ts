/**
 * types.ts — Technical Visualization Engine Types & Schemas
 *
 * Compact representation layer decoupling LLM reasoning from SVG rendering.
 */

export type VizType =
    | 'waveform'
    | 'protocol'
    | 'timing'
    | 'circuit'
    | 'wiring'
    | 'system'
    | 'architecture'
    | 'pid'
    | 'control'
    | 'simulation';

export type ProtocolType = 'uart' | 'spi' | 'i2c' | 'can' | 'pwm' | 'digital';

export interface ProtocolParams {
    baud?: number;
    clockFreq?: string;
    cpol?: 0 | 1;
    cpha?: 0 | 1;
    address?: string;
    rw?: 'R' | 'W' | 'read' | 'write';
    dutyCycle?: number;
    frequency?: number | string;
    payload?: string | number[] | string[];
    bytes?: number[];
    parity?: 'none' | 'even' | 'odd';
    stopBits?: 1 | 2;
}

export interface BaseVizSpec {
    title?: string;
    description?: string;
    interactive?: boolean;
}

export interface SignalTrace {
    name: string;
    color?: string;
    transitions?: Array<[number, number]>; // [timeIndex, level (0 or 1)]
    data?: Array<{ start: number; end: number; label: string; color?: string }>;
    highlight?: string;
}

export interface WaveformSpec extends BaseVizSpec {
    type: 'waveform' | 'protocol' | 'timing';
    protocol?: ProtocolType;
    params?: ProtocolParams;
    signals?: SignalTrace[];
    timeUnit?: string;
    timeScale?: number;
    labels?: Array<{ time: number; text: string; color?: string }>;
    markers?: number[];
}

export interface CircuitPin {
    id: string;
    name: string;
    type?: 'pwr' | 'gnd' | 'gpio' | 'data' | 'analog' | 'spi' | 'i2c' | 'uart';
    side?: 'left' | 'right' | 'top' | 'bottom';
    functions?: string[];
}

export interface CircuitComponent {
    id: string;
    name: string;
    type?: 'mcu' | 'sensor' | 'driver' | 'motor' | 'power' | 'module' | 'ic' | 'passive';
    pins?: (string | CircuitPin)[];
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    color?: string;
    subtitle?: string;
    image?: string; // Optional custom PNG/SVG/JPEG image or URL
}

export interface PinoutPin {
    pin: number | string;
    name: string;
    side?: 'left' | 'right';
    type?: 'pwr' | 'gnd' | 'gpio' | 'analog' | 'comm';
    functions?: string[];
    color?: string;
}

export interface PinoutSpec extends BaseVizSpec {
    type: 'pinout';
    boardName: string;
    subtitle?: string;
    image?: string;
    pins: PinoutPin[];
}

export interface CircuitConnection {
    from: string; // "MCU.GPIO21" or "MCU.TX"
    to: string;   // "Sensor.SDA" or "Driver.IN1"
    label?: string;
    color?: string;
    style?: 'solid' | 'dashed' | 'bus';
    signalType?: 'power' | 'ground' | 'i2c' | 'spi' | 'uart' | 'pwm' | 'analog' | 'digital';
}

export interface CircuitSpec extends BaseVizSpec {
    type: 'circuit' | 'wiring';
    components: CircuitComponent[];
    connections: CircuitConnection[];
    layout?: 'horizontal' | 'vertical' | 'radial';
}

export interface SystemLayer {
    name: string;
    color?: string;
    blocks: Array<{
        name: string;
        desc?: string;
        tags?: string[];
        color?: string;
    }>;
}

export interface SystemBlock {
    id: string;
    label: string;
    sub?: string;
    group?: string;
    color?: string;
}

export interface SystemFlow {
    from: string;
    to: string;
    label?: string;
    bidirectional?: boolean;
}

export interface SystemSpec extends BaseVizSpec {
    type: 'system' | 'architecture';
    layers?: SystemLayer[];
    blocks?: SystemBlock[];
    flows?: SystemFlow[];
}

export interface PIDSpec extends BaseVizSpec {
    type: 'pid' | 'control';
    kp?: number;
    ki?: number;
    kd?: number;
    setpoint?: number;
    labels?: {
        setpoint?: string;
        controller?: string;
        plant?: string;
        feedback?: string;
        output?: string;
    };
}

export interface SimulationSpec extends BaseVizSpec {
    type: 'simulation';
    simType: 'radar' | 'motor' | 'distance' | 'pendulum';
    initialParams?: Record<string, any>;
    range?: [number, number];
    units?: string;
}

export type VizSpec = (
    | WaveformSpec
    | CircuitSpec
    | PinoutSpec
    | SystemSpec
    | PIDSpec
    | SimulationSpec
) & {
    raw?: string;
};
