/**
 * parser.ts — Compact Circuit IR Normalizer & Layout Pre-processor
 *
 * Transforms ultra-low-token AI representations (~40 tokens) into fully typed,
 * coordinate-resolved SchematicModels ready for SVG rendering and simulation.
 */

import {
  CompactCircuitIR,
  ComponentKind,
  NormalizedComponent,
  NormalizedNet,
  PinDefinition,
  SchematicModel,
} from './types';
import { getComponentMetrics } from './symbols';
import { validateElectricalRules } from './validator';

const COMPONENT_KIND_MAP: Record<string, ComponentKind> = {
  r: 'R',
  res: 'R',
  resistor: 'R',
  c: 'C',
  cap: 'C',
  capacitor: 'C',
  cp: 'CP',
  l: 'L',
  ind: 'L',
  inductor: 'L',
  d: 'D',
  diode: 'D',
  led: 'LED',
  zener: 'ZENER',
  npn: 'NPN',
  pnp: 'PNP',
  nmos: 'NMOS',
  pmos: 'PMOS',
  opamp: 'OPAMP',
  dc: 'DC',
  v: 'DC',
  voltage: 'DC',
  battery: 'DC',
  ac: 'AC',
  current: 'CURRENT',
  gnd: 'GND',
  ground: 'GND',
  vcc: 'VCC',
  pwr: 'VCC',
  power: 'VCC',
  sw: 'SWITCH',
  switch: 'SWITCH',
  pot: 'POT',
  fuse: 'FUSE',
  crystal: 'CRYSTAL',
  ic: 'IC',
  mcu: 'MCU',
  esp32: 'MCU',
  arduino: 'MCU',
  stm32: 'MCU',
  rp2040: 'MCU',
};

/**
 * Normalizes any incoming CIR or legacy JSON spec into a SchematicModel.
 */
export function parseCircuitIR(rawSpec: CompactCircuitIR | any): SchematicModel {
  const title = rawSpec?.title || 'Schematic Diagram';
  const description = rawSpec?.description;

  const rawBlocks = rawSpec?.blocks || rawSpec?.customBlocks || [];
  const blocksMap = new Map<string, any>();
  if (Array.isArray(rawBlocks)) {
    rawBlocks.forEach((b: any) => {
      if (b && b.id) {
        blocksMap.set(String(b.id).toLowerCase(), b);
        if (b.name) blocksMap.set(String(b.name).toLowerCase(), b);
      }
    });
  }

  const componentSource = rawSpec?.c ?? rawSpec?.components ?? rawSpec?.cmps;
  const netSource = rawSpec?.n ?? rawSpec?.nets;
  const rawComps: any[] = Array.isArray(componentSource) ? [...componentSource] : [];
  if (Array.isArray(rawSpec?.external_connectors)) {
    rawSpec.external_connectors.forEach((conn: any) => {
      rawComps.push({
        id: conn.id || 'CONNECTOR',
        name: conn.name || conn.id,
        type: 'BLOCK',
        pins: conn.pins || ['1', '2'],
      });
    });
  }
  const rawNets: any[] = Array.isArray(netSource) ? netSource : [];
  const rawConns: any[] = Array.isArray(rawSpec?.connections) ? rawSpec.connections : [];

  const components: NormalizedComponent[] = [];
  const compMap = new Map<string, NormalizedComponent>();

  // 1. Normalize Components
  rawComps.forEach((item: any, idx: number) => {
    if (!item || typeof item !== 'object') return;
    let id = '';
    let rawType = '';
    let val: any = undefined;
    let opts: any = {};

    if (Array.isArray(item)) {
      // Tuple format: ["R1", "R", 100, options?]
      id = String(item[0] || `C${idx + 1}`);
      rawType = String(item[1] || 'R').toLowerCase();
      if (typeof item[2] === 'object' && item[2] !== null) {
        opts = item[2];
        val = opts.value;
      } else {
        val = item[2];
        if (typeof item[3] === 'object' && item[3] !== null) {
          opts = { ...opts, ...item[3] };
        }
      }
    } else {
      // Object format: { id: "R1", type: "R", value: 100 }
      id = String(item.id || item.name || `C${idx + 1}`);
      rawType = String(item.type || item.kind || 'R').toLowerCase();
      val = item.value ?? item.val;
      opts = item;
    }

    let kind: ComponentKind = 'R';
    let customBlock: any = undefined;

    if (rawType.startsWith('block:') || rawType === 'block' || opts.kind === 'BLOCK' || opts.block) {
      kind = 'BLOCK';
      const blockId = rawType.startsWith('block:') ? rawType.substring(6).trim() : (opts.blockId || opts.block?.id || opts.name || id);
      const foundBlock = blocksMap.get(String(blockId).toLowerCase()) || opts.block;
      if (foundBlock) {
        customBlock = foundBlock;
        opts.block = foundBlock;
        if (!opts.pins && foundBlock.pins) opts.pins = foundBlock.pins;
      }
    } else {
      const cleanType = rawType.replace(/[^a-z0-9]/gi, '');
      kind = COMPONENT_KIND_MAP[cleanType] || (/esp|stm|arduino|rp2040|pico/i.test(cleanType) ? 'MCU' : 'IC');
    }

    // Display type naming
    const displayType = customBlock?.name || opts.displayType || opts.title || (kind === 'MCU' ? rawType.toUpperCase() : kind);

    // Get symbol metrics (pins and bounding size)
    const metrics = getComponentMetrics(kind, opts);

    const comp: NormalizedComponent = {
      id,
      kind,
      displayType,
      value: val,
      unit: opts.unit || (kind === 'R' ? 'Ω' : kind === 'C' ? 'F' : kind === 'DC' ? 'V' : undefined),
      pins: metrics.pins,
      width: metrics.width,
      height: metrics.height,
      rotation: opts.rotation || 0,
      x: opts.x || 0,
      y: opts.y || 0,
      options: opts,
      customBlock,
    };

    components.push(comp);
    compMap.set(id.toLowerCase(), comp);
  });

  // 2. Perform Automatic Manhattan Grid Layout if coordinates are missing
  layoutComponents(components);

  // 3. Normalize Nets & Connections
  const netEndpointsMap = new Map<string, Array<{ componentId: string; pinId: string; absX: number; absY: number }>>();

  const resolveEndpoint = (ep: any): { compId: string; pinId: string } | null => {
    if (!ep) return null;
    if (typeof ep === 'string') {
      const dotIdx = ep.indexOf('.');
      if (dotIdx > 0) {
        return { compId: ep.substring(0, dotIdx).trim(), pinId: ep.substring(dotIdx + 1).trim() };
      }
      return null;
    }
    if (typeof ep === 'object') {
      const compId = ep.comp || ep.component || ep.connector || ep.id;
      const pinId = ep.pin || ep.pinId || ep.name;
      if (compId && pinId) {
        return { compId: String(compId).trim(), pinId: String(pinId).trim() };
      }
    }
    return null;
  };

  // Helper to resolve absolute pin position
  const getPinPos = (compId: string, pinId: string) => {
    const comp = compMap.get(compId.toLowerCase());
    if (!comp) return null;
    const targetLow = pinId.toLowerCase();
    const pin = comp.pins.find(p => {
      const pIdLow = p.id.toLowerCase();
      const pNameLow = p.name.toLowerCase();
      return pIdLow === targetLow ||
             pNameLow === targetLow ||
             pNameLow.startsWith(targetLow + ' ') ||
             pNameLow.includes('(' + targetLow + ')');
    });
    if (!pin) return null;

    // Apply rotation
    let rx = pin.relX;
    let ry = pin.relY;
    if (comp.rotation === 90) {
      const temp = rx;
      rx = -ry;
      ry = temp;
    } else if (comp.rotation === 180) {
      rx = -rx;
      ry = -ry;
    } else if (comp.rotation === 270) {
      const temp = rx;
      rx = ry;
      ry = -temp;
    }

    return {
      componentId: comp.id,
      pinId: pin.id,
      absX: comp.x + rx,
      absY: comp.y + ry,
    };
  };

  // Process compact nets (array of arrays or named map)
  if (Array.isArray(rawNets)) {
    rawNets.forEach((endpoints: unknown, netIdx: number) => {
      if (!Array.isArray(endpoints)) return;
      const netId = `NET_${netIdx + 1}`;
      const list: Array<{ componentId: string; pinId: string; absX: number; absY: number }> = [];

      endpoints.forEach((epInput: any) => {
        const ep = resolveEndpoint(epInput);
        if (ep) {
          const pos = getPinPos(ep.compId, ep.pinId);
          if (pos) list.push(pos);
        }
      });

      if (list.length > 0) {
        netEndpointsMap.set(netId, list);
      }
    });
  } else if (netSource && typeof netSource === 'object') {
    Object.entries(netSource).forEach(([netName, endpoints]: [string, any]) => {
      if (!Array.isArray(endpoints)) return;
      const list: Array<{ componentId: string; pinId: string; absX: number; absY: number }> = [];
      endpoints.forEach((epInput: any) => {
        const ep = resolveEndpoint(epInput);
        if (ep) {
          const pos = getPinPos(ep.compId, ep.pinId);
          if (pos) list.push(pos);
        }
      });
      if (list.length > 0) {
        netEndpointsMap.set(netName, list);
      }
    });
  }

  // Auto-connect matching 'net' declarations on pins (e.g. net: "VDD_3V3", net: "GND", net: "STATUS_LED")
  const declaredNetMap = new Map<string, Array<{ componentId: string; pinId: string; absX: number; absY: number }>>();
  components.forEach((c) => {
    const pinOpts = c.options?.pins;
    if (pinOpts && typeof pinOpts === 'object' && !Array.isArray(pinOpts)) {
      Object.entries(pinOpts).forEach(([pId, pData]: [string, any]) => {
        if (pData && typeof pData === 'object' && pData.net) {
          const pos = getPinPos(c.id, pId);
          if (pos) {
            const list = declaredNetMap.get(pData.net) || [];
            list.push(pos);
            declaredNetMap.set(pData.net, list);
          }
        }
      });
    }
  });
  declaredNetMap.forEach((eps, netName) => {
    if (eps.length >= 2) {
      const existing = netEndpointsMap.get(netName) || [];
      existing.push(...eps);
      netEndpointsMap.set(netName, existing);
    }
  });

  // Auto-connect matching bus signals on pins across components if no explicit nets exist
  if (netEndpointsMap.size === 0) {
    const signalMap = new Map<string, Array<{ componentId: string; pinId: string; absX: number; absY: number }>>();
    components.forEach((c) => {
      const pinOpts = c.options?.pins;
      if (pinOpts && typeof pinOpts === 'object') {
        Object.entries(pinOpts).forEach(([pId, pData]: [string, any]) => {
          if (pData && typeof pData === 'object' && pData.signal) {
            const sigKey = pData.bus ? `${pData.bus}.${pData.signal}` : pData.signal;
            const pos = getPinPos(c.id, pId);
            if (pos) {
              const existing = signalMap.get(sigKey) || [];
              existing.push(pos);
              signalMap.set(sigKey, existing);
            }
          }
        });
      }
    });
    signalMap.forEach((eps, sig) => {
      if (eps.length >= 2) {
        netEndpointsMap.set(sig, eps);
      }
    });
  }

  // Process pairwise connections: [{ from: "V1.0", to: "R1.0" }] or [{ from: { comp: "MCU1", pin: "GPIO8" }, to: { comp: "U1", pin: "SDA" } }]
  rawConns.forEach((conn: any, connIdx: number) => {
    const fromEp = resolveEndpoint(conn?.from);
    const toEp = resolveEndpoint(conn?.to);
    if (fromEp && toEp) {
      const p1 = getPinPos(fromEp.compId, fromEp.pinId);
      const p2 = getPinPos(toEp.compId, toEp.pinId);
      if (p1 && p2) {
        const netId = conn.label || conn.bus || `NET_C_${connIdx + 1}`;
        const existing = netEndpointsMap.get(netId) || [];
        existing.push(p1, p2);
        netEndpointsMap.set(netId, existing);
      }
    }
  });

  // 4. Build Normalized Nets
  const nets: NormalizedNet[] = [];
  netEndpointsMap.forEach((eps, netId) => {
    // Deduplicate endpoints in net
    const seen = new Set<string>();
    const uniqueEps = eps.filter(ep => {
      const key = `${ep.componentId}.${ep.pinId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const isGround = uniqueEps.some(ep => {
      const comp = compMap.get(ep.componentId.toLowerCase());
      return comp?.kind === 'GND' || /gnd|ground/i.test(ep.pinId);
    });

    const isPower = uniqueEps.some(ep => {
      const comp = compMap.get(ep.componentId.toLowerCase());
      return comp?.kind === 'VCC' || /vcc|3v3|5v|vin/i.test(ep.pinId);
    });

    nets.push({
      id: netId,
      endpoints: uniqueEps,
      isGround,
      isPower,
      color: isGround ? '#10B981' : isPower ? '#38BDF8' : '#CBD5E1',
    });
  });

  // 5. Compute Overall Bounding Box
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  components.forEach(c => {
    const halfW = c.width / 2 + 30;
    const halfH = c.height / 2 + 30;
    minX = Math.min(minX, c.x - halfW);
    maxX = Math.max(maxX, c.x + halfW);
    minY = Math.min(minY, c.y - halfH);
    maxY = Math.max(maxY, c.y + halfH);
  });

  if (minX === Infinity) {
    minX = 0;
    maxX = 400;
    minY = 0;
    maxY = 300;
  }

  const bounds = {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(200, maxX - minX + 40),
    height: Math.max(150, maxY - minY + 40),
  };

  // 6. Run Electrical Rule Checking (ERC)
  const erc = validateElectricalRules(components, nets, rawSpec);

  return {
    title,
    description,
    components,
    nets,
    wires: [],      // Computed in router.ts
    junctions: [],  // Computed in router.ts
    bounds,
    erc,
    customBlocks: Array.from(new Set(blocksMap.values())),
  };
}

/**
 * Arranges components in an intuitive left-to-right, top-to-bottom schematic flow.
 */
function layoutComponents(components: NormalizedComponent[]) {
  const needsLayout = components.some(c => c.x === 0 && c.y === 0);
  if (!needsLayout) return;

  const GRID_X = 150;
  const START_X = 100;
  const START_Y = 80;

  // Group: Power sources (left), ICs/Processors (center), Passives/Actuators (right), Ground (bottom)
  const sources = components.filter(c => c.kind === 'DC' || c.kind === 'AC' || c.kind === 'VCC');
  const ics = components.filter(c => c.kind === 'IC' || c.kind === 'MCU' || c.kind === 'OPAMP' || c.kind === 'BLOCK');
  const passives = components.filter(c => ['R', 'C', 'CP', 'L', 'D', 'LED', 'ZENER', 'SWITCH', 'POT'].includes(c.kind));
  const semiconductors = components.filter(c => ['NPN', 'PNP', 'NMOS', 'PMOS'].includes(c.kind));
  const grounds = components.filter(c => c.kind === 'GND');

  let curX = START_X;

  // Place Sources on Column 1
  if (sources.length > 0) {
    let sourceY = START_Y;
    sources.forEach((c) => {
      c.x = curX + c.width / 2;
      c.y = sourceY + c.height / 2;
      sourceY += c.height + 40;
    });
    curX += 120;
  }

  // Place ICs in Center with cumulative spacing so they NEVER overlap
  if (ics.length > 0) {
    let icY = START_Y;
    const maxIcWidth = Math.max(...ics.map(c => c.width), 160);
    ics.forEach((c) => {
      c.x = curX + maxIcWidth / 2;
      c.y = icY + c.height / 2;
      icY += c.height + 48; // 48px clear vertical gap between IC blocks
    });
    curX += maxIcWidth + 120; // 120px wiring channel between ICs and passives
  }

  // Place Passives and Semiconductors with generous spacing
  const rest = [...passives, ...semiconductors];
  if (rest.length > 0) {
    const itemsPerRow = Math.max(2, Math.min(3, Math.ceil(Math.sqrt(rest.length))));
    rest.forEach((c, idx) => {
      const col = idx % itemsPerRow;
      const row = Math.floor(idx / itemsPerRow);
      c.x = curX + col * GRID_X + c.width / 2;
      c.y = START_Y + row * 100 + c.height / 2; // 100px vertical gap prevents label collision
    });
  }

  // Place Grounds at Bottom
  const bottomY = Math.max(...components.map(c => c.y + c.height / 2), START_Y) + 60;
  grounds.forEach((c, idx) => {
    c.x = START_X + idx * (GRID_X * 1.5);
    c.y = bottomY;
  });
}
