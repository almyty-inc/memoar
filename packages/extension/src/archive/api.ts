/**
 * The archive's HTTP API, as `contracts/openapi.yaml` describes it. Only the
 * routes the CLI and the desktop app already use: the device sign-in, machine
 * registration, a capture-scoped API key, machine tokens and ingest.
 */
import { encodeSourcePath } from "./paths.js";

export type Fetcher = typeof fetch;

/** A failed archive call, with the status and the problem code when it sent one. */
export class ArchiveError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
    this.name = "ArchiveError";
  }
}

export type Credential = { kind: "apiKey"; secret: string } | { kind: "bearer"; token: string } | { kind: "none" };

export interface UploadArtifact {
  sha256: string;
  source: string;
  sourcePath: string;
  body: Uint8Array;
  contentType?: string;
  fileName?: string;
}

export interface ManifestArtifact {
  sha256: string;
  size: number;
  source: string;
  sourcePath: string;
  modifiedAt: string;
}

export interface Receipt {
  batchId: string;
  accepted: number;
  duplicate: number;
}

async function problem(response: Response): Promise<ArchiveError> {
  let code: string | null = null;
  let detail = `the archive answered HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { code?: unknown; detail?: unknown; title?: unknown };
    if (typeof body.code === "string") code = body.code;
    if (typeof body.detail === "string") detail = body.detail;
    else if (typeof body.title === "string") detail = body.title;
  } catch {
    // Not a problem document: the status says enough.
  }
  return new ArchiveError(response.status, code, detail);
}

export class ArchiveApi {
  constructor(readonly endpoint: string, private readonly fetcher: Fetcher = (input, init) => fetch(input, init)) {}

  private headers(credential: Credential, extra: Record<string, string> = {}): Record<string, string> {
    if (credential.kind === "apiKey") return { ...extra, "x-memoar-key": credential.secret };
    if (credential.kind === "bearer") return { ...extra, authorization: `Bearer ${credential.token}` };
    return extra;
  }

  async call(method: string, path: string, credential: Credential, body?: unknown): Promise<Response> {
    const init: RequestInit = {
      method,
      credentials: "omit",
      headers: this.headers(credential, body === undefined ? {} : { "content-type": "application/json" }),
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await this.fetcher(`${this.endpoint}${path}`, init);
    if (!response.ok) throw await problem(response);
    return response;
  }

  async json<T>(method: string, path: string, credential: Credential, body?: unknown): Promise<T> {
    return (await (await this.call(method, path, credential, body)).json()) as T;
  }

  /** What `PUT /ingest/artifacts/{sha256}` accepts. Any failure reads as the plain shape. */
  async capabilities(): Promise<{ attachments: boolean; maxArtifactBytes: number | null }> {
    try {
      const body = await this.json<{ ingest?: { attachments?: unknown; maxArtifactBytes?: unknown } }>("GET", "/capabilities", { kind: "none" });
      const max = body.ingest?.maxArtifactBytes;
      return { attachments: body.ingest?.attachments === true, maxArtifactBytes: typeof max === "number" ? max : null };
    } catch {
      return { attachments: false, maxArtifactBytes: null };
    }
  }

  async missing(credential: Credential, machineId: string, hashes: string[]): Promise<Set<string>> {
    const body = await this.json<{ missing?: unknown }>("POST", "/ingest/delta", credential, { machineId, hashes });
    return new Set(Array.isArray(body.missing) ? body.missing.filter((hash): hash is string => typeof hash === "string") : []);
  }

  /** Uploads one artifact whole and uncompressed, the shape every archive takes. */
  async put(credential: Credential, artifact: UploadArtifact): Promise<void> {
    const extra: Record<string, string> = {
      "x-memoar-source": artifact.source,
      "x-memoar-source-path": encodeSourcePath(artifact.sourcePath),
      "content-type": "application/octet-stream",
    };
    if (artifact.contentType && /^[\x20-\x7e]+$/u.test(artifact.contentType)) extra["x-memoar-content-type"] = artifact.contentType;
    if (artifact.fileName) extra["x-memoar-file-name"] = encodeSourcePath(artifact.fileName);
    const response = await this.fetcher(`${this.endpoint}/ingest/artifacts/${artifact.sha256}`, {
      method: "PUT",
      credentials: "omit",
      headers: this.headers(credential, extra),
      body: artifact.body as Uint8Array<ArrayBuffer>,
    });
    if (!response.ok) throw await problem(response);
  }

  async manifest(credential: Credential, machineId: string, batchId: string, artifacts: ManifestArtifact[]): Promise<Receipt> {
    return this.json<Receipt>("POST", "/ingest/manifests", credential, { machineId, batchId, artifacts });
  }

  async machineToken(apiKey: string, machineId: string): Promise<{ token: string; expiresAt: number | null }> {
    const body = await this.json<{ token?: unknown; expiresAt?: unknown }>("POST", "/auth/machine-token", { kind: "apiKey", secret: apiKey }, { machineId });
    if (typeof body.token !== "string" || body.token === "") throw new ArchiveError(502, null, "the machine token response did not include a token");
    const expires = typeof body.expiresAt === "string" ? Date.parse(body.expiresAt) : Number.NaN;
    return { token: body.token, expiresAt: Number.isFinite(expires) ? expires : null };
  }
}
