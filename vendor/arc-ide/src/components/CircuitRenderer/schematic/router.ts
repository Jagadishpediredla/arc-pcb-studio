/**
 * router.ts — Manhattan Orthogonal Wire Router & Automatic Junction Detection
 *
 * Connects electrical pins via clean, right-angled 90-degree paths with grid alignment
 * and places standard schematic junction dots wherever 3 or more conductors meet.
 */

import { JunctionDot, NormalizedNet, Point, WireSegment } from './types';

/**
 * Routes all wires for the schematic and identifies multi-way junction dots.
 */
export function routeSchematicWires(nets: NormalizedNet[]): {
  wires: WireSegment[];
  junctions: JunctionDot[];
} {
  const wires: WireSegment[] = [];
  const junctions: JunctionDot[] = [];
  const junctionMap = new Map<string, { count: number; netId: string; pt: Point }>();

  let wireCounter = 0;

  const addSegment = (netId: string, p1: Point, p2: Point) => {
    // Avoid zero-length segments
    if (p1.x === p2.x && p1.y === p2.y) return;

    // Enforce orthogonal routing (horizontal or vertical only)
    if (p1.x !== p2.x && p1.y !== p2.y) {
      // Decompose diagonal into 2 orthogonal segments (Z / L shape)
      const midPoint: Point = { x: p2.x, y: p1.y };
      addSegment(netId, p1, midPoint);
      addSegment(netId, midPoint, p2);
      return;
    }

    wires.push({
      id: `w_${++wireCounter}`,
      netId,
      from: p1,
      to: p2,
    });

    // Record endpoints for junction analysis
    [p1, p2].forEach(pt => {
      const key = `${Math.round(pt.x)},${Math.round(pt.y)}`;
      const rec = junctionMap.get(key) || { count: 0, netId, pt };
      rec.count++;
      junctionMap.set(key, rec);
    });
  };

  nets.forEach(net => {
    const eps = net.endpoints;
    if (eps.length < 2) return;

    if (eps.length === 2) {
      // Direct 2-point orthogonal route
      const p1 = { x: eps[0].absX, y: eps[0].absY };
      const p2 = { x: eps[1].absX, y: eps[1].absY };
      addSegment(net.id, p1, p2);
    } else {
      // Multi-point net: Build a common trunk / Star-Bus tree
      // 1. Calculate centroid or primary bus spine
      const avgX = Math.round(eps.reduce((sum, ep) => sum + ep.absX, 0) / eps.length / 20) * 20;
      const minY = Math.min(...eps.map(ep => ep.absY));
      const maxY = Math.max(...eps.map(ep => ep.absY));

      // Central vertical trunk
      const trunkStart = { x: avgX, y: minY };
      const trunkEnd = { x: avgX, y: maxY };
      addSegment(net.id, trunkStart, trunkEnd);

      // Connect each pin to the trunk horizontally
      eps.forEach(ep => {
        const pinPt = { x: ep.absX, y: ep.absY };
        const busPt = { x: avgX, y: ep.absY };
        addSegment(net.id, pinPt, busPt);
      });
    }
  });

  // Identify true junctions (where >= 3 wire branches connect)
  let juncCounter = 0;
  junctionMap.forEach(({ count, netId, pt }) => {
    if (count >= 3) {
      junctions.push({
        id: `j_${++juncCounter}`,
        netId,
        x: pt.x,
        y: pt.y,
      });
    }
  });

  return { wires, junctions };
}
