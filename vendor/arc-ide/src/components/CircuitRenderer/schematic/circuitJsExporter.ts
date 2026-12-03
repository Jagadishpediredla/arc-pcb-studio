/**
 * circuitJsExporter.ts — CircuitJS1 (Falstad) Simulation Netlist Exporter
 *
 * Converts ARC IDE SchematicModels into CircuitJS1 simulator line records
 * enabling instantaneous transient simulation, scope traces, and live electron flow.
 */

import { SchematicModel } from './types';

/**
 * Serializes a SchematicModel into standard CircuitJS1 plain-text circuit netlist.
 */
export function exportToCircuitJsText(model: SchematicModel): string {
  const lines: string[] = [];
  lines.push('$ 1 0.000005 10.20027730826997 50 5 43');

  // 1. Export Components
  model.components.forEach(c => {
    const x = Math.round(c.x);
    const y = Math.round(c.y);

    switch (c.kind) {
      case 'R': {
        const val = typeof c.value === 'number' ? c.value : parseFloat(String(c.value || 1000));
        lines.push(`r ${x - 40} ${y} ${x + 40} ${y} 0 ${val}`);
        break;
      }
      case 'C':
      case 'CP': {
        const val = typeof c.value === 'number' ? c.value : parseFloat(String(c.value || 0.000001));
        lines.push(`c ${x - 30} ${y} ${x + 30} ${y} 0 ${val} 0`);
        break;
      }
      case 'L': {
        const val = typeof c.value === 'number' ? c.value : parseFloat(String(c.value || 0.001));
        lines.push(`l ${x - 40} ${y} ${x + 40} ${y} 0 ${val} 0`);
        break;
      }
      case 'D':
      case 'LED':
      case 'ZENER': {
        lines.push(`d ${x - 35} ${y} ${x + 35} ${y} 1 0.805`);
        break;
      }
      case 'DC': {
        const val = typeof c.value === 'number' ? c.value : parseFloat(String(c.value || 5));
        lines.push(`v ${x} ${y + 30} ${x} ${y - 30} 0 0 40 ${val} 0 0 0.5`);
        break;
      }
      case 'AC': {
        const val = typeof c.value === 'number' ? c.value : parseFloat(String(c.value || 5));
        lines.push(`v ${x} ${y + 30} ${x} ${y - 30} 0 1 40 ${val} 0 0 0.5`);
        break;
      }
      case 'GND': {
        lines.push(`g ${x} ${y - 15} ${x} ${y} 0`);
        break;
      }
      case 'SWITCH': {
        lines.push(`s ${x - 35} ${y} ${x + 35} ${y} 0 1 false`);
        break;
      }
      default:
        break;
    }
  });

  // 2. Export Wires
  model.wires.forEach(w => {
    const x1 = Math.round(w.from.x);
    const y1 = Math.round(w.from.y);
    const x2 = Math.round(w.to.x);
    const y2 = Math.round(w.to.y);
    lines.push(`w ${x1} ${y1} ${x2} ${y2} 0`);
  });

  return lines.join('\n');
}

/**
 * Generates an instant web launch URL for CircuitJS1 simulation.
 */
export function getCircuitJsLaunchUrl(model: SchematicModel): string {
  const netlist = exportToCircuitJsText(model);
  const encoded = encodeURIComponent(netlist);
  return `https://www.falstad.com/circuit/circuitjs.html?ctz=${encoded}`;
}
