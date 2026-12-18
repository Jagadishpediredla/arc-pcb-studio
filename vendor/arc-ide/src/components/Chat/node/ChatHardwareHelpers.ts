import { parseCompileOutput } from '../../../utils/compileOutputParser';

export function resolveFriendlyBoardName(fqbnOrName?: string): string {
    if (!fqbnOrName) return 'Arduino Device';
    const trimmed = fqbnOrName.trim();
    if (!trimmed.includes(':')) return trimmed;

    const lower = trimmed.toLowerCase();
    if (lower === 'esp32:esp32:esp32') return 'ESP32 Dev Module';
    if (lower.includes('esp32s3') || lower.includes('esp32:esp32:esp32s3')) return 'ESP32-S3 Dev Module';
    if (lower.includes('esp32c3') || lower.includes('esp32:esp32:esp32c3')) return 'ESP32-C3 Dev Module';
    if (lower === 'arduino:avr:uno') return 'Arduino Uno';
    if (lower === 'arduino:avr:nano') return 'Arduino Nano';
    if (lower === 'arduino:avr:mega') return 'Arduino Mega 2560';
    if (lower.includes('nodemcu') || lower.includes('esp8266:esp8266')) return 'NodeMCU 1.0 (ESP-12E)';
    if (lower.includes('rpipico') || lower.includes('rp2040')) return 'Raspberry Pi Pico';
    if (lower.includes('stm32') || lower.includes('genf1')) return 'STM32F103C8 (BluePill)';
    if (lower === 'arduino:avr:leonardo') return 'Arduino Leonardo';

    try {
        const memory = JSON.parse(localStorage.getItem('arc_board_memory') || '{}');
        for (const key in memory) {
            if (memory[key]?.fqbn === trimmed && memory[key]?.boardName) {
                return memory[key].boardName;
            }
        }
    } catch {}

    const parts = trimmed.split(':');
    if (parts.length >= 3) {
        return parts[2].replace(/_/g, ' ').toUpperCase();
    }
    return trimmed;
}

export function parseHardwareStep(step: any) {
    if (!step) return null;
    const toolName = String(step.tool || step.title || '').toLowerCase();
    const isHw = step.type === 'build' || 
                 step.type === 'upload' || 
                 toolName.includes('compile') || 
                 toolName.includes('upload') || 
                 toolName.includes('arduino_sketch') ||
                 (step.type === 'tool' && (step.tool === 'compile_sketch' || step.tool === 'upload_sketch' || step.tool === 'compile_arduino_sketch' || step.tool === 'upload_arduino_sketch'));
    if (!isHw) return null;

    const isUpload = step.type === 'upload' || toolName.includes('upload');
    
    let board = step.details?.args?.board || step.details?.args?.fqbn || step.details?.board || 'Arduino Device';
    let port = step.details?.args?.port || step.details?.port || undefined;
    let success = step.status === 'complete';
    let log = step.details?.error || step.details?.log;
    let flash = step.details?.flash;
    let ram = step.details?.ram;
    let duration = step.details?.duration || 0;

    const rawResult = step.details?.result;
    let resultStr = typeof rawResult === 'string' 
        ? rawResult 
        : (rawResult?.text || rawResult?.error || rawResult?.log || rawResult?.output || step.details?.log || '');
    
    let parsedText = '';
    let resultObj: any = null;

    if (rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)) {
        resultObj = rawResult;
        if (typeof rawResult.text === 'string') parsedText = rawResult.text;
        else if (typeof rawResult.error === 'string') parsedText = rawResult.error;
        else if (typeof rawResult.log === 'string') parsedText = rawResult.log;
    } else if (resultStr) {
        if (typeof resultStr === 'string') {
            parsedText = resultStr;
            let current = resultStr.trim();
            let attempts = 0;
            while (typeof current === 'string' && attempts < 5) {
                if ((current.startsWith('{') && current.endsWith('}')) || (current.startsWith('[') && current.endsWith(']'))) {
                    try {
                        const parsed = JSON.parse(current);
                        if (typeof parsed === 'object') {
                            resultObj = parsed;
                            current = parsed;
                        } else {
                            parsedText = String(parsed);
                            break;
                        }
                    } catch (e) {
                        try {
                            const sanitized = current
                                .replace(/\r/g, '\\r')
                                .replace(/\n/g, '\\n')
                                .replace(/\t/g, '\\t');
                            const parsed = JSON.parse(sanitized);
                            if (typeof parsed === 'object') {
                                resultObj = parsed;
                                current = parsed;
                            } else {
                                parsedText = String(parsed);
                                break;
                            }
                        } catch (e2) {
                            break;
                        }
                    }
                    attempts++;
                } else {
                    break;
                }
            }
        }
    }

    const hasExplicitSuccess = Boolean(resultObj && (resultObj.status === 'success' || resultObj.success === true));
    const hasExplicitFailure = Boolean(resultObj && (resultObj.status === 'failed' || resultObj.status === 'error' || resultObj.success === false));

    if (resultObj) {
        if (hasExplicitFailure) {
            success = false;
        } else if (hasExplicitSuccess) {
            success = true;
        }
        board = resultObj.boardName || resultObj.board || board;
        port = resultObj.port || port;
        duration = Number(resultObj.duration || resultObj.duration_ms || duration || 0);
        log = resultObj.errors || resultObj.log || resultObj.error || resultObj.text || log;
        
        if (resultObj.flash) {
            flash = {
                used: Number(resultObj.flash.used || 0),
                total: Number(resultObj.flash.total || resultObj.flash.max || 0),
                max: Number(resultObj.flash.max || resultObj.flash.total || 0),
                percent: Number(resultObj.flash.percent ?? (resultObj.flash.max ? Math.round((resultObj.flash.used / resultObj.flash.max) * 100) : 0))
            };
        }
        if (resultObj.ram) {
            ram = {
                used: Number(resultObj.ram.used || 0),
                total: Number(resultObj.ram.total || resultObj.ram.max || 0),
                max: Number(resultObj.ram.max || resultObj.ram.total || 0),
                percent: Number(resultObj.ram.percent ?? (resultObj.ram.max ? Math.round((resultObj.ram.used / resultObj.ram.max) * 100) : 0))
            };
        }
    }
    
    const textToParse = typeof log === 'string' ? log : (typeof resultStr === 'string' ? resultStr : (parsedText || ''));
    if (textToParse) {
        // Only inspect text for failure keywords if no explicit status was returned
        if (!hasExplicitSuccess && !hasExplicitFailure) {
            const lower = textToParse.toLowerCase();
            if (
                lower.includes('failed') || 
                lower.includes('error executing') ||
                lower.includes('is not a function') ||
                lower.includes('error:') ||
                lower.includes('exit status') ||
                lower.includes('fatal error') ||
                lower.includes('syntaxerror') ||
                lower.includes('typeerror')
            ) {
                success = false;
                log = textToParse;
            }
        }

        const parsedStats = parseCompileOutput(textToParse);
        if (parsedStats) {
            if (!flash || !flash.total) {
                flash = parsedStats.flash.max > 0 ? {
                    used: parsedStats.flash.used,
                    total: parsedStats.flash.max,
                    percent: parsedStats.flash.percent
                } : flash;
            }
            if (!ram || !ram.total) {
                ram = parsedStats.ram.max > 0 ? {
                    used: parsedStats.ram.used,
                    total: parsedStats.ram.max,
                    percent: parsedStats.ram.percent
                } : ram;
            }
        }

        if (!flash || !flash.total) {
            const flashMatch = textToParse.match(/Flash:\s*(\d+)\s*\/\s*(\d+)\s*bytes\s*\((\d+)%\)/i);
            if (flashMatch) {
                flash = {
                    used: parseInt(flashMatch[1], 10),
                    total: parseInt(flashMatch[2], 10),
                    percent: parseInt(flashMatch[3], 10)
                };
            }
        }
        if (!ram || !ram.total) {
            const ramMatch = textToParse.match(/RAM:\s*(\d+)\s*\/\s*(\d+)\s*bytes\s*\((\d+)%\)/i);
            if (ramMatch) {
                ram = {
                    used: parseInt(ramMatch[1], 10),
                    total: parseInt(ramMatch[2], 10),
                    percent: parseInt(ramMatch[3], 10)
                };
            }
        }
    }

    // Clean up log display: Never dump raw success JSON or success objects as error logs
    if (success) {
        log = undefined;
    } else if (log) {
        if (Array.isArray(log)) {
            log = log.map((e: any) => typeof e === 'string' ? e : (e.message || JSON.stringify(e))).join('\n');
        } else if (typeof log === 'object') {
            log = (log as any).message || (log as any).error || JSON.stringify(log, null, 2);
        }
    }

    // STRICT GUARD: If a build claims "success" but has no flash and no RAM statistics,
    // it was NOT a real completed build (e.g. failed before compiler output). Omit fake card.
    if (success && !isUpload && (!flash || !ram)) {
        return null;
    }

    // If failed or cancelled with zero logs or details, do not render a broken card.
    if (!success && !log && duration === 0) {
        return null;
    }

    return {
        type: isUpload ? ('upload' as const) : ('build' as const),
        success,
        board: resolveFriendlyBoardName(board),
        boardName: resolveFriendlyBoardName(board),
        port,
        duration,
        log: typeof log === 'object' ? JSON.stringify(log, null, 2) : log,
        flash,
        ram
    };
}
