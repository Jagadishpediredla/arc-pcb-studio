import React from 'react';
import { ChatAttachment } from '../../types/core';
import { X, FileText, Image as ImageIcon, Code } from 'lucide-react';
import { resolveLocalSrc } from './InputToken';

interface AttachmentChipProps {
  attachment: ChatAttachment;
  onRemove?: (id: string) => void;
}

export const AttachmentChip: React.FC<AttachmentChipProps> = ({ attachment, onRemove }) => {
  const isImage = attachment.type === 'image';

  const getIcon = () => {
    switch (attachment.type) {
      case 'image': return <ImageIcon size={13} className="text-sky-400" />;
      case 'file': return <FileText size={13} className="text-zinc-400" />;
      case 'code': return <Code size={13} className="text-indigo-400" />;
      default: return <FileText size={13} className="text-zinc-400" />;
    }
  };

  const handleChipClick = (e: React.MouseEvent) => {
    if (isImage) {
      e.stopPropagation();
      const rawSrc = attachment.path || attachment.content || attachment.name || '';
      const src = resolveLocalSrc(rawSrc);
      window.dispatchEvent(new CustomEvent('app-open-image-preview', {
        detail: { src, label: attachment.name }
      }));
    }
  };

  return (
    <div 
      className={`attachment-chip inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-elevated text-text-primary text-[12px] font-sans font-medium select-none transition-all duration-150 border-0 shadow-sm max-w-[220px] ${
        isImage ? 'cursor-pointer hover:bg-elevated-hover' : 'cursor-default'
      }`}
      onClick={handleChipClick}
      title={isImage ? `${attachment.name} (Click to preview)` : attachment.name}
    >
      <span className="shrink-0 flex items-center justify-center">{getIcon()}</span>
      <span className="overflow-hidden text-ellipsis whitespace-nowrap">
        {attachment.name}
      </span>
      {onRemove && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onRemove(attachment.id);
          }}
          className="flex items-center justify-center p-0.5 rounded-md border-0 bg-transparent text-icon-secondary hover:text-text-primary hover:bg-bg-hover cursor-pointer ml-0.5 transition-colors"
          title="Remove attachment"
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
};
