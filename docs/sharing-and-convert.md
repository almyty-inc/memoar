# Sharing, transfer, and conversion

Sharing changes visibility. Conversion changes representation. Neither operation changes the captured canonical session.

## Share a session

New accounts start with automatic masking off. Enable credentials, email addresses, local paths or custom patterns in the web settings before sharing. A session with no findings can still contain private information. Check the preview. Desktop and CLI privacy settings separately control what leaves your computer at capture time.

1. Open the session and start a redaction review.
2. Inspect every finding and the exact content that will leave the private scope.
3. Select anything else that must not leave, which stores a `redaction_mask` annotation naming the block and the range within its text.
4. Mark the review complete.
5. Create a viewer link or an importer link with an optional expiry.

### What a share link actually serves

Everything that leaves the tenant — a viewer link, an imported copy, a transfer — is projected first:

- Every range masked during the review is replaced with `[REDACTED <kind>]`. Masks are anchored to a content block and to character offsets within that block's text, because block text is the only text that is ever served. The secret scanner's own findings carry byte offsets into the uploaded file instead, so they are recorded for the findings count and the review UI and are removed by pattern rather than by range.
- The tenant's own redaction settings decide the patterns: `secretScan` (API keys, JWTs, `NAME=value` lines, private keys), `emailScan`, `pathScan` (home-directory paths), and any `customPatterns`. They apply to what the scanner looks for on the way in and to what the projection masks on the way out.
- Raw tool-call and tool-result payloads are stripped whatever the settings say.

Re-capturing a transcript that is still growing re-runs the scanner, and that replaces only the scanner's own findings. Masks placed by hand survive every later capture.

Revoking a grant blocks future access. Imported copies keep their provenance even if the original grant is later revoked.

## Transfer a session

A direct transfer names a recipient account. The recipient must accept it. Acceptance creates a canonical copy in the recipient archive with a provenance link to the sender and original session. The sender keeps the original unless a later product policy adds move semantics.

## Convert a session

Memoar writes native bundles for Claude Code, Codex, and Antigravity CLI. The conversion report lists every exact mapping, degraded block, and unavailable artifact. The local capture agent materializes the bundle into the target store and prints its resume command.

Under **Open on**, select the destination computer. If the original folder was masked or the session came from a web chat, enter the absolute project folder on that computer. The archive receives this path to prepare the session. Choose **Start native conversion** and keep the session open until delivery is queued. Enable **Continue here** in the desktop app or run `memoar listen` on that computer. Once it receives the session, use the displayed command from the project folder.

For OpenCode 2, select OpenCode under **New chat in** and choose **Download OpenCode JSON**. Run `opencode session import ~/Downloads/memoar-opencode.json` in the destination project, adjusting the filename if necessary. The file carries visible chat messages. The destination chooses its own model. Files, tool calls and private reasoning stay out of the import.

## Carry messages into a new chat

In **Continue in another agent**, choose the destination under **New chat in**. Copy the messages or download Markdown. Review the text before pasting it into a new conversation. The export includes user and assistant messages and omits tool output, private reasoning and file contents. A long conversation may exceed the destination's context limit.

The links to ChatGPT, Claude, Grok and Mistral open the site without sending it your conversation. Chat account sync is available for ChatGPT and Claude only.

## Find attachments

Open **Files** above the transcript to see attachments in the loaded messages. When the source includes document text, preview it or save a plain-text extract. An extract can differ from the original because of masking or formatting. When the archive has only a reference, use **Open original chat** if available. A reference cannot restore a missing file.
