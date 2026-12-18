import React from 'react';

export interface ChatEmptySuggestionsProps {
    specialistAgentId?: string;
    modePillar?: string;
    lockedmodePillar?: string;
    onSend: (text: string) => void;
    onOpenYouTubeModal: () => void;
}

export const ChatEmptySuggestions: React.FC<ChatEmptySuggestionsProps> = React.memo(({
    specialistAgentId,
    modePillar,
    lockedmodePillar,
    onSend,
    onOpenYouTubeModal
}) => {
    return (
        <div className="flex flex-col items-center gap-3 w-full">
            <div className="flex flex-wrap items-center justify-center gap-2.5 max-w-[680px]">
                {specialistAgentId === 'OFFICE' || modePillar === 'OFFICE' || lockedmodePillar === 'OFFICE' ? (
                    <>
                        <button 
                            onClick={() => onSend("Draft an executive summary and technical specification outline for this project.")}
                            className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated active:bg-bg-active text-xs font-medium text-text-primary hover:text-text-primary transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm"
                        >
                            <span className="material-symbols-outlined text-[15px] text-blue-400">description</span>
                            <span>Draft Document</span>
                        </button>
                        <button 
                            onClick={() => onSend("Create a presentation slide deck covering system architecture.")}
                            className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated active:bg-bg-active text-xs font-medium text-text-primary hover:text-text-primary transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm"
                        >
                            <span className="material-symbols-outlined text-[15px] text-amber-400">slideshow</span>
                            <span>Create Slide Deck</span>
                        </button>
                        <button 
                            onClick={() => onSend("Generate a formatted data table spreadsheet with key metrics.")}
                            className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated active:bg-bg-active text-xs font-medium text-text-primary hover:text-text-primary transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm"
                        >
                            <span className="material-symbols-outlined text-[15px] text-emerald-400">table_chart</span>
                            <span>Spreadsheet Analysis</span>
                        </button>
                    </>
                ) : (
                    <>
                        {!lockedmodePillar && (
                            <button 
                                onClick={onOpenYouTubeModal}
                                className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated active:bg-bg-active text-xs font-medium text-text-primary hover:text-text-primary transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm"
                            >
                                <div className="w-5 h-5 rounded-md bg-red-500/15 flex items-center justify-center text-red-400">
                                    <span className="material-symbols-outlined text-[13px]">smart_display</span>
                                </div>
                                <span>Add YouTube Video</span>
                            </button>
                        )}
                        <button 
                            onClick={() => onSend("Find ESP32 development boards and sensors for my project")}
                            className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated active:bg-bg-active text-xs font-medium text-text-primary hover:text-text-primary transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm"
                        >
                            <div className="w-5 h-5 rounded-md bg-emerald-500/15 flex items-center justify-center text-emerald-400">
                                <span className="material-symbols-outlined text-[13px]">shopping_bag</span>
                            </div>
                            <span>Find Components</span>
                        </button>
                        <button 
                            onClick={() => onSend("Scan and control the connected hardware")}
                            className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated active:bg-bg-active text-xs font-medium text-text-primary hover:text-text-primary transition-all flex items-center gap-2 cursor-pointer border-0 shadow-sm"
                        >
                            <div className="w-5 h-5 rounded-md bg-blue-500/15 flex items-center justify-center text-blue-400">
                                <span className="material-symbols-outlined text-[13px]">developer_board</span>
                            </div>
                            <span>Control the Hardware</span>
                        </button>
                    </>
                )}
            </div>
        </div>
    );
});

ChatEmptySuggestions.displayName = 'ChatEmptySuggestions';
