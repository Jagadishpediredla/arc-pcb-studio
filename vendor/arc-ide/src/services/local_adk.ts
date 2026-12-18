/**
 * Tauri IPC Backend - Native Rust Communication
 * Modularized Architecture - Delegated into focused domain modules under ./adk_modules/
 */

import { 
    BuildResult, BuildArtifact, Commit, FirmwareItem, LocalPort, MCPTool, 
    CLIBoardDetails, CLIProgrammer, CLIBoard, CLILibrary, BoardPackage,
    StructuredBoardDetails, RealPinMap, DataSessionStats,
    RhaiAnalysisResult, DataLiveSample, DataLiveSnapshot, DataSessionFileInfo,
    DataSessionMeta
} from '../types';

export type { 
    BuildResult, BuildArtifact, Commit, FirmwareItem, LocalPort, MCPTool,
    CLILibrary, BoardPackage, CLIBoard, CLIProgrammer, CLIBoardDetails,
    StructuredBoardDetails, RealPinMap, DataSessionStats, RhaiAnalysisResult,
    DataLiveSample, DataLiveSnapshot, DataSessionFileInfo, DataSessionMeta
};

export interface ExampleNode {
    name: string;
    path: string;
    type: 'category' | 'library' | 'example';
    children: ExampleNode[];
}

export { 
    POPULAR_DEFAULT_LIBRARIES,
    invalidateBoardListCache 
} from './adk_modules/adkCommon';

import { adkFsConfig } from './adk_modules/adkFsConfig';
import { adkHardware } from './adk_modules/adkHardware';
import { adkPackages } from './adk_modules/adkPackages';
import { adkToolsVcs } from './adk_modules/adkToolsVcs';

export const localADK = {
    ...adkFsConfig,
    ...adkHardware,
    ...adkPackages,
    ...adkToolsVcs
};

export default localADK;
