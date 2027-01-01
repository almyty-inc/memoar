import { describe, expect, it } from "vitest";
import { containsSecretUtf16, isTextMedia, looksLikeUtf16, maskArtifact, UnscannableSecret } from "../src/mask/artifact.js";
import { NO_MASKS } from "../src/mask/redact.js";
import { conversationPath, encodeSourcePath, filePath, sha256Hex, storedFileName, uuidV7 } from "../src/archive/paths.js";

const emails = { secrets: false, emailAddresses: true, homePaths: false };
const encode = (text: string) => new TextEncoder().encode(text);

function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let at = 0; at < text.length; at += 1) out[at * 2] = text.charCodeAt(at);
  return out;
}

describe("masking an artifact", () => {
  it("returns the same bytes when nothing is switched on or nothing matched", () => {
    const bytes = encode("hello");
    expect(maskArtifact(bytes, NO_MASKS).bytes).toBe(bytes);
    expect(maskArtifact(bytes, emails)).toEqual({ bytes, replacements: 0 });
  });

  it("masks UTF-8 text in every language", () => {
    const out = maskArtifact(encode("日本語 مرحبا dana@example.test"), emails);
    expect(new TextDecoder().decode(out.bytes)).toBe("日本語 مرحبا [REDACTED_EMAIL]");
    expect(out.replacements).toBe(1);
  });

  it("refuses bytes that are not UTF-8 when a lossy reading shows a match, and passes them otherwise", () => {
    expect(() => maskArtifact(new Uint8Array([0xff, ...encode(" eve@example.test")]), emails)).toThrow(UnscannableSecret);
    const binary = new Uint8Array([0xff, 0xd8, 0xff, 0x00]);
    expect(maskArtifact(binary, emails).bytes).toBe(binary);
  });

  it("refuses text stored two bytes to the character that holds a match", () => {
    const text = utf16le("mail frank@example.test now");
    expect(looksLikeUtf16(text)).toBe(true);
    expect(looksLikeUtf16(new Uint8Array([0xfe, 0xff]))).toBe(true);
    expect(looksLikeUtf16(encode("ab"))).toBe(false);
    expect(containsSecretUtf16(text, emails)).toBe(true);
    expect(() => maskArtifact(text, emails)).toThrow(UnscannableSecret);
    expect(maskArtifact(utf16le("nothing to see here"), emails).replacements).toBe(0);
  });

  it("tells text media types from binary ones", () => {
    expect(isTextMedia("text/plain; charset=utf-8")).toBe(true);
    expect(isTextMedia("application/json")).toBe(true);
    expect(isTextMedia("application/vnd.api+json")).toBe(true);
    expect(isTextMedia("application/sql")).toBe(true);
    expect(isTextMedia("image/png")).toBe(false);
    expect(isTextMedia(null)).toBe(false);
  });
});

describe("paths and ids", () => {
  it("name conversations and files like the desktop app, under the extension's root", () => {
    expect(storedFileName("../etc/passwd")).toBe("___etc_passwd");
    expect(storedFileName("日")).toBe("_");
    expect(conversationPath("chatgpt", "6751a2b0-0c1d")).toBe("memoar-extension/account-sync/chatgpt/conversations/6751a2b0-0c1d.json");
    expect(filePath("claude", "file-a/b")).toBe("memoar-extension/account-sync/claude/files/file-a_b");
  });

  it("percent-encode a source path as the contract asks", () => {
    expect(encodeSourcePath("/Users/ünï 日本/x.jsonl")).toBe("%2FUsers%2F%C3%BCn%C3%AF%20%E6%97%A5%E6%9C%AC%2Fx.jsonl");
    expect(encodeSourcePath("AZaz09-._~")).toBe("AZaz09-._~");
  });

  it("hash and mint ids", async () => {
    expect(await sha256Hex(encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const id = uuidV7(Date.UTC(2027, 0, 1));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(id.slice(0, 13).replace("-", "")).toBe(Date.UTC(2027, 0, 1).toString(16).padStart(12, "0"));
  });
});
