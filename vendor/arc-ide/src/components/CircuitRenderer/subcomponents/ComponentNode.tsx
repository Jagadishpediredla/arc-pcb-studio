import React from 'react';
import { Handle, Position } from '@xyflow/react';
import * as LucideIcons from 'lucide-react';

type NodeData = {
  name: string;
  pins: string[];
  iconName?: string;
  wid?: number;
  hgt?: number;
  col?: string;
  shp?: 'rectangle' | 'chip' | 'module';
  connectedPowerPins?: Record<string, string>;
  connectedGroundPins?: string[];
};

export function ComponentNode({ data, id, selected }: { data: NodeData, id: string, selected?: boolean }) {
  // styling from data
  const width = data.wid || 160;
  const height = data.hgt || 120;
  const bgColor = data.col || '#1e2330';
  const shape = data.shp || 'rectangle';

  let borderRadius = '8px';
  if (shape === 'chip') borderRadius = '16px';
  if (shape === 'module') borderRadius = '4px';

  const parsedPins = React.useMemo(() => {
    const raw: string[] = [];
    const types: Record<string, string> = {};
    if (data.pins) {
      if (Array.isArray(data.pins)) {
        // Old format: ["3V3:pwr", ...]
        data.pins.forEach((p: string) => {
          const parts = p.split(':');
          const pinName = parts[0].trim();
          raw.push(pinName);
          if (parts[1]) {
            types[pinName] = parts[1].trim().toLowerCase();
          }
        });
      } else if (typeof data.pins === 'object') {
        // New format: { pwr: [...], gnd: [...], ... }
        const pinObj = data.pins as Record<string, string[]>;
        Object.entries(pinObj).forEach(([type, pins]) => {
          if (Array.isArray(pins)) {
            pins.forEach(pin => {
              const trimmedPin = String(pin).trim();
              raw.push(trimmedPin);
              types[trimmedPin] = type.toLowerCase();
            });
          }
        });
      }
    }
    return { raw, types };
  }, [data.pins]);

  const rawPinsArray = parsedPins.raw;
  const pinTypesMap = parsedPins.types;

  // pin classification
  const isPowerPinStr = (p: string) => {
    if (pinTypesMap[p]) return pinTypesMap[p] === 'pwr';
    return /vcc|vdd|5v|3v3|3\.3v|vin|pwr|\+/i.test(p);
  };
  const isGroundPinStr = (p: string) => {
    if (pinTypesMap[p]) return pinTypesMap[p] === 'gnd';
    return /gnd|vss|-/i.test(p);
  };

  const isPower = (p: string) => isPowerPinStr(p) || (data.connectedPowerPins && data.connectedPowerPins[p]);
  const isGround = (p: string) => isGroundPinStr(p) || (data.connectedGroundPins && data.connectedGroundPins.includes(p));

  const topPins = rawPinsArray.filter(p => isPower(p));
  const bottomPins = rawPinsArray.filter(p => isGround(p));
  const remainingPins = rawPinsArray.filter(p => !topPins.includes(p) && !bottomPins.includes(p));
  
  // Schematic conventions updated based on user feedback
  // Divide remaining pins left and right for balance, especially for MCUs with many pins.
  // Sort them so that input pins go left and output pins go right.
  const sortedPins = [...remainingPins].sort((a, b) => {
    const score = (p: string) => {
      const lower = p.toLowerCase();
      if (/rx|miso|in/i.test(lower)) return -1;
      if (/tx|mosi|out|scl|sda|pwm|clk/i.test(lower)) return 1;
      return 0;
    };
    return score(a) - score(b);
  });

  let leftPins: string[] = sortedPins.filter((_, i) => i < Math.ceil(sortedPins.length / 2));
  let rightPins: string[] = sortedPins.filter((_, i) => i >= Math.ceil(sortedPins.length / 2));

  // Specific override for passives with 1 and 2
  if ((shape === 'module' || shape === 'rectangle') && remainingPins.length === 2 && remainingPins.includes("1") && remainingPins.includes("2")) {
    leftPins = ["1"];
    rightPins = ["2"];
  }

  // Calculate dynamic minimum height based on pin count
  const maxSidePins = Math.max(leftPins.length, rightPins.length);
  const minRequiredHeight = maxSidePins * 28 + 32; // 28px per pin row + padding
  const finalHeight = Math.max(height, minRequiredHeight);

  const getPowerLabel = (pin: string) => {
    if (data.connectedPowerPins && data.connectedPowerPins[pin] && data.connectedPowerPins[pin] !== pin) {
      if (pin.length <= 2) return `${pin} (${data.connectedPowerPins[pin]})`; // e.g. A (3V3)
    }
    return pin;
  };

  const IconCmp = data.iconName ? (LucideIcons as any)[data.iconName] : null;


  return (
    <div 
      className={`relative border-4 flex flex-row font-sans shadow-2xl transition-all duration-300 cursor-pointer ${selected ? 'border-blue-500 shadow-[0_0_15px_rgba(59,130,246,0.6)]' : 'border-slate-600/50 hover:border-slate-400'}`}
      style={{ 
        minWidth: width, 
        minHeight: finalHeight, 
        backgroundColor: bgColor, 
        borderRadius,
        opacity: (data as any).isDimmed ? 0.2 : 1,
        filter: (data as any).isDimmed ? 'grayscale(0.5) blur(0.5px)' : 'none'
      }}
    >
      {/* Top Pins (Power) */}
      {topPins.length > 0 && (
        <div className="absolute -top-[42px] left-0 right-0 flex justify-evenly h-[42px] items-end pointer-events-none">
          {topPins.map(pin => (
            <div key={pin} className="relative flex flex-col items-center justify-end h-full">
              <span className="text-[10px] text-red-400 absolute -top-4 font-bold whitespace-nowrap bg-elevated px-1 rounded">{getPowerLabel(pin)}</span>
              <Handle 
                type="target" 
                position={Position.Top} 
                id={pin} 
                className="!w-3 !h-3 !bg-red-400 !border !border-slate-800 !m-0 !min-w-0 !min-h-0 absolute opacity-20 hover:opacity-100 pointer-events-auto transition-opacity z-50 cursor-crosshair"
                style={{ top: '100%', left: '50%', transform: 'translate(-50%, -50%)' }}
              />
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="relative z-10">
                <line x1="12" y1="24" x2="12" y2="12"></line>
                <polyline points="5 15 12 5 19 15"></polyline>
              </svg>
              <div className="w-[3px] bg-red-500 h-3 -mt-[2px]" />
            </div>
          ))}
        </div>
      )}

      {/* Bottom Pins (Ground) */}
      {bottomPins.length > 0 && (
        <div className="absolute -bottom-[42px] left-0 right-0 flex justify-evenly h-[42px] items-start pointer-events-none">
          {bottomPins.map(pin => (
            <div key={pin} className="relative flex flex-col items-center justify-start h-full">
              <div className="w-[3px] bg-emerald-500 h-3" />
              <Handle 
                type="target" 
                position={Position.Bottom} 
                id={pin} 
                className="!w-3 !h-3 !bg-emerald-400 !border !border-slate-800 !m-0 !min-w-0 !min-h-0 absolute opacity-20 hover:opacity-100 pointer-events-auto transition-opacity z-50 cursor-crosshair"
                style={{ top: 0, left: '50%', transform: 'translate(-50%, -50%)' }}
              />
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="relative z-10 -mt-[2px]">
                <line x1="4" y1="10" x2="20" y2="10"></line>
                <line x1="8" y1="15" x2="16" y2="15"></line>
                <line x1="11" y1="20" x2="13" y2="20"></line>
              </svg>
              <span className="text-[10px] text-emerald-400 absolute -bottom-4 font-bold whitespace-nowrap bg-elevated px-1 rounded">{pin}</span>
            </div>
          ))}
        </div>
      )}

      {leftPins.length > 0 ? (
        <div className="flex flex-col justify-evenly items-start py-2 z-10 w-auto min-w-[32px] relative relative-handles-left">
          {leftPins.map(pin => (
            <div key={pin} className="relative flex items-center w-full group py-1 h-6">
              <Handle 
                type="source" 
                position={Position.Left} 
                id={pin} 
                className="!w-3 !h-3 !bg-blue-400 !border !border-slate-800 !m-0 !min-w-0 !min-h-0 absolute opacity-20 hover:opacity-100 pointer-events-auto transition-opacity z-50 cursor-crosshair"
                style={{ top: '50%', left: 0, transform: 'translate(-50%, -50%)' }}
              />
              <span className="text-[10px] text-slate-300 whitespace-nowrap px-1 z-10 font-bold ml-1 rounded" style={{ backgroundColor: bgColor }}>{pin}</span>
            </div>
          ))}
        </div>
      ) : <div className="w-4" />}

      {/* Center Content */}
      <div className="flex-1 flex items-center justify-center p-4 min-w-[80px]">
        <div className="text-slate-100/90 font-bold tracking-widest text-sm text-center break-words pointer-events-none flex flex-col items-center gap-1.5">
          {IconCmp && <IconCmp className="w-8 h-8 opacity-80" />}
          <span>{data.name}</span>
          {(data as any).value && (
            <span className="text-[10px] text-slate-400 font-medium tracking-normal -mt-0.5">{(data as any).value}</span>
          )}
        </div>
      </div>

      {/* Right Pins */}
      {rightPins.length > 0 ? (
        <div className="flex flex-col justify-evenly items-end py-2 z-10 w-auto min-w-[32px] relative relative-handles-right">
          {rightPins.map(pin => (
            <div key={pin} className="relative flex items-center justify-end w-full group py-1 h-6">
              <span className="text-[10px] text-slate-300 whitespace-nowrap px-1 z-10 font-bold mr-[2px] rounded" style={{ backgroundColor: bgColor }}>{pin}</span>
              <Handle 
                type="source" 
                position={Position.Right} 
                id={pin} 
                className="!w-3 !h-3 !bg-blue-400 !border !border-slate-800 !m-0 !min-w-0 !min-h-0 absolute opacity-20 hover:opacity-100 pointer-events-auto transition-opacity z-50 cursor-crosshair"
                style={{ top: '50%', right: 0, transform: 'translate(50%, -50%)' }}
              />
            </div>
          ))}
        </div>
      ) : <div className="w-4" />}
    </div>
  );
}
