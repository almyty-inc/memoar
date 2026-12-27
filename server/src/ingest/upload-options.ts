import { BadRequestException } from "@nestjs/common";
import { isAttachmentSource } from "./attachment-source.js";
import { decodeSourcePathHeader } from "./source-path.js";

const SHA256 = /^[a-f0-9]{64}$/u;
const DECIMAL = /^(?:0|[1-9][0-9]*)$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const CONTENT_TYPE_MAX = 255;
const FILE_NAME_MAX = 1_024;

/** An append upload: the body is what follows `offset` bytes of `base`. */
export interface AppendUpload {
  base: string;
  offset: number;
}

/** What a `<service>-file` upload says about its file. */
export interface AttachmentFileInfo {
  contentType: string | null;
  fileName: string | null;
}

/** What `PUT /ingest/artifacts/{sha256}` was asked to do beyond storing a whole plain file. */
export interface UploadOptions {
  append?: AppendUpload;
  attachment?: AttachmentFileInfo;
}

export interface UploadInput {
  source: string;
  base: string | undefined;
  offset: string | undefined;
  contentType: string | undefined;
  fileName: string | undefined;
}

function appendUpload(base: string | undefined, offset: string | undefined): AppendUpload | undefined {
  if (base === undefined && offset === undefined) return undefined;
  if (base === undefined || offset === undefined) throw new BadRequestException("base and offset are sent together or not at all");
  if (!SHA256.test(base)) throw new BadRequestException("base must be a 64 character lowercase hex digest");
  const length = DECIMAL.test(offset) ? Number(offset) : Number.NaN;
  if (!Number.isSafeInteger(length)) throw new BadRequestException("offset must be a non-negative integer");
  return { base, offset: length };
}

/** A header that is optional, held to a length and free of control characters once decoded. */
function textHeader(name: string, value: string | undefined, maximum: number, decode: (raw: string) => string): string | null {
  if (value === undefined || value === "") return null;
  const decoded = decode(value);
  if (decoded.length > maximum || CONTROL.test(decoded)) {
    throw new BadRequestException(`${name} must be at most ${maximum} characters and carry no control characters`);
  }
  return decoded;
}

/**
 * Reads the query and headers of an upload.
 *
 * The file headers count only under a `<service>-file` source. The file name
 * is percent-encoded UTF-8 like the source path and decoded the same way.
 */
export function uploadOptions(input: UploadInput): UploadOptions {
  const append = appendUpload(input.base, input.offset);
  const attachment = isAttachmentSource(input.source)
    ? {
      contentType: textHeader("x-memoar-content-type", input.contentType, CONTENT_TYPE_MAX, (raw) => raw.trim()),
      fileName: textHeader("x-memoar-file-name", input.fileName, FILE_NAME_MAX, decodeSourcePathHeader),
    }
    : undefined;
  return { ...(append ? { append } : {}), ...(attachment ? { attachment } : {}) };
}
