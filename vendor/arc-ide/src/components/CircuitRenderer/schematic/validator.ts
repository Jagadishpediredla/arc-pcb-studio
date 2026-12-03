/**
 * validator.ts — Electrical Rule Checker (ERC) & Schema Validation Engine
 *
 * Runs deterministic schema validation and electrical rule checks:
 * - Duplicate component IDs & malformed endpoints
 * - Unresolved pin references (e.g. U1.INVALID_PIN)
 * - Direct power-to-ground shorts & bypassed components
 * - Floating inputs, unconnected passives & missing Ground references
 * - Missing current-limiting resistors on LEDs
 * - Custom block pin and subcircuit integrity
 */

import { ErcIssue, ErcReport, NormalizedComponent, NormalizedNet } from './types';

export function validateElectricalRules(
  components: NormalizedComponent[],
  nets: NormalizedNet[],
  rawSpec?: any
): ErcReport {
  const issues: ErcIssue[] = [];

  // 0. Schema Validation Checks
  if (rawSpec) {
    // A. Duplicate Component IDs
    const seenIds = new Set<string>();
    const componentSource = rawSpec?.c ?? rawSpec?.components ?? rawSpec?.cmps;
    const rawComps = Array.isArray(componentSource) ? componentSource : [];
    if (componentSource !== undefined && !Array.isArray(componentSource)) {
      issues.push({ severity: 'error', code: 'SCHEMA_INVALID_COMPONENTS', message: 'Components must be an array.' });
    }
    rawComps.forEach((item: any, idx: number) => {
      const id = String(Array.isArray(item) ? item[0] : item?.id || item?.name || `C${idx + 1}`).toLowerCase();
      if (seenIds.has(id)) {
        issues.push({
          severity: 'error',
          code: 'SCHEMA_DUPLICATE_ID',
          message: `Duplicate component ID detected: "${id}". Each component must have a unique identifier.`,
          componentId: id,
        });
      }
      seenIds.add(id);
    });

    // B. Unresolved or Malformed Pin Endpoints
    const compMap = new Map<string, NormalizedComponent>();
    components.forEach(c => compMap.set(c.id.toLowerCase(), c));

    const parseEp = (ep: unknown): { compId: string; pinId: string } | null => {
      if (!ep) return null;
      if (typeof ep === 'string') {
        const dotIdx = ep.indexOf('.');
        if (dotIdx > 0) {
          return { compId: ep.substring(0, dotIdx).trim(), pinId: ep.substring(dotIdx + 1).trim() };
        }
        return null;
      }
      if (typeof ep === 'object' && ep !== null) {
        const o = ep as any;
        const compId = o.comp || o.component || o.connector || o.id;
        const pinId = o.pin || o.pinId || o.name;
        if (compId && pinId) {
          return { compId: String(compId).trim(), pinId: String(pinId).trim() };
        }
      }
      return null;
    };

    const validateEndpoint = (epInput: unknown) => {
      const parsed = parseEp(epInput);
      if (!parsed) {
        issues.push({
          severity: 'error',
          code: 'SCHEMA_MALFORMED_ENDPOINT',
          message: `Endpoint ${JSON.stringify(epInput)} is malformed. Expected format: "<componentId>.<pinId>" or { comp: "...", pin: "..." }.`,
        });
        return;
      }

      const { compId, pinId } = parsed;
      const comp = compMap.get(compId.toLowerCase());

      if (!comp) {
        issues.push({
          severity: 'error',
          code: 'SCHEMA_UNKNOWN_COMPONENT',
          message: `Net endpoint refers to non-existent component "${compId}". Defined components: [${components.map(c => c.id).join(', ')}].`,
          componentId: compId,
        });
      } else {
        const pinExists = comp.pins.some(p =>
          p.id.toLowerCase() === pinId.toLowerCase() ||
          p.name.toLowerCase() === pinId.toLowerCase() ||
          p.name.toLowerCase().startsWith(pinId.toLowerCase() + ' ')
        );
        if (!pinExists) {
          issues.push({
            severity: 'error',
            code: 'SCHEMA_UNKNOWN_PIN',
            message: `Component "${comp.id}" does not have a pin named "${pinId}". Valid pins: [${comp.pins.map(p => p.id).join(', ')}].`,
            componentId: comp.id,
          });
        }
      }
    };

    const rawNets = rawSpec?.n ?? rawSpec?.nets;
    if (rawNets !== undefined && typeof rawNets !== 'object') {
      issues.push({ severity: 'error', code: 'SCHEMA_INVALID_NETS', message: 'Nets must be an array of pin endpoint arrays or an object map.' });
    }
    if (Array.isArray(rawNets)) {
      rawNets.forEach((endpoints: any[], netIdx: number) => {
        if (!Array.isArray(endpoints) || endpoints.length < 2) {
          issues.push({
            severity: 'warning',
            code: 'SCHEMA_INVALID_NET',
            message: `Net #${netIdx + 1} has fewer than 2 endpoints. Nets must connect at least two pins.`,
          });
          return;
        }

        endpoints.forEach(validateEndpoint);
      });
    } else if (rawNets && typeof rawNets === 'object') {
      // If nets is a dictionary of net definitions, check if any entries are endpoint arrays
      Object.entries(rawNets).forEach(([, val]) => {
        if (Array.isArray(val)) {
          val.forEach(validateEndpoint);
        }
      });
    }

    const connections = rawSpec?.connections;
    if (Array.isArray(connections)) {
      for (const connection of connections) {
        validateEndpoint(connection?.from);
        validateEndpoint(connection?.to);
      }
    } else if (connections !== undefined) {
      issues.push({ severity: 'error', code: 'SCHEMA_INVALID_CONNECTIONS', message: 'Connections must be an array.' });
    }

    // C. Custom Block Definitions Check
    const customBlocks = rawSpec?.blocks || rawSpec?.customBlocks || [];
    if (Array.isArray(customBlocks)) {
      customBlocks.forEach((b: any) => {
        if (!b?.id) {
          issues.push({
            severity: 'error',
            code: 'SCHEMA_INVALID_BLOCK',
            message: 'Custom block definition is missing required "id" property.',
          });
        }
        if (!Array.isArray(b?.pins) || b.pins.length === 0) {
          issues.push({
            severity: 'error',
            code: 'SCHEMA_BLOCK_NO_PINS',
            message: `Custom block "${b?.id || 'unnamed'}" must define at least one pin.`,
            componentId: b?.id,
          });
        }
      });
    }
  }

  const pinToNetMap = new Map<string, string>();
  nets.forEach(net => {
    net.endpoints.forEach(ep => {
      pinToNetMap.set(`${ep.componentId}.${ep.pinId}`, net.id);
    });
  });

  // 1. Check for Power-to-Ground Shorts
  nets.forEach(net => {
    if (net.isGround && net.isPower) {
      issues.push({
        severity: 'error',
        code: 'ERC_SHORT_CIRCUIT',
        message: `Direct short circuit detected on net "${net.id}": Power supply and Ground are connected together!`,
        netId: net.id,
      });
    }

    // Check if both pins of a single 2-pin component connect to the exact same net
    components.forEach(c => {
      if (c.pins.length === 2) {
        const net0 = pinToNetMap.get(`${c.id}.${c.pins[0].id}`);
        const net1 = pinToNetMap.get(`${c.id}.${c.pins[1].id}`);
        if (net0 && net1 && net0 === net1) {
          issues.push({
            severity: 'warning',
            code: 'ERC_COMPONENT_SHORTED',
            message: `Component "${c.id}" (${c.displayType}) has both terminals connected to the same net "${net0}". It is bypassed.`,
            componentId: c.id,
            netId: net0,
          });
        }
      }
    });
  });

  // 2. Check for Floating Pins
  components.forEach(c => {
    c.pins.forEach(pin => {
      const key = `${c.id}.${pin.id}`;
      const isConnected = pinToNetMap.has(key);
      if (!isConnected) {
        const isCritical = pin.type === 'power' || pin.type === 'ground' || c.kind === 'R' || c.kind === 'C' || c.kind === 'D';
        issues.push({
          severity: isCritical ? 'warning' : 'info',
          code: 'ERC_FLOATING_PIN',
          message: `Pin "${pin.name}" of component "${c.id}" (${c.displayType}) is not connected.`,
          componentId: c.id,
        });
      }
    });
  });

  // 3. Check for LED Current Limiting Resistor
  const leds = components.filter(c => c.kind === 'LED');
  leds.forEach(led => {
    const netA = pinToNetMap.get(`${led.id}.0`);
    const netK = pinToNetMap.get(`${led.id}.1`);
    if (netA && netK) {
      const netAObj = nets.find(n => n.id === netA);
      const netKObj = nets.find(n => n.id === netK);
      const hasDirectHighVoltage = (netAObj?.isPower && netKObj?.isGround);
      if (hasDirectHighVoltage) {
        issues.push({
          severity: 'error',
          code: 'ERC_LED_BURNOUT_RISK',
          message: `LED "${led.id}" is connected directly across power and ground without a series current-limiting resistor!`,
          componentId: led.id,
        });
      }
    }
  });

  // 4. Check for Reference Ground
  const hasGround = nets.some(n => n.isGround);
  if (components.length > 2 && !hasGround) {
    issues.push({
      severity: 'info',
      code: 'ERC_NO_GROUND_REFERENCE',
      message: 'No explicit Ground (GND) symbol found. Circuit lacks a 0V common reference node.',
    });
  }

  const errors = issues.filter(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warning');

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    issues,
  };
}
