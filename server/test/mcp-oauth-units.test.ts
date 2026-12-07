import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { verifierMatches, wellFormedChallenge } from "../src/mcp-oauth/crypto.js";
import { redirectUriProblem, redirectUriRegistered } from "../src/mcp-oauth/redirect-uris.js";
import { acceptedResource, bearerChallenge, issuer } from "../src/mcp-oauth/resources.js";

describe("PKCE", () => {
  const verifier = "dBjftJeZ4CVP-mJ92K-1q4XkHTXsWzLq8Fa9u6mDtjM";
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  it("accepts the matching verifier and nothing else", () => {
    expect(wellFormedChallenge(challenge)).toBe(true);
    expect(verifierMatches(verifier, challenge)).toBe(true);
    expect(verifierMatches(`${verifier.slice(0, -1)}A`, challenge)).toBe(false);
    expect(verifierMatches("short", challenge)).toBe(false);
    expect(wellFormedChallenge("plain-text-challenge")).toBe(false);
  });
});

describe("redirect URIs", () => {
  it("lets a loopback client pick its port, and nobody else", () => {
    expect(redirectUriRegistered("http://127.0.0.1:53111/cb", ["http://127.0.0.1/cb"])).toBe(true);
    expect(redirectUriRegistered("http://127.0.0.1:53111/other", ["http://127.0.0.1/cb"])).toBe(false);
    expect(redirectUriRegistered("https://a.example:8443/cb", ["https://a.example/cb"])).toBe(false);
    expect(redirectUriRegistered("https://a.example/cb", ["https://a.example/cb"])).toBe(true);
  });

  it("refuses credentials in a redirect URI", () => {
    expect(redirectUriProblem("https://user:pass@a.example/cb")).toMatch(/credentials/u);
  });
});

describe("the resource", () => {
  const previous = process.env.MEMOAR_PUBLIC_URL;
  afterEach(() => {
    if (previous === undefined) delete process.env.MEMOAR_PUBLIC_URL;
    else process.env.MEMOAR_PUBLIC_URL = previous;
  });

  it("is the public origin plus either MCP path, normalized", () => {
    process.env.MEMOAR_PUBLIC_URL = "https://api.memoar.dev/";
    expect(issuer()).toBe("https://api.memoar.dev");
    expect(acceptedResource("https://api.memoar.dev/v1/mcp/")).toBe("https://api.memoar.dev/v1/mcp");
    expect(acceptedResource("https://API.memoar.dev/mcp")).toBe("https://api.memoar.dev/mcp");
    expect(acceptedResource("https://api.memoar.dev")).toBe("https://api.memoar.dev");
    expect(acceptedResource("https://api.memoar.dev/v1/sessions")).toBeNull();
    expect(acceptedResource("https://api.memoar.dev/mcp#x")).toBeNull();
    expect(acceptedResource("https://evil.example/mcp")).toBeNull();
    expect(bearerChallenge("/v1/mcp?x=1", "insufficient_scope")).toBe(
      'Bearer error="insufficient_scope", resource_metadata="https://api.memoar.dev/.well-known/oauth-protected-resource/v1/mcp", scope="mcp:use archive:write"',
    );
  });
});
