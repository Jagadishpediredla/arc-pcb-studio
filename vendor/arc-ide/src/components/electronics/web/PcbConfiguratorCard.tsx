import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  FileArchive,
  RefreshCw,
  UploadCloud,
  XCircle
} from 'lucide-react';
import { PcbInspectionResult, PcbSpecs } from '../../../services/ecommerce';

export type PcbCloudUploadState = 'idle' | 'uploading' | 'uploaded' | 'error';

interface PcbConfiguratorCardProps {
  specs: PcbSpecs;
  inspection: PcbInspectionResult | null;
  importedFromEcad?: boolean;
  uploadState: PcbCloudUploadState;
  uploadError: string | null;
  isSignedIn: boolean;
  onFilePicked: (file: File) => void;
  onRetryUpload: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const PcbConfiguratorCard: React.FC<PcbConfiguratorCardProps> = ({
  specs,
  inspection,
  importedFromEcad = false,
  uploadState,
  uploadError,
  isSignedIn,
  onFilePicked,
  onRetryUpload
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showFileList, setShowFileList] = useState(false);

  const hasExactDims = Boolean(
    (inspection?.widthMm && inspection?.heightMm) ||
      (importedFromEcad && specs.widthMm > 0 && specs.heightMm > 0)
  );
  const displayWidth = inspection?.widthMm || specs.widthMm;
  const displayHeight = inspection?.heightMm || specs.heightMm;

  return (
    <div className="space-y-4">
      <div className="bg-card rounded-2xl p-5 sm:p-6 space-y-5 shadow-card">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <UploadCloud className="w-4 h-4 text-sky-400" />
            <span>PCB Design Package</span>
          </h2>
          <div className="flex items-center gap-2 text-[11px] text-text-secondary">
            {importedFromEcad ? (
              <span className="text-emerald-400 font-semibold">Auto-loaded from Circuit Tab</span>
            ) : (
              <span className="font-mono">.ZIP · .KICAD_PCB</span>
            )}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,.kicad_pcb,.gbr,.ger,.drl"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFilePicked(f);
            e.target.value = '';
          }}
        />

        {!inspection ? (
          <div
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) onFilePicked(f);
            }}
            className="bg-elevated hover:bg-elevated-hover rounded-xl p-10 text-center cursor-pointer transition-colors space-y-2.5"
          >
            <UploadCloud className="w-9 h-9 mx-auto text-sky-400" />
            <p className="text-sm font-bold text-text-primary">
              Drop Gerber ZIP or .kicad_pcb file here
            </p>
            <p className="text-xs text-text-secondary">
              KiCad · EasyEDA · Altium · Eagle · Up to 30 MB
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Uploaded File Bar */}
            <div className="bg-elevated rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    inspection.productionReady
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-amber-500/15 text-amber-400'
                  }`}
                >
                  <FileArchive className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold text-text-primary truncate">
                    {inspection.fileName}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-secondary tabular-nums">
                    <span>{formatBytes(inspection.sizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {inspection.includedFiles.length}{' '}
                      {inspection.includedFiles.length === 1 ? 'file' : 'files'}
                    </span>
                    {uploadState === 'uploading' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-sky-400 inline-flex items-center gap-1">
                          <RefreshCw className="w-3 h-3 animate-spin" />
                          Uploading to Arc Cloud...
                        </span>
                      </>
                    )}
                    {uploadState === 'uploaded' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-emerald-400 inline-flex items-center gap-1 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Synced to Arc Cloud
                        </span>
                      </>
                    )}
                    {uploadState === 'idle' && !isSignedIn && inspection.productionReady && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-text-secondary">Sign in to upload & order</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {uploadState === 'error' && (
                  <button
                    type="button"
                    onClick={onRetryUpload}
                    className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-500 text-white text-xs font-semibold border-0 cursor-pointer whitespace-nowrap"
                  >
                    Retry Upload
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg bg-card hover:bg-card-hover text-text-secondary hover:text-text-primary text-xs font-semibold border-0 cursor-pointer whitespace-nowrap"
                >
                  Replace File
                </button>
              </div>
            </div>

            {uploadError && (
              <div className="bg-red-500/10 rounded-xl px-4 py-3 text-xs text-red-400 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{uploadError}</span>
              </div>
            )}

            {/* Auto-Detected Read-Only Board Specs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
              <div className="bg-elevated rounded-xl p-3.5">
                <span className="text-[11px] text-text-secondary block">Board</span>
                <span className="text-sm font-bold text-text-primary truncate block mt-0.5">
                  {specs.boardName || inspection.fileName}
                </span>
              </div>
              <div className="bg-elevated rounded-xl p-3.5">
                <span className="text-[11px] text-text-secondary block">Dimensions</span>
                <span className="text-sm font-bold text-text-primary font-mono block mt-0.5">
                  {hasExactDims ? `${displayWidth} × ${displayHeight} mm` : 'CAM Auto'}
                </span>
              </div>
              <div className="bg-elevated rounded-xl p-3.5">
                <span className="text-[11px] text-text-secondary block">Copper Layers</span>
                <span className="text-sm font-bold text-text-primary font-mono block mt-0.5">
                  {specs.layers} {specs.layers === 1 ? 'Layer' : 'Layers'}
                </span>
              </div>
              <div className="bg-elevated rounded-xl p-3.5">
                <span className="text-[11px] text-text-secondary block">Thickness</span>
                <span className="text-sm font-bold text-text-primary font-mono block mt-0.5">
                  {specs.thicknessMm} mm
                </span>
              </div>
            </div>

            {/* Production Readiness Checklist */}
            <div className="bg-elevated rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-text-primary">
                  Production File Check
                </span>
                {inspection.productionReady ? (
                  <span className="text-xs font-semibold text-emerald-400 inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Ready for Production
                  </span>
                ) : (
                  <span className="text-xs font-semibold text-red-400 inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    Missing Required Files
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {inspection.checks.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between gap-3 py-1.5 px-2.5 rounded-lg bg-card text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.present ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : item.required ? (
                        <XCircle className="w-4 h-4 text-red-400 shrink-0" />
                      ) : (
                        <Circle className="w-4 h-4 text-zinc-500 shrink-0" />
                      )}
                      <span
                        className={`font-semibold whitespace-nowrap ${
                          item.present
                            ? 'text-text-primary'
                            : item.required
                              ? 'text-red-300'
                              : 'text-text-secondary'
                        }`}
                      >
                        {item.label}
                      </span>
                    </div>
                    <span className="text-[11px] text-text-secondary font-mono truncate text-right">
                      {item.detail}
                    </span>
                  </div>
                ))}
              </div>

              {inspection.warning && !inspection.productionReady && (
                <p className="text-xs text-amber-300 pt-1">{inspection.warning}</p>
              )}

              {inspection.includedFiles.length > 0 && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowFileList((v) => !v)}
                    className="text-[11px] font-semibold text-text-secondary hover:text-text-primary bg-transparent border-0 cursor-pointer inline-flex items-center gap-1 p-0"
                  >
                    {showFileList ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {showFileList ? 'Hide' : 'View'} package files ({inspection.includedFiles.length})
                    </span>
                  </button>
                  {showFileList && (
                    <div className="mt-2 max-h-36 overflow-y-auto bg-card rounded-lg p-2.5 space-y-1 font-mono text-[11px] text-text-secondary">
                      {inspection.includedFiles.map((f) => (
                        <div key={f} className="truncate">
                          {f}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
