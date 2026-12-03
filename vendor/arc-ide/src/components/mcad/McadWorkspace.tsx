import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Mcad3DViewer } from './Mcad3DViewer';
import { McadHeader } from './McadHeader';
import { McadBottomDock } from './McadBottomDock';
import { McadViewCube } from './McadViewCube';
import { McadInspectorSidePanel } from './McadInspectorSidePanel';
import { McadSelectedPartBar, McadHiddenPartsBar, McadHoverTag } from './McadSelectedPartBar';
import { McadEmptyWorkspace } from './McadEmptyWorkspace';
import { NewMcadProjectModal } from './NewMcadProjectModal';
import { LoadMcadProjectModal } from './LoadMcadProjectModal';
import { getActiveEcadPcbSummary } from './mcadEcadBridge';
import { useMcadWorkspaceController } from './useMcadWorkspaceController';
import { getSavedMcadSession, useMcadStore, type McadRecentItem } from '../../stores/mcadStore';

export interface McadWorkspaceProps {
  initialModelUrl?: string | null;
  isActive?: boolean;
}

export const McadWorkspace: React.FC<McadWorkspaceProps> = ({ initialModelUrl, isActive = true }) => {
  const s = useMcadWorkspaceController(initialModelUrl, isActive);
  const activeProject = useMcadStore((st) => st.activeProject);
  const activeModelPath = useMcadStore((st) => st.activeModelPath);
  const recentItems = useMcadStore((st) => st.recentItems);
  const openProject = useMcadStore((st) => st.openProject);
  const openStandaloneModel = useMcadStore((st) => st.openStandaloneModel);
  const closeProject = useMcadStore((st) => st.closeProject);
  const revealRecentItem = useMcadStore((st) => st.revealRecentItem);
  const removeRecentItem = useMcadStore((st) => st.removeRecentItem);
  const clearRecentItems = useMcadStore((st) => st.clearRecentItems);
  const deleteRecentItem = useMcadStore((st) => st.deleteRecentItem);
  const syncRecentItems = useMcadStore((st) => st.syncRecentItems);

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [loadModalOpen, setLoadModalOpen] = useState(false);
  const [showcaseMode, setShowcaseMode] = useState(false);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<McadRecentItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const viewportBoxRef = useRef<HTMLDivElement>(null);
  const sessionRestoredRef = useRef(false);
  const setModelUrl = s.setModelUrl;
  const modelUrlRef = useRef(s.modelUrl);
  modelUrlRef.current = s.modelUrl;

  // Sync recent list with disk & restore last saved 3D session once
  useEffect(() => {
    void syncRecentItems();
    if (sessionRestoredRef.current || initialModelUrl) return;
    sessionRestoredRef.current = true;
    const saved = getSavedMcadSession();
    if (!saved) return;
    if (saved.kind === 'project') {
      void openProject(saved.path).then((opened) => {
        const m = opened?.assembly?.glb_path || opened?.assembly?.stl_path || opened?.assembly?.step_path;
        if (m) setModelUrl(m);
      });
    } else if (saved.kind === 'model') {
      openStandaloneModel(saved.path);
      setModelUrl(saved.path);
    }
  }, [initialModelUrl, openProject, openStandaloneModel, setModelUrl, syncRecentItems]);

  // Keep viewer modelUrl synced with store activeModelPath when agent creates/opens/builds
  useEffect(() => {
    if (activeModelPath && activeModelPath !== modelUrlRef.current) {
      setShowcaseMode(false);
      setModelUrl(activeModelPath);
    }
  }, [activeModelPath, setModelUrl]);

  const effectiveModelUrl = s.modelUrl || activeModelPath || null;
  const hasOpenWorkspace = Boolean(activeProject || effectiveModelUrl || showcaseMode);

  const handleOpenRecentItem = (item: McadRecentItem) => {
    setShowcaseMode(false);
    s.setSelectedPart(null);
    s.setHiddenPartIds(new Set());
    if (item.kind === 'project') {
      void openProject(item.path).then((opened) => {
        const m = opened?.assembly?.glb_path || opened?.assembly?.stl_path || opened?.assembly?.step_path || null;
        s.setModelUrl(m);
        if (!m) {
          s.setPartsOpen(true);
          s.setInspectorTab('project');
        }
      });
    } else {
      openStandaloneModel(item.path);
      s.setModelUrl(item.path);
    }
  };

  const handleCloseWorkspace = () => {
    closeProject();
    setShowcaseMode(false);
    s.setModelUrl(null);
    s.setSelectedPart(null);
    s.setHiddenPartIds(new Set());
    s.setParts([]);
  };

  const hiddenPartsList = useMemo(() => {
    if (s.hiddenPartIds.size === 0) return [];
    const byId = new Map(s.parts.map((p) => [p.id, p]));
    return Array.from(s.hiddenPartIds)
      .map((id) => byId.get(id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p))
      .reverse();
  }, [s.parts, s.hiddenPartIds]);

  return (
    <div
      tabIndex={0}
      onKeyDown={s.handleKeyDown}
      className="relative w-full h-full flex flex-col bg-panel text-text-primary select-none overflow-hidden font-sans outline-none"
    >
      <input
        ref={s.browserFileInputRef}
        type="file"
        accept=".stl,.obj,.glb,.gltf,.step,.stp"
        className="hidden"
        onChange={s.handleBrowserFileChange}
      />

      <McadHeader
        modelUrl={effectiveModelUrl}
        assemblyDimensions={s.assemblyDimensions}
        partCount={s.parts.length}
        partsOpen={s.partsOpen}
        recentItems={recentItems}
        exportingFormat={s.exportingFormat}
        ecadSummary={s.ecadSummary}
        activeProjectName={activeProject?.name || (showcaseMode ? 'Example Assembly' : null)}
        activeProjectPath={activeProject?.project_dir || activeModelPath || null}
        hasOpenWorkspace={hasOpenWorkspace}
        runtimeReady={s.runtimeReady}
        runtimeInstalling={s.runtimeInstalling}
        runtimeStatusLabel={s.runtimeStatusLabel}
        onCreateProject={() => setNewModalOpen(true)}
        onLoadProject={() => setLoadModalOpen(true)}
        onCloseProject={handleCloseWorkspace}
        onOpenProjectPanel={() => {
          s.setPartsOpen(true);
          s.setInspectorTab('project');
        }}
        cadTagDismissed={s.cadTagDismissed}
        onDismissCadTag={s.handleDismissCadTag}
        onInstallRuntime={() => void s.handleInstallRuntime()}
        onToggleParts={() => s.setPartsOpen((v) => !v)}
        onReload={hasOpenWorkspace ? s.handleReloadModel : undefined}
        onSelectRecent={handleOpenRecentItem}
        onRevealRecent={(p) => void revealRecentItem(p)}
        onRemoveRecent={removeRecentItem}
        onRequestDeleteRecent={(item) => {
          setDeleteError(null);
          setPendingDeleteItem(item);
        }}
        onClearRecent={clearRecentItems}
        onSyncRecent={() => void syncRecentItems()}
        onExport={s.handleExport}
      />

      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        {!hasOpenWorkspace ? (
          <McadEmptyWorkspace
            recentItems={recentItems}
            onCreateProject={() => setNewModalOpen(true)}
            onLoadProject={() => setLoadModalOpen(true)}
            onOpenRecent={handleOpenRecentItem}
            onRevealRecent={(p) => void revealRecentItem(p)}
            onRemoveRecent={removeRecentItem}
            onRequestDeleteRecent={(item) => {
              setDeleteError(null);
              setPendingDeleteItem(item);
            }}
            onClearRecent={clearRecentItems}
          />
        ) : (
          <div ref={viewportBoxRef} className="flex-1 relative min-w-0 min-h-0 bg-canvas">
            <Mcad3DViewer
              modelUrl={effectiveModelUrl}
              isActive={isActive}
              explodedPercent={s.explodedPercent}
              explodeGuidesEnabled={s.explodeGuidesEnabled}
              displayMode={s.displayMode}
              projectionMode={s.projectionMode}
              navMode={s.navMode}
              turntableActive={s.turntableActive}
              showStage={s.showStage}
              clippingAxis={s.clippingAxis}
              clippingOffset={s.clippingOffset}
              clippingInverted={s.clippingInverted}
              measureActive={s.measureActive}
              measureClearNonce={s.measureClearNonce}
              hiddenPartIds={s.hiddenPartIds}
              selectedPartId={s.selectedPart?.id || null}
              spotlightActive={s.spotlightActive}
              focusPartTrigger={s.focusPartTrigger}
              cameraPresetTrigger={s.cameraTrigger}
              cubeSyncRef={s.cubeSyncRef}
              orbitDeltaHandlerRef={s.orbitDeltaHandlerRef}
              modelStatsRefOut={s.modelStatsRef}
              onSelectPart={(part) => {
                s.setSelectedPart(part);
                if (!part) s.setSpotlightActive(false);
              }}
              onHoverPart={s.setHoveredPartInfo}
              onMeasureResult={s.setMeasureResult}
              onRequestStarter={() => {
                setShowcaseMode(true);
                s.setModelUrl(null);
              }}
              onModelLoaded={({ parts: indexed, dimensions, boxMin, boxMax }) => {
                s.setParts(indexed);
                s.setAssemblyDimensions(dimensions);
                s.setAssemblyBounds({ min: boxMin, max: boxMax });
                s.setEcadSummary(getActiveEcadPcbSummary());
              }}
            />

            {activeProject && !effectiveModelUrl && !showcaseMode && (
              <div
                className="absolute top-3 left-1/2 -translate-x-1/2 z-20 rounded-xl bg-card px-4 py-2 flex items-center gap-3 text-xs"
                style={{ boxShadow: '0 10px 28px rgba(0, 0, 0, 0.5)' }}
              >
                <span className="material-symbols-outlined text-[16px] text-primary">deployed_code</span>
                <span className="text-text-primary font-medium">{activeProject.name}</span>
                <span className="text-text-secondary text-[11px]">No geometry built yet</span>
                <button
                  type="button"
                  onClick={() => {
                    s.setPartsOpen(true);
                    s.setInspectorTab('project');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold border-0 cursor-pointer"
                >
                  Open Project
                </button>
              </div>
            )}

            <McadViewCube
              cubeSyncRef={s.cubeSyncRef}
              onSelectPreset={s.handleCameraPreset}
              onOrbitByDelta={(dx, dy) => s.orbitDeltaHandlerRef.current?.(dx, dy)}
            />

            {s.hoveredPartInfo && !s.selectedPart && !s.measureActive && (
              <McadHoverTag
                part={s.hoveredPartInfo.part}
                x={s.hoveredPartInfo.x}
                y={s.hoveredPartInfo.y}
                containerWidth={viewportBoxRef.current?.clientWidth}
              />
            )}

            {(s.selectedPart || hiddenPartsList.length > 0) && (
              <div className="absolute top-3 left-3 z-20 flex flex-col items-start gap-2">
                {s.selectedPart && (
                  <McadSelectedPartBar
                    part={s.selectedPart}
                    modelUrl={effectiveModelUrl}
                    assemblyDimensions={s.assemblyDimensions}
                    spotlightActive={s.spotlightActive}
                    isHidden={s.hiddenPartIds.has(s.selectedPart.id)}
                    onToggleSpotlight={() => s.handleToggleSpotlight()}
                    onToggleVisibility={() => s.handleTogglePartVisibility(s.selectedPart!.id)}
                    onClear={() => {
                      s.setSelectedPart(null);
                      s.setSpotlightActive(false);
                    }}
                  />
                )}
                <McadHiddenPartsBar
                  hiddenParts={hiddenPartsList}
                  onShowPart={s.handleTogglePartVisibility}
                  onShowAll={s.handleShowAllParts}
                />
              </div>
            )}

            {s.measureActive && (
              <div
                className="absolute top-3 left-1/2 -translate-x-1/2 bg-card rounded-xl px-3 py-1.5 z-20 flex items-center gap-2.5 text-[11px] select-none"
                style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
              >
                <span className="material-symbols-outlined text-[15px] text-cyan-400">straighten</span>
                {s.measureResult ? (
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-white font-bold text-[12px]">{s.measureResult.distanceMm} mm</span>
                    <span className="text-text-secondary text-[10px]">
                      Δ({s.measureResult.dx}, {s.measureResult.dy}, {s.measureResult.dz})
                    </span>
                    {s.measureResult.snapType && (
                      <span className="text-[9px] font-sans uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-elevated text-sky-300">
                        {s.measureResult.snapType}
                      </span>
                    )}
                    <span
                      className={`text-[10px] font-sans font-medium px-1.5 py-0.5 rounded-md ${
                        s.measureResult.isLive ? 'bg-[#0E2F44] text-cyan-300' : 'bg-[#1E293B] text-emerald-400'
                      }`}
                    >
                      {s.measureResult.isLive ? 'Live' : 'Locked'}
                    </span>
                  </div>
                ) : (
                  <span className="text-text-secondary">Click two snapped points to measure</span>
                )}
              </div>
            )}

            {s.statusNotice && !s.measureActive && (
              <div
                className={`absolute top-3 left-1/2 -translate-x-1/2 rounded-xl px-3 py-1.5 z-30 text-[11px] font-medium ${
                  s.statusNotice.isError ? 'bg-rose-950 text-rose-200' : 'bg-card text-[#E2E8F0]'
                }`}
                style={{ boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)' }}
              >
                {s.statusNotice.text}
              </div>
            )}

            <McadBottomDock
              navMode={s.navMode}
              displayMode={s.displayMode}
              projectionMode={s.projectionMode}
              turntableActive={s.turntableActive}
              showStage={s.showStage}
              clippingAxis={s.clippingAxis}
              clippingOffset={s.clippingOffset}
              clippingInverted={s.clippingInverted}
              clippingRange={s.clippingRange}
              measureActive={s.measureActive}
              hasMeasureResult={Boolean(s.measureResult)}
              explodedPercent={s.explodedPercent}
              explodeGuidesEnabled={s.explodeGuidesEnabled}
              onChangeNavMode={s.setNavMode}
              onFitView={() => s.handleCameraPreset('iso')}
              onSnapToAgent={s.handleSnapViewToAgent}
              onRunDrc={() => void s.handleRunDrcCheck()}
              drcLoading={s.drcLoading}
              hasDrcErrors={Boolean(s.drcReport && !s.drcReport.passed)}
              onChangeDisplayMode={s.setDisplayMode}
              onToggleProjection={() =>
                s.setProjectionMode((m) => (m === 'perspective' ? 'orthographic' : 'perspective'))
              }
              onToggleTurntable={() => s.setTurntableActive((v) => !v)}
              onToggleStage={() => s.setShowStage((v) => !v)}
              onChangeClippingAxis={s.handleChangeClippingAxis}
              onChangeClippingOffset={s.setClippingOffset}
              onToggleClippingInvert={() => s.setClippingInverted((v) => !v)}
              onToggleMeasure={() => {
                s.setMeasureActive((v) => !v);
                s.setMeasureResult(null);
              }}
              onClearMeasure={() => {
                s.setMeasureClearNonce((n) => n + 1);
                s.setMeasureResult(null);
              }}
              onChangeExploded={s.setExplodedPercent}
              onToggleExplodeGuides={() => s.setExplodeGuidesEnabled((v) => !v)}
              hasActiveViewOverrides={s.hasActiveViewOverrides}
              onResetView={s.handleResetView}
            />
          </div>
        )}

        {s.partsOpen && (
          <McadInspectorSidePanel
            parts={s.parts}
            selectedPartId={s.selectedPart?.id || null}
            hiddenPartIds={s.hiddenPartIds}
            modelUrl={effectiveModelUrl}
            assemblyDimensions={s.assemblyDimensions}
            spotlightActive={s.spotlightActive}
            metrics={s.metrics}
            metricsLoading={s.metricsLoading}
            ecadSummary={s.ecadSummary}
            onSelectPart={(part) => {
              if (s.selectedPart?.id === part.id && s.spotlightActive) {
                s.setSelectedPart(null);
                s.setSpotlightActive(false);
              } else {
                s.setSelectedPart(part);
                s.setSpotlightActive(true);
              }
            }}
            onFocusPart={(part) => {
              s.setSelectedPart(part);
              s.setFocusPartTrigger({ partId: part.id, nonce: Date.now() });
            }}
            onToggleSpotlight={s.handleToggleSpotlight}
            onToggleVisibility={s.handleTogglePartVisibility}
            onShowAllParts={s.handleShowAllParts}
            onRefreshMetrics={() => void s.refreshMetrics(s.selectedPart?.id || null)}
            activeTab={s.inspectorTab}
            onChangeTab={s.setInspectorTab}
            drcReport={s.drcReport}
            drcLoading={s.drcLoading}
            onRunDrc={() => void s.handleRunDrcCheck()}
            onSendFixesToAgent={s.handleSendDrcFixesToAgent}
            onDesignEnclosure={() => void s.handleDesignEnclosure()}
            onClose={() => s.setPartsOpen(false)}
          />
        )}
      </div>

      {/* Delete Confirmation Modal (Circuit-Tab Parity) */}
      <AnimatePresence>
        {pendingDeleteItem && (
          <div
            className="fixed inset-0 z-[100050] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
            onClick={() => !isDeleting && setPendingDeleteItem(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[400px] rounded-2xl bg-card p-5 flex flex-col gap-4 border-0"
              style={{ boxShadow: '0 24px 64px rgba(0, 0, 0, 0.7)' }}
            >
              <div className="flex items-start gap-3">
                <span className="material-symbols-outlined text-[22px] text-red-400 shrink-0 mt-0.5">delete</span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-text-primary">Delete 3D Project?</h3>
                  <p className="text-xs text-text-secondary mt-1 break-all">{pendingDeleteItem.path}</p>
                </div>
              </div>
              {deleteError && <div className="text-xs text-rose-400">{deleteError}</div>}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setPendingDeleteItem(null)}
                  className="h-8 px-3 rounded-lg text-[12px] font-medium text-text-secondary hover:text-text-primary hover:bg-elevated cursor-pointer border-0 bg-transparent"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={async () => {
                    setIsDeleting(true);
                    setDeleteError(null);
                    try {
                      await deleteRecentItem(pendingDeleteItem.path);
                      setPendingDeleteItem(null);
                    } catch (err: any) {
                      setDeleteError(err?.message || String(err));
                    } finally {
                      setIsDeleting(false);
                    }
                  }}
                  className="h-8 px-3 rounded-lg text-[12px] font-medium bg-red-600 hover:bg-red-500 text-white cursor-pointer transition-colors border-0 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isDeleting ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <NewMcadProjectModal
        isOpen={newModalOpen}
        onClose={() => setNewModalOpen(false)}
        onSwitchToLoad={() => setLoadModalOpen(true)}
        onCreated={() => {
          setShowcaseMode(false);
          s.setModelUrl(null);
          s.setPartsOpen(true);
          s.setInspectorTab('project');
        }}
      />

      <LoadMcadProjectModal
        isOpen={loadModalOpen}
        onClose={() => setLoadModalOpen(false)}
        onOpenProjectDir={async (dir) => {
          setShowcaseMode(false);
          const opened = await openProject(dir);
          const m = opened?.assembly?.glb_path || opened?.assembly?.stl_path || opened?.assembly?.step_path || null;
          s.setModelUrl(m);
          if (!m) {
            s.setPartsOpen(true);
            s.setInspectorTab('project');
          }
        }}
        onOpenModelFile={(filePath) => {
          setShowcaseMode(false);
          openStandaloneModel(filePath);
          s.setModelUrl(filePath);
        }}
        onLoadExample={() => {
          closeProject();
          setShowcaseMode(true);
          s.setModelUrl(null);
          s.setSelectedPart(null);
          s.setHiddenPartIds(new Set());
        }}
      />
    </div>
  );
};
