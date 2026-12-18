/**
 * Central barrel file for all Copilot tool definitions.
 * Importing this file ensures all tools are registered into ToolRegistry.
 */
import './fileTools';
import './projectTools';
import './arduinoTools';
import './runScriptTool';
import './terminalTools';
import './circuitTools';
import './ecadTools';
import './datasheetTools';
import './hardwareDebugTools';
import './knowledgeTools';
import './officeTools';
import './preferenceTools';
import './taskTools';
import './webTools';
import './mcpTools';
import './toolSearchTool';
import './shoppeeTools';
import './uiNavigationTools';
import './editorTools';
import './videoTools';
import './memxTool';
import './voiceTools';
import './dataCoreTools';

export * from '../toolRegistry';
export * from '../toolNames';
