import React from 'react';
import { motion } from 'framer-motion';
import { convertFileSrc } from '@tauri-apps/api/core';
import { Download, ExternalLink, Maximize2 } from 'lucide-react';
import { HardwareSmartImage } from '../KnowledgeBase/HardwareImageFallback';

interface TechnicalImageProps {
    path: string;
    alt?: string;
}

export function TechnicalImage({ path, alt }: TechnicalImageProps) {
    const [isHovered, setIsHovered] = React.useState(false);
    
    // Resolve path to asset:// URL
    const src = React.useMemo(() => {
        if (!path) return '';
        if (path.startsWith('http')) return path;
        
        let cleanPath = path;
        if (path.startsWith('file:///')) cleanPath = decodeURIComponent(path.slice(8));
        else if (path.startsWith('file://')) cleanPath = decodeURIComponent(path.slice(7));
        
        try {
            return convertFileSrc(cleanPath);
        } catch {
            return path;
        }
    }, [path]);

    const handleOpenExternal = () => {
        window.dispatchEvent(new CustomEvent('app-action-open_external', {
            detail: { url: path.startsWith('http') ? path : `file://${path}` }
        }));
    };

    return (
        <motion.div 
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            className="group relative rounded-xl overflow-hidden border border-white/10 bg-card shadow-2xl transition-all hover:border-violet-500/30"
        >
            <div className="aspect-video w-full overflow-hidden flex items-center justify-center bg-black/20">
                <HardwareSmartImage 
                    src={src} 
                    alt={alt || 'Technical Resource'}
                    name={alt || path.split(/[\\/]/).pop()}
                    description={path}
                    className="max-w-full max-h-full object-contain transition-transform duration-500 group-hover:scale-105"
                />
            </div>
            
            {/* Overlay Controls */}
            <motion.div 
                initial={false}
                animate={{ opacity: isHovered ? 1 : 0 }}
                className="absolute inset-0 bg-black/60 backdrop-blur-[2px] flex items-center justify-center gap-3 transition-opacity"
            >
                <button 
                    onClick={handleOpenExternal}
                    className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition-all hover:scale-110"
                    title="Open Full Size"
                >
                    <Maximize2 className="w-5 h-5" />
                </button>
                <button 
                    className="p-2.5 rounded-full bg-violet-500/20 hover:bg-violet-500/40 text-violet-300 transition-all hover:scale-110"
                    title="Vaulted to Local"
                >
                    <Download className="w-5 h-5" />
                </button>
            </motion.div>

            {/* Title / Path Info */}
            <div className="px-3 py-2 border-t border-white/5 bg-white/[0.02]">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-sans text-white/40 truncate flex-1">
                        {path.split(/[\\/]/).pop()}
                    </span>
                    <span className="text-[9px] uppercase tracking-wider text-violet-400 font-bold bg-violet-400/10 px-1.5 py-0.5 rounded">
                        Technical Image
                    </span>
                </div>
            </div>
        </motion.div>
    );
}

export function TechnicalImageGrid({ paths }: { paths: string[] }) {
    if (paths.length === 0) return null;

    return (
        <div className={`grid gap-4 my-4 ${
            paths.length === 1 ? 'grid-cols-1' : 
            paths.length === 2 ? 'grid-cols-2' : 
            'grid-cols-2 sm:grid-cols-3'
        }`}>
            {paths.map((path, i) => (
                <TechnicalImage key={i} path={path} />
            ))}
        </div>
    );
}
