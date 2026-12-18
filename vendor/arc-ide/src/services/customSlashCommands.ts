import { localADK } from './local_adk';
import { skillsService, DEFAULT_BUILTIN_SKILLS_DATA } from './skills/skillsService';

export interface CustomSlashItem {
    id: string; // e.g. "/rule:fast-loop" or "/skill:ble-parser"
    name: string; // 1-32 chars, slug
    label: string; // Display title, e.g. "Fast Loop"
    desc: string; // Short summary
    content: string; // Prompt / rule directives (max 2000 tokens)
    type: 'rule' | 'skill';
    icon: string;
    color: string;
    createdAt: number;
    updatedAt: number;
    location?: string; // Standard location path e.g. "~/.arc/skills/firmware/SKILL.md"
    scope?: 'global' | 'project';
}

const STORAGE_KEY = 'arc_custom_slash_items_v1';

export const BUILTIN_SKILLS: CustomSlashItem[] = (DEFAULT_BUILTIN_SKILLS_DATA || []).map(skill => ({
    id: `/skill:${skill.name}`,
    name: skill.name,
    label: skill.title,
    desc: skill.description,
    content: skill.body,
    type: 'skill' as const,
    icon: skill.icon,
    color: skill.color,
    createdAt: 0,
    updatedAt: 0,
    location: `~/.arc/skills/${skill.name}/SKILL.md`,
    scope: 'global' as const
}));

export const BUILTIN_RULES: CustomSlashItem[] = [
    {
        id: '/rule:ui_standards',
        name: 'ui_standards',
        label: 'UI & Command Panel Standards',
        desc: 'Strict borderless opaque theme-token surfaces (--arc-surface-0..3 / --bg-*), zero hardcoded hex colors, 0ms optimistic latency, and zero helper text clutter',
        content: `Rule: UI & Command Panel Standards (Arc IDE Production Standard):
1. NO Explanatory Text / Helper Clutter: Strip all unrequired text; use only main section headings and concise 1-3 word labels.
2. NO Bordered Cards or Panels: Strictly borderless (borderWidth: 0, border: none).
3. NO Hardcoded Colors or Semi-Transparent Cards: Always use 100% solid opaque IDE theme tokens (var(--arc-surface-0..3), var(--arc-primary/secondary/tertiary), var(--arc-text-1..3), var(--arc-card-shadow)) so UI adapts seamlessly across all dark, light, and custom themes.
4. NO semi-transparent colored bordered tags or badges (no bg-emerald-500/20 border).
5. Sleek moderate corner radius (12px cards, 8px controls) with theme elevation shadows (var(--arc-card-shadow)).
6. 100% custom overlays & interactive controls (dropdown menus, tooltips, popups). Never browser defaults.
7. Optimistic UI: All user CRUD actions must update the screen instantly with 0ms latency, syncing asynchronously.`,
        type: 'rule',
        icon: 'palette',
        color: '#3b82f6',
        createdAt: 0,
        updatedAt: 0,
        location: '~/.arc/rules/ui_standards.md',
        scope: 'global'
    },
    {
        id: '/rule:usbp_protocol',
        name: 'usbp_protocol',
        label: 'USBP Binary Protocol & Hardware Studio',
        desc: 'Zero mocks/dummies, USBP binary packet framing (0xAA55, packet type, CRC-16 Modbus), non-blocking telemetry, and zero polling loops',
        content: `Rule: USBP Binary Protocol & Hardware Studio Architecture:
1. Real Production Systems Only: NEVER generate or leave behind dummy fallbacks, fake sensor data, or mock return values in production runtime code.
2. Explicit Failure Visibility: Raise structured errors with full diagnostic traces if hardware is unreachable.
3. USBP Framing: Preamble 0xAA 0x55, 1-byte Packet Type, 2-byte Sequence Counter, 2-byte Payload Length N, N Payload Bytes, and 2-byte CRC-16 Modbus checksum (polynomial 0xA001).
4. Non-Blocking Ingestion: All high-speed serial streaming must run off the main UI thread.
5. STRICT BAN ON POLLING LOOPS: Never poll serial or hardware tasks in a loop; use reactive event callbacks.
6. Dual-System Routing: Seamless support for Wired USB CDC UART and Wireless BLE OTA GATT streams.`,
        type: 'rule',
        icon: 'memory',
        color: '#10b981',
        createdAt: 0,
        updatedAt: 0,
        location: '~/.arc/rules/usbp_protocol.md',
        scope: 'global'
    }
];

export function estimateTokenCount(text: string): number {
    if (!text || text.trim() === '') return 0;
    const charEstimate = Math.ceil(text.length / 4);
    const words = text.trim().split(/\s+/).filter(Boolean);
    const wordEstimate = Math.ceil(words.length * 1.33);
    return Math.max(charEstimate, wordEstimate);
}

export class CustomSlashService {
    private static instance: CustomSlashService;
    private customItems: CustomSlashItem[] = [];
    private homeDir: string = '';
    private diskRules: CustomSlashItem[] = [];
    private rulesScanInflight: Promise<CustomSlashItem[]> | null = null;

    private constructor() {
        this.loadFromStorage();
        void this.scanRules();
    }

    public static getInstance(): CustomSlashService {
        if (!CustomSlashService.instance) {
            CustomSlashService.instance = new CustomSlashService();
        }
        return CustomSlashService.instance;
    }

    private async initHomeDir(): Promise<string> {
        if (this.homeDir) return this.homeDir;
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const h = await invoke<string>('get_home_dir');
            if (h) {
                this.homeDir = h.replace(/\\/g, '/').replace(/\/+$/, '');
                return this.homeDir;
            }
        } catch {
            // fallback
        }
        if (typeof process !== 'undefined' && process.env) {
            this.homeDir = (process.env.USERPROFILE || process.env.HOME || '').replace(/\\/g, '/').replace(/\/+$/, '');
        }
        return this.homeDir;
    }

    private loadFromStorage() {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                const raw = window.localStorage.getItem(STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        const obsolete = new Set([
                            'firmware', 'circuit', 'planning', 'planning_workflow',
                            'freertos', 'freertos_concurrency', 'sensor_dsp', 'arduino_expert', 'hardware_debug',
                            'safety', 'nonblocking',
                            '/rule:safety', '/rule:nonblocking',
                            '/skill:firmware', '/skill:circuit', '/skill:plan', '/skill:planning', '/skill:planning_workflow',
                            '/skill:freertos', '/skill:dsp', '/skill:sensor_dsp', '/skill:arduino_expert', '/skill:hardware_debug'
                        ]);
                        this.customItems = parsed.filter((item: CustomSlashItem) => 
                            !obsolete.has(item.name?.toLowerCase()) && !obsolete.has(item.id?.toLowerCase())
                        );
                        return;
                    }
                }
            }
        } catch (e) {
            console.error('[CustomSlashService] Failed to load custom slash items:', e);
        }
        this.customItems = [];
    }

    private saveToStorage() {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.customItems));
            }
        } catch (e) {
            console.error('[CustomSlashService] Failed to save custom slash items:', e);
        }
    }

    public parseRuleMarkdown(
        rawContent: string,
        fallbackName: string,
        location: string,
        scope: 'global' | 'project'
    ): CustomSlashItem {
        const trimmed = rawContent.trim();
        let name = fallbackName;
        let label = fallbackName;
        let desc = '';
        let body = trimmed;

        if (trimmed.startsWith('---')) {
            const endIdx = trimmed.indexOf('---', 3);
            if (endIdx !== -1) {
                const frontmatter = trimmed.slice(3, endIdx).trim();
                body = trimmed.slice(endIdx + 3).trim();
                const lines = frontmatter.split('\n');
                for (const l of lines) {
                    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(l.trim());
                    if (kv) {
                        const k = kv[1].trim().toLowerCase();
                        const v = kv[2].trim().replace(/^["']|["']$/g, '');
                        if (k === 'name') name = v;
                        else if (k === 'title' || k === 'label') label = v;
                        else if (k === 'description' || k === 'desc') desc = v;
                    }
                }
            }
        }

        if (!label || label === fallbackName) {
            const firstLine = body.split('\n')[0]?.replace(/^#+\s*/, '').trim();
            if (firstLine) label = firstLine;
        }
        if (!desc) {
            const firstPara = body.split('\n').find(l => l.trim() && !l.startsWith('#'))?.trim() || '';
            desc = firstPara.slice(0, 100);
        }

        const isUi = name.toLowerCase().includes('ui');
        return {
            id: `/rule:${name}`,
            name,
            label,
            desc,
            content: body,
            type: 'rule',
            icon: isUi ? 'palette' : 'memory',
            color: isUi ? '#3b82f6' : '#10b981',
            createdAt: 0,
            updatedAt: 0,
            location,
            scope
        };
    }

    public async scanRules(projectDir?: string, force = false): Promise<CustomSlashItem[]> {
        if (!force && this.rulesScanInflight) {
            return this.rulesScanInflight;
        }

        const promise = (async () => {
            const rulesMap = new Map<string, CustomSlashItem>();

            // 1. Seed built-in rules
            for (const r of BUILTIN_RULES) {
                rulesMap.set(r.name, r);
            }

            // 2. Scan Global Rules from disk (~/.arc/rules/*.md)
            try {
                const home = await this.initHomeDir();
                if (home) {
                    const globalDir = `${home}/.arc/rules`;
                    await this.scanRulesDirectory(globalDir, 'global', '~/.arc/rules', rulesMap);
                }
            } catch (e) {
                console.warn('[CustomSlashService] Global rules scan warning:', e);
            }

            // 3. Scan Project Rules from disk (<project>/.arc/rules/*.md) — overrides global
            try {
                const currentDir = projectDir || await localADK.getCurrentDirectory().catch(() => '');
                if (currentDir) {
                    const normalizedDir = currentDir.replace(/\\/g, '/').replace(/\/+$/, '');
                    const projectDirRules = `${normalizedDir}/.arc/rules`;
                    await this.scanRulesDirectory(projectDirRules, 'project', '.arc/rules', rulesMap);
                }
            } catch (e) {
                console.warn('[CustomSlashService] Project rules scan warning:', e);
            }

            // 4. Also merge custom items from storage that are rules
            for (const item of this.customItems) {
                if (item.type === 'rule' && !rulesMap.has(item.name)) {
                    rulesMap.set(item.name, item);
                }
            }

            this.diskRules = Array.from(rulesMap.values());
            return this.diskRules;
        })();

        this.rulesScanInflight = promise;
        try {
            return await promise;
        } finally {
            this.rulesScanInflight = null;
        }
    }

    private async scanRulesDirectory(
        dirPath: string, 
        scope: 'global' | 'project', 
        relativePrefix: string,
        outMap: Map<string, CustomSlashItem>
    ): Promise<void> {
        if (!(await localADK.fileExists(dirPath).catch(() => false))) return;
        let files: string[] = [];
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            files = await invoke<string[]>('list_files', { path: dirPath }).catch(() => []);
        } catch {
            const node = await localADK.listFilesRecursive(dirPath).catch(() => null);
            if (node && Array.isArray(node.children)) {
                files = node.children.map((c: any) => c.name);
            }
        }
        for (const fileName of files) {
            if (!fileName.endsWith('.md')) continue;
            const filePath = `${dirPath}/${fileName}`;
            const content = await localADK.readFile(filePath).catch(() => '');
            if (!content) continue;
            const slug = fileName.replace(/\.md$/i, '');
            const parsed = this.parseRuleMarkdown(content, slug, `${relativePrefix}/${fileName}`, scope);
            if (parsed) {
                outMap.set(parsed.name, parsed);
            }
        }
    }

    public getSkills(): CustomSlashItem[] {
        const customSkills = this.customItems.filter(item => item.type === 'skill');
        return [...BUILTIN_SKILLS, ...customSkills];
    }

    public getRules(): CustomSlashItem[] {
        if (this.diskRules.length > 0) {
            return this.diskRules;
        }
        const customRules = this.customItems.filter(item => item.type === 'rule');
        return [...BUILTIN_RULES, ...customRules];
    }

    public getAllCustomItems(): CustomSlashItem[] {
        return [...this.customItems];
    }

    public isBuiltin(id: string): boolean {
        return BUILTIN_SKILLS.some(s => s.id === id) || BUILTIN_RULES.some(r => r.id === id);
    }

    private async removeItemFromDisk(item: CustomSlashItem): Promise<void> {
        try {
            const currentDir = await localADK.getCurrentDirectory().catch(() => '');
            if (item.type === 'skill') {
                await skillsService.deleteSkill(item.name, currentDir || undefined);
            } else if (item.type === 'rule') {
                const sanitizedName = item.name.replace(/[^a-zA-Z0-9_-]/g, '_');
                const home = await this.initHomeDir();
                if (home) {
                    await localADK.deleteFile(`${home}/.arc/rules/${sanitizedName}.md`).catch(() => {});
                }
                if (currentDir) {
                    const normalizedDir = currentDir.replace(/\\/g, '/').replace(/\/+$/, '');
                    await localADK.deleteFile(`${normalizedDir}/.arc/rules/${sanitizedName}.md`).catch(() => {});
                }
                await this.scanRules(undefined, true);
            }
        } catch (e) {
            console.warn('[CustomSlashService] Disk cleanup warning:', e);
        }
    }

    public async saveItem(
        item: Omit<CustomSlashItem, 'createdAt' | 'updatedAt'>,
        previousId?: string
    ): Promise<CustomSlashItem> {
        const now = Date.now();
        let preservedCreatedAt = now;

        if (previousId && previousId !== item.id && !this.isBuiltin(previousId)) {
            const prevIdx = this.customItems.findIndex(i => i.id === previousId);
            if (prevIdx >= 0) {
                const prevItem = this.customItems[prevIdx];
                preservedCreatedAt = prevItem.createdAt || now;
                this.customItems.splice(prevIdx, 1);
                await this.removeItemFromDisk(prevItem);
            }
        }

        const existingIdx = this.customItems.findIndex(i => i.id === item.id);
        
        let savedItem: CustomSlashItem;
        if (existingIdx >= 0) {
            savedItem = {
                ...item,
                createdAt: this.customItems[existingIdx].createdAt,
                updatedAt: now
            };
            this.customItems[existingIdx] = savedItem;
        } else {
            savedItem = {
                ...item,
                createdAt: preservedCreatedAt,
                updatedAt: now
            };
            this.customItems.push(savedItem);
        }

        this.saveToStorage();

        // If it's a skill, persist standard SKILL.md to disk (~/.arc/skills or <project>/.arc/skills)
        if (item.type === 'skill') {
            try {
                const currentDir = await localADK.getCurrentDirectory().catch(() => '');
                const effectiveScope = item.scope || (currentDir ? 'project' : 'global');
                const created = await skillsService.createSkill({
                    name: item.name,
                    title: item.label,
                    description: item.desc,
                    body: item.content,
                    scope: effectiveScope,
                    projectPath: effectiveScope === 'project' ? currentDir || undefined : undefined,
                    icon: item.icon,
                    color: item.color
                });
                savedItem.location = created.location;
            } catch (e) {
                console.warn('[CustomSlashService] Failed to persist skill to disk:', e);
            }
        } else {
            // For rules, persist under project or user ~/.arc/rules
            try {
                const home = await this.initHomeDir();
                const currentDir = await localADK.getCurrentDirectory().catch(() => '');
                const effectiveScope = item.scope || (currentDir ? 'project' : 'global');
                const targetDir = effectiveScope === 'project' && currentDir
                    ? `${currentDir.replace(/\\/g, '/').replace(/\/+$/, '')}/.arc/rules`
                    : `${home}/.arc/rules`;

                if (!(await localADK.fileExists(targetDir).catch(() => false))) {
                    await (localADK.createDirectory ? localADK.createDirectory(targetDir) : localADK.createFile(targetDir, 'folder')).catch(() => {});
                }
                const sanitizedName = item.name.replace(/[^a-zA-Z0-9_-]/g, '_');
                const filePath = `${targetDir}/${sanitizedName}.md`;
                const fileBody = `---\nname: "${item.name}"\ntitle: "${item.label}"\ntype: "rule"\ndescription: "${item.desc}"\n---\n\n${item.content}\n`;
                await localADK.saveFile(filePath, fileBody).catch(() => {});
                savedItem.location = effectiveScope === 'project' ? `.arc/rules/${sanitizedName}.md` : `~/.arc/rules/${sanitizedName}.md`;
                await this.scanRules(undefined, true);
            } catch (e) {
                console.warn('[CustomSlashService] Rule disk save failed:', e);
            }
        }

        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arc-custom-slash-updated'));
        }

        return savedItem;
    }

    public async deleteItem(id: string): Promise<boolean> {
        if (this.isBuiltin(id)) return false;
        const targetItem = this.customItems.find(i => i.id === id);
        const beforeLen = this.customItems.length;
        this.customItems = this.customItems.filter(i => i.id !== id);
        if (this.customItems.length !== beforeLen) {
            this.saveToStorage();
            if (targetItem) {
                await this.removeItemFromDisk(targetItem);
            }
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('arc-custom-slash-updated'));
            }
            return true;
        }
        return false;
    }

    public getRegistry(): {
        version: string;
        skills: CustomSlashItem[];
        rules: CustomSlashItem[];
    } {
        return {
            version: '1.0.0',
            skills: this.getSkills(),
            rules: this.getRules(),
        };
    }
}

export const customSlashService = CustomSlashService.getInstance();
