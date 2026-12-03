export interface ExamplePcbEntry {
  id: string;
  title: string;
  subtitle: string;
  architecture: string;
  parts: number;
  blocks: number;
  layersLabel: string;
  hasPrebuiltPcb: boolean;
  featured?: boolean;
  diagramVariant: 'plc16' | 'plc_hub' | 'dual_mcu' | 'motor' | 'drone' | 'sensor';
}

export const EXAMPLE_PCB_PROJECTS: ExamplePcbEntry[] = [
  {
    id: 'industrial_16ch_plc_megaboard',
    title: 'Industrial 16-CH PLC Megaboard',
    subtitle: '24V isolated automation controller with dual MCU, triple RS-485 & 12-CH MOSFET stage',
    architecture: 'STM32F411 · ESP32-S3 · 3× MAX485 · 8× Opto-In · 12× FET Out',
    parts: 250,
    blocks: 15,
    layersLabel: '4-Layer Auto-PCB',
    hasPrebuiltPcb: false,
    featured: true,
    diagramVariant: 'plc16',
  },
  {
    id: 'industrial_plc_hub',
    title: 'Industrial PLC Hub',
    subtitle: 'Dual-processor industrial fieldbus node with USB-C, CAN/RS-485 & opto-isolated I/O',
    architecture: 'STM32F411 · ESP32-C3-WROOM · MAX485 · TPS5430 · USB-C',
    parts: 106,
    blocks: 12,
    layersLabel: '4-Layer Ready',
    hasPrebuiltPcb: true,
    diagramVariant: 'plc_hub',
  },
  {
    id: 'dual_mcu_sensor_fusion_hub',
    title: 'Dual-MCU Sensor Fusion Hub',
    subtitle: 'High-speed telemetry fusion board with split RF/analog rails & 8-CH actuator drivers',
    architecture: 'ESP32-S3 · STM32F411 · Split LDO · 8-CH Actuators · 10-LED Bank',
    parts: 184,
    blocks: 11,
    layersLabel: '4-Layer Auto-PCB',
    hasPrebuiltPcb: false,
    diagramVariant: 'dual_mcu',
  },
  {
    id: 'smart_motor_drive_controller',
    title: 'Smart Motor Drive Controller',
    subtitle: '24V field-oriented BLDC/DC controller with current sensing & 6-CH MOSFET drivers',
    architecture: 'STM32F411 · 24V Buck · INA219 · RS-485 · 6× Power FETs',
    parts: 113,
    blocks: 8,
    layersLabel: '2/4-Layer Auto-PCB',
    hasPrebuiltPcb: false,
    diagramVariant: 'motor',
  },
  {
    id: 'drone_flight_controller',
    title: 'Drone Flight Controller',
    subtitle: 'Compact flight stack with STM32 core, 6-axis IMU, barometer & 4-CH ESC outputs',
    architecture: 'STM32 · 6-Axis IMU · Barometer · USB-C · 4-CH PWM',
    parts: 33,
    blocks: 5,
    layersLabel: '4-Layer Auto-PCB',
    hasPrebuiltPcb: false,
    diagramVariant: 'drone',
  },
  {
    id: 'esp_sensor_hub',
    title: 'ESP32-C3 Compact Sensor Hub',
    subtitle: 'Minimalist wireless I2C telemetry node — ideal for rapid schematic-to-PCB synthesis',
    architecture: 'ESP32-C3 · 3.3V LDO · USB-C · Qwiic I2C',
    parts: 9,
    blocks: 3,
    layersLabel: '2-Layer Auto-PCB',
    hasPrebuiltPcb: false,
    diagramVariant: 'sensor',
  },
];

export const HOME_PROMPT_STARTERS: string[] = [
  'Design an isolated RS-485 Industrial PLC node with STM32F411, 24V buck, and USB-C diagnostics',
  'Create a compact ESP32-S3 dual BME280 + INA219 environmental monitor powered by USB-C LiPo charger',
  'Build a 4-channel smart MOSFET relay driver board with optocouplers and flyback protection',
];
