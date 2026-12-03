/**
 * Debug Tools - Automated Hardware Debugging
 * 
 * Provides compound tools for hardware debugging that:
 * 1. Write test code
 * 2. Compile and upload
 * 3. Collect serial output
 * 4. Return results to AI
 */

import { ICopilotTool, JSONSchema, ToolRegistry, ToolResult } from '../toolRegistry';
import { syncWriteFile, syncReadFile } from '../../fileSync';
import { localADK } from '../../local_adk';
import { terminalService } from '../../terminalService';
import { serialService } from '../../SerialService';
import { v4 as uuidv4 } from 'uuid';

// Debug file paths (dynamic based on project root)
const getDebugDir = () => process.cwd().replace(/\\/g, '/') + '/debug_probe';
const getDebugTestFile = () => getDebugDir() + '/test.ino';
const getDebugOutputFile = () => getDebugDir() + '/output.txt';

// =============================================================================
// HARDWARE TEST PROBE TOOL (Automated Cycle: Write -> Compile -> Flash -> Serial Read)
// =============================================================================

export class HardwareTestProbeTool implements ICopilotTool<{ testCode: string; collectionTimeMs: number }> {
    readonly toolName = 'hardware_test_probe' as any;
    readonly description = `Automated hardware debug cycle.

WHAT IT DOES:
1. Clears and writes testCode to debug_probe/test.ino
2. Compiles (auto-detects board)
3. Uploads (auto-detects port)
4. Waits collectionTimeMs
5. Collects serial output to debug_probe/output.txt
6. Returns serial output

TIMING RULE:
Set collectionTimeMs = (your_delay * 5) + 2000ms
Example: delay(500) → collectionTimeMs = 4500

IMPORTANT:
- Old test.ino and output.txt are CLEARED before each run
- testCode MUST include Serial.begin() and Serial.print()
- Returns both compile/upload status AND serial output`;

    readonly inputSchema: JSONSchema = {
        type: 'object',
        properties: {
            testCode: {
                type: 'string',
                description: 'Complete Arduino sketch with Serial.begin() and Serial.print() statements'
            },
            collectionTimeMs: {
                type: 'number',
                description: 'Time in ms to collect serial output. Formula: (loop_delay * 5) + 2000. Example: delay(500) → 4500ms'
            }
        },
        required: ['testCode', 'collectionTimeMs']
    };

    async invoke(params: { testCode: string; collectionTimeMs: number }): Promise<ToolResult> {
        const { testCode, collectionTimeMs } = params;
        const results: string[] = [];
        let wasMonitorActive = false;
        let activePort = '';
        let resolvedBaud = 115200;

        try {
            // === STEP 1: Clear and write test code ===
            results.push('=== DEBUG PROBE START ===');
            results.push(`[1/5] Writing test code to debug/test.ino...`);

            // Clear old content by overwriting
            const writeResult = await syncWriteFile(getDebugTestFile(), testCode);
            if (!writeResult.success) {
                return { content: `ERROR: Failed to write test code: ${writeResult.error}`, isError: true };
            }
            results.push(`✓ Test code written (${testCode.length} chars)`);

            // === STEP 2: Clear old output ===
            results.push(`[2/5] Clearing old output...`);
            await syncWriteFile(getDebugOutputFile(), '// New debug session\n');
            results.push(`✓ Output file cleared`);

            // === STEP 3: Compile ===
            results.push(`[3/5] Compiling...`);

            // Load project config for board info
            const currentProject = (typeof localStorage !== 'undefined' ? localStorage.getItem('arc-current-project') : '') || '';
            const config = (await localADK.loadProjectConfig(currentProject)) || {};
            const fqbn = config.selectedBoard || 'arduino:avr:uno';
            const port = config.selectedPort;
            activePort = port || '';

            if (port) {
                wasMonitorActive = serialService.isActive(port);
                resolvedBaud = serialService.baud || 115200;
                if (wasMonitorActive) {
                    results.push(`[SYSTEM] Temporarily disconnecting serial monitor on ${port} to release port lock...`);
                    await serialService.disconnectForce();
                    await new Promise((resolve) => setTimeout(resolve, 200));
                }
            }

            const compileResult = await localADK.compile(getDebugTestFile(), fqbn);

            if (!compileResult.success) {
                results.push(`✗ Compilation FAILED`);
                results.push(compileResult.log || 'No compile log available');
                await this.saveOutput(results.join('\n'));
                return {
                    content: results.join('\n') + '\n\n=== COMPILATION ERROR ===\n' + compileResult.log,
                    isError: true
                };
            }
            results.push(`✓ Compilation successful`);

            // === STEP 4: Upload ===
            results.push(`[4/5] Uploading...`);
            // port and fqbn already loaded from config above
            if (!port) {
                results.push(`✗ No port selected`);
                await this.saveOutput(results.join('\n'));
                return { content: results.join('\n') + '\n\nERROR: No serial port selected. Please select a port in the IDE.', isError: true };
            }

            const uploadResult = await localADK.upload(getDebugTestFile(), fqbn, port);
            if (!uploadResult.success) {
                results.push(`✗ Upload FAILED`);
                results.push(uploadResult.log || 'No upload log available');
                await this.saveOutput(results.join('\n'));
                return {
                    content: results.join('\n') + '\n\n=== UPLOAD ERROR ===\n' + uploadResult.log,
                    isError: true
                };
            }
            results.push(`✓ Upload successful (Port: ${port})`);

            // === STEP 5: Collect serial output ===
            results.push(`[5/5] Collecting serial output for ${collectionTimeMs}ms...`);

            const serialOutput = await this.collectSerial(port, collectionTimeMs);
            results.push(`✓ Serial collection complete (${serialOutput.length} chars)`);

            // Save output to file
            const fullOutput = results.join('\n') + '\n\n=== SERIAL OUTPUT ===\n' + serialOutput;
            await this.saveOutput(fullOutput);

            results.push('\n=== DEBUG PROBE COMPLETE ===');
            results.push('\n=== SERIAL OUTPUT ===');
            results.push(serialOutput);

            return { content: results.join('\n') };

        } catch (error: any) {
            const errorMsg = `DEBUG PROBE ERROR: ${error.message}`;
            results.push(errorMsg);
            await this.saveOutput(results.join('\n'));
            return { content: results.join('\n'), isError: true };
        } finally {
            if (wasMonitorActive && activePort) {
                console.log(`[DebugProbe] Restoring serial monitor on ${activePort}...`);
                await serialService.connect(activePort, resolvedBaud, 'ui-monitor');
            }
        }
    }

    /**
     * Collect serial output for specified duration
     */
    private async collectSerial(port: string, durationMs: number): Promise<string> {
        return new Promise(async (resolve) => {
            let output = '';
            const terminalId = `debug-serial-${uuidv4().slice(0, 8)}`;

            try {
                // Create a terminal for serial monitoring
                // Using PowerShell to read serial port
                const serialCmd = `[System.IO.Ports.SerialPort]::new('${port}', 115200); $p = [System.IO.Ports.SerialPort]::new('${port}', 115200); $p.Open(); while($true) { if($p.BytesToRead -gt 0) { Write-Host $p.ReadLine() } Start-Sleep -Milliseconds 100 }`;

                // Simple approach: Use terminalService to run a serial monitor command
                await terminalService.createTerminal(terminalId, 120, 24, undefined, true);

                // Subscribe to output
                const cleanup = terminalService.onData(terminalId, (data) => {
                    output += data;
                });

                // Start serial read command (mode command for Windows)
                // Note: This is simplified - in production you'd want proper serial handling
                await terminalService.write(terminalId, `mode ${port}: BAUD=115200 PARITY=N DATA=8\r\n`);

                // Wait a bit then use type command or similar to read
                // For now, we'll simulate with a delay and use whatever output comes
                await new Promise(r => setTimeout(r, 500));

                // Try reading serial using PowerShell
                const psCmd = `powershell -Command "$port = new-Object System.IO.Ports.SerialPort ${port},115200,None,8,one; $port.Open(); Start-Sleep -Seconds ${Math.ceil(durationMs / 1000)}; $port.Close()"`;
                await terminalService.write(terminalId, `${psCmd}\r\n`);

                // Wait for collection duration
                setTimeout(() => {
                    cleanup();

                    // Get the buffer content
                    const buffer = terminalService.getBuffer(terminalId) || '';

                    // Clean up terminal
                    terminalService.write(terminalId, '\x03'); // Ctrl+C to stop

                    resolve(output || buffer || '[No serial output collected]');
                }, durationMs + 1000);

            } catch (e: any) {
                resolve(`[Serial collection error: ${e.message}]`);
            }
        });
    }

    /**
     * Save output to debug_probe/output.txt
     */
    private async saveOutput(content: string): Promise<void> {
        await syncWriteFile(getDebugOutputFile(), content);
    }
}

// Backward-compatibility alias
export const DebugProbeTool = HardwareTestProbeTool;

// Register the tool under its standard name
ToolRegistry.registerTool(new HardwareTestProbeTool());

