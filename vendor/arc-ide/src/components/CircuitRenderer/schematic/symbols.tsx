/**
 * symbols.tsx — Vector SVG Schematic Symbol Definitions (Circuit Drafter / IEEE Heritage)
 *
 * Provides pixel-perfect vector symbols, pin locations, and bounding boxes for all
 * electronic passives, semiconductors, power rails, and multi-pin microcontroller ICs.
 */

import React from 'react';
import { ComponentKind, NormalizedComponent, PinDefinition } from './types';

export interface SymbolMetrics {
  width: number;
  height: number;
  pins: PinDefinition[];
}

/**
 * Returns default pin offsets and bounding dimensions for each component kind.
 */
export function getComponentMetrics(kind: ComponentKind, options?: any): SymbolMetrics {
  switch (kind) {
    case 'R':
    case 'POT':
    case 'FUSE':
      return {
        width: 80,
        height: 30,
        pins: [
          { id: '0', name: '1', relX: -40, relY: 0, orientation: 'left', type: 'passive' },
          { id: '1', name: '2', relX: 40, relY: 0, orientation: 'right', type: 'passive' },
        ],
      };

    case 'C':
    case 'CP':
      return {
        width: 60,
        height: 40,
        pins: [
          { id: '0', name: '+', relX: -30, relY: 0, orientation: 'left', type: 'passive' },
          { id: '1', name: '-', relX: 30, relY: 0, orientation: 'right', type: 'passive' },
        ],
      };

    case 'L':
      return {
        width: 80,
        height: 30,
        pins: [
          { id: '0', name: '1', relX: -40, relY: 0, orientation: 'left', type: 'passive' },
          { id: '1', name: '2', relX: 40, relY: 0, orientation: 'right', type: 'passive' },
        ],
      };

    case 'D':
    case 'LED':
    case 'ZENER':
      return {
        width: 70,
        height: 40,
        pins: [
          { id: '0', name: 'A', relX: -35, relY: 0, orientation: 'left', type: 'passive' },
          { id: '1', name: 'K', relX: 35, relY: 0, orientation: 'right', type: 'passive' },
        ],
      };

    case 'NPN':
    case 'PNP':
      return {
        width: 60,
        height: 60,
        pins: [
          { id: 'B', name: 'B', relX: -30, relY: 0, orientation: 'left', type: 'input' },
          { id: 'C', name: 'C', relX: 18, relY: -30, orientation: 'top', type: 'passive' },
          { id: 'E', name: 'E', relX: 18, relY: 30, orientation: 'bottom', type: 'passive' },
        ],
      };

    case 'NMOS':
    case 'PMOS':
      return {
        width: 60,
        height: 60,
        pins: [
          { id: 'G', name: 'G', relX: -30, relY: 0, orientation: 'left', type: 'input' },
          { id: 'D', name: 'D', relX: 18, relY: -30, orientation: 'top', type: 'passive' },
          { id: 'S', name: 'S', relX: 18, relY: 30, orientation: 'bottom', type: 'passive' },
        ],
      };

    case 'OPAMP':
      return {
        width: 80,
        height: 60,
        pins: [
          { id: 'IN-', name: '-', relX: -40, relY: -15, orientation: 'left', type: 'input' },
          { id: 'IN+', name: '+', relX: -40, relY: 15, orientation: 'left', type: 'input' },
          { id: 'OUT', name: 'OUT', relX: 40, relY: 0, orientation: 'right', type: 'output' },
        ],
      };

    case 'DC':
    case 'AC':
    case 'CURRENT':
      return {
        width: 50,
        height: 60,
        pins: [
          { id: '0', name: '+', relX: 0, relY: -30, orientation: 'top', type: 'power' },
          { id: '1', name: '-', relX: 0, relY: 30, orientation: 'bottom', type: 'power' },
        ],
      };

    case 'GND':
      return {
        width: 40,
        height: 35,
        pins: [
          { id: '0', name: 'GND', relX: 0, relY: -15, orientation: 'top', type: 'ground' },
        ],
      };

    case 'VCC':
      return {
        width: 40,
        height: 35,
        pins: [
          { id: '0', name: 'VCC', relX: 0, relY: 15, orientation: 'bottom', type: 'power' },
        ],
      };

    case 'SWITCH':
      return {
        width: 70,
        height: 30,
        pins: [
          { id: '0', name: '1', relX: -35, relY: 0, orientation: 'left', type: 'passive' },
          { id: '1', name: '2', relX: 35, relY: 0, orientation: 'right', type: 'passive' },
        ],
      };

    case 'BLOCK': {
      const blockDef = options?.block;
      let rawPins: any[] = [];
      const incomingPins = options?.pins || blockDef?.pins;
      if (Array.isArray(incomingPins)) {
        rawPins = incomingPins;
      } else if (incomingPins && typeof incomingPins === 'object') {
        rawPins = Object.entries(incomingPins).map(([k, v]: [string, any], idx) => ({
          id: k,
          name: typeof v === 'object' && v?.signal ? `${k} (${v.signal})` : k,
          edge: idx % 2 === 0 ? 'left' : 'right',
          ...(typeof v === 'object' ? v : {}),
        }));
      }
      const pinList = rawPins.map((p, idx) => {
        if (typeof p === 'string') {
          return { id: p, name: p, edge: idx % 2 === 0 ? 'left' : 'right' };
        }
        return {
          id: p.id || `pin_${idx}`,
          name: p.name || p.id || `pin_${idx}`,
          edge: (p.edge || 'left') as 'left' | 'right' | 'top' | 'bottom',
          pos: p.pos,
          type: p.type,
          description: p.description,
        };
      });

      const leftPins = pinList.filter(p => p.edge === 'left');
      const rightPins = pinList.filter(p => p.edge === 'right');
      const topPins = pinList.filter(p => p.edge === 'top');
      const bottomPins = pinList.filter(p => p.edge === 'bottom');

      const maxVertical = Math.max(leftPins.length, rightPins.length, 1);
      const maxHorizontal = Math.max(topPins.length, bottomPins.length, 0);

      // Measure character lengths to dynamically size width and avoid overlapping pin labels
      const maxLeftLen = Math.max(...leftPins.map(p => (p.name || p.id || '').length), 0);
      const maxRightLen = Math.max(...rightPins.map(p => (p.name || p.id || '').length), 0);
      const blockTitle = options?.name || blockDef?.name || options?.id || '';
      const minTextWidth = Math.max(160, Math.round(maxLeftLen * 7.5 + maxRightLen * 7.5 + 56), blockTitle.length * 8.5 + 44);

      const height = Math.max(options?.height || blockDef?.height || 0, 85, maxVertical * 24 + 44);
      const width = Math.max(options?.width || blockDef?.width || 0, minTextWidth, maxHorizontal * 28 + 50);
      const halfW = width / 2;
      const halfH = height / 2;

      const pins: PinDefinition[] = [];

      const inferPinType = (name: string, explicit?: string): any => {
        if (explicit) return explicit;
        if (/gnd|ground/i.test(name)) return 'ground';
        if (/vcc|vdd|3v3|5v|vin|power/i.test(name)) return 'power';
        if (/out|tx|do|pwm/i.test(name)) return 'output';
        if (/in|rx|di|en|rst|step|dir/i.test(name)) return 'input';
        if (/sda|scl|io|gpio|data/i.test(name)) return 'bidirectional';
        return 'passive';
      };

      // Left pins
      leftPins.forEach((p, idx) => {
        let relY: number;
        if (typeof p.pos === 'number' && p.pos >= 0 && p.pos <= 1) {
          relY = (p.pos - 0.5) * (height - 36);
        } else {
          relY = leftPins.length === 1 ? 0 : (-halfH + 26) + idx * ((height - 52) / Math.max(1, leftPins.length - 1));
        }
        pins.push({
          id: p.id,
          name: p.name || p.id,
          relX: -halfW,
          relY,
          orientation: 'left',
          edge: 'left',
          type: inferPinType(p.name || p.id, p.type),
        });
      });

      // Right pins
      rightPins.forEach((p, idx) => {
        let relY: number;
        if (typeof p.pos === 'number' && p.pos >= 0 && p.pos <= 1) {
          relY = (p.pos - 0.5) * (height - 36);
        } else {
          relY = rightPins.length === 1 ? 0 : (-halfH + 26) + idx * ((height - 52) / Math.max(1, rightPins.length - 1));
        }
        pins.push({
          id: p.id,
          name: p.name || p.id,
          relX: halfW,
          relY,
          orientation: 'right',
          edge: 'right',
          type: inferPinType(p.name || p.id, p.type),
        });
      });

      // Top pins
      topPins.forEach((p, idx) => {
        let relX: number;
        if (typeof p.pos === 'number' && p.pos >= 0 && p.pos <= 1) {
          relX = (p.pos - 0.5) * (width - 40);
        } else {
          relX = topPins.length === 1 ? 0 : (-halfW + 30) + idx * ((width - 60) / Math.max(1, topPins.length - 1));
        }
        pins.push({
          id: p.id,
          name: p.name || p.id,
          relX,
          relY: -halfH,
          orientation: 'top',
          edge: 'top',
          type: inferPinType(p.name || p.id, p.type),
        });
      });

      // Bottom pins
      bottomPins.forEach((p, idx) => {
        let relX: number;
        if (typeof p.pos === 'number' && p.pos >= 0 && p.pos <= 1) {
          relX = (p.pos - 0.5) * (width - 40);
        } else {
          relX = bottomPins.length === 1 ? 0 : (-halfW + 30) + idx * ((width - 60) / Math.max(1, bottomPins.length - 1));
        }
        pins.push({
          id: p.id,
          name: p.name || p.id,
          relX,
          relY: halfH,
          orientation: 'bottom',
          edge: 'bottom',
          type: inferPinType(p.name || p.id, p.type),
        });
      });

      return { width, height, pins };
    }

    case 'IC':
    case 'MCU':
    default: {
      let rawPins: Array<{ id: string; name: string }> = [];
      if (Array.isArray(options?.pins)) {
        rawPins = options.pins.map((p: any, idx: number) => {
          const id = typeof p === 'string' ? p : (p?.id || p?.name || `pin_${idx}`);
          const name = typeof p === 'string' ? p : (p?.name || p?.id || `pin_${idx}`);
          return { id, name };
        });
      } else if (options?.pins && typeof options.pins === 'object') {
        rawPins = Object.entries(options.pins).map(([k, v]: [string, any]) => ({
          id: k,
          name: typeof v === 'object' && v?.signal ? `${k} (${v.signal})` : k,
        }));
      } else {
        rawPins = [
          { id: 'VCC', name: 'VCC' },
          { id: 'GND', name: 'GND' },
          { id: 'IO1', name: 'IO1' },
          { id: 'IO2', name: 'IO2' },
        ];
      }
      const pinCount = Math.max(rawPins.length, 4);
      const leftCount = Math.ceil(pinCount / 2);
      const rightCount = Math.floor(pinCount / 2);

      const leftPins = rawPins.slice(0, leftCount);
      const rightPins = rawPins.slice(leftCount);

      // Measure character length of pin labels on left and right to compute dynamic width
      const maxLeftLen = Math.max(...leftPins.map(p => p.name.length), 0);
      const maxRightLen = Math.max(...rightPins.map(p => p.name.length), 0);
      const titleLen = (options?.name || options?.id || id || '').length;

      // Monospace character width is ~7.5px; add left/right stub padding and center channel to prevent label collisions
      const computedWidth = Math.max(160, Math.round(maxLeftLen * 7.5 + maxRightLen * 7.5 + 56), titleLen * 8.5 + 44);
      const width = options?.width ? Math.max(options.width, computedWidth) : computedWidth;

      // Header takes 48px (title + clearance); pins take 24px each
      const maxSideCount = Math.max(leftCount, rightCount, 1);
      const pinRowHeight = 24;
      const height = Math.max(90, 50 + maxSideCount * pinRowHeight + 16);

      const pins: PinDefinition[] = [];
      const halfW = width / 2;
      const halfH = height / 2;
      const startY = -halfH + 48;

      rawPins.forEach((p, idx) => {
        const isLeft = idx < leftCount;
        const indexOnSide = isLeft ? idx : idx - leftCount;
        const relY = startY + indexOnSide * pinRowHeight;

        pins.push({
          id: p.id,
          name: p.name,
          relX: isLeft ? -halfW : halfW,
          relY,
          orientation: isLeft ? 'left' : 'right',
          type: /gnd/i.test(p.name) ? 'ground' : /vcc|3v3|5v|vin/i.test(p.name) ? 'power' : 'bidirectional',
        });
      });

      return { width, height, pins };
    }
  }
}

interface ComponentSvgProps {
  component: NormalizedComponent;
  isSelected?: boolean;
  isHovered?: boolean;
}

/**
 * Renders the precise vector SVG graphic for any schematic component.
 */
export const ComponentSymbol: React.FC<ComponentSvgProps> = React.memo(({
  component,
  isSelected = false,
  isHovered = false,
}) => {
  const { kind, value, unit, id, width, height } = component;
  const strokeColor = isSelected ? '#38BDF8' : isHovered ? '#60A5FA' : '#CBD5E1';
  const fillColor = '#161B24';
  const strokeWidth = isSelected ? 2.2 : 1.6;

  const valueDisplay = value !== undefined ? `${value}${unit || ''}` : '';

  return (
    <g
      transform={`translate(${component.x}, ${component.y}) rotate(${component.rotation || 0})`}
      className="cursor-pointer select-none transition-transform duration-100"
    >
      {/* 1. Component Symbol Graphics */}
      {(() => {
        switch (kind) {
          case 'R':
            return (
              <g>
                {/* Leads */}
                <line x1="-40" y1="0" x2="-22" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="22" y1="0" x2="40" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Zig-Zag Body */}
                <path
                  d="M -22 0 L -18 -8 L -10 8 L -2 -8 L 6 8 L 14 -8 L 18 8 L 22 0"
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );

          case 'C':
          case 'CP':
            return (
              <g>
                <line x1="-30" y1="0" x2="-8" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="8" y1="0" x2="30" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Left Plate */}
                <line x1="-8" y1="-16" x2="-8" y2="16" stroke={strokeColor} strokeWidth={strokeWidth + 0.5} strokeLinecap="round" />
                {/* Right Plate */}
                {kind === 'CP' ? (
                  <path d="M 8 -16 Q 16 0 8 16" fill="none" stroke={strokeColor} strokeWidth={strokeWidth + 0.5} strokeLinecap="round" />
                ) : (
                  <line x1="8" y1="-16" x2="8" y2="16" stroke={strokeColor} strokeWidth={strokeWidth + 0.5} strokeLinecap="round" />
                )}
                {kind === 'CP' && (
                  <text x="-16" y="-8" fill="#38BDF8" fontSize="10" fontWeight="bold">+</text>
                )}
              </g>
            );

          case 'L':
            return (
              <g>
                <line x1="-40" y1="0" x2="-24" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="24" y1="0" x2="40" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* 4 Loops */}
                <path
                  d="M -24 0 A 6 6 0 0 1 -12 0 A 6 6 0 0 1 0 0 A 6 6 0 0 1 12 0 A 6 6 0 0 1 24 0"
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                />
              </g>
            );

          case 'D':
          case 'LED':
          case 'ZENER':
            return (
              <g>
                <line x1="-35" y1="0" x2="-14" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="14" y1="0" x2="35" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Triangle */}
                <polygon
                  points="-14,-12 -14,12 14,0"
                  fill={kind === 'LED' ? '#10B981' : strokeColor}
                  fillOpacity={kind === 'LED' ? 0.2 : 0.8}
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                />
                {/* Cathode Bar */}
                {kind === 'ZENER' ? (
                  <path d="M 10 -16 L 14 -12 L 14 12 L 18 16" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
                ) : (
                  <line x1="14" y1="-14" x2="14" y2="14" stroke={strokeColor} strokeWidth={strokeWidth} strokeLinecap="round" />
                )}
                {/* Light Rays for LED */}
                {kind === 'LED' && (
                  <g stroke="#10B981" strokeWidth="1.4" strokeLinecap="round">
                    <line x1="-4" y1="-14" x2="4" y2="-22" />
                    <polygon points="1,-22 4,-22 4,-19" fill="#10B981" />
                    <line x1="4" y1="-10" x2="12" y2="-18" />
                    <polygon points="9,-18 12,-18 12,-15" fill="#10B981" />
                  </g>
                )}
              </g>
            );

          case 'NPN':
          case 'PNP':
            return (
              <g>
                {/* Base Lead */}
                <line x1="-30" y1="0" x2="-10" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Base Plate */}
                <line x1="-10" y1="-16" x2="-10" y2="16" stroke={strokeColor} strokeWidth={strokeWidth + 0.8} strokeLinecap="round" />
                {/* Collector */}
                <line x1="-10" y1="-8" x2="18" y2="-20" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="18" y1="-20" x2="18" y2="-30" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Emitter */}
                <line x1="-10" y1="8" x2="18" y2="20" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="18" y1="20" x2="18" y2="30" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Directional Arrow on Emitter */}
                {kind === 'NPN' ? (
                  <polygon points="18,20 8,16 12,22" fill={strokeColor} />
                ) : (
                  <polygon points="-10,8 0,12 -4,6" fill={strokeColor} />
                )}
              </g>
            );

          case 'OPAMP':
            return (
              <g>
                {/* Triangle */}
                <polygon
                  points="-30,-25 -30,25 30,0"
                  fill={fillColor}
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                />
                {/* Inputs */}
                <line x1="-40" y1="-15" x2="-30" y2="-15" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="-40" y1="15" x2="-30" y2="15" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Output */}
                <line x1="30" y1="0" x2="40" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                {/* Signs */}
                <text x="-25" y="-11" fill={strokeColor} fontSize="11" fontWeight="bold">-</text>
                <text x="-25" y="19" fill={strokeColor} fontSize="11" fontWeight="bold">+</text>
              </g>
            );

          case 'DC':
            return (
              <g>
                <line x1="0" y1="-30" x2="0" y2="-18" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="0" y1="18" x2="0" y2="30" stroke={strokeColor} strokeWidth={strokeWidth} />
                <circle cx="0" cy="0" r="18" fill={fillColor} stroke={strokeColor} strokeWidth={strokeWidth} />
                <text x="0" y="-5" fill="#38BDF8" fontSize="11" fontWeight="bold" textAnchor="middle">+</text>
                <text x="0" y="12" fill="#94A3B8" fontSize="11" fontWeight="bold" textAnchor="middle">-</text>
              </g>
            );

          case 'AC':
            return (
              <g>
                <line x1="0" y1="-30" x2="0" y2="-18" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="0" y1="18" x2="0" y2="30" stroke={strokeColor} strokeWidth={strokeWidth} />
                <circle cx="0" cy="0" r="18" fill={fillColor} stroke={strokeColor} strokeWidth={strokeWidth} />
                <path d="M -8 0 Q -4 -8 0 0 Q 4 8 8 0" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
              </g>
            );

          case 'GND':
            return (
              <g>
                <line x1="0" y1="-15" x2="0" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="-16" y1="0" x2="16" y2="0" stroke={strokeColor} strokeWidth={strokeWidth + 0.5} strokeLinecap="round" />
                <line x1="-10" y1="6" x2="10" y2="6" stroke={strokeColor} strokeWidth={strokeWidth} strokeLinecap="round" />
                <line x1="-4" y1="12" x2="4" y2="12" stroke={strokeColor} strokeWidth={strokeWidth} strokeLinecap="round" />
              </g>
            );

          case 'VCC':
            return (
              <g>
                <line x1="0" y1="0" x2="0" y2="15" stroke={strokeColor} strokeWidth={strokeWidth} />
                <circle cx="0" cy="0" r="4" fill="#38BDF8" stroke="#38BDF8" strokeWidth="1" />
                <text x="0" y="-8" fill="#38BDF8" fontSize="10" fontWeight="bold" textAnchor="middle">
                  {value ? String(value) : 'VCC'}
                </text>
              </g>
            );

          case 'SWITCH':
            return (
              <g>
                <line x1="-35" y1="0" x2="-14" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="14" y1="0" x2="35" y2="0" stroke={strokeColor} strokeWidth={strokeWidth} />
                <circle cx="-14" cy="0" r="3" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
                <circle cx="14" cy="0" r="3" fill="none" stroke={strokeColor} strokeWidth={strokeWidth} />
                <line x1="-12" y1="-2" x2="10" y2="-14" stroke={strokeColor} strokeWidth={strokeWidth} strokeLinecap="round" />
              </g>
            );

          case 'BLOCK': {
            const halfW = width / 2;
            const halfH = height / 2;
            const customColor = component.options?.color || component.customBlock?.color;
            const borderStroke = isSelected ? '#38BDF8' : isHovered ? '#60A5FA' : (customColor || '#334155');
            const hasSubcircuit = !!(component.customBlock?.internalCircuit?.c?.length);

            return (
              <g>
                {/* Custom Block Opaque Body */}
                <rect
                  x={-halfW}
                  y={-halfH}
                  width={width}
                  height={height}
                  rx="8"
                  ry="8"
                  fill="var(--bg-elevated)"
                  stroke={borderStroke}
                  strokeWidth={strokeWidth}
                  className="shadow-lg"
                />

                {/* Header Accent Bar */}
                <path
                  d={`M ${-halfW} ${-halfH + 24} L ${halfW} ${-halfH + 24}`}
                  stroke={customColor ? `${customColor}44` : '#334155'}
                  strokeWidth="1"
                />

                {/* Block Title & Designator */}
                <text
                  x={-halfW + 10}
                  y={-halfH + 16}
                  fill="#F8FAFC"
                  fontSize="10"
                  fontWeight="bold"
                  textAnchor="start"
                  fontFamily="system-ui, -apple-system, sans-serif"
                >
                  {id}
                </text>

                <text
                  x={halfW - 10}
                  y={-halfH + 16}
                  fill="#94A3B8"
                  fontSize="8.5"
                  fontWeight="medium"
                  textAnchor="end"
                  fontFamily="system-ui, -apple-system, sans-serif"
                >
                  {component.displayType}
                </text>

                {/* Subcircuit Indicator Badge */}
                {hasSubcircuit && (
                  <g transform={`translate(${halfW - 16}, ${halfH - 12})`}>
                    <circle cx="0" cy="0" r="4" fill="#38BDF8" opacity="0.8" />
                  </g>
                )}

                {/* Render Pin Stubs, Anchors, and Badges */}
                {component.pins.map((pin) => {
                  const orient = pin.orientation || 'left';
                  const isLeft = orient === 'left';
                  const isRight = orient === 'right';
                  const isTop = orient === 'top';
                  const isBottom = orient === 'bottom';

                  const stubLen = 8;
                  const stubX = isLeft ? pin.relX - stubLen : isRight ? pin.relX + stubLen : pin.relX;
                  const stubY = isTop ? pin.relY - stubLen : isBottom ? pin.relY + stubLen : pin.relY;

                  // Pin Type Color Dot
                  const pinColor =
                    pin.type === 'power' ? '#F43F5E' :
                    pin.type === 'ground' ? '#64748B' :
                    pin.type === 'output' ? '#34D399' :
                    pin.type === 'input' ? '#38BDF8' :
                    pin.type === 'bidirectional' ? '#A78BFA' : '#CBD5E1';

                  // Text label positioning
                  const labelX = isLeft ? pin.relX + 12 : isRight ? pin.relX - 12 : pin.relX;
                  const labelY = isTop ? pin.relY + 12 : isBottom ? pin.relY - 6 : pin.relY + 3;
                  const textAnchor = isLeft ? 'start' : isRight ? 'end' : 'middle';

                  return (
                    <g key={pin.id}>
                      {/* Connection Stub */}
                      <line
                        x1={pin.relX}
                        y1={pin.relY}
                        x2={stubX}
                        y2={stubY}
                        stroke={borderStroke}
                        strokeWidth="1.4"
                      />

                      {/* Pin Electrical Anchor */}
                      <circle
                        cx={stubX}
                        cy={stubY}
                        r="2.2"
                        fill={pinColor}
                      />

                      {/* Pin Name Label */}
                      <text
                        x={labelX}
                        y={labelY}
                        fill="#CBD5E1"
                        fontSize="8.5"
                        fontWeight="semibold"
                        textAnchor={textAnchor}
                        fontFamily="ui-monospace, monospace"
                      >
                        {pin.name}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          }

          case 'IC':
          case 'MCU':
          default: {
            const halfW = width / 2;
            const halfH = height / 2;
            return (
              <g>
                {/* Chip Body */}
                <rect
                  x={-halfW}
                  y={-halfH}
                  width={width}
                  height={height}
                  rx="6"
                  ry="6"
                  fill="var(--bg-card)"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                  className="shadow-md"
                />
                {/* Top Notch for Orientation */}
                <path
                  d={`M -8 ${-halfH} A 8 8 0 0 0 8 ${-halfH}`}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="1.2"
                />
                {/* Component Label */}
                <text
                  x="0"
                  y={-halfH + 18}
                  fill="#F8FAFC"
                  fontSize="11"
                  fontWeight="bold"
                  textAnchor="middle"
                  fontFamily="system-ui, -apple-system, sans-serif"
                >
                  {id}
                </text>
                {component.displayType && component.displayType !== id && (
                  <text
                    x="0"
                    y={-halfH + 30}
                    fill="#94A3B8"
                    fontSize="9"
                    fontWeight="medium"
                    textAnchor="middle"
                    fontFamily="system-ui, -apple-system, sans-serif"
                  >
                    {component.displayType}
                  </text>
                )}

                {/* Render Pin Stubs & Labels */}
                {component.pins.map((pin) => {
                  const isLeft = pin.orientation === 'left';
                  const textX = isLeft ? pin.relX + 8 : pin.relX - 8;
                  const stubEnd = isLeft ? pin.relX - 8 : pin.relX + 8;
                  return (
                    <g key={pin.id}>
                      {/* Short Stub */}
                      <line
                        x1={pin.relX}
                        y1={pin.relY}
                        x2={stubEnd}
                        y2={pin.relY}
                        stroke={strokeColor}
                        strokeWidth="1.4"
                      />
                      {/* Pin Name Label */}
                      <text
                        x={textX}
                        y={pin.relY + 3.5}
                        fill="#CBD5E1"
                        fontSize="9"
                        fontWeight="semibold"
                        textAnchor={isLeft ? 'start' : 'end'}
                        fontFamily="ui-monospace, monospace"
                      >
                        {pin.name}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          }
        }
      })()}

      {/* 2. Text Designator & Value Label (for discrete components) */}
      {kind !== 'IC' && kind !== 'MCU' && kind !== 'BLOCK' && (
        <g transform="translate(0, -18)" className="pointer-events-none">
          <text
            x="0"
            y="-2"
            fill="#F8FAFC"
            fontSize="10"
            fontWeight="bold"
            textAnchor="middle"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            {id}
          </text>
          {valueDisplay && (
            <text
              x="0"
              y="42"
              fill="#94A3B8"
              fontSize="9"
              fontWeight="medium"
              textAnchor="middle"
              fontFamily="system-ui, -apple-system, sans-serif"
            >
              {valueDisplay}
            </text>
          )}
        </g>
      )}
    </g>
  );
});
