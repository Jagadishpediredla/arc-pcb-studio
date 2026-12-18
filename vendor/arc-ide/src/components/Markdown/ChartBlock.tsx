/**
 * ChartBlock.tsx — Arc IDE inline chart renderer.
 *
 * Renders a <chart>{...json...}</chart> tag dropped by the AI agent into chat.
 * Uses Recharts (already installed) — pure React, no external deps.
 *
 * JSON Schema (Chart.js-compatible subset — most LLMs generate this natively):
 * {
 *   "type": "line" | "bar" | "area" | "scatter" | "pie" | "radar" | "composed",
 *   "title": "Optional Chart Title",
 *   "description": "Optional subtitle shown below title",
 *   "xLabel": "X Axis Label",
 *   "yLabel": "Y Axis Label",
 *
 *   // Option A: Chart.js-style (most LLMs produce this)
 *   "labels": ["Jan", "Feb", "Mar"],
 *   "datasets": [
 *     { "label": "Series A", "data": [10, 20, 30], "color": "#a78bfa" }
 *   ]
 *
 *   // Option B: Recharts-native (flat data array + keys)
 *   "data": [{"x": "Jan", "y": 10}, {"x": "Feb", "y": 20}],
 *   "xKey": "x",
 *   "series": [{ "key": "y", "label": "Value", "color": "#a78bfa" }]
 * }
 */
import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import {
    LineChart, Line,
    BarChart, Bar,
    AreaChart, Area,
    ScatterChart, Scatter,
    RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
    PieChart, Pie, Cell,
    ComposedChart,
    XAxis, YAxis, CartesianGrid, Tooltip, Legend,
    ResponsiveContainer,
} from 'recharts';
import { createPortal } from 'react-dom';
import { GenerativeUiFallback } from './GenerativeUiFallback';
import { GenerativeErrorBoundary } from './GenerativeErrorBoundary';
import { dispatchAutoHealRender } from '../../utils/generativeUiHealing';

// ── Arc IDE Design-System Palette (Monochromatic Clean Whites/Grays) ──────────
const ARC_COLORS = [
    'rgba(255, 255, 255, 0.85)',  // off-white
    'rgba(255, 255, 255, 0.55)',  // light-gray
    'rgba(255, 255, 255, 0.35)',  // medium-gray
    'rgba(255, 255, 255, 0.7)',   // bright-gray
    'rgba(255, 255, 255, 0.45)',  // dark-gray
    'rgba(255, 255, 255, 0.25)',  // subtle gray
];

// Shared Recharts style props for the Arc dark theme
const GRID_PROPS = {
    strokeDasharray: '3 6',
    stroke: 'rgba(255,255,255,0.06)',
    vertical: false,
};
const AXIS_TICK = {
    fontSize: 10,
    fill: 'rgba(255,255,255,0.35)',
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
};
const AXIS_LINE = { stroke: 'rgba(255,255,255,0.08)' };
const TOOLTIP_STYLE = {
    backgroundColor: 'var(--bg-elevated)',
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 10,
    boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
    fontSize: 11,
    fontFamily: 'Inter, Segoe UI, sans-serif',
    color: 'rgba(255,255,255,0.85)',
    padding: '8px 12px',
};
const LEGEND_STYLE = {
    fontSize: 10,
    color: 'rgba(255,255,255,0.45)',
    fontFamily: 'Inter, Segoe UI, sans-serif',
    paddingTop: 8,
};

// ── JSON Schema normalizer ────────────────────────────────────────────────────
interface NormalizedSeries { key: string; label: string; color: string }
interface NormalizedSpec {
    type: string;
    title: string;
    description?: string;
    xLabel?: string;
    yLabel?: string;
    xKey: string;
    series: NormalizedSeries[];
    data: any[];
    stacked?: boolean;
    height?: number;
    // for pie charts
    nameKey?: string;
    valueKey?: string;
}

function pickColor(candidate: any, fallbackIndex: number): string {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (Array.isArray(candidate)) {
        const first = candidate.find((c: any) => typeof c === 'string' && c.trim());
        if (first) return first.trim();
    }
    return ARC_COLORS[fallbackIndex % ARC_COLORS.length];
}

function normalize(raw: any): NormalizedSpec {
    const type = String(raw?.type || raw?.chartType || 'line').toLowerCase();
    const opts = raw?.options && typeof raw.options === 'object' ? raw.options : {};
    const title = String(
        raw?.title ||
        opts?.plugins?.title?.text ||
        opts?.title?.text ||
        'Chart'
    );
    const description = raw?.description || raw?.subtitle || opts?.plugins?.subtitle?.text;
    const xLabel = raw?.xLabel || raw?.xAxisLabel || opts?.scales?.x?.title?.text;
    const yLabel = raw?.yLabel || raw?.yAxisLabel || opts?.scales?.y?.title?.text;
    const stacked = Boolean(raw?.stacked || opts?.scales?.x?.stacked || opts?.scales?.y?.stacked);
    const height = typeof raw?.height === 'number' ? raw.height : undefined;

    // ── Option A: Chart.js-style (both flat { labels, datasets } AND standard nested { data: { labels, datasets } }) ──
    const chartJsRoot = (raw?.data && !Array.isArray(raw.data) && typeof raw.data === 'object' && (Array.isArray(raw.data.labels) || Array.isArray(raw.data.datasets)))
        ? raw.data
        : (Array.isArray(raw?.labels) && Array.isArray(raw?.datasets) ? raw : null);

    if (chartJsRoot && Array.isArray(chartJsRoot.datasets)) {
        const maxLen = chartJsRoot.datasets.reduce((m: number, ds: any) => Math.max(m, Array.isArray(ds?.data) ? ds.data.length : 0), 0);
        const labels: string[] = Array.isArray(chartJsRoot.labels)
            ? chartJsRoot.labels.map(String)
            : Array.from({ length: maxLen }, (_, i) => String(i + 1));
        const data = labels.map((label, i) => {
            const row: any = { _x: label };
            chartJsRoot.datasets.forEach((ds: any, di: number) => {
                const key = ds?.label || `series_${di}`;
                const pt = Array.isArray(ds?.data) ? ds.data[i] : null;
                row[key] = (pt && typeof pt === 'object' && 'y' in pt) ? pt.y : (pt ?? null);
            });
            return row;
        });
        const series: NormalizedSeries[] = chartJsRoot.datasets.map((ds: any, di: number) => ({
            key: ds?.label || `series_${di}`,
            label: ds?.label || `Series ${di + 1}`,
            color: pickColor(ds?.color || ds?.borderColor || ds?.backgroundColor, di),
        }));
        return {
            type, title, description, xLabel, yLabel, stacked, height,
            xKey: '_x',
            series,
            data,
            nameKey: '_x',
            valueKey: series[0]?.key,
        };
    }

    // ── Option A2: Categories/Labels + series[{ name, data: [...] }] (Highcharts/ApexCharts style) ──
    const catLabels = Array.isArray(raw?.categories) ? raw.categories : (Array.isArray(raw?.labels) ? raw.labels : null);
    if (catLabels && Array.isArray(raw?.series) && raw.series.some((sr: any) => Array.isArray(sr?.data))) {
        const labels: string[] = catLabels.map(String);
        const data = labels.map((label, i) => {
            const row: any = { _x: label };
            raw.series.forEach((sr: any, si: number) => {
                const key = sr?.key || sr?.name || sr?.label || `series_${si}`;
                row[key] = Array.isArray(sr?.data) ? sr.data[i] ?? null : null;
            });
            return row;
        });
        const series: NormalizedSeries[] = raw.series.map((sr: any, si: number) => ({
            key: sr?.key || sr?.name || sr?.label || `series_${si}`,
            label: sr?.label || sr?.name || sr?.key || `Series ${si + 1}`,
            color: pickColor(sr?.color, si),
        }));
        return {
            type, title, description, xLabel, yLabel, stacked, height,
            xKey: '_x',
            series,
            data,
            nameKey: '_x',
            valueKey: series[0]?.key,
        };
    }

    // ── Option B: Recharts-native (data array + series defs) ─────────────
    const data = Array.isArray(raw?.data)
        ? raw.data
        : Array.isArray(raw?.points)
            ? raw.points
            : Array.isArray(raw?.items)
                ? raw.items
                : [];
    const xKey = raw?.xKey || Object.keys(data[0] || {})[0] || 'x';

    let series: NormalizedSeries[] = [];
    if (Array.isArray(raw?.series)) {
        series = raw.series.map((s: any, i: number) => ({
            key: s.key || s.name || `series_${i}`,
            label: s.label || s.name || s.key || `Series ${i + 1}`,
            color: pickColor(s.color, i),
        }));
    } else {
        // Auto-detect series from data keys (cast required since Set<unknown> in strict TS)
        const allKeys = (Array.from(
            new Set(data.flatMap((row: any) => (row && typeof row === 'object' ? Object.keys(row) : [])))
        ) as string[]).filter(k => k !== xKey);
        series = allKeys.map((k, i) => ({
            key: k,
            label: k,
            color: ARC_COLORS[i % ARC_COLORS.length],
        }));
    }

    return {
        type, title, description, xLabel, yLabel, stacked, height,
        xKey,
        series,
        data,
        nameKey: xKey,
        valueKey: series[0]?.key,
    };
}

// ── Chart type → Recharts component ──────────────────────────────────────────
function renderChart(spec: NormalizedSpec, height: number) {
    const { type, xKey, series, data } = spec;
    const commonProps = { data, margin: { top: 8, right: 16, left: 0, bottom: 4 } };

    const xAxis = (
        <XAxis
            dataKey={xKey}
            tick={AXIS_TICK}
            axisLine={AXIS_LINE}
            tickLine={false}
            label={spec.xLabel ? { value: spec.xLabel, position: 'insideBottom', offset: -2, fill: 'rgba(255,255,255,0.25)', fontSize: 10 } : undefined}
        />
    );
    const yAxis = (
        <YAxis
            tick={AXIS_TICK}
            axisLine={false}
            tickLine={false}
            width={36}
            label={spec.yLabel ? { value: spec.yLabel, angle: -90, position: 'insideLeft', fill: 'rgba(255,255,255,0.25)', fontSize: 10 } : undefined}
        />
    );
    const grid = <CartesianGrid {...GRID_PROPS} />;
    const tooltip = <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />;
    const legend = <Legend wrapperStyle={LEGEND_STYLE} iconType="circle" iconSize={7} />;

    if (type === 'bar') {
        return (
            <BarChart {...commonProps}>
                {grid}{xAxis}{yAxis}{tooltip}{legend}
                {series.map(s => (
                    <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color}
                        stackId={spec.stacked ? 'stack' : undefined}
                        radius={[3, 3, 0, 0]} opacity={0.9} />
                ))}
            </BarChart>
        );
    }

    if (type === 'area') {
        return (
            <AreaChart {...commonProps}>
                <defs>
                    {series.map(s => (
                        <linearGradient key={s.key} id={`grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor={s.color} stopOpacity={0.3} />
                            <stop offset="95%" stopColor={s.color} stopOpacity={0.02} />
                        </linearGradient>
                    ))}
                </defs>
                {grid}{xAxis}{yAxis}{tooltip}{legend}
                {series.map(s => (
                    <Area key={s.key} type="monotone" dataKey={s.key} name={s.label}
                        stroke={s.color} strokeWidth={2.5}
                        fill={`url(#grad-${s.key})`} />
                ))}
            </AreaChart>
        );
    }

    if (type === 'scatter') {
        return (
            <ScatterChart {...{ ...commonProps }}>
                {grid}{xAxis}{yAxis}{tooltip}
                <Scatter name={series[0]?.label || 'Data'} data={data} fill={series[0]?.color || ARC_COLORS[0]} opacity={0.8} />
            </ScatterChart>
        );
    }

    if (type === 'pie' || type === 'donut') {
        const nameKey = spec.nameKey || xKey;
        const valueKey = spec.valueKey || series[0]?.key || 'value';
        const innerRadius = type === 'donut' ? '55%' : '0%';
        return (
            <PieChart>
                <Pie data={data} dataKey={valueKey} nameKey={nameKey}
                    cx="50%" cy="50%" outerRadius="75%"
                    innerRadius={innerRadius}
                    strokeWidth={0} paddingAngle={2}>
                    {data.map((_: any, i: number) => (
                        <Cell key={i} fill={ARC_COLORS[i % ARC_COLORS.length]} opacity={0.9} />
                    ))}
                </Pie>
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Legend wrapperStyle={LEGEND_STYLE} iconType="circle" iconSize={7} />
            </PieChart>
        );
    }

    if (type === 'radar') {
        return (
            <RadarChart data={data} cx="50%" cy="50%" outerRadius="75%">
                <PolarGrid stroke="rgba(255,255,255,0.07)" />
                <PolarAngleAxis dataKey={xKey} tick={AXIS_TICK} />
                <PolarRadiusAxis tick={AXIS_TICK} axisLine={false} />
                {tooltip}{legend}
                {series.map(s => (
                    <Radar key={s.key} name={s.label} dataKey={s.key}
                        stroke={s.color} fill={s.color} fillOpacity={0.2} strokeWidth={2} />
                ))}
            </RadarChart>
        );
    }

    // Default: line
    return (
        <LineChart {...commonProps}>
            {grid}{xAxis}{yAxis}{tooltip}{legend}
            {series.map(s => (
                <Line key={s.key} type="monotone" dataKey={s.key} name={s.label}
                    stroke={s.color} strokeWidth={2.5}
                    dot={spec.data.length > 20 ? false : { fill: s.color, r: 2, strokeWidth: 0 }}
                    activeDot={{ r: 4, strokeWidth: 0 }} />
            ))}
        </LineChart>
    );
}

function tryRepairJson(str: string): any {
    let cleaned = str.trim();
    if (!cleaned) return null;

    // Try normal JSON parse first
    try {
        return JSON.parse(cleaned);
    } catch (e) {
        // Continue to repair
    }

    // 1. Replace single quotes around keys and string values with double quotes
    cleaned = cleaned.replace(/([{,]\s*)'([^']+)'(\s*:)/g, '$1"$2"$3');
    cleaned = cleaned.replace(/(:\s*)'([^']*)'(\s*[,}])/g, '$1"$2"$3');

    // 2. Quote unquoted keys: {name: -> {"name":
    cleaned = cleaned.replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)(\s*:)/g, '$1"$2"$3');

    // 3. Remove trailing commas: ,} -> } and ,] -> ]
    cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');

    // 4. Try parsing again
    try {
        return JSON.parse(cleaned);
    } catch (e) {
        // Continue to balance brackets
    }

    // 5. Balance unclosed brackets/braces (important for streaming/truncated inputs)
    const stack: string[] = [];
    let inString = false;
    let escape = false;
    let quoteChar = '';

    for (let i = 0; i < cleaned.length; i++) {
        const char = cleaned[i];
        if (escape) {
            escape = false;
            continue;
        }
        if (char === '\\') {
            escape = true;
            continue;
        }
        if (inString) {
            if (char === quoteChar) {
                inString = false;
            }
            continue;
        }
        if (char === '"' || char === "'") {
            inString = true;
            quoteChar = char;
            continue;
        }
        if (char === '{' || char === '[') {
            stack.push(char === '{' ? '}' : ']');
        } else if (char === '}' || char === ']') {
            if (stack.length > 0 && stack[stack.length - 1] === char) {
                stack.pop();
            }
        }
    }

    // If we're inside a string, close it first
    if (inString) {
        cleaned += quoteChar;
    }

    // Close any unclosed braces/brackets in reverse order
    while (stack.length > 0) {
        cleaned += stack.pop();
    }

    // Try parsing one last time after balancing
    try {
        return JSON.parse(cleaned);
    } catch (e) {
        throw new Error('JSON is malformed and could not be repaired automatically.');
    }
}

// ── ChartBlock component ──────────────────────────────────────────────────────
interface ChartBlockProps {
    raw: string;        // Raw JSON string from the <chart>...</chart> tag
    className?: string;
    isStreaming?: boolean;
    onTag?: () => void;
}

export const ChartBlock: React.FC<ChartBlockProps> = ({ raw, className = '', isStreaming = false, onTag }) => {
    const [isFullscreen, setIsFullscreen] = useState(false);

    useEffect(() => {
        if (!isFullscreen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setIsFullscreen(false);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isFullscreen]);

    const { spec, error } = useMemo(() => {
        try {
            const parsed = tryRepairJson(raw);
            return { spec: normalize(parsed), error: null };
        } catch (e: any) {
            return { spec: null, error: e?.message || 'Invalid JSON' };
        }
    }, [raw]);

    // Auto-heal notification: if chart spec fails post-stream, alert the session
    const hasDispatchedRef = useRef<boolean>(false);
    useEffect(() => {
        if (error && !isStreaming && !hasDispatchedRef.current) {
            hasDispatchedRef.current = true;
            dispatchAutoHealRender({
                error,
                rawSnippet: raw,
                type: 'Chart (<chart>)'
            });
        }
    }, [error, isStreaming, raw]);

    const handleTag = useCallback(() => {
        if (onTag) {
            onTag();
            return;
        }
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'chart',
                content: `Referencing Metric Chart "${spec?.title || 'Chart'}" from chat history:\n\`\`\`json\n${raw.trim()}\n\`\`\``,
                label: spec?.title || 'Metric Chart',
                icon: 'bar_chart',
                metadata: { language: 'json', source: 'chat-history', title: spec?.title, type: 'chart' }
            }
        }));
    }, [onTag, raw, spec]);

    const handleDownload = useCallback(async () => {
        const el = document.getElementById(`chart-block-dl-${spec?.title}`);
        if (!el) return;

        try {
            const { toPng } = await import('html-to-image');
            
            const baseWidth = el.clientWidth || 800;
            const baseHeight = el.clientHeight || 210;

            const padding = 24; // safety padding on all sides
            const canvasWidth = baseWidth + (padding * 2);
            const canvasHeight = baseHeight + (padding * 2);

            // Render chart container directly
            const dataURL = await toPng(el, {
                backgroundColor: (typeof window !== "undefined" ? window.getComputedStyle(document.documentElement).getPropertyValue("--bg-card").trim() : "") || '#12151D',
                pixelRatio: 2, // 2x high resolution
                width: canvasWidth,
                height: canvasHeight,
                style: {
                    padding: `${padding}px`,
                    margin: '0',
                    width: `${baseWidth}px`,
                    height: `${baseHeight}px`,
                }
            });
            const base64Data = dataURL.replace(/^data:image\/png;base64,/, '');
            
            // Convert base64 to Uint8Array
            const binaryString = window.atob(base64Data);
            const len = binaryString.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
                bytes[i] = binaryString.charCodeAt(i);
            }

            // Get Downloads folder using Tauri
            const { invoke } = await import('@tauri-apps/api/core');
            const homeDir = await invoke<string>('get_home_dir');
            const isWindows = homeDir.includes('\\') || homeDir.includes(':');
            const sep = isWindows ? '\\' : '/';
            const downloadsDir = `${homeDir}${sep}Downloads`;
            const fileName = `${spec?.title?.replace(/\s+/g, '-') || 'chart'}.png`;
            const fullPath = `${downloadsDir}${sep}${fileName}`;

            // Write file using Tauri
            const dataArray = Array.from(bytes);
            await invoke('write_file_binary', { path: fullPath, data: dataArray });

            // Show success toast notification
            const { arcToast } = await import('../../utils/toast');
            arcToast.success('Chart Downloaded', `Saved to: ${fullPath}`);
        } catch (err: any) {
            console.error('[ChartBlock] Download failed:', err);
            const { arcToast } = await import('../../utils/toast');
            arcToast.error('Download Failed', err?.message || String(err));
        }
    }, [spec]);

    // ── Error / Loading state ──────────────────────────────────────────────────
    if (error || !spec) {
        if (isStreaming) {
            return (
                <div className={`my-5 rounded-xl border border-white/[0.06] bg-card overflow-hidden ${className}`}>
                    <div className="flex items-center gap-3 px-5 py-3 bg-black/20 border-b border-white/[0.03]">
                        <span className="inline-flex h-3 w-3 animate-spin rounded-full border-2 border-white/20 border-t-white shrink-0" />
                        <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-white/25">
                            Generating chart...
                        </span>
                    </div>
                    {/* Shimmer body */}
                    <div className="p-5 h-[200px] animate-pulse flex flex-col gap-3 justify-end">
                        {[0.3, 0.7, 0.5, 0.9, 0.6].map((h, i) => (
                            <div key={i} className="rounded bg-white/[0.03]" style={{ height: `${h * 60}px` }} />
                        ))}
                    </div>
                </div>
            );
        }

        return (
            <GenerativeUiFallback
                type="Chart (<chart>)"
                title="Chart Parse Error"
                icon="bar_chart_off"
                error={error || 'Invalid chart specification'}
                rawSnippet={raw}
                className={className}
                onTag={handleTag}
            />
        );
    }

    // ── Icon by chart type ────────────────────────────────────────────────
    const typeIcon: Record<string, string> = {
        bar: 'bar_chart', line: 'show_chart', area: 'area_chart',
        scatter: 'scatter_plot', pie: 'pie_chart', donut: 'donut_large',
        radar: 'radar',
    };
    const icon = typeIcon[spec.type] || 'show_chart';

    // ── Controls ─────────────────────────────────────────────────────────
    const Controls = (isFS: boolean) => {
        if (!isFS) {
            // Normal hover: strictly ONLY Tag and Full Screen allowed
            return (
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={handleTag}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                        aria-label="Tag in Chat"
                        title="Tag in Chat"
                    >
                        <span className="material-symbols-outlined text-[15px]">add_comment</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setIsFullscreen(true)}
                        className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                        aria-label="Full Screen"
                        title="Full Screen"
                    >
                        <span className="material-symbols-outlined text-[15px]">open_in_full</span>
                    </button>
                </div>
            );
        }

        // Fullscreen view: Full suite of tools (Download, Tag, Exit)
        return (
            <div className="flex items-center gap-1">
                <button
                    type="button"
                    onClick={handleDownload}
                    className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                    aria-label="Download Chart PNG"
                    title="Download PNG"
                >
                    <span className="material-symbols-outlined text-[15px]">download</span>
                </button>
                <button
                    type="button"
                    onClick={handleTag}
                    className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                    aria-label="Tag in Chat"
                    title="Tag in Chat"
                >
                    <span className="material-symbols-outlined text-[15px]">add_comment</span>
                </button>
                <button
                    type="button"
                    onClick={() => setIsFullscreen(false)}
                    className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-elevated-hover transition-colors border-0 bg-transparent cursor-pointer"
                    aria-label="Exit Fullscreen"
                    title="Exit Fullscreen"
                >
                    <span className="material-symbols-outlined text-[15px]">close_fullscreen</span>
                </button>
            </div>
        );
    };

    // ── Chart area ────────────────────────────────────────────────────────
    const ChartArea = (isFS: boolean) => {
        const h = isFS ? 500 : 210;
        return (
            <div
                id={`chart-block-dl-${spec.title}`}
                style={{ width: '100%', height: h, minHeight: h }}
            >
                <ResponsiveContainer width="100%" height={h} minHeight={h} debounce={50}>
                    {renderChart(spec, h) as React.ReactElement}
                </ResponsiveContainer>
            </div>
        );
    };


    return (
        <GenerativeErrorBoundary
            type="Chart (<chart>)"
            title="Chart Runtime Error"
            icon="bar_chart_off"
            rawSnippet={raw}
            className={className}
            onTag={handleTag}
        >
            <div className={`group/chartblock my-2.5 flex flex-col w-full bg-transparent border-0 shadow-none transition-all duration-300 ${className}`}>
                {/* Top Toolbar */}
                <div className="flex items-center justify-between py-2 shrink-0 select-none px-1 bg-transparent">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="material-symbols-outlined text-[15px] text-text-secondary">
                            {icon}
                        </span>
                        <div className="min-w-0 flex items-center gap-2">
                            <span className="text-[12px] font-semibold text-text-primary truncate tracking-tight">
                                {spec.title || 'Chart Analysis'}
                            </span>
                            {spec.description && (
                                <span className="text-[11px] text-zinc-400 truncate">{spec.description}</span>
                            )}
                        </div>
                    </div>
                    <div className="opacity-0 group-hover/chartblock:opacity-100 transition-opacity duration-200">
                        {Controls(false)}
                    </div>
                </div>

                {/* Inline Chart Area Card (stays visible in chat even while fullscreen portal is open) */}
                <div className="w-full rounded-xl overflow-hidden bg-card shadow-[0_8px_24px_rgba(0,0,0,0.55)] border-0 py-3 px-2">
                    {ChartArea(false)}
                    <div className="px-2 pt-2 flex items-center gap-2 text-[10px] text-zinc-500 font-sans">
                        <span>{spec.data.length} data points · {spec.series.length} series</span>
                    </div>
                </div>
            </div>

            {isFullscreen && typeof document !== 'undefined' && createPortal(
                <div
                    className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/80 p-3 animate-in fade-in duration-150"
                    onClick={(e) => { if (e.target === e.currentTarget) setIsFullscreen(false); }}
                >
                    <div className="w-full h-full flex flex-col bg-app rounded-2xl overflow-hidden shadow-panel-floating border-0">
                        <div className="flex items-center justify-between py-3 px-6 shrink-0 select-none bg-card shadow-[0_4px_24px_rgba(0,0,0,0.65)]">
                            <div className="flex items-center gap-2 min-w-0">
                                <span className="material-symbols-outlined text-[15px] text-text-secondary">
                                    {icon}
                                </span>
                                <div className="min-w-0 flex items-center gap-2">
                                    <span className="text-[12px] font-semibold text-text-primary truncate tracking-tight">
                                        {spec.title || 'Chart Analysis'}
                                    </span>
                                    {spec.description && (
                                        <span className="text-[11px] text-zinc-400 truncate">{spec.description}</span>
                                    )}
                                </div>
                            </div>
                            <div className="opacity-100">
                                {Controls(true)}
                            </div>
                        </div>
                        <div className="flex-1 flex items-center justify-center p-10 bg-[radial-gradient(ellipse_at_center,_var(--bg-panel)_0%,_var(--bg-app)_100%)] overflow-auto">
                            <div className="w-full max-w-5xl">
                                {spec.description && (
                                    <p className="mb-6 text-[11px] text-text-tertiary text-center">{spec.description}</p>
                                )}
                                {ChartArea(true)}
                            </div>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </GenerativeErrorBoundary>
    );
};

export default ChartBlock;
