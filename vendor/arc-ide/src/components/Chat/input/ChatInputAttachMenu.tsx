import React, { RefObject } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';

interface AttachMenuPopupProps {
    showAttachMenu: boolean;
    setShowAttachMenu: (val: boolean) => void;
    attachMenuRef: RefObject<HTMLDivElement | null>;
    handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
    isOffice?: boolean;
}

export const AttachMenuPopup: React.FC<AttachMenuPopupProps> = ({
    showAttachMenu,
    setShowAttachMenu,
    attachMenuRef,
    handleFileUpload,
    isOffice = false,
}) => {
    return (
        <PopoverPrimitive.Root open={showAttachMenu} onOpenChange={setShowAttachMenu}>
            <PopoverPrimitive.Anchor asChild>
                <div className="w-0 h-0 pointer-events-none" />
            </PopoverPrimitive.Anchor>
            <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content
                    ref={attachMenuRef as any}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onPointerDownOutside={(e) => e.preventDefault()}
                    side="top"
                    align="start"
                    sideOffset={8}
                    collisionPadding={12}
                    className="z-[100050] rounded-xl shadow-popup border-0 w-44 p-1.5 space-y-0.5 bg-elevated animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 select-none outline-none"
                >
                    <label className="flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg cursor-pointer text-xs font-medium text-text-secondary group transition-colors">
                        <span className="material-symbols-outlined text-primary-bright text-[16px]">image</span>
                        <span className="text-xs font-sans group-hover:text-text-primary">Image</span>
                        <input type="file" className="hidden" accept="image/*" onChange={(e) => { setShowAttachMenu(false); handleFileUpload(e); }} />
                    </label>
                    <label className="flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg cursor-pointer text-xs font-medium text-text-secondary group transition-colors">
                        <span className="material-symbols-outlined text-secondary-accent text-[16px]">videocam</span>
                        <span className="text-xs font-sans group-hover:text-text-primary">Video</span>
                        <input type="file" className="hidden" accept="video/mp4,video/mkv,video/quicktime,video/webm,video/*,.mp4,.mkv,.mov,.avi,.webm" onChange={(e) => { setShowAttachMenu(false); handleFileUpload(e); }} />
                    </label>
                    <label className="flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg cursor-pointer text-xs font-medium text-text-secondary group transition-colors">
                        <span className="material-symbols-outlined text-accent-emerald text-[16px]">description</span>
                        <span className="text-xs font-sans group-hover:text-text-primary">File</span>
                        <input type="file" className="hidden" accept=".txt,.md,.json,.js,.ts,.cpp,.h,.ino,.pdf,.docx,.doc,.csv,.xlsx,.xls,.tsv,.xml,.yaml,.yml,.c,.py" onChange={(e) => { setShowAttachMenu(false); handleFileUpload(e); }} />
                    </label>
                    <button 
                        type="button"
                        onClick={() => { setShowAttachMenu(false); window.dispatchEvent(new CustomEvent('app-start-screenshot-capture')); }}
                        className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg text-xs font-medium text-text-secondary text-left group transition-colors border-0 cursor-pointer bg-transparent"
                    >
                        <span className="material-symbols-outlined text-accent-amber text-[16px]">screenshot_region</span>
                        <span className="text-xs font-sans group-hover:text-text-primary">Screenshot</span>
                    </button>
                    {!isOffice && (
                        <button 
                            type="button"
                            onClick={() => { setShowAttachMenu(false); window.dispatchEvent(new CustomEvent('app-open-youtube-modal')); }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg text-xs font-medium text-text-secondary text-left group transition-colors border-0 cursor-pointer bg-transparent"
                        >
                            <span className="material-symbols-outlined text-accent-rose text-[16px]">play_circle</span>
                            <span className="text-xs font-sans group-hover:text-text-primary">YouTube Video</span>
                        </button>
                    )}
                </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
    );
};

export { ModelSelectorDropdown } from './ModelSelectorMenu';
export type { ModelSelectorDropdownProps } from './ModelSelectorMenu';
