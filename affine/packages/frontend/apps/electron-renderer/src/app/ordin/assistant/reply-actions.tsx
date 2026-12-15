import { neutralizeSystemMessage } from '@affine/electron/ordin-research';
import { CopyIcon, DoneIcon } from '@blocksuite/icons/rc';
import { useEffect, useState } from 'react';

import type { Message } from '../workspace-state';

// Westlaw and Lexis+ results come from counsel's signed-in subscription, not
// from public sources; their notice names the signed-in provider session.
export function subscriptionSource(message: Pick<Message, 'researchNotice'>) {
  const notice = neutralizeSystemMessage(message.researchNotice ?? '');
  if (notice.includes('signed-in Next portal')) return 'Next portal';
  if (notice.includes('signed-in Plus portal')) return 'Plus portal';
  return undefined;
}

// Provenance label shown above a reply. Routine model answers need no repetitive
// badge; retain concise local/public-source provenance when it adds context.
export function ReplyOrigin({ message }: { message: Message }) {
  const origin = message.agentResearch
    ? {
        tone: 'accent',
        text: message.model ? 'Research summary' : 'Research results',
      }
    : message.researchNotice
      ? {
          tone: 'accent',
          text: subscriptionSource(message) ?? 'Public sources',
        }
      : !message.model && message.sourceCoverage
        ? {
            tone: undefined,
            text: message.sources?.length
              ? 'Found in the case files'
              : 'Case file search',
          }
        : undefined;
  if (!origin) return null;
  return (
    <div className="ordin-reply-origin">
      <span className="o-pill" data-tone={origin.tone}>
        {origin.text}
      </span>
    </div>
  );
}

export function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  if (!navigator.clipboard?.writeText) return null;
  return (
    <button
      type="button"
      className="ordin-reply-action-button"
      aria-label={copied ? 'Reply copied' : 'Copy reply'}
      onClick={() => {
        navigator.clipboard
          .writeText(text)
          .then(() => setCopied(true))
          .catch(() => {});
      }}
    >
      {copied ? (
        <DoneIcon aria-hidden="true" />
      ) : (
        <CopyIcon aria-hidden="true" />
      )}
      <span aria-hidden="true">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}
