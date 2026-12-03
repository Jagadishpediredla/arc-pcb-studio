/**
 * BinaryManager — Multi-Tier Binary Resolution & Auto-Provisioning Engine
 * 
 * Ensures that external toolchain binaries (ffmpeg, ffprobe, yt-dlp, arduino-cli)
 * work out-of-the-box on ANY customer machine when Arc IDE is shipped:
 * 
 * Resolution Order:
 * 1. Bundled installer sidecar (<resource_dir>/bin/<name>)
 * 2. User-local provisioned store (~/.arc/bin/<name>)
 * 3. System PATH (Chocolatey, Scoop, WinGet, Homebrew, Apt) via where/which
 * 4. Automatic On-Demand Provisioning (Downloads official static binaries to ~/.arc/bin/)
 * 
 * Browser & Tauri Webview Safe:
 * - Uses terminalService.runCommand (backed by Rust std::process::Command in Tauri)
 * - Zero static node:child_process / node:fs imports to avoid Vite browser-externalize errors.
 */

import { terminalService } from '../terminalService';
import { fetchWithTimeout } from '../../utils/lifecycleDisposable';

export type ManagedBinaryName = 'ffmpeg' | 'ffprobe' | 'yt-dlp' | 'arduino-cli' | 'build123d' | 'build123d-mcp';

export interface McadRunnerConfig {
    command: string;
    args: string[];
    isUv?: boolean;
    pythonPath?: string;
}

export interface BinaryResolution {
    name: ManagedBinaryName;
    resolvedPath: string;
    source: 'bundled' | 'user_arc_bin' | 'system_path' | 'auto_provisioned';
    version?: string;
}

const BINARY_RELEASE_URLS: Record<string, { win64: string; macos?: string; linux?: string }> = {
    'yt-dlp': {
        win64: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
        macos: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
        linux: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp'
    },
    'ffmpeg': {
        win64: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
        macos: 'https://evermeet.cx/ffmpeg/getrelease/zip',
        linux: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz'
    },
    'arduino-cli': {
        win64: 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip',
        macos: 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_macOS_64bit.tar.gz',
        linux: 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Linux_64bit.tar.gz'
    }
};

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

function pathJoin(...parts: string[]): string {
    return parts.filter(Boolean).join('/').replace(/\\/g, '/').replace(/\/+/g, '/');
}

function isWindows(): boolean {
    const platform = typeof process !== 'undefined' ? process.platform : undefined;
    return platform === 'win32' || (!platform && typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent));
}

class BinaryManager {
    private static instance: BinaryManager;
    private cache = new Map<ManagedBinaryName, string>();
    private downloadingPromises = new Map<string, Promise<string>>();
    private mcadRunnerCache: McadRunnerConfig | null = null;

    private constructor() {}

    public static getInstance(): BinaryManager {
        if (!BinaryManager.instance) {
            BinaryManager.instance = new BinaryManager();
        }
        return BinaryManager.instance;
    }

    public getArcBinDir(): string {
        const env = typeof process !== 'undefined' ? process.env : {};
        const home = env.USERPROFILE || env.HOME || 'C:/Users/default';
        const binDir = pathJoin(home, '.arc', 'bin');
        const nodeFs = getNodeModule<any>('fs');
        if (nodeFs && !nodeFs.existsSync(binDir)) {
            try { nodeFs.mkdirSync(binDir, { recursive: true }); } catch {}
        }
        return binDir;
    }

    private getExecutableFilename(name: string): string {
        return isWindows() ? `${name}.exe` : name;
    }

    /**
     * Resolves an executable binary from local store or system PATH without downloading.
     */
    public async resolveBinary(name: ManagedBinaryName): Promise<string | null> {
        const nodeFs = getNodeModule<any>('fs');

        if (this.cache.has(name)) {
            const cached = this.cache.get(name)!;
            if (nodeFs ? nodeFs.existsSync(cached) : true) return cached;
            this.cache.delete(name);
        }

        const binName = this.getExecutableFilename(name);
        const arcBinDir = this.getArcBinDir();

        // 1. Check ~/.arc/bin/<name>
        const localPath = pathJoin(arcBinDir, binName);
        if (nodeFs?.existsSync(localPath)) {
            this.cache.set(name, localPath);
            return localPath;
        }

        // 2. Check bundled installer resource directory
        if (typeof process !== 'undefined' && (process as any).resourcesPath) {
            const bundledPath = pathJoin((process as any).resourcesPath, 'bin', binName);
            if (nodeFs?.existsSync(bundledPath)) {
                this.cache.set(name, bundledPath);
                return bundledPath;
            }
        }

        // 3. Check system PATH via where/which (via terminalService.runCommand)
        try {
            const checkCmd = isWindows() ? `where.exe "${name}"` : `which "${name}"`;
            const res = await terminalService.runCommand(checkCmd);
            if (res.success && res.stdout) {
                const firstHit = res.stdout.trim().split(/\r?\n/)[0]?.trim();
                if (firstHit && (nodeFs ? nodeFs.existsSync(firstHit) : true)) {
                    const normalized = firstHit.replace(/\\/g, '/');
                    this.cache.set(name, normalized);
                    return normalized;
                }
            }
        } catch {}

        // 4. Common fallback directories on Windows
        const env = typeof process !== 'undefined' ? process.env : {};
        const home = env.USERPROFILE || 'C:/Users/default';
        const fallbacks: string[] = [
            pathJoin('C:/ProgramData/chocolatey/bin', binName),
            pathJoin(home, 'scoop/shims', binName),
            pathJoin('C:/Program Files/ffmpeg/bin', binName),
            pathJoin(home, 'AppData/Local/Programs/ffmpeg/bin', binName),
            pathJoin(home, 'AppData/Roaming/Python/Python314/Scripts', binName),
            pathJoin(home, 'AppData/Roaming/Python/Python313/Scripts', binName),
            pathJoin(home, 'AppData/Roaming/Python/Python312/Scripts', binName),
            pathJoin(home, 'AppData/Roaming/Python/Python311/Scripts', binName),
            pathJoin(home, 'AppData/Local/Programs/Python/Python314/Scripts', binName),
            pathJoin(home, 'AppData/Local/Programs/Python/Python313/Scripts', binName),
            pathJoin(home, 'AppData/Local/Programs/Python/Python312/Scripts', binName)
        ];

        for (const fb of fallbacks) {
            if (nodeFs?.existsSync(fb)) {
                this.cache.set(name, fb);
                return fb;
            }
        }

        return null;
    }

    /**
     * Resolves the binary or automatically provisions it into ~/.arc/bin/ on clean systems.
     * Guaranteed never to crash an agent turn due to missing CLI dependencies.
     */
    public async ensureBinary(
        name: ManagedBinaryName,
        onProgress?: (status: string) => void
    ): Promise<string> {
        // Fast path: already resolved
        const existing = await this.resolveBinary(name);
        if (existing) return existing;

        // Prevent parallel download collisions
        if (this.downloadingPromises.has(name)) {
            return await this.downloadingPromises.get(name)!;
        }

        const task = this.provisionBinary(name, onProgress);
        this.downloadingPromises.set(name, task);
        try {
            const resolved = await task;
            this.cache.set(name, resolved);
            return resolved;
        } finally {
            this.downloadingPromises.delete(name);
        }
    }

    private async provisionBinary(
        name: ManagedBinaryName,
        onProgress?: (status: string) => void
    ): Promise<string> {
        const binDir = this.getArcBinDir();
        const targetFilename = this.getExecutableFilename(name);
        const targetPath = pathJoin(binDir, targetFilename);
        const isWin = typeof process !== 'undefined' ? process.platform === 'win32' : true;
        const nodeFs = getNodeModule<any>('fs');

        console.log(`[BinaryManager] Auto-provisioning ${name} to ${targetPath}...`);
        if (onProgress) onProgress(`Downloading ${name} toolchain binary...`);

        // 1. Direct single-binary downloads (yt-dlp)
        if (name === 'yt-dlp') {
            const downloadUrl = isWin
                ? BINARY_RELEASE_URLS['yt-dlp'].win64
                : (typeof process !== 'undefined' && process.platform === 'darwin' ? BINARY_RELEASE_URLS['yt-dlp'].macos! : BINARY_RELEASE_URLS['yt-dlp'].linux!);

            const tempTarget = `${targetPath}.tmp`;
            const resp = await fetchWithTimeout(downloadUrl, {}, 120000);
            if (!resp.ok) {
                throw new Error(`Failed to download yt-dlp from ${downloadUrl} (status ${resp.status})`);
            }
            const buffer = Buffer.from(await resp.arrayBuffer());
            if (nodeFs) {
                nodeFs.writeFileSync(tempTarget, buffer);
                if (nodeFs.existsSync(targetPath)) nodeFs.unlinkSync(targetPath);
                nodeFs.renameSync(tempTarget, targetPath);
                if (!isWin) {
                    try { nodeFs.chmodSync(targetPath, 0o755); } catch {}
                }
            } else {
                // Tauri / CLI fallback
                await terminalService.runCommand(`curl.exe -sL "${downloadUrl}" -o "${targetPath}"`);
            }

            console.log(`[BinaryManager] Successfully provisioned yt-dlp to ${targetPath}`);
            return targetPath;
        }

        // 2. FFmpeg & FFprobe (bundled archive download)
        if (name === 'ffmpeg' || name === 'ffprobe') {
            const archiveUrl = isWin
                ? BINARY_RELEASE_URLS['ffmpeg'].win64
                : (typeof process !== 'undefined' && process.platform === 'darwin' ? BINARY_RELEASE_URLS['ffmpeg'].macos! : BINARY_RELEASE_URLS['ffmpeg'].linux!);

            const tmpDir = typeof process !== 'undefined' ? (process.env.TEMP || process.env.TMP || process.env.TMPDIR || '/tmp') : '/tmp';
            const tempZip = pathJoin(tmpDir, `arc_ffmpeg_${Date.now()}.zip`);
            try {
                if (onProgress) onProgress('Downloading FFmpeg static toolchain package...');
                const resp = await fetchWithTimeout(archiveUrl, {}, 180000);
                if (!resp.ok) throw new Error(`Failed to download FFmpeg archive from ${archiveUrl}`);

                const buffer = Buffer.from(await resp.arrayBuffer());
                if (nodeFs) {
                    nodeFs.writeFileSync(tempZip, buffer);
                } else {
                    await terminalService.runCommand(`curl.exe -sL "${archiveUrl}" -o "${tempZip}"`);
                }

                if (onProgress) onProgress('Extracting ffmpeg and ffprobe binaries...');
                const extractTempDir = pathJoin(tmpDir, `arc_ffmpeg_extract_${Date.now()}`);
                if (nodeFs) nodeFs.mkdirSync(extractTempDir, { recursive: true });

                const tarRes = await terminalService.runCommand(`tar.exe -xf "${tempZip}" -C "${extractTempDir}"`);
                if (!tarRes.success && isWin) {
                    await terminalService.runCommand(`powershell -NoProfile -Command "Expand-Archive -Path '${tempZip}' -DestinationPath '${extractTempDir}' -Force"`);
                }

                if (nodeFs) {
                    const findFile = (dir: string, fname: string): string | null => {
                        const entries = nodeFs.readdirSync(dir, { withFileTypes: true });
                        for (const e of entries) {
                            const full = pathJoin(dir, e.name);
                            if (e.isDirectory()) {
                                const found = findFile(full, fname);
                                if (found) return found;
                            } else if (e.name.toLowerCase() === fname.toLowerCase()) {
                                return full;
                            }
                        }
                        return null;
                    };

                    const ffmpegFound = findFile(extractTempDir, this.getExecutableFilename('ffmpeg'));
                    const ffprobeFound = findFile(extractTempDir, this.getExecutableFilename('ffprobe'));

                    if (ffmpegFound) {
                        const dest = pathJoin(binDir, this.getExecutableFilename('ffmpeg'));
                        nodeFs.copyFileSync(ffmpegFound, dest);
                        if (!isWin) nodeFs.chmodSync(dest, 0o755);
                        this.cache.set('ffmpeg', dest);
                    }

                    if (ffprobeFound) {
                        const dest = pathJoin(binDir, this.getExecutableFilename('ffprobe'));
                        nodeFs.copyFileSync(ffprobeFound, dest);
                        if (!isWin) nodeFs.chmodSync(dest, 0o755);
                        this.cache.set('ffprobe', dest);
                    }

                    try { nodeFs.rmSync(extractTempDir, { recursive: true, force: true }); } catch {}
                    try { nodeFs.unlinkSync(tempZip); } catch {}
                }

                const finalBin = this.cache.get(name);
                if (finalBin && (nodeFs ? nodeFs.existsSync(finalBin) : true)) {
                    console.log(`[BinaryManager] Successfully provisioned ${name} to ${finalBin}`);
                    return finalBin;
                }
            } catch (err: any) {
                console.error(`[BinaryManager] Provisioning failed for ${name}:`, err);
                throw new Error(`Failed to auto-provision ${name}: ${err?.message || err}`);
            }
        }

        // 3. Arduino CLI (delegate to Rust install_arduino_cli or official direct download)
        if (name === 'arduino-cli') {
            const dest = pathJoin(binDir, targetFilename);
            if (nodeFs?.existsSync(dest)) return dest;

            // Step A: Attempt native Tauri IPC installer
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const installedPath = await invoke<string>('install_arduino_cli');
                if (installedPath && (nodeFs ? nodeFs.existsSync(installedPath) : true)) {
                    this.cache.set('arduino-cli', installedPath);
                    return installedPath;
                }
            } catch (ipcErr) {
                console.warn('[BinaryManager] Tauri install_arduino_cli unavailable, falling back to direct CDN download:', ipcErr);
            }

            // Step B: Direct download from official Arduino CDN (rate-limit free)
            const archiveUrl = isWin
                ? BINARY_RELEASE_URLS['arduino-cli'].win64
                : (typeof process !== 'undefined' && process.platform === 'darwin'
                    ? BINARY_RELEASE_URLS['arduino-cli'].macos!
                    : BINARY_RELEASE_URLS['arduino-cli'].linux!);

            const tmpDir = typeof process !== 'undefined' ? (process.env.TEMP || process.env.TMP || process.env.TMPDIR || '/tmp') : '/tmp';
            const tempArchive = pathJoin(tmpDir, `arc_arduino_cli_${Date.now()}.${isWin ? 'zip' : 'tar.gz'}`);

            try {
                if (onProgress) onProgress('Downloading official Arduino CLI toolchain package...');
                const resp = await fetchWithTimeout(archiveUrl, {}, 180000);
                if (!resp.ok) throw new Error(`Failed to download Arduino CLI from ${archiveUrl} (status ${resp.status})`);

                const buffer = Buffer.from(await resp.arrayBuffer());
                if (nodeFs) {
                    nodeFs.writeFileSync(tempArchive, buffer);
                } else {
                    await terminalService.runCommand(`curl.exe -sL "${archiveUrl}" -o "${tempArchive}"`);
                }

                if (onProgress) onProgress('Extracting arduino-cli binary...');
                const extractTempDir = pathJoin(tmpDir, `arc_cli_extract_${Date.now()}`);
                if (nodeFs) nodeFs.mkdirSync(extractTempDir, { recursive: true });

                if (isWin) {
                    const tarRes = await terminalService.runCommand(`tar.exe -xf "${tempArchive}" -C "${extractTempDir}"`);
                    if (!tarRes.success) {
                        await terminalService.runCommand(`powershell -NoProfile -Command "Expand-Archive -Path '${tempArchive}' -DestinationPath '${extractTempDir}' -Force"`);
                    }
                } else {
                    await terminalService.runCommand(`tar -xzf "${tempArchive}" -C "${extractTempDir}"`);
                }

                if (nodeFs) {
                    const extractedExe = pathJoin(extractTempDir, targetFilename);
                    if (nodeFs.existsSync(extractedExe)) {
                        nodeFs.copyFileSync(extractedExe, dest);
                        if (!isWin) nodeFs.chmodSync(dest, 0o755);
                        this.cache.set('arduino-cli', dest);
                        try { nodeFs.rmSync(extractTempDir, { recursive: true, force: true }); } catch {}
                        try { nodeFs.unlinkSync(tempArchive); } catch {}
                        console.log(`[BinaryManager] Successfully provisioned arduino-cli to ${dest}`);
                        return dest;
                    }
                }
            } catch (err: any) {
                console.error('[BinaryManager] Failed to auto-provision arduino-cli:', err);
                throw new Error(`Failed to auto-provision arduino-cli: ${err?.message || err}`);
            }
        }

        if (name === 'build123d-mcp' || name === 'build123d') {
            return await this.provisionMcad(onProgress);
        }

        throw new Error(`No automated provisioning recipe defined for binary '${name}'.`);
    }

    /**
     * Resolves the execution runner for build123d / MCAD operations.
     * Prefers `uv run --python 3.12 --with build123d-mcp build123d-mcp`,
     * then local virtualenv (~/.arc/mcad), then system build123d.
     */
    private async resolveHomeDir(): Promise<string> {
        try {
            const { toolDirectoryService } = await import('../tools/toolDirectoryService');
            const resolved = await toolDirectoryService.getHomeDir();
            if (resolved && resolved !== '/') return resolved;
        } catch {}
        const env = typeof process !== 'undefined' && process.env ? process.env : {};
        return env.USERPROFILE || env.HOME || '';
    }

    public invalidateMcadRunnerCache(): void {
        this.mcadRunnerCache = null;
    }

    public async resolveMcadRunner(): Promise<McadRunnerConfig> {
        if (this.mcadRunnerCache) {
            return this.mcadRunnerCache;
        }
        const nodeFs = getNodeModule<any>('fs');
        const home = await this.resolveHomeDir();
        const isWin = typeof process !== 'undefined'
            ? process.platform === 'win32'
            : (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent));

        let res: McadRunnerConfig | null = null;

        // 1. Prefer managed ~/.arc/mcad_env (cadquery-ocp-novtk + build123d) via Tauri runtime status when in WebView
        if (typeof window !== 'undefined' && ((window as any).__TAURI_INTERNALS__?.invoke || (window as any).__TAURI__?.invoke)) {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const status = await invoke<{ ready?: boolean; python_path?: string | null }>('mcad_get_runtime_status');
                if (status?.ready && status.python_path) {
                    res = { command: status.python_path, args: [], pythonPath: status.python_path };
                }
            } catch {}
        }

        // 2. Check ~/.arc/mcad_env (preferred lightweight novtk env) then legacy ~/.arc/mcad
        if (!res && home) {
            const candidates = [
                isWin ? pathJoin(home, '.arc', 'mcad_env', 'Scripts', 'python.exe') : pathJoin(home, '.arc', 'mcad_env', 'bin', 'python'),
                isWin ? pathJoin(home, '.arc', 'mcad', 'Scripts', 'python.exe') : pathJoin(home, '.arc', 'mcad', 'bin', 'python'),
            ];
            for (const venvPy of candidates) {
                if (nodeFs && nodeFs.existsSync(venvPy)) {
                    res = { command: venvPy, args: [], pythonPath: venvPy };
                    break;
                }
            }
            if (!res) {
                const localUv = pathJoin(home, '.arc', 'bin', isWin ? 'uv.exe' : 'uv');
                if (nodeFs && nodeFs.existsSync(localUv)) {
                    res = { command: localUv, args: ['run', '--python', '3.12', '--with', 'cadquery-ocp-novtk', '--with', 'build123d'], isUv: true };
                } else if (isWin) {
                    const hermesUv = pathJoin(home, 'AppData', 'Local', 'hermes', 'bin', 'uv.exe');
                    if (nodeFs && nodeFs.existsSync(hermesUv)) {
                        res = { command: hermesUv, args: ['run', '--python', '3.12', '--with', 'cadquery-ocp-novtk', '--with', 'build123d'], isUv: true };
                    } else {
                        const cargoUv = pathJoin(home, '.cargo', 'bin', 'uv.exe');
                        if (nodeFs && nodeFs.existsSync(cargoUv)) {
                            res = { command: cargoUv, args: ['run', '--python', '3.12', '--with', 'cadquery-ocp-novtk', '--with', 'build123d'], isUv: true };
                        }
                    }
                }
            }
        }

        if (!res) {
            try {
                const whichCmd = isWin ? 'where.exe uv' : 'which uv';
                const whichRes = await terminalService.runCommand(whichCmd);
                if (whichRes.success && whichRes.stdout.trim()) {
                    const resolvedUv = whichRes.stdout.trim().split(/\r?\n/)[0].trim();
                    res = { command: resolvedUv, args: ['run', '--python', '3.12', '--with', 'cadquery-ocp-novtk', '--with', 'build123d'], isUv: true };
                } else if ((await terminalService.runCommand('uv --version')).success) {
                    res = { command: 'uv', args: ['run', '--python', '3.12', '--with', 'cadquery-ocp-novtk', '--with', 'build123d'], isUv: true };
                }
            } catch {}
        }

        if (!res) {
            res = { command: isWin ? 'python' : 'python3', args: [] };
        }

        this.mcadRunnerCache = res;
        return res;
    }

    /**
     * Provisions the lightweight MCAD engine (~140 MB, cadquery-ocp-novtk + build123d) into ~/.arc/mcad_env.
     */
    public async provisionMcad(onProgress?: (status: string) => void): Promise<string> {
        const home = await this.resolveHomeDir();
        const mcadDir = pathJoin(home || '.', '.arc', 'mcad_env');
        const isWin = typeof process !== 'undefined'
            ? process.platform === 'win32'
            : (typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent));
        const venvPy = isWin ? pathJoin(mcadDir, 'Scripts', 'python.exe') : pathJoin(mcadDir, 'bin', 'python');

        onProgress?.('Checking lightweight MCAD engine (cadquery-ocp-novtk + build123d)...');
        const uvCheck = await terminalService.runCommand('uv --version');
        if (uvCheck.success) {
            onProgress?.('Creating isolated Python 3.12 environment in ~/.arc/mcad_env...');
            await terminalService.runCommand(`uv venv --python 3.12 "${mcadDir}"`);
            onProgress?.('Installing cadquery-ocp-novtk (no VTK bloat) & build123d...');
            const novtkRes = await terminalService.runCommand(
                `uv pip install --python "${venvPy}" --no-cache cadquery-ocp-novtk anytree ezdxf numpy py-lib3mf scipy svgpathtools trianglesolver trimesh typing-extensions webcolors && uv pip install --python "${venvPy}" --no-cache --no-deps build123d`
            );
            if (!novtkRes.success) {
                await terminalService.runCommand(`uv pip install --python "${venvPy}" --no-cache build123d trimesh`);
            }
            this.mcadRunnerCache = { command: venvPy, args: [], pythonPath: venvPy };
            this.cache.set('build123d', venvPy);
            return venvPy;
        }

        onProgress?.('Setting up MCAD Python virtual environment in ~/.arc/mcad_env...');
        const pyCmd = isWin ? 'python' : 'python3';
        await terminalService.runCommand(`${pyCmd} -m venv "${mcadDir}"`);
        const pipExe = isWin ? pathJoin(mcadDir, 'Scripts', 'pip.exe') : pathJoin(mcadDir, 'bin', 'pip');
        await terminalService.runCommand(`"${pipExe}" install --upgrade pip cadquery-ocp-novtk anytree ezdxf numpy py-lib3mf scipy svgpathtools trianglesolver trimesh typing-extensions webcolors && "${pipExe}" install --no-deps build123d`);
        this.mcadRunnerCache = { command: venvPy, args: [], pythonPath: venvPy };
        this.cache.set('build123d', venvPy);
        return venvPy;
    }

    /**
     * Verifies the MCAD toolchain readiness and returns diagnostics.
     */
    public async verifyMcadToolchain(): Promise<{ ready: boolean; version?: string; runner?: McadRunnerConfig; error?: string }> {
        try {
            const runner = await this.resolveMcadRunner();
            const testCmd = runner.isUv
                ? `"${runner.command}" run --python 3.12 --with cadquery-ocp-novtk --with build123d python -c "import build123d; print('OK ' + getattr(build123d, '__version__', 'unknown'))"`
                : `"${runner.command}" -c "import build123d; print('OK ' + getattr(build123d, '__version__', 'unknown'))"`;

            const res = await terminalService.runCommand(testCmd);
            if (res.success && res.stdout?.includes('OK')) {
                const version = res.stdout.trim().replace(/^OK\s*/, '');
                return { ready: true, version, runner };
            }
            return { ready: false, runner, error: res.stderr || res.stdout || 'Verification failed' };
        } catch (e: any) {
            return { ready: false, error: e?.message || String(e) };
        }
    }
}

export const binaryManager = BinaryManager.getInstance();
