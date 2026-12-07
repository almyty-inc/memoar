import { Modal } from '../../components/ui';
import type { MemoryFact } from '../../lib/types';
import { FactReview } from '../memory/FactReview';

/**
 * Save to memory: facts from this session, suggested or written by hand,
 * reviewed before they are kept. A passage selected in the transcript
 * arrives as the first fact's text.
 */
export function SaveToMemoryModal({ open, sessionId, initialText, onClose, onSaved }: {
  open: boolean;
  sessionId: string;
  initialText?: string | undefined;
  onClose: () => void;
  onSaved: (facts: MemoryFact[]) => void;
}) {
  return (
    <Modal open={open} title="Save to memory" description="Keep the facts and decisions from this session that every connected agent should know. They appear on the Memory page under this session's project." onClose={onClose}>
      {open ? <FactReview key={`${sessionId}:${initialText ?? ''}`} sessionId={sessionId} initialText={initialText} onCancel={onClose} onSaved={onSaved} /> : null}
    </Modal>
  );
}
