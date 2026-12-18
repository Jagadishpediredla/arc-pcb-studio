import { invoke } from '@tauri-apps/api/core';
import { 
    LocalPort, CLIBoardDetails, CLIBoard, StructuredBoardDetails, RealPinMap 
} from '../../types';
import { 
    isTauri, activeMonitorState, cachedBoardsList, cachedBoardsTimestamp,
    inFlightBoardsPromise, setCachedBoards, setInFlightBoardsPromise,
    getCachedResult, setCachedResult, deduplicatedInvoke, invalidateBoardListCache 
} from './adkCommon';
import { serialService } from '../SerialService';
import { soundService } from '../soundService';
import { notificationService } from '../notificationService';
import { windowService } from '../windowService';
import { normalizeUsbHexId, recordVerifiedBoardUpload } from '../serial/verifiedBoardRegistry';
import { resolveFriendlyBoardName } from '../../components/Chat/node/ChatHardwareHelpers';

let _listPortsInFlightPromise: Promise<LocalPort[]> | null = null;
let _lastListPortsTimestamp = 0;
let _lastListPortsResult: LocalPort[] = [];

export const adkHardware = {
    compile: async (
        path: string, 
        board: string, 
        options?: { exportBinaries?: boolean; outputDir?: string; clean?: boolean }
    ): Promise<{ success: boolean; log: string }> => {
        if (!isTauri) {
            try {
                const { adkToolsVcs } = await import('./adkToolsVcs');
                const cli = (typeof process !== 'undefined' && process.platform === 'win32') ? 'arduino-cli.exe' : 'arduino-cli';
                const exportFlag = options?.exportBinaries ? ' --export-binaries' : '';
                const cleanFlag = options?.clean ? ' --clean' : '';

                let sketchDir = path;
                const lastSep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
                if ((path.endsWith('.ino') || path.endsWith('.cpp')) && lastSep >= 0) {
                    sketchDir = path.slice(0, lastSep);
                }
                const sep = path.includes('\\') ? '\\' : '/';
                const parts = board.split(':');
                const baseFqbn = parts.length >= 3 ? `${parts[0]}_${parts[1]}_${parts[2]}` : board.replace(/[^a-zA-Z0-9_-]/g, '_');
                const optSuffix = parts.length >= 4 && parts.slice(3).join(':').trim()
                    ? '_' + parts.slice(3).join('_').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 16)
                    : '';
                const safeFqbn = `${baseFqbn}${optSuffix}`;
                const defaultBuildPath = `${sketchDir}${sep}build${sep}${safeFqbn}`;

                let outDirFlag = '';
                let buildPathFlag = '';
                if (options?.outputDir) {
                    outDirFlag = ` --output-dir "${options.outputDir}"`;
                } else if (!options?.clean) {
                    buildPathFlag = ` --build-path "${defaultBuildPath}"`;
                }

                const res = await adkToolsVcs.runShellCommand(`${cli} compile -b "${board}" --jobs 0 --warnings none --build-property=compiler.c.extra_flags=-g0 --build-property=compiler.cpp.extra_flags=-g0${cleanFlag}${exportFlag}${outDirFlag}${buildPathFlag} "${path}"`);
                const allRaw = (res.stdout + '\n' + res.stderr).trim();
                const rawLines = allRaw.split('\n').map((l: string) => l.trim()).filter(Boolean);
                let cleanedLog = '';
                if (res.success) {
                    const memoryLines = rawLines.filter((line: string) =>
                        /Sketch uses \d+|Global variables use \d+|Used.*bytes.*of program|Flash:|RAM:|bytes \(\d+%\)/i.test(line)
                    );
                    cleanedLog = memoryLines.length > 0
                        ? `Successfully compiled for ${board}.\n` + memoryLines.join('\n')
                        : (rawLines.slice(-6).join('\n') || `Successfully compiled for ${board}.`);
                } else {
                    const diagnosticLines = rawLines.filter((line: string) => {
                        if (line.startsWith('avr-g++') || line.startsWith('xtensa-') || line.startsWith('arm-none-eabi-')) return false;
                        if (line.includes(' -I') || line.includes(' -D') || line.includes(' -w') || line.includes('Used platform')) return false;
                        return true;
                    });
                    cleanedLog = (diagnosticLines.length > 25 ? diagnosticLines.slice(-25) : diagnosticLines).join('\n') || allRaw.slice(-1000);
                }
                return { success: res.success, log: cleanedLog || (res.success ? 'Compile succeeded.' : 'Compile failed.') };
            } catch (err: any) {
                return { success: false, log: String(err) };
            }
        }
        windowService.startBuildProgress();
        try {
            let result: { success: boolean; stdout: string; stderr: string };
            if (options?.exportBinaries || options?.outputDir || options?.clean) {
                try {
                    const extRes = await invoke<any>('compile_with_options', {
                        options: {
                            fqbn: board,
                            path,
                            export_binaries: options?.exportBinaries,
                            output_dir: options?.outputDir,
                            clean: options?.clean
                        }
                    });
                    result = {
                        success: extRes.success,
                        stdout: extRes.stdout || '',
                        stderr: extRes.stderr || ''
                    };
                } catch {
                    result = await invoke<{ success: boolean; stdout: string; stderr: string }>('compile_sketch', { path, fqbn: board });
                }
            } else {
                result = await invoke<{ success: boolean; stdout: string; stderr: string }>('compile_sketch', {
                    path,
                    fqbn: board
                });
            }

            const allRaw = (result.stdout + '\n' + result.stderr).trim();
            const rawLines = allRaw.split('\n').map((l) => l.trim()).filter(Boolean);

            let cleanedLog = '';
            if (result.success) {
                const memoryLines = rawLines.filter((line) =>
                    /Sketch uses \d+|Global variables use \d+|Used.*bytes.*of program|Flash:|RAM:|bytes \(\d+%\)/i.test(line)
                );
                if (memoryLines.length > 0) {
                    cleanedLog = `Successfully compiled for ${board}.\n` + memoryLines.join('\n');
                } else {
                    cleanedLog = rawLines.slice(-6).join('\n') || `Successfully compiled for ${board}.`;
                }
            } else {
                const diagnosticLines = rawLines.filter((line) => {
                    if (line.startsWith('avr-g++') || line.startsWith('xtensa-') || line.startsWith('arm-none-eabi-')) return false;
                    if (line.includes(' -I') || line.includes(' -D') || line.includes(' -w') || line.includes('Used platform')) return false;
                    return true;
                });
                cleanedLog = (diagnosticLines.length > 25 ? diagnosticLines.slice(-25) : diagnosticLines).join('\n') || allRaw.slice(-1000);
            }

            windowService.finishBuildProgress(result.success);
            soundService.play(result.success ? 'build_success' : 'build_error');
            notificationService.notify({
                title: result.success ? 'Compilation Succeeded' : 'Compilation Failed',
                body: result.success ? `Successfully compiled for ${board}` : 'Check Compiler Output for syntax/linker errors',
                type: result.success ? 'success' : 'error'
            });

            return {
                success: result.success,
                log: cleanedLog || (result.success ? 'Compile succeeded.' : 'Compile failed.')
            };
        } catch (e) {
            windowService.finishBuildProgress(false);
            soundService.play('build_error');
            return { success: false, log: String(e) };
        }
    },

    compileStream: async (
        path: string,
        board: string,
        options?: { verbose?: boolean; warnings?: string; workers?: number; optimizeForDebug?: boolean; silentNotification?: boolean }
    ): Promise<boolean> => {
        if (!isTauri) return false;
        if (!options?.silentNotification) {
            windowService.startBuildProgress();
        }
        try {
            const success = await invoke<boolean>('compile_sketch_stream', {
                path,
                fqbn: board,
                verbose: options?.verbose || false,
                warnings: options?.warnings || 'default',
                workers: options?.workers || null,
                optimize_for_debug: options?.optimizeForDebug || false
            });

            if (!options?.silentNotification) {
                windowService.finishBuildProgress(success);
                soundService.play(success ? 'build_success' : 'build_error');
                notificationService.notify({
                    title: success ? 'Compilation Successful' : 'Compilation Failed',
                    body: success ? 'Sketch compiled successfully.' : 'Compilation encountered errors.',
                    type: success ? 'success' : 'error'
                });
            }

            return success;
        } catch (e) {
            if (!options?.silentNotification) {
                windowService.finishBuildProgress(false);
                soundService.play('build_error');
            }
            console.error('[ADK] compileStream error:', e);
            return false;
        }
    },

    cancelBuild: async (): Promise<boolean> => {
        try {
            if (isTauri) {
                try {
                    const { invoke: inv } = await import('@tauri-apps/api/core');
                    await inv('cancel_build_process');
                } catch (e) {
                    console.warn('[ADK] invoke cancel_build_process fallback:', e);
                }
            }
            const { adkToolsVcs } = await import('./adkToolsVcs');
            if (typeof process !== 'undefined' && process.platform === 'win32') {
                await adkToolsVcs.runShellCommand('taskkill /F /T /IM arduino-cli.exe & taskkill /F /T /IM esptool.exe');
            } else {
                await adkToolsVcs.runShellCommand('pkill -f arduino-cli || true');
            }
            return true;
        } catch (e) {
            console.warn('[ADK] cancelBuild error:', e);
            return false;
        }
    },

    upload: async (
        path: string, 
        board: string, 
        port: string, 
        programmer?: string | null, 
        options?: { silentNotification?: boolean }
    ): Promise<{ success: boolean; log: string }> => {
        try {
            await serialService.disconnectForce(port);
            if (isTauri && !port.startsWith('ble://')) {
                const { invoke: inv } = await import('@tauri-apps/api/core');
                await inv('force_release_serial_port', { port });
            }
            await new Promise((r) => setTimeout(r, 200));
        } catch (_) {}

        if (port.startsWith('ble://')) {
            windowService.startBuildProgress();
            try {
                const { arcBleClient } = await import('../ble/arc-ble-client');
                const { adkFsConfig } = await import('./adkFsConfig');
                const bleDevName = port.replace(/^ble:\/\//, '');
                if (!arcBleClient.getIsConnected() && !arcBleClient.isDeviceOnline(bleDevName)) {
                    await arcBleClient.autoConnect(bleDevName);
                }
                const compRes = await adkHardware.compile(path, board, { exportBinaries: true });
                if (!compRes.success) {
                    windowService.finishBuildProgress(false);
                    return { success: false, log: `Wireless BLE Compilation failed:\n${compRes.log}` };
                }
                let binPath = await adkFsConfig.findCompiledBinary(path, board);
                if (!binPath) {
                    windowService.finishBuildProgress(false);
                    return { success: false, log: 'Error: Compiled firmware binary (.bin) not found for BLE OTA.' };
                }
                const binaryData = await adkFsConfig.readBinaryFile(binPath);
                if (!binaryData || binaryData.byteLength === 0) {
                    windowService.finishBuildProgress(false);
                    return { success: false, log: `Error: Could not read binary data from '${binPath}'` };
                }
                const uploadOk = await arcBleClient.uploadFirmware(binaryData.buffer as ArrayBuffer, (pct, sent, total) => {
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('compiler-progress-update', {
                            detail: {
                                active: true,
                                stage: 'uploading',
                                currentStep: `Wireless BLE Flashing: ${pct}% (${sent}/${total} bytes)`,
                                progressPercent: pct
                            }
                        }));
                    }
                }, binPath);
                windowService.finishBuildProgress(uploadOk);
                if (!uploadOk) {
                    return { success: false, log: `Wireless BLE OTA Upload failed to ${bleDevName}.` };
                }
                return {
                    success: true,
                    log: `[SUCCESS] Wireless BLE Upload completed successfully to ${bleDevName} (${binaryData.byteLength} bytes). Device is rebooting.`
                };
            } catch (err: any) {
                windowService.finishBuildProgress(false);
                return { success: false, log: `Wireless BLE Upload error: ${String(err)}` };
            }
        }

        if (!isTauri) {
            try {
                const { adkToolsVcs } = await import('./adkToolsVcs');
                const cli = (typeof process !== 'undefined' && process.platform === 'win32') ? 'arduino-cli.exe' : 'arduino-cli';
                const programmerArg = programmer ? ` -P "${programmer}"` : '';
                const res = await adkToolsVcs.runShellCommand(`${cli} upload -b "${board}" -p "${port}"${programmerArg} "${path}"`);
                return {
                    success: res.success,
                    log: (res.stdout + '\n' + res.stderr).trim() || (res.success ? `Uploaded successfully to ${port}.` : `Failed to upload to ${port}.`)
                };
            } catch (err: any) {
                return { success: false, log: String(err) };
            }
        }
        windowService.startBuildProgress();
        try {
            const result = await invoke<{ success: boolean; stdout: string; stderr: string }>('upload_sketch', {
                path,
                fqbn: board,
                port,
                programmer
            });

            const lines = (result.stdout + result.stderr).split('\n');
            const filteredLines = lines.filter((line) => {
                const trimmed = line.trim();
                if (trimmed.startsWith('Writing at') && !trimmed.includes('100.0%')) return false;
                if (trimmed.includes('[') && trimmed.includes(']') && / \d+\.\d+%/.test(trimmed) && !trimmed.includes('100.0%')) return false;
                return true;
            });

            windowService.finishBuildProgress(result.success);
            if (result.success) {
                const matchedPort = _lastListPortsResult.find(
                    (p) => p.path.toUpperCase() === port.trim().toUpperCase(),
                );
                recordVerifiedBoardUpload(
                    {
                        path: port,
                        vendorId: matchedPort?.vendorId,
                        productId: matchedPort?.productId,
                        serialNumber: matchedPort?.serialNumber,
                        manufacturer: matchedPort?.manufacturer,
                    },
                    resolveFriendlyBoardName(board),
                    board,
                );
            }
            if (!options?.silentNotification) {
                soundService.play(result.success ? 'upload_success' : 'build_error');
                notificationService.notify({
                    title: result.success ? 'Upload Successful' : 'Upload Failed',
                    body: result.success ? `Uploaded successfully to ${port}.` : `Failed to upload to ${port}.`,
                    type: result.success ? 'success' : 'error'
                });
            }

            return {
                success: result.success,
                log: filteredLines.join('\n').trim()
            };
        } catch (e) {
            windowService.finishBuildProgress(false);
            if (!options?.silentNotification) {
                soundService.play('build_error');
            }
            return { success: false, log: String(e) };
        }
    },

    listPorts: async (): Promise<LocalPort[]> => {
        const now = Date.now();
        if (now - _lastListPortsTimestamp < 800) {
            return _lastListPortsResult;
        }
        if (_listPortsInFlightPromise) {
            return _listPortsInFlightPromise;
        }

        _listPortsInFlightPromise = (async () => {
            try {
                let mapped: LocalPort[] = [];
                if (!isTauri) {
                    try {
                        const { adkToolsVcs } = await import('./adkToolsVcs');
                        const cli = (typeof process !== 'undefined' && process.platform === 'win32') ? 'arduino-cli.exe' : 'arduino-cli';
                        const res = await adkToolsVcs.runShellCommand(`${cli} board list --format json`);
                        if (res.success && res.stdout) {
                            const data = JSON.parse(res.stdout);
                            const ports = data.detected_ports || [];
                            mapped = ports.map((p: any) => {
                                const pid = normalizeUsbHexId(p.port?.properties?.pid);
                                const vid = normalizeUsbHexId(p.port?.properties?.vid);
                                const hasBoard = Array.isArray(p.matching_boards) && p.matching_boards.length > 0;
                                const boardName = hasBoard ? p.matching_boards[0]?.name : '';

                                const manufacturer = boardName || p.port?.properties?.manufacturer || p.port?.protocol_label || 'USB Serial Port';
                                return {
                                    path: p.port?.address || '',
                                    manufacturer,
                                    boardName: boardName || manufacturer,
                                    serialNumber: p.port?.properties?.serialNumber || '',
                                    productId: pid,
                                    vendorId: vid,
                                    isUsb: !!(pid || vid || hasBoard || boardName)
                                };
                            }).filter((p: any) => p.path);
                        }
                    } catch (err) {
                        console.warn('[listPorts] CLI fallback failed:', err);
                    }
                } else {
                    try {
                        const ports = await invoke<any[]>('list_serial_ports');
                        mapped = ports.map((p) => {
                            const serialNumber = (p.serialNumber ?? p.serial_number ?? '').toString();
                            const productId = normalizeUsbHexId(p.productId ?? p.product_id);
                            const vendorId = normalizeUsbHexId(p.vendorId ?? p.vendor_id);
                            const isUsb = p.isUsb !== undefined
                                ? Boolean(p.isUsb)
                                : (p.is_usb !== undefined ? Boolean(p.is_usb) : Boolean(productId || vendorId));
                            return {
                                path: p.path,
                                manufacturer: p.manufacturer || 'USB Serial Port',
                                serialNumber,
                                productId,
                                vendorId,
                                isUsb,
                            };
                        });
                    } catch (e) {
                        mapped = [];
                    }
                }

                const filtered = mapped.filter((p) => {
                    const m = (p.manufacturer || '').toLowerCase();
                    const pathLower = (p.path || '').toLowerCase();
                    if (m.includes('bluetooth') || m.includes('standard serial') || m.includes('bthenum') || m === 'microsoft' || pathLower.includes('bth')) {
                        return false;
                    }
                    if (!p.isUsb && (!p.vendorId || p.vendorId === '0') && (!p.productId || p.productId === '0')) {
                        return false;
                    }
                    return true;
                });

                _lastListPortsResult = filtered;
                _lastListPortsTimestamp = Date.now();
                return filtered;
            } finally {
                _listPortsInFlightPromise = null;
            }
        })();

        return _listPortsInFlightPromise;
    },

    startMonitor: async (port: string, baud: number, consumerId: string = 'agent-tool'): Promise<boolean> => {
        const result = await serialService.connect(port, baud, consumerId);
        if (result.success) {
            activeMonitorState.set(port, baud);
        }
        return result.success;
    },

    stopMonitor: async (port: string, consumerId: string = 'agent-tool'): Promise<boolean> => {
        await serialService.disconnect(consumerId, port);
        if (!serialService.isActive(port)) {
            activeMonitorState.delete(port);
        }
        return true;
    },

    isMonitorActive: (port: string | null | undefined): boolean => {
        if (!port) return false;
        return serialService.isActive(port);
    },

    readMonitor: async (port: string): Promise<string[]> => {
        return serialService.getBufferedLines(port);
    },

    manageArduinoSketch: async (params: { 
        action: string;
        path: string;
        board?: string;
        port?: string;
        output_dir?: string;
        description?: string;
    }): Promise<string> => {
        if (!isTauri) return 'Not connected';
        const action = params.action.toLowerCase();
        const fqbn = params.board || 'arduino:avr:uno';
        
        if (action === 'compile' || action === 'verify' || action === 'export_bin' || action === 'export_binaries' || action === 'export') {
            const isExport = action.includes('export') || Boolean(params.output_dir);
            const res = await adkHardware.compile(params.path, fqbn, { exportBinaries: isExport, outputDir: params.output_dir });
            return res.success ? `Success: ${res.log}` : `Failure: ${res.log}`;
        }
        if (action === 'upload') {
            if (!params.port) return 'Error: Serial port required for upload';
            const res = await adkHardware.upload(params.path, fqbn, params.port);
            return res.success ? `Success: ${res.log}` : `Failure: ${res.log}`;
        }
        if (action === 'clean') {
            const { adkToolsVcs } = await import('./adkToolsVcs');
            const res = await adkToolsVcs.runShellCommand('arduino-cli cache clean');
            return res.success ? 'Success: Build cache cleaned.' : `Failure: ${res.log}`;
        }
        return `Unknown action: ${action}`;
    },

    manageArduinoBoard: async (action: string, query?: string, _description?: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        const act = action.toLowerCase();
        if (act === 'list') {
            const boards = await adkHardware.listBoards(query);
            if (boards.length === 0) return 'No boards detected.';
            return boards.map((b) => `- ${b.name} (${b.fqbn})`).join('\n');
        }
        if (act === 'search') {
            const { adkPackages } = await import('./adkPackages');
            const results = await adkPackages.searchBoardPackages(query);
            return JSON.stringify(results, null, 2);
        }
        if (act === 'details') {
            if (!query) return 'Error: board FQBN required for details';
            const details = await adkHardware.getBoardDetails(query);
            return details ? JSON.stringify(details, null, 2) : `No board details found for '${query}'.`;
        }
        if (act === 'list_cores' || act === 'installed_cores') {
            const { adkPackages } = await import('./adkPackages');
            const cores = await adkPackages.getInstalledPlatforms();
            return JSON.stringify(cores, null, 2);
        }
        if (act === 'install_core') {
            if (!query) return 'Error: core ID required';
            const { adkPackages } = await import('./adkPackages');
            return await adkPackages.installCore(query);
        }
        if (act === 'uninstall_core') {
            if (!query) return 'Error: core ID required';
            const { adkPackages } = await import('./adkPackages');
            return await adkPackages.uninstallCore(query);
        }
        return `Unknown action: ${action}`;
    },

    manageArduinoLibrary: async (action: string, query?: string, _description?: string): Promise<string> => {
        if (!isTauri) return 'Not connected';
        const act = action.toLowerCase();
        if (act === 'install') {
            if (!query) return 'Error: library name required';
            const { adkPackages } = await import('./adkPackages');
            return await adkPackages.installLibrary(query);
        }
        if (act === 'uninstall' || act === 'remove') {
            if (!query) return 'Error: library name required';
            const { adkPackages } = await import('./adkPackages');
            return await adkPackages.uninstallLibrary(query);
        }
        if (act === 'search') {
            if (!query) return 'Error: query required';
            const { adkPackages } = await import('./adkPackages');
            const libs = await adkPackages.searchLibraries(query);
            return libs.map((l) => `${l.name} (${l.version}): ${l.sentence}`).join('\n') || 'No libraries found.';
        }
        if (act === 'list') {
            const { adkToolsVcs } = await import('./adkToolsVcs');
            const res = await adkToolsVcs.runShellCommand('arduino-cli lib list --format json');
            if (res.success && res.stdout) {
                try {
                    const data = JSON.parse(res.stdout);
                    const libList = data.installed_libraries || data.libraries || (Array.isArray(data) ? data : []);
                    if (libList.length === 0) return 'No libraries currently installed.';
                    return libList.map((l: any) => {
                        const lib = l.library || l;
                        return `- ${lib.real_name || lib.name} (${lib.version})`;
                    }).join('\n');
                } catch { return res.stdout; }
            }
            return 'Failed to list libraries.';
        }
        return `Unknown action: ${action}`;
    },

    invalidateBoardCache: () => {
        invalidateBoardListCache();
    },

    listBoards: async (query?: string): Promise<CLIBoard[]> => {
        if (!isTauri) return [];
        const trimmedQuery = query?.trim() || '';

        if (!trimmedQuery) {
            const now = Date.now();
            if (cachedBoardsList && (now - cachedBoardsTimestamp < 300000)) {
                return cachedBoardsList;
            }
            if (inFlightBoardsPromise) {
                return inFlightBoardsPromise;
            }
            const promise = (async () => {
                try {
                    const boards = await invoke<any[]>('list_boards', { query: null });
                    const mapped = boards.map((b) => ({ name: b.name, fqbn: b.fqbn, version: '' }));
                    setCachedBoards(mapped);
                    try {
                        localStorage.setItem('arc:cached_installed_boards_v1', JSON.stringify(mapped));
                    } catch {}
                    return mapped;
                } catch (e) {
                    return cachedBoardsList || [];
                } finally {
                    setInFlightBoardsPromise(null);
                }
            })();
            setInFlightBoardsPromise(promise);
            return promise;
        }

        if (cachedBoardsList && (Date.now() - cachedBoardsTimestamp < 300000)) {
            const q = trimmedQuery.toLowerCase();
            return cachedBoardsList.filter((b) => b.name.toLowerCase().includes(q) || b.fqbn.toLowerCase().includes(q));
        }

        try {
            const boards = await invoke<any[]>('list_boards', { query: trimmedQuery });
            return boards.map((b) => ({ name: b.name, fqbn: b.fqbn, version: '' }));
        } catch (e) {
            return [];
        }
    },

    getBoardDetails: async (fqbn: string): Promise<CLIBoardDetails | null> => {
        if (!isTauri) return null;
        return deduplicatedInvoke(`board_details_${fqbn}`, async () => {
            try {
                const raw = await invoke<any>('get_board_details_structured', { fqbn });
                return {
                    fqbn: raw.fqbn || fqbn,
                    name: raw.name || '',
                    platform: {
                        ID: raw.platform?.id || '',
                        installed: raw.platform?.installed || '',
                        latest: raw.platform?.latest || '',
                        name: raw.platform?.name || '',
                        version: raw.platform?.version || '',
                        architecture: raw.platform?.architecture || ''
                    },
                    config_options: (raw.configOptions || raw.config_options || []).map((opt: any) => ({
                        option: opt.option || '',
                        value: opt.value || '',
                        values: (opt.values || []).map((v: any) => ({
                            value: v.value || '',
                            label: v.valueLabel || v.value_label || v.value || '',
                            selected: !!v.selected
                        }))
                    })),
                    cpu: {
                        name: raw.cpu?.name || 'Unknown',
                        architecture: raw.cpu?.architecture || raw.platform?.architecture || '',
                        core: raw.cpu?.core || '',
                        variant: raw.cpu?.variant || ''
                    },
                    usb: raw.usb ? { vid: raw.usb.vid, pid: raw.usb.pid } : null
                };
            } catch (e) {
                return null;
            }
        });
    },

    getBoardDetailsStructured: async (fqbn: string): Promise<StructuredBoardDetails | null> => {
        if (!isTauri) return null;
        try {
            return await invoke<StructuredBoardDetails>('get_board_details_structured', { fqbn });
        } catch (e) {
            return null;
        }
    },

    getRealPinMap: async (fqbn: string): Promise<RealPinMap | null> => {
        if (!isTauri) return null;
        try {
            return await invoke<RealPinMap>('get_real_pin_map', { fqbn });
        } catch (e) {
            return null;
        }
    }
};
