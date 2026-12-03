/**
 * Specialist Agents Barrel Export
 * 
 * Only the 3 active Specialist Sub-Agents exist in Arc IDE:
 * - PicoAgent (Echo / ECAD & Firmware Specialist)
 * - OfficeAgent (Arc Office Specialist)
 * - ShoppeeAgent (Shop / Arc Electronics Specialist)
 * 
 * Hardware Debug (arc-debug) and Knowledge (knowledge) are MCP servers and skills, NOT sub-agents.
 */
export * from './BaseSpecialistAgent';
export * from './ShoppeeAgent';
export * from './PicoAgent';
export * from './OfficeAgent';
export * from './prompts';
export { HARDWARE_DEBUG_TOOLS, KNOWLEDGE_TOOLS, SPECIALIST_TOOL_CATALOG } from './specialistToolCatalog';
