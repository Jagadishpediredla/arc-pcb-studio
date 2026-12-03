/**
 * types.ts — Compact Circuit Intermediate Representation (CIR) & Schematic Data Models
 *
 * Lightweight, token-efficient schema decoupling AI generation (~40-80 tokens)
 * from native SVG rendering, ERC validation, CircuitJS1 simulation, and KiCad export.
 * Includes first-class support for Custom Circuit Blocks with configurable pins and subcircuits.
 */

export type ComponentKind =
  | 'R'        // Resistor
  | 'C'        // Capacitor
  | 'CP'       // Polarized Capacitor
  | 'L'        // Inductor
  | 'D'        // Diode
  | 'LED'      // Light Emitting Diode
  | 'ZENER'    // Zener Diode
  | 'NPN'      // NPN Bipolar Transistor
  | 'PNP'      // PNP Bipolar Transistor
  | 'NMOS'     // N-Channel MOSFET
  | 'PMOS'     // P-Channel MOSFET
  | 'OPAMP'    // Operational Amplifier
  | 'DC'       // DC Voltage Source / Battery
  | 'AC'       // AC Voltage Source
  | 'CURRENT'  // Constant Current Source
  | 'GND'      // Ground Reference
  | 'VCC'      // Power Rail Supply
  | 'SWITCH'   // SPST Toggle / Push Switch
  | 'POT'      // Potentiometer
  | 'FUSE'     // Fuse
  | 'CRYSTAL'  // Quartz Crystal Oscillator
  | 'IC'       // Generic Integrated Circuit
  | 'MCU'      // Microcontroller Module (ESP32, STM32, Arduino, RP2040)
  | 'BLOCK';   // Reusable Custom Circuit Block (Sensor, Driver, Power Stage, Subsystem)

export type PinEdge = 'left' | 'right' | 'top' | 'bottom';
export type PinType = 'passive' | 'power' | 'ground' | 'input' | 'output' | 'bidirectional';

export interface PinDefinition {
  id: string;             // '0', '1', 'VCC', 'GND', 'GPIO5', 'B', 'C', 'E', 'STEP', 'DIR'
  name: string;           // Display label
  type?: PinType;
  relX: number;           // Relative offset from component center X
  relY: number;           // Relative offset from component center Y
  orientation?: PinEdge;
  edge?: PinEdge;
  pos?: number;           // Relative position along edge (0.0 to 1.0)
  description?: string;
}

export interface CustomPinDef {
  id: string;             // Unique ID for net connections: 'STEP', 'DIR', 'VCC', 'GND', '1A'
  name?: string;          // Display label (defaults to id)
  type?: PinType;         // Pin electrical role
  edge: PinEdge;          // 'left' | 'right' | 'top' | 'bottom'
  pos?: number;           // Relative 0.0-1.0 or pixel offset along edge
  description?: string;
}

export interface CustomBlockDefinition {
  id: string;             // Block identifier: 'A4988', 'BME280', 'LM386_AMP'
  name: string;           // Display name: 'A4988 Stepper Driver'
  description?: string;
  width?: number;         // Box width (default 120-140)
  height?: number;        // Box height (auto-calculated if omitted)
  color?: string;         // Custom tint/accent: e.g. '#2563EB', '#7C3AED'
  shape?: 'box' | 'chip' | 'ic' | 'sensor' | 'module';
  pins: CustomPinDef[];
  internalCircuit?: {
    c?: any[];
    n?: any[];
    pinMap?: Record<string, string>; // e.g. { "STEP": "U1.2", "GND": "U1.GND" }
  };
}

export interface ComponentOptions {
  label?: string;
  pins?: string[] | CustomPinDef[] | Array<{ id: string; name?: string; type?: string; edge?: PinEdge; pos?: number }>;
  unit?: string;
  footprint?: string;
  color?: string;
  rotation?: 0 | 90 | 180 | 270;
  x?: number;
  y?: number;
  block?: CustomBlockDefinition;
  [key: string]: any;
}

/**
 * Compact AI Circuit Representation (CIR v1)
 */
export interface CompactCircuitIR {
  v?: number;                          // Version (1)
  title?: string;                      // Human-readable title
  description?: string;
  type?: string;                       // 'circuit' | 'schematic'
  blocks?: CustomBlockDefinition[];    // Reusable block library definitions
  customBlocks?: CustomBlockDefinition[];
  c?: Array<[string, string, (number | string | ComponentOptions)?, ComponentOptions?] | any>; // Components
  components?: any[];                  // Backward-compatible verbose components
  n?: Array<string[]>;                 // Nets connecting pin endpoints (e.g. [["V1.0", "R1.0"]])
  nets?: Array<string[]>;              // Backward-compatible nets
  connections?: Array<{ from: string; to: string; label?: string }>; // Backward-compatible connections
}

export interface NormalizedComponent {
  id: string;                          // 'R1', 'U1', 'M1'
  kind: ComponentKind;                 // 'R', 'C', 'LED', 'BLOCK', etc.
  displayType: string;                 // 'Resistor', 'A4988 Stepper Driver', etc.
  value?: string | number;             // 100, "10k", 24, "A4988"
  unit?: string;                       // 'Ω', 'μF', 'V', 'mA'
  pins: PinDefinition[];
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  options: ComponentOptions;
  customBlock?: CustomBlockDefinition;
}

export interface Point {
  x: number;
  y: number;
}

export interface WireSegment {
  id: string;
  netId: string;
  from: Point;
  to: Point;
}

export interface JunctionDot {
  id: string;
  netId: string;
  x: number;
  y: number;
}

export interface NormalizedNet {
  id: string;
  name?: string;
  endpoints: Array<{ componentId: string; pinId: string; absX: number; absY: number }>;
  isGround: boolean;
  isPower: boolean;
  color?: string;
}

export interface ErcIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  componentId?: string;
  netId?: string;
}

export interface ErcReport {
  isValid: boolean;
  errors: ErcIssue[];
  warnings: ErcIssue[];
  issues: ErcIssue[];
}

export interface SchematicModel {
  title: string;
  description?: string;
  components: NormalizedComponent[];
  nets: NormalizedNet[];
  wires: WireSegment[];
  junctions: JunctionDot[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
  erc: ErcReport;
  customBlocks?: CustomBlockDefinition[];
}
