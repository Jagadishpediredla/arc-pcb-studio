import { LintDiagnostic } from './types';

/**
 * CircuitLinter - Internal validator for block diagram JSON files
 * Extracted from CircuitWorkspace.tsx
 */

interface CircuitState {
    cmps: any[];
    nets: any[][];
}

const getComponentPins = (comp: any) => {
    const raw: string[] = [];
    const types: Record<string, string> = {};
    if (Array.isArray(comp.pins)) {
        comp.pins.forEach((p: string) => {
            const [name, type] = p.split(':');
            const trimmedName = name.trim();
            raw.push(trimmedName);
            if (type) types[trimmedName] = type.trim().toLowerCase();
        });
    } else if (comp.pins && typeof comp.pins === 'object') {
        Object.entries(comp.pins).forEach(([type, pins]) => {
            if (Array.isArray(pins)) {
                pins.forEach((pin: any) => {
                    const trimmedPin = String(pin).trim();
                    raw.push(trimmedPin);
                    types[trimmedPin] = type.toLowerCase();
                });
            }
        });
    }
    return { raw, types };
};

export function validateCircuitJSON(content: string, fileName: string): LintDiagnostic[] {
    const diagnostics: LintDiagnostic[] = [];
    let circuit: CircuitState;

    try {
        circuit = JSON.parse(content);
        if (!circuit || typeof circuit !== 'object') {
             throw new Error('Not a valid JSON object');
        }
        if (!Array.isArray(circuit.cmps) || !Array.isArray(circuit.nets)) {
             // Not a circuit file, skip silently or return basic JSON error
             return [];
        }
    } catch (e: any) {
        diagnostics.push({
            file: fileName,
            line: 1,
            col: 1,
            severity: 'error',
            rule: 'json-parse',
            message: `Invalid JSON: ${e.message}`,
            source: 'CircuitLinter'
        });
        return diagnostics;
    }

    try {
        const compPins = new Map<string, Set<string>>();
        circuit.cmps.forEach((comp) => {
            if (!comp.name) {
                diagnostics.push({
                    file: fileName,
                    line: 1,
                    col: 1,
                    severity: 'error',
                    rule: 'missing-name',
                    message: `A component is missing a 'name' property.`,
                    source: 'CircuitLinter'
                });
                return;
            }

            if (!comp.iconName) {
                diagnostics.push({
                    file: fileName,
                    line: 1,
                    col: 1,
                    severity: 'error',
                    rule: 'missing-icon',
                    message: `Component '${comp.name}' is missing iconName.`,
                    source: 'CircuitLinter'
                });
            }
            
            const { raw: allPins } = getComponentPins(comp);

            if (allPins.length === 0) {
                diagnostics.push({
                    file: fileName,
                    line: 1,
                    col: 1,
                    severity: 'warning',
                    rule: 'no-pins',
                    message: `Component '${comp.name}' has no pins.`,
                    source: 'CircuitLinter'
                });
            }
            const pins = new Set<string>();
            allPins.forEach((p: string) => {
                 pins.add(p.trim());
            });
            compPins.set(comp.name, pins);
        });

        const usedPins = new Set<string>();
        circuit.nets.forEach((net, idx) => {
            if (!Array.isArray(net) || net.length < 2) {
                diagnostics.push({
                    file: fileName,
                    line: 1,
                    col: 1,
                    severity: 'warning',
                    rule: 'lonely-net',
                    message: `Net ${idx} has fewer than 2 connections (lonely wire).`,
                    source: 'CircuitLinter'
                });
            }
            net?.forEach(conn => {
                usedPins.add(conn);
                const [compName, pinName] = conn.split('.');
                if (!compName || !pinName) {
                    diagnostics.push({
                        file: fileName,
                        line: 1,
                        col: 1,
                        severity: 'error',
                        rule: 'malformed-conn',
                        message: `Net ${idx} connection '${conn}' is malformed. Use 'Component.Pin' format.`,
                        source: 'CircuitLinter'
                    });
                } else if (!compPins.has(compName)) {
                    diagnostics.push({
                        file: fileName,
                        line: 1,
                        col: 1,
                        severity: 'error',
                        rule: 'missing-comp',
                        message: `Net ${idx} refers to missing component '${compName}'.`,
                        source: 'CircuitLinter'
                    });
                } else if (!compPins.get(compName)!.has(pinName)) {
                    diagnostics.push({
                        file: fileName,
                        line: 1,
                        col: 1,
                        severity: 'error',
                        rule: 'missing-pin',
                        message: `Net ${idx} refers to missing pin '${pinName}' on component '${compName}'.`,
                        source: 'CircuitLinter'
                    });
                }
            });
        });

        compPins.forEach((pins, compName) => {
            pins.forEach(p => {
                 const fqn = `${compName}.${p}`;
                 if (!usedPins.has(fqn)) {
                    diagnostics.push({
                        file: fileName,
                        line: 1,
                        col: 1,
                        severity: 'warning',
                        rule: 'unused-pin',
                        message: `Unused pin detected: ${fqn}`,
                        source: 'CircuitLinter'
                    });
                 }
            });
        });
    } catch (e: any) {
        diagnostics.push({
            file: fileName,
            line: 1,
            col: 1,
            severity: 'error',
            rule: 'crash',
            message: `Schema validation crash: ${e.message}`,
            source: 'CircuitLinter'
        });
    }

    return diagnostics;
}
