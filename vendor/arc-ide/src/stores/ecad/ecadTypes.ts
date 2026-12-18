import type { PowerThermalSimResult, SimDomainTab, SimOverlayMode, SimSignalRole } from '../../components/ecad/pcb3dPowerThermalTypes';

export interface KiCadCapabilities {
    has_sch_svg: boolean;
    has_pcb_svg: boolean;
    has_pcb_glb: boolean;
    has_sch_netlist: boolean;
    has_sch_erc: boolean;
    has_pcb_drc: boolean;
}

export interface KiCadInstallation {
    kicad_cli_path: string;
    root_dir: string;
    version: string;
    python_path: string | null;
    python_version: string | null;
    pcbnew_available: boolean;
    symbols_dir: string | null;
    footprints_dir: string | null;
    models_3d_dir: string | null;
    capabilities: KiCadCapabilities;
}

export interface DependencyItemStatus {
    id: string;
    label: string;
    required: boolean;
    status: 'verified' | 'download_needed' | 'error' | string;
    detected_path: string | null;
    version: string | null;
    size_hint_mb: number;
    details: string;
}

export interface DependencyReport {
    all_required_verified: boolean;
    kicad: KiCadInstallation | null;
    mcp_binary_path: string | null;
    dependencies: DependencyItemStatus[];
}

export interface InstallProgressEvent {
    stage: string;
    downloaded_bytes: number;
    total_bytes: number | null;
    message: string;
}

export interface PcbLayerMeta {
    id: number;
    canonical_name: string;
    layer_type: string;
    visible_default: boolean;
}

export interface PcbFootprintPad {
    number: string;
    kind: string;
    shape: string;
    x: number;
    y: number;
    w: number;
    h: number;
    angle: number;
    roundrect_ratio: number;
    drill: number;
    layers?: string[];
}

export type PcbOutlinePrimitive =
    | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; layer: string }
    | { kind: 'circle'; cx: number; cy: number; r: number; layer: string }
    | { kind: 'arc'; x1: number; y1: number; mx: number; my: number; x2: number; y2: number; layer: string }
    | { kind: 'poly'; pts: Array<[number, number]>; layer: string };

export interface PcbBoardBounds {
    min_x: number;
    min_y: number;
    max_x: number;
    max_y: number;
}

export interface PcbFootprintMeta {
    reference: string;
    value: string;
    side: 'top' | 'bottom' | string;
    layer: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation?: number;
    pads?: PcbFootprintPad[];
    outlines?: PcbOutlinePrimitive[];
    courtyard_width?: number;
    courtyard_height?: number;
    courtyard_offset_x?: number;
    courtyard_offset_y?: number;
    body_width?: number;
    body_height?: number;
    body_offset_x?: number;
    body_offset_y?: number;
    is_edge_flush?: boolean;
    mating_outward_local_deg?: number | null;
    cluster?: string;
}

export interface SchematicSymbolMeta {
    reference: string;
    value: string;
    lib_id: string;
    sheet_index: number;
    sheet_name: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface EcadProjectInfo {
    project_root: string;
    name: string;
    pro_path: string | null;
    root_sch_path: string | null;
    sheets: string[];
    pcb_path: string | null;
    pcb_layers: PcbLayerMeta[];
    pcb_footprints?: PcbFootprintMeta[];
    pcb_board_bounds?: PcbBoardBounds | null;
    sch_symbols?: SchematicSymbolMeta[];
}

export interface EcadPinConnection {
    pin_num: string;
    pin_name: string;
    pin_type: string;
    net_name: string | null;
}

export interface EcadComponentSummary {
    reference: string;
    value: string;
    footprint: string;
    lib_id: string;
    sheet_path: string;
    pins: EcadPinConnection[];
}

export interface EcadNetNode {
    ref_des: string;
    pin: string;
    pin_function: string;
}

export interface EcadNetSummary {
    code: string;
    name: string;
    nodes: EcadNetNode[];
}

export interface EcadNetlistData {
    components: EcadComponentSummary[];
    nets: EcadNetSummary[];
}

export interface EcadRenderResult {
    kind: string;
    revision_hash: string;
    cache_hit: boolean;
    artifact_paths: string[];
    named_layers: Record<string, string>;
}

export interface EcadViolationItem {
    description: string;
    pos_x: number | null;
    pos_y: number | null;
    uuid: string | null;
}

export interface EcadViolation {
    severity: string;
    rule_type: string;
    description: string;
    excluded: boolean;
    items: EcadViolationItem[];
}

export interface EcadNetParityReport {
    ok: boolean;
    parity_passed: boolean;
    summary: {
        schematic_components: number;
        pcb_footprints: number;
        pins_checked: number;
        pins_matched: number;
        pin_mismatch_count: number;
        missing_components_on_pcb: number;
        unrouted_pcb_net_count: number;
        pcb_short_circuit_count: number;
    };
    missing_components_on_pcb: string[];
    extra_components_on_pcb: string[];
    pin_net_mismatches: Array<{
        pin: string;
        pin_name: string;
        schematic_net: string;
        pcb_net: string;
        missing_in_pcb: string[];
        extra_in_pcb_short: string[];
    }>;
    unrouted_pcb_nets: string[];
    repair_hints: string[];
}

export interface EcadValidationReport {
    kind: 'erc' | 'drc' | string;
    target_path: string;
    passed: boolean;
    error_count: number;
    warning_count: number;
    exclusion_count: number;
    violations: EcadViolation[];
    raw_report_path: string;
}

export type EcadActiveTab = 'schematic' | 'pcb_2d' | 'pcb_3d';

export interface EcadAutoLayoutProgress {
    stage: number;
    totalStages: number;
    label: string;
    startedAtMs: number;
    stageStartedAtMs?: number;
    backendElapsedMs?: number;
}

export interface EcadPipelineStageTiming {
    stage: number;
    label: string;
    durationMs: number;
    detail?: string | null;
}

export interface EcadAutoLayoutTimings {
    placementMs: number;
    routingMs: number;
    totalMs: number;
    stages?: EcadPipelineStageTiming[];
    ecoRetries?: number;
    boardWidthMm?: number;
    boardHeightMm?: number;
    partsCount?: number;
    netsCount?: number;
    copperLayers?: number;
    layerWarning?: PcbLayerCongestionWarning | null;
    reportTitle?: string;
    movedRefs?: string[];
    dirtyNets?: string[];
    frozenNetsCount?: number;
    maxUiStallMs?: number;
    uiStallCount?: number;
}

export interface EcadLiveBuildBoard {
    min_x: number;
    min_y: number;
    max_x: number;
    max_y: number;
    corner_radius: number;
}

export interface EcadLiveBuildFootprint {
    reference: string;
    x: number;
    y: number;
    origin_x?: number;
    origin_y?: number;
    rotation_deg: number;
    width: number;
    height: number;
    body_height: number;
    layer: string;
    cluster: string;
}

export interface EcadLiveBuildTrace {
    layer: string;
    width: number;
    pts: [number, number][];
}

export interface EcadLiveRouterStats {
    router_stage: string;
    pass_no: number;
    done: number;
    total: number;
    incomplete: number;
    violations: number;
}

export interface EcadLiveBuildSnapshot {
    phase: string;
    stage: number;
    total_stages: number;
    label: string;
    board?: EcadLiveBuildBoard | null;
    footprints?: EcadLiveBuildFootprint[] | null;
    traces?: EcadLiveBuildTrace[] | null;
    vias?: [number, number][] | null;
    router_stats?: EcadLiveRouterStats | null;
}
export type EcadInspectorTab = 'components' | 'nets' | 'bom' | 'git' | 'sim';
export type EcadDisplayUnit = 'mm' | 'mil';
export type PcbLayerPresetId = 'default' | 'top' | 'bottom' | 'fab' | 'all';
export type Pcb2dSideMode = 'all' | 'top' | 'bottom';
export type Pcb2dRotationDeg = 0 | 90 | 180 | 270;
export type Pcb2dLayerMode = 'all' | 'shift' | 'separate';
export type PcbPlacementSideMode = 'top_only' | 'double_sided';
export type PcbPlacementDensityMode = 'compact' | 'balanced' | 'relaxed';
export type PcbCopperLayersMode = '2' | '4' | '6' | 'auto';

export interface PcbLayerCongestionWarning {
    current_layers: number;
    recommended_layers: number;
    reason: string;
    unrouted_count: number;
    violations_count: number;
    expanded_for_current_layers: boolean;
}

export interface EcadViewportMeta {
    schematicZoomPct: number;
    schematicCenterX: number;
    schematicCenterY: number;
    cursorXMm?: number | null;
    cursorYMm?: number | null;
    cursorSnapLabel?: string | null;
    pcb2dZoomPct: number;
    pcb2dCenterX: number;
    pcb2dCenterY: number;
    pcb3dPreset: 'iso' | 'top' | 'bottom' | 'custom';
    pcb3dDistanceRatio: number;
}

export interface RecentEcadFile {
    path: string;
    name: string;
    openedAt: number;
    kind?: 'project' | 'schematic' | 'pcb';
}

export interface SavedEcadSession {
    path: string;
    activeTab?: EcadActiveTab;
    activeSheetIndex?: number;
}

export interface StartupEcadResolution {
    candidatePath: string | null;
    savedSession: SavedEcadSession | null;
    waitForFiles: boolean;
    hasKnownProject: boolean;
    silentFallback: boolean;
}

export interface PcbCopperIntegrityViolation {
    kind: string;
    layer: string;
    net_a: string;
    net_b: string;
    x_mm: number;
    y_mm: number;
    gap_mm: number;
    message: string;
}

export interface PcbCopperIntegrityReport {
    passed: boolean;
    short_count: number;
    clearance_error_count: number;
    pad_short_count: number;
    unrouted_count: number;
    offending_nets: string[];
    violations: PcbCopperIntegrityViolation[];
    elapsed_ms: number;
}

export interface EcadStoreState {
    dependencyReport: DependencyReport | null;
    isCheckingDeps: boolean;
    isInstallingDeps: boolean;
    installProgress: InstallProgressEvent | null;
    installError: string | null;

    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    activeTab: EcadActiveTab;
    activeSheetIndex: number;
    inspectorTab: EcadInspectorTab;
    isInspectorOpen: boolean;
    isLayerPanelOpen: boolean;
    splitView: boolean;
    displayUnit: EcadDisplayUnit;

    schematicSvgs: string[];
    pcb2dResult: EcadRenderResult | null;
    pcb2dSideMode: Pcb2dSideMode;
    pcb2dLayerMode: Pcb2dLayerMode;
    pcb2dShiftIndex: number;
    pcb2dFlipped: boolean;
    pcb2dRotationDeg: Pcb2dRotationDeg;
    pcb2dStack3d: boolean;
    pcb2dBareBoardView: boolean;
    pcb3dGlbPath: string | null;
    pcb3dRevision: string;
    pcb3dXray: boolean;
    pcb3dShowParts: boolean;
    pcb3dShowCopper: boolean;
    pcb3dDimOthers: boolean;
    pcbSimDomain: SimDomainTab;
    pcbSimMode: SimOverlayMode;
    pcbSimResult: PowerThermalSimResult | null;
    pcbSimLoading: boolean;
    pcbSimError: string | null;
    pcbSimRailNet: string | null;
    pcbSimSignalFilter: SimSignalRole;
    pcbSimSignalNet: string | null;
    pcbSimLoadOverrides: Record<string, number>;
    pcbSimAirflowMS: number;
    pcbPlacementSideMode: PcbPlacementSideMode;
    pcbPlacementDensityMode: PcbPlacementDensityMode;
    pcbCopperLayersMode: PcbCopperLayersMode;
    layerVisibility: Record<string, boolean>;
    viewportMeta: EcadViewportMeta;

    selectedRef: string | null;
    selectedNet: string | null;
    ercReport: EcadValidationReport | null;
    drcReport: EcadValidationReport | null;
    netParityReport: EcadNetParityReport | null;
    pcbAuditOpen: boolean;
    isAuditingPcb: boolean;
    isBackgroundSyncingPcb: boolean;
    validationModal: 'erc' | 'drc' | null;
    isValidating: 'erc' | 'drc' | null;

    isRendering: boolean;
    isDetectingProject: boolean;
    isSnipLocked: boolean;
    pcbPlacementDirty: boolean;
    isRoutingDeferredPcb: boolean;
    moveRouteStartedAtMs: number | null;
    moveRouteLabel: string | null;
    lastMoveRouteTimings: EcadAutoLayoutTimings | null;
    pcbCopperDrcReport: PcbCopperIntegrityReport | null;
    isCheckingCopperDrc: boolean;
    autoLayoutProgress: EcadAutoLayoutProgress | null;
    liveBuildSnapshot: EcadLiveBuildSnapshot | null;
    lastAutoLayoutTimings: EcadAutoLayoutTimings | null;
    lastAutoLayoutDurationSec: number | null;
    lastError: string | null;
    lastRevision: number;

    checkDependencies: () => Promise<DependencyReport | null>;
    setCustomKicadPath: (cliPath: string) => Promise<DependencyReport | null>;
    installKiCad: (slimNo3dModels?: boolean) => Promise<DependencyReport | null>;
    prepareMcpEnv: () => Promise<void>;

    openProject: (
        path: string,
        options?: { preferredTab?: EcadActiveTab; preferredSheetIndex?: number; silent?: boolean }
    ) => Promise<EcadProjectInfo | null>;
    createProject: (options: {
        name?: string;
        directory?: string;
        filePath?: string;
        paper?: 'A4' | 'A3';
        overwrite?: boolean;
        createProject?: boolean;
        createPcb?: boolean;
        boardWidthMm?: number;
        boardHeightMm?: number;
        openInEditor?: boolean;
        preferredTab?: EcadActiveTab;
    }) => Promise<EcadProjectInfo | null>;
    openGlbFile: (path: string, options?: { silent?: boolean }) => Promise<EcadProjectInfo | null>;
    loadSampleProject: (sampleName?: string, options?: { preferredTab?: EcadActiveTab }) => Promise<EcadProjectInfo | null>;
    setDetectingProject: (detecting: boolean) => void;
    setSnipLocked: (locked: boolean) => void;
    refreshActiveProject: (force?: boolean, changedFiles?: string[], options?: { skipChoreography?: boolean }) => Promise<void>;
    scheduleRefresh: (delayMs?: number, changedFiles?: string[]) => void;
    flushRefresh: () => Promise<void>;
    renderSchematic: (force?: boolean, options?: { background?: boolean }) => Promise<void>;
    renderPcb2d: (force?: boolean, options?: { background?: boolean }) => Promise<void>;
    renderPcb3d: (force?: boolean, options?: { background?: boolean }) => Promise<void>;
    prewarmTab: (tab: EcadActiveTab) => Promise<void>;
    createPcbFromSchematic: (options?: { syncOnly?: boolean }) => Promise<boolean>;
    setPcbPlacementDirty: (dirty: boolean) => void;
    commitPcb3dFootprintMoves: (moves: readonly { reference: string; x: number; y: number; rotation: number; side?: 'top' | 'bottom' }[], options?: { immediateDiskFlush?: boolean; skipGlbRebake?: boolean; autoIncrementalRoute?: boolean }) => Promise<void>;
    autoArrangePcb3d: (options?: { scopeRefs?: string[]; lockedRefs?: string[]; sideMode?: PcbPlacementSideMode; densityMode?: PcbPlacementDensityMode }) => Promise<readonly { reference: string; x: number; y: number; rotation: number; side?: 'top' | 'bottom' }[] | null>;
    runDeferredPcbRouting: (options?: { stayIn3d?: boolean }) => Promise<boolean>;
    verifyPcb3dCopperDrc: (options?: { autoHeal?: boolean }) => Promise<PcbCopperIntegrityReport | null>;
    fixPcb3dCopperShorts: () => Promise<boolean>;
    autoLayoutAndRoutePcb: (options?: { resyncSchematic?: boolean; incremental?: boolean }) => Promise<boolean>;
    runErc: () => Promise<EcadValidationReport | null>;
    runDrc: (schematicParity?: boolean, options?: { openModal?: boolean }) => Promise<EcadValidationReport | null>;
    runUnifiedAudit: (options?: { openModal?: boolean; silent?: boolean }) => Promise<void>;
    setPcbAuditOpen: (open: boolean) => void;
    setBackgroundSyncingPcb: (syncing: boolean) => void;

    setActiveTab: (tab: EcadActiveTab) => void;
    setActiveSheetIndex: (idx: number) => void;
    setInspectorTab: (tab: EcadInspectorTab) => void;
    setInspectorOpen: (open: boolean) => void;
    setLayerPanelOpen: (open: boolean) => void;
    setSplitView: (split: boolean) => void;
    toggleDisplayUnit: () => void;
    applyLayerPreset: (preset: PcbLayerPresetId) => void;
    setPcb2dSideMode: (mode: Pcb2dSideMode) => void;
    setPcb2dLayerMode: (mode: Pcb2dLayerMode, shiftIndex?: number) => void;
    setPcb2dShiftIndex: (index: number) => void;
    stepPcb2dShiftLayer: (delta: number, layerCount: number) => void;
    setPcb2dFlipped: (flipped: boolean) => void;
    setPcb2dRotationDeg: (deg: Pcb2dRotationDeg) => void;
    rotatePcb2d90: () => void;
    setPcb2dStack3d: (stack3d: boolean) => void;
    setPcb2dBareBoardView: (bareView: boolean) => void;
    setPcb3dXray: (xray: boolean) => void;
    setPcb3dShowParts: (showParts: boolean) => void;
    setPcb3dShowCopper: (showCopper: boolean) => void;
    setPcb3dDimOthers: (dimOthers: boolean) => void;
    setPcbSimDomain: (domain: SimDomainTab) => void;
    setPcbSimMode: (mode: SimOverlayMode) => void;
    setPcbSimRailNet: (net: string | null) => void;
    setPcbSimSignalFilter: (role: SimSignalRole) => void;
    setPcbSimSignalNet: (net: string | null) => void;
    setPcbSimLoadOverride: (net: string, amps: number, autoRun?: boolean) => void;
    togglePcbSimAirflow: (autoRun?: boolean) => void;
    runPcbPowerThermalSim: (overridesMap?: Record<string, number>, airflow?: number) => Promise<void>;
    resetPcbSimState: () => void;
    setPcbPlacementSideMode: (mode: PcbPlacementSideMode) => void;
    setPcbPlacementDensityMode: (mode: PcbPlacementDensityMode) => void;
    setPcbCopperLayersMode: (mode: PcbCopperLayersMode) => void;
    dismissLayerCongestionWarning: () => void;
    updateViewportMeta: (patch: Partial<EcadViewportMeta>) => void;
    setValidationModal: (modal: 'erc' | 'drc' | null) => void;
    toggleLayerVisibility: (layerName: string) => void;
    setAllLayerVisibility: (visible: boolean) => void;
    resetDefaultLayerVisibility: () => void;
    selectRef: (refDes: string | null) => void;
    selectNet: (netName: string | null) => void;
    clearProject: () => void;

    recentFiles: RecentEcadFile[];
    syncRecentFiles: () => Promise<void>;
    revealRecentFile: (path: string) => Promise<void>;
    deleteRecentFile: (path: string) => Promise<void>;
    addRecentFile: (file: RecentEcadFile) => void;
    clearRecentFiles: () => void;
    removeRecentFile: (filePath: string) => void;
}
