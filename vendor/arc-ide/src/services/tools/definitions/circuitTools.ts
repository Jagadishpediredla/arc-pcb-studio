/**
 * circuitTools.ts
 *
 * High-Level Agent Circuit System Tools for Arc IDE.
 * Allows AI to search components, query/validate circuit JSON,
 * make surgical edits (add/remove components, wire pins), and auto-synthesize
 * clean, fully connected electronic circuits with orthogonal Manhattan layout.
 */

import { ToolCategory } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { localADK } from '../../local_adk';
import { COMPONENT_CATALOG, searchCatalog, createComponentInstance } from '../../circuit/componentCatalog';

interface ComponentState {
  name: string;
  iconName?: string;
  pins: string[] | Record<string, string[]>;
  wid?: number;
  hgt?: number;
  col?: string;
  shp?: 'rectangle' | 'chip' | 'module' | string;
  x?: number;
  y?: number;
}

interface CircuitState {
  _legend?: string;
  cmps: ComponentState[];
  nets: string[][];
  viewport?: { x: number; y: number; zoom: number };
}

// ── Helpers ────────────────────────────────────────────────────────────────
function ok(data: unknown): ToolResult {
  return { content: JSON.stringify(data, null, 2) };
}

function err(msg: string): ToolResult {
  return { content: JSON.stringify({ error: msg }), isError: true };
}

async function readCircuitFile(filePath: string): Promise<CircuitState> {
  const content = await localADK.readFile(filePath);
  if (!content) throw new Error(`Circuit file not found or empty: ${filePath}`);
  const parsed = JSON.parse(content);
  if (!parsed || !Array.isArray(parsed.cmps) || !Array.isArray(parsed.nets)) {
    throw new Error(`Invalid circuit JSON format in ${filePath}. Must contain 'cmps' and 'nets' arrays.`);
  }
  return parsed as CircuitState;
}

async function writeCircuitFile(filePath: string, circuit: CircuitState): Promise<void> {
  await localADK.saveFile(filePath, JSON.stringify(circuit, null, 2));
}

function getRawPinList(pins: string[] | Record<string, string[]>): string[] {
  if (Array.isArray(pins)) {
    return pins.map(p => p.split(':')[0].trim());
  }
  if (typeof pins === 'object' && pins !== null) {
    return Object.values(pins).flat().map(p => String(p).split(':')[0].trim());
  }
  return [];
}

// ═══════════════════════════════════════════════════════════════════════════
// TOOL 1: circuit_search
// ═══════════════════════════════════════════════════════════════════════════
export class CircuitSearchTool implements ICopilotTool {
  readonly toolName = 'circuit_search' as any;
  readonly category = ToolCategory.Circuit;
  readonly description = `Search the electronic component catalog for microcontrollers, sensors, displays, drivers, power modules, and passives. Returns pinouts and visual properties ready for circuit assembly.

query:      Keyword to search (e.g. "esp32", "bme280", "oled", "resistor", "motor")
category:   mcu | sensor | display | driver | power | passive | ic | all (default: all)
interface:  I2C | SPI | UART | PWM | ADC | GPIO (optional bus filter)`;

  readonly inputSchema: JSONSchema = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search keywords (e.g. "esp32", "temp sensor", "i2c display")' },
      category: { type: 'string', description: 'Filter by category: mcu, sensor, display, driver, power, passive, ic, all' },
      interface: { type: 'string', description: 'Filter by interface bus: I2C, SPI, UART, PWM, ADC' },
    },
  };

  async invoke(input: any): Promise<ToolResult> {
    const { query = '', category = 'all', interface: iface } = input || {};
    const results = searchCatalog(query, category, iface);
    return ok({
      count: results.length,
      results: results.map(r => ({
        id: r.id,
        name: r.name,
        category: r.category,
        interfaces: r.interfaces || [],
        description: r.description,
        dimensions: { width: r.wid, height: r.hgt },
        pins: r.pins,
      })),
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// TOOL 2: circuit_query
// ═══════════════════════════════════════════════════════════════════════════
export class CircuitQueryTool implements ICopilotTool {
  readonly toolName = 'circuit_query' as any;
  readonly category = ToolCategory.Circuit;
  readonly description = `Query, inspect, and validate an existing circuit JSON file (.circuit.json).

path:  Absolute or relative path to the circuit JSON file
what:  summary | components | component | nets | validate
ref:   Specific component name when what="component"`;

  readonly inputSchema: JSONSchema = {
    type: 'object',
    required: ['path', 'what'],
    properties: {
      path: { type: 'string', description: 'Path to circuit JSON file (e.g. "project.circuit.json")' },
      what: { type: 'string', enum: ['summary', 'components', 'component', 'nets', 'validate'], description: 'Query type' },
      ref: { type: 'string', description: 'Component name when querying a specific component' },
    },
  };

  async invoke(input: any): Promise<ToolResult> {
    const { path, what, ref } = input || {};
    if (!path || !what) return err('path and what are required');

    let circuit: CircuitState;
    try {
      circuit = await readCircuitFile(path);
    } catch (e: any) {
      return err(e.message);
    }

    const { cmps = [], nets = [] } = circuit;

    switch (what) {
      case 'summary': {
        const totalPins = cmps.reduce((acc, c) => acc + getRawPinList(c.pins).length, 0);
        return ok({
          path,
          total_components: cmps.length,
          total_nets: nets.length,
          total_pins: totalPins,
          components: cmps.map(c => c.name),
        });
      }

      case 'components': {
        return ok(
          cmps.map(c => {
            const pinList = getRawPinList(c.pins);
            const connectedNets = nets.filter(n => n.some(p => p.startsWith(`${c.name}.`)));
            return {
              name: c.name,
              shape: c.shp || 'module',
              position: { x: c.x ?? 0, y: c.y ?? 0 },
              dimensions: { width: c.wid, height: c.hgt },
              pin_count: pinList.length,
              pins: pinList,
              connected_net_count: connectedNets.length,
            };
          })
        );
      }

      case 'component': {
        if (!ref) return err('ref (component name) is required for what="component"');
        const comp = cmps.find(c => c.name.toLowerCase() === ref.toLowerCase());
        if (!comp) return err(`Component '${ref}' not found in circuit`);

        const pinConnections: Record<string, string[]> = {};
        const allPins = getRawPinList(comp.pins);
        allPins.forEach(p => {
          const fqn = `${comp.name}.${p}`;
          const matchingNets = nets.filter(n => n.includes(fqn));
          pinConnections[p] = matchingNets.flat().filter(other => other !== fqn);
        });

        return ok({
          name: comp.name,
          iconName: comp.iconName,
          shape: comp.shp,
          color: comp.col,
          position: { x: comp.x ?? 0, y: comp.y ?? 0 },
          pins: comp.pins,
          pin_connections: pinConnections,
        });
      }

      case 'nets': {
        return ok({
          count: nets.length,
          nets: nets.map((net, idx) => ({
            id: `net_${idx}`,
            pins: net,
            is_power_or_ground: net.some(p => /vcc|vdd|5v|3v3|gnd/i.test(p)),
          })),
        });
      }

      case 'validate': {
        const errors: string[] = [];
        const warnings: string[] = [];
        const compPins = new Map<string, Set<string>>();

        cmps.forEach(comp => {
          if (!comp.name) errors.push('A component is missing a name.');
          const pins = new Set(getRawPinList(comp.pins));
          if (pins.size === 0) warnings.push(`Component '${comp.name}' has no defined pins.`);
          compPins.set(comp.name, pins);
        });

        const usedPins = new Set<string>();
        nets.forEach((net, idx) => {
          if (!Array.isArray(net) || net.length < 2) {
            warnings.push(`Net index ${idx} has fewer than 2 connections (floating wire).`);
          }
          net.forEach(conn => {
            usedPins.add(conn);
            const [cName, pName] = conn.split('.');
            if (!cName || !pName) {
              errors.push(`Malformed connection format '${conn}' in net ${idx}. Must be 'Component.Pin'.`);
            } else if (!compPins.has(cName)) {
              errors.push(`Net ${idx} references nonexistent component '${cName}'.`);
            } else if (!compPins.get(cName)!.has(pName)) {
              errors.push(`Net ${idx} references nonexistent pin '${pName}' on '${cName}'.`);
            }
          });
        });

        compPins.forEach((pins, cName) => {
          pins.forEach(p => {
            const fqn = `${cName}.${p}`;
            if (!usedPins.has(fqn)) {
              warnings.push(`Unconnected pin: ${fqn}`);
            }
          });
        });

        return ok({
          valid: errors.length === 0,
          errors,
          warnings,
          summary: `${errors.length} errors, ${warnings.length} warnings`,
        });
      }

      default:
        return err(`Unknown query what="${what}"`);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// TOOL 3: circuit_edit
// ═══════════════════════════════════════════════════════════════════════════
export class CircuitEditTool implements ICopilotTool {
  readonly toolName = 'circuit_edit' as any;
  readonly category = ToolCategory.Circuit;
  readonly description = `Perform surgical modifications on a circuit JSON file (.circuit.json).

path:   Path to the circuit JSON file
op:     add_component | remove_component | move_component | connect_pins | disconnect_pins | auto_layout
params: Operation parameters:
  - add_component: { template_id?: string, name: string, x?: number, y?: number, pins?: any, iconName?: string, shp?: string }
  - remove_component: { name: string }
  - move_component: { name: string, x: number, y: number }
  - connect_pins: { pin1: string, pin2: string } (e.g. pin1="ESP32.GPIO21/SDA", pin2="OLED.SDA")
  - disconnect_pins: { pin1: string, pin2: string }
  - auto_layout: { spacing?: number } (arranges components into a clean, spacious orthogonal layout)`;

  readonly inputSchema: JSONSchema = {
    type: 'object',
    required: ['path', 'op', 'params'],
    properties: {
      path: { type: 'string', description: 'Path to circuit JSON file' },
      op: {
        type: 'string',
        enum: ['add_component', 'remove_component', 'move_component', 'connect_pins', 'disconnect_pins', 'auto_layout'],
        description: 'Edit operation',
      },
      params: { type: 'object', description: 'Parameters for the operation' },
    },
  };

  async invoke(input: any): Promise<ToolResult> {
    const { path, op, params = {} } = input || {};
    if (!path || !op) return err('path and op are required');

    let circuit: CircuitState;
    try {
      circuit = await readCircuitFile(path);
    } catch (e: any) {
      // If file doesn't exist and op is add_component, initialize an empty circuit
      if (op === 'add_component') {
        circuit = { cmps: [], nets: [] };
      } else {
        return err(e.message);
      }
    }

    let message = '';

    switch (op) {
      case 'add_component': {
        const { template_id, name, x, y, pins, iconName, shp, wid, hgt, col } = params;
        if (!name) return err('add_component requires "name"');

        // Check if component name already exists
        if (circuit.cmps.some(c => c.name.toLowerCase() === name.toLowerCase())) {
          return err(`Component with name '${name}' already exists in this circuit.`);
        }

        let newComp: ComponentState;
        if (template_id) {
          const templated = createComponentInstance(template_id, name, x ?? 0, y ?? 0);
          if (!templated) return err(`Template '${template_id}' not found in component catalog.`);
          newComp = templated;
        } else {
          if (!pins) return err('Custom component requires "pins" definition.');
          newComp = {
            name,
            iconName: iconName || 'Cpu',
            pins,
            wid: wid || 160,
            hgt: hgt || 120,
            col: col || '#1e293b',
            shp: shp || 'module',
            x: x ?? 0,
            y: y ?? 0,
          };
        }

        // Automatic non-overlapping placement if x/y are 0 and other components exist
        if ((newComp.x === 0 && newComp.y === 0) && circuit.cmps.length > 0) {
          const maxX = Math.max(...circuit.cmps.map(c => (c.x ?? 0) + (c.wid ?? 160)));
          newComp.x = maxX + 100;
          newComp.y = 100;
        }

        circuit.cmps.push(newComp);
        message = `Added component '${name}' at position [${newComp.x}, ${newComp.y}].`;
        break;
      }

      case 'remove_component': {
        const { name } = params;
        if (!name) return err('remove_component requires "name"');

        const initialCount = circuit.cmps.length;
        circuit.cmps = circuit.cmps.filter(c => c.name.toLowerCase() !== name.toLowerCase());
        if (circuit.cmps.length === initialCount) {
          return err(`Component '${name}' not found.`);
        }

        // Clean up attached nets
        circuit.nets = circuit.nets
          .map(net => net.filter(conn => !conn.toLowerCase().startsWith(`${name.toLowerCase()}.`)))
          .filter(net => net.length >= 2);

        message = `Removed component '${name}' and cleaned up all connected wires.`;
        break;
      }

      case 'move_component': {
        const { name, x, y } = params;
        if (!name || x === undefined || y === undefined) {
          return err('move_component requires "name", "x", and "y"');
        }

        const comp = circuit.cmps.find(c => c.name.toLowerCase() === name.toLowerCase());
        if (!comp) return err(`Component '${name}' not found.`);

        comp.x = Math.round(x / 10) * 10;
        comp.y = Math.round(y / 10) * 10;
        message = `Moved component '${name}' to [${comp.x}, ${comp.y}].`;
        break;
      }

      case 'connect_pins': {
        const { pin1, pin2, net } = params;
        const pinsToConnect = net ? net : [pin1, pin2];
        if (!Array.isArray(pinsToConnect) || pinsToConnect.length < 2 || !pinsToConnect[0] || !pinsToConnect[1]) {
          return err('connect_pins requires two valid pin identifiers (e.g. pin1="ESP32.GPIO21", pin2="OLED.SDA")');
        }

        // Verify that the components exist
        for (const p of pinsToConnect) {
          const [cName] = p.split('.');
          if (!circuit.cmps.some(c => c.name.toLowerCase() === cName.toLowerCase())) {
            return err(`Cannot connect: component '${cName}' does not exist in circuit.`);
          }
        }

        // Merge or add to existing nets
        let existingNetIndex = -1;
        for (let i = 0; i < circuit.nets.length; i++) {
          if (pinsToConnect.some(p => circuit.nets[i].includes(p))) {
            existingNetIndex = i;
            break;
          }
        }

        if (existingNetIndex >= 0) {
          circuit.nets[existingNetIndex] = Array.from(new Set([...circuit.nets[existingNetIndex], ...pinsToConnect]));
          message = `Connected pins to existing net: [${circuit.nets[existingNetIndex].join(', ')}].`;
        } else {
          circuit.nets.push(Array.from(new Set(pinsToConnect)));
          message = `Created new net connection: ${pinsToConnect[0]} ↔ ${pinsToConnect[1]}.`;
        }
        break;
      }

      case 'disconnect_pins': {
        const { pin1, pin2 } = params;
        if (!pin1 || !pin2) return err('disconnect_pins requires "pin1" and "pin2"');

        let disconnected = false;
        circuit.nets = circuit.nets
          .map(net => {
            if (net.includes(pin1) && net.includes(pin2)) {
              disconnected = true;
              return net.filter(p => p !== pin2);
            }
            return net;
          })
          .filter(net => net.length >= 2);

        if (!disconnected) return err(`No active connection found between ${pin1} and ${pin2}.`);
        message = `Disconnected wire between ${pin1} and ${pin2}.`;
        break;
      }

      case 'auto_layout': {
        const spacing = params.spacing || 140;
        // Group components by functional category
        const powerComps: ComponentState[] = [];
        const sensorComps: ComponentState[] = [];
        const mcuComps: ComponentState[] = [];
        const displayComps: ComponentState[] = [];

        circuit.cmps.forEach(c => {
          const name = c.name.toLowerCase();
          if (/(power|battery|charger|buck|vreg|5v|12v)/.test(name)) powerComps.push(c);
          else if (/(sensor|temp|humidity|bme|mpu|dht|sonar|ldr|switch)/.test(name)) sensorComps.push(c);
          else if (/(esp|arduino|pico|mcu|stm32|nano|uno)/.test(name)) mcuComps.push(c);
          else displayComps.push(c);
        });

        // Column 1: Power & Sources
        let currentY = 80;
        powerComps.forEach(c => {
          c.x = 80;
          c.y = currentY;
          currentY += (c.hgt || 120) + spacing;
        });

        // Column 2: Sensors & Inputs
        currentY = 80;
        sensorComps.forEach(c => {
          c.x = 340;
          c.y = currentY;
          currentY += (c.hgt || 120) + spacing;
        });

        // Column 3: Central Controllers (MCU)
        currentY = 80;
        mcuComps.forEach(c => {
          c.x = 600;
          c.y = currentY;
          currentY += (c.hgt || 240) + spacing;
        });

        // Column 4: Outputs & Displays & Actuators
        currentY = 80;
        displayComps.forEach(c => {
          c.x = 920;
          c.y = currentY;
          currentY += (c.hgt || 120) + spacing;
        });

        message = `Applied orthogonal grid auto-layout across ${circuit.cmps.length} components.`;
        break;
      }

      default:
        return err(`Unknown edit op: "${op}"`);
    }

    await writeCircuitFile(path, circuit);
    return ok({ op, message, path, summary: { components: circuit.cmps.length, nets: circuit.nets.length } });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// TOOL 4: circuit_generate
// ═══════════════════════════════════════════════════════════════════════════
export class CircuitGenerateTool implements ICopilotTool {
  readonly toolName = 'circuit_generate' as any;
  readonly category = ToolCategory.Circuit;
  readonly description = `Synthesize a complete electronic circuit JSON file from natural language or structured components. Automatically resolves templates, pins, buses (I2C, SPI, UART, Power), and positions components with orthogonal grid spacing.

path:        Destination path (e.g. "weather_station.circuit.json")
description: Natural language prompt or circuit description (e.g. "ESP32 with BME280 sensor and SSD1306 OLED display")
components:  Optional explicit list of components: [{ template_id: "esp32_wroom_32", name: "ESP32" }, ...]
connections: Optional explicit pin connections: [["ESP32.GPIO21/SDA", "OLED.SDA"], ...]`;

  readonly inputSchema: JSONSchema = {
    type: 'object',
    required: ['path'],
    properties: {
      path: { type: 'string', description: 'Destination path for the circuit JSON file' },
      description: { type: 'string', description: 'Natural language circuit prompt' },
      components: {
        type: 'array',
        description: 'Array of component templates and custom names',
        items: {
          type: 'object',
          description: 'Component spec',
          properties: {
            template_id: { type: 'string', description: 'Template ID from catalog (e.g. esp32_wroom_32)' },
            name: { type: 'string', description: 'Instance name (e.g. ESP32_1)' },
          },
        },
      },
      connections: {
        type: 'array',
        description: 'Array of net connections (e.g. [["ESP32.GPIO4", "LED.A"]])',
        items: {
          type: 'array',
          description: 'List of connected pin strings',
          items: { type: 'string', description: 'Pin identifier in Component.Pin format' },
        },
      },
    },
  };

  async invoke(input: any): Promise<ToolResult> {
    const { path, description = '', components = [], connections = [] } = input || {};
    if (!path) return err('path is required');

    const circuit: CircuitState = {
      _legend: description || 'Generated Circuit Diagram',
      cmps: [],
      nets: [],
      viewport: { x: 0, y: 0, zoom: 0.9 },
    };

    // 1. If explicit components are provided, instantiate them
    if (Array.isArray(components) && components.length > 0) {
      components.forEach((cSpec: any) => {
        const comp = createComponentInstance(cSpec.template_id, cSpec.name);
        if (comp) circuit.cmps.push(comp);
      });
    } else if (description) {
      // 2. Natural language parsing: detect common keywords and instantiate
      const descLower = description.toLowerCase();

      // MCU Detection
      if (descLower.includes('esp32-s3')) {
        const m = createComponentInstance('esp32_s3_devkit', 'ESP32_S3');
        if (m) circuit.cmps.push(m);
      } else if (descLower.includes('esp32') || descLower.includes('esp-wroom')) {
        const m = createComponentInstance('esp32_wroom_32', 'ESP32');
        if (m) circuit.cmps.push(m);
      } else if (descLower.includes('nano')) {
        const m = createComponentInstance('arduino_nano', 'Arduino_Nano');
        if (m) circuit.cmps.push(m);
      } else if (descLower.includes('arduino') || descLower.includes('uno')) {
        const m = createComponentInstance('arduino_uno', 'Arduino_Uno');
        if (m) circuit.cmps.push(m);
      } else if (descLower.includes('pico') || descLower.includes('rp2040')) {
        const m = createComponentInstance('raspberry_pi_pico', 'Pico');
        if (m) circuit.cmps.push(m);
      }

      // Sensor Detection
      if (descLower.includes('mpu6050') || descLower.includes('gyro') || descLower.includes('accelerometer')) {
        const s = createComponentInstance('mpu6050', 'MPU6050');
        if (s) circuit.cmps.push(s);
      }
      if (descLower.includes('bme280') || descLower.includes('bmp280') || descLower.includes('barometer')) {
        const s = createComponentInstance('bme280', 'BME280');
        if (s) circuit.cmps.push(s);
      }
      if (descLower.includes('dht22') || descLower.includes('dht11') || descLower.includes('humidity')) {
        const s = createComponentInstance('dht22', 'DHT22');
        if (s) circuit.cmps.push(s);
      }
      if (descLower.includes('sonar') || descLower.includes('ultrasonic') || descLower.includes('hc-sr04')) {
        const s = createComponentInstance('hc_sr04', 'HC_SR04');
        if (s) circuit.cmps.push(s);
      }
      if (descLower.includes('ldr') || descLower.includes('light sensor')) {
        const s = createComponentInstance('ldr_sensor', 'LDR');
        if (s) circuit.cmps.push(s);
      }

      // Display Detection
      if (descLower.includes('oled') || descLower.includes('ssd1306')) {
        const d = createComponentInstance('oled_ssd1306', 'OLED_Display');
        if (d) circuit.cmps.push(d);
      } else if (descLower.includes('lcd') || descLower.includes('1602')) {
        const d = createComponentInstance('lcd1602_i2c', 'LCD1602');
        if (d) circuit.cmps.push(d);
      }

      // Actuators & Drivers
      if (descLower.includes('l298n') || descLower.includes('motor driver')) {
        const m = createComponentInstance('l298n_motor_driver', 'L298N_Driver');
        if (m) circuit.cmps.push(m);
      }
      if (descLower.includes('relay')) {
        const r = createComponentInstance('relay_5v', 'Relay_1');
        if (r) circuit.cmps.push(r);
      }
      if (descLower.includes('servo') || descLower.includes('sg90')) {
        const s = createComponentInstance('sg90_servo', 'Servo_1');
        if (s) circuit.cmps.push(s);
      }

      // Passives
      if (descLower.includes('led')) {
        const l = createComponentInstance('led', 'LED_1');
        if (l) circuit.cmps.push(l);
      }
      if (descLower.includes('resistor')) {
        const r = createComponentInstance('resistor', 'R1');
        if (r) circuit.cmps.push(r);
      }
    }

    // Fallback if no components detected
    if (circuit.cmps.length === 0) {
      const esp = createComponentInstance('esp32_wroom_32', 'ESP32');
      const oled = createComponentInstance('oled_ssd1306', 'OLED_Display');
      if (esp) circuit.cmps.push(esp);
      if (oled) circuit.cmps.push(oled);
    }

    // 3. Auto-Wire Common Buses (I2C, Power)
    const mcu = circuit.cmps.find(c => /(esp|arduino|pico|mcu|nano|uno)/i.test(c.name));
    if (mcu) {
      // Find I2C pins on MCU
      const mcuPins = getRawPinList(mcu.pins);
      const sdaPin = mcuPins.find(p => /sda/i.test(p)) || 'GPIO21/SDA';
      const sclPin = mcuPins.find(p => /scl/i.test(p)) || 'GPIO22/SCL';
      const pwrPin = mcuPins.find(p => /3v3|5v/i.test(p)) || '3V3:pwr';
      const gndPin = mcuPins.find(p => /gnd/i.test(p)) || 'GND:gnd';

      circuit.cmps.forEach(target => {
        if (target.name === mcu.name) return;
        const targetPins = getRawPinList(target.pins);

        // Auto-wire I2C
        if (targetPins.some(p => /sda/i.test(p)) && targetPins.some(p => /scl/i.test(p))) {
          const tSda = targetPins.find(p => /sda/i.test(p))!;
          const tScl = targetPins.find(p => /scl/i.test(p))!;
          circuit.nets.push([`${mcu.name}.${sdaPin}`, `${target.name}.${tSda}`]);
          circuit.nets.push([`${mcu.name}.${sclPin}`, `${target.name}.${tScl}`]);
        }

        // Auto-wire Power & Ground
        const targetPwr = targetPins.find(p => /vcc|5v|3v3|\+/i.test(p));
        const targetGnd = targetPins.find(p => /gnd|-/i.test(p));
        if (targetPwr) {
          circuit.nets.push([`${mcu.name}.${pwrPin}`, `${target.name}.${targetPwr}`]);
        }
        if (targetGnd) {
          circuit.nets.push([`${mcu.name}.${gndPin}`, `${target.name}.${targetGnd}`]);
        }
      });
    }

    // 4. Merge user-provided explicit connections if any
    if (Array.isArray(connections) && connections.length > 0) {
      connections.forEach((conn: string[]) => {
        if (Array.isArray(conn) && conn.length >= 2) {
          circuit.nets.push(conn);
        }
      });
    }

    // 5. Apply Orthogonal Layout Placement
    let currentX = 80;
    circuit.cmps.forEach((c, idx) => {
      c.x = currentX;
      c.y = 100 + (idx % 2) * 80; // Gentle stagger
      currentX += (c.wid || 160) + 160;
    });

    await writeCircuitFile(path, circuit);
    return ok({
      file: path,
      message: `Successfully synthesized circuit with ${circuit.cmps.length} components and ${circuit.nets.length} nets.`,
      components: circuit.cmps.map(c => c.name),
      net_count: circuit.nets.length,
    });
  }
}

// ── Register all tools in the singleton ToolRegistry ──────────────────────
ToolRegistry.registerTool(new CircuitSearchTool());
ToolRegistry.registerTool(new CircuitQueryTool());
ToolRegistry.registerTool(new CircuitEditTool());
ToolRegistry.registerTool(new CircuitGenerateTool());
