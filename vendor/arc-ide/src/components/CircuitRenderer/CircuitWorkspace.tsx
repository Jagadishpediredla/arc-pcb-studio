import React, { useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react';
import {
  ReactFlow,
  Controls,
  Background,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  ConnectionMode,
  Node,
  Edge,
  NodeChange,
  EdgeChange,
  Connection,
  ReactFlowProvider,
  useReactFlow,
  useOnSelectionChange,
  MarkerType,
  BackgroundVariant
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { ComponentNode } from './subcomponents/ComponentNode';
import { CustomEdge } from './subcomponents/CustomEdge';
import { CircuitState, ComponentState } from './types';
import { getLayoutedElements } from './lib/layout';
import { InlineTooltip } from '../Common/InlineTooltip';

export function normalizeCircuitSpec(raw: any): CircuitState {
  if (!raw || typeof raw !== 'object') {
    return { cmps: [], nets: [] };
  }

  // Already standard CircuitState
  if (Array.isArray(raw.cmps) && Array.isArray(raw.nets)) {
    const cmps = raw.cmps.map((c: any) => ({
      ...c,
      iconName: c.iconName || 'Cpu',
    }));
    return { ...raw, cmps };
  }

  const cmps: ComponentState[] = [];
  const rawComps = Array.isArray(raw.components) ? raw.components : Array.isArray(raw.c) ? raw.c : [];
  const rawConns = Array.isArray(raw.connections) ? raw.connections : [];
  const rawNets = raw.nets || raw.n;

  const getIconForType = (type: string, name: string): string => {
    const s = `${type} ${name}`.toLowerCase();
    if (/mcu|microcontroller|esp32|arduino|stm32|processor/i.test(s)) return 'Cpu';
    if (/sensor|bme|temp|humidity|gyro|accel/i.test(s)) return 'Gauge';
    if (/transceiver|rs485|can|max485|uart/i.test(s)) return 'Radio';
    if (/led|light|display|screen|oled/i.test(s)) return 'Lightbulb';
    if (/resistor|pull-up|termination/i.test(s)) return 'Zap';
    if (/capacitor/i.test(s)) return 'BatteryCharging';
    if (/connector|terminal|screw|field/i.test(s)) return 'Cable';
    if (/motor|driver/i.test(s)) return 'RotateCw';
    return 'Box';
  };

  rawComps.forEach((comp: any, idx: number) => {
    if (!comp) return;
    if (Array.isArray(comp)) {
      const id = String(comp[0]);
      const rawKind = String(comp[1] || 'module');
      const kindUpper = rawKind.toUpperCase();
      const valOrOpts = comp[2];
      const opts = typeof valOrOpts === 'object' && valOrOpts !== null ? valOrOpts : {};
      const valueStr = typeof valOrOpts === 'string' || typeof valOrOpts === 'number' ? String(valOrOpts) : (opts.value ? String(opts.value) : '');

      const pins: string[] = [];

      // Passives & discrete components
      if (['R', 'RES', 'RESISTOR', 'POT', 'FUSE', 'L', 'IND'].includes(kindUpper)) {
        pins.push('1', '2');
      } else if (['C', 'CAP', 'CAPACITOR', 'CP'].includes(kindUpper)) {
        pins.push('+:pwr', '-:gnd');
      } else if (['D', 'DIODE', 'LED', 'ZENER'].includes(kindUpper)) {
        pins.push('A', 'K:gnd');
      } else if (['GND', 'GROUND'].includes(kindUpper)) {
        pins.push('0:gnd');
      } else if (['VCC', 'DC', 'PWR', 'POWER', '3V3', '5V'].includes(kindUpper)) {
        pins.push('0:pwr');
      } else if (rawKind.startsWith('BLOCK:') || opts.block || raw.blocks) {
        // Resolve from blocks array
        const blockId = rawKind.replace(/^BLOCK:/i, '').trim().toLowerCase();
        const blockDef = (raw.blocks || []).find((b: any) => String(b.id || b.name).toLowerCase() === blockId);
        const blockPins = opts.pins || blockDef?.pins || [];
        if (Array.isArray(blockPins)) {
          blockPins.forEach((p: any) => {
            const pName = typeof p === 'string' ? p : (p.id || p.name);
            let tag = '';
            if (/vcc|vdd|3v3|5v|vin|power/i.test(pName)) tag = ':pwr';
            else if (/gnd|ground/i.test(pName)) tag = ':gnd';
            pins.push(`${pName}${tag}`);
          });
        }
      } else if (Array.isArray(opts.pins)) {
        opts.pins.forEach((p: any) => {
          const pName = typeof p === 'string' ? p : (p.id || p.name);
          let tag = '';
          if (/vcc|vdd|3v3|5v|vin|power/i.test(pName)) tag = ':pwr';
          else if (/gnd|ground/i.test(pName)) tag = ':gnd';
          pins.push(`${pName}${tag}`);
        });
      }

      const isPassive = ['R', 'C', 'L', 'D', 'LED', 'GND', 'VCC'].some(k => kindUpper.startsWith(k));

      cmps.push({
        name: id,
        iconName: getIconForType(rawKind, id),
        pins: pins.length > 0 ? pins : ['1', '2'],
        wid: isPassive ? 120 : (/mcu/i.test(rawKind) ? 190 : 160),
        hgt: isPassive ? 80 : 120,
        shp: isPassive ? 'module' : (/mcu|ic/i.test(rawKind) ? 'chip' : 'module'),
        value: valueStr,
      } as any);
      return;
    }

    const id = comp.id || comp.name || `C${idx + 1}`;
    const type = comp.type || 'module';
    const pinsObj = comp.pins || {};
    const pinList: string[] = [];

    if (Array.isArray(pinsObj)) {
      pinsObj.forEach((p: any) => pinList.push(typeof p === 'string' ? p : (p.id || p.name)));
    } else if (typeof pinsObj === 'object') {
      Object.entries(pinsObj).forEach(([pinKey, pinVal]: [string, any]) => {
        let tag = '';
        if (typeof pinVal === 'object' && pinVal !== null) {
          if (pinVal.dir === 'power' || /vcc|vdd|3v3|5v|vin/i.test(pinKey)) tag = ':pwr';
          else if (/gnd|ground/i.test(pinKey)) tag = ':gnd';
          else if (pinVal.signal) tag = `:${pinVal.signal}`;
        } else {
          if (/vcc|vdd|3v3|5v|vin/i.test(pinKey)) tag = ':pwr';
          else if (/gnd|ground/i.test(pinKey)) tag = ':gnd';
        }
        pinList.push(`${pinKey}${tag}`);
      });
    }

    cmps.push({
      name: id,
      iconName: getIconForType(type, id),
      pins: pinList,
      wid: /microcontroller|mcu/i.test(type) ? 180 : 150,
      hgt: 120,
      shp: /microcontroller|ic|line_transceiver|sensor/i.test(type) ? 'chip' : 'module',
    });
  });

  if (Array.isArray(raw.external_connectors)) {
    raw.external_connectors.forEach((conn: any) => {
      cmps.push({
        name: conn.id || 'FIELD_BUS',
        iconName: 'Cable',
        pins: Array.isArray(conn.pins) ? conn.pins : ['A', 'B', 'GND:gnd'],
        wid: 150,
        hgt: 100,
        shp: 'module',
      });
    });
  }

  const netsMap = new Map<string, string[]>();

  rawConns.forEach((conn: any, idx: number) => {
    const parseEp = (ep: any): string | null => {
      if (!ep) return null;
      if (typeof ep === 'string') return ep;
      const c = ep.comp || ep.component || ep.connector || ep.id;
      const p = ep.pin || ep.pinId || ep.name;
      if (c && p) return `${c}.${p}`;
      return null;
    };
    const f = parseEp(conn.from);
    const t = parseEp(conn.to);
    if (f && t) {
      const netKey = conn.bus ? `${conn.bus}_${idx}` : `NET_${idx}`;
      const existing = netsMap.get(netKey) || [];
      existing.push(f, t);
      netsMap.set(netKey, existing);
    }
  });

  rawComps.forEach((comp: any) => {
    const id = comp.id || comp.name;
    if (comp.pins && typeof comp.pins === 'object' && !Array.isArray(comp.pins)) {
      Object.entries(comp.pins).forEach(([pId, pData]: [string, any]) => {
        if (pData && typeof pData === 'object' && pData.net) {
          const list = netsMap.get(pData.net) || [];
          list.push(`${id}.${pId}`);
          netsMap.set(pData.net, list);
        }
      });
    }
  });

  if (Array.isArray(rawNets)) {
    rawNets.forEach((netArr: any[], idx: number) => {
      if (Array.isArray(netArr) && netArr.length >= 2) {
        netsMap.set(`RAW_NET_${idx}`, netArr);
      }
    });
  } else if (rawNets && typeof rawNets === 'object') {
    Object.entries(rawNets).forEach(([netName, netArr]) => {
      if (Array.isArray(netArr) && netArr.length >= 2) {
        netsMap.set(netName, netArr as string[]);
      }
    });
  }

  const nets: string[][] = [];
  const seenNets = new Set<string>();
  netsMap.forEach((eps) => {
    const unique = Array.from(new Set(eps)).sort();
    if (unique.length >= 2) {
      const key = unique.join('|');
      if (!seenNets.has(key)) {
        seenNets.add(key);
        nets.push(unique);
      }
    }
  });

  return { cmps, nets };
}


function getEdgeColor(sourceHandle: string | null, targetHandle: string | null): string {
  const p1 = (sourceHandle || '').toLowerCase();
  const p2 = (targetHandle || '').toLowerCase();

  if (/vcc|vdd|5v|3v3|3\.3v|vin|pwr|\+/i.test(p1) || /vcc|vdd|5v|3v3|3\.3v|vin|pwr|\+/i.test(p2)) return '#ef4444'; // red
  if (/gnd|vss|-/i.test(p1) || /gnd|vss|-/i.test(p2)) return '#10b981'; // emerald
  if (/sda|scl|rx|tx|mosi|miso|sck/i.test(p1) || /sda|scl|rx|tx|mosi|miso|sck/i.test(p2)) return '#3b82f6'; // blue
  if (/a\d+|d\d+/i.test(p1) || /a\d+|d\d+/i.test(p2)) return '#eab308'; // yellow
  return '#94a3b8'; // slate
}

const getComponentPins = (comp: any) => {
  const raw: string[] = [];
  const types: Record<string, string> = {};
  if (Array.isArray(comp.pins)) {
    comp.pins.forEach((p: string) => {
      const [name, type] = p.split(':');
      const trimmedName = name.trim();
      raw.push(trimmedName);
      if (type) types[trimmedName] = type.trim().toLowerCase();
    });
  } else if (comp.pins && typeof comp.pins === 'object') {
    Object.entries(comp.pins).forEach(([type, pins]) => {
      if (Array.isArray(pins)) {
        pins.forEach((pin: any) => {
          const trimmedPin = String(pin).trim();
          raw.push(trimmedPin);
          types[trimmedPin] = type.toLowerCase();
        });
      }
    });
  }
  return { raw, types };
};

const isPowerPinStr = (pin: string, circuit?: CircuitState, compName?: string) => {
  if (circuit && compName) {
    const comp = circuit.cmps.find(c => c.name === compName);
    if (comp) {
      const { types } = getComponentPins(comp);
      if (types[pin] === 'pwr') return true;
    }
  }
  const p = (pin || '').toLowerCase();
  return /vcc|vdd|5v|3v3|3\.3v|vin|pwr|vmot/i.test(pin || '') || p === '+' || p === '+12v';
};

const isGroundPinStr = (pin: string, circuit?: CircuitState, compName?: string) => {
  if (circuit && compName) {
    const comp = circuit.cmps.find(c => c.name === compName);
    if (comp) {
      const { types } = getComponentPins(comp);
      if (types[pin] === 'gnd') return true;
    }
  }
  const p = (pin || '').toLowerCase();
  return /gnd|vss/i.test(pin || '') || p === '-';
};

const isDataPinStr = (pin: string, circuit?: CircuitState, compName?: string) => {
  if (circuit && compName) {
    const comp = circuit.cmps.find(c => c.name === compName);
    if (comp) {
      const { types } = getComponentPins(comp);
      if (types[pin] === 'data') return true;
    }
  }
  return /sda|scl|rx|tx|mosi|miso|sck|can|usb/i.test(pin);
};

export function validateCircuit(c: CircuitState) {
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    const compPins = new Map<string, Set<string>>();
    c.cmps.forEach((comp) => {
      if (!comp.iconName) errors.push(`Component '${comp.name}' is missing iconName.`);
      
      const { raw: allPins } = getComponentPins(comp);

      if (allPins.length === 0) {
        errors.push(`Component '${comp.name}' has no pins.`);
      }
      const pins = new Set<string>();
      allPins.forEach((p) => {
         pins.add(p.trim());
      });
      compPins.set(comp.name, pins);
    });

    const usedPins = new Set<string>();
    c.nets.forEach((net, idx) => {
      if (!Array.isArray(net) || net.length < 2) {
        errors.push(`Net ${idx} has fewer than 2 connections.`);
      }
      net?.forEach(conn => {
        usedPins.add(conn);
        const [compName, pinName] = conn.split('.');
        if (!compName || !pinName) {
          errors.push(`Net ${idx} connection '${conn}' is malformed.`);
        } else if (!compPins.has(compName)) {
          errors.push(`Net ${idx} refers to missing component '${compName}'.`);
        } else if (!compPins.get(compName)!.has(pinName)) {
          errors.push(`Net ${idx} refers to missing pin '${pinName}' on component '${compName}'.`);
        }
      });
    });

    compPins.forEach((pins, compName) => {
      pins.forEach(p => {
         const fqn = `${compName}.${p}`;
         if (!usedPins.has(fqn)) {
           warnings.push(`Unused pin detected: ${fqn}`);
         }
      });
    });
  } catch(e) {
     errors.push(`Schema validation crash: ${(e as any).message}`);
  }
  return { errors, warnings };
}

export function FlowCanvas({ 
  circuit, 
  setCircuit,
  activeCircuitPath,
  embedded = false,
  allowWheelZoom = true
}: { 
  circuit: CircuitState, 
  setCircuit: (c: CircuitState) => void,
  activeCircuitPath: string | null,
  embedded?: boolean,
  allowWheelZoom?: boolean
}) {
  const { fitView, zoomIn, zoomOut, setViewport } = useReactFlow();
  const containerRef = useRef<HTMLDivElement>(null);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const w = el.clientWidth || el.getBoundingClientRect().width;
      const h = el.clientHeight || el.getBoundingClientRect().height;
      if (w > 0 && h > 0) {
        setIsReady(true);
      }
    };

    updateSize();

    const ro = new ResizeObserver(() => {
      updateSize();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  
  const nodeTypes = React.useMemo(() => ({
    component: ComponentNode,
  }), []);

  const edgeTypes = React.useMemo(() => ({
    custom: CustomEdge,
  }), []);

  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);

  // Memoize node and edge generation for industrial performance
  const { flowNodes: initialNodes, flowEdges: initialEdges } = React.useMemo(() => {
    const powerNets = new Map<string, string>();
    const groundNets = new Set<string>();

    circuit.nets.forEach(net => {
      const hasPower = net.some(n => isPowerPinStr(n.split('.')[1], circuit, n.split('.')[0]));
      const hasGround = net.some(n => isGroundPinStr(n.split('.')[1], circuit, n.split('.')[0]));
      
      if (hasPower) {
        const powerLabelFull = net.find(n => isPowerPinStr(n.split('.')[1], circuit, n.split('.')[0]))!;
        const powerLabel = powerLabelFull.split('.')[1];
        net.forEach(n => powerNets.set(n, powerLabel));
      } else if (hasGround) {
        net.forEach(n => groundNets.add(n));
      }
    });

    const fNodes: Node[] = circuit.cmps.map(comp => {
      const connectedPowerPins: Record<string, string> = {};
      const connectedGroundPins: string[] = [];
      const { raw: allPins } = getComponentPins(comp);

      allPins.forEach(pin => {
        const pId = `${comp.name}.${pin}`;
        if (powerNets.has(pId)) connectedPowerPins[pin] = powerNets.get(pId)!;
        if (groundNets.has(pId)) connectedGroundPins.push(pin);
      });

      // Prioritize component-stored position; otherwise start from origin and let layout handle first paint.
      const position = (comp as any).x !== undefined && (comp as any).y !== undefined
        ? { x: (comp as any).x, y: (comp as any).y }
        : { x: 0, y: 0 };

      return {
        id: comp.name,
        type: 'component',
        position,
        data: { 
          ...comp, 
          connectedPowerPins, 
          connectedGroundPins,
          sourcePath: activeCircuitPath
        }
      };
    });

    const generatedEdges: any[] = [];
    const getPinDirRank = (pinName: string) => {
      const lower = (pinName || '').toLowerCase();
      if (/rx|miso/i.test(lower)) return 2;
      if (/tx|mosi|scl|sck/i.test(lower)) return 0; 
      return 1;
    };

    const getComponentRank = (compName: string) => {
      const name = compName.toLowerCase();
      if (/(power|battery|charger|12v|5v|3v3|boost|buck|tp4056)/.test(name)) return 0;
      if (/(sensor|button|switch|gps|bme|mpu|mic|keypad|potentiometer|ldr)/.test(name)) return 1;
      if (/(esp|arduino|pico|mcu|board|mega|nano|uno|pi)/.test(name)) return 2;
      if (/(driver|amplifier|shift|multiplexer)/.test(name)) return 3;
      if (/(display|oled|tft|lcd|led|motor|servo|buzzer|speaker|relay)/.test(name)) return 4;
      return 2;
    };

    circuit.nets.forEach((origNet, netIndex) => {
      if (origNet.some(n => isPowerPinStr(n.split('.')[1], circuit, n.split('.')[0])) || origNet.some(n => isGroundPinStr(n.split('.')[1], circuit, n.split('.')[0]))) {
         return;
      }

      const net = [...origNet].sort((a, b) => {
        const [aComp, aPin] = a.split('.');
        const [bComp, bPin] = b.split('.');
        const dirDiff = getPinDirRank(aPin) - getPinDirRank(bPin);
        if (dirDiff !== 0) return dirDiff;
        return getComponentRank(aComp) - getComponentRank(bComp);
      });

      if (net.length < 2) return;
      const source = net[0];
      const [sourceComp, sourcePin] = source.split('.');

      for (let i = 1; i < net.length; i++) {
        const target = net[i];
        const [targetComp, targetPin] = target.split('.');
        generatedEdges.push({
          sourceComp, sourcePin, targetComp, targetPin,
          id: netIndex + '-' + i,
          isData: isDataPinStr(sourcePin, circuit, sourceComp) || isDataPinStr(targetPin, circuit, targetComp),
          net: origNet
        });
      }
    });

    // Deduplicate physical connections across nets to prevent duplicate overlapping wires
    const seenConnections = new Set<string>();
    const uniqueGeneratedEdges: typeof generatedEdges = [];

    generatedEdges.forEach((conn) => {
      const endA = `${conn.sourceComp}.${conn.sourcePin}`;
      const endB = `${conn.targetComp}.${conn.targetPin}`;
      const connSignature = [endA, endB].sort().join('<->');

      if (!seenConnections.has(connSignature)) {
        seenConnections.add(connSignature);
        uniqueGeneratedEdges.push(conn);
      }
    });

    const edgeIdCount = new Map<string, number>();
    const pairCount = new Map<string, number>();

    const fEdges: Edge[] = uniqueGeneratedEdges.map((conn) => {
      const baseEdgeId = `${conn.sourceComp}.${conn.sourcePin}->${conn.targetComp}.${conn.targetPin}`;
      const occurrence = (edgeIdCount.get(baseEdgeId) || 0) + 1;
      edgeIdCount.set(baseEdgeId, occurrence);
      const edgeId = occurrence === 1 ? baseEdgeId : `${baseEdgeId}_${occurrence}`;

      const edgeColor = getEdgeColor(conn.sourcePin, conn.targetPin);
      const pairId = [conn.sourceComp, conn.targetComp].sort().join('-');
      const count = pairCount.get(pairId) || 0;
      pairCount.set(pairId, count + 1);

      const lane = Math.floor((count + 1) / 2);
      const direction = count % 2 === 0 ? 1 : -1;
      
      return {
        id: edgeId,
        source: conn.sourceComp,
        sourceHandle: conn.sourcePin,
        target: conn.targetComp,
        targetHandle: conn.targetPin,
        type: 'custom',
        animated: conn.isData,
        data: { 
          offsetX: count === 0 ? 0 : direction * (lane * 35), 
          offsetY: count === 0 ? 0 : direction * (lane * 35),
          sourcePath: activeCircuitPath,
          net: conn.net,
          sourceHandle: conn.sourcePin,
          targetHandle: conn.targetPin
        },
        markerEnd: { type: MarkerType.ArrowClosed, color: edgeColor },
        style: { stroke: edgeColor, strokeWidth: 2 }
      };
    });

    return { flowNodes: fNodes, flowEdges: fEdges };
  }, [circuit]);

  // Sync state and handle layout as a side effect
  useLayoutEffect(() => {
    let finalNodes = initialNodes;
    let finalEdges = initialEdges;

    // Only perform auto-layout if ALL nodes are at (0,0), indicating a fresh diagram
    const needsLayout = finalNodes.length > 0 && finalNodes.every(n => n.position.x === 0 && n.position.y === 0);
    if (needsLayout) {
      const layouted = getLayoutedElements(finalNodes, finalEdges);
      finalNodes = layouted.nodes;
      finalEdges = layouted.edges;
    }
    
    setNodes(finalNodes);
    setEdges(finalEdges);
  }, [initialNodes, initialEdges]);

  // Viewport persistence & Auto-fit on active diagram change
  useEffect(() => {
    if (!isReady) return;
    if (!embedded && circuit.viewport) {
      setViewport(circuit.viewport);
    } else {
      const timer = setTimeout(() => {
        fitView({ padding: embedded ? 0.16 : 0.25, duration: 300 });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [activeCircuitPath, isReady, embedded, initialNodes.length, initialEdges.length]);

  // Keyboard zoom controls (Ctrl/Cmd + Plus/Minus/0)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') {
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          zoomIn({ duration: 150 });
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          zoomOut({ duration: 150 });
        } else if (e.key === '0') {
          e.preventDefault();
          fitView({ padding: 0.25, duration: 250 });
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [zoomIn, zoomOut, fitView]);

  const onMoveEnd = useCallback((event: any, viewport: { x: number, y: number, zoom: number }) => {
    setCircuit({ ...circuit, viewport });
  }, [circuit, setCircuit]);

  const onNodesChange = useCallback((changes: NodeChange<Node>[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const onNodeDragStop = useCallback((event: any, node: Node) => {
    const nextCmps = circuit.cmps.map(c => {
      if (c.name === node.id) {
        return { ...c, x: node.position.x, y: node.position.y };
      }
      return c;
    });
    setCircuit({ ...circuit, cmps: nextCmps });
  }, [circuit, setCircuit]);

  const onEdgesChange = useCallback((changes: EdgeChange<Edge>[]) => {
    setEdges((eds) => applyEdgeChanges(changes, eds));
    const deletedEdges = changes.filter(c => c.type === 'remove');
    if (deletedEdges.length > 0) {
      const nextNets = [...circuit.nets];
      deletedEdges.forEach(de => {
        const [sourcePart, rawTargetPart] = de.id.split('->');
        const targetPart = rawTargetPart ? rawTargetPart.split('_')[0] : '';
        if (sourcePart && targetPart) {
           for (let idx = 0; idx < nextNets.length; idx++) {
              if (nextNets[idx].includes(sourcePart) && nextNets[idx].includes(targetPart)) {
                 nextNets[idx] = nextNets[idx].filter(n => n !== targetPart);
                 if (nextNets[idx].length < 2) nextNets.splice(idx, 1);
                 break;
              }
           }
        }
      });
      setCircuit({ ...circuit, nets: nextNets });
    }
  }, [circuit, setCircuit]);

  const onConnect = useCallback((params: Connection) => {
    setEdges((eds) => addEdge(params, eds));
    if (params.source && params.sourceHandle && params.target && params.targetHandle) {
      const sourceStr = `${params.source}.${params.sourceHandle}`;
      const targetStr = `${params.target}.${params.targetHandle}`;
      const nextNets = [...circuit.nets];
      let sourceNetIdx = nextNets.findIndex(net => net.includes(sourceStr));
      let targetNetIdx = nextNets.findIndex(net => net.includes(targetStr));

      if (sourceNetIdx >= 0 && targetNetIdx >= 0 && sourceNetIdx !== targetNetIdx) {
         nextNets[sourceNetIdx] = [...new Set([...nextNets[sourceNetIdx], ...nextNets[targetNetIdx]])];
         nextNets.splice(targetNetIdx, 1);
      } else if (sourceNetIdx >= 0) {
         nextNets[sourceNetIdx].push(targetStr);
      } else if (targetNetIdx >= 0) {
         nextNets[targetNetIdx].push(sourceStr);
      } else {
         nextNets.push([sourceStr, targetStr]);
      }
      setCircuit({ ...circuit, nets: nextNets });
    }
  }, [circuit, setCircuit]);

  const { errors, warnings } = React.useMemo(() => validateCircuit(circuit), [circuit]);

  // Focus Mode: Dimming unconnected elements
  const [selectedNodes, setSelectedNodes] = useState<string[]>([]);
  const [selectedEdges, setSelectedEdges] = useState<string[]>([]);

  useOnSelectionChange({
    onChange: ({ nodes: selectedNds, edges: selectedEds }) => {
      setSelectedNodes(selectedNds.map(n => n.id));
      setSelectedEdges(selectedEds.map(e => e.id));
    },
  });

  const processedNodes = React.useMemo(() => {
    if (selectedNodes.length === 0 && selectedEdges.length === 0) return nodes;
    
    const highlightedNodes = new Set<string>(selectedNodes);
    const highlightedEdges = new Set<string>(selectedEdges);

    // If node selected, highlight connected edges and their other nodes
    selectedNodes.forEach(nodeId => {
      edges.forEach(edge => {
        if (edge.source === nodeId || edge.target === nodeId) {
          highlightedEdges.add(edge.id);
          highlightedNodes.add(edge.source);
          highlightedNodes.add(edge.target);
        }
      });
    });

    // If edge selected, highlight its nodes
    selectedEdges.forEach(edgeId => {
      const edge = edges.find(e => e.id === edgeId);
      if (edge) {
        highlightedNodes.add(edge.source);
        highlightedNodes.add(edge.target);
      }
    });

    return nodes.map(node => ({
      ...node,
      data: {
        ...node.data,
        isDimmed: !highlightedNodes.has(node.id)
      }
    }));
  }, [nodes, edges, selectedNodes, selectedEdges]);

  const processedEdges = React.useMemo(() => {
    if (selectedNodes.length === 0 && selectedEdges.length === 0) return edges;

    const highlightedEdges = new Set<string>(selectedEdges);
    
    selectedNodes.forEach(nodeId => {
      edges.forEach(edge => {
        if (edge.source === nodeId || edge.target === nodeId) {
          highlightedEdges.add(edge.id);
        }
      });
    });

    return edges.map(edge => ({
      ...edge,
      data: {
        ...edge.data,
        isDimmed: !highlightedEdges.has(edge.id)
      }
    }));
  }, [nodes, edges, selectedNodes, selectedEdges]);

  const handleReLayoutAndFit = () => {
    const layouted = getLayoutedElements(nodes, edges);
    setNodes(layouted.nodes);
    setEdges(layouted.edges);
    setTimeout(() => fitView({ padding: 0.3, duration: 800 }), 50);
  };

  const onPaneClick = useCallback(() => {
    setSelectedNodes([]);
    setSelectedEdges([]);
  }, []);

  return (
    <div ref={containerRef} className="flex-1 w-full relative h-full bg-[#0D0B14]" style={{ width: '100%', height: '100%' }}>
      <style>{`
        .react-flow__pane {
          cursor: grab !important;
        }
        .react-flow__pane:active {
          cursor: grabbing !important;
        }
        .react-flow__edge-interaction {
          cursor: pointer !important;
        }
        .react-flow__node {
          cursor: default !important;
        }
        .react-flow__node div[cursor="pointer"], 
        .react-flow__node .cursor-pointer {
          cursor: pointer !important;
        }
      `}</style>
      {isReady && (
        <ReactFlow
          style={{ width: '100%', height: '100%' }}
          nodes={processedNodes}
          edges={processedEdges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          onMoveEnd={onMoveEnd}
          onConnect={onConnect}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionMode={ConnectionMode.Loose}
          snapToGrid={true}
          snapGrid={[5, 5]}
          zoomOnScroll={allowWheelZoom}
          zoomOnPinch={true}
          panOnScroll={false}
          panOnDrag={true}
          preventScrolling={allowWheelZoom}
          zoomOnDoubleClick={true}
          minZoom={0.1}
          maxZoom={4}
          onPaneClick={onPaneClick}
        >
          <Background color="#1e1e2e" variant={BackgroundVariant.Dots} />
        </ReactFlow>
      )}

      {/* HUD Panel - Perfectly Balanced Scale */}
      {/* JSON CONNECTION MANAGER OVERLAY HUD */}
      <div className="absolute top-4 left-4 z-50 flex flex-col gap-2 pointer-events-none">


        {/* Connection Inspector: Minimalistic Text Overlay */}
        {selectedNodes.length === 1 && (
          <div className="pointer-events-auto mt-1 max-w-[200px]">
            <div className="flex flex-col gap-1.5 opacity-60 hover:opacity-100 transition-opacity">
              {edges.filter(e => e.source === selectedNodes[0] || e.target === selectedNodes[0]).map((edge, i) => {
                const isSource = edge.source === selectedNodes[0];
                const peer = isSource ? edge.target : edge.source;
                const myPin = isSource ? edge.sourceHandle : edge.targetHandle;
                const peerPin = isSource ? edge.targetHandle : edge.sourceHandle;
                
                return (
                  <div key={i} className="flex items-center gap-2 text-[9px] font-medium tracking-tight whitespace-nowrap">
                    <span className="text-primary/80 w-8 truncate text-right font-bold">{myPin}</span>
                    <span className="text-white/20">→</span>
                    <span className="text-emerald-400/80 w-8 truncate font-bold">{peerPin}</span>
                    <span className="text-slate-500 truncate w-24">({peer})</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {!embedded && errors.length > 0 && (
          <div className="bg-red-500/10 backdrop-blur-md text-red-400 p-2.5 rounded-xl shadow-2xl pointer-events-auto border border-red-500/20 overflow-y-auto max-h-48 max-w-[240px] scale-90 origin-top-left group/issues">
            <h3 className="font-bold text-[10px] flex items-center justify-between mb-1.5 uppercase tracking-wider">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[14px]">error</span>
                Issues ({errors.length})
              </div>
              <button 
                onClick={(e) => {
                  e.stopPropagation();
                  window.dispatchEvent(new CustomEvent('mention-to-ai', {
                    detail: {
                      type: 'circuit-issues',
                      label: `Issues (${errors.length})`,
                      path: activeCircuitPath,
                      content: `Circuit Validation Issues in ${activeCircuitPath || 'current diagram'}:\n${errors.map(err => `- ${err}`).join('\n')}`,
                      metadata: {
                        errors: errors,
                        source: 'circuit-workspace-issues'
                      }
                    }
                  }));
                }}
                className="w-5 h-5 flex items-center justify-center rounded-md bg-primary/20 hover:bg-primary/40 text-primary hover:text-white transition-all active:scale-90"
                title="Tag issues for AI"
              >
                <span className="material-symbols-outlined text-[12px]">auto_awesome</span>
              </button>
            </h3>
            <ul className="text-[9px] space-y-1 list-none pl-0 leading-tight opacity-80 font-medium">
              {errors.map((e, i) => <li key={i} className="flex gap-2"><span className="text-red-500/50">•</span>{e}</li>)}
            </ul>
          </div>
        )}
      </div>

      {/* Compact Zoom/Fit Controls for Embedded Chat & Fullscreen */}
      {embedded && (
        <div className="absolute bottom-3 right-3 z-40 flex items-center gap-0.5 bg-[#161B24] rounded-lg p-1 shadow-[0_6px_18px_rgba(0,0,0,0.5)] border-0">
          <button
            type="button"
            onClick={() => zoomIn({ duration: 150 })}
            className="w-6 h-6 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover flex items-center justify-center border-0 bg-transparent cursor-pointer transition-colors"
            title="Zoom In"
            aria-label="Zoom In"
          >
            <span className="material-symbols-outlined text-[15px]">zoom_in</span>
          </button>
          <button
            type="button"
            onClick={() => zoomOut({ duration: 150 })}
            className="w-6 h-6 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover flex items-center justify-center border-0 bg-transparent cursor-pointer transition-colors"
            title="Zoom Out"
            aria-label="Zoom Out"
          >
            <span className="material-symbols-outlined text-[15px]">zoom_out</span>
          </button>
          <button
            type="button"
            onClick={() => fitView({ padding: 0.16, duration: 250 })}
            className="w-6 h-6 rounded-md text-text-secondary hover:text-text-primary hover:bg-elevated-hover flex items-center justify-center border-0 bg-transparent cursor-pointer transition-colors"
            title="Fit to View"
            aria-label="Fit to View"
          >
            <span className="material-symbols-outlined text-[15px]">fit_screen</span>
          </button>
        </div>
      )}

      {/* Minimal Quick Actions HUD (Ask Arc) */}
      {!embedded && (selectedNodes.length > 0 || selectedEdges.length > 0) && (
        <div className="absolute bottom-6 right-6 z-50 animate-in slide-in-from-right-4 duration-300">
          <div className="bg-[#1e1e2e]/80 backdrop-blur-xl border border-white/10 rounded-full shadow-2xl flex items-center p-1 px-3 gap-3">
             <div className="flex items-center gap-2 pr-2 border-r border-white/10">
                <span className="material-symbols-outlined text-[14px] text-primary">data_object</span>
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">
                  {selectedNodes.length + selectedEdges.length} Selected
                </span>
             </div>
             <button
              onClick={(e) => {
                e.stopPropagation();
                // If nodes selected, prioritize the first one for now (matching legacy behavior)
                // or we could tag all. Let's tag the primary one.
                if (selectedNodes.length > 0) {
                  const node = nodes.find(n => n.id === selectedNodes[0]);
                  if (node) {
                    const data = node.data;
                    window.dispatchEvent(new CustomEvent('mention-to-ai', {
                      detail: {
                        type: 'circuit-component',
                        label: data.name,
                        path: data.sourcePath,
                        content: `Component: ${data.name}\nSource: ${data.sourcePath || 'Unknown'}\nType: ${data.shp || 'Standard'}`,
                        metadata: {
                          componentName: data.name,
                          source: 'circuit-diagram'
                        }
                      }
                    }));
                  }
                } else if (selectedEdges.length > 0) {
                  const edge = edges.find(e => e.id === selectedEdges[0]);
                  if (edge) {
                    const data = edge.data;
                    const label = `${data.sourceHandle} → ${data.targetHandle}`;
                    window.dispatchEvent(new CustomEvent('mention-to-ai', {
                      detail: {
                        type: 'circuit-connection',
                        label: label,
                        path: data.sourcePath,
                        content: `Connection: ${JSON.stringify(data.net)}\nSource: ${data.sourcePath || 'Unknown'}`,
                        metadata: {
                          net: data.net,
                          source: 'circuit-diagram'
                        }
                      }
                    }));
                  }
                }
              }}
              className="flex items-center gap-1.5 py-1.5 hover:text-primary-bright transition-colors text-primary text-[10px] font-black uppercase tracking-tighter"
            >
              <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
              Ask Arc
            </button>
            <button
               onClick={() => {
                  setSelectedNodes([]);
                  setSelectedEdges([]);
               }}
               className="flex items-center justify-center w-6 h-6 rounded-full hover:bg-white/5 text-white/20 hover:text-white transition-all"
            >
               <span className="material-symbols-outlined text-[14px]">close</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

import { localADK } from '../../services/local_adk';

export interface CircuitFile {
  name: string;
  path: string;
  displayName: string;
  data?: CircuitState;
}

export function formatDiagramName(filename: string): string {
  const clean = filename.replace(/\.(circuit\.)?json$/i, '');
  return clean
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[\-_\s]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export default function CircuitWorkspace({ 
  content, 
  onUpdate,
  projectPath
}: { 
  content: string, 
  onUpdate?: (newContent: string) => void,
  projectPath?: string
}) {
  const [circuit, setCircuit] = useState<CircuitState>(() => {
    try {
      if (content && content.trim() !== '') {
        return normalizeCircuitSpec(JSON.parse(content));
      }
    } catch (e) {
      console.warn('[CircuitWorkspace] Failed to parse initial content:', e);
    }
    return { cmps: [], nets: [] };
  });

  const [availableCircuits, setAvailableCircuits] = useState<CircuitFile[]>([]);
  const [activeCircuitPath, setActiveCircuitPath] = useState<string | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const isLoaded = useRef(false);

  // Close menu on click outside
  useEffect(() => {
    if (!isMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        menuRef.current && 
        !menuRef.current.contains(e.target as any) && 
        !triggerRef.current?.contains(e.target as any)
      ) {
        setIsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isMenuOpen]);

  // Load list of available circuits from specs folder
  useEffect(() => {
    if (projectPath) {
      const loadFiles = async () => {
        try {
          const normalized = (projectPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
          const searchDirs = [
            `${normalized}/others/connections`,
            `${normalized}/connections`,
          ];
          
          let allJsonFiles: { name: string; path: string }[] = [];
          const seenPaths = new Set<string>();

          for (const dir of searchDirs) {
            try {
              if (await localADK.fileExists(dir)) {
                const result = await localADK.listFilesRecursive(dir);
                const found = (result.children || [])
                  .filter(f => f.type === 'file' && f.name.endsWith('.json'))
                  .map(f => ({ name: f.name, path: f.path }));
                for (const f of found) {
                  const normPath = f.path.replace(/\\/g, '/');
                  if (!seenPaths.has(normPath)) {
                    seenPaths.add(normPath);
                    allJsonFiles.push(f);
                  }
                }
              }
            } catch (err) {}
          }

          // 3. Heuristic Filtering: Validate content
          const validatedCircuits: CircuitFile[] = [];
          for (const file of allJsonFiles) {
            try {
              const content = await localADK.readFile(file.path);
              if (content) {
                // Quick check for keys without full parsing if possible, or just parse
                const parsed = JSON.parse(content);
                if (parsed && typeof parsed === 'object' && (parsed.cmps || parsed.nets || parsed.components || parsed.connections || parsed.c)) {
                  const normalized = normalizeCircuitSpec(parsed);
                  validatedCircuits.push({
                    name: file.name,
                    path: file.path,
                    displayName: formatDiagramName(file.name),
                    data: normalized,
                  });
                }
              }
            } catch (e) {
              // Not a valid circuit JSON, skip
            }
          }

          setAvailableCircuits(validatedCircuits);
          
          // Auto-select connections_manager.json or first valid circuit
          if (!activeCircuitPath && validatedCircuits.length > 0) {
            const primary = validatedCircuits.find(f => f.name === 'connections_manager.json') || validatedCircuits[0];
            setActiveCircuitPath(primary.path);
            if (primary.data) {
              setCircuit(primary.data);
              isLoaded.current = true;
            }
          }
        } catch (e) {
          console.error('[CircuitWorkspace] Error scanning specs folder:', e);
        }
      };
      loadFiles();
      window.addEventListener('arc-circuit-files-updated', loadFiles);
      return () => window.removeEventListener('arc-circuit-files-updated', loadFiles);
    }
  }, [projectPath]); // Removed activeCircuitPath

  // Load selected circuit content
  useEffect(() => {
    if (activeCircuitPath && !isLoaded.current) {
      const loadData = async () => {
        try {
          const data = await localADK.readFile(activeCircuitPath);
          if (data) {
            const parsed = JSON.parse(data);
            setCircuit(normalizeCircuitSpec(parsed));
            isLoaded.current = true;
          }
        } catch (e) {
          console.error('[CircuitWorkspace] Error loading circuit file:', e);
        }
      };
      loadData();
    }
  }, [activeCircuitPath, onUpdate]);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const circuitRef = useRef(circuit);
  useEffect(() => {
    circuitRef.current = circuit;
  }, [circuit]);

  const handleUpdate = useCallback((newCircuit: CircuitState) => {
    setCircuit(newCircuit);
    
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    
    saveTimerRef.current = setTimeout(() => {
      if (activeCircuitPath) {
        const serialized = JSON.stringify(newCircuit, null, 2);
        localADK.saveFile(activeCircuitPath, serialized).catch(e => {
          console.error('[CircuitWorkspace] Error saving to disk:', e);
        });
      }
    }, 1000);
  }, [activeCircuitPath]);

  // Flush pending save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current && activeCircuitPath) {
        clearTimeout(saveTimerRef.current);
        const serialized = JSON.stringify(circuitRef.current, null, 2);
        localADK.saveFile(activeCircuitPath, serialized).catch(() => {});
      }
    };
  }, [activeCircuitPath]);

  const selectCircuit = (file: CircuitFile) => {
    if (file.path === activeCircuitPath) return;
    setActiveCircuitPath(file.path);
    if (file.data) {
      setCircuit(file.data);
      isLoaded.current = true;
      if (onUpdate) {
        onUpdate(JSON.stringify(file.data, null, 2));
      }
    } else {
      isLoaded.current = false;
    }
  };

  return (
    <div className="w-full h-full relative overflow-hidden bg-[#0D0B14]">
      {/* Main Canvas - Now Full Screen */}
      <div className="absolute inset-0 w-full h-full">
        <ReactFlowProvider>
          <FlowCanvas 
            circuit={circuit} 
            setCircuit={handleUpdate} 
            activeCircuitPath={activeCircuitPath} 
          />
        </ReactFlowProvider>
      </div>

      {/* Clean Bottom-Left Connection Manager Popover */}
      <div className="absolute bottom-6 left-6 z-[100] flex flex-col items-start select-none">
        {isMenuOpen && (
          <div
            ref={menuRef}
            className="mb-2 w-72 bg-[#161B24] rounded-xl shadow-2xl border-0 overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150"
            style={{ boxShadow: '0 16px 40px rgba(0,0,0,0.65)' }}
          >
            {/* Header */}
            <div className="px-4 py-3 flex items-center justify-between border-b border-white/[0.06] bg-[#12151D]">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-[18px]">account_tree</span>
                <span className="text-[13px] font-semibold text-white tracking-tight">Connection Manager</span>
              </div>
              <span className="text-[10px] font-semibold text-slate-400 bg-white/5 px-2 py-0.5 rounded-full">
                {availableCircuits.length}
              </span>
            </div>

            {/* Diagram Files List */}
            <div className="p-1.5 max-h-60 overflow-y-auto custom-scrollbar flex flex-col gap-1">
              {availableCircuits.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-400">No connection files found</div>
              ) : (
                availableCircuits.map(file => {
                  const isActive = activeCircuitPath === file.path;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => {
                        selectCircuit(file);
                        setIsMenuOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg flex items-center gap-2.5 transition-colors cursor-pointer border-0 ${
                        isActive 
                          ? 'bg-[#222834] text-white shadow-sm' 
                          : 'hover:bg-white/5 text-slate-300 hover:text-white'
                      }`}
                    >
                      <span className={`material-symbols-outlined text-[16px] shrink-0 ${isActive ? 'text-primary' : 'text-slate-400'}`}>
                        {file.name === 'connections_manager.json' ? 'account_tree' : 'cable'}
                      </span>
                      <span className="text-[12px] font-medium truncate flex-1">{file.displayName || formatDiagramName(file.name)}</span>
                      {isActive && (
                        <span className="material-symbols-outlined text-primary text-[16px] shrink-0">check</span>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="p-2 border-t border-white/[0.06] bg-[#12151D]">
              <button 
                type="button"
                className="w-full py-2 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12px] font-medium flex items-center justify-center gap-2 transition-colors border-0 cursor-pointer shadow-md"
                onClick={async () => {
                   const name = prompt('Name of the new Block Diagram:');
                   if (name && projectPath) {
                     const baseDir = `${projectPath}\\others\\connections`;
                     if (!(await localADK.fileExists(baseDir))) {
                       await localADK.createFile(`${projectPath}\\others`, 'folder');
                       await localADK.createFile(baseDir, 'folder');
                     }
                     
                     const fileName = name.toLowerCase().endsWith('.circuit.json') 
                       ? name 
                       : (name.endsWith('.json') ? name.replace('.json', '.circuit.json') : name + '.circuit.json');
                       
                     const newPath = `${baseDir}\\${fileName}`;
                     const empty = JSON.stringify({
                       _legend: "cmps=Components, nets=Connections, name=Name, iconName=Icon, pins=Grouped Pins (pwr, gnd, data, gpio), wid=Width, hgt=Height, col=Color, shp=Shape",
                       cmps: [],
                       nets: []
                     }, null, 2);
                     
                     localADK.saveFile(newPath, empty).then(() => {
                       setActiveCircuitPath(newPath);
                       isLoaded.current = false;
                       setIsMenuOpen(false);
                       window.dispatchEvent(new Event('arc-circuit-files-updated'));
                     });
                   }
                }}
              >
                <span className="material-symbols-outlined text-[15px]">add</span>
                <span>New Diagram</span>
              </button>
            </div>
          </div>
        )}

        {/* Floating Trigger Button */}
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsMenuOpen(!isMenuOpen)}
          className={`w-10 h-10 rounded-xl flex items-center justify-center shadow-2xl transition-all active:scale-95 border-0 cursor-pointer ${
            isMenuOpen 
              ? 'bg-primary text-white shadow-primary/30' 
              : 'bg-[#161B24] hover:bg-[#1E2430] text-slate-300 hover:text-white'
          }`}
          title="Connection Diagrams"
        >
          <span className="material-symbols-outlined text-[20px]">
            {isMenuOpen ? 'close' : 'account_tree'}
          </span>
        </button>
      </div>

      <style>{`
        .react-flow__handle {
          width: 8px !important;
          height: 8px !important;
          background: #3b82f6 !important;
          border: 2px solid #0D0B14 !important;
        }
        .react-flow__controls-button {
          background-color: #1e1e2e !important;
          border-color: rgba(255,255,255,0.05) !important;
          color: #94a3b8 !important;
          fill: #94a3b8 !important;
          border-radius: 6px !important;
          width: 28px !important;
          height: 28px !important;
          padding: 4px !important;
          margin-bottom: 2px !important;
        }
        .react-flow__controls-button:hover {
          background-color: #2a2a3c !important;
          color: white !important;
          fill: white !important;
        }
        .react-flow__edge-path {
          stroke-linecap: round;
        }
        @keyframes dashdraw {
          from { stroke-dashoffset: 20; }
          to { stroke-dashoffset: 0; }
        }
        .custom-scrollbar::-webkit-scrollbar { width: 3px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(255,255,255,0.05);
          border-radius: 10px;
        }
      `}</style>
    </div>
  );
}
