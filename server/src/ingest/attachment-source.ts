/**
 * Files a chat service holds beside its conversations.
 *
 * An account sync uploads a conversation under its service's source
 * (`chatgpt-web`) and each file the conversation refers to under the same name
 * with `-file` appended (`chatgpt-web-file`), at a source path that ends in
 * `/files/<the service's file id>`. Those bytes are kept for the session's
 * attachment block and never parsed: they are whatever the person uploaded.
 */

const FILE_SUFFIX = "-file";

/** The source without the version a client may assert after `@`. */
function baseSource(source: string): string {
  const at = source.indexOf("@");
  return at < 0 ? source : source.slice(0, at);
}

/** Whether an upload under this source is an attachment file. */
export function isAttachmentSource(source: string): boolean {
  return baseSource(source).endsWith(FILE_SUFFIX);
}

/** The source a session's files were uploaded under, or null for a source that has none. */
export function attachmentSourceFor(tool: string): string | null {
  const base = baseSource(tool);
  return base && !base.endsWith(FILE_SUFFIX) ? `${base}${FILE_SUFFIX}` : null;
}

/** The suffix of a file's source path that names the service's file id. */
export function attachmentPathSuffix(fileId: string): string {
  return `/files/${fileId}`;
}
