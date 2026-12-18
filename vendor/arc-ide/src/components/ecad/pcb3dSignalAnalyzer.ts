import { buildPcb3dNetCopperIndex } from './pcb3dNetCopperTrace';
import { normalizeNetName } from './ecadSchTypes';
import type {
    PowerThermalSimResult,
    SimCrosstalkPair,
    SimDiffPairSummary,
    SimSignalNetSummary,
    SimSignalSegment,
} from './pcb3dPowerThermalTypes';

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

function isGroundOrPowerName(name: string): boolean {
    const up = name.trim().toUpperCase();
    if (!up || up.startsWith('UNCONNECTED-')) return true;
    if (['GND', 'AGND', 'DGND', 'PGND', 'VSS', '0V', 'EARTH', 'PE'].some((g) => up === g || up.endsWith(`_${g}`) || up.startsWith(`${g}_`))) {
        return true;
    }
    return (
        up.startsWith('+') ||
        up.startsWith('VCC') ||
        up.startsWith('VDD') ||
        up.startsWith('VBUS') ||
        up.startsWith('VIN') ||
        up.startsWith('VBAT') ||
        up.startsWith('VSYS') ||
        up === '5V' ||
        up === '3V3' ||
        up === '3.3V' ||
        up === '12V'
    );
}

function isConnectorRef(ref: string): boolean {
    const r = ref.trim().toUpperCase();
    return r.startsWith('J') || r.startsWith('P') || r.startsWith('CN') || r.startsWith('X') || r.startsWith('HDR') || r.startsWith('USB');
}

function classifyNet(netName: string, touchesConnector: boolean): { role: 'comm' | 'digital' | 'analog' | 'connector'; protocol: string } {
    const t = netName.trim().toUpperCase();
    const hasAny = (keys: string[]) => keys.some((k) => t.includes(k));
    if (hasAny(['USB', 'D_P', 'D_N', 'DP', 'DM', 'D+', 'D-', 'CC1', 'CC2'])) return { role: 'comm', protocol: 'USB' };
    if (hasAny(['I2C', 'SDA', 'SCL', 'TWI'])) return { role: 'comm', protocol: 'I2C' };
    if (hasAny(['SPI', 'MOSI', 'MISO', 'SCLK', 'SCK', 'QSPI', 'SDIO', '_CS']) || t.endsWith('CS')) return { role: 'comm', protocol: 'SPI' };
    if (hasAny(['UART', 'USART', 'TXD', 'RXD', '_TX', '_RX', 'RS485', 'RS232']) || t.startsWith('TX') || t.startsWith('RX')) return { role: 'comm', protocol: 'UART' };
    if (hasAny(['CANH', 'CANL', 'CAN_H', 'CAN_L', 'CAN_'])) return { role: 'comm', protocol: 'CAN' };
    if (hasAny(['I2S', 'MCLK', 'BCLK', 'LRCLK'])) return { role: 'comm', protocol: 'I2S' };
    if (hasAny(['CLK', 'XTAL', 'OSC', 'SWCLK', 'SWDIO', 'SWD', 'JTAG', 'TCK', 'TMS'])) return { role: 'comm', protocol: 'Clock' };
    if (hasAny(['ADC', 'DAC', 'AIN', 'SENSE', 'VREF', 'NTC', 'THERM', 'TEMP', 'MIC', 'ANALOG', 'SHUNT'])) {
        const protocol = hasAny(['ADC', 'AIN']) ? 'ADC' : hasAny(['SENSE', 'NTC', 'TEMP']) ? 'Sense' : 'Analog';
        return { role: 'analog', protocol };
    }
    if (touchesConnector) return { role: 'connector', protocol: 'Connector' };
    if (hasAny(['RST', 'EN', 'INT', 'BTN', 'SW', 'BUZZ', 'LED', 'WS2812', 'PWM', 'MODE'])) return { role: 'digital', protocol: 'Control' };
    return { role: 'digital', protocol: 'GPIO' };
}

function parseDielectricParams(pcbText: string, layerCount: number): { hMm: number; er: number; hasPlanes: boolean } {
    const erM = /\(epsilon_r\s+([0-9.]+)\)/.exec(pcbText);
    const er = erM ? Math.max(1.2, Math.min(12, Number.parseFloat(erM[1]!))) : 4.4;
    const thickM = /\(general[\s\S]*?\(thickness\s+([0-9.]+)\)/.exec(pcbText);
    const totalThick = thickM ? Math.max(0.2, Number.parseFloat(thickM[1]!)) : 1.6;
    const hMm = layerCount >= 4 ? Math.max(0.1, totalThick / 6.0) : Math.max(0.2, totalThick - 0.07);
    const hasPlanes = /\(zone\s[\s\S]*?\(net_name\s+"?(?:GND|AGND|DGND|PGND|\+3V3|\+5V|VCC|VDD)"?/i.test(pcbText);
    return { hMm, er, hasPlanes };
}

function calcMicrostripZ0(wMm: number, hMm: number, er: number, isOuter: boolean): { z0: number; erEff: number } {
    const t = 0.035;
    const w = Math.max(wMm, 0.05);
    if (isOuter) {
        const wEff = w + (1.25 * t / Math.PI) * Math.max(0, 1 + Math.log((2 * hMm) / t));
        const ratio = Math.max(0.01, (12 * hMm) / Math.max(wEff, 0.02));
        const erEff = 0.5 * (er + 1) + (0.5 * (er - 1)) / Math.sqrt(1 + ratio);
        const arg = Math.max(1.05, (5.98 * hMm) / (0.8 * w + t));
        const z0 = (87 / Math.sqrt(er + 1.41)) * Math.log(arg);
        return { z0: Math.max(18, Math.min(180, z0)), erEff: Math.max(1, erEff) };
    }
    const b = Math.max(0.08, hMm * 2 + t);
    const arg = Math.max(1.05, (1.9 * b) / (0.8 * w + t));
    const z0 = (60 / Math.sqrt(er)) * Math.log(arg);
    return { z0: Math.max(15, Math.min(150, z0)), erEff: Math.max(1, er) };
}

function parseDiffPairBase(netName: string): { base: string; pos: boolean } | null {
    const up = netName.trim().toUpperCase();
    const sufs: Array<[string, boolean]> = [
        ['_DP', true], ['_DM', false], ['_D_P', true], ['_D_N', false],
        ['D+', true], ['D-', false], ['_P', true], ['_N', false],
        ['+', true], ['-', false], ['CANH', true], ['CANL', false],
    ];
    for (const [suf, pos] of sufs) {
        if (up.endsWith(suf) && up.length > suf.length) {
            return { base: netName.slice(0, netName.length - suf.length).replace(/_+$/, ''), pos };
        }
    }
    return null;
}

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const vx = bx - ax;
    const vy = by - ay;
    const l2 = vx * vx + vy * vy;
    if (l2 <= 1e-12) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2));
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

export function augmentPowerThermalWithSignals(
    pcbText: string,
    result: PowerThermalSimResult
): PowerThermalSimResult {
    if (Array.isArray(result.signals)) return result;
    const idx = buildPcb3dNetCopperIndex(pcbText);
    const powerSet = new Set(result.rails.map((r) => normalizeNetName(r.net).toUpperCase()));
    const { hMm, er, hasPlanes } = parseDielectricParams(pcbText, Math.max(2, result.stackupLayers.length));

    const segsByNet = new Map<string, typeof idx.primitives.segments>();
    const viasByNet = new Map<string, number>();
    const canonicalName = new Map<string, string>();

    for (const seg of idx.primitives.segments) {
        const key = normalizeNetName(seg.netName).toUpperCase();
        if (!key || powerSet.has(key) || isGroundOrPowerName(seg.netName)) continue;
        if (!canonicalName.has(key)) canonicalName.set(key, seg.netName);
        const list = segsByNet.get(key) || [];
        list.push(seg);
        segsByNet.set(key, list);
    }
    for (const via of idx.primitives.vias) {
        const key = normalizeNetName(via.netName).toUpperCase();
        if (!key) continue;
        viasByNet.set(key, (viasByNet.get(key) || 0) + 1);
    }

    const signals: SimSignalNetSummary[] = [];
    for (const [key, segs] of segsByNet.entries()) {
        const net = canonicalName.get(key) || key;
        const refs = Array.from(idx.netToRefs.get(key) || []);
        const touchesConnector = refs.some(isConnectorRef);
        const { role, protocol } = classifyNet(net, touchesConnector);
        const driverRefs = refs.filter((r) => /^[UY]/i.test(r));

        let lengthMm = 0;
        let minWidthMm = Infinity;
        let wLenSum = 0;
        let rDcOhm = 0;
        let z0Sum = 0;
        let delayPs = 0;
        const layerSet = new Set<string>();
        const outSegs: SimSignalSegment[] = [];

        for (const s of segs) {
            const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
            if (len < 0.01) continue;
            const w = Math.max(s.width, 0.05);
            const isOuter = s.layer === 'F.Cu' || s.layer === 'B.Cu';
            const { z0, erEff } = calcMicrostripZ0(w, hMm, er, isOuter);
            lengthMm += len;
            minWidthMm = Math.min(minWidthMm, w);
            wLenSum += w * len;
            rDcOhm += (1.724e-5 * len) / (w * 0.035);
            z0Sum += z0 * len;
            delayPs += len * (Math.sqrt(erEff) / 0.299792458);
            layerSet.add(s.layer);
            if (outSegs.length < 320) {
                outSegs.push({
                    x1: r3(s.x1),
                    y1: r3(s.y1),
                    x2: r3(s.x2),
                    y2: r3(s.y2),
                    layerName: s.layer,
                    widthMm: r3(w),
                });
            }
        }
        if (lengthMm <= 0) continue;

        const viaCount = viasByNet.get(key) || 0;
        rDcOhm += viaCount * 0.001;
        const checks: string[] = [];
        const hasPullup = protocol === 'I2C' && refs.some((r) => /^R\d+/i.test(r));
        if (protocol === 'I2C' && !hasPullup) checks.push('No I2C pull-up resistor detected');
        const hasEsd = refs.some((r) => /^D\d+/i.test(r) || /^U\d+/i.test(r));
        if (touchesConnector && !hasEsd && (role === 'comm' || role === 'analog')) {
            checks.push('External connector I/O without TVS/ESD diode');
        }
        if (!hasPlanes && lengthMm > 5 && role === 'comm') {
            checks.push('No poured reference plane zone');
        }
        if (viaCount >= 4) checks.push(`${viaCount} via layer transitions`);

        signals.push({
            net,
            role,
            protocol,
            touchesConnector,
            hasRefPlane: hasPlanes,
            lengthMm: r2(lengthMm),
            viaCount,
            minWidthMm: Number.isFinite(minWidthMm) ? r3(minWidthMm) : 0,
            avgWidthMm: r3(wLenSum / lengthMm),
            z0Ohm: r2(z0Sum / lengthMm),
            rDcOhm: r3(rDcOhm),
            delayPs: r2(delayPs),
            layers: Array.from(layerSet),
            refs,
            driverRefs,
            checks,
            segments: outSegs,
        });
    }

    const rank = (r: string) => (r === 'comm' ? 0 : r === 'analog' ? 1 : r === 'connector' ? 2 : 3);
    signals.sort((a, b) => rank(a.role) - rank(b.role) || b.lengthMm - a.lengthMm || a.net.localeCompare(b.net));
    const trimmedSignals = signals.slice(0, 120);

    const diffMap = new Map<string, { pos?: SimSignalNetSummary; neg?: SimSignalNetSummary }>();
    for (const s of trimmedSignals) {
        const dp = parseDiffPairBase(s.net);
        if (!dp) continue;
        const ent = diffMap.get(dp.base) || {};
        if (dp.pos) ent.pos = s;
        else ent.neg = s;
        diffMap.set(dp.base, ent);
    }
    const diffPairs: SimDiffPairSummary[] = [];
    const diffMates = new Set<string>();
    for (const [baseName, ent] of diffMap.entries()) {
        if (!ent.pos || !ent.neg) continue;
        diffMates.add(`${ent.pos.net}|${ent.neg.net}`);
        diffMates.add(`${ent.neg.net}|${ent.pos.net}`);
        diffPairs.push({
            baseName,
            posNet: ent.pos.net,
            negNet: ent.neg.net,
            protocol: ent.pos.protocol,
            lengthPosMm: ent.pos.lengthMm,
            lengthNegMm: ent.neg.lengthMm,
            skewMm: r2(Math.abs(ent.pos.lengthMm - ent.neg.lengthMm)),
            skewPs: r2(Math.abs(ent.pos.delayPs - ent.neg.delayPs)),
            zDiffOhm: ent.pos.z0Ohm && ent.neg.z0Ohm ? r2((ent.pos.z0Ohm + ent.neg.z0Ohm) * 0.92) : null,
        });
    }
    diffPairs.sort((a, b) => b.skewMm - a.skewMm);

    const sigSet = new Set(trimmedSignals.map((s) => normalizeNetName(s.net).toUpperCase()));
    const byLayer = new Map<string, typeof idx.primitives.segments>();
    for (const seg of idx.primitives.segments) {
        const k = normalizeNetName(seg.netName).toUpperCase();
        if (!sigSet.has(k)) continue;
        if (Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) < 0.4) continue;
        const l = byLayer.get(seg.layer) || [];
        l.push(seg);
        byLayer.set(seg.layer, l);
    }

    const pairMap = new Map<string, SimCrosstalkPair>();
    for (const [layer, trks] of byLayer.entries()) {
        for (let i = 0; i < trks.length; i++) {
            const ta = trks[i]!;
            const dax = ta.x2 - ta.x1;
            const day = ta.y2 - ta.y1;
            const la = Math.max(1e-6, Math.hypot(dax, day));
            for (let j = i + 1; j < trks.length; j++) {
                const tb = trks[j]!;
                if (ta.netName === tb.netName || diffMates.has(`${ta.netName}|${tb.netName}`)) continue;
                const dbx = tb.x2 - tb.x1;
                const dby = tb.y2 - tb.y1;
                const lb = Math.max(1e-6, Math.hypot(dbx, dby));
                if (Math.abs((dax * dbx + day * dby) / (la * lb)) < 0.85) continue;
                const ux = dax / la;
                const uy = day / la;
                const p0 = (tb.x1 - ta.x1) * ux + (tb.y1 - ta.y1) * uy;
                const p1 = (tb.x2 - ta.x1) * ux + (tb.y2 - ta.y1) * uy;
                const overlap = Math.min(Math.max(p0, p1), la) - Math.max(Math.min(p0, p1), 0);
                if (overlap < 0.5) continue;
                const midAx = (ta.x1 + ta.x2) * 0.5;
                const midAy = (ta.y1 + ta.y2) * 0.5;
                const midBx = (tb.x1 + tb.x2) * 0.5;
                const midBy = (tb.y1 + tb.y2) * 0.5;
                const cDist = Math.min(
                    pointToSegDist(midBx, midBy, ta.x1, ta.y1, ta.x2, ta.y2),
                    pointToSegDist(midAx, midAy, tb.x1, tb.y1, tb.x2, tb.y2)
                );
                const gap = Math.max(0.02, cDist - 0.5 * (ta.width + tb.width));
                const threeW = 3.0 * Math.max(ta.width, tb.width, 0.15);
                if (gap >= threeW && gap >= 2.2 * hMm) continue;
                const kb = 1 / (1 + (gap / Math.max(0.06, hMm)) ** 2);
                const coupling = Math.max(0.5, Math.min(45, kb * Math.max(0.15, Math.min(1, overlap / 8)) * 24));
                const [netA, netB] = ta.netName <= tb.netName ? [ta.netName, tb.netName] : [tb.netName, ta.netName];
                const mapKey = `${netA}|${netB}|${layer}`;
                const prev = pairMap.get(mapKey);
                const spot: [number, number] = [r2((midAx + midBx) * 0.5), r2((midAy + midBy) * 0.5)];
                if (!prev) {
                    pairMap.set(mapKey, {
                        netA,
                        netB,
                        layer,
                        minGapMm: r3(gap),
                        parallelMm: r2(overlap),
                        couplingPct: r2(coupling),
                        severity: coupling >= 12 || gap < 0.16 ? 'high' : coupling >= 5 ? 'warn' : 'ok',
                        at: spot,
                    });
                } else {
                    if (gap < prev.minGapMm) {
                        prev.minGapMm = r3(gap);
                        prev.at = spot;
                    }
                    prev.parallelMm = r2(prev.parallelMm + overlap);
                    if (coupling > prev.couplingPct) prev.couplingPct = r2(coupling);
                    prev.severity = prev.couplingPct >= 12 || prev.minGapMm < 0.16 ? 'high' : prev.couplingPct >= 5 ? 'warn' : 'ok';
                }
            }
        }
    }

    const crosstalkPairs = Array.from(pairMap.values())
        .sort((a, b) => b.couplingPct - a.couplingPct)
        .slice(0, 24);

    return {
        ...result,
        signals: trimmedSignals,
        diffPairs,
        crosstalkPairs,
    };
}
