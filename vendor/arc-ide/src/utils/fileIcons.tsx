import { AgentIntelligenceIcon } from '../components/Common/AgentIntelligenceIcon';
import React from 'react';
import { getIcon } from 'material-file-icons';

export interface FileIconProps {
    filename: string;
    isFolder?: boolean;
    isDirectory?: boolean;
    isOpen?: boolean;
    className?: string;
    monochrome?: boolean;
}

/**
 * Semantic alias map for monochromatic technical & UI icons.
 * Maps common LLM icon names (Lucide/Feather/Hardware terms) to Material Symbols Outlined ligatures.
 */
export const MONOCHROME_ICON_MAP: Record<string, string> = {
    // Hardware & Embedded
    cpu: 'memory',
    mcu: 'memory',
    chip: 'memory',
    microcontroller: 'memory',
    memory: 'memory_alt',
    ram: 'memory_alt',
    flash: 'sd_card',
    pin: 'settings_input_component',
    gpio: 'settings_input_component',
    wire: 'cable',
    cable: 'cable',
    usb: 'usb',
    serial: 'Compare_arrows'.toLowerCase(),
    uart: 'swap_horiz',
    spi: 'sync_alt',
    i2c: 'hub',
    pwm: 'graphic_eq',
    wave: 'ssid_chart',
    waveform: 'ssid_chart',
    signal: 'sensors',
    sensor: 'sensors',
    radar: 'radar',
    motor: 'settings_motion_mode',
    circuit: 'account_tree',
    schematic: 'schema',
    board: 'developer_board',
    pcb: 'developer_board',
    power: 'bolt',
    bolt: 'bolt',
    zap: 'bolt',
    voltage: 'electric_bolt',
    battery: 'battery_charging_full',
    wifi: 'wifi',
    bluetooth: 'bluetooth',
    ble: 'bluetooth',
    radio: 'cell_tower',

    // File System & Code
    file: 'description',
    doc: 'description',
    document: 'description',
    code: 'code',
    script: 'terminal',
    terminal: 'terminal',
    shell: 'terminal',
    console: 'terminal',
    folder: 'folder',
    dir: 'folder',
    directory: 'folder',
    folder_open: 'folder_open',
    tree: 'account_tree',
    json: 'data_object',
    config: 'tune',
    settings: 'settings',
    cog: 'settings',
    tune: 'tune',
    sliders: 'tune',
    database: 'database',
    db: 'database',
    storage: 'hard_drive',
    package: 'inventory_2',
    box: 'inventory_2',
    layers: 'layers',
    stack: 'stacks',
    git: 'commit',
    branch: 'fork_right',

    // Status, Lists & Callouts
    check: 'check_circle',
    done: 'check_circle',
    success: 'check_circle',
    verified: 'verified',
    uncheck: 'radio_button_unchecked',
    pending: 'schedule',
    clock: 'schedule',
    timer: 'timer',
    speed: 'speed',
    gauge: 'speed',
    warning: 'warning',
    alert: 'warning',
    caution: 'error',
    error: 'cancel',
    danger: 'dangerous',
    bug: 'bug_report',
    debug: 'bug_report',
    info: 'info',
    note: 'info',
    tip: 'lightbulb',
    bulb: 'lightbulb',
    spark: 'auto_awesome',
    star: 'star',
    shield: 'shield',
    lock: 'lock',
    unlock: 'lock_open',
    key: 'key',

    // UI & Navigation
    chart: 'bar_chart',
    graph: 'monitoring',
    analytics: 'analytics',
    table: 'table_chart',
    list: 'format_list_bulleted',
    checklist: 'checklist',
    grid: 'grid_view',
    play: 'play_arrow',
    stop: 'stop',
    pause: 'pause',
    refresh: 'refresh',
    sync: 'sync',
    download: 'download',
    upload: 'upload',
    search: 'search',
    link: 'link',
    external: 'open_in_new',
    tag: 'label',
    cart: 'shopping_cart',
    eye: 'visibility',
    send: 'send',
    arrow_right: 'arrow_forward',
    chevron_right: 'chevron_right',
};

export function resolveMonoIconName(rawName: string): string {
    const clean = (rawName || '')
        .trim()
        .toLowerCase()
        .replace(/^icon:/, '')
        .replace(/[-\s]+/g, '_');
    return MONOCHROME_ICON_MAP[clean] || clean || 'circle';
}

/**
 * MonoIcon — Modern monochromatic vector icon for Chat, Markdown, Boxes, and Lists.
 */
export const MonoIcon: React.FC<{
    name: string;
    className?: string;
    size?: number;
    title?: string;
}> = React.memo(({ name, className = '', size = 14, title }) => {
    const symbolName = resolveMonoIconName(name);
    return (
        <span
            className={`material-symbols-outlined inline-flex items-center justify-center select-none align-middle shrink-0 text-white/75 ${className}`}
            style={{
                fontSize: `${size}px`,
                width: `${size + 2}px`,
                height: `${size + 2}px`,
                lineHeight: 1,
                fontVariationSettings: "'FILL' 0, 'wght' 300, 'GRAD' 0, 'opsz' 20",
            }}
            title={title || name}
        >
            {symbolName}
        </span>
    );
});

/**
 * Matches file paths with or without directories, e.g. `main.ino`, `src/sensors.cpp`, `specs/system_spec.md`
 */
export const FILE_PATH_REGEX = /^(?:file:)?([a-zA-Z0-9_\-./\\]+\.(?:ino|cpp|hpp|h|c|cc|ts|tsx|js|jsx|mjs|cjs|go|rs|ps1|py|md|json|yml|yaml|toml|xml|csv|css|scss|html|txt|log|sql|sh|bat|brd|sch|kicad_pcb|kicad_sch|hex|bin|elf|arcproj))$/i;

/**
 * Matches directory paths ending with slash or prefixed with `folder:` / `dir:`, e.g. `src/`, `specs/charts/`, `folder:drivers`
 */
export const FOLDER_PATH_REGEX = /^(?:(?:folder|dir):([a-zA-Z0-9_\-./\\]+)|([a-zA-Z0-9_\-.]+(?:[\/\\][a-zA-Z0-9_\-.]*)*[\/\\]))$/i;

/**
 * Matches inline icon tokens inside backticks, e.g. `icon:cpu`, `icon:folder`
 */
export const ICON_TOKEN_REGEX = /^icon:([a-zA-Z0-9_\-]+)$/i;

/**
 * Preprocesses `<icon name="..." />`, `<icon>...</icon>`, and `:icon[...]` in markdown text
 * into backticked `` `icon:...` `` tokens so ReactMarkdown renders them safely via inline code.
 */
export function normalizeInlineIconTags(markdown: string): string {
    if (!markdown) return '';
    return markdown
        // <icon name="cpu" /> or <icon name="cpu"></icon>
        .replace(/<\s*icon\s+name=["']([a-zA-Z0-9_\-]+)["']\s*(?:\/>|>\s*<\/\s*icon\s*>)/gi, '`icon:$1`')
        // <icon>cpu</icon>
        .replace(/<\s*icon\s*>\s*([a-zA-Z0-9_\-]+)\s*<\/\s*icon\s*>/gi, '`icon:$1`')
        // :icon[cpu]
        .replace(/:icon\[([a-zA-Z0-9_\-]+)\]/gi, '`icon:$1`');
}

function getMonochromeFileSymbol(filename: string, isFolder?: boolean, isOpen?: boolean): string {
    if (isFolder) return isOpen ? 'folder_open' : 'folder';
    const lower = filename.toLowerCase();
    if (lower.endsWith('.ino') || lower.endsWith('.cpp') || lower.endsWith('.c') || lower.endsWith('.h') || lower.endsWith('.hpp')) return 'memory';
    if (lower.endsWith('.json') || lower.endsWith('.yml') || lower.endsWith('.yaml') || lower.endsWith('.toml')) return 'data_object';
    if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'article';
    if (lower.endsWith('.py') || lower.endsWith('.sh') || lower.endsWith('.ps1') || lower.endsWith('.bat')) return 'terminal';
    if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.go') || lower.endsWith('.rs')) return 'code';
    if (lower.endsWith('.html') || lower.endsWith('.css')) return 'web';
    if (lower.endsWith('.csv')) return 'table_chart';
    if (lower.endsWith('.sch') || lower.endsWith('.brd') || lower.endsWith('.kicad_sch') || lower.endsWith('.kicad_pcb') || lower.includes('circuit') || lower.includes('connection')) return 'account_tree';
    return 'description';
}

export const FileIcon: React.FC<FileIconProps> = React.memo(({ filename, isFolder, isDirectory, isOpen, className, monochrome = false }) => {
    const isDir = Boolean(isFolder || isDirectory);
    if (monochrome) {
        const sym = getMonochromeFileSymbol(filename, isDir, isOpen);
        return (
            <span
                className={`material-symbols-outlined inline-flex items-center justify-center shrink-0 select-none !text-[14px] text-white/70 ${className || ''}`}
                style={{
                    lineHeight: 1,
                    fontVariationSettings: "'FILL' 0, 'wght' 300, 'GRAD' 0, 'opsz' 20",
                }}
            >
                {sym}
            </span>
        );
    }

    // If it's a folder, we use Material Symbols for maximum stability in the sidebar
    if (isDir) {
        return (
            <span className={`material-symbols-outlined !text-[14px] ${className || ''} ${isOpen ? 'text-amber-400' : 'text-amber-400/80'}`}>
                {isOpen ? 'folder_open' : 'folder'}
            </span>
        );
    }

    if (filename === 'Arc Browser') {
        return <span className={`material-symbols-outlined !text-[#38bdf8] !text-[14px] ${className}`}>public</span>;
    }

    const lowercaseName = filename.toLowerCase();
    const basename = lowercaseName.split(/[\\/]/).pop() || '';

    if (lowercaseName.endsWith('.arc') || lowercaseName.endsWith('.arcproj')) {
        const hasSize = className?.includes('w-') || className?.includes('h-');
        return (
            <div 
                className={`flex items-center justify-center shrink-0 overflow-hidden ${hasSize ? '' : 'w-4 h-4'} ${className || ''}`}
                style={{ lineHeight: 0, fontSize: 0 }}
            >
                <svg viewBox="0 0 24 24" fill="none" className="w-full h-full block">
                    <path d="M12 2L2 7l10 5 10-5-10-5z" fill="#8B5CF6" fillOpacity="0.85"/>
                    <path d="M2 17l10 5 10-5M2 12l10 5 10-5" stroke="#C084FC" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    <circle cx="12" cy="12" r="2" fill="#22D3EE"/>
                </svg>
            </div>
        );
    }
    if ((basename.startsWith('yt_') || basename.includes('youtube')) && (basename.endsWith('.md') || basename.endsWith('.memx'))) {
        const hasSize = className?.includes('w-') || className?.includes('h-');
        return (
            <div 
                className={`flex items-center justify-center shrink-0 overflow-hidden ${hasSize ? '' : 'w-3.5 h-3.5'} ${className || ''}`}
                style={{ lineHeight: 0, fontSize: 0 }}
            >
                <svg viewBox="0 0 24 24" fill="#FF0000" className="w-full h-full block">
                    <path d="M23.498 6.163a3.003 3.003 0 0 0-2.11-2.108C19.524 3.545 12 3.545 12 3.545s-7.525 0-9.388.51a3.003 3.003 0 0 0-2.11 2.108C0 8.029 0 12 0 12s0 3.971.502 5.837a3.003 3.003 0 0 0 2.11 2.108c1.863.51 9.388.51 9.388.51s7.525 0 9.388-.51a3.003 3.003 0 0 0 2.11-2.108C24 15.971 24 12 24 12s0-3.971-.502-5.837zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
                </svg>
            </div>
        );
    }

    if (filename === 'Datasheet Search') {
        return <span className={`material-symbols-outlined !text-cyan-400 !text-[14px] ${className}`}>search_insights</span>;
    }

    if (filename.toLowerCase().includes('circuit') || filename.toLowerCase().includes('connection')) {
        return <span className={`material-symbols-outlined !text-emerald-400 !text-[14px] ${className}`}>account_tree</span>;
    }

    const icon = getIcon(filename);
    
    if (!icon) {
        return <span className={`material-symbols-outlined ${className}`}>description</span>;
    }

    // Render the SVG string directly
    const hasSize = className?.includes('w-') || className?.includes('h-');
    return (
        <div 
            className={`flex items-center justify-center shrink-0 overflow-hidden ${hasSize ? '' : 'w-4 h-4'} ${className || ''}`}
            style={{ 
                lineHeight: 0,
                fontSize: 0,
                filter: 'brightness(1.1) contrast(1.1)' // Slight boost for visibility without washing out colors
            }}
        >
            <div 
                className="w-full h-full flex items-center justify-center [&>svg]:w-full [&>svg]:h-full [&>svg]:block"
                dangerouslySetInnerHTML={{ __html: icon.svg }}
            />
        </div>
    );
});

export const MemoryFileIcon: React.FC<FileIconProps & { memoryType?: string }> = React.memo(({ memoryType, className, ...props }) => {
    // If it's a specific type we recognize, use a high-fidelity Material Symbol for that source
    if (memoryType === 'youtube') {
        return (
            <div className={`relative inline-flex items-center justify-center ${className || 'w-4 h-4'}`}>
                <span className="material-symbols-outlined text-red-500 !text-[16px]">smart_display</span>
                <div className="absolute -bottom-1 -right-1 bg-[#09090b] rounded-full p-[0.5px] border border-white/10 shadow-sm z-10 flex items-center justify-center">
                    <AgentIntelligenceIcon className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
                </div>
            </div>
        );
    }

    if (memoryType === 'pdf') {
        return (
            <div className="relative inline-flex items-center justify-center">
                <FileIcon filename="file.pdf" className={className} />
                <div className="absolute -bottom-1 -right-1 bg-[#09090b] rounded-full p-[0.5px] border border-white/10 shadow-sm z-10 flex items-center justify-center">
                    <AgentIntelligenceIcon className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
                </div>
            </div>
        );
    }

    // Fallback to existing virtual filename logic for other types
    let virtualFilename = props.filename;
    if (memoryType === 'markdown') virtualFilename = 'note.md';
    
    return (
        <div className="relative inline-flex items-center justify-center">
            <FileIcon {...props} className={className} filename={virtualFilename} />
            <div className="absolute -bottom-1 -right-1 bg-[#09090b] rounded-full p-[0.5px] border border-white/10 shadow-sm z-10 flex items-center justify-center">
                <AgentIntelligenceIcon className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            </div>
        </div>
    );
});

export const LANGUAGE_FILE_MAP: Record<string, string> = {
    python: 'file.py',
    py: 'file.py',
    javascript: 'file.js',
    js: 'file.js',
    typescript: 'file.ts',
    ts: 'file.ts',
    tsx: 'file.tsx',
    jsx: 'file.jsx',
    arduino: 'file.ino',
    ino: 'file.ino',
    c: 'file.c',
    cpp: 'file.cpp',
    'c++': 'file.cpp',
    h: 'file.h',
    hpp: 'file.hpp',
    rust: 'file.rs',
    rs: 'file.rs',
    html: 'file.html',
    css: 'file.css',
    scss: 'file.scss',
    json: 'file.json',
    markdown: 'file.md',
    md: 'file.md',
    yaml: 'file.yaml',
    yml: 'file.yaml',
    toml: 'file.toml',
    shell: 'file.sh',
    bash: 'file.sh',
    sh: 'file.sh',
    powershell: 'file.ps1',
    ps1: 'file.ps1',
    sql: 'file.sql',
    dart: 'file.dart',
    java: 'file.java',
    kotlin: 'file.kt',
    kt: 'file.kt',
    swift: 'file.swift',
    go: 'file.go',
    php: 'file.php',
    lua: 'file.lua',
    r: 'file.r',
    xml: 'file.xml',
    svg: 'file.svg',
    pdf: 'file.pdf',
    dockerfile: 'Dockerfile',
    docker: 'Dockerfile',
};

/**
 * Resolves a real or virtual filename for any content block, code snippet, or path.
 */
export function resolveBlockFilename(block: any): string | null {
    if (!block) return null;
    const meta = block.metadata || {};

    // 1. Check path in metadata (system file path, e.g. C:\work\apd\upload.ps1)
    const pathRef = meta.path || meta.filePath || meta.fileName;
    if (pathRef && typeof pathRef === 'string') {
        const base = pathRef.split(/[\\/]/).pop();
        if (base && base.includes('.')) return base;
    }

    // 2. Check label for filename with extension (e.g. "main.py:10-25", "script.py")
    const label = (block.label || '').split(':')[0].trim().split(' ')[0].trim();
    if (label && label.includes('.') && !label.startsWith('http')) {
        const base = label.split(/[\\/]/).pop();
        if (base && base.includes('.')) return base;
    }

    // 3. Check content if content itself is a system path
    if (typeof block.content === 'string') {
        const trimmed = block.content.trim();
        if ((trimmed.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(trimmed)) && !trimmed.includes('\n')) {
            const base = trimmed.split(/[\\/]/).pop();
            if (base && base.includes('.')) return base;
        }
    }

    // 4. Check language in metadata
    const lang = (meta.language || meta.lang || '').toLowerCase();
    if (lang && LANGUAGE_FILE_MAP[lang]) {
        return LANGUAGE_FILE_MAP[lang];
    }

    // 5. Check type (e.g. 'code:python')
    if (typeof block.type === 'string' && block.type.includes(':')) {
        const subLang = block.type.split(':')[1].toLowerCase();
        if (LANGUAGE_FILE_MAP[subLang]) {
            return LANGUAGE_FILE_MAP[subLang];
        }
    }

    return null;
}

/**
 * Returns the exact SVG from material-file-icons (used across File Explorer).
 */
export function getFileIconSvg(filenameOrPath: string): string | null {
    if (!filenameOrPath) return null;
    const cleaned = filenameOrPath.split(':')[0].trim().split(' ')[0].trim();
    const basename = cleaned.split(/[\\/]/).pop() || cleaned;

    const lowercase = basename.toLowerCase();
    if (lowercase.endsWith('.arc') || lowercase.endsWith('.arcproj')) {
        return `<svg viewBox="0 0 24 24" fill="none"><path d="M12 2L2 7l10 5 10-5-10-5z" fill="#8B5CF6" fillOpacity="0.85"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5" stroke="#C084FC" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/><circle cx="12" cy="12" r="2" fill="#22D3EE"/></svg>`;
    }

    const icon = getIcon(basename);
    return icon?.svg || null;
}
