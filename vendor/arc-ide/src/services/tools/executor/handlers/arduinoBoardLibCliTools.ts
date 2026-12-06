import { localADK } from '../../../local_adk';
import { serialService } from '../../../SerialService';
import { backgroundTaskManager } from '../../../backgroundTaskManager';
import {
  requireArg,
  getIDEConfig,
  formatShellOutput,
  resolveWorkspacePath,
  safeInvoke
} from '../toolExecutorContext';
import { persistAndCapLog } from './arduinoHelpers';
import { handleManageArduinoBoard } from './arduinoBoardToolHandler';
import { handleManageArduinoLibrary } from './arduinoLibraryToolHandler';
import { mergePersistedBoardOptions, syncExplicitFqbnOptionsToBoardConfig } from '../../../arduino/boardConfigSync';

const ARDUINO_BOARD_LIB_CLI_TOOLS = new Set([
  'manage_arduino_library',
  'manage_arduino_board',
  'arduino_cli',
  'list_connected_boards',
  'list_boards',
  'cli_search_lib',
  'cli_install_lib',
  'cli_install_core'
]);

const ARDUINO_CLI_READ_CACHE_TTL_MS = 60 * 1000;
const arduinoCliReadCache = new Map<string, { output: string; expiresAt: number }>();

const CACHEABLE_ARDUINO_CLI_PREFIXES = [
  'core list',
  'lib list',
  'board listall',
  'version',
  'config dump',
  'outdated',
];

const MUTATING_ARDUINO_CLI_RE = /^(?:core|lib|config)\s+(?:install|uninstall|upgrade|update-index|set|add|remove|init|delete)\b/i;

export function isCacheableArduinoCliCommand(trimmedCmd: string): boolean {
  const lower = trimmedCmd.toLowerCase();
  return CACHEABLE_ARDUINO_CLI_PREFIXES.some((p) => lower === p || lower.startsWith(p + ' '));
}

export function invalidateArduinoCliReadCache(): void {
  arduinoCliReadCache.clear();
}

export function canHandleArduinoBoardLibCliTool(toolName: string): boolean {
  return ARDUINO_BOARD_LIB_CLI_TOOLS.has(toolName);
}

export async function handleArduinoBoardLibCliTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'manage_arduino_library': {
      const out = await handleManageArduinoLibrary(args);
      if (/^(?:install|uninstall|upgrade|update)/i.test(String(args?.action || ''))) invalidateArduinoCliReadCache();
      return out;
    }

    case 'manage_arduino_board': {
      const out = await handleManageArduinoBoard(args);
      if (/^(?:install|uninstall|upgrade|update)/i.test(String(args?.action || ''))) invalidateArduinoCliReadCache();
      return out;
    }

    case 'arduino_cli': {
      const command =
        requireArg(args, 'command') || requireArg(args, 'args') || requireArg(args, 'cmd');
      if (!command) return 'Error: arduino_cli requires command.';

      const isBackground = Boolean(args?.is_background ?? args?.run_in_background ?? args?.isBackground ?? false);
      const rawWaitMs = args?.wait_ms_before_async ?? args?.wait_ms;
      const hasWaitMs = typeof rawWaitMs === 'number' || typeof rawWaitMs === 'string';
      const waitMs = hasWaitMs ? Math.max(0, Number(rawWaitMs)) : (isBackground ? 0 : -1);

      const runCli = async (currentTask?: any) => {
        const trimmed = command.trim();
        const cacheable = !args?.force_refresh && isCacheableArduinoCliCommand(trimmed);
        if (cacheable) {
          const hit = arduinoCliReadCache.get(trimmed);
          if (hit && Date.now() <= hit.expiresAt) {
            if (currentTask) currentTask.output = hit.output;
            return hit.output;
          }
        }
        const activeProjectRoot = await resolveWorkspacePath('.');

        const isHelpInvocation = /(?:^|\s)(?:--help|-h)(?:\s|$)/i.test(trimmed) || /^help\b/i.test(trimmed);

        if (!isHelpInvocation && typeof window !== 'undefined' && (window as any).__runCompilerProcess && (/^(?:compile|upload)\b/i.test(trimmed))) {
          const isUploadMode = /^upload\b/i.test(trimmed);
          const fqbnMatch = command.match(/(?:--fqbn|-b)\s+([^\s]+)/);
          const portMatch = command.match(/(?:--port|-p)\s+([^\s]+)/);
          const config = getIDEConfig();
          const rawTargetFqbn = fqbnMatch ? fqbnMatch[1] : (config.selectedBoardFQBN || config.selectedBoard);
          const targetFqbn = rawTargetFqbn ? mergePersistedBoardOptions(rawTargetFqbn, true, 'arduino_cli') : undefined;
          const targetPort = portMatch ? portMatch[1] : (config.selectedPort || undefined);

          // Parse quoted tokens and skip flag-value pairs (--fqbn <val>, --warnings <val>, --build-path <val>, etc.)
          const rawParts: string[] = [];
          const argRe = /"([^"]*)"|'([^']*)'|(\S+)/g;
          let m: RegExpExecArray | null;
          while ((m = argRe.exec(trimmed)) !== null) {
            rawParts.push(m[1] ?? m[2] ?? m[3]);
          }
          const FLAGS_WITH_VALUE = new Set([
            '-b', '--fqbn', '-p', '--port', '-P', '--programmer', '-l', '--protocol',
            '--warnings', '--build-path', '--build-cache-path', '--output-dir',
            '--build-property', '--libraries', '--library', '--profile', '--config-file',
            '--format', '--log-level', '--log-format', '--log-file', '--discovery-timeout',
            '--input-dir', '--input-file', '--board-options', '--vid-pid'
          ]);
          const positional: string[] = [];
          for (let i = 1; i < rawParts.length; i++) {
            const tok = rawParts[i];
            if (tok.startsWith('-')) {
              if (!tok.includes('=') && FLAGS_WITH_VALUE.has(tok) && i + 1 < rawParts.length) {
                i++; // skip flag value
              }
              continue;
            }
            positional.push(tok);
          }
          const sketchToken = positional.find((t: string) => t.endsWith('.ino')) || positional[0];
          const targetSketch = sketchToken ? (await resolveWorkspacePath(sketchToken)) : activeProjectRoot;

          if (/(?:^|\s)--clean(?:\s|$)/i.test(trimmed)) {
            const cleanDir = targetSketch.toLowerCase().endsWith('.ino')
              ? targetSketch.replace(/[\\/][^\\/]+$/, '')
              : targetSketch;
            await safeInvoke('clean_build_cache', {
              projectPath: cleanDir,
              fqbn: targetFqbn || undefined,
              cleanGlobal: false,
            }).catch(() => {});
          }

          const runRes = await (window as any).__runCompilerProcess(isUploadMode ? 'upload' : 'verify', false, {
            sketch: targetSketch,
            board: targetFqbn,
            ...(targetPort ? { port: targetPort } : {}),
            initiator: 'ai',
            hidePopup: true,
          });

          const summaryParts = [];
          if (runRes.success) {
            summaryParts.push(isUploadMode ? 'Upload completed successfully.' : 'Compilation completed successfully.');
            if (runRes.flash && runRes.ram) {
              summaryParts.push(`Flash: ${runRes.flash.used}/${runRes.flash.total} bytes (${runRes.flash.percent}%), RAM: ${runRes.ram.used}/${runRes.ram.total} bytes (${runRes.ram.percent}%).`);
            }
          } else {
            summaryParts.push(isUploadMode ? 'Upload failed.' : 'Compilation failed.');
            if (runRes.error) summaryParts.push(runRes.error);
          }
          if (runRes.log) summaryParts.push(runRes.log);

          const output = summaryParts.join('\n');
          const cmdSlug = String(command).slice(0, 20).replace(/[^a-zA-Z0-9_-]/g, '_');
          const capped = await persistAndCapLog(output, {
            logPrefix: `arduino_cli_${cmdSlug}`,
            instructionType: 'Arduino CLI output'
          });
          if (currentTask) currentTask.output = capped;
          return capped;
        }

        if (!isHelpInvocation) {
          const explicitFqbnMatch = command.match(/(?:--fqbn|-b)\s+([^\s]+)/);
          if (explicitFqbnMatch?.[1]) {
            syncExplicitFqbnOptionsToBoardConfig(explicitFqbnMatch[1], 'arduino_cli');
          }
        }

        const isUpload = !isHelpInvocation && /^upload\b/i.test(trimmed);
        let wasMonitorActive = false;
        let activePort = '';
        let resolvedBaud = 115200;

        if (isUpload) {
          const portMatch = command.match(/(?:-p|--port)\s+(\S+)/);
          const config = getIDEConfig();
          const port = portMatch ? portMatch[1] : config.selectedPort;
          activePort = port || '';
          if (port) {
            wasMonitorActive = serialService.isActive(port);
            resolvedBaud = serialService.baud || 115200;
            if (wasMonitorActive) {
              await serialService.disconnectForce();
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
          }
        }

        const cli = typeof process !== 'undefined' && process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
        const res = await localADK.runShellCommand(`${cli} ${command}`, activeProjectRoot);

        if (isUpload && wasMonitorActive && activePort) {
          await serialService.connect(activePort, resolvedBaud, 'ui-monitor');
        }

        let output = formatShellOutput(res);
        output = output.replace(/\s+Commit:\s*\S*\s+Date:\s*\S*/g, '');

        if (trimmed.startsWith('core list --json') && res.success && res.stdout) {
          try {
            const data = JSON.parse(res.stdout);
            if (Array.isArray(data.platforms)) {
              output = JSON.stringify({
                platforms: data.platforms.map((p: any) => ({
                  id: p.id,
                  installed_version: p.installed_version,
                  latest_version: p.latest_version,
                  name: p.releases?.[p.installed_version]?.name || p.releases?.[p.latest_version]?.name || p.id,
                  maintainer: p.maintainer,
                  website: p.website,
                }))
              }, null, 2);
            }
          } catch {}
        } else if (trimmed.startsWith('outdated --json') && res.success && res.stdout) {
          try {
            const data = JSON.parse(res.stdout);
            const pruned: any = {};
            if (Array.isArray(data.platforms)) {
              pruned.platforms = data.platforms.map((p: any) => ({
                id: p.id,
                installed_version: p.installed_version,
                latest_version: p.latest_version,
                name: p.releases?.[p.installed_version]?.name || p.releases?.[p.latest_version]?.name || p.id,
              }));
            }
            if (Array.isArray(data.libraries)) {
              pruned.libraries = data.libraries.map((l: any) => ({
                name: l.library?.name,
                installed_version: l.library?.version,
                available_version: l.available_version,
              }));
            }
            output = JSON.stringify(pruned, null, 2);
          } catch {}
        } else if (trimmed.startsWith('lib search') && output.length > 4000) {
          output = output.replace(/Versions:\s*\[([^\]]+)\]/g, (match, p1) => {
            const versions = p1.split(',').map((v: string) => v.trim());
            if (versions.length > 5) {
              return `Versions: [${versions.slice(0, 3).join(', ')}, ... (${versions.length} versions total), ${versions[versions.length - 1]}]`;
            }
            return match;
          });
        }

        const cmdSlug = String(command).slice(0, 20).replace(/[^a-zA-Z0-9_-]/g, '_');
        const capped = await persistAndCapLog(output, {
          logPrefix: `arduino_cli_${cmdSlug}`,
          instructionType: 'Arduino CLI output'
        });
        if (res.success && cacheable) {
          if (arduinoCliReadCache.size >= 32) {
            const oldest = arduinoCliReadCache.keys().next().value;
            if (oldest !== undefined) arduinoCliReadCache.delete(oldest);
          }
          arduinoCliReadCache.set(trimmed, { output: capped, expiresAt: Date.now() + ARDUINO_CLI_READ_CACHE_TTL_MS });
        } else if (MUTATING_ARDUINO_CLI_RE.test(trimmed)) {
          invalidateArduinoCliReadCache();
        }
        if (currentTask) currentTask.output = capped;
        return capped;
      };

      if (isBackground || waitMs >= 0) {
        const outcome = await backgroundTaskManager.executeWithWait(
          {
            taskType: 'arduino_cli',
            description: `arduino-cli ${command.slice(0, 80)}`,
            command,
            waitMsBeforeAsync: waitMs,
            isBackground
          },
          async (task) => runCli(task)
        );
        if (outcome.isAsync) {
          return backgroundTaskManager.formatTaskAcknowledgment(outcome.task, 'arduino-cli command running in background.');
        }
        return outcome.result || '(arduino-cli completed)';
      }

      return runCli();
    }

    case 'list_connected_boards':
    case 'list_boards': {
      const boards = await localADK.listBoards(args?.query);
      return JSON.stringify(boards, null, 2);
    }

    case 'cli_search_lib': {
      const libs = await localADK.searchLibraries(args?.query);
      return JSON.stringify(libs.slice(0, 10), null, 2);
    }

    case 'cli_install_lib': {
      const libName = args?.name || args?.query || args?.library;
      if (!libName) return JSON.stringify({ status: 'failed', message: 'Error: cli_install_lib requires name.' });
      const raw = await localADK.installLibrary(libName);
      const isError = raw.toLowerCase().startsWith('error') || /failed|not found/i.test(raw);
      if (!isError) invalidateArduinoCliReadCache();
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        library: libName,
        message: isError ? raw : `Library '${libName}' installed successfully.`
      });
    }

    case 'cli_install_core': {
      const coreName = args?.core || args?.name;
      if (!coreName) return JSON.stringify({ status: 'failed', message: 'Error: cli_install_core requires core.' });
      const raw = await localADK.installCore(coreName, args?.version, args?.index_url);
      const isError = raw.toLowerCase().startsWith('error') || /failed|not found/i.test(raw);
      if (!isError) invalidateArduinoCliReadCache();
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        core: coreName,
        message: isError ? raw : raw
      });
    }

    default:
      return `Error: Unknown Arduino board/lib/cli tool '${toolName}'.`;
  }
}
