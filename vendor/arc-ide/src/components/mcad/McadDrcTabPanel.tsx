import React, { useState } from 'react';
import type { McadMeshMetrics } from './mcadMetricsService';

export interface McadDrcIssue {
  rule: string;
  severity: 'error' | 'warning';
  measured_value?: unknown;
  limit_value?: unknown;
  location_mm?: number[];
  message: string;
  fix_recipe?: string;
}

export interface McadDrcReport {
  status: string;
  passed: boolean;
  score_out_of_100: number;
  process?: string;
  material?: string;
  dimensions_mm?: { x: number; y: number; z: number };
  volume_cm3?: number;
  surface_area_cm2?: number;
  estimated_mass_g?: number;
  material_masses_g?: Record<string, number>;
  topology?: {
    solid_count?: number;
    face_count?: number;
    edge_count?: number;
    watertight?: boolean;
  };
  min_wall_thickness_est_mm?: number | null;
  clearance?: {
    min_distance_mm: number;
    required_clearance_mm: number;
    interference_volume_mm3: number;
    has_collision: boolean;
    clearance_ok: boolean;
  } | null;
  error_count?: number;
  warning_count?: number;
  errors?: McadDrcIssue[];
  warnings?: McadDrcIssue[];
}

export interface McadDrcTabPanelProps {
  drcReport: McadDrcReport | null;
  drcLoading: boolean;
  metrics: McadMeshMetrics | null;
  assemblyDimensions: { x: number; y: number; z: number } | null;
  onRunDrc: () => void;
  onSendFixesToAgent: () => void;
}

const MATERIALS = ['PLA', 'PETG', 'ABS', 'SLA_Resin', 'Nylon_PA12', 'Aluminum_6061'] as const;

export const McadDrcTabPanel: React.FC<McadDrcTabPanelProps> = ({
  drcReport,
  drcLoading,
  metrics,
  assemblyDimensions,
  onRunDrc,
  onSendFixesToAgent,
}) => {
  const [selectedMat, setSelectedMat] = useState<string>('PLA');

  const volumeCm3 = drcReport?.volume_cm3 ?? metrics?.volume_cm3 ?? null;
  const surfaceCm2 = drcReport?.surface_area_cm2 ?? metrics?.surface_area_cm2 ?? null;
  const watertight = drcReport?.topology?.watertight ?? metrics?.is_watertight ?? null;
  const dims = drcReport?.dimensions_mm ?? assemblyDimensions;
  const masses = drcReport?.material_masses_g;
  const selectedMassG =
    masses?.[selectedMat] ??
    metrics?.material_weights?.find((m) => m.material.toUpperCase() === selectedMat.toUpperCase())?.mass_grams ??
    drcReport?.estimated_mass_g ??
    null;

  const errors = drcReport?.errors || [];
  const warnings = drcReport?.warnings || [];

  return (
    <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-3">
      {/* Top Action Row */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onRunDrc}
          disabled={drcLoading}
          className="flex-1 h-8 px-2.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-0 transition-colors"
        >
          <span className={`material-symbols-outlined text-[15px] ${drcLoading ? 'animate-spin' : ''}`}>
            {drcLoading ? 'progress_activity' : 'verified'}
          </span>
          <span>{drcLoading ? 'Auditing...' : 'Run Engineering DRC'}</span>
        </button>
      </div>

      {/* DRC Health Banner */}
      <div className="rounded-xl bg-panel p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
            Manufacturability
          </span>
          {drcReport ? (
            <span
              className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${
                drcReport.passed ? 'bg-emerald-950 text-emerald-300' : 'bg-rose-950 text-rose-300'
              }`}
            >
              {drcReport.passed ? `PASS · ${drcReport.score_out_of_100}/100` : `FIX · ${drcReport.score_out_of_100}/100`}
            </span>
          ) : (
            <span className="text-[10px] font-mono text-text-secondary">Not audited</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-lg bg-elevated px-2.5 py-2">
            <div className="text-[9px] uppercase tracking-wider text-text-secondary">Manifold</div>
            <div className={`font-semibold mt-0.5 ${watertight === false ? 'text-rose-400' : 'text-emerald-400'}`}>
              {watertight === null ? '—' : watertight ? 'Watertight' : 'Open Shell'}
            </div>
          </div>
          <div className="rounded-lg bg-elevated px-2.5 py-2">
            <div className="text-[9px] uppercase tracking-wider text-text-secondary">Min Wall</div>
            <div className="font-mono font-semibold text-white mt-0.5">
              {drcReport?.min_wall_thickness_est_mm != null ? `${drcReport.min_wall_thickness_est_mm} mm` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-elevated px-2.5 py-2">
            <div className="text-[9px] uppercase tracking-wider text-text-secondary">Volume</div>
            <div className="font-mono font-semibold text-white mt-0.5">
              {volumeCm3 != null ? `${volumeCm3.toFixed(2)} cm³` : '—'}
            </div>
          </div>
          <div className="rounded-lg bg-elevated px-2.5 py-2">
            <div className="text-[9px] uppercase tracking-wider text-text-secondary">Surface Area</div>
            <div className="font-mono font-semibold text-white mt-0.5">
              {surfaceCm2 != null ? `${surfaceCm2.toFixed(1)} cm²` : '—'}
            </div>
          </div>
        </div>

        {dims && (
          <div className="flex items-center justify-between text-[11px] pt-1 border-t border-white/[0.06]">
            <span className="text-text-secondary">Envelope</span>
            <span className="font-mono text-white">
              {dims.x} × {dims.y} × {dims.z} mm
            </span>
          </div>
        )}
      </div>

      {/* Physical Material Mass Estimator */}
      <div className="rounded-xl bg-panel p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
            Estimated Mass
          </span>
          <span className="font-mono text-[13px] font-bold text-sky-400">
            {selectedMassG != null ? `${selectedMassG.toFixed(1)} g` : '—'}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {MATERIALS.map((mat) => {
            const active = selectedMat === mat;
            return (
              <button
                key={mat}
                type="button"
                onClick={() => setSelectedMat(mat)}
                className={`h-6 rounded-md text-[10px] font-medium cursor-pointer border-0 transition-colors ${
                  active ? 'bg-[#2563EB] text-white' : 'bg-elevated text-text-secondary hover:text-white'
                }`}
              >
                {mat.replace('_', ' ')}
              </button>
            );
          })}
        </div>
      </div>

      {/* PCB Clearance Summary */}
      {drcReport?.clearance && (
        <div className="rounded-xl bg-panel p-3 flex flex-col gap-1.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
              PCB Clearance
            </span>
            <span
              className={`text-[10px] font-semibold ${
                drcReport.clearance.clearance_ok ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {drcReport.clearance.has_collision ? 'COLLISION' : `${drcReport.clearance.min_distance_mm} mm`}
            </span>
          </div>
          <div className="text-[10px] text-text-secondary">
            Interference: {drcReport.clearance.interference_volume_mm3} mm³ (req ≥ {drcReport.clearance.required_clearance_mm} mm)
          </div>
        </div>
      )}

      {/* Diagnostics & Actionable Agent Fix Recipes */}
      {(errors.length > 0 || warnings.length > 0) && (
        <div className="rounded-xl bg-panel p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-text-secondary">
              Diagnostics ({errors.length} err · {warnings.length} warn)
            </span>
            <button
              type="button"
              onClick={onSendFixesToAgent}
              className="h-6 px-2 rounded-md bg-elevated hover:bg-[#2563EB] text-[10px] font-semibold text-sky-300 hover:text-white cursor-pointer border-0 transition-colors"
            >
              Fix via Agent
            </button>
          </div>
          <div className="flex flex-col gap-1.5">
            {[...errors, ...warnings].map((issue, idx) => (
              <div
                key={`${issue.rule}_${idx}`}
                className={`rounded-lg p-2 text-[10px] leading-snug ${
                  issue.severity === 'error' ? 'bg-rose-950/60 text-rose-200' : 'bg-amber-950/50 text-amber-200'
                }`}
              >
                <div className="font-mono font-semibold text-[9px] opacity-85">{issue.rule}</div>
                <div className="mt-0.5">{issue.message}</div>
                {issue.fix_recipe && (
                  <div className="mt-1 text-[9.5px] text-sky-300">Fix: {issue.fix_recipe}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
