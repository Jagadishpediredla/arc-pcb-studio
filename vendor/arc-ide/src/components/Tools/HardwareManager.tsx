import React, { useState, useCallback } from 'react';
import { BuildResult } from '../../types';
import { FirmwareFlasherModal } from '../Modals/FirmwareFlasherModal';
import { PinMapModal } from '../Modals/PinMapModal';
import { formatBoardName } from '../../utils/formatBoardName';

const LibraryManager = React.lazy(() => import('./LibraryManager').then((m) => ({ default: m.LibraryManager })));
const BoardPackageManager = React.lazy(() => import('./BoardPackageManager').then((m) => ({ default: m.BoardPackageManager })));
const BoardInfo = React.lazy(() => import('./BoardInfo').then((m) => ({ default: m.BoardInfo })));

interface HardwareManagerProps {
    onOpenSnapshot?: (sketch: string, board: string) => void;
    selectedBoard?: string;
    selectedBoardFQBN?: string;
    buildHistory?: BuildResult[];
    onSelectBoard?: (board: string) => void;
    cachedLibraries?: any[];
    cachedBoards?: any[];
    cachedInstalledLibraries?: any[];
    isHardwareDataLoading?: boolean;
}

type HardwareView = 'libraries' | 'boards' | 'board-info';

export const HardwareManager: React.FC<HardwareManagerProps> = React.memo(({
    selectedBoard,
    selectedBoardFQBN,
    cachedLibraries = [],
    cachedBoards = [],
    cachedInstalledLibraries = [],
}) => {
    const [activeView, setActiveView] = useState<HardwareView>('libraries');
    const [showFlasher, setShowFlasher] = useState(false);
    const [showPinMap, setShowPinMap] = useState(false);
    const [libSearch, setLibSearch] = useState('');
    const [boardSearch, setBoardSearch] = useState('');

    const boardName = formatBoardName(selectedBoard) || 'No Board Selected';
    const shortBoardName = boardName.split(' ').slice(0, 2).join(' ');

    const handleTabSwitch = useCallback((newView: HardwareView) => {
        setActiveView((prev) => (prev === newView ? prev : newView));
    }, []);

    const NavItem = ({
        id,
        icon,
        label,
        description,
    }: {
        id: HardwareView;
        icon: string;
        label: string;
        description?: string;
    }) => (
        <button
            type="button"
            onMouseDown={(e) => {
                e.preventDefault();
                handleTabSwitch(id);
            }}
            className={`w-full text-left px-3 py-2 rounded-xl flex items-center gap-2.5 transition-all duration-200 group relative cursor-pointer border-0 ${
                activeView === id
                    ? 'bg-elevated-hover text-primary shadow-sm'
                    : 'bg-transparent text-text-secondary hover:bg-card hover:text-text-primary'
            }`}
        >
            <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                    activeView === id
                        ? 'bg-primary/20 text-primary'
                        : 'bg-white/5 text-text-tertiary group-hover:bg-white/10 group-hover:text-text-secondary'
                }`}
            >
                <span className="material-symbols-outlined text-lg">{icon}</span>
            </div>
            <div className="flex-1 min-w-0">
                <div className="font-medium text-xs leading-none">{label}</div>
                {description && <div className="text-[10px] text-text-tertiary mt-1 truncate">{description}</div>}
            </div>
        </button>
    );

    return (
        <div className="flex flex-1 overflow-hidden h-full bg-app font-display relative">
            {/* Classic Clean Left Navigation & Tools Sidebar */}
            <aside className="w-60 flex flex-col bg-transparent shrink-0 border-r border-white/[0.04] select-none">
                {/* Header */}
                <div className="p-4 pb-2">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center text-text-tertiary shrink-0">
                            <span className="material-symbols-outlined text-lg">memory</span>
                        </div>
                        <div className="flex-1 min-w-0">
                            <h2 className="font-semibold text-sm text-text-primary leading-tight">Hardware</h2>
                            <p className="text-[11px] text-text-tertiary leading-tight mt-0.5">Platform Management</p>
                        </div>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar p-3 flex flex-col gap-5">
                    {/* Resources Group */}
                    <div className="space-y-1">
                        <div className="px-3 text-[10px] font-semibold text-text-tertiary uppercase tracking-wider mb-1.5">
                            Resources
                        </div>
                        <NavItem id="libraries" icon="inventory_2" label="Libraries" />
                        <NavItem id="boards" icon="developer_board" label="Boards" />
                    </div>

                    {/* Diagnostics Group */}
                    <div className="space-y-1">
                        <div className="px-3 text-[10px] font-semibold text-text-tertiary uppercase tracking-wider mb-1.5">
                            Diagnostics
                        </div>
                        <NavItem id="board-info" icon="info" label="Board Info" />
                    </div>

                    {/* Quick Tools Widget */}
                    <div className="mt-auto pt-2">
                        <div className="px-3 text-[10px] font-semibold text-text-tertiary uppercase tracking-wider mb-2">
                            Quick Tools
                        </div>
                        <div className="p-3 rounded-xl bg-card shadow-md shadow-black/30 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-text-primary">Pin Mapper</span>
                                <span className="text-[10px] font-sans text-text-tertiary truncate" title={boardName}>
                                    {shortBoardName}
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowPinMap(true)}
                                className="w-full py-1.5 text-xs font-medium text-primary hover:text-white bg-elevated hover:bg-primary rounded-lg transition-colors shadow-sm cursor-pointer border-0"
                            >
                                Open Full Map
                            </button>
                        </div>
                    </div>
                </div>

                {/* Footer / Direct Flash */}
                <div className="p-3">
                    <button
                        type="button"
                        onClick={() => setShowFlasher(true)}
                        className="w-full py-2.5 rounded-xl bg-card hover:bg-elevated-hover shadow-md shadow-black/30 text-xs text-text-secondary hover:text-text-primary transition-colors flex items-center justify-center gap-2 group cursor-pointer border-0"
                    >
                        <span className="material-symbols-outlined text-base group-hover:text-yellow-400 transition-colors">
                            flash_on
                        </span>
                        <span className="font-medium">Direct Firmware Flash</span>
                    </button>
                </div>
            </aside>

            {/* Main Content Area */}
            <div className="flex-1 flex flex-col overflow-hidden bg-transparent relative min-w-0">
                <React.Suspense
                    fallback={
                        <div className="flex items-center justify-center h-full text-text-tertiary">
                            <span className="material-symbols-outlined animate-spin text-3xl">sync</span>
                        </div>
                    }
                >
                    {activeView === 'libraries' && (
                        <div className="h-full">
                            <LibraryManager
                                searchQuery={libSearch}
                                onSearchChange={setLibSearch}
                                initialData={cachedLibraries}
                                initialInstalledLibraries={cachedInstalledLibraries}
                            />
                        </div>
                    )}
                    {activeView === 'boards' && (
                        <div className="h-full">
                            <BoardPackageManager
                                searchQuery={boardSearch}
                                onSearchChange={setBoardSearch}
                                initialData={cachedBoards}
                            />
                        </div>
                    )}
                    {activeView === 'board-info' && (
                        <div className="h-full">
                            <BoardInfo
                                boardName={boardName}
                                boardFQBN={selectedBoardFQBN}
                                onOpenPinMap={() => setShowPinMap(true)}
                                onSelectBoardsTab={() => setActiveView('boards')}
                            />
                        </div>
                    )}
                </React.Suspense>
            </div>

            <FirmwareFlasherModal isOpen={showFlasher} onClose={() => setShowFlasher(false)} />
            <PinMapModal
                isOpen={showPinMap}
                onClose={() => setShowPinMap(false)}
                boardName={selectedBoard || 'Unknown'}
                boardFQBN={selectedBoardFQBN}
            />
        </div>
    );
});
