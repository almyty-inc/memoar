import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/archive-store.js";
import { AnnotationAuthors } from "../src/auth/annotation-authors.js";
import type { AuthService } from "../src/auth/auth.service.js";
import type { CredentialsService } from "../src/auth/credentials.service.js";
import { MemoryOAuthClientStore } from "../src/mcp-oauth/client-store.js";
import { MemoryOAuthGrantStore } from "../src/mcp-oauth/grant-store.js";

const BASE: TenantContext = {
  tenantId: "0191cafe-0000-7000-8000-00000000a001",
  userId: "0191cafe-0000-7000-8000-00000000a002",
  scopes: ["*"],
  authType: "mcp",
};

const auth = {
  currentUser: (context: TenantContext) => Promise.resolve({ id: context.userId, email: "dev@example.test", displayName: "", hasPassword: true }),
} as unknown as AuthService;
const credentials = {
  listApiKeys: () => Promise.resolve({ items: [{ id: "key-1", name: "nightly" }] }),
} as unknown as CredentialsService;

describe("annotation authors", () => {
  it("names the connected app for an OAuth token", async () => {
    const grants = new MemoryOAuthGrantStore();
    const clients = new MemoryOAuthClientStore();
    await clients.insert({
      id: "client-row", clientId: "client", clientSecretHash: null, clientName: "Claude", clientUri: null,
      redirectUris: [], tokenEndpointAuthMethod: "none", grantTypes: [], scope: "", createdAt: new Date(),
    });
    await grants.insertGrant({
      id: "grant-1", clientId: "client-row", userId: BASE.userId, tenantId: BASE.tenantId, scopes: [],
      resource: "", createdAt: new Date(), lastUsedAt: null, revokedAt: null,
    });
    const authors = new AnnotationAuthors(auth, credentials, null, grants, clients);
    expect(await authors.of({ ...BASE, grantId: "grant-1" })).toEqual({ kind: "agent", id: "grant-1", name: "Claude" });
  });

  it("names the handshake client, then the key, for an MCP token", async () => {
    const authors = new AnnotationAuthors(auth, credentials, null);
    expect(await authors.of({ ...BASE, credentialId: "key-1", clientName: "codex" })).toEqual({ kind: "agent", id: "key-1", name: "codex" });
    expect(await authors.of({ ...BASE, credentialId: "key-1" })).toEqual({ kind: "agent", id: "key-1", name: "nightly" });
  });

  it("falls back to the email for a person without a display name", async () => {
    const authors = new AnnotationAuthors(auth, credentials, null);
    expect(await authors.of({ ...BASE, authType: "browser" })).toEqual({ kind: "user", id: BASE.userId, name: "dev@example.test" });
  });

  it("records nothing for a machine, which cannot write annotations", async () => {
    const authors = new AnnotationAuthors(auth, credentials, null);
    expect(await authors.of({ ...BASE, authType: "machine" })).toBeUndefined();
  });
});
