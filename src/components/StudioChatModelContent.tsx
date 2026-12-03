import React from 'react';
import {
  ChatModelContent as OriginalChatModelContent,
  type ChatModelContentProps,
} from '@arc-ide-direct/components/Chat/node/ChatModelContent';
import { SchematicCdnComponentsCard } from './SchematicCdnComponentsCard';

export type { ChatModelContentProps };

export const ChatModelContent: React.FC<ChatModelContentProps> = React.memo((props) => {
  return (
    <>
      <OriginalChatModelContent {...props} />
      <SchematicCdnComponentsCard message={props.message} />
    </>
  );
});

ChatModelContent.displayName = 'StudioChatModelContent';
