export type KiCadLayerId =
  | 'F.Cu'
  | 'In1.Cu'
  | 'In2.Cu'
  | 'In3.Cu'
  | 'In4.Cu'
  | 'In5.Cu'
  | 'In6.Cu'
  | 'In7.Cu'
  | 'In8.Cu'
  | 'B.Cu'
  | 'F.SilkS'
  | 'B.SilkS'
  | 'F.Mask'
  | 'B.Mask'
  | 'F.CrtYd'
  | 'B.CrtYd'
  | 'F.Fab'
  | 'Edge.Cuts';

export interface KiCadLayerMeta {
  id: KiCadLayerId;
  name: string;
  shortName: string;
  color: string;
  category: 'copper' | 'technical' | 'mechanical';
  defaultVisible: boolean;
}

export interface KiCadPad {
  number: string;
  type: 'smd' | 'thru_hole' | 'np_thru_hole';
  shape: 'rect' | 'roundrect' | 'circle' | 'oval';
  /** Relative to footprint center (before rotation) in mm */
  relX: number;
  relY: number;
  /** Absolute board pad rotation in KiCad CCW degrees (if specified in S-expr) */
  rotation?: number;
  width: number;
  height: number;
  drill?: number;
  layers: KiCadLayerId[];
  netId: number;
  netName: string;
}

export interface KiCadSilkText {
  id: string;
  text: string;
  category: 'reference' | 'value' | 'pinout' | 'polarity' | 'title' | 'warning';
  layer: KiCadLayerId;
  /** World X in mm */
  x: number;
  /** World Y in mm */
  y: number;
  /** Rotation in degrees (0, 90, 180, 270) */
  rotation: number;
  /** Font height in mm */
  height: number;
  /** Font width in mm */
  width: number;
  /** Stroke thickness in mm */
  thickness: number;
  mirrored?: boolean;
  parentRef?: string;
}

export interface KiCadFootprint {
  ref: string;
  value: string;
  footprintLibrary: string;
  packageType:
    | 'LQFP-64'
    | 'QFN-14'
    | 'TSOT-23-8'
    | 'SOT-23-6'
    | 'USB-C'
    | 'Header-1x6'
    | 'Crystal-3225'
    | 'Inductor-4040'
    | '0805'
    | '0603'
    | '0402'
    | 'LED-0603'
    | 'M3-Hole';
  layer: 'F.Cu' | 'B.Cu';
  /** World X in mm */
  x: number;
  /** World Y in mm */
  y: number;
  /** Rotation in degrees */
  rotation: number;
  /** Physical body dimensions in mm */
  bodyWidth: number;
  bodyLength: number;
  bodyHeight: number;
  /** Courtyard dimensions in mm */
  courtyardWidth: number;
  courtyardLength: number;
  pin1Corner?: 'top-left' | 'bottom-left' | 'left' | 'cathode-left';
  polarized?: boolean;
  hasPolarityMark: boolean;
  pads: KiCadPad[];
  subsystem: 'MCU_Core' | 'Power_Buck' | 'USB_ESD' | 'IMU_Sensor' | 'IO_Header' | 'Mechanical';
}

export interface KiCadTrack {
  id: string;
  netId: number;
  netName: string;
  layer: 'F.Cu' | 'In1.Cu' | 'In2.Cu' | 'B.Cu';
  width: number;
  points: Array<{ x: number; y: number }>;
  isDiffPair?: boolean;
}

export interface KiCadVia {
  id: string;
  x: number;
  y: number;
  size: number;
  drill: number;
  netId: number;
  netName: string;
  type: 'signal' | 'gnd_stitch' | 'thermal';
}

export interface KiCadZone {
  /** Only persisted filled copper participates in connectivity. */
  filled?: boolean;
  id: string;
  name: string;
  netName: string;
  layer: 'F.Cu' | 'In1.Cu' | 'In2.Cu' | 'B.Cu';
  polygon: Array<{ x: number; y: number }>;
  clearance: number;
  thermalRelief: boolean;
}

export interface KiCadRatsnest {
  id: string;
  netName: string;
  fromRef: string;
  fromPad: string;
  fromX: number;
  fromY: number;
  toRef: string;
  toPad: string;
  toX: number;
  toY: number;
}

export interface HarnessViolation {
  id: string;
  stageId: string;
  checkCode: string;
  severity: 'error' | 'warning';
  category:
    | 'courtyard_overlap'
    | 'silk_over_copper'
    | 'silk_typography'
    | 'silk_orientation'
    | 'clearance'
    | 'copper_short'
    | 'unconnected_items'
    | 'acute_angle'
    | 'decoupling_distance';
  title: string;
  description: string;
  remediation: string;
  x: number;
  y: number;
  layer: KiCadLayerId;
  affectedRefs: string[];
}

export interface KiCadBoardData {
  projectName: string;
  revision: string;
  widthMm: number;
  heightMm: number;
  cornerRadiusMm: number;
  layerCount: number;
  thicknessMm: number;
  footprints: KiCadFootprint[];
  tracks: KiCadTrack[];
  vias: KiCadVia[];
  zones: KiCadZone[];
  silkTexts: KiCadSilkText[];
  unroutedNets: KiCadRatsnest[];
}
