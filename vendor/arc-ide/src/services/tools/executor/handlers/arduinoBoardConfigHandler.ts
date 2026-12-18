import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../../../local_adk';
import { formatShellOutput, getIDEConfig } from '../toolExecutorContext';
import { persistAndCapLog } from './arduinoHelpers';
import {
  extractBaseFqbn,
  parseFqbnOptions,
  formatFqbnWithOptions,
  readPersistedBoardConfig,
  writePersistedBoardConfig,
  getNativeUsbDiagnosticHint
} from '../../../arduino/boardConfigSync';

export async function handleBoardGetConfig(args: any): Promise<string> {
  const ideCfg = getIDEConfig();
  const rawFqbn = String(args?.fqbn || args?.board || args?.query || ideCfg.selectedBoardFQBN || '').trim();
  const baseFqbn = extractBaseFqbn(rawFqbn);
  if (!baseFqbn) {
    return "Error: manage_arduino_board get_config requires fqbn (or an active selected board in the IDE).";
  }

  const persisted = readPersistedBoardConfig(baseFqbn);
  const persistedOpts = persisted?.selectedOptions || {};
  let nativeDetails: any = null;
  try {
    const queryFqbn = Object.keys(persistedOpts).length > 0 ? formatFqbnWithOptions(baseFqbn, persistedOpts) : baseFqbn;
    nativeDetails = await invoke<any>('get_board_config_options', { fqbn: queryFqbn }).catch(() =>
      invoke<any>('get_board_config_options', { fqbn: baseFqbn })
    );
  } catch {}

  const defaults: Record<string, string> = {};
  const optionsSummary: Array<{ option: string; label: string; current: string; default: string; choices: string[] }> = [];
  if (Array.isArray(nativeDetails?.config_options)) {
    for (const opt of nativeDetails.config_options) {
      const defVal = opt.values?.find((v: any) => v.selected)?.value || opt.values?.[0]?.value || '';
      defaults[opt.option] = defVal;
      const currentVal = persistedOpts[opt.option] || defVal;
      const choices = Array.isArray(opt.values)
        ? opt.values.map((v: any) => (v.value_label && v.value_label !== v.value ? `${v.value} (${v.value_label})` : String(v.value)))
        : [];
      const requestedOptionFilter = String(args?.option || '').trim().toLowerCase();
      if (requestedOptionFilter && String(opt.option || '').toLowerCase() !== requestedOptionFilter) {
        continue;
      }
      const maxChoices = requestedOptionFilter ? choices.length : 30;
      optionsSummary.push({
        option: opt.option,
        label: opt.option_label || opt.option,
        current: currentVal,
        default: defVal,
        choices: choices.length > maxChoices ? [...choices.slice(0, maxChoices), `... (+${choices.length - maxChoices} more)`] : choices
      });
    }
  }

  const effectiveOptions = { ...defaults, ...persistedOpts };
  const fullFqbn = formatFqbnWithOptions(baseFqbn, effectiveOptions);
  const nativeUsbHint = getNativeUsbDiagnosticHint(baseFqbn, effectiveOptions);

  return JSON.stringify({
    status: 'success',
    action: 'get_config',
    board_name: nativeDetails?.name || ideCfg.selectedBoard || baseFqbn,
    base_fqbn: baseFqbn,
    full_fqbn: fullFqbn,
    active_options: effectiveOptions,
    selected_programmer: persisted?.selectedProgrammer || nativeDetails?.default_programmer_id || null,
    ...(nativeUsbHint ? { native_usb_hint: nativeUsbHint } : {}),
    flashing_guidance: (() => {
      const usbMode = (effectiveOptions.USBMode || '').toLowerCase();
      const uploadMode = (effectiveOptions.UploadMode || '').toLowerCase();
      if (usbMode === 'hwcdc') {
        return uploadMode === 'default' || !uploadMode
          ? 'Hardware CDC/JTAG active (USBMode=hwcdc + UploadMode=default). Flash directly over native USB; if running TinyUSB firmware (PID 4001) ignores reset, hold BOOT + tap RESET.'
          : 'USBMode=hwcdc is set, but UploadMode is not default (UART0/Hardware CDC). Set UploadMode=default for Hardware CDC/JTAG flashing.';
      }
      if (usbMode === 'default') {
        return 'USB-OTG TinyUSB mode active (USBMode=default). Use UploadMode=cdc for TinyUSB 1200bps reset, or hold BOOT + tap RESET to enter ROM bootloader.';
      }
      return undefined;
    })(),
    config_options: optionsSummary
  }, null, 2);
}

export async function handleBoardSetConfig(args: any): Promise<string> {
  const ideCfg = getIDEConfig();
  const rawFqbn = String(args?.fqbn || args?.board || ideCfg.selectedBoardFQBN || '').trim();
  const baseFqbn = extractBaseFqbn(rawFqbn);
  if (!baseFqbn) {
    return "Error: manage_arduino_board set_config requires fqbn (or an active selected board in the IDE).";
  }

  const requestedOptions: Record<string, string> = { ...parseFqbnOptions(rawFqbn) };
  if (args?.options && typeof args.options === 'object' && !Array.isArray(args.options)) {
    for (const [k, v] of Object.entries(args.options)) {
      if (k && v !== undefined && v !== null) requestedOptions[String(k).trim()] = String(v).trim();
    }
  }
  if (args?.option && args?.value !== undefined) {
    requestedOptions[String(args.option).trim()] = String(args.value).trim();
  }
  const requestedProgrammer = args?.programmer ? String(args.programmer).trim() : undefined;

  if (Object.keys(requestedOptions).length === 0 && !requestedProgrammer) {
    return 'Error: manage_arduino_board set_config requires options (e.g. {"CDCOnBoot":"cdc","UploadMode":"cdc"}), or option+value, or FQBN with :key=value pairs.';
  }

  let nativeDetails: any = null;
  try {
    nativeDetails = await invoke<any>('get_board_config_options', { fqbn: baseFqbn });
  } catch {}

  const defaults: Record<string, string> = {};
  const validMap = new Map<string, { label: string; values: Map<string, string> }>();
  if (Array.isArray(nativeDetails?.config_options)) {
    for (const opt of nativeDetails.config_options) {
      const defVal = opt.values?.find((v: any) => v.selected)?.value || opt.values?.[0]?.value || '';
      defaults[opt.option] = defVal;
      const valMap = new Map<string, string>();
      for (const v of opt.values || []) {
        valMap.set(String(v.value), String(v.value_label || v.value));
      }
      validMap.set(String(opt.option), { label: String(opt.option_label || opt.option), values: valMap });
    }
  }

  const invalidErrors: string[] = [];
  const validatedUpdates: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(requestedOptions)) {
    if (validMap.size === 0) {
      validatedUpdates[rawKey] = rawVal;
      continue;
    }
    let matchedKey = validMap.has(rawKey) ? rawKey : '';
    if (!matchedKey) {
      for (const k of validMap.keys()) {
        if (k.toLowerCase() === rawKey.toLowerCase()) {
          matchedKey = k;
          break;
        }
      }
    }
    if (!matchedKey) {
      invalidErrors.push(`Unknown option '${rawKey}'. Valid options: ${Array.from(validMap.keys()).join(', ')}`);
      continue;
    }
    const entry = validMap.get(matchedKey)!;
    let matchedVal = entry.values.has(rawVal) ? rawVal : '';
    if (!matchedVal) {
      for (const [valId, valLabel] of entry.values.entries()) {
        if (valId.toLowerCase() === rawVal.toLowerCase() || valLabel.toLowerCase() === rawVal.toLowerCase()) {
          matchedVal = valId;
          break;
        }
      }
    }
    if (!matchedVal) {
      const allowed = Array.from(entry.values.entries()).map(([k, lbl]) => `${k} (${lbl})`).join(', ');
      invalidErrors.push(`Invalid value '${rawVal}' for option '${matchedKey}'. Valid values: ${allowed}`);
      continue;
    }
    validatedUpdates[matchedKey] = matchedVal;
  }

  if (invalidErrors.length > 0) {
    return JSON.stringify({
      status: 'failed',
      action: 'set_config',
      base_fqbn: baseFqbn,
      errors: invalidErrors
    }, null, 2);
  }

  const existing = readPersistedBoardConfig(baseFqbn);
  const previousOptions: Record<string, string> = {
    ...defaults,
    ...(existing?.selectedOptions || {})
  };
  const mergedOptions: Record<string, string> = {
    ...previousOptions,
    ...validatedUpdates
  };
  const changedEntries = Object.entries(validatedUpdates)
    .filter(([k, v]) => previousOptions[k] !== v)
    .map(([option, to]) => ({ option, from: previousOptions[option] ?? null, to }));
  const isNoOp = changedEntries.length === 0 && (requestedProgrammer === undefined || requestedProgrammer === existing?.selectedProgrammer);
  const saved = writePersistedBoardConfig(
    baseFqbn,
    mergedOptions,
    requestedProgrammer !== undefined ? requestedProgrammer : (existing?.selectedProgrammer ?? nativeDetails?.default_programmer_id ?? null),
    'manage_arduino_board'
  );

  const boardDisplayName = nativeDetails?.name || ideCfg.selectedBoard || baseFqbn;
  if (typeof window !== 'undefined' && extractBaseFqbn(ideCfg.selectedBoardFQBN) !== baseFqbn) {
    try {
      window.dispatchEvent(new CustomEvent('arc-select-board', {
        detail: { fqbn: baseFqbn, name: boardDisplayName }
      }));
    } catch {}
  }

  return JSON.stringify({
    status: 'success',
    action: 'set_config',
    board_name: boardDisplayName,
    base_fqbn: saved.baseFqbn,
    full_fqbn: saved.fullFqbn,
    updated: validatedUpdates,
    changed: changedEntries,
    no_op: isNoOp,
    synced_at: new Date().toISOString(),
    active_options: saved.selectedOptions,
    selected_programmer: saved.selectedProgrammer,
    synced_to_arduino_tools_ui: true
  }, null, 2);
}

export async function handleBoardSelectBoard(args: any): Promise<string> {
  const rawFqbn = String(args?.fqbn || args?.board || args?.query || '').trim();
  const baseFqbn = extractBaseFqbn(rawFqbn);
  if (!baseFqbn) {
    return "Error: manage_arduino_board select_board requires fqbn (e.g. 'esp32:esp32:esp32s3').";
  }

  let boardName = String(args?.name || '').trim();
  if (!boardName) {
    try {
      const nativeDetails = await invoke<any>('get_board_config_options', { fqbn: baseFqbn });
      if (nativeDetails?.name) boardName = String(nativeDetails.name);
    } catch {}
  }
  if (!boardName) boardName = baseFqbn;

  const explicitOpts = parseFqbnOptions(rawFqbn);
  if (Object.keys(explicitOpts).length > 0) {
    const existing = readPersistedBoardConfig(baseFqbn);
    writePersistedBoardConfig(
      baseFqbn,
      { ...(existing?.selectedOptions || {}), ...explicitOpts },
      existing?.selectedProgrammer ?? null,
      'manage_arduino_board'
    );
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arc-select-board', {
      detail: { fqbn: baseFqbn, name: boardName }
    }));
  }

  const persisted = readPersistedBoardConfig(baseFqbn);
  const fullFqbn = persisted ? formatFqbnWithOptions(baseFqbn, persisted.selectedOptions) : baseFqbn;
  const nativeUsbHint = getNativeUsbDiagnosticHint(baseFqbn, persisted?.selectedOptions);

  return JSON.stringify({
    status: 'success',
    action: 'select_board',
    board_name: boardName,
    base_fqbn: baseFqbn,
    full_fqbn: fullFqbn,
    ...(nativeUsbHint ? { native_usb_hint: nativeUsbHint } : {}),
    synced_to_ide: true
  }, null, 2);
}

export async function handleBoardResetConfig(args: any): Promise<string> {
  const ideCfg = getIDEConfig();
  const rawFqbn = String(args?.fqbn || args?.board || ideCfg.selectedBoardFQBN || '').trim();
  const baseFqbn = extractBaseFqbn(rawFqbn);
  if (!baseFqbn) {
    return "Error: manage_arduino_board reset_config requires fqbn (or an active selected board in the IDE).";
  }

  let nativeDetails: any = null;
  try {
    nativeDetails = await invoke<any>('get_board_config_options', { fqbn: baseFqbn });
  } catch {}

  const defaults: Record<string, string> = {};
  if (Array.isArray(nativeDetails?.config_options)) {
    for (const opt of nativeDetails.config_options) {
      defaults[opt.option] = opt.values?.find((v: any) => v.selected)?.value || opt.values?.[0]?.value || '';
    }
  }
  const defaultProg = nativeDetails?.default_programmer_id || nativeDetails?.programmers?.[0]?.id || null;
  const saved = writePersistedBoardConfig(baseFqbn, defaults, defaultProg, 'manage_arduino_board');

  return JSON.stringify({
    status: 'success',
    action: 'reset_config',
    board_name: nativeDetails?.name || baseFqbn,
    base_fqbn: saved.baseFqbn,
    full_fqbn: saved.fullFqbn,
    active_options: saved.selectedOptions,
    synced_to_arduino_tools_ui: true
  }, null, 2);
}

export async function handleBoardDetails(args: any): Promise<string> {
  const ideCfg = getIDEConfig();
  const fqbnArg = args?.fqbn ? String(args.fqbn).trim() : '';
  const boardArg = args?.board ? String(args.board).trim() : '';
  const queryArg = args?.query ? String(args.query).trim() : '';
  const rawFqbn = fqbnArg || boardArg || queryArg || ideCfg.selectedBoardFQBN || '';
  const baseFqbn = extractBaseFqbn(rawFqbn);
  if (!baseFqbn) return "Error: manage_arduino_board details requires fqbn (e.g. 'esp32:esp32:esp32s3' or 'arduino:avr:uno').";

  try {
    const persisted = readPersistedBoardConfig(baseFqbn);
    const queryTarget = persisted?.selectedOptions && Object.keys(persisted.selectedOptions).length > 0
      ? formatFqbnWithOptions(baseFqbn, persisted.selectedOptions)
      : rawFqbn;
    const nativeDetails = await invoke<any>('get_board_config_options', { fqbn: queryTarget }).catch(() =>
      invoke<any>('get_board_config_options', { fqbn: baseFqbn })
    );
    if (nativeDetails && nativeDetails.name) {
      const persistedOpts = persisted?.selectedOptions || {};
      const compactOptions = (nativeDetails.config_options || []).map((opt: any) => {
        const defVal = opt.values?.find((v: any) => v.selected)?.value || opt.values?.[0]?.value || '';
        const curVal = persistedOpts[opt.option] || defVal;
        const vals = Array.isArray(opt.values)
          ? opt.values.map((v: any) => `${v.value}${v.value_label && v.value_label !== v.value ? ` (${v.value_label})` : ''}`)
          : [];
        return {
          option: opt.option,
          label: opt.option_label || opt.option,
          current: curVal,
          default: defVal,
          values: vals.length > 8 ? [...vals.slice(0, 8), `... (+${vals.length - 8} more)`] : vals
        };
      });
      const effectiveOptions: Record<string, string> = {};
      for (const o of compactOptions) effectiveOptions[o.option] = o.current;
      const nativeUsbHint = getNativeUsbDiagnosticHint(baseFqbn, effectiveOptions);

      return JSON.stringify(
        {
          status: 'success',
          fqbn: baseFqbn,
          full_fqbn: formatFqbnWithOptions(baseFqbn, effectiveOptions),
          name: nativeDetails.name,
          version: nativeDetails.version,
          debugging_supported: nativeDetails.debugging_supported,
          platform: nativeDetails.platform,
          default_programmer_id: nativeDetails.default_programmer_id,
          programmers: (nativeDetails.programmers || []).map((p: any) => p.id),
          ...(nativeUsbHint ? { native_usb_hint: nativeUsbHint } : {}),
          config_options: compactOptions,
          tip: 'Use manage_arduino_board(action="set_config", fqbn="...", options={...}) to update any option and sync live with the Arduino Tools tab.'
        },
        null,
        2
      );
    }
  } catch {}

  const cli = typeof process !== 'undefined' && process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli';
  const res = await localADK.runShellCommand(`${cli} board details -b ${baseFqbn}`);
  const fqbnSlug = String(baseFqbn).slice(0, 15).replace(/[^a-zA-Z0-9_-]/g, '_');
  return persistAndCapLog(formatShellOutput(res), {
    logPrefix: `board_details_${fqbnSlug}`,
    instructionType: 'Board details output'
  });
}
