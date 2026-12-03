/**
 * Agent Logger Service - ADK Observability
 * 
 * Logs all tool usage, agent actions, and session events
 * for debugging and monitoring purposes.
 */

type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG' | 'TOOL';

interface LogEntry {
    timestamp: string;
    level: LogLevel;
    category: string;
    message: string;
    data?: any;
}

class AgentLogger {
    private logs: LogEntry[] = [];
    private maxLogs = 1000;
    private subscribers: ((entry: LogEntry) => void)[] = [];

    /**
     * Log a message with optional data
     */
    log(level: LogLevel, category: string, message: string, data?: any) {
        const entry: LogEntry = {
            timestamp: new Date().toISOString(),
            level,
            category,
            message,
            data
        };

        // Store in memory
        this.logs.push(entry);
        if (this.logs.length > this.maxLogs) {
            this.logs = this.logs.slice(-this.maxLogs);
        }

        // Console output with color coding
        const colors = {
            INFO: '\x1b[36m',    // Cyan
            WARN: '\x1b[33m',    // Yellow
            ERROR: '\x1b[31m',   // Red
            DEBUG: '\x1b[90m',   // Gray
            TOOL: '\x1b[35m'     // Magenta
        };
        const reset = '\x1b[0m';

        console.log(
            `${colors[level]}[${entry.timestamp.slice(11, 19)}] [${level}] [${category}]${reset} ${message}`,
            data ? data : ''
        );

        // Notify subscribers
        this.subscribers.forEach(fn => fn(entry));

        // Also store in localStorage for persistence
        try {
            const stored = localStorage.getItem('arc-agent-logs') || '[]';
            const parsed = JSON.parse(stored);
            parsed.push(entry);
            // Keep only last 500 in localStorage
            if (parsed.length > 500) {
                parsed.splice(0, parsed.length - 500);
            }
            localStorage.setItem('arc-agent-logs', JSON.stringify(parsed));
        } catch (e) {
            // Silent fail for localStorage
        }
    }

    // Convenience methods
    info(category: string, message: string, data?: any) {
        this.log('INFO', category, message, data);
    }

    warn(category: string, message: string, data?: any) {
        this.log('WARN', category, message, data);
    }

    error(category: string, message: string, data?: any) {
        this.log('ERROR', category, message, data);
    }

    debug(category: string, message: string, data?: any) {
        this.log('DEBUG', category, message, data);
    }

    tool(toolName: string, status: 'start' | 'success' | 'error', args?: any, result?: any) {
        this.log('TOOL', 'ToolExecution', `${toolName} → ${status}`, {
            tool: toolName,
            status,
            args,
            result: result ? (typeof result === 'string' ? result.slice(0, 200) : result) : undefined
        });
    }

    /**
     * Subscribe to log events
     */
    subscribe(callback: (entry: LogEntry) => void) {
        this.subscribers.push(callback);
        return () => {
            this.subscribers = this.subscribers.filter(fn => fn !== callback);
        };
    }

    /**
     * Get all logs
     */
    getLogs(): LogEntry[] {
        return [...this.logs];
    }

    /**
     * Get logs from localStorage (persisted)
     */
    getPersistedLogs(): LogEntry[] {
        try {
            const stored = localStorage.getItem('arc-agent-logs');
            return stored ? JSON.parse(stored) : [];
        } catch {
            return [];
        }
    }

    /**
     * Clear all logs
     */
    clear() {
        this.logs = [];
        localStorage.removeItem('arc-agent-logs');
    }

    /**
     * Export logs as JSON string
     */
    export(): string {
        return JSON.stringify(this.logs, null, 2);
    }
}

// Singleton instance
export const agentLogger = new AgentLogger();

// Convenience exports
export const logTool = agentLogger.tool.bind(agentLogger);
export const logInfo = agentLogger.info.bind(agentLogger);
export const logWarn = agentLogger.warn.bind(agentLogger);
export const logError = agentLogger.error.bind(agentLogger);
export const logDebug = agentLogger.debug.bind(agentLogger);
