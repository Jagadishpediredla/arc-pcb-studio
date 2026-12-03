/**
 * componentCatalog.ts
 *
 * Unified Electronic Component Catalog for Arc IDE.
 * Provides standard component schemas, pin maps, dimensions,
 * visual shapes, and interface categories (I2C, SPI, UART, PWM, Analog, Power).
 */

export interface CatalogComponent {
  id: string;
  name: string;
  category: 'mcu' | 'sensor' | 'display' | 'driver' | 'power' | 'passive' | 'communication' | 'ic';
  iconName: string;
  wid: number;
  hgt: number;
  col: string;
  shp: 'rectangle' | 'chip' | 'module';
  description: string;
  pins: Record<string, string[]> | string[];
  interfaces?: string[];
  defaultProperties?: Record<string, any>;
}

export const COMPONENT_CATALOG: CatalogComponent[] = [
  // ── MICROCONTROLLERS & BOARDS ───────────────────────────────────────────
  {
    id: 'esp32_wroom_32',
    name: 'ESP32-WROOM-32',
    category: 'mcu',
    iconName: 'Cpu',
    wid: 200,
    hgt: 260,
    col: '#1e293b',
    shp: 'chip',
    description: 'Espressif Dual-Core Wi-Fi & Bluetooth MCU Module (38-pin)',
    interfaces: ['I2C', 'SPI', 'UART', 'PWM', 'ADC', 'DAC', 'WiFi', 'BLE'],
    pins: {
      pwr: ['3V3:pwr', 'VIN:pwr'],
      gnd: ['GND:gnd'],
      in: ['EN', 'GPIO36/VP', 'GPIO39/VN', 'GPIO34', 'GPIO35', 'RX0'],
      out: ['TX0'],
      io: ['GPIO21/SDA', 'GPIO22/SCL', 'GPIO18/SCK', 'GPIO19/MISO', 'GPIO23/MOSI', 'GPIO2', 'GPIO4', 'GPIO5', 'GPIO12', 'GPIO13', 'GPIO14', 'GPIO15', 'GPIO25', 'GPIO26', 'GPIO27', 'GPIO32', 'GPIO33']
    }
  },
  {
    id: 'esp32_s3_devkit',
    name: 'ESP32-S3-DevKit',
    category: 'mcu',
    iconName: 'Cpu',
    wid: 210,
    hgt: 280,
    col: '#1e293b',
    shp: 'chip',
    description: 'Espressif Dual-Core Xtensa LX7 with AI Vector Instructions',
    interfaces: ['I2C', 'SPI', 'UART', 'PWM', 'USB', 'WiFi', 'BLE'],
    pins: {
      pwr: ['3V3:pwr', '5V:pwr'],
      gnd: ['GND:gnd'],
      in: ['EN', 'BOOT'],
      io: ['GPIO1', 'GPIO2', 'GPIO3', 'GPIO4', 'GPIO5', 'GPIO6', 'GPIO7', 'GPIO8/SDA', 'GPIO9/SCL', 'GPIO10', 'GPIO11', 'GPIO12', 'GPIO13', 'GPIO14', 'GPIO15', 'GPIO16', 'GPIO17', 'GPIO18', 'GPIO19/D-', 'GPIO20/D+', 'GPIO21', 'GPIO38', 'GPIO39', 'GPIO40', 'GPIO41', 'GPIO42', 'GPIO47', 'GPIO48']
    }
  },
  {
    id: 'arduino_uno',
    name: 'Arduino Uno R3',
    category: 'mcu',
    iconName: 'Cpu',
    wid: 220,
    hgt: 220,
    col: '#00878F',
    shp: 'module',
    description: 'ATmega328P 8-bit AVR Development Board with 14 Digital I/O and 6 Analog Inputs',
    interfaces: ['I2C', 'SPI', 'UART', 'PWM', 'ADC'],
    pins: {
      pwr: ['5V:pwr', '3V3:pwr', 'VIN:pwr'],
      gnd: ['GND:gnd'],
      in: ['A0', 'A1', 'A2', 'A3', 'A4/SDA', 'A5/SCL', 'RESET', 'RX/D0'],
      out: ['TX/D1'],
      io: ['D2', 'D3/PWM', 'D4', 'D5/PWM', 'D6/PWM', 'D7', 'D8', 'D9/PWM', 'D10/SS', 'D11/MOSI', 'D12/MISO', 'D13/SCK']
    }
  },
  {
    id: 'arduino_nano',
    name: 'Arduino Nano',
    category: 'mcu',
    iconName: 'Cpu',
    wid: 180,
    hgt: 220,
    col: '#00878F',
    shp: 'chip',
    description: 'Compact Breadboard-Friendly ATmega328P Microcontroller Board',
    interfaces: ['I2C', 'SPI', 'UART', 'PWM', 'ADC'],
    pins: {
      pwr: ['5V:pwr', '3V3:pwr', 'VIN:pwr'],
      gnd: ['GND:gnd'],
      in: ['A0', 'A1', 'A2', 'A3', 'A4/SDA', 'A5/SCL', 'A6', 'A7', 'RESET', 'RX/D0'],
      out: ['TX/D1'],
      io: ['D2', 'D3/PWM', 'D4', 'D5/PWM', 'D6/PWM', 'D7', 'D8', 'D9/PWM', 'D10/SS', 'D11/MOSI', 'D12/MISO', 'D13/SCK']
    }
  },
  {
    id: 'raspberry_pi_pico',
    name: 'Raspberry Pi Pico',
    category: 'mcu',
    iconName: 'Cpu',
    wid: 190,
    hgt: 240,
    col: '#0f766e',
    shp: 'chip',
    description: 'RP2040 Dual-Core ARM Cortex-M0+ Microcontroller Board',
    interfaces: ['I2C', 'SPI', 'UART', 'PWM', 'ADC', 'PIO'],
    pins: {
      pwr: ['3V3:pwr', 'VSYS:pwr', 'VBUS:pwr'],
      gnd: ['GND:gnd'],
      in: ['RUN', 'ADC_VREF'],
      io: ['GP0/TX', 'GP1/RX', 'GP2', 'GP3', 'GP4/SDA', 'GP5/SCL', 'GP6', 'GP7', 'GP8', 'GP9', 'GP10', 'GP11', 'GP12', 'GP13', 'GP14', 'GP15', 'GP16', 'GP17', 'GP18', 'GP19', 'GP20', 'GP21', 'GP22', 'GP26/ADC0', 'GP27/ADC1', 'GP28/ADC2']
    }
  },

  // ── SENSORS ─────────────────────────────────────────────────────────────
  {
    id: 'mpu6050',
    name: 'MPU-6050 IMU',
    category: 'sensor',
    iconName: 'Compass',
    wid: 160,
    hgt: 130,
    col: '#1e293b',
    shp: 'module',
    description: '6-Axis Gyroscope and Accelerometer Motion Tracking Module with DMP',
    interfaces: ['I2C'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['SCL', 'SDA', 'AD0', 'XCL', 'XDA'],
      out: ['INT']
    }
  },
  {
    id: 'bme280',
    name: 'BME280 Environmental Sensor',
    category: 'sensor',
    iconName: 'Thermometer',
    wid: 150,
    hgt: 120,
    col: '#1e293b',
    shp: 'module',
    description: 'High-Accuracy Temperature, Humidity, and Barometric Pressure Sensor',
    interfaces: ['I2C', 'SPI'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['SCL', 'SDA', 'CS', 'SDO']
    }
  },
  {
    id: 'dht22',
    name: 'DHT22 / AM2302',
    category: 'sensor',
    iconName: 'Thermometer',
    wid: 140,
    hgt: 100,
    col: '#334155',
    shp: 'module',
    description: 'Digital Temperature and Humidity Sensor with Single-Bus Protocol',
    interfaces: ['1-Wire', 'GPIO'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      io: ['DATA', 'NC']
    }
  },
  {
    id: 'hc_sr04',
    name: 'HC-SR04 Ultrasonic Sensor',
    category: 'sensor',
    iconName: 'Radio',
    wid: 170,
    hgt: 110,
    col: '#1e293b',
    shp: 'module',
    description: 'Non-contact Ultrasonic Distance Sensor (2cm - 400cm range)',
    interfaces: ['GPIO'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['TRIG'],
      out: ['ECHO']
    }
  },
  {
    id: 'ldr_sensor',
    name: 'LDR Light Sensor Module',
    category: 'sensor',
    iconName: 'Sun',
    wid: 140,
    hgt: 100,
    col: '#1e293b',
    shp: 'module',
    description: 'Photoresistor Light Intensity Sensor with Digital & Analog Outputs',
    interfaces: ['ADC', 'GPIO'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      out: ['DO', 'AO']
    }
  },

  // ── DISPLAYS ────────────────────────────────────────────────────────────
  {
    id: 'oled_ssd1306',
    name: 'SSD1306 0.96" OLED Display',
    category: 'display',
    iconName: 'Tv',
    wid: 170,
    hgt: 120,
    col: '#0f172a',
    shp: 'module',
    description: '128x64 Monochrome OLED Display Screen via I2C Bus',
    interfaces: ['I2C'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['SCL', 'SDA']
    }
  },
  {
    id: 'lcd1602_i2c',
    name: 'LCD 1602 Display (I2C)',
    category: 'display',
    iconName: 'Tv',
    wid: 200,
    hgt: 130,
    col: '#064e3b',
    shp: 'module',
    description: '16x2 Character Alphanumeric LCD with PCF8574 I2C Backpack',
    interfaces: ['I2C'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['SDA', 'SCL']
    }
  },
  {
    id: 'neopixel_ring',
    name: 'NeoPixel WS2812B Ring',
    category: 'display',
    iconName: 'Sparkles',
    wid: 160,
    hgt: 110,
    col: '#1e1b4b',
    shp: 'module',
    description: 'Addressable RGB LED Ring with Single-Line Cascaded Data',
    interfaces: ['PWM', 'GPIO'],
    pins: {
      pwr: ['5V:pwr'],
      gnd: ['GND:gnd'],
      in: ['DIN'],
      out: ['DOUT']
    }
  },

  // ── DRIVERS & ACTUATORS ─────────────────────────────────────────────────
  {
    id: 'l298n_motor_driver',
    name: 'L298N Dual H-Bridge Motor Driver',
    category: 'driver',
    iconName: 'Cpu',
    wid: 220,
    hgt: 180,
    col: '#7f1d1d',
    shp: 'module',
    description: 'High-Power Dual H-Bridge Driver for DC Stepper and Brushed Motors',
    interfaces: ['PWM', 'GPIO'],
    pins: {
      pwr: ['12V:pwr', '5V:pwr'],
      gnd: ['GND:gnd'],
      in: ['ENA', 'IN1', 'IN2', 'IN3', 'IN4', 'ENB'],
      out: ['OUT1', 'OUT2', 'OUT3', 'OUT4']
    }
  },
  {
    id: 'relay_5v',
    name: '5V Single-Channel Relay Module',
    category: 'driver',
    iconName: 'ToggleRight',
    wid: 160,
    hgt: 130,
    col: '#1e293b',
    shp: 'module',
    description: 'Optocoupler-Isolated 10A Relay Module for AC/DC Power Switching',
    interfaces: ['GPIO'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['IN'],
      out: ['NO', 'COM', 'NC']
    }
  },
  {
    id: 'sg90_servo',
    name: 'SG90 Micro Servo 9g',
    category: 'driver',
    iconName: 'RotateCw',
    wid: 150,
    hgt: 110,
    col: '#1e3a8a',
    shp: 'module',
    description: '180-Degree Micro Servo Motor with PWM Control',
    interfaces: ['PWM'],
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      in: ['PWM']
    }
  },

  // ── POWER & CONVERTERS ──────────────────────────────────────────────────
  {
    id: 'tp4056_charger',
    name: 'TP4056 LiPo Battery Charger',
    category: 'power',
    iconName: 'BatteryCharging',
    wid: 160,
    hgt: 120,
    col: '#1e293b',
    shp: 'module',
    description: '1A Single-Cell Lithium Battery Charger Module with Protection',
    pins: {
      pwr: ['IN+:pwr', 'OUT+:pwr', 'B+:pwr'],
      gnd: ['IN-:gnd', 'OUT-:gnd', 'B-:gnd']
    }
  },
  {
    id: 'lm2596_buck',
    name: 'LM2596 DC-DC Buck Converter',
    category: 'power',
    iconName: 'Zap',
    wid: 170,
    hgt: 120,
    col: '#14532d',
    shp: 'module',
    description: 'Step-Down Adjustable Voltage Regulator (4V-40V in, 1.25V-35V out)',
    pins: {
      pwr: ['IN+:pwr', 'OUT+:pwr'],
      gnd: ['IN-:gnd', 'OUT-:gnd']
    }
  },

  // ── PASSIVES & DISCRETES ────────────────────────────────────────────────
  {
    id: 'resistor',
    name: 'Resistor',
    category: 'passive',
    iconName: 'Activity',
    wid: 120,
    hgt: 60,
    col: '#334155',
    shp: 'module',
    description: 'Linear 2-Terminal Passive Resistor',
    pins: ['1', '2']
  },
  {
    id: 'led',
    name: 'LED (Light Emitting Diode)',
    category: 'passive',
    iconName: 'Lightbulb',
    wid: 120,
    hgt: 70,
    col: '#334155',
    shp: 'module',
    description: 'Standard 2-Lead Indicator Diode (Anode & Cathode)',
    pins: ['A', 'K']
  },
  {
    id: 'capacitor',
    name: 'Capacitor',
    category: 'passive',
    iconName: 'Maximize2',
    wid: 120,
    hgt: 60,
    col: '#334155',
    shp: 'module',
    description: 'Energy Storage Decoupling Capacitor',
    pins: ['1', '2']
  },
  {
    id: 'potentiometer',
    name: 'Potentiometer 10k',
    category: 'passive',
    iconName: 'Sliders',
    wid: 140,
    hgt: 80,
    col: '#334155',
    shp: 'module',
    description: '3-Terminal Rotary Variable Resistor Divider',
    pins: {
      pwr: ['VCC:pwr'],
      gnd: ['GND:gnd'],
      out: ['SIG']
    }
  },
  {
    id: 'transistor_2n2222',
    name: '2N2222 NPN Transistor',
    category: 'passive',
    iconName: 'GitCommit',
    wid: 130,
    hgt: 90,
    col: '#1e293b',
    shp: 'chip',
    description: 'General Purpose NPN Bipolar Junction Switching Transistor',
    pins: ['B', 'C', 'E']
  }
];

/**
 * Search component catalog by query, category, or interface bus.
 */
export function searchCatalog(query: string, category?: string, iface?: string): CatalogComponent[] {
  const q = query.toLowerCase().trim();
  const cat = category?.toLowerCase().trim();
  const ifc = iface?.toUpperCase().trim();

  return COMPONENT_CATALOG.filter(comp => {
    if (cat && cat !== 'all' && comp.category !== cat) return false;
    if (ifc && comp.interfaces && !comp.interfaces.map(i => i.toUpperCase()).includes(ifc)) return false;
    if (!q) return true;

    const searchable = `${comp.id} ${comp.name} ${comp.description} ${(comp.interfaces || []).join(' ')}`.toLowerCase();
    return searchable.includes(q);
  });
}

/**
 * Instantiate a component template into a CircuitState component entry.
 */
export function createComponentInstance(templateId: string, customName?: string, x = 0, y = 0): any | null {
  const template = COMPONENT_CATALOG.find(c => c.id === templateId || c.name.toLowerCase() === templateId.toLowerCase());
  if (!template) return null;

  return {
    name: customName || template.name.replace(/[^A-Za-z0-9_-]/g, '_'),
    iconName: template.iconName,
    pins: template.pins,
    wid: template.wid,
    hgt: template.hgt,
    col: template.col,
    shp: template.shp,
    x,
    y
  };
}
