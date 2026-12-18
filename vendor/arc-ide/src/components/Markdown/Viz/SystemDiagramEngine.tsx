/**
 * SystemDiagramEngine.tsx — Technical System & Architecture Renderer
 *
 * Renders embedded system layer stacks (App, RTOS, HAL, Hardware) and block diagrams.
 */

import React from 'react';
import { SystemSpec } from './types';

interface SystemDiagramEngineProps {
    spec: SystemSpec;
}

export const SystemDiagramEngine: React.FC<SystemDiagramEngineProps> = ({ spec }) => {
    const layers = spec.layers || [
        {
            name: 'Application Layer',
            color: '#38bdf8',
            blocks: [{ name: 'Main Loop / UI', desc: 'User telemetry & logic' }, { name: 'Command Handler', desc: 'USBP protocol' }]
        },
        {
            name: 'Real-Time OS / Middleware',
            color: '#a855f7',
            blocks: [{ name: 'FreeRTOS Task 1', desc: 'Sensor sampling' }, { name: 'FreeRTOS Task 2', desc: 'Motor control loop' }]
        },
        {
            name: 'Hardware Abstraction (HAL)',
            color: '#10b981',
            blocks: [{ name: 'I2C Master Driver', desc: 'Wire.h' }, { name: 'UART Driver', desc: 'Serial.h' }, { name: 'PWM Timer', desc: 'ledcWrite' }]
        },
        {
            name: 'Physical Silicon / Hardware',
            color: '#f59e0b',
            blocks: [{ name: 'ESP32 / MCU', desc: 'Dual-core Xtensa' }, { name: 'Sensors / I2C Bus', desc: 'VL53L0X / MPU6050' }]
        }
    ];

    return (
        <div className="w-full flex flex-col bg-transparent border-0 rounded-xl overflow-hidden shadow-none">
            {/* Header */}
            <div className="flex items-center justify-between px-2 py-1.5 bg-transparent border-b border-white/5 text-[11px] select-none">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[15px] text-purple-400">layers</span>
                    <span className="font-bold text-text-primary tracking-wide uppercase text-[10px]">
                        {spec.title || 'System Architecture & Stack Overview'}
                    </span>
                </div>
                <span className="text-[10px] font-sans text-zinc-400">{layers.length} Architectural Layers</span>
            </div>

            {/* Architecture Stack */}
            <div className="p-4 flex flex-col gap-3">
                {layers.map((layer, lIdx) => (
                    <div
                        key={`layer-${lIdx}`}
                        className="flex flex-col bg-white/[0.02] border border-white/5 rounded-lg p-3 transition-colors hover:border-white/10"
                    >
                        <div className="flex items-center gap-2 mb-2">
                            <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: layer.color || '#38bdf8' }} />
                            <span className="text-[11px] font-bold tracking-wide uppercase" style={{ color: layer.color || '#38bdf8' }}>
                                {layer.name}
                            </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                            {layer.blocks.map((block, bIdx) => (
                                <div
                                    key={`b-${bIdx}`}
                                    className="bg-elevated border border-border-dim rounded px-2.5 py-2 flex flex-col justify-between"
                                >
                                    <span className="text-[11px] font-semibold text-text-primary font-sans">{block.name}</span>
                                    {block.desc && (
                                        <span className="text-[9.5px] text-text-secondary mt-0.5 leading-snug">{block.desc}</span>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};
