import React from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { MemoryVaultFullPane } from './vault/MemoryVaultFullPane';

// Modular Vault Components & Types
import { MemoryVaultModalProps } from './vault/vaultTypes';
import {
    VaultIcon,
    MemoriesTabIcon,
    SkillsTabIcon,
    McpTabIcon,
} from './vault/VaultIcons';
import { VaultMemoriesTab } from './vault/VaultMemoriesTab';
import { VaultActionsTab } from './vault/VaultActionsTab';
import { VaultMcpTab } from './vault/VaultMcpTab';
import { VaultDataVaultTab } from './vault/VaultDataVaultTab';
import { VaultDeleteModals } from './vault/VaultDeleteModals';
import { useMemoryVaultState } from './vault/useMemoryVaultState';

// Re-exports for consumers
export * from './vault/vaultTypes';
export * from './vault/VaultIcons';

export const MemoryVaultModal: React.FC<MemoryVaultModalProps> = ({ isOpen, onClose }) => {
    const {
        activeTab,
        setActiveTab,
        searchQuery,
        setSearchQuery,
        fullPaneState,
        setFullPaneState,
        hasNewMemory,
        setHasNewMemory,
        hasNewDataVault,
        setHasNewDataVault,
        isHighlighted,
        datasheets,
        setDatasheets,
        isLoadingDatasheets,
        datasheetToDelete,
        setDatasheetToDelete,
        isDeletingDatasheet,
        setIsDeletingDatasheet,
        capsules,
        setCapsules,
        isLoadingCapsules,
        sourceMode,
        setSourceMode,
        selectedFilePath,
        youtubeUrlInput,
        setYoutubeUrlInput,
        isConverting,
        statusMessage,
        capsuleToDelete,
        setCapsuleToDelete,
        isDeletingCapsule,
        setIsDeletingCapsule,
        skillEditForm,
        setSkillEditForm,
        isLoadingSkills,
        mcpServers,
        registeredTools,
        isLoadingMCP,
        isAddingMCP,
        setIsAddingMCP,
        expandedMCPServer,
        setExpandedMCPServer,
        mcpForm,
        setMcpForm,
        ruleEditForm,
        setRuleEditForm,
        handleSelectFile,
        handleStartConversion,
        handleOpenInEditor,
        handleMentionInChat,
        handleMentionSkill,
        handleMentionSystemAction,
        handleMentionRule,
        categoryGroups,
        filteredSkills,
        filteredSystemActions,
        filteredMCPServers,
        filteredRules,
        datasheetCategoryGroups,
        handleUploadToDataVault,
        handleOpenDatasheetInEditor,
        handleMentionDatasheet,
        handleSaveSkill,
        handleDeleteSkill,
        handleAddMCPServer,
        handleRemoveMCPServer,
        handleSaveRule,
        handleDeleteRule,
        loadSkills,
        loadRules,
    } = useMemoryVaultState(isOpen, onClose);

    if (!isOpen) return null;

    return createPortal(
        <AnimatePresence>
            <div
                role="dialog"
                aria-modal="true"
                data-modal="true"
                className="fixed inset-0 z-[999999] flex items-center justify-center p-4 sm:p-6"
            >
                {/* Backdrop */}
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={!isConverting && fullPaneState.mode === 'none' && !isAddingMCP ? onClose : undefined}
                    className="absolute inset-0 bg-black/80 backdrop-blur-md"
                />

                {/* Dialog Container */}
                <motion.div
                    initial={{ opacity: 0, scale: 0.97, y: 10 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.97, y: 10 }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                    className="relative w-[88vw] max-w-6xl h-[85vh] bg-panel text-text-primary rounded-2xl shadow-panel-floating flex flex-col overflow-hidden select-none border-0"
                >
                    {/* Top Fixed Header */}
                    <div className="flex items-center justify-between px-6 py-3 bg-card shrink-0 border-0 h-16">
                        {/* Title & Brand */}
                        <div className="w-56 shrink-0 flex items-center gap-3 h-9">
                            <div className="w-8 h-8 rounded-xl bg-purple-500/15 flex items-center justify-center text-purple-400 shrink-0">
                                <VaultIcon size={18} className="text-purple-400" />
                            </div>
                            <span className="text-sm font-semibold tracking-tight text-text-primary font-sans">
                                Agent Vault
                            </span>
                        </div>

                        {/* Center Tabs */}
                        <div className="flex-1 flex justify-center">
                            <div className="flex items-center gap-1 p-1 bg-panel rounded-[16px] border-0 h-9 shadow-inner">
                                <button
                                    onClick={() => {
                                        setFullPaneState({ mode: 'none' });
                                        setActiveTab('memories');
                                        setHasNewMemory(false);
                                    }}
                                    className={`flex items-center gap-2 px-3 h-7 rounded-l-[12px] rounded-r-[7px] text-xs font-medium transition-all cursor-pointer border-0 relative ${
                                        activeTab === 'memories'
                                            ? 'bg-purple-600 text-white shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary hover:bg-white/[0.04]'
                                    }`}
                                >
                                    <MemoriesTabIcon size={14} className={activeTab === 'memories' ? 'text-text-primary' : 'text-purple-400'} />
                                    <span className="font-sans">MEMX</span>
                                    {hasNewMemory && activeTab !== 'memories' && (
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)] animate-pulse" />
                                    )}
                                    <span className={`text-[10px] font-semibold px-1.5 py-0.2 rounded ${
                                        activeTab === 'memories' ? 'bg-white/20 text-text-primary' : 'bg-white/[0.06] text-text-secondary'
                                    }`}>
                                        {capsules.length}
                                    </span>
                                </button>

                                <button
                                    onClick={() => {
                                        setFullPaneState({ mode: 'none' });
                                        setActiveTab('actions');
                                    }}
                                    className={`flex items-center gap-2 px-3 h-7 rounded-[7px] text-xs font-medium transition-all cursor-pointer border-0 ${
                                        activeTab === 'actions'
                                            ? 'bg-purple-600 text-white shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary hover:bg-white/[0.04]'
                                    }`}
                                >
                                    <SkillsTabIcon size={14} className={activeTab === 'actions' ? 'text-text-primary' : 'text-amber-400'} />
                                    <span className="font-sans">Actions</span>
                                    <span className={`text-[10px] font-semibold px-1.5 py-0.2 rounded ${
                                        activeTab === 'actions' ? 'bg-white/20 text-text-primary' : 'bg-white/[0.06] text-text-secondary'
                                    }`}>
                                        {filteredSystemActions.length + filteredSkills.length + filteredRules.length}
                                    </span>
                                </button>

                                <button
                                    onClick={() => {
                                        setFullPaneState({ mode: 'none' });
                                        setActiveTab('mcp');
                                    }}
                                    className={`flex items-center gap-2 px-3 h-7 rounded-[7px] text-xs font-medium transition-all cursor-pointer border-0 ${
                                        activeTab === 'mcp'
                                            ? 'bg-purple-600 text-white shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary hover:bg-white/[0.04]'
                                    }`}
                                >
                                    <McpTabIcon size={14} className={activeTab === 'mcp' ? 'text-text-primary' : 'text-sky-400'} />
                                    <span className="font-sans">MCP Servers</span>
                                    <span className={`text-[10px] font-semibold px-1.5 py-0.2 rounded ${
                                        activeTab === 'mcp' ? 'bg-white/20 text-text-primary' : 'bg-white/[0.06] text-text-secondary'
                                    }`}>
                                        {Object.keys(mcpServers).length}
                                    </span>
                                </button>

                                <button
                                    onClick={() => {
                                        setFullPaneState({ mode: 'none' });
                                        setActiveTab('data-vault');
                                        setHasNewDataVault(false);
                                    }}
                                    className={`flex items-center gap-2 px-3 h-7 rounded-r-[12px] rounded-l-[7px] text-xs font-medium transition-all cursor-pointer border-0 relative ${
                                        activeTab === 'data-vault'
                                            ? 'bg-purple-600 text-white shadow-sm'
                                            : 'text-text-secondary hover:text-text-primary hover:bg-white/[0.04]'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[15px] text-cyan-400">library_books</span>
                                    <span className="font-sans">Data Vault</span>
                                    {hasNewDataVault && activeTab !== 'data-vault' && (
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)] animate-pulse" />
                                    )}
                                    <span className={`text-[10px] font-semibold px-1.5 py-0.2 rounded ${
                                        activeTab === 'data-vault' ? 'bg-white/20 text-text-primary' : 'bg-white/[0.06] text-text-secondary'
                                    }`}>
                                        {datasheets.length}
                                    </span>
                                </button>
                            </div>
                        </div>

                        {/* Search & Close */}
                        <div className="w-56 shrink-0 flex items-center justify-end gap-2.5 h-9">
                            {fullPaneState.mode === 'none' ? (
                                <div className="relative flex items-center h-9 px-2.5 bg-panel rounded-xl border-0">
                                    <span className="material-symbols-outlined text-text-secondary text-[15px] mr-2">
                                        search
                                    </span>
                                    <input
                                        type="text"
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        placeholder={`Filter ${activeTab === 'memories' ? 'memex' : activeTab === 'data-vault' ? 'data vault' : activeTab}...`}
                                        className="w-36 bg-transparent text-xs text-text-primary placeholder-slate-500 border-0 outline-none font-sans"
                                    />
                                </div>
                            ) : (
                                <div className="w-44" />
                            )}

                            <button
                                onClick={onClose}
                                disabled={isConverting}
                                className="w-9 h-9 flex items-center justify-center hover:bg-bg-hover rounded-xl text-text-secondary hover:text-text-primary transition-colors cursor-pointer border-0 outline-none shrink-0"
                            >
                                <span className="material-symbols-outlined text-[18px]">close</span>
                            </button>
                        </div>
                    </div>

                    {/* MAIN CONTENT AREA */}
                    <div className="flex-1 min-h-0 overflow-hidden flex flex-col p-6 bg-panel">
                        {/* ===================== FULL-PANE VIEW ===================== */}
                        {fullPaneState.mode !== 'none' ? (
                            <MemoryVaultFullPane
                                fullPaneState={fullPaneState}
                                activeTab={activeTab}
                                onBack={() => setFullPaneState({ mode: 'none' })}
                                skillEditForm={skillEditForm}
                                setSkillEditForm={setSkillEditForm}
                                ruleEditForm={ruleEditForm}
                                setRuleEditForm={setRuleEditForm}
                                onSaveSkill={handleSaveSkill}
                                onDeleteSkill={handleDeleteSkill}
                                onSaveRule={handleSaveRule}
                                onDeleteRule={handleDeleteRule}
                                onMentionSkill={handleMentionSkill}
                                onMentionSystemAction={handleMentionSystemAction}
                                onMentionRule={handleMentionRule}
                            />
                        ) : (
                            /* ===================== LIST TABS VIEW ===================== */
                            <>
                                {/* TAB 1: MEMORIES */}
                                {activeTab === 'memories' && (
                                    <VaultMemoriesTab
                                        capsules={capsules}
                                        categoryGroups={categoryGroups}
                                        sourceMode={sourceMode}
                                        setSourceMode={setSourceMode}
                                        isConverting={isConverting}
                                        selectedFilePath={selectedFilePath}
                                        youtubeUrlInput={youtubeUrlInput}
                                        setYoutubeUrlInput={setYoutubeUrlInput}
                                        statusMessage={statusMessage}
                                        isLoadingCapsules={isLoadingCapsules}
                                        handleStartConversion={handleStartConversion}
                                        handleSelectFile={handleSelectFile}
                                        handleMentionInChat={handleMentionInChat}
                                        handleOpenInEditor={handleOpenInEditor}
                                        setCapsuleToDelete={setCapsuleToDelete}
                                        isHighlighted={isHighlighted}
                                    />
                                )}

                                {/* TAB 2: ACTIONS */}
                                {activeTab === 'actions' && (
                                    <VaultActionsTab
                                        filteredSystemActions={filteredSystemActions}
                                        setFullPaneState={setFullPaneState}
                                        handleMentionSystemAction={handleMentionSystemAction}
                                        filteredSkills={filteredSkills}
                                        isLoadingSkills={isLoadingSkills}
                                        setSkillEditForm={setSkillEditForm}
                                        handleMentionSkill={handleMentionSkill}
                                        filteredRules={filteredRules}
                                        setRuleEditForm={setRuleEditForm}
                                        handleMentionRule={handleMentionRule}
                                        loadSkills={loadSkills}
                                        loadRules={loadRules}
                                    />
                                )}

                                {/* TAB 3: MCP SERVERS */}
                                {activeTab === 'mcp' && (
                                    <VaultMcpTab
                                        filteredMCPServers={filteredMCPServers}
                                        registeredTools={registeredTools}
                                        isLoadingMCP={isLoadingMCP}
                                        expandedMCPServer={expandedMCPServer}
                                        setExpandedMCPServer={setExpandedMCPServer}
                                        isAddingMCP={isAddingMCP}
                                        setIsAddingMCP={setIsAddingMCP}
                                        mcpForm={mcpForm}
                                        setMcpForm={setMcpForm}
                                        handleRemoveMCPServer={handleRemoveMCPServer}
                                        handleAddMCPServer={handleAddMCPServer}
                                    />
                                )}

                                {/* TAB 4: DATA VAULT */}
                                {activeTab === 'data-vault' && (
                                    <VaultDataVaultTab
                                        datasheets={datasheets}
                                        isLoadingDatasheets={isLoadingDatasheets}
                                        datasheetCategoryGroups={datasheetCategoryGroups}
                                        searchQuery={searchQuery}
                                        handleUploadToDataVault={handleUploadToDataVault}
                                        handleOpenDatasheetInEditor={handleOpenDatasheetInEditor}
                                        handleMentionDatasheet={handleMentionDatasheet}
                                        setDatasheetToDelete={setDatasheetToDelete}
                                        isHighlighted={isHighlighted}
                                    />
                                )}
                            </>
                        )}
                    </div>
                </motion.div>

                {/* Custom Delete Confirmation Modals */}
                <VaultDeleteModals
                    capsuleToDelete={capsuleToDelete}
                    setCapsuleToDelete={setCapsuleToDelete}
                    isDeletingCapsule={isDeletingCapsule}
                    setIsDeletingCapsule={setIsDeletingCapsule}
                    setCapsules={setCapsules}
                    datasheetToDelete={datasheetToDelete}
                    setDatasheetToDelete={setDatasheetToDelete}
                    isDeletingDatasheet={isDeletingDatasheet}
                    setIsDeletingDatasheet={setIsDeletingDatasheet}
                    setDatasheets={setDatasheets}
                />
            </div>
        </AnimatePresence>,
        document.body
    );
};
