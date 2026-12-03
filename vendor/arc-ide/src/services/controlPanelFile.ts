import { AIDesignerState } from '../types';
import { localADK } from './local_adk';

export const CONTROL_PANEL_RELATIVE_DIR = 'others/control_panels';
export const CONTROL_PANEL_RELATIVE_FILE = 'others/control_panels/control_panel.html';

const joinPath = (base: string, child: string) => `${base.replace(/[\\/]+$/, '')}/${child.replace(/^[\\/]+/, '')}`;

export function getControlPanelFilePath(projectRoot: string, fileName: string = 'control_panel.html'): string {
    return joinPath(projectRoot, `${CONTROL_PANEL_RELATIVE_DIR}/${fileName}`);
}

function wrapInlineCode(tag: 'style' | 'script', content?: string): string {
    if (!content || !content.trim()) return '';
    return tag === 'style'
        ? `<style>\n${content.trim()}\n</style>`
        : `<script>\n${content.trim()}\n</script>`;
}

export function designerStateToMarkup(code: AIDesignerState | null | undefined): string {
    if (!code) return '';
    const html = code.html?.trim() || '';
    const css = wrapInlineCode('style', code.css);
    const js = wrapInlineCode('script', code.js);
    return [css, html, js].filter(Boolean).join('\n\n').trim();
}

export function markupToDesignerState(markup: string): AIDesignerState {
    return {
        html: markup,
        css: '',
        js: '',
        lastGenerated: Date.now()
    };
}

export async function saveControlPanelToProject(
    projectRoot: string, 
    code: AIDesignerState, 
    fileName: string = 'control_panel.html'
): Promise<string | null> {
    if (!projectRoot?.trim()) return null;

    const dirPath = joinPath(projectRoot, CONTROL_PANEL_RELATIVE_DIR);
    const filePath = getControlPanelFilePath(projectRoot, fileName);
    const markup = designerStateToMarkup(code);

    // Ensure others/control_panels directory exists
    await localADK.createFile(joinPath(projectRoot, 'others'), 'folder');
    await localADK.createFile(dirPath, 'folder');
    if (!(await localADK.fileExists(dirPath))) {
        return null;
    }

    await localADK.saveFile(filePath, markup);
    return filePath;
}

export async function loadControlPanelFromProject(
    projectRoot: string, 
    fileName: string = 'control_panel.html'
): Promise<AIDesignerState | null> {
    if (!projectRoot?.trim()) return null;

    const filePath = getControlPanelFilePath(projectRoot, fileName);
    const exists = await localADK.fileExists(filePath);
    if (!exists) return null;

    const markup = await localADK.readFile(filePath);
    if (!markup.trim()) return null;
    return markupToDesignerState(markup);
}

export async function listControlPanelsFromProject(projectRoot: string): Promise<string[]> {
    if (!projectRoot?.trim()) return [];
    const dirPath = joinPath(projectRoot, CONTROL_PANEL_RELATIVE_DIR);
    const exists = await localADK.fileExists(dirPath);
    if (!exists) return [];
    const result = await localADK.listFilesRecursive(dirPath);
    const found = (result.children || [])
        .filter((f: any) => f.type === 'file' && (f.name.endsWith('.html') || f.name.endsWith('.htm')))
        .map((f: any) => f.name);
    return found;
}
