export interface ExamplePcbEntry {
  id: string;
  title: string;
  parts: number;
  hasPrebuiltPcb: boolean;
  previewImage: string;
}

export const EXAMPLE_PCB_PROJECTS: ExamplePcbEntry[] = [
  {
    id: 'industrial_16ch_plc_megaboard',
    title: 'Industrial 16-CH PLC Megaboard',
    parts: 250,
    hasPrebuiltPcb: false,
    previewImage: './previews/industrial_16ch_plc_megaboard.png',
  },
  {
    id: 'industrial_plc_hub',
    title: 'Industrial PLC Hub',
    parts: 106,
    hasPrebuiltPcb: true,
    previewImage: './previews/industrial_plc_hub.png',
  },
  {
    id: 'dual_mcu_sensor_fusion_hub',
    title: 'Dual-MCU Sensor Fusion Hub',
    parts: 184,
    hasPrebuiltPcb: false,
    previewImage: './previews/dual_mcu_sensor_fusion_hub.png',
  },
  {
    id: 'smart_motor_drive_controller',
    title: 'Smart Motor Drive Controller',
    parts: 113,
    hasPrebuiltPcb: false,
    previewImage: './previews/smart_motor_drive_controller.png',
  },
  {
    id: 'drone_flight_controller',
    title: 'Drone Flight Controller',
    parts: 33,
    hasPrebuiltPcb: false,
    previewImage: './previews/drone_flight_controller.png',
  },
  {
    id: 'esp_sensor_hub',
    title: 'ESP32-C3 Compact Sensor Hub',
    parts: 9,
    hasPrebuiltPcb: false,
    previewImage: './previews/esp_sensor_hub.png',
  },
];
