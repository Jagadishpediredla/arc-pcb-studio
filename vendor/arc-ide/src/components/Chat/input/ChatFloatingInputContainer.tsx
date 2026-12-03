import React from 'react';

export interface ChatFloatingInputContainerProps {
    isHeroEmptyState: boolean;
    isScrolledUp: boolean;
    onScrollToBottom: () => void;
    renderChatInputArea: (isHero?: boolean) => React.ReactNode;
    isAnyEmptyState: boolean;
}

export const ChatFloatingInputContainer: React.FC<ChatFloatingInputContainerProps> = React.memo(({
    isHeroEmptyState,
    isScrolledUp,
    onScrollToBottom,
    renderChatInputArea,
    isAnyEmptyState
}) => {
    if (isHeroEmptyState) return null;

    return (
        <div className="absolute bottom-0 left-0 right-0 z-30 pointer-events-none flex flex-col justify-end bg-gradient-to-t from-panel via-panel/90 to-transparent pt-8 pb-3 px-4">
            {/* Scroll to bottom jump button */}
            {isScrolledUp && (
                <div className="flex justify-center pb-2 pointer-events-auto">
                    <button
                        onClick={onScrollToBottom}
                        className="pointer-events-auto flex items-center justify-center w-8 h-8 rounded-full 
                                   bg-elevated border-0 text-text-secondary
                                   hover:text-text-primary hover:bg-elevated-hover transition-colors
                                   shadow-[0_4px_16px_rgba(0,0,0,0.6)] animate-in fade-in zoom-in duration-200 cursor-pointer"
                        aria-label="Scroll to bottom"
                    >
                        <span className="material-symbols-outlined text-[18px]">keyboard_double_arrow_down</span>
                    </button>
                </div>
            )}

            {/* Input Command Center */}
            <div className="w-full max-w-[840px] mx-auto pointer-events-auto text-left" style={{ textAlign: 'left' }}>
                {renderChatInputArea(false)}
            </div>
        </div>
    );
});

ChatFloatingInputContainer.displayName = 'ChatFloatingInputContainer';
