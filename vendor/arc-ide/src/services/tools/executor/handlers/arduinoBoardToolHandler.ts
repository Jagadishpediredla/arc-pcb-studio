import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../../../local_adk';
import { requireArg, formatShellOutput } from '../toolExecutorContext';
import { persistAndCapLog } from './arduinoHelpers';

let cachedBoardListOutput: string | null = null;
let cachedBoardListTimestamp = 0;

export function invalidateBoardToolCache() {
  cachedBoardListOutput = null;
  cachedBoardListTimestamp = 0;
}

export async function handleManageArduinoBoard(args: any): Promise<string> {
  const action = String(args?.action || args?.command || args?.cmd || 'list').toLowerCase();

  switch (action) {
    case 'list': {
      const now = Date.now();
      if (cachedBoardListOutput && !args?.force_refresh && (now - cachedBoardListTimestamp < 30000)) {
        return cachedBoardListOutput;
      }
      const cli = typeof process !== 'undefined' && process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
      const timeout = args?.timeout || args?.discovery_timeout || args?.discoveryTimeout;
      const timeoutFlag = timeout ? ` --discovery-timeout ${String(timeout).trim()}` : ' --discovery-timeout 300ms';

      const [res, spPorts] = await Promise.all([
        localADK.runShellCommand(`${cli} board list${timeoutFlag}`),
        localADK.listPorts().catch(() => [])
      ]);
      if (!res.success) return formatShellOutput(res);

      const rawLines = (res.stdout || '').split(/\r?\n/);
      const header = rawLines[0] || 'Port Protocol Type Board Name FQBN Core';
      const bluetoothPorts: string[] = [];
      const physicalLines: string[] = [];

      const serialPortsMap = new Map<string, string>();
      if (Array.isArray(spPorts)) {
        for (const p of spPorts) {
          const name = (p as any).boardName || p.manufacturer;
          if (p.path && name && name !== 'Unknown' && name !== 'Serial Device') {
            serialPortsMap.set(p.path.toLowerCase(), name);
          }
        }
      }

      for (const line of rawLines.slice(1)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        const portMatch = trimmed.match(/^(COM\d+|[\/\\A-Za-z0-9_-]+)/i);
        const portName = portMatch ? portMatch[1] : '';

        if (lower.includes('bluetooth') || lower.includes('bth') || lower.includes('standard serial')) {
          if (portName) bluetoothPorts.push(portName);
          continue;
        }

        let mappedLine = trimmed;
        for (const [portPath, boardName] of serialPortsMap.entries()) {
          if (mappedLine.toLowerCase().includes(portPath) && mappedLine.includes('Unknown')) {
            mappedLine = mappedLine.replace('Unknown', `${boardName}  (unidentified FQBN)  -`);
          }
        }
        physicalLines.push(mappedLine);
      }

      let output = '';
      if (physicalLines.length > 0) {
        output = [header, ...physicalLines].join('\n');
        if (bluetoothPorts.length > 0) {
          output += `\n\n(Filtered out ${bluetoothPorts.length} virtual Bluetooth serial ports: ${bluetoothPorts.join(', ')})`;
        }
      } else {
        output = 'No physical USB microcontroller boards currently detected.';
        if (bluetoothPorts.length > 0) {
          output += `\n(Filtered out ${bluetoothPorts.length} virtual Bluetooth serial ports: ${bluetoothPorts.join(', ')}).`;
        }
      }

      cachedBoardListOutput = output;
      cachedBoardListTimestamp = now;
      return output;
    }

    case 'board_info': {
      const port = args?.port ? String(args.port).trim() : undefined;
      const info = await localADK.getConnectedBoardInfo(port);
      if (info.length === 0) {
        return port
          ? `No board detected on port '${port}'.`
          : 'No connected boards detected via arduino-cli board list.';
      }
      return JSON.stringify({ status: 'success', boards: info }, null, 2);
    }

    case 'list_catalog':
    case 'catalog': {
      const catalog = await localADK.getThirdPartyBoardCatalog();
      const q = String(args?.query || '').trim().toLowerCase();
      const filtered = q
        ? catalog.filter(
            (c) =>
              c.id.toLowerCase().includes(q) ||
              c.name.toLowerCase().includes(q) ||
              c.category.toLowerCase().includes(q) ||
              c.aliases.some((a) => a.toLowerCase().includes(q))
          )
        : catalog;
      return JSON.stringify(
        {
          status: 'success',
          count: filtered.length,
          note: 'Pass any id or alias (e.g. "esp32", "stm32", "rp2040", "teensy") to action="install_core" for automatic 1-step URL setup + index sync + install.',
          cores: filtered.map((c) => ({
            id: c.id,
            name: c.name,
            author: c.author,
            category: c.category,
            installedVersion: c.installedVersion || null,
            isThirdParty: c.isThirdParty,
            urlConfigured: c.urlConfigured,
            indexUrl: c.indexUrl || null,
            popularBoards: c.popularBoards.slice(0, 4)
          }))
        },
        null,
        2
      );
    }

    case 'search': {
      const rawQ = args?.query || args?.core || args?.board || '';
      const q = String(rawQ).trim();
      if (!q) {
        return "Error: manage_arduino_board search requires query (e.g. 'esp32', 'uno', 'stm32', 'rp2040', 'teensy').";
      }

      const [catalogMatches, cliRes] = await Promise.all([
        localADK.searchBoardPackages(q, { limit: 25 }).catch(() => []),
        localADK
          .runShellCommand(
            `${typeof process !== 'undefined' && process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli'} board search "${q}"`
          )
          .catch(() => ({ success: false, stdout: '', stderr: '' }))
      ]);

      const sections: string[] = [];
      if (Array.isArray(catalogMatches) && catalogMatches.length > 0) {
        const lines = catalogMatches.slice(0, 15).map((p: any) => {
          const status = p.installedVersion ? `[INSTALLED v${p.installedVersion}]` : p.isThirdParty ? '[3RD-PARTY - 1-CLICK INSTALL]' : '[AVAILABLE]';
          const sampleBoards = (p.boards || []).slice(0, 3).map((b: any) => b.name).join(', ');
          return `- ${p.id} — ${p.name} ${status}${sampleBoards ? ` | Boards: ${sampleBoards}` : ''}`;
        });
        sections.push(`Board Cores Matching '${q}' (install directly via install_core with core ID):\n${lines.join('\n')}`);
      }

      const cliOut = formatShellOutput(cliRes).trim();
      if (cliOut && cliOut !== '(success: no output)' && !cliOut.startsWith('No boards found')) {
        sections.push(`Indexed Boards:\n${cliOut}`);
      }

      if (sections.length === 0) {
        return `No boards or cores found matching '${q}'. Try action="list_catalog" to browse supported ecosystems or add a custom package_*_index.json via action="add_url".`;
      }

      const qSlug = q.slice(0, 15).replace(/[^a-zA-Z0-9_-]/g, '_');
      return persistAndCapLog(sections.join('\n\n'), {
        logPrefix: `board_search_${qSlug}`,
        instructionType: 'Board search output'
      });
    }

    case 'install_core': {
      const core =
        requireArg(args, 'core') ||
        requireArg(args, 'query') ||
        requireArg(args, 'board') ||
        requireArg(args, 'fqbn');
      if (!core) {
        return 'Error: manage_arduino_board install_core requires core/query (e.g. "esp32", "stm32", "rp2040", "STMicroelectronics:stm32", or custom core with index_url).';
      }
      const version = args?.version ? String(args.version).trim() : undefined;
      const indexUrl = args?.index_url || args?.indexUrl || args?.url ? String(args.index_url || args.indexUrl || args.url).trim() : undefined;

      const raw = await localADK.installBoardPackage(core, version, indexUrl);
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) {
        invalidateBoardToolCache();
      }
      return JSON.stringify(
        {
          status: isError ? 'failed' : 'success',
          action: 'install_core',
          core,
          version: version || 'latest',
          message: raw
        },
        null,
        2
      );
    }

    case 'uninstall_core': {
      const core =
        requireArg(args, 'core') ||
        requireArg(args, 'query') ||
        requireArg(args, 'board') ||
        requireArg(args, 'fqbn');
      if (!core) return 'Error: manage_arduino_board uninstall_core requires core/query.';

      const raw = await localADK.uninstallBoardPackage(core);
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) {
        invalidateBoardToolCache();
      }
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        action: 'uninstall_core',
        core,
        message: raw
      });
    }

    case 'list_cores':
    case 'installed_cores': {
      const installed = await localADK.getInstalledPlatforms();
      if (!Array.isArray(installed) || installed.length === 0) {
        return 'No board cores are currently installed.';
      }
      const rows = installed.map((p: any) => {
        const hasUpdate = p.latestVersion && p.installedVersion && p.latestVersion !== p.installedVersion && p.latestVersion !== 'latest';
        return `- ${p.id} (${p.name}) — installed: ${p.installedVersion || 'unknown'}${hasUpdate ? ` -> latest: ${p.latestVersion} [UPDATE AVAILABLE]` : ''}`;
      });
      return `Installed Board Cores (${rows.length}):\n${rows.join('\n')}`;
    }

    case 'list_urls': {
      const urls = await localADK.getBoardManagerUrls();
      return JSON.stringify({ status: 'success', count: urls.length, urls }, null, 2);
    }

    case 'add_url': {
      const url = requireArg(args, 'url') || requireArg(args, 'index_url') || requireArg(args, 'query');
      if (!url) return 'Error: manage_arduino_board add_url requires url (package_*_index.json).';
      try {
        await localADK.addBoardManagerUrl(url);
        invalidateBoardToolCache();
        return JSON.stringify({ status: 'success', action: 'add_url', url, message: 'Board Manager URL added and package index synced.' });
      } catch (e: any) {
        return JSON.stringify({ status: 'failed', action: 'add_url', url, message: String(e?.message || e) });
      }
    }

    case 'remove_url': {
      const url = requireArg(args, 'url') || requireArg(args, 'index_url') || requireArg(args, 'query');
      if (!url) return 'Error: manage_arduino_board remove_url requires url.';
      try {
        await localADK.removeBoardManagerUrl(url);
        invalidateBoardToolCache();
        return JSON.stringify({ status: 'success', action: 'remove_url', url, message: 'Board Manager URL removed.' });
      } catch (e: any) {
        return JSON.stringify({ status: 'failed', action: 'remove_url', url, message: String(e?.message || e) });
      }
    }

    case 'update_index': {
      const raw = await localADK.updateBoardIndex();
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) invalidateBoardToolCache();
      return JSON.stringify({ status: isError ? 'failed' : 'success', action: 'update_index', message: raw });
    }

    case 'upgrade_cores':
    case 'upgrade': {
      const core = args?.core || args?.query || undefined;
      const raw = await localADK.upgradeBoardPackages(core ? String(core).trim() : undefined);
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) invalidateBoardToolCache();
      return JSON.stringify({ status: isError ? 'failed' : 'success', action: 'upgrade_cores', core: core || 'all', message: raw });
    }

    case 'details': {
      const fqbnArg = args?.fqbn ? String(args.fqbn).trim() : '';
      const boardArg = args?.board ? String(args.board).trim() : '';
      const queryArg = args?.query ? String(args.query).trim() : '';
      const fqbn = fqbnArg || boardArg || queryArg;
      if (!fqbn) return "Error: manage_arduino_board details requires fqbn (e.g. 'esp32:esp32:esp32' or 'arduino:avr:uno').";

      try {
        const nativeDetails = await invoke<any>('get_board_config_options', { fqbn });
        if (nativeDetails && nativeDetails.name) {
          return JSON.stringify(
            {
              status: 'success',
              fqbn: nativeDetails.fqbn,
              name: nativeDetails.name,
              version: nativeDetails.version,
              debugging_supported: nativeDetails.debugging_supported,
              platform: nativeDetails.platform,
              build_properties: nativeDetails.build_properties,
              default_programmer_id: nativeDetails.default_programmer_id,
              programmers: nativeDetails.programmers || [],
              config_options: nativeDetails.config_options || []
            },
            null,
            2
          );
        }
      } catch {}

      const cli = typeof process !== 'undefined' && process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
      const res = await localADK.runShellCommand(`${cli} board details -b ${fqbn}`);
      const fqbnSlug = String(fqbn).slice(0, 15).replace(/[^a-zA-Z0-9_-]/g, '_');
      return persistAndCapLog(formatShellOutput(res), {
        logPrefix: `board_details_${fqbnSlug}`,
        instructionType: 'Board details output'
      });
    }

    default:
      return 'Error: manage_arduino_board action must be list/board_info/search/list_catalog/install_core/uninstall_core/list_cores/list_urls/add_url/remove_url/update_index/upgrade_cores/details.';
  }
}
