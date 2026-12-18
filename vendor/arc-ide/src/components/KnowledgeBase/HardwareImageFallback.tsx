import React, { useState, useEffect } from 'react';
import { Cpu } from 'lucide-react';

export function getHardwareFallbackImage(name: string = '', description: string = ''): string {
    const text = `${name} ${description}`.toLowerCase();
    
    if (text.includes('sensor') || text.includes('bme') || text.includes('dht') || text.includes('temp') || 
        text.includes('pressure') || text.includes('humidity') || text.includes('touch') || text.includes('ttp') || 
        text.includes('flo') || text.includes('mpu') || text.includes('accelerometer') || text.includes('gyro')) {
        return '/categories/sensors.png';
    }
    
    if (text.includes('esp') || text.includes('stm') || text.includes('mcu') || text.includes('board') || 
        text.includes('devkit') || text.includes('pico') || text.includes('arduino') || text.includes('cortex') || 
        text.includes('atmega') || text.includes('microcontroller') || text.includes('rpi') || text.includes('raspberry')) {
        return '/categories/development_boards.png';
    }
    
    if (text.includes('wireless') || text.includes('wifi') || text.includes('ble') || text.includes('bluetooth') || 
        text.includes('lora') || text.includes('rf') || text.includes('nrf') || text.includes('zigbee')) {
        return '/categories/wireless_iot.png';
    }
    
    if (text.includes('motor') || text.includes('driver') || text.includes('tmc') || text.includes('stepper') || 
        text.includes('servo') || text.includes('l298') || text.includes('a4988') || text.includes('drv')) {
        return '/categories/motors_drivers.png';
    }
    
    if (text.includes('display') || text.includes('oled') || text.includes('lcd') || text.includes('screen') || 
        text.includes('tft') || text.includes('ssd1306') || text.includes('e-ink') || text.includes('nextion')) {
        return '/categories/displays_hmi.png';
    }
    
    if (text.includes('battery') || text.includes('bms') || text.includes('power') || text.includes('charger') || 
        text.includes('regulator') || text.includes('buck') || text.includes('boost') || text.includes('bq') || 
        text.includes('supply') || text.includes('converter')) {
        return '/categories/batteries_bms.png';
    }
    
    return '/categories/semiconductors_ics.png';
}

/**
 * Clean SVG Schematic & Blueprint Graphic for resilient offline hardware fallback
 */
export const HardwareSchematicPlaceholder: React.FC<{
    name?: string;
    className?: string;
}> = ({ name = 'Component', className = '' }) => {
    const cleanLabel = (name || 'IC').replace(/^(img_|technical_image_|component_)/i, '').replace(/_/g, ' ').slice(0, 14);

    return (
        <div className={`w-full h-full bg-panel flex flex-col items-center justify-center relative overflow-hidden select-none ${className}`}>
            {/* Subtle schematic grid background */}
            <svg className="absolute inset-0 w-full h-full opacity-15" xmlns="http://www.w3.org/2000/svg">
                <defs>
                    <pattern id="hw-grid" width="16" height="16" patternUnits="userSpaceOnUse">
                        <circle cx="8" cy="8" r="0.8" fill="#38BDF8" />
                        <path d="M 16 0 L 0 0 0 16" fill="none" stroke="#1E293B" strokeWidth="0.5" />
                    </pattern>
                </defs>
                <rect width="100%" height="100%" fill="url(#hw-grid)" />
            </svg>

            {/* Stylized IC Blueprint Outline */}
            <div className="relative z-10 flex flex-col items-center justify-center p-3">
                <div className="w-16 h-12 rounded bg-card shadow-lg flex items-center justify-center relative">
                    {/* Top Notch */}
                    <div className="absolute -top-1 w-3 h-1 bg-app rounded-b-full" />
                    
                    {/* Left Pins */}
                    <div className="absolute -left-2 top-2 flex flex-col gap-1.5">
                        <div className="w-2 h-0.5 bg-slate-600 rounded-sm" />
                        <div className="w-2 h-0.5 bg-slate-600 rounded-sm" />
                        <div className="w-2 h-0.5 bg-slate-600 rounded-sm" />
                    </div>

                    {/* Right Pins */}
                    <div className="absolute -right-2 top-2 flex flex-col gap-1.5">
                        <div className="w-2 h-0.5 bg-slate-600 rounded-sm" />
                        <div className="w-2 h-0.5 bg-slate-600 rounded-sm" />
                        <div className="w-2 h-0.5 bg-slate-600 rounded-sm" />
                    </div>

                    <Cpu className="w-5 h-5 text-cyan-400/80" />
                </div>
                
                <span className="mt-2 text-[10px] font-mono tracking-tight text-slate-400 font-semibold truncate max-w-[120px] text-center">
                    {cleanLabel}
                </span>
            </div>
        </div>
    );
};

export interface HardwareSmartImageProps {
    src?: string | null;
    alt?: string;
    name?: string;
    description?: string;
    className?: string;
    containerClassName?: string;
}

/**
 * Resilient Hardware Smart Image:
 * 1. Tries primary src (e.g. asset:// or remote URL)
 * 2. On error -> seamlessly switches to matching dummy category image (/categories/*.png)
 * 3. On double-error -> renders pure SVG blueprint placeholder
 * NEVER renders raw browser broken image icons or default alt text.
 */
export const HardwareSmartImage: React.FC<HardwareSmartImageProps> = ({
    src,
    alt,
    name = '',
    description = '',
    className = '',
    containerClassName = '',
}) => {
    const [renderStage, setRenderStage] = useState<'primary' | 'dummy' | 'svg'>('primary');
    const [dummySrc, setDummySrc] = useState<string>('');

    useEffect(() => {
        setRenderStage('primary');
        setDummySrc(getHardwareFallbackImage(name, description));
    }, [src, name, description]);

    const handlePrimaryError = () => {
        const fallback = getHardwareFallbackImage(name, description);
        setDummySrc(fallback);
        setRenderStage('dummy');
    };

    const handleDummyError = () => {
        setRenderStage('svg');
    };

    if (renderStage === 'svg' || !src) {
        return (
            <div className={`w-full h-full ${containerClassName}`}>
                <HardwareSchematicPlaceholder name={name || alt} className={className} />
            </div>
        );
    }

    if (renderStage === 'dummy') {
        return (
            <div className={`w-full h-full bg-card overflow-hidden flex items-center justify-center ${containerClassName}`}>
                <img
                    src={dummySrc}
                    alt=""
                    onError={handleDummyError}
                    className={`w-full h-full object-cover select-none pointer-events-none transition-transform duration-300 ${className}`}
                    loading="lazy"
                />
            </div>
        );
    }

    return (
        <div className={`w-full h-full bg-card overflow-hidden flex items-center justify-center ${containerClassName}`}>
            <img
                src={src}
                alt=""
                onError={handlePrimaryError}
                className={`w-full h-full object-cover select-none pointer-events-none transition-transform duration-300 ${className}`}
                loading="lazy"
            />
        </div>
    );
};
