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
          className="z-[100050] rounded-xl shadow-popup border-0 w-40 p-1.5 space-y-0.5 bg-elevated animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 duration-150 select-none outline-none"
        >
          <label className="flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg cursor-pointer text-xs font-medium text-text-secondary group transition-colors">
            <span className="material-symbols-outlined text-primary-bright text-[16px]">image</span>
            <span className="text-xs font-sans group-hover:text-text-primary">Image</span>
            <input
              type="file"
              className="hidden"
              accept="image/*"
              onChange={(e) => {
                setShowAttachMenu(false);
                handleFileUpload(e);
              }}
            />
          </label>
          <label className="flex items-center gap-2.5 px-2.5 py-1.5 hover:bg-bg-hover rounded-lg cursor-pointer text-xs font-medium text-text-secondary group transition-colors">
            <span className="material-symbols-outlined text-accent-emerald text-[16px]">description</span>
            <span className="text-xs font-sans group-hover:text-text-primary">File</span>
            <input
              type="file"
              className="hidden"
              accept=".kicad_sch,.kicad_pcb,.kicad_pro,.kicad_sym,.kicad_mod,.pdf,.csv,.xlsx,.xls,.tsv,.json,.txt,.md,.xml,.yaml,.yml,.step,.stp,.wrl,.gbr,.drl"
              onChange={(e) => {
                setShowAttachMenu(false);
                handleFileUpload(e);
              }}
            />
          </label>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
};

export { ModelSelectorDropdown } from '@arc-ide-direct/components/Chat/input/ModelSelectorMenu';
export type { ModelSelectorDropdownProps } from '@arc-ide-direct/components/Chat/input/ModelSelectorMenu';
