import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ImageIcon, Loader2, ExternalLink, Download, X, CheckCircle2, AlertCircle, Search, ZoomIn, ZoomOut, RotateCcw, Sparkles } from 'lucide-react';
import { datasheetService, ImageResult } from '../../services/datasheetService';
import { arcToast } from '../../utils/toast';
import { openUrl } from '@tauri-apps/plugin-opener';
import { HardwareSmartImage, getHardwareFallbackImage } from './HardwareImageFallback';

interface ComponentImagesProps {
    query: string;
    compact?: boolean;
    limit?: number;
}

export const ComponentImages = ({ query, compact = false, limit = 15 }: ComponentImagesProps) => {
    const [images, setImages] = useState<ImageResult[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selectedImage, setSelectedImage] = useState<ImageResult | null>(null);
    const [isFullImageLoading, setIsFullImageLoading] = useState(true);
    const [downloadStatus, setDownloadStatus] = useState<Record<string, 'idle' | 'loading' | 'success' | 'error'>>({});
    
    // Zoom & Pan State
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const zoomContainerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!query) return;
        let ignore = false;

        const fetchImages = async () => {
            setLoading(true);
            setError(null);
            try {
                const results = await datasheetService.searchImages(query);
                if (!ignore) {
                    setImages(results || []);
                }
            } catch (err: any) {
                if (!ignore) {
                    console.error("Images Error:", err);
                    setError("Could not load component images.");
                }
            } finally {
                if (!ignore) setLoading(false);
            }
        };

        fetchImages();
        return () => { ignore = true; };
    }, [query]);

    useEffect(() => {
        if (!selectedImage) {
            setZoom(1);
            setPan({ x: 0, y: 0 });
            setIsFullImageLoading(true);
        } else {
            setIsFullImageLoading(true);
        }
    }, [selectedImage]);

    useEffect(() => {
        const container = zoomContainerRef.current;
        if (!container) return;

        container.style.touchAction = 'none';

        const onWheelNative = (e: WheelEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.ctrlKey || e.metaKey) {
                // Precision trackpad pinch-to-zoom
                const rawDelta = e.deltaMode === 1 ? e.deltaY * 36 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;
                const sensitivity = Math.abs(rawDelta) < 55 && e.deltaMode === 0 ? 0.0135 : 0.0026;
                const clamped = Math.max(-160, Math.min(160, rawDelta));
                const factor = Math.exp(-clamped * sensitivity);
                setZoom((prev) => Math.max(0.5, Math.min(8, Number((prev * factor).toFixed(3)))));
            } else {
                // Two-finger scroll pans image smoothly (DO NOT ZOOM)
                setPan((prev) => ({
                    x: prev.x - e.deltaX,
                    y: prev.y - e.deltaY,
                }));
            }
        };

        let lastTouchDist: number | null = null;
        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length === 2) {
                e.preventDefault();
                const t0 = e.touches[0]!;
                const t1 = e.touches[1]!;
                lastTouchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
            }
        };
        const onTouchMove = (e: TouchEvent) => {
            if (e.touches.length === 2 && lastTouchDist && lastTouchDist > 4) {
                e.preventDefault();
                const t0 = e.touches[0]!;
                const t1 = e.touches[1]!;
                const nextDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
                if (nextDist > 4) {
                    const factor = nextDist / lastTouchDist;
                    setZoom((prev) => Math.max(0.5, Math.min(8, Number((prev * factor).toFixed(3)))));
                    lastTouchDist = nextDist;
                }
            }
        };
        const onTouchEnd = () => {
            lastTouchDist = null;
        };

        container.addEventListener('wheel', onWheelNative, { passive: false });
        container.addEventListener('touchstart', onTouchStart, { passive: false });
        container.addEventListener('touchmove', onTouchMove, { passive: false });
        container.addEventListener('touchend', onTouchEnd);
        container.addEventListener('touchcancel', onTouchEnd);
        return () => {
            container.removeEventListener('wheel', onWheelNative);
            container.removeEventListener('touchstart', onTouchStart);
            container.removeEventListener('touchmove', onTouchMove);
            container.removeEventListener('touchend', onTouchEnd);
            container.removeEventListener('touchcancel', onTouchEnd);
        };
    }, [selectedImage]);

    const handleDownload = async (img: ImageResult, e?: React.MouseEvent) => {
        if (e) e.stopPropagation();
        if (downloadStatus[img.url] === 'loading') return;

        setDownloadStatus(prev => ({ ...prev, [img.url]: 'loading' }));
        try {
            const res = await datasheetService.downloadImage(img.url, img.title || `Image for ${query}`, query);
            if (res.success) {
                setDownloadStatus(prev => ({ ...prev, [img.url]: 'success' }));
                arcToast.success('Visual Vaulted', `Schematic for ${img.title || query} saved successfully.`);
                setTimeout(() => {
                    setDownloadStatus(prev => ({ ...prev, [img.url]: 'idle' }));
                }, 3000);
            } else {
                setDownloadStatus(prev => ({ ...prev, [img.url]: 'error' }));
                arcToast.error('Download Failed', res.error || 'The intelligence engine could not save the image.');
            }
        } catch (error: any) {
            console.error('Download failed:', error);
            setDownloadStatus(prev => ({ ...prev, [img.url]: 'error' }));
            arcToast.error('System Error', error.message || 'An unexpected error occurred during visual sourcing.');
        }
    };


    const handleMouseDown = (e: React.MouseEvent) => {
        if (zoom <= 1) return;
        setIsDragging(true);
        setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isDragging) return;
        setPan({
            x: e.clientX - dragStart.x,
            y: e.clientY - dragStart.y
        });
    };

    const handleMouseUp = () => {
        setIsDragging(false);
    };

    const handleZoomIn = (e: React.MouseEvent) => {
        e.stopPropagation();
        setZoom(prev => Math.min(5, prev + 0.5));
    };

    const handleZoomOut = (e: React.MouseEvent) => {
        e.stopPropagation();
        setZoom(prev => Math.max(0.5, prev - 0.5));
    };

    const handleResetZoom = (e: React.MouseEvent) => {
        e.stopPropagation();
        setZoom(1);
        setPan({ x: 0, y: 0 });
    };

    const handleMentionToArc = (e?: React.MouseEvent) => {
        e?.stopPropagation();
        if (!selectedImage) return;

        const label = selectedImage.title || query || 'Schematic Diagram';
        const detail = {
            type: 'image',
            label,
            path: selectedImage.url,
            content: selectedImage.url,
            source: 'visual-intel',
            metadata: {
                source: 'visual-intel',
                thumbnail: selectedImage.thumbnail,
                mimeType: 'image/png',
                title: label,
                path: selectedImage.url,
            }
        };

        // 1. Dispatch official 'mention-to-ai' event to tag chip into active chat composer
        window.dispatchEvent(new CustomEvent('mention-to-ai', { detail }));
        
        // 2. Open chat if closed & focus input
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));

        // 3. Close the fullscreen preview so user can chat immediately with Arc Agent
        setSelectedImage(null);

        // 4. Feedback Toast
        arcToast.success('Tagged to Arc', `Added "${label}" to chat context.`);
    };

    if (!query) return null;

    if (loading) {
        return (
            <div className="bg-card rounded-xl border-0 p-5 shadow-lg animate-pulse">
                <div className="flex items-center gap-2 mb-4">
                    <ImageIcon className="w-4 h-4 text-slate-500" />
                    <div className="h-3.5 bg-elevated rounded-md w-36"></div>
                </div>
                <div className={`grid grid-cols-2 md:grid-cols-4 ${limit === 8 ? 'lg:grid-cols-4' : 'lg:grid-cols-5'} gap-3`}>
                    {[...Array(limit)].map((_, i) => (
                        <div key={i} className="aspect-square bg-panel rounded-xl"></div>
                    ))}
                </div>
            </div>
        );
    }

    if (error || images.length === 0) {
        return null;
    }

    return (
        <div className={`bg-card rounded-xl border-0 p-5 shadow-lg ${compact ? 'mb-4' : ''}`}>
            <h3 className="text-xs font-bold text-slate-300 mb-4 flex items-center gap-2 uppercase tracking-wider">
                <ImageIcon className="w-4 h-4 text-cyan-400" />
                Image Previews & Diagrams
            </h3>
            
            <div className={`grid grid-cols-2 md:grid-cols-4 ${limit === 8 ? 'lg:grid-cols-4' : 'lg:grid-cols-5'} gap-3 ${compact ? 'max-h-[220px] overflow-hidden' : ''}`}>
                {images.slice(0, limit).map((img, idx) => (
                    <div 
                        key={idx} 
                        className="group flex flex-col rounded-xl bg-panel border-0 overflow-hidden shadow-md hover:shadow-xl transition-all"
                        style={{ aspectRatio: '1 / 1.15' }}
                    >
                        {/* Image fills top */}
                        <div 
                            className="flex-1 overflow-hidden cursor-pointer bg-app"
                            onClick={() => setSelectedImage(img)}
                            draggable={true}
                            onDragStart={(e) => {
                                const data = {
                                    type: 'image',
                                    path: img.url,
                                    label: img.title || 'Schematic',
                                    content: img.url,
                                    metadata: { source: 'visual-intel', thumbnail: img.thumbnail }
                                };
                                e.dataTransfer.setData('application/arc-resource', JSON.stringify(data));
                                e.dataTransfer.setData('text/plain', img.url);
                            }}
                        >
                            <HardwareSmartImage 
                                src={img.thumbnail} 
                                alt={img.title}
                                name={img.title || query}
                                description={query}
                                className="transition-transform duration-500 group-hover:scale-105 pointer-events-none"
                            />
                        </div>

                        {/* Download strip */}
                        <div className="shrink-0 flex items-center justify-between px-3 py-2 bg-card border-0">
                            <span className="text-[11px] font-semibold text-slate-300 truncate max-w-[110px]" title={img.title || query}>
                                {img.title || query}
                            </span>
                            <div className="relative group/tooltip">
                                <button 
                                    onClick={(e) => handleDownload(img, e)}
                                    className={`flex items-center justify-center p-1.5 rounded-lg transition-all border-0 cursor-pointer ${
                                        downloadStatus[img.url] === 'success' ? 'bg-emerald-600 text-white' :
                                        downloadStatus[img.url] === 'error' ? 'bg-rose-600 text-white' :
                                        downloadStatus[img.url] === 'loading' ? 'bg-slate-700 text-slate-400' :
                                        'bg-elevated text-slate-300 hover:bg-blue-600 hover:text-white'
                                    }`}
                                    disabled={downloadStatus[img.url] === 'loading'}
                                    title={downloadStatus[img.url] === 'success' ? 'Saved' : 'Save to Data Vault'}
                                >
                                    {downloadStatus[img.url] === 'loading' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                    {downloadStatus[img.url] === 'success' && <CheckCircle2 className="w-3.5 h-3.5" />}
                                    {downloadStatus[img.url] === 'error' && <AlertCircle className="w-3.5 h-3.5" />}
                                    {(!downloadStatus[img.url] || downloadStatus[img.url] === 'idle') && <Download className="w-3.5 h-3.5" />}
                                </button>
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            {selectedImage && createPortal(
                <div 
                    className="fixed inset-0 z-[1000] flex items-center justify-end p-0 animate-in fade-in duration-200 overflow-hidden" 
                    onClick={() => setSelectedImage(null)}
                >
                    {/* 100% Solid Opaque Dark Backdrop */}
                    <div className="absolute inset-0 bg-[#090B0E]" />
                    
                    {/* Main Content Area: Image (Left) */}
                    <div 
                        ref={zoomContainerRef}
                        className="relative flex-1 h-full flex items-center justify-center p-6 lg:p-12 z-10 select-none overflow-hidden bg-[#090B0E]"
                        onClick={e => e.stopPropagation()}
                    >
                        {/* Loading Animation & Indicator */}
                        {isFullImageLoading && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 z-30 pointer-events-none bg-[#090B0E]/70">
                                <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
                                <span className="text-xs font-semibold text-slate-300">Loading schematic...</span>
                            </div>
                        )}

                        {/* Zoom Controls Bottom Left */}
                        <div className="absolute bottom-6 left-6 flex items-center gap-2 z-[1001]" onClick={e => e.stopPropagation()}>
                            <div className="flex items-center bg-card p-1.5 rounded-xl shadow-2xl border-0 gap-1 select-none">
                                <button 
                                    onClick={handleZoomOut} 
                                    className="p-2 hover:bg-elevated rounded-lg text-text-secondary hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer flex items-center justify-center"
                                    title="Zoom Out"
                                >
                                    <ZoomOut className="w-4 h-4" />
                                </button>

                                <span className="px-2 text-xs font-mono font-semibold text-slate-300 min-w-[50px] text-center select-none">
                                    {Math.round(zoom * 100)}%
                                </span>

                                <button 
                                    onClick={handleZoomIn} 
                                    className="p-2 hover:bg-elevated rounded-lg text-text-secondary hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer flex items-center justify-center"
                                    title="Zoom In"
                                >
                                    <ZoomIn className="w-4 h-4" />
                                </button>

                                <div className="w-[1px] h-4 bg-slate-700 mx-1" />

                                <button 
                                    onClick={handleResetZoom} 
                                    className="px-2.5 py-1 text-xs font-semibold hover:bg-elevated rounded-lg text-text-secondary hover:text-text-primary transition-colors border-0 bg-transparent cursor-pointer flex items-center gap-1"
                                    title="Reset Zoom"
                                >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    <span>Reset</span>
                                </button>
                            </div>
                        </div>

                        <div 
                            className="w-full h-full flex items-center justify-center overflow-hidden"
                            style={{ cursor: zoom > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default' }}
                            onDoubleClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
                            onMouseDown={handleMouseDown}
                            onMouseMove={handleMouseMove}
                            onMouseUp={handleMouseUp}
                            onMouseLeave={handleMouseUp}
                        >
                            {/* Fast Instant Thumbnail (renders immediately while full res loads) */}
                            {selectedImage.thumbnail && isFullImageLoading && (
                                <img
                                    src={selectedImage.thumbnail}
                                    alt=""
                                    draggable={false}
                                    className="transition-transform duration-200 ease-out shadow-2xl rounded-lg blur-[1px] opacity-80"
                                    style={{
                                        maxWidth: 'none',
                                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                                        width: 'auto',
                                        height: 'auto',
                                        maxHeight: '88vh',
                                        objectFit: 'contain',
                                        backgroundColor: '#161B24'
                                    }}
                                />
                            )}

                            {/* Full-res High-Quality Image */}
                            <img 
                                src={selectedImage.url} 
                                alt=""
                                draggable={false}
                                onLoad={() => setIsFullImageLoading(false)}
                                className={`transition-transform duration-200 ease-out shadow-2xl rounded-lg ${isFullImageLoading ? 'hidden' : 'block'}`}
                                style={{ 
                                    maxWidth: 'none',
                                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                                    width: 'auto',
                                    height: 'auto',
                                    maxHeight: '88vh',
                                    objectFit: 'contain',
                                    backgroundColor: '#161B24'
                                }}
                                onError={(e) => {
                                    setIsFullImageLoading(false);
                                    const target = e.target as HTMLImageElement;
                                    if (target.src !== selectedImage.thumbnail && selectedImage.thumbnail) {
                                        target.src = selectedImage.thumbnail;
                                    } else {
                                        target.src = getHardwareFallbackImage(selectedImage.title);
                                    }
                                }}
                            />
                        </div>
                    </div>

                    {/* Side Intelligence Panel (Right) */}
                    <div className="relative z-20 w-80 h-full bg-card border-0 flex flex-col p-6 animate-in slide-in-from-right-full duration-300 shadow-2xl select-none" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between mb-6">
                            <div className="flex items-center gap-2">
                                <span className="w-2 h-2 rounded-full bg-cyan-400" />
                                <span className="text-xs font-bold uppercase tracking-wider text-slate-300">Schematic Preview</span>
                            </div>
                            <button 
                                className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-elevated rounded-lg transition-colors border-0 bg-transparent cursor-pointer"
                                onClick={() => setSelectedImage(null)}
                                title="Close (Esc)"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="mb-6">
                            <h2 className="text-base font-bold text-white leading-snug tracking-tight mb-2.5 break-words">
                                {selectedImage.title}
                            </h2>
                            <span className="text-[11px] font-semibold text-cyan-400 bg-panel px-2.5 py-1 rounded-md inline-block">
                                {selectedImage.source || 'Verified Schematic'}
                            </span>
                        </div>

                        <div className="mt-auto space-y-2.5">
                            <button 
                                onClick={handleMentionToArc}
                                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-semibold bg-[#2563EB] hover:bg-blue-500 text-white transition-all border-0 shadow-md cursor-pointer"
                            >
                                <Sparkles className="w-4 h-4 text-cyan-300" />
                                <span>Mention to Arc</span>
                            </button>

                            <button 
                                onClick={() => handleDownload(selectedImage)}
                                disabled={downloadStatus[selectedImage.url] === 'loading'}
                                className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-semibold transition-all border-0 shadow-sm cursor-pointer ${
                                    downloadStatus[selectedImage.url] === 'success' ? 'bg-emerald-600 text-white' :
                                    downloadStatus[selectedImage.url] === 'error' ? 'bg-rose-600 text-white' :
                                    downloadStatus[selectedImage.url] === 'loading' ? 'bg-slate-700 text-slate-400 cursor-not-allowed' :
                                    'bg-elevated hover:bg-elevated-hover text-text-primary hover:text-text-primary'
                                }`}
                            >
                                {downloadStatus[selectedImage.url] === 'loading' ? (
                                    <><Loader2 className="w-4 h-4 animate-spin" /> <span>Saving to Vault...</span></>
                                ) : downloadStatus[selectedImage.url] === 'success' ? (
                                    <><CheckCircle2 className="w-4 h-4" /> <span>Vaulted</span></>
                                ) : (
                                    <><Download className="w-4 h-4" /> <span>Save to Data Vault</span></>
                                )}
                            </button>
                            
                            <button 
                                onClick={() => openUrl(selectedImage.url)}
                                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-semibold bg-elevated text-text-secondary hover:text-text-primary hover:bg-elevated transition-all border-0 cursor-pointer"
                            >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Open Source Link</span>
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};
