export type { SlashItemDef } from '@arc-ide-direct/components/Chat/input/SlashMenuPopup';

import React, { useEffect } from 'react';

interface DisabledSlashProps {
  showSlashMenu?: boolean;
  setShowSlashMenu?: (val: boolean) => void;
  [key: string]: unknown;
}

interface DisabledAtProps {
  showAtMenu?: boolean;
  setShowAtMenu?: (val: boolean) => void;
  [key: string]: unknown;
}

export const SlashMenuPopup: React.FC<DisabledSlashProps> = ({
  showSlashMenu,
  setShowSlashMenu,
}) => {
  useEffect(() => {
    if (showSlashMenu && setShowSlashMenu) {
      setShowSlashMenu(false);
    }
  }, [showSlashMenu, setShowSlashMenu]);
  return null;
};

export const AtMenuPopup: React.FC<DisabledAtProps> = ({
  showAtMenu,
  setShowAtMenu,
}) => {
  useEffect(() => {
    if (showAtMenu && setShowAtMenu) {
      setShowAtMenu(false);
    }
  }, [showAtMenu, setShowAtMenu]);
  return null;
};
