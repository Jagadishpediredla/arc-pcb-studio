import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ClipboardList,
  Upload,
  Plus,
  Sparkles,
  ShoppingCart,
  Trash2,
  FileSpreadsheet,
  Minus,
  CheckCircle2,
  AlertCircle,
  Loader2,
  X,
} from 'lucide-react';
import { NormalizedProduct } from '../../../services/ecommerce';
import { BomManifestItem, BomSourceFileMeta } from './useStorefrontBom';

interface StorefrontBomViewProps {
  isBomOpen: boolean;
  onClose: () => void;
  bomItems: BomManifestItem[];
  bomSourceFile: BomSourceFileMeta | null;
  isBomLoading: boolean;
  isBomMutating: boolean;
  bomStatusMessage: string | null;
  bomEstimatedSubtotal: number;
  onImportFile: (file: File, mode?: 'replace' | 'add') => Promise<boolean>;
  onImportRawText: (rawText: string, mode?: 'replace' | 'add') => Promise<boolean>;
  onAddPart: (part: { name: string; qty: number; designator?: string; mpn?: string; notes?: string }) => Promise<boolean>;
  onUpdateQty: (idx: number, qty: number) => Promise<boolean>;
  onRemoveItem: (idx: number) => Promise<boolean>;
  onClearBom: () => Promise<boolean>;
  onSendToAi: () => void;
  onAddToCart: (product: NormalizedProduct, qty?: number) => void;
  onSelectProduct: (product: NormalizedProduct) => void;
}

const buildProductFromBomItem = (item: BomManifestItem): NormalizedProduct | null => {
  if (!item.product_id) return null;
  const numericPrice = parseFloat(String(item.price || '0').replace(/[^\d.]/g, '')) || 0;
  return {
    id: String(item.product_id),
    variantId: String(item.product_id),
    title: item.matched_name || item.part_name || item.name || 'Component',
    handle: item.handle || String(item.product_id),
    price: item.price || '₹0',
    numericPrice,
    inStock: item.in_stock !== false,
    image: item.image || '',
    images: item.image ? [item.image] : [],
    link: `/electronics/p/${item.handle || item.product_id}`,
    description: item.notes || '',
  };
};

export const StorefrontBomView: React.FC<StorefrontBomViewProps> = ({
  isBomOpen,
  onClose,
  bomItems,
  bomSourceFile,
  isBomLoading,
  isBomMutating,
  bomStatusMessage,
  bomEstimatedSubtotal,
  onImportFile,
  onImportRawText,
  onAddPart,
  onUpdateQty,
  onRemoveItem,
  onClearBom,
  onSendToAi,
  onAddToCart,
  onSelectProduct,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [composerMode, setComposerMode] = useState<'none' | 'part' | 'paste'>('none');
  const [partNameInput, setPartNameInput] = useState('');
  const [partQtyInput, setPartQtyInput] = useState(1);
  const [rawPasteText, setRawPasteText] = useState('');
  const [isDragActive, setIsDragActive] = useState(false);

  const resolvedProducts = useMemo(
    () =>
      bomItems
        .map((item) => ({ item, prod: buildProductFromBomItem(item) }))
        .filter((x): x is { item: BomManifestItem; prod: NormalizedProduct } =>
          Boolean(x.prod && x.prod.inStock),
        ),
    [bomItems],
  );

  if (!isBomOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await onImportFile(file, bomItems.length === 0 ? 'replace' : 'add');
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await onImportFile(file, bomItems.length === 0 ? 'replace' : 'add');
    }
  };

  const handleSubmitPart = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = partNameInput.trim();
    if (!clean) return;
    await onAddPart({ name: clean, qty: Math.max(1, partQtyInput) });
    setPartNameInput('');
    setPartQtyInput(1);
    setComposerMode('none');
  };

  const handleSubmitPaste = async () => {
    if (!rawPasteText.trim()) return;
    await onImportRawText(rawPasteText, bomItems.length === 0 ? 'replace' : 'add');
    setRawPasteText('');
    setComposerMode('none');
  };

  const handleAddAllToCart = () => {
    resolvedProducts.forEach(({ item, prod }) => {
      onAddToCart(prod, Math.max(1, Number(item.qty) || 1));
    });
  };

  return (
    <div
      className={`w-full min-h-screen bg-app text-text-primary font-sans flex flex-col ${
        isDragActive ? 'opacity-90' : ''
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragActive(true);
      }}
      onDragLeave={() => setIsDragActive(false)}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,.ods,.csv,.tsv,.json,.txt,.md,.bom,*"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Top Bar */}
      <div className="sticky top-0 z-30 bg-panel px-4 sm:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-card">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-text-primary" />
            <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
              Project BOM
            </h1>
            <span className="px-2 py-0.5 rounded-md bg-card text-text-secondary text-xs font-mono">
              {bomItems.length}
            </span>
            {bomEstimatedSubtotal > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-card text-emerald-400 text-xs font-mono font-semibold">
                ₹{bomEstimatedSubtotal.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
              </span>
            )}
            {bomSourceFile?.file_name && (
              <span className="hidden md:inline px-2 py-0.5 rounded-md bg-card text-text-secondary text-[11px] truncate max-w-[180px]">
                {bomSourceFile.file_name}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBomMutating}
            onClick={() => fileInputRef.current?.click()}
            className="h-8 px-3 rounded-lg bg-card hover:bg-elevated text-text-primary text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-colors"
          >
            {isBomMutating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-text-secondary" />
            ) : (
              <Upload className="w-3.5 h-3.5 text-text-secondary" />
            )}
            <span>Upload</span>
          </button>

          <button
            type="button"
            onClick={() => setComposerMode(composerMode === 'part' ? 'none' : 'part')}
            className="h-8 px-3 rounded-lg bg-card hover:bg-elevated text-text-primary text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5 text-text-secondary" />
            <span>Add</span>
          </button>

          <button
            type="button"
            onClick={() => setComposerMode(composerMode === 'paste' ? 'none' : 'paste')}
            className="h-8 px-3 rounded-lg bg-card hover:bg-elevated text-text-primary text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-colors"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-text-secondary" />
            <span>Paste</span>
          </button>

          <button
            type="button"
            onClick={onSendToAi}
            className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-colors shadow-card"
          >
            <Sparkles className="w-3.5 h-3.5 text-sky-400" />
            <span>AI Organize</span>
          </button>

          {resolvedProducts.length > 0 && (
            <button
              type="button"
              onClick={handleAddAllToCart}
              className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-bright text-on-primary text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-colors shadow-card"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>Add All</span>
            </button>
          )}

          {bomItems.length > 0 && (
            <button
              type="button"
              onClick={onClearBom}
              disabled={isBomMutating}
              className="w-8 h-8 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-rose-400 flex items-center justify-center border-0 cursor-pointer transition-colors"
              title="Clear BOM"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-8 py-6 space-y-4">
        {bomStatusMessage && (
          <div className="px-3.5 py-2 rounded-[12px] bg-card text-xs text-text-secondary flex items-center gap-2 shadow-card border-0">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>{bomStatusMessage}</span>
          </div>
        )}

        {composerMode === 'part' && (
          <form
            onSubmit={handleSubmitPart}
            className="p-4 rounded-[12px] bg-panel shadow-card border-0 flex flex-wrap items-center gap-2.5"
          >
            <input
              type="text"
              value={partNameInput}
              onChange={(e) => setPartNameInput(e.target.value)}
              placeholder="Part name or MPN"
              className="flex-1 min-w-[200px] h-9 px-3 rounded-lg bg-card text-text-primary text-xs border-0 outline-none placeholder:text-text-tertiary"
              autoFocus
            />
            <input
              type="number"
              min={1}
              value={partQtyInput}
              onChange={(e) => setPartQtyInput(Math.max(1, parseInt(e.target.value || '1', 10) || 1))}
              className="w-20 h-9 px-3 rounded-lg bg-card text-text-primary text-xs border-0 outline-none text-center font-mono"
            />
            <button
              type="submit"
              disabled={!partNameInput.trim() || isBomMutating}
              className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-bright text-on-primary text-xs font-semibold border-0 cursor-pointer disabled:opacity-50"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setComposerMode('none')}
              className="w-9 h-9 rounded-lg bg-card hover:bg-elevated text-text-secondary flex items-center justify-center border-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </form>
        )}

        {composerMode === 'paste' && (
          <div className="p-4 rounded-[12px] bg-panel shadow-card border-0 space-y-3">
            <textarea
              value={rawPasteText}
              onChange={(e) => setRawPasteText(e.target.value)}
              rows={5}
              placeholder="2x ESP32-WROOM-32, BME280, SSD1306 OLED"
              className="w-full p-3 rounded-lg bg-card text-text-primary text-xs font-mono border-0 outline-none resize-y placeholder:text-text-tertiary"
              autoFocus
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setComposerMode('none')}
                className="h-8 px-3 rounded-lg bg-card hover:bg-elevated text-text-secondary text-xs font-semibold border-0 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!rawPasteText.trim() || isBomMutating}
                onClick={handleSubmitPaste}
                className="h-8 px-4 rounded-lg bg-primary hover:bg-primary-bright text-on-primary text-xs font-semibold border-0 cursor-pointer disabled:opacity-50"
              >
                Import
              </button>
            </div>
          </div>
        )}

        {isBomLoading && bomItems.length === 0 ? (
          <div className="p-12 rounded-[12px] bg-card shadow-card border-0 flex items-center justify-center gap-2 text-xs text-text-secondary">
            <Loader2 className="w-4 h-4 animate-spin text-text-secondary" />
            <span>Loading BOM</span>
          </div>
        ) : bomItems.length === 0 ? (
          <div
            onClick={() => fileInputRef.current?.click()}
            className={`p-12 rounded-[12px] shadow-card border-0 text-center cursor-pointer transition-colors space-y-3 my-4 ${
              isDragActive ? 'bg-elevated' : 'bg-card hover:bg-panel'
            }`}
          >
            <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center mx-auto text-text-secondary">
              <FileSpreadsheet className="w-6 h-6" />
            </div>
            <p className="text-sm font-semibold text-text-primary">
              {isDragActive ? 'Drop File' : 'No BOM Parts'}
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              className="h-9 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold border-0 cursor-pointer shadow-card"
            >
              Upload File
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {bomItems.map((item, idx) => {
              const prod = buildProductFromBomItem(item);
              const title = item.matched_name || item.part_name || item.name || 'Component';
              const isMatched = item.status === 'found' && Boolean(item.product_id);
              const qty = Math.max(1, Number(item.qty) || 1);
              return (
                <div
                  key={`${item.product_id || title}_${idx}`}
                  className="p-3.5 sm:p-4 rounded-[12px] bg-card shadow-card border-0 flex flex-wrap sm:flex-nowrap items-center gap-3.5"
                >
                  {item.image ? (
                    <button
                      type="button"
                      onClick={() => prod && onSelectProduct(prod)}
                      className="w-12 h-12 rounded-lg bg-white p-1.5 flex items-center justify-center shrink-0 border-0 cursor-pointer"
                    >
                      <img src={item.image} alt={title} className="max-w-full max-h-full object-contain" />
                    </button>
                  ) : (
                    <div className="w-12 h-12 rounded-lg bg-panel flex items-center justify-center shrink-0 text-text-secondary text-xs font-mono">
                      {idx + 1}
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => prod && onSelectProduct(prod)}
                        disabled={!prod}
                        className="text-left text-xs sm:text-sm font-semibold text-text-primary hover:text-primary-bright truncate bg-transparent border-0 p-0 cursor-pointer disabled:cursor-default transition-colors"
                      >
                        {title}
                      </button>
                      {item.designator && (
                        <span className="px-1.5 py-0.5 rounded bg-panel text-[10px] font-mono text-text-secondary shrink-0">
                          {item.designator}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5 mt-1 text-[11px]">
                      {item.price && (
                        <span className="font-mono font-semibold text-emerald-400">{item.price}</span>
                      )}
                      {isMatched ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Matched</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                          <AlertCircle className="w-3 h-3" />
                          <span>Unlinked</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 bg-panel rounded-lg p-1 shrink-0">
                    <button
                      type="button"
                      disabled={isBomMutating}
                      onClick={() => onUpdateQty(idx, qty - 1)}
                      className="w-7 h-7 rounded-md bg-transparent hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center border-0 cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-7 text-center text-xs font-bold font-mono text-text-primary">
                      {qty}
                    </span>
                    <button
                      type="button"
                      disabled={isBomMutating}
                      onClick={() => onUpdateQty(idx, qty + 1)}
                      className="w-7 h-7 rounded-md bg-transparent hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center border-0 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>

                  {prod && (
                    <button
                      type="button"
                      onClick={() => onAddToCart(prod, qty)}
                      className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold flex items-center gap-1.5 border-0 cursor-pointer transition-colors shrink-0"
                    >
                      <ShoppingCart className="w-3.5 h-3.5" />
                      <span>Cart</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isBomMutating}
                    onClick={() => onRemoveItem(idx)}
                    className="w-8 h-8 rounded-lg bg-panel hover:bg-elevated text-text-secondary hover:text-rose-400 flex items-center justify-center border-0 cursor-pointer transition-colors shrink-0"
                    title="Remove"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
