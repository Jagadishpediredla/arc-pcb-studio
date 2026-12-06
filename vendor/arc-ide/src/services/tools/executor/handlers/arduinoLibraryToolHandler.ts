import { localADK } from '../../../local_adk';
import { resolveWorkspacePath } from '../toolExecutorContext';

let cachedInstalledLibNames: Set<string> | null = null;
let cachedInstalledLibTimestamp = 0;
let cachedLibListOutput: string | null = null;
let cachedLibListTimestamp = 0;

export function invalidateLibraryToolCache() {
  cachedInstalledLibNames = null;
  cachedInstalledLibTimestamp = 0;
  cachedLibListOutput = null;
  cachedLibListTimestamp = 0;
}

export async function handleManageArduinoLibrary(args: any): Promise<string> {
  const action = String(args?.action || args?.command || args?.cmd || args?.args || '').toLowerCase();
  const nameArg = args?.name ? String(args.name).trim() : '';
  const queryArg = args?.query ? String(args.query).trim() : '';
  const libArg = args?.library ? String(args.library).trim() : '';
  const name = nameArg || queryArg || libArg;
  const version = args?.version ? String(args.version).trim() : '';

  switch (action) {
    case 'install': {
      if (!name) {
        return JSON.stringify({ status: 'failed', action: 'install', message: 'Error: manage_arduino_library install requires name/query.' });
      }
      const target = version && version !== 'latest' && !name.includes('@') ? `${name}@${version}` : name;
      const raw = await localADK.installLibrary(target);
      const isError = raw.toLowerCase().startsWith('error') || /failed|not found/i.test(raw);
      if (!isError) {
        invalidateLibraryToolCache();
        await localADK.invalidateHardwareCatalog();
      }
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        action: 'install',
        library: target,
        message: isError ? raw : `Library '${target}' installed successfully.`
      });
    }

    case 'install_zip': {
      const rawPath = String(args?.zip_path || args?.zipPath || args?.path || name || '').trim();
      if (!rawPath) {
        return JSON.stringify({ status: 'failed', action: 'install_zip', message: 'Error: manage_arduino_library install_zip requires zip_path.' });
      }
      const resolvedPath = await resolveWorkspacePath(rawPath).catch(() => rawPath);
      const res = await localADK.installLibraryZip(resolvedPath);
      if (res.success) invalidateLibraryToolCache();
      return JSON.stringify({
        status: res.success ? 'success' : 'failed',
        action: 'install_zip',
        zip_path: resolvedPath,
        message: res.success ? (res.stdout || 'ZIP library installed successfully.') : (res.stderr || res.stdout || 'ZIP install failed.')
      });
    }

    case 'install_git': {
      const gitUrl = String(args?.git_url || args?.gitUrl || args?.url || name || '').trim();
      if (!gitUrl) {
        return JSON.stringify({ status: 'failed', action: 'install_git', message: 'Error: manage_arduino_library install_git requires git_url.' });
      }
      const res = await localADK.installLibraryGit(gitUrl);
      if (res.success) invalidateLibraryToolCache();
      return JSON.stringify({
        status: res.success ? 'success' : 'failed',
        action: 'install_git',
        git_url: gitUrl,
        message: res.success ? (res.stdout || 'Git library installed successfully.') : (res.stderr || res.stdout || 'Git install failed.')
      });
    }

    case 'upgrade':
    case 'update': {
      const raw = await localADK.upgradeLibraries(name || undefined);
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) invalidateLibraryToolCache();
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        action: 'upgrade',
        library: name || 'all',
        message: raw
      });
    }

    case 'update_index': {
      const raw = await localADK.updateLibraryIndex();
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) invalidateLibraryToolCache();
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        action: 'update_index',
        message: raw
      });
    }

    case 'search': {
      if (!name) return 'Error: manage_arduino_library search requires name/query.';
      const libs = await localADK.searchLibraries(name);
      const now = Date.now();
      let installedNames: Set<string>;
      if (cachedInstalledLibNames && (now - cachedInstalledLibTimestamp < 60000)) {
        installedNames = cachedInstalledLibNames;
      } else {
        installedNames = new Set();
        try {
          const localLibs = localADK.getStoredInstalledLibraries();
          if (Array.isArray(localLibs)) {
            localLibs.forEach((l: any) => {
              if (l?.name) installedNames.add(String(l.name).toLowerCase());
            });
          }
          cachedInstalledLibNames = installedNames;
          cachedInstalledLibTimestamp = now;
        } catch {}
      }

      const filtered = libs.slice(0, 15).map((l: any, i: number) => {
        const isInstalled = l.installed || installedNames.has(l.name.toLowerCase());
        const status = isInstalled ? '[INSTALLED]' : '';
        const desc = l.sentence || 'No description available.';
        return `${i + 1}. ${l.name} ${status} (v${l.version || 'latest'}): ${desc}`;
      });

      return filtered.length > 0
        ? `Top Library Matches for '${name}':\n${filtered.join('\n')}`
        : `No libraries found matching '${name}'.`;
    }

    case 'verify': {
      if (!name) return 'Error: manage_arduino_library verify requires name.';
      const cleanName = name.trim();
      try {
        const installedRes = await localADK.runShellCommand(`arduino-cli lib list "${cleanName}" --json`);
        if (installedRes.success && installedRes.stdout) {
          const data = JSON.parse(installedRes.stdout);
          const found = (data.installed_libraries || []).find(
            (l: any) => String(l.library?.name || '').toLowerCase() === cleanName.toLowerCase()
          );
          if (found?.library) {
            const lib = found.library;
            return `OK: Library verified: ${lib.name} is installed locally (v${lib.version}, location: ${lib.location || 'user'}).`;
          }
        }
      } catch {}

      const libs = await localADK.searchLibraries(cleanName);
      const inIndex = libs.find((l: any) => String(l?.name || '').toLowerCase() === cleanName.toLowerCase());
      if (inIndex) {
        return `NOT INSTALLED: Library '${cleanName}' exists in Arduino registry (v${inIndex.version || 'latest'}), but is NOT installed locally. Run manage_arduino_library install to install it.`;
      }
      return `NOT FOUND: Library '${cleanName}' is neither installed locally nor found in the library registry.`;
    }

    case 'list': {
      const now = Date.now();
      const filterTerm = (queryArg || nameArg || libArg || '').trim().toLowerCase();
      if (!filterTerm && cachedLibListOutput && !args?.force_refresh && (now - cachedLibListTimestamp < 30000)) {
        return cachedLibListOutput;
      }
      const detailed = await localADK.getInstalledLibrariesDetailed();
      if (Array.isArray(detailed) && detailed.length > 0) {
        const formatItem = (l: any) => {
          const upd = l.availableVersion && l.installedVersion && l.availableVersion !== l.installedVersion
            ? ` -> v${l.availableVersion} [UPDATE AVAILABLE]`
            : '';
          return `- ${l.name} (v${l.installedVersion || l.version || '?'})${upd}`;
        };
        if (!filterTerm) {
          const minimal = detailed.map(formatItem);
          cachedLibListOutput = `Installed Libraries (${minimal.length}):\n${minimal.join('\n')}`;
          cachedLibListTimestamp = now;
          return cachedLibListOutput;
        }
        const matched = detailed.filter((l: any) => String(l?.name || '').toLowerCase().includes(filterTerm));
        if (matched.length === 0) {
          return `No installed libraries matching '${queryArg || nameArg || libArg}' (checked ${detailed.length} installed libraries).`;
        }
        return `Installed Libraries matching '${queryArg || nameArg || libArg}' (${matched.length} of ${detailed.length}):\n${matched.map(formatItem).join('\n')}`;
      }
      return 'No libraries are currently installed.';
    }

    case 'info': {
      if (!name) return 'Error: manage_arduino_library info requires name.';
      const cleanName = name.trim();
      try {
        const listRes = await localADK.runShellCommand(`arduino-cli lib list "${cleanName}" --json`);
        if (listRes.success && listRes.stdout) {
          const data = JSON.parse(listRes.stdout);
          const found = (data.installed_libraries || []).find(
            (l: any) => String(l.library?.name || '').toLowerCase() === cleanName.toLowerCase()
          );
          if (found?.library) {
            const entry = found.library;
            const examples = (entry.examples || []).map((ex: string) => ex.split(/[\\\/]/).pop());
            const includes = (entry.provides_includes || []).join(', ');
            return [
              `Library: ${entry.name} [INSTALLED LOCALLY]`,
              `Version: ${entry.version}`,
              `Author: ${entry.author}`,
              `Summary: ${entry.sentence || entry.paragraph || 'None'}`,
              `Location: ${entry.install_dir}`,
              `Header files: ${includes || 'None'}`,
              `Architectures: ${(entry.architectures || []).join(', ') || 'all'}`,
              `Examples: ${examples.join(', ') || 'None'}`
            ].join('\n');
          }
        }
      } catch {}

      const searchLibs = await localADK.searchLibraries(cleanName);
      const registryMatch = searchLibs.find((l: any) => String(l?.name || '').toLowerCase() === cleanName.toLowerCase());
      if (registryMatch) {
        return [
          `Library: ${registryMatch.name} [NOT INSTALLED - IN REGISTRY]`,
          `Author: ${registryMatch.author || 'Unknown'}`,
          `Summary: ${registryMatch.sentence || 'None'}`,
          `Latest Version: ${registryMatch.version || 'Unknown'}`
        ].join('\n');
      }
      return `Library '${cleanName}' not found locally or in registry.`;
    }

    case 'uninstall':
    case 'remove': {
      if (!name) {
        return JSON.stringify({ status: 'failed', action: 'uninstall', message: 'Error: manage_arduino_library uninstall requires name.' });
      }
      const raw = await localADK.uninstallLibrary(name);
      const isError = raw.toLowerCase().startsWith('error:');
      if (!isError) {
        invalidateLibraryToolCache();
        await localADK.invalidateHardwareCatalog();
      }
      return JSON.stringify({
        status: isError ? 'failed' : 'success',
        action: 'uninstall',
        library: name,
        message: isError ? raw : `Library '${name}' uninstalled successfully.`
      });
    }

    default:
      return 'Error: manage_arduino_library action must be install/search/verify/list/info/uninstall/upgrade/update_index/install_zip/install_git.';
  }
}
