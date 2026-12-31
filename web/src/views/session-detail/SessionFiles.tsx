import { memo, useState } from 'react';
import { Paperclip } from 'lucide-react';
import { Button } from '../../components/ui';
import { memoarApi, MemoarApiError } from '../../lib/api';
import type { ContentBlock, SessionTurn } from '../../lib/types';

type FileBlock = Extract<ContentBlock, { kind: 'artifact' }>;

/** A name from somewhere else, made safe to save under. */
function safeName(name: string, fallback: string): string {
  return name.replace(/[^\p{L}\p{N}_. -]/gu, '_').replace(/^\.+/u, '').trim().slice(0, 120) || fallback;
}

export const fileNavigation = {
  assign(url: string) { window.location.assign(url); },
};

function saveBlob(fileName: string, blob: Blob) {
  const a = document.createElement('a');
  a.download = fileName;
  a.href = URL.createObjectURL(blob);
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// An extract may have been masked or converted from a document. Save it as
// plain text, never with a potentially executable extension from the source.
function downloadText(name: string, text: string) {
  saveBlob(safeName(name, 'attachment') + '.extracted.txt', new Blob([text], { type: 'text/plain;charset=utf-8' }));
}

/**
 * The file itself, when the archive holds it, or a plain statement that it
 * does not. Nothing is ever shown in place of a file the archive never got.
 */
function ArchivedFile({ block }: { block: FileBlock }) {
  const [failure, setFailure] = useState<string | null>(null);
  const path = block.download;
  if (!path) return block.archived === false ? <span className="meta">Not archived</span> : null;
  const download = async () => {
    setFailure(null);
    try {
      // A navigation, not a fetch: the signed URL names the file and its type.
      fileNavigation.assign(await memoarApi.attachmentUrl(path));
    } catch (error) {
      setFailure(error instanceof MemoarApiError && error.status === 404 ? 'Not archived' : 'Download failed');
    }
  };
  return (
    <div className="file-line">
      <a href={`${memoarApi.endpoint}${path}`} onClick={(event) => { event.preventDefault(); void download(); }}>Download file</a>
      {failure ? <span className="meta" role="alert">{failure}</span> : null}
    </div>
  );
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
      <ArchivedFile block={block} />
      {text ? (
        <>
          <div className="file-line">
            <Button size="sm" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? 'Hide text' : 'Preview text'}</Button>
            <Button size="sm" onClick={() => downloadText(block.name, text)}>Download extracted text</Button>
          </div>
          {preview ? <pre className="file-preview">{text}</pre> : null}
        </>
      ) : block.archived === undefined ? <span className="meta">Only the file reference was archived.</span> : null}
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
  const archived = files.filter((file) => file.archived === true).length;
  const held = [available ? `Text available for ${available}` : '', archived ? `${archived} archived` : ''].filter(Boolean).join(' · ');
  return (
    <details className="session-files">
      <summary>Files ({files.length}) <span className="meta">{held || 'File contents unavailable'}{more ? ' · Loaded messages only' : ''}</span></summary>
      {files.map((file) => <SessionFile key={file.id} block={file} />)}
    </details>
  );
});