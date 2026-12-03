/**
 * Format long Arduino FQBN strings into readable board names.
 * 
 * Examples:
 *   "STMicroelectronics:stm32:GenF1:pnum=NUCLEO_F103RB,..." → "GenF1 (NUCLEO_F103RB)"
 *   "arduino:avr:uno" → "uno"
 *   "Arduino Uno" → "Arduino Uno" (unchanged)
 */
export function formatBoardName(name: string | undefined | null): string {
    if (!name) return 'Select Board';

    // FQBN with config options (contains ':' AND '=')
    // e.g. "STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103VCTX,xserial=generic,..."
    if (name.includes(':') && name.includes('=')) {
        const parts = name.split(':');
        // parts[0]=vendor, parts[1]=arch, parts[2]=board, parts[3]=options
        const boardPart = parts.length > 2 ? parts[2].replace(/_/g, ' ') : parts[0];
        // Try to extract the pnum (part number) for a more specific label
        const pnumMatch = name.match(/pnum=([^,:]+)/);
        if (pnumMatch && pnumMatch[1]) {
            return `${boardPart} (${pnumMatch[1]})`;
        }
        return boardPart;
    }

    // Plain FQBN without config (e.g. "arduino:avr:uno")
    if (name.includes(':')) {
        const parts = name.split(':');
        return parts.length > 2 ? parts[2].replace(/_/g, ' ') : name;
    }

    // Already a friendly name — return as-is
    return name;
}
