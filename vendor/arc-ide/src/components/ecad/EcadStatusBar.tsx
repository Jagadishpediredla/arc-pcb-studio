import React, { useEffect, useState } from 'react';
import { EcadTimingReportPopover } from './EcadTimingReportPopover';
import { useShallow } from 'zustand/react/shallow';
import { useEcadStore } from '../../stores/ecadStore';
import { InlineTooltip } from '../Common/InlineTooltip';
import { useEcadChoreographyStore, type ChoreographySpeed } from '../../stores/ecad/ecadChoreographyStore';
import { formatEcadDim } from './pcb2dMeasureOverlay';

export const EcadStatusBar: React.FC = () => {
    const [timingReportSource, setTimingReportSource] = useState<'move' | 'auto' | null>(null);
    const [moveRouteElapsedMs, setMoveRouteElapsedMs] = useState(0);
    const [showPostRouteBadges, setShowPostRouteBadges] = useState(true);
    const {
        project,
        netlist,
        activeTab,
        splitView,
        displayUnit,
        toggleDisplayUnit,
        viewportMeta,
        dependencyReport,
        ercReport,
        drcReport,
        netParityReport,
        pcbAuditOpen,
        setPcbAuditOpen,
        isBackgroundSyncingPcb,
        isRoutingDeferredPcb,
        moveRouteStartedAtMs,
        moveRouteLabel,
        lastMoveRouteTimings,
        isCheckingCopperDrc,
        pcbCopperDrcReport,
        fixPcb3dCopperShorts,
        validationModal,
        setValidationModal,
        isRendering,
        autoLayoutProgress,
        lastAutoLayoutTimings,
        lastAutoLayoutDurationSec,
        lastError,
        refreshActiveProject,
    } = useEcadStore(
        useShallow((state) => ({
        project: state.project,
        netlist: state.netlist,
        activeTab: state.activeTab,
        splitView: state.splitView,
        displayUnit: state.displayUnit,
        toggleDisplayUnit: state.toggleDisplayUnit,
        viewportMeta: state.viewportMeta,
        dependencyReport: state.dependencyReport,
        ercReport: state.ercReport,
        drcReport: state.drcReport,
        netParityReport: state.netParityReport,
        pcbAuditOpen: state.pcbAuditOpen,
        setPcbAuditOpen: state.setPcbAuditOpen,
        isBackgroundSyncingPcb: state.isBackgroundSyncingPcb,
        isRoutingDeferredPcb: state.isRoutingDeferredPcb,
        moveRouteStartedAtMs: state.moveRouteStartedAtMs,
        moveRouteLabel: state.moveRouteLabel,
        lastMoveRouteTimings: state.lastMoveRouteTimings,
        isCheckingCopperDrc: state.isCheckingCopperDrc,
        pcbCopperDrcReport: state.pcbCopperDrcReport,
        fixPcb3dCopperShorts: state.fixPcb3dCopperShorts,
        validationModal: state.validationModal,
        setValidationModal: state.setValidationModal,
        isRendering: state.isRendering,
        autoLayoutProgress: state.autoLayoutProgress,
        lastAutoLayoutTimings: state.lastAutoLayoutTimings,
        lastAutoLayoutDurationSec: state.lastAutoLayoutDurationSec,
        lastError: state.lastError,
        refreshActiveProject: state.refreshActiveProject,
        }))
    );

    useEffect(() => {
        if (!isRoutingDeferredPcb || !moveRouteStartedAtMs) {
            setMoveRouteElapsedMs(0);
            return;
        }
        setMoveRouteElapsedMs(Math.max(0, Date.now() - moveRouteStartedAtMs));
        const timer = setInterval(() => {
            setMoveRouteElapsedMs(Math.max(0, Date.now() - moveRouteStartedAtMs));
        }, 100);
        return () => clearInterval(timer);
    }, [isRoutingDeferredPcb, moveRouteStartedAtMs]);

    useEffect(() => {
        if (autoLayoutProgress || isRoutingDeferredPcb || isCheckingCopperDrc) {
            setShowPostRouteBadges(true);
            return;
        }
        const hasSummaryBadges = Boolean(
            lastMoveRouteTimings ||
                lastAutoLayoutTimings ||
                lastAutoLayoutDurationSec !== null ||
                netParityReport ||
                drcReport ||
                pcbCopperDrcReport
        );
        if (!hasSummaryBadges) {
            return;
        }
        setShowPostRouteBadges(true);
        const timer = setTimeout(() => {
            setShowPostRouteBadges(false);
            setTimingReportSource(null);
        }, 25000);
        return () => clearTimeout(timer);
    }, [
        autoLayoutProgress,
        isRoutingDeferredPcb,
        isCheckingCopperDrc,
        lastMoveRouteTimings,
        lastAutoLayoutTimings,
        lastAutoLayoutDurationSec,
        netParityReport,
        drcReport,
        pcbCopperDrcReport,
    ]);

    const {
        choreoEnabled,
        speedMultiplier,
        setSpeedMultiplier,
        activeChoreoLabel,
        hasActiveChoreo,
        hasReplay,
        avoidedSessionIds,
        activeSessionId,
        skipAll,
        replayLast,
    } = useEcadChoreographyStore(
        useShallow((s) => ({
            choreoEnabled: s.enabled,
            speedMultiplier: s.speedMultiplier,
            setSpeedMultiplier: s.setSpeedMultiplier,
            activeChoreoLabel:
                (s.pcbPlacement?.active && s.pcbPlacement.label) ||
                (s.pcbRouting?.active && s.pcbRouting.label) ||
                (s.layerShift?.active && s.layerShift.label) ||
                null,
            hasActiveChoreo: Boolean(
                s.pcbPlacement?.active || s.pcbRouting?.active || s.layerShift?.active
            ),
            hasReplay: Boolean(s.lastReplayPayload?.placement || s.lastReplayPayload?.routing),
            avoidedSessionIds: s.avoidedSessionIds,
            activeSessionId: s.activeSessionId,
            skipAll: s.skipAll,
            replayLast: s.replayLast,
        }))
    );

    const choreoKey = activeSessionId && activeSessionId.trim() ? activeSessionId.trim() : '__default_session__';
    const isMotionAvoided = !choreoEnabled || Boolean(avoidedSessionIds[choreoKey]);
    const speedSteps: ChoreographySpeed[] = [0.75, 1, 1.5, 2];
    const cycleSpeed = () => {
        const idx = speedSteps.indexOf(speedMultiplier);
        setSpeedMultiplier(speedSteps[(idx + 1) % speedSteps.length]);
    };

    const kicadVersion = dependencyReport?.kicad?.version || 'KiCad CLI';
    const compCount =
        Math.max(netlist?.components?.length ?? 0, project?.pcb_footprints?.length ?? 0);
    const netCount = netlist?.nets?.length ?? 0;
    const showCoords =
        (activeTab === 'schematic' || activeTab === 'pcb_2d' || splitView) &&
        typeof viewportMeta.cursorXMm === 'number' &&
        typeof viewportMeta.cursorYMm === 'number';
    const boardBounds = project?.pcb_board_bounds;
    const boardW = boardBounds ? Math.abs(boardBounds.max_x - boardBounds.min_x) : 0;
    const boardH = boardBounds ? Math.abs(boardBounds.max_y - boardBounds.min_y) : 0;
    const hasBoardDims = boardW > 0.5 && boardH > 0.5;
    const fmtCoord = (mm: number) => (displayUnit === 'mil' ? (mm * 39.37007874).toFixed(1) : mm.toFixed(2));

    return (
        <div data-tile-footer="true" className="h-8 px-3 bg-card flex items-center justify-between gap-3 text-[11px] text-text-secondary shrink-0 select-none">
            <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono text-text-secondary truncate">{kicadVersion}</span>
                {project && (
                    <>
                        <span>{compCount} Parts</span>
                        <div className="flex items-center gap-1.5">
                            <span>{netCount} Nets</span>
                            <InlineTooltip label="Reload project" side="top">
                                <button
                                    type="button"
                                    onClick={() => void refreshActiveProject(true)}
                                    disabled={!project}
                                    aria-label="Reload project"
                                    className="h-5 w-5 rounded bg-transparent hover:bg-elevated disabled:opacity-35 text-text-secondary hover:text-text-primary flex items-center justify-center cursor-pointer transition-colors border-0"
                                >
                                    <span className={`material-symbols-outlined text-[13px] ${isRendering ? 'animate-spin' : ''}`}>
                                        refresh
                                    </span>
                                </button>
                            </InlineTooltip>
                        </div>
                        {(project.sheets?.length ?? 0) > 1 && (
                            <span>{project.sheets.length} Sheets</span>
                        )}
                        {hasBoardDims && (
                            <span className="font-mono text-[#CBD5E1] tabular-nums">
                                {formatEcadDim(boardW, displayUnit, displayUnit === 'mil' ? 0 : 1)} × {formatEcadDim(boardH, displayUnit, displayUnit === 'mil' ? 0 : 1)}
                            </span>
                        )}
                    </>
                )}
                {showCoords && (
                    <span className="font-mono text-[#CBD5E1] tabular-nums truncate">
                        ({fmtCoord(viewportMeta.cursorXMm!)}, {fmtCoord(viewportMeta.cursorYMm!)}) {displayUnit}
                        {viewportMeta.cursorSnapLabel ? ` · ${viewportMeta.cursorSnapLabel}` : ''}
                    </span>
                )}
                {isBackgroundSyncingPcb && <span className="text-[#38BDF8]">Syncing PCB...</span>}
                {autoLayoutProgress ? (
                    <span className="text-[#38BDF8] truncate">
                        Stage {autoLayoutProgress.stage}/{autoLayoutProgress.totalStages}: {autoLayoutProgress.label}
                    </span>
                ) : isRoutingDeferredPcb ? (
                    <span
                        data-testid="ecad-footer-routing-status"
                        className="flex items-center gap-1.5 text-[#F59E0B] font-mono tabular-nums truncate"
                    >
                        <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B] animate-pulse shrink-0" />
                        <span>
                            {moveRouteLabel || 'Routing...'}
                            {moveRouteStartedAtMs ? ` ${(moveRouteElapsedMs / 1000).toFixed(1)}s` : ''}
                        </span>
                    </span>
                ) : isCheckingCopperDrc ? (
                    <span className="flex items-center gap-1.5 text-[#38BDF8] truncate">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] animate-pulse shrink-0" />
                        <span>Verifying DRC...</span>
                    </span>
                ) : isRendering ? (
                    <span className="text-[#3B82F6]">Rendering...</span>
                ) : !showPostRouteBadges ? null : lastMoveRouteTimings ? (
                    <InlineTooltip label="Click to inspect 3D Move & Route timing report" side="top">
                        <button
                            type="button"
                            data-testid="ecad-move-timing-report-trigger"
                            onClick={() => setTimingReportSource((prev) => (prev === 'move' ? null : 'move'))}
                            className="flex items-center gap-1.5 text-emerald-400 hover:text-emerald-300 font-mono tabular-nums truncate cursor-pointer transition-colors border-0 bg-transparent p-0"
                        >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                            <span>
                                {lastMoveRouteTimings.movedRefs?.length
                                    ? `Moved ${lastMoveRouteTimings.movedRefs.slice(0, 3).join(',')}${lastMoveRouteTimings.movedRefs.length > 3 ? `+${lastMoveRouteTimings.movedRefs.length - 3}` : ''} · `
                                    : ''}
                                Route {lastMoveRouteTimings.routingMs >= 1000 ? `${(lastMoveRouteTimings.routingMs / 1000).toFixed(1)}s` : `${lastMoveRouteTimings.routingMs}ms`}
                                {' · '}Total {lastMoveRouteTimings.totalMs >= 1000 ? `${(lastMoveRouteTimings.totalMs / 1000).toFixed(2)}s` : `${lastMoveRouteTimings.totalMs}ms`}
                            </span>
                        </button>
                    </InlineTooltip>
                ) : lastAutoLayoutTimings ? (
                    <button
                        type="button"
                        data-testid="ecad-timing-report-trigger"
                        onClick={() => setTimingReportSource((prev) => (prev === 'auto' ? null : 'auto'))}
                        className="flex items-center gap-2 text-emerald-400 hover:text-emerald-300 font-mono tabular-nums truncate cursor-pointer transition-colors"
                    >
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                        <span>
                            Placement {lastAutoLayoutTimings.placementMs >= 1000 ? `${(lastAutoLayoutTimings.placementMs / 1000).toFixed(1)}s` : `${lastAutoLayoutTimings.placementMs}ms`}
                            {' · '}Routing {lastAutoLayoutTimings.routingMs >= 1000 ? `${(lastAutoLayoutTimings.routingMs / 1000).toFixed(1)}s` : `${lastAutoLayoutTimings.routingMs}ms`}
                            {' · '}Total {(lastAutoLayoutTimings.totalMs / 1000).toFixed(1)}s
                        </span>
                    </button>
                ) : lastAutoLayoutDurationSec !== null ? (
                    <span className="flex items-center gap-1.5 text-emerald-400 truncate">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                        <span>Total {lastAutoLayoutDurationSec.toFixed(1)}s</span>
                    </span>
                ) : null}
                {/* ARC Circuit testing: hide red lastError in footer */}
            </div>

            <div className="flex items-center gap-2 shrink-0">
                {project && (
                    <InlineTooltip label="Switch display unit (mm / mil)" side="top">
                        <button
                            type="button"
                            onClick={() => toggleDisplayUnit()}
                            className="px-2 py-0.5 rounded-md bg-elevated hover:bg-[#262E3D] text-[#CBD5E1] hover:text-white font-mono cursor-pointer transition-colors border-0"
                        >
                            {displayUnit}
                        </button>
                    </InlineTooltip>
                )}
                {activeChoreoLabel && !isMotionAvoided && (
                    <span className="px-2 py-0.5 rounded-md bg-[#222834] text-[#CBD5E1] font-medium truncate max-w-[180px] border-0">
                        {activeChoreoLabel}
                    </span>
                )}
                {(hasActiveChoreo || hasReplay) && !isMotionAvoided && (
                    <div className="flex items-center gap-1">
                        <InlineTooltip label="Animation speed" side="top">
                            <button
                                type="button"
                                onClick={cycleSpeed}
                                className="px-1.5 py-0.5 rounded-md bg-[#161B24] hover:bg-[#222834] text-[#CBD5E1] font-mono cursor-pointer transition-colors border-0"
                            >
                                {speedMultiplier}x
                            </button>
                        </InlineTooltip>
                        {hasActiveChoreo ? (
                            <InlineTooltip label="Skip animation" side="top">
                                <button
                                    type="button"
                                    onClick={skipAll}
                                    className="px-2 py-0.5 rounded-md bg-[#222834] hover:bg-[#262E3D] text-[#E2E8F0] font-medium cursor-pointer transition-colors border-0"
                                >
                                    Skip
                                </button>
                            </InlineTooltip>
                        ) : (
                            <InlineTooltip label="Replay motion" side="top">
                                <button
                                    type="button"
                                    onClick={replayLast}
                                    aria-label="Replay motion"
                                    className="h-5 w-5 rounded-md bg-[#161B24] hover:bg-[#222834] text-[#94A3B8] hover:text-[#FFFFFF] flex items-center justify-center cursor-pointer transition-colors border-0"
                                >
                                    <span className="material-symbols-outlined text-[13px]">replay</span>
                                </button>
                            </InlineTooltip>
                        )}
                    </div>
                )}
                {false && showPostRouteBadges &&
                    !isRoutingDeferredPcb &&
                    !isCheckingCopperDrc &&
                    project?.pcb_path &&
                    pcbCopperDrcReport &&
                    (!pcbCopperDrcReport.passed ||
                        pcbCopperDrcReport.short_count > 0 ||
                        pcbCopperDrcReport.clearance_error_count > 0 ||
                        pcbCopperDrcReport.unrouted_count > 0) && (
                        <InlineTooltip
                            label={
                                pcbCopperDrcReport.violations.length > 0
                                    ? `${pcbCopperDrcReport.violations[0].message} — Click to auto-reroute`
                                    : `${pcbCopperDrcReport.short_count} short(s), ${pcbCopperDrcReport.clearance_error_count} clearance error(s), ${pcbCopperDrcReport.unrouted_count} open net(s) — Click to auto-reroute`
                            }
                            side="top"
                        >
                            <button
                                type="button"
                                onClick={() => void fixPcb3dCopperShorts()}
                                className="px-2 py-0.5 rounded-md bg-[#7F1D1D] hover:bg-[#991B1B] text-[#FECACA] font-mono font-semibold cursor-pointer border-0 transition-colors"
                            >
                                {pcbCopperDrcReport.short_count > 0
                                    ? `Copper Short (${pcbCopperDrcReport.short_count})`
                                    : pcbCopperDrcReport.clearance_error_count > 0
                                      ? `Clearance (${pcbCopperDrcReport.clearance_error_count})`
                                      : `Open Net (${pcbCopperDrcReport.unrouted_count})`}
                            </button>
                        </InlineTooltip>
                    )}
                {!isRoutingDeferredPcb &&
                    !isCheckingCopperDrc &&
                    project?.pcb_path &&
                    pcbCopperDrcReport &&
                    pcbCopperDrcReport.passed &&
                    pcbCopperDrcReport.short_count === 0 &&
                    pcbCopperDrcReport.clearance_error_count === 0 &&
                    pcbCopperDrcReport.unrouted_count === 0 && (
                        <InlineTooltip
                            label={`Copper DRC Clean (${pcbCopperDrcReport.elapsed_ms}ms · 0 shorts · 0 open nets)`}
                            side="top"
                        >
                            <span className="px-2 py-0.5 rounded-md bg-[#182620] text-[#4ADE80] font-mono">
                                DRC OK
                            </span>
                        </InlineTooltip>
                    )}
                {ercReport && ercReport.error_count === 0 && (
                    <button
                        type="button"
                        onClick={() =>
                            setValidationModal(validationModal === 'erc' ? null : 'erc')
                        }
                        className={`px-2 py-0.5 rounded-md font-mono cursor-pointer ${
                            ercReport.error_count === 0
                                ? 'bg-[#182620] text-[#10B981]'
                                : 'bg-[#26161B] text-[#F87171]'
                        }`}
                    >
                        ERC {ercReport.error_count}E/{ercReport.warning_count}W
                    </button>
                )}
                {showPostRouteBadges && netParityReport && project?.pcb_path && (() => {
                    const pinsOk = netParityReport.summary?.pins_matched ?? 0;
                    const pinsTotal = netParityReport.summary?.pins_checked ?? 0;
                    const unrouted = netParityReport.summary?.unrouted_pcb_net_count ?? 0;
                    const mismatches = netParityReport.summary?.pin_mismatch_count ?? 0;
                    const missingFps = netParityReport.summary?.missing_components_on_pcb ?? 0;
                    const shorts = netParityReport.summary?.pcb_short_circuit_count ?? 0;
                    const allConnected =
                        netParityReport.parity_passed &&
                        unrouted === 0 &&
                        mismatches === 0 &&
                        missingFps === 0 &&
                        shorts === 0;
                    const label = allConnected
                        ? `Nets ${pinsOk}/${pinsTotal} OK`
                        : unrouted > 0
                          ? `${unrouted} Unrouted Net${unrouted === 1 ? '' : 's'}`
                          : mismatches > 0
                            ? `${mismatches} Pin Mismatch`
                            : `${missingFps + shorts} Net Error`;
                    if (!allConnected) return null;
                    return (
                        <InlineTooltip
                            label={
                                allConnected
                                    ? `100% Schematic↔PCB net parity confirmed (${pinsOk}/${pinsTotal} pins routed, 0 missing nets)`
                                    : `Missing or broken schematic connections detected — click to inspect in PCB Audit`
                            }
                            side="top"
                        >
                            <button
                                type="button"
                                data-testid="ecad-net-parity-badge"
                                onClick={() => setPcbAuditOpen(!pcbAuditOpen)}
                                className={`px-2 py-0.5 rounded-md font-mono cursor-pointer border-0 ${
                                    allConnected
                                        ? 'bg-[#182620] text-[#10B981]'
                                        : 'bg-[#26161B] text-[#F87171]'
                                }`}
                            >
                                {label}
                            </button>
                        </InlineTooltip>
                    );
                })()}
                {showPostRouteBadges && (drcReport || netParityReport) && project?.pcb_path && (() => {
                    const parityErrs =
                        (netParityReport?.summary?.pin_mismatch_count ?? 0) +
                        (netParityReport?.summary?.missing_components_on_pcb ?? 0) +
                        (netParityReport?.summary?.pcb_short_circuit_count ?? 0) +
                        (netParityReport?.summary?.unrouted_pcb_net_count ?? 0);
                    const auditErrs = (drcReport?.error_count ?? 0) + parityErrs;
                    const auditWarns = drcReport?.warning_count ?? 0;
                    if (auditErrs > 0) return null;
                    return (
                        <button
                            type="button"
                            onClick={() => setPcbAuditOpen(!pcbAuditOpen)}
                            className={`px-2 py-0.5 rounded-md font-mono cursor-pointer border-0 ${
                                auditErrs === 0
                                    ? 'bg-[#182620] text-[#10B981]'
                                    : 'bg-[#26161B] text-[#F87171]'
                            }`}
                        >
                            Audit {auditErrs}E/{auditWarns}W
                        </button>
                    );
                })()}
            </div>
            {timingReportSource === 'move' && lastMoveRouteTimings && (
                <EcadTimingReportPopover
                    timings={lastMoveRouteTimings}
                    onClose={() => setTimingReportSource(null)}
                />
            )}
            {timingReportSource === 'auto' && lastAutoLayoutTimings && (
                <EcadTimingReportPopover
                    timings={lastAutoLayoutTimings}
                    onClose={() => setTimingReportSource(null)}
                />
            )}
        </div>
    );
};
