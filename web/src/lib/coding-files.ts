import { SOURCE_LABELS } from './source-labels';
import type { SessionTurn } from './types';

export type CodingKind = 'attachment' | 'output';
export type PrivateFile = { id: string; name: string; kind: CodingKind; size: number; createdAt: string };
export type FileArchive = {
  list(id: string): Promise<PrivateFile[]>;
  upload(id: string, file: File, kind: CodingKind): Promise<PrivateFile>;
  download(id: string, file: PrivateFile): Promise<void>;
  remove(id: string, file: PrivateFile): Promise<void>;
};
export const codingKinds = { attachment: 'Attachments', output: 'Generated files' } as const;
export type FilePolicy = Record<CodingKind, boolean> & { maxMiB: number };
export const codingSources = Object.keys(SOURCE_LABELS).filter((id) => !/-(web|export|bundle)$/.test(id));
export const limits = [1, 5, 10, 25] as const;

function key(user: string, agent: string) {
  return ['memoar.coding-files.v1', encodeURIComponent(user), agent].join(':');
}

export function policyFor(user: string, agent: string): FilePolicy {
  const off = { attachment: false, output: false, maxMiB: 5 };
  if (!user || !codingSources.includes(agent)) return off;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key(user, agent)) ?? '{}');
    if (!raw || typeof raw !== 'object') return off;
    const value = raw as Record<string, unknown>;
    return {
      attachment: value.attachment === true,
      output: value.output === true,
      maxMiB: limits.find((limit) => limit === value.maxMiB) ?? off.maxMiB,
    };
  } catch {
    return off;
  }
}

export function savePolicy(user: string, agent: string, policy: FilePolicy): boolean {
  if (!user || !codingSources.includes(agent)) return false;
  try {
    localStorage.setItem(key(user, agent), JSON.stringify(policy));
    return true;
  } catch {
    return false;
  }
}

export function fileIssue(file: Pick<File, 'name' | 'size'>, maxMiB: number): string | null {
  if (!file.name.trim() || file.name.length > 200 || /[\\/\u0000-\u001f\u007f]/u.test(file.name)
    || /^(?:\.|id_(rsa|dsa|ecdsa|ed25519)|credentials\.json$)|\.(?:key|pem|p12|pfx|keychain(?:-db)?)$/iu.test(file.name)) {
    return 'Private or unsupported filename';
  }
  if (file.size === 0) return 'Empty file';
  if (file.size > maxMiB * 1024 * 1024) return 'Over the ' + maxMiB + ' MiB limit';
  return null;
}

// Suggestions only. A transcript must never initiate a file read.
export function candidateNames(turns: SessionTurn[], kind: CodingKind): string[] {
  const names = new Set<string>();
  const failed = new Set(turns.flatMap((turn) => turn.blocks.flatMap((block) =>
    block.kind === 'tool_result' && block.status === 'error' ? [block.callId] : [])));
  function add(value: unknown) {
    if (typeof value !== 'string') return;
    const name = value.split(/[\\/]/).pop();
    if (name && !fileIssue({ name, size: 1 }, 1)) names.add(name);
  }
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'artifact' && !block.archived && (turn.role === 'user' ? 'attachment' : 'output') === kind) add(block.name);
      if (kind !== 'output' || block.kind !== 'tool_call' || failed.has(block.callId)) continue;
      const args = block.data.input ?? block.data.arguments ?? block.data;
      if (/^(?:write|write_file|create_file|write_to_file)$/i.test(block.name) && args && typeof args === 'object') {
        const input = args as Record<string, unknown>;
        add(input.file_path ?? input.path ?? input.filePath ?? input.TargetFile);
      }
      if (block.name === 'apply_patch') {
        const patch = typeof args === 'string' ? args : block.data.patch;
        if (typeof patch === 'string') for (const match of patch.matchAll(/^\*\*\* Add File: (.+)$/gm)) add(match[1]);
      }
    }
  }
  return [...names];
}
