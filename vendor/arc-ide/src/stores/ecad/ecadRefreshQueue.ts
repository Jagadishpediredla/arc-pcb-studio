/**
 * Coalesces rapid ECAD filesystem/hook refresh events and classifies whether a
 * refresh affects schematic files, PCB files, or both so untouched tabs skip IPC work.
 */

export interface EcadRefreshScope {
    sch: boolean;
    pcb: boolean;
}

export class EcadRefreshQueue {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private inFlight: Promise<void> | null = null;
    private pendingAgain = false;
    private pendingFiles: Set<string> | null = null;

    merge(files?: string[]): void {
        if (!files || files.length === 0) {
            this.pendingFiles = null;
            return;
        }
        if (!this.pendingFiles) this.pendingFiles = new Set();
        for (const f of files) this.pendingFiles.add(f.toLowerCase());
    }

    drainFiles(): string[] | undefined {
        const out = this.pendingFiles ? Array.from(this.pendingFiles) : undefined;
        this.pendingFiles = null;
        return out;
    }

    isInFlight(): Promise<void> | null {
        return this.inFlight;
    }

    markPending(files?: string[]): void {
        this.merge(files);
        this.pendingAgain = true;
    }

    setInFlight(p: Promise<void> | null): void {
        this.inFlight = p;
    }

    consumePending(): { retry: boolean; files?: string[] } {
        if (!this.pendingAgain) return { retry: false };
        this.pendingAgain = false;
        return { retry: true, files: this.drainFiles() };
    }

    schedule(delayMs: number, files: string[] | undefined, runner: (queued?: string[]) => void): void {
        this.merge(files);
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = null;
            runner(this.drainFiles());
        }, Math.max(50, delayMs));
    }

    cancelTimer(): string[] | undefined {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        return this.drainFiles();
    }
}

export function classifyRefreshScope(files?: string[]): EcadRefreshScope {
    if (!files || files.length === 0) return { sch: true, pcb: true };
    const sch = files.some((f) => f.endsWith('.kicad_sch') || f.endsWith('.sch') || f.endsWith('.kicad_pro'));
    const pcb = files.some((f) => f.endsWith('.kicad_pcb') || f.endsWith('.pcb') || f.endsWith('.kicad_pro'));
    return !sch && !pcb ? { sch: true, pcb: true } : { sch, pcb };
}
