import type { StoreApi } from 'zustand';
import { isTauriRuntime, tauriInvoke } from '../../services/ipc/tauriClient';
import {
    mergeUnifiedPcbWithPath,
    mergeUnifiedSchematicWithPath,
} from '../../services/ecad/unifiedValidation';
import type { EcadNetParityReport, EcadStoreState, EcadValidationReport } from './ecadTypes';

export function createEcadValidationActions(
    set: StoreApi<EcadStoreState>['setState'],
    get: StoreApi<EcadStoreState>['getState']
) {
    return {
        runErc: async (): Promise<EcadValidationReport | null> => {
            const proj = get().project;
            if (!proj?.root_sch_path) return null;
            set({ isValidating: 'erc', validationModal: 'erc', lastError: null });
            try {
                const cliReport = isTauriRuntime()
                    ? await tauriInvoke<EcadValidationReport>('ecad_run_erc', {
                          projectRoot: proj.project_root,
                          schPath: proj.root_sch_path,
                      }).catch(() => null)
                    : null;
                const unified = await mergeUnifiedSchematicWithPath(proj.root_sch_path, cliReport);
                const finalReport = unified?.report ?? cliReport;
                set({ ercReport: finalReport, validationModal: 'erc', isValidating: null });
                return finalReport;
            } catch (e: any) {
                set({ isValidating: null, lastError: e?.message || String(e) });
                return null;
            }
        },
        runDrc: async (
            schematicParity = true,
            options?: { openModal?: boolean }
        ): Promise<EcadValidationReport | null> => {
            const proj = get().project;
            if (!proj?.pcb_path) return null;
            const openModal = Boolean(options?.openModal);
            set({
                isValidating: 'drc',
                ...(openModal ? { pcbAuditOpen: true } : {}),
                lastError: null,
            });
            try {
                const cliReport = isTauriRuntime()
                    ? await tauriInvoke<EcadValidationReport>('ecad_run_drc', {
                          projectRoot: proj.project_root,
                          pcbPath: proj.pcb_path,
                          schematicParity,
                      }).catch(() => null)
                    : null;
                // Rust `ecad_run_drc` already runs copper, geometry, DFM, connectivity, and S-expr linter checks;
                // only run JS fallback parser/linter when Rust report is unavailable.
                const unified = cliReport ? null : await mergeUnifiedPcbWithPath(proj.pcb_path, cliReport);
                const finalReport = unified?.report ?? cliReport;
                set({
                    drcReport: finalReport,
                    ...(openModal ? { pcbAuditOpen: true } : {}),
                    isValidating: null,
                });
                return finalReport;
            } catch (e: any) {
                set({ isValidating: null, lastError: e?.message || String(e) });
                return null;
            }
        },
        runUnifiedAudit: async (options?: { openModal?: boolean; silent?: boolean }): Promise<void> => {
            const proj = get().project;
            if (!proj?.pcb_path) return;
            const openModal = Boolean(options?.openModal);
            const silent = Boolean(options?.silent);
            set({
                isAuditingPcb: true,
                ...(!silent ? { isValidating: 'drc' } : {}),
                ...(openModal ? { pcbAuditOpen: true } : {}),
                ...(silent ? {} : { lastError: null }),
            });
            try {
                const tAudit = performance.now();
                const hasParity = Boolean(isTauriRuntime() && proj.root_sch_path);
                let drcMs = 0;
                let parityMs = 0;
                const drcPromise = isTauriRuntime()
                    ? tauriInvoke<EcadValidationReport>('ecad_run_drc', {
                          projectRoot: proj.project_root,
                          pcbPath: proj.pcb_path,
                          // Parallel `verify_parity` already verifies schematic<->PCB missing/mismatch parity.
                          schematicParity: !hasParity,
                      })
                          .catch(() => null)
                          .finally(() => {
                              drcMs = Math.round(performance.now() - tAudit);
                          })
                    : Promise.resolve(null);

                const parityPromise = hasParity
                    ? tauriInvoke<EcadNetParityReport>('ecad_nets_query_or_edit', {
                          params: {
                              action: 'verify_parity',
                              sch_path: proj.root_sch_path,
                              pcb_path: proj.pcb_path,
                          },
                      })
                          .catch(() => null)
                          .finally(() => {
                              parityMs = Math.round(performance.now() - tAudit);
                          })
                    : Promise.resolve(null);

                const [cliReport, parityReport] = await Promise.all([drcPromise, parityPromise]);
                const tJs = performance.now();
                // Avoid re-parsing large `.kicad_pcb` zone fills on the UI main thread when Rust DRC already ran.
                const unified = cliReport ? null : await mergeUnifiedPcbWithPath(proj.pcb_path, cliReport);
                const jsMergeMs = Math.round(performance.now() - tJs);
                const finalReport = unified?.report ?? cliReport;
                console.info(
                    `[Stage8Audit] drc=${drcMs}ms parity=${parityMs}ms jsMerge=${jsMergeMs}ms total=${Math.round(
                        performance.now() - tAudit
                    )}ms`
                );
                set({
                    drcReport: finalReport,
                    ...(parityReport ? { netParityReport: parityReport } : {}),
                    isAuditingPcb: false,
                    isValidating: null,
                });
            } catch (e: any) {
                set({
                    isAuditingPcb: false,
                    isValidating: null,
                    ...(!silent ? { lastError: e?.message || String(e) } : {}),
                });
            }
        },
    };
}
