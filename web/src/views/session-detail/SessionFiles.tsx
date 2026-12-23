import { memo, useState } from 'react';
import { Paperclip } from 'lucide-react';
import { Button } from '../../components/ui';
import type { ContentBlock, SessionTurn } from '../../lib/types';

type FileBlock = Extract<ContentBlock, { kind: 'artifact' }>;

// An extract may have been masked or converted from a document. Save it as
// plain text, never with a potentially executable extension from the source.
function downloadText(name: string, text: string) {
  const clean = name.replace(/[^\p{L}\p{N}_. -]/gu, '_').replace(/^\.+/u, '').trim().slice(0, 120);
  const a = document.createElement('a');
  a.download = (clean || 'attachment') + '.extracted.txt';
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function SessionFile({ block }: { block: FileBlock }) {
  const [preview, setPreview] = useState(false);
  const text = block.text;
  return (
    <div className="artifact-block">
      <div className="file-line">
        <Paperclip size={15} aria-hidden="true" />
        <strong>{block.name}</strong>
        <span className="meta">
          {block.mediaType}{block.bytes !== undefined ? ` · ${block.bytes.toLocaleString('en')} bytes` : ''}
        </span>
      </div>
      {text ? (
        <>
          <div className="file-line">
            <Button size="sm" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? 'Hide text' : 'Preview text'}</Button>
            <Button size="sm" onClick={() => downloadText(block.name, text)}>Download extracted text</Button>
          </div>
          {preview ? <pre className="file-preview">{text}</pre> : null}
        </>
      ) : <span className="meta">Only the file reference was archived.</span>}
      {block.originalChat ? <a href={block.originalChat} target="_blank" rel="noreferrer noopener">Open original chat</a> : null}
    </div>
  );
}

// Only index files the reader has loaded. Never fetch a large transcript
// just because the user opened the first page.
export const SessionFiles = memo(function SessionFiles({ turns, more }: { turns: SessionTurn[]; more: boolean }) {
  const files = turns.flatMap((turn) => turn.blocks.filter((block): block is FileBlock => block.kind === 'artifact'));
  if (!files.length) return null;
  const available = files.filter((file) => file.text).length;
  return (
    <details className="session-files">
      <summary>Files ({files.length}) <span className="meta">{available ? `Text available for ${available}` : 'References only'}{more ? ' · Loaded messages only' : ''}</span></summary>
      {files.map((file) => <SessionFile key={file.id} block={file} />)}
    </details>
  );
});