/**
 * VideoTools — High-Performance Multimodal Video Analysis & Reconstruction
 * 
 * Provides deterministic media facts, scene detection, contact-sheet compositing,
 * and high-resolution ROI frame extraction for local files and web videos.
 * 
 * Implements:
 * 1. video_probe: ffprobe / HTML5 <video> media facts (duration, fps, streams, dimensions)
 * 2. video_scenes: ffmpeg scene-cut change detection via select filter
 * 3. video_contact_sheet: Tiled 3x3 / 4x3 multi-frame canvas compositing (1 image turn)
 * 4. video_frame: High-res single-frame timestamp extraction with optional ROI zoom
 * 
 * Browser & Tauri Webview Safe:
 * - Uses terminalService.runCommand (backed by Rust std::process::Command in Tauri)
 * - Zero static node:child_process / node:fs imports to avoid Vite browser-externalize errors.
 */

import { ToolName, ToolCategory } from '../toolNames';
import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { mcpClientManager } from '../../mcp/mcpClientManager';
import { binaryManager } from '../../toolchain/binaryManager';
import { terminalService } from '../../terminalService';
import { localADK } from '../../local_adk';

export interface VideoProbeResult {
    source: 'local' | 'web';
    path: string;
    durationSeconds: number;
    formattedDuration: string;
    width: number;
    height: number;
    fps?: number;
    codec?: string;
    bitrateKbps?: number;
    fileSizeBytes?: number;
    audioTracks?: number;
    isAdDetected?: boolean;
    title?: string;
}

export interface VideoSceneCut {
    index: number;
    seconds: number;
    timestamp: string;
    score: number;
}

function getNodeModule<T = any>(name: string): T | null {
    if (typeof process !== 'undefined') {
        if (typeof (process as any).getBuiltinModule === 'function') {
            try { return (process as any).getBuiltinModule(name); } catch {}
        }
        if ((process as any).mainModule?.require) {
            try { return (process as any).mainModule.require(name); } catch {}
        }
    }
    try {
        const req = (typeof window === 'undefined' || !(window as any)?.__TAURI__) ? (globalThis as any).require : null;
        if (typeof req === 'function') return req(name);
    } catch {}
    return null;
}

function mediaUsesPowerShell(): boolean {
    if (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)) return true;
    return typeof process !== 'undefined' && process.platform === 'win32';
}

function mediaPathArgument(value: string): string {
    const replacement = mediaUsesPowerShell() ? "''" : "'\\''";
    return "'" + value.replace(/'/g, replacement) + "'";
}

function mediaExecutable(path: string): string {
    return (mediaUsesPowerShell() ? '& ' : '') + mediaPathArgument(path);
}

function formatSeconds(secs: number): string {
    const s = Math.floor(secs);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const remSecs = s % 60;
    const ms = Math.floor((secs - s) * 1000);
    if (hrs > 0) {
        return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${remSecs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
    }
    return `${mins.toString().padStart(2, '0')}:${remSecs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}

export function parseTimestampToSeconds(raw: string | number | undefined | null): number {
    if (raw === undefined || raw === null) return 0;
    if (typeof raw === 'number') return Math.max(0, raw);
    const s = String(raw).trim().toLowerCase().replace(',', '.');
    if (s.endsWith('ms')) {
        const ms = parseFloat(s.slice(0, -2));
        return isNaN(ms) ? 0 : Math.max(0, ms / 1000);
    }
    if (s.endsWith('s')) {
        const sec = parseFloat(s.slice(0, -1));
        return isNaN(sec) ? 0 : Math.max(0, sec);
    }
    if (s.includes(':')) {
        const parts = s.split(':').map(Number);
        if (parts.length === 3) {
            return parts[0] * 3600 + parts[1] * 60 + parts[2];
        }
        if (parts.length === 2) {
            return parts[0] * 60 + parts[1];
        }
    }
    const val = parseFloat(s);
    return isNaN(val) ? 0 : Math.max(0, val);
}

function getTempBurstDir(prefix: string): string {
    const tmpDir = typeof process !== 'undefined'
        ? (process.env.TEMP || process.env.TMP || 'C:/Users/default/AppData/Local/Temp')
        : 'C:/temp';
    const folder = `${tmpDir.replace(/\\/g, '/')}/arc_${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const nodeFs = getNodeModule<any>('fs');
    if (nodeFs && !nodeFs.existsSync(folder)) {
        nodeFs.mkdirSync(folder, { recursive: true });
    }
    return folder;
}

function getTempImagePath(prefix: string): string {
    const tmpDir = typeof process !== 'undefined'
        ? (process.env.TEMP || process.env.TMP || 'C:/Users/default/AppData/Local/Temp')
        : 'C:/temp';
    const filename = `arc_${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.jpg`;
    return `${tmpDir.replace(/\\/g, '/')}/${filename}`;
}

export function extractFfmpegError(stderr: string | undefined | null, fallback: string): string {
    const raw = String(stderr || '').trim();
    if (!raw) return fallback;
    const meaningful = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) =>
            line.length > 0 &&
            !/^ffmpeg version /i.test(line) &&
            !/^ffprobe version /i.test(line) &&
            !/^built with /i.test(line) &&
            !/^configuration:/i.test(line) &&
            !/^lib(av|sw|postproc)/i.test(line)
        );
    if (meaningful.length === 0) return fallback;
    return meaningful.slice(-3).join(' | ');
}

async function assertLocalVideoExists(vPath: string): Promise<ToolResult | null> {
    const exists = await localADK.fileExists(vPath).catch(() => false);
    if (!exists) {
        return { content: `Error: Video file not found: ${vPath}`, isError: true };
    }
    return null;
}

// =============================================================================
// 1. VIDEO PROBE TOOL
// =============================================================================
export class VideoProbeTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.VideoProbe;
    readonly description = 'Inspect video duration, resolution, fps, streams, and metadata from local files (via ffprobe) or online web pages (via browser <video>).';
    readonly category = ToolCategory.Media;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Probing video specs'." },
            video_path: { type: 'string', description: 'Local filesystem path to video (.mp4, .mkv, .mov) or web URL (YouTube, Vimeo, web video).' }
        },
        required: ['title', 'video_path']
    };

    async invoke(input: { title?: string; video_path: string }): Promise<ToolResult> {
        const vPath = (input.video_path || '').trim();
        if (!vPath) return { content: 'Error: video_path is required.', isError: true };

        const isWeb = /^https?:\/\//i.test(vPath);

        if (isWeb) {
            try {
                const script = `(() => {
                    const v = document.querySelector('video');
                    if (!v) return { found: false, title: document.title, url: location.href };
                    const skipBtn = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button');
                    const isAd = Boolean(skipBtn) || (v.duration > 0 && v.duration < 60 && Boolean(document.querySelector('.ad-showing, .ad-container')));
                    return {
                        found: true,
                        duration: v.duration || 0,
                        videoWidth: v.videoWidth || 0,
                        videoHeight: v.videoHeight || 0,
                        currentTime: v.currentTime || 0,
                        title: document.title || '',
                        isAd: isAd,
                        url: location.href
                    };
                })()`;

                const res = await mcpClientManager.callTool('arc-browser', 'browser_evaluate', { function: script });
                let data: any = res.content;
                if (typeof data === 'string') {
                    try { data = JSON.parse(data); } catch {}
                }

                if (!data || !data.found) {
                    return {
                        content: JSON.stringify({
                            source: 'web',
                            path: vPath,
                            status: 'No active HTML5 <video> element detected on the page. Navigate to the video page first via browser_navigate.',
                            raw: data
                        }, null, 2)
                    };
                }

                const result: VideoProbeResult = {
                    source: 'web',
                    path: vPath,
                    durationSeconds: Math.round(data.duration * 100) / 100,
                    formattedDuration: formatSeconds(data.duration),
                    width: data.videoWidth,
                    height: data.videoHeight,
                    isAdDetected: data.isAd,
                    title: data.title
                };
                return { content: JSON.stringify(result, null, 2) };
            } catch (err: any) {
                return { content: `Error probing web video: ${err?.message || String(err)}`, isError: true };
            }
        }

        // Local file probing via ffprobe
        const missingErr = await assertLocalVideoExists(vPath);
        if (missingErr) return missingErr;

        try {
            const ffprobeBin = await binaryManager.ensureBinary('ffprobe');
            const probeCmd = `${mediaExecutable(ffprobeBin)} -v error -print_format json -show_format -show_streams ${mediaPathArgument(vPath)}`;
            const probeRes = await terminalService.runCommand(probeCmd);

            if (!probeRes.success) {
                throw new Error(extractFfmpegError(probeRes.stderr, `ffprobe failed with exit code ${probeRes.exitCode}`));
            }

            const parsed = JSON.parse(probeRes.stdout || '{}');
            if (!parsed || (!parsed.format && (!Array.isArray(parsed.streams) || parsed.streams.length === 0))) {
                throw new Error(`ffprobe returned no media streams or format metadata for ${vPath}`);
            }
            const vStream = parsed.streams?.find((s: any) => s.codec_type === 'video');
            const aStreams = parsed.streams?.filter((s: any) => s.codec_type === 'audio') || [];

            let fps: number | undefined;
            if (vStream?.r_frame_rate) {
                const parts = vStream.r_frame_rate.split('/');
                if (parts.length === 2 && Number(parts[1]) > 0) {
                    fps = Math.round((Number(parts[0]) / Number(parts[1])) * 100) / 100;
                }
            }

            const dur = Number(parsed.format?.duration || vStream?.duration || 0);
            const result: VideoProbeResult = {
                source: 'local',
                path: vPath,
                durationSeconds: Math.round(dur * 100) / 100,
                formattedDuration: formatSeconds(dur),
                width: vStream?.width || 0,
                height: vStream?.height || 0,
                fps,
                codec: vStream?.codec_name,
                bitrateKbps: parsed.format?.bit_rate ? Math.round(Number(parsed.format.bit_rate) / 1000) : undefined,
                fileSizeBytes: parsed.format?.size ? Number(parsed.format.size) : undefined,
                audioTracks: aStreams.length
            };
            return { content: JSON.stringify(result, null, 2) };
        } catch (err: any) {
            return { content: `Error probing local video with ffprobe: ${err?.message || String(err)}`, isError: true };
        }
    }
}

// =============================================================================
// 2. VIDEO SCENES TOOL
// =============================================================================
export class VideoScenesTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.VideoScenes;
    readonly description = 'Detect scene-change cuts and key event transitions in video using ffmpeg scene detection filter. Returns timestamp array.';
    readonly category = ToolCategory.Media;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Extracting scene transitions'." },
            video_path: { type: 'string', description: 'Local path to video file.' },
            threshold: { type: 'number', description: 'Scene cut detection sensitivity (0.1 = high sensitivity, 0.4 = low sensitivity, default 0.25).' },
            max_scenes: { type: 'integer', description: 'Maximum scene cuts to return (default 25).' }
        },
        required: ['title', 'video_path']
    };

    async invoke(input: { title?: string; video_path: string; threshold?: number; max_scenes?: number }): Promise<ToolResult> {
        const vPath = (input.video_path || '').trim();
        const threshold = input.threshold ?? 0.25;
        const maxScenes = input.max_scenes ?? 25;

        if (!vPath) return { content: 'Error: video_path is required.', isError: true };

        if (/^https?:\/\//i.test(vPath)) {
            return { content: 'Error: video_scenes only supports local video files.', isError: true };
        }
        const missingErr = await assertLocalVideoExists(vPath);
        if (missingErr) return missingErr;

        try {
            const ffmpegBin = await binaryManager.ensureBinary('ffmpeg');
            const cmd = `${mediaExecutable(ffmpegBin)} -hide_banner -i ${mediaPathArgument(vPath)} -vf "select='gt(scene,${threshold})',showinfo" -f null -`;
            const res = await terminalService.runCommand(cmd, undefined, 60_000);
            if (!res.success) {
                throw new Error(extractFfmpegError(res.stderr || res.output, `ffmpeg scene detection failed with exit code ${res.exitCode}`));
            }
            const rawOutput = res.stderr || res.output || res.stdout;

            const regex = /pts_time:([0-9.]+)/g;
            const cuts: VideoSceneCut[] = [];
            let match;
            let idx = 1;

            while ((match = regex.exec(rawOutput)) !== null && cuts.length < maxScenes) {
                const secs = parseFloat(match[1]);
                cuts.push({
                    index: idx++,
                    seconds: Math.round(secs * 100) / 100,
                    timestamp: formatSeconds(secs),
                    score: threshold
                });
            }

            return {
                content: JSON.stringify({
                    video_path: vPath,
                    detected_scene_cuts: cuts.length,
                    threshold_used: threshold,
                    scenes: cuts
                }, null, 2)
            };
        } catch (err: any) {
            return { content: `Error detecting scene cuts: ${err?.message || String(err)}`, isError: true };
        }
    }
}

// =============================================================================
// 3. VIDEO CONTACT SHEET TOOL (THE TOKEN LEVER)
// =============================================================================
export class VideoContactSheetTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.VideoContactSheet;
    readonly description = 'Composite multiple video timestamps into 1 single tiled image contact sheet (e.g. 3x3 grid = 9 frames). Allows viewing full video sequence in 1 visual turn.';
    readonly category = ToolCategory.Media;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Generating 9-frame contact sheet'." },
            video_path: { type: 'string', description: 'Local file path or web URL of the video.' },
            grid: { type: 'string', enum: ['2x2', '3x3', '4x3'], description: "Tiling grid dimensions: '3x3' (9 frames, default), '2x2' (4 frames), or '4x3' (12 frames)." },
            start_time: { type: 'number', description: 'Optional start offset in seconds (e.g. 1.25) to sample a high-speed/slow-motion window.' },
            end_time: { type: 'number', description: 'Optional end offset in seconds (e.g. 1.75) to restrict sampling window.' },
            timestamps: {
                type: 'array',
                items: { type: 'number', description: 'Offset in seconds' },
                description: 'Optional custom list of timestamp seconds to sample. If omitted, samples evenly across range or full video duration.'
            },
            output_path: { type: 'string', description: 'Optional target path to save the generated image.' }
        },
        required: ['title', 'video_path']
    };

    async invoke(input: {
        title?: string;
        video_path: string;
        grid?: '2x2' | '3x3' | '4x3';
        start_time?: number;
        end_time?: number;
        timestamps?: number[];
        output_path?: string;
    }): Promise<ToolResult> {
        const vPath = (input.video_path || '').trim();
        if (!vPath) return { content: 'Error: video_path is required.', isError: true };

        const grid = input.grid || '3x3';
        if (!['2x2', '3x3', '4x3'].includes(grid)) return { content: 'Error: Invalid contact sheet grid.', isError: true };
        const [cols, rows] = grid.split('x').map(Number);
        const totalFrames = cols * rows;
        const outputPath = input.output_path || getTempImagePath(`contact_sheet_${grid}`);
        const isWeb = /^https?:\/\//i.test(vPath);
        const rangeStart = typeof input.start_time === 'number' ? Math.max(0, input.start_time) : 0;
        const rangeEnd = typeof input.end_time === 'number' && input.end_time > rangeStart ? input.end_time : 0;

        if (isWeb) {
            try {
                const evalCode = `(async () => {
                    const v = document.querySelector('video');
                    if (!v) return { success: false, error: 'No <video> element found on active page' };
                    
                    const duration = v.duration || 0;
                    if (duration <= 0) return { success: false, error: 'Video duration is 0 or not loaded' };
                    
                    const totalFrames = ${totalFrames};
                    const cols = ${cols};
                    const rows = ${rows};
                    const customTs = ${JSON.stringify(input.timestamps || [])};
                    
                    let ts = [];
                    if (customTs && customTs.length === totalFrames) {
                        ts = customTs;
                    } else {
                        const rStart = ${rangeStart};
                        const rEnd = ${rangeEnd} > rStart ? Math.min(duration, ${rangeEnd}) : duration;
                        const rDur = Math.max(0.01, rEnd - rStart);
                        const step = rDur / (totalFrames + 1);
                        for (let i = 1; i <= totalFrames; i++) ts.push(Math.round((rStart + step * i) * 1000) / 1000);
                    }

                    const canvas = document.createElement('canvas');
                    canvas.width = 1200;
                    canvas.height = 675;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) return { success: false, error: 'Failed to create 2d canvas context' };

                    ctx.fillStyle = '#090B0E';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);

                    const cellW = canvas.width / cols;
                    const cellH = canvas.height / rows;

                    const seekTo = (t) => new Promise((resolve) => {
                        let done = false;
                        const onSeeked = () => {
                            if (done) return;
                            done = true;
                            v.removeEventListener('seeked', onSeeked);
                            resolve();
                        };
                        v.addEventListener('seeked', onSeeked);
                        v.currentTime = t;
                        setTimeout(onSeeked, 3500);
                    });

                    const formatTime = (secs) => {
                        const m = Math.floor(secs / 60);
                        const s = Math.floor(secs % 60);
                        const ms = Math.floor((secs - Math.floor(secs)) * 1000);
                        if (ms > 0) {
                            return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s + '.' + ms.toString().padStart(3, '0').slice(0, 2);
                        }
                        return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
                    };

                    const originalTime = v.currentTime;
                    const originalPaused = v.paused;
                    if (!originalPaused) v.pause();

                    for (let i = 0; i < ts.length; i++) {
                        const t = ts[i];
                        await seekTo(t);
                        const col = i % cols;
                        const row = Math.floor(i / cols);
                        const x = col * cellW;
                        const y = row * cellH;

                        ctx.drawImage(v, x, y, cellW, cellH);

                        const label = formatTime(t);
                        ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
                        ctx.fillRect(x + 6, y + 6, 84, 22);
                        ctx.fillStyle = '#FFFFFF';
                        ctx.font = 'bold 12px system-ui, sans-serif';
                        ctx.fillText(label, x + 10, y + 22);
                    }

                    v.currentTime = originalTime;
                    if (!originalPaused) v.play().catch(() => {});

                    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
                    return { success: true, dataUrl, timestamps: ts, width: canvas.width, height: canvas.height };
                })()`;

                const res = await mcpClientManager.callTool('arc-browser', 'browser_evaluate', { function: evalCode });
                let resultData: any = res.content;
                if (typeof resultData === 'string') {
                    try { resultData = JSON.parse(resultData); } catch {}
                }

                if (!resultData?.success || !resultData?.dataUrl) {
                    return { content: `Failed to composite web video frames: ${resultData?.error || 'Unknown error'}`, isError: true };
                }

                const base64Data = resultData.dataUrl.replace(/^data:image\/\w+;base64,/, '');
                const nodeFs = getNodeModule<any>('fs');
                if (nodeFs) {
                    nodeFs.writeFileSync(outputPath, Buffer.from(base64Data, 'base64'));
                }

                return {
                    content: JSON.stringify({
                        status: 'success',
                        source: 'web_canvas',
                        contact_sheet_path: outputPath,
                        grid: grid,
                        frames_count: totalFrames,
                        timestamps_sampled: resultData.timestamps,
                        dimensions: `${resultData.width}x${resultData.height}`,
                        instructions: `Inspect the contact sheet visually via read_file(${mediaPathArgument(outputPath)}) or vision input.`
                    }, null, 2)
                };
            } catch (err: any) {
                return { content: `Error generating web video contact sheet: ${err?.message || String(err)}`, isError: true };
            }
        }

        // Path A: Local Video File via ffmpeg tile filter
        const missingErr = await assertLocalVideoExists(vPath);
        if (missingErr) return missingErr;

        try {
            const ffprobeBin = await binaryManager.ensureBinary('ffprobe');
            const probeCmd = `${mediaExecutable(ffprobeBin)} -v error -print_format json -show_format ${mediaPathArgument(vPath)}`;
            const probeRes = await terminalService.runCommand(probeCmd);
            if (!probeRes.success) {
                throw new Error(extractFfmpegError(probeRes.stderr, `ffprobe failed with exit code ${probeRes.exitCode}`));
            }
            const probeData = JSON.parse(probeRes.stdout || '{}');
            const dur = Number(probeData.format?.duration || 0);

            if (dur <= 0) {
                return { content: `Error: Unable to determine valid duration for video: ${vPath}`, isError: true };
            }

            const rStart = rangeStart;
            const rEnd = rangeEnd > rStart ? Math.min(dur, rangeEnd) : dur;
            const rDur = Math.max(0.01, rEnd - rStart);
            const interval = Math.max(0.001, rDur / (totalFrames + 1));
            const fpsFilter = `fps=1/${interval.toFixed(4)}`;
            const tileFilter = `scale=400:-1,tile=${grid}`;

            const ffmpegBin = await binaryManager.ensureBinary('ffmpeg');
            const ssPart = rStart > 0 ? `-ss ${rStart.toFixed(3)} ` : '';
            const toPart = rEnd < dur ? `-to ${rEnd.toFixed(3)} ` : '';
            const ffmpegCmd = `${mediaExecutable(ffmpegBin)} -hide_banner ${ssPart}${toPart}-i ${mediaPathArgument(vPath)} -vf "${fpsFilter},${tileFilter}" -frames:v 1 -y ${mediaPathArgument(outputPath)}`;
            const ffRes = await terminalService.runCommand(ffmpegCmd);

            if (!ffRes.success) {
                throw new Error(extractFfmpegError(ffRes.stderr, `ffmpeg contact sheet generation failed with code ${ffRes.exitCode}`));
            }

            return {
                content: JSON.stringify({
                    status: 'success',
                    source: 'local_ffmpeg',
                    contact_sheet_path: outputPath,
                    grid: grid,
                    total_frames: totalFrames,
                    video_duration: dur,
                    range: { start_time: rStart, end_time: rEnd },
                    sample_interval_seconds: Math.round(interval * 1000) / 1000,
                    instructions: `Inspect the contact sheet visually via read_file(${mediaPathArgument(outputPath)}).`
                }, null, 2)
            };
        } catch (err: any) {
            return { content: `Error generating local contact sheet: ${err?.message || String(err)}`, isError: true };
        }
    }
}

// =============================================================================
// 4. VIDEO FRAME TOOL (HIGH-RES TIMESTAMP & ROI ZOOM)
// =============================================================================
export class VideoFrameTool implements ICopilotTool<{}> {
    readonly toolName = ToolName.VideoFrame;
    readonly description = 'Extract high-resolution image frames at a specific millisecond timestamp or across a slow-motion/high-speed time range, with optional region-of-interest (ROI) crop.';
    readonly category = ToolCategory.Media;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            title: { type: 'string', description: "Brief 2-5 word description of what the agent is doing with this tool call, e.g. 'Extracting frame at 12.450s'." },
            video_path: { type: 'string', description: 'Local path or web URL to video.' },
            timestamp: { type: ['string', 'number'], description: "Time offset to capture, e.g. '42.5', '12450ms', or '00:01:24.450'. Required unless start_time and end_time are provided." },
            start_time: { type: ['string', 'number'], description: "Optional start offset for range / slow-motion burst capture (e.g. '12.100' or '12100ms')." },
            end_time: { type: ['string', 'number'], description: "Optional end offset for range / slow-motion burst capture (e.g. '12.600' or '12600ms')." },
            fps: { type: 'number', description: "Sample rate (frames per second) for range burst capture. Default: 10 (or up to 60 for slow motion)." },
            crop_roi: {
                type: 'object',
                properties: {
                    x: { type: 'integer', description: 'Left pixel coordinate of bounding box' },
                    y: { type: 'integer', description: 'Top pixel coordinate of bounding box' },
                    width: { type: 'integer', description: 'Width of bounding box' },
                    height: { type: 'integer', description: 'Height of bounding box' }
                },
                required: ['x', 'y', 'width', 'height'],
                description: 'Optional pixel crop box to zoom in on small components or text markings.'
            },
            output_path: { type: 'string', description: 'Optional destination file path (for single frame) or directory (for burst range).' }
        },
        required: ['title', 'video_path']
    };

    async invoke(input: {
        title?: string;
        video_path: string;
        timestamp?: string | number;
        start_time?: string | number;
        end_time?: string | number;
        fps?: number;
        crop_roi?: { x: number; y: number; width: number; height: number };
        output_path?: string;
    }): Promise<ToolResult> {
        const vPath = (input.video_path || '').trim();
        if (!vPath) return { content: 'Error: video_path is required.', isError: true };

        const isRange = input.start_time !== undefined && input.end_time !== undefined;
        const isWeb = /^https?:\/\//i.test(vPath);
        const nodeFs = getNodeModule<any>('fs');

        // Path A: Range Burst Extraction Mode (Slow Motion / High-Speed Sampling)
        if (isRange) {
            const startSec = parseTimestampToSeconds(input.start_time);
            const endSec = parseTimestampToSeconds(input.end_time);
            if (endSec <= startSec) {
                return { content: `Error: end_time (${endSec}s) must be greater than start_time (${startSec}s).`, isError: true };
            }
            const sampleFps = input.fps && input.fps > 0 ? Math.min(60, input.fps) : 10;
            const outputDir = input.output_path || getTempBurstDir('slowmo');
            if (nodeFs && !nodeFs.existsSync(outputDir)) {
                nodeFs.mkdirSync(outputDir, { recursive: true });
            }

            if (isWeb) {
                try {
                    const evalCode = `(async () => {
                        const v = document.querySelector('video');
                        if (!v) return { success: false, error: 'No <video> element found on page' };
                        const start = ${startSec};
                        const end = ${endSec};
                        const fps = ${sampleFps};
                        const step = 1 / fps;
                        const frames = [];
                        const seekTo = (t) => new Promise((res) => {
                            let done = false;
                            const handler = () => { if (!done) { done = true; v.removeEventListener('seeked', handler); res(); } };
                            v.addEventListener('seeked', handler);
                            v.currentTime = t;
                            setTimeout(handler, 3500);
                        });
                        const origT = v.currentTime;
                        const origPaused = v.paused;
                        if (!origPaused) v.pause();

                        const crop = ${JSON.stringify(input.crop_roi || null)};
                        const canvas = document.createElement('canvas');
                        canvas.width = crop ? crop.width : (v.videoWidth || 1280);
                        canvas.height = crop ? crop.height : (v.videoHeight || 720);
                        const ctx = canvas.getContext('2d');
                        if (!ctx) return { success: false, error: 'Canvas 2d context unavailable' };

                        let cur = start;
                        let idx = 0;
                        while (cur <= end + 0.0001 && idx < 60) {
                            await seekTo(cur);
                            if (crop) {
                                ctx.drawImage(v, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
                            } else {
                                ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                            }
                            frames.push({
                                index: idx,
                                timestamp_sec: Math.round(cur * 1000) / 1000,
                                dataUrl: canvas.toDataURL('image/jpeg', 0.90)
                            });
                            cur += step;
                            idx++;
                        }

                        v.currentTime = origT;
                        if (!origPaused) v.play().catch(() => {});
                        return { success: true, frames };
                    })()`;

                    const res = await mcpClientManager.callTool('arc-browser', 'browser_evaluate', { function: evalCode });
                    let resultData: any = res.content;
                    if (typeof resultData === 'string') {
                        try { resultData = JSON.parse(resultData); } catch {}
                    }
                    if (!resultData?.success || !Array.isArray(resultData.frames)) {
                        return { content: `Web slow-motion frame burst failed: ${resultData?.error || 'Unknown error'}`, isError: true };
                    }

                    const savedFrames: any[] = [];
                    for (const f of resultData.frames) {
                        const fname = `frame_${String(f.index).padStart(3, '0')}_${f.timestamp_sec.toFixed(3).replace('.', '_')}s.jpg`;
                        const fpath = `${outputDir}/${fname}`;
                        if (nodeFs) {
                            const b64 = f.dataUrl.replace(/^data:image\/\w+;base64,/, '');
                            nodeFs.writeFileSync(fpath, Buffer.from(b64, 'base64'));
                        }
                        savedFrames.push({
                            index: f.index,
                            timestamp_seconds: f.timestamp_sec,
                            timestamp_formatted: formatSeconds(f.timestamp_sec),
                            file_path: fpath
                        });
                    }

                    return {
                        content: JSON.stringify({
                            status: 'success',
                            mode: 'range_burst',
                            source: 'web_canvas',
                            burst_dir: outputDir,
                            frames_extracted: savedFrames.length,
                            range: { start_time: startSec, end_time: endSec, fps: sampleFps },
                            frames: savedFrames
                        }, null, 2)
                    };
                } catch (err: any) {
                    return { content: `Error extracting web range frames: ${err?.message || String(err)}`, isError: true };
                }
            }

            // Local video range burst via ffmpeg
            const missingRangeErr = await assertLocalVideoExists(vPath);
            if (missingRangeErr) return missingRangeErr;

            try {
                const ffmpegBin = await binaryManager.ensureBinary('ffmpeg');
                const vfParts: string[] = [`fps=${sampleFps}`];
                if (input.crop_roi) {
                    vfParts.push(`crop=${input.crop_roi.width}:${input.crop_roi.height}:${input.crop_roi.x}:${input.crop_roi.y}`);
                }
                const vfArg = `-vf "${vfParts.join(',')}"`;
                const outPattern = `${outputDir}/frame_%03d.jpg`;
                const ffmpegCmd = `${mediaExecutable(ffmpegBin)} -hide_banner -ss ${startSec.toFixed(3)} -to ${endSec.toFixed(3)} -i ${mediaPathArgument(vPath)} ${vfArg} -q:v 2 ${mediaPathArgument(outPattern)}`;
                const ffRes = await terminalService.runCommand(ffmpegCmd);

                if (!ffRes.success) {
                    throw new Error(extractFfmpegError(ffRes.stderr, `ffmpeg burst extraction failed with code ${ffRes.exitCode}`));
                }

                const savedFrames: any[] = [];
                if (nodeFs && nodeFs.existsSync(outputDir)) {
                    const files = nodeFs.readdirSync(outputDir).filter((fn: string) => fn.startsWith('frame_') && fn.endsWith('.jpg')).sort();
                    const step = 1 / sampleFps;
                    files.forEach((fn: string, i: number) => {
                        const tsSec = Math.round((startSec + i * step) * 1000) / 1000;
                        savedFrames.push({
                            index: i,
                            timestamp_seconds: tsSec,
                            timestamp_formatted: formatSeconds(tsSec),
                            file_path: `${outputDir}/${fn}`
                        });
                    });
                }

                return {
                    content: JSON.stringify({
                        status: 'success',
                        mode: 'range_burst',
                        source: 'local_ffmpeg',
                        burst_dir: outputDir,
                        frames_extracted: savedFrames.length,
                        range: { start_time: startSec, end_time: endSec, fps: sampleFps },
                        frames: savedFrames
                    }, null, 2)
                };
            } catch (err: any) {
                return { content: `Error extracting local range burst: ${err?.message || String(err)}`, isError: true };
            }
        }

        // Path B: Single Frame Mode (Sub-millisecond Precision Two-Stage Seek)
        const targetSec = parseTimestampToSeconds(input.timestamp !== undefined ? input.timestamp : 0);
        const formattedTs = formatSeconds(targetSec);
        const outputPath = input.output_path || getTempImagePath(`frame_${targetSec.toFixed(3).replace('.', '_')}s`);

        if (isWeb) {
            try {
                const evalCode = `(async () => {
                    const v = document.querySelector('video');
                    if (!v) return { success: false, error: 'No <video> element found' };
                    
                    const targetSec = ${targetSec};
                    const seekTo = (t) => new Promise((res) => {
                        let done = false;
                        const handler = () => { if (!done) { done = true; v.removeEventListener('seeked', handler); res(); } };
                        v.addEventListener('seeked', handler);
                        v.currentTime = t;
                        setTimeout(handler, 3500);
                    });
                    
                    await seekTo(targetSec);
                    const crop = ${JSON.stringify(input.crop_roi || null)};
                    const canvas = document.createElement('canvas');
                    canvas.width = crop ? crop.width : (v.videoWidth || 1280);
                    canvas.height = crop ? crop.height : (v.videoHeight || 720);
                    const ctx = canvas.getContext('2d');
                    if (!ctx) return { success: false, error: 'No 2d canvas context' };

                    if (crop) {
                        ctx.drawImage(v, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
                    } else {
                        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                    }
                    return { success: true, dataUrl: canvas.toDataURL('image/jpeg', 0.95), width: canvas.width, height: canvas.height };
                })()`;

                const res = await mcpClientManager.callTool('arc-browser', 'browser_evaluate', { function: evalCode });
                let resultData: any = res.content;
                if (typeof resultData === 'string') {
                    try { resultData = JSON.parse(resultData); } catch {}
                }

                if (!resultData?.success || !resultData?.dataUrl) {
                    return { content: `Failed to extract web frame: ${resultData?.error || 'Unknown error'}`, isError: true };
                }

                const base64Data = resultData.dataUrl.replace(/^data:image\/\w+;base64,/, '');
                if (nodeFs) {
                    nodeFs.writeFileSync(outputPath, Buffer.from(base64Data, 'base64'));
                }

                return {
                    content: JSON.stringify({
                        status: 'success',
                        mode: 'single_frame',
                        source: 'web_frame',
                        frame_path: outputPath,
                        timestamp_seconds: targetSec,
                        timestamp_formatted: formattedTs,
                        crop_roi: input.crop_roi || null,
                        resolution: `${resultData.width}x${resultData.height}`
                    }, null, 2)
                };
            } catch (err: any) {
                return { content: `Error extracting web frame: ${err?.message || String(err)}`, isError: true };
            }
        }

        // Local video frame extraction via ffmpeg with millisecond two-stage seek
        const missingFrameErr = await assertLocalVideoExists(vPath);
        if (missingFrameErr) return missingFrameErr;

        try {
            const ffmpegBin = await binaryManager.ensureBinary('ffmpeg');
            const fastSeek = Math.max(0, targetSec - 1);
            const accurateSeek = targetSec - fastSeek;
            const fastSeekArg = fastSeek > 0 ? `-ss ${fastSeek.toFixed(3)} ` : '';
            const vfPart = input.crop_roi ? `-vf "crop=${input.crop_roi.width}:${input.crop_roi.height}:${input.crop_roi.x}:${input.crop_roi.y}" ` : '';
            const ffmpegCmd = `${mediaExecutable(ffmpegBin)} -hide_banner ${fastSeekArg}-i ${mediaPathArgument(vPath)} -ss ${accurateSeek.toFixed(3)} ${vfPart}-vframes 1 -q:v 2 -y ${mediaPathArgument(outputPath)}`;
            const ffRes = await terminalService.runCommand(ffmpegCmd);

            if (!ffRes.success) {
                throw new Error(extractFfmpegError(ffRes.stderr, `ffmpeg frame extraction failed with code ${ffRes.exitCode}`));
            }

            return {
                content: JSON.stringify({
                    status: 'success',
                    mode: 'single_frame',
                    source: 'local_frame',
                    frame_path: outputPath,
                    timestamp_seconds: targetSec,
                    timestamp_formatted: formattedTs,
                    crop_roi: input.crop_roi || null,
                    instructions: `Inspect the extracted frame visually via read_file(${mediaPathArgument(outputPath)}).`
                }, null, 2)
            };
        } catch (err: any) {
            return { content: `Error extracting frame: ${err?.message || String(err)}`, isError: true };
        }
    }
}

// Auto-register in ToolRegistry
ToolRegistry.registerTool(new VideoProbeTool());
ToolRegistry.registerTool(new VideoScenesTool());
ToolRegistry.registerTool(new VideoContactSheetTool());
ToolRegistry.registerTool(new VideoFrameTool());
