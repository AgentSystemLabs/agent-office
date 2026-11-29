# Neko Chin Facebook marketing

Back to the [README](../README.md).

## Start the room

Use a checkout of Agent Office with its development dependencies installed. Sign in to Codex CLI and install Google Chrome on the office machine. A different Chromium installation can be selected with `MARKETING_CHROMIUM_PATH`. Desk 9 still uses Gemini CLI for frontend work. All three marketing desks use Codex, with HTML/CSS and Playwright for the designer.

1. Start Agent Office on the Neko Chin project floor with `--agent codex` and `AGENT_OFFICE_PASSWORD` set in its environment. On a sandboxed Codex setup, add the shared marketing folder to workspace-write with Codex's `--add-dir` in `--agent-args`. Desk 10 also needs network access to read sources and send packages, and access to the Poke configuration file. Keep the configuration file separate from post folders.
2. Place the existing `.poke-webhook.env` next to `package.json`, or set `POKE_ENV_FILE` to its absolute path in the environment that starts Agent Office and these scripts. The required keys are `POKE_WEBHOOK_URL`, `POKE_WEBHOOK_SECRET`, `POKE_REPLY_TOPIC` and `POKE_REPLY_KEY`.
3. From the Agent Office checkout, with the same `AGENT_OFFICE_PASSWORD`, run `node hire-all-6-rooms.mjs --marketing-only`. Run without `--marketing-only` to hire desks 1–12. Add `--replace` to rehire occupied desks in the selected group and keep their worktrees. The script uses `http://127.0.0.1:4600` and the first project floor unless `AGENT_OFFICE_URL` or `AGENT_OFFICE_FLOOR` is set. On first launch, open each Codex terminal to review its Agent Office lifecycle hooks if prompted.
4. Leave one instance of `node scripts/marketing/run.mjs` running alongside the office for the daily prompt and Poke replies. Use `--schedule-only` when an existing Poke bridge already handles replies, or `--replies-only` for a manual trial. If the office opens late, the scheduler retries dispatch until noon.

The shared folder defaults to `~/Downloads/nekochin-marketing`. Set `NEKOCHIN_MARKETING_DIR` before hiring and starting the scheduler to use a different path. `NEKOCHIN_STOREFRONT_DIR` and `NEKOCHIN_ADMIN_DIR` can override the paths in the existing desks' prompts.

## How posts move

At 08:30 Vietnam time, desk 10 makes the day's plan. Trung, Hương, or Poke can also give it a task. The three default slots are 12:00, 19:30, and 21:30. The lead assigns one news/blog post, one preorder and one original meme, then adjusts the mix as weekly click reports by `utm_content` become available. Keep those reports in the shared folder.

- **Desk 10 · Trưởng phòng** checks product data against the storefront and anime news against official sources, writes `brief.md`, and delegates through `office-workers`. It checks both deliverables and sends the approved package.
- **Desk 11 · Caption** writes `caption.md` in Vietnamese with up to five hashtags. Storefront links use `utm_source=facebook`, `utm_medium=social`, the scheduled date as `utm_campaign`, and the post kind as `utm_content`.
- **Desk 12 · Thiết kế** designs `image.html` and runs `node scripts/marketing/render-image.mjs <post folder>` to produce `image.png` (1080×1350). The designer checks the artwork and text before handing it back.

The folder name is `queue/YYYY-MM-DD-HHMM-kind`, for example `queue/2026-11-29-2130-meme`. The date and time in the folder determine `scheduledAt` in UTC+07:00. Once the lead verifies the brief, caption, and artwork, it runs `node send-post-to-poke.mjs <post folder>`. A manual run from a shell uses the same office login to post the chat notification. A run from desk 10 uses its worker credentials.

## Poke handoff

The sender encrypts the PNG as `12-byte nonce + AES-256-GCM ciphertext + 16-byte tag`. It uploads those bytes as `post.bin` to `<POKE_REPLY_TOPIC>-up` on ntfy.sh and sends the attachment URL and original PNG SHA-256 with the JSON `post_package` to Poke. Poke should fetch the attachment promptly, check its hash after decryption, and review the post before publishing or scheduling it. Facebook credentials and publishing stay with Poke.

The sender tries up to three times. A successful webhook writes `sent.json` and posts to office chat. Retrying an unchanged package with a receipt resumes any pending chat notification. If Poke returns the post, the lead updates the files and runs the same command. Poke can deduplicate repeated HTTP requests by the `Idempotency-Key` header and identify revisions by post ID. If a sender process is terminated while running, remove the post folder's `.sending` lock once the process has exited before retrying.

The scheduler polls the original ntfy topic for Poke's authenticated replies. It accepts base64 AES-256-GCM JSON messages with a numeric `ts` and a `text` payload. Chat replies show up in the office. A reply in the form `Poke: trả bài <postId>: <lý do>` also prompts desk 10 when the corresponding post has a delivery receipt. For direct assignments, send `{ "kind": "desk", "deskId": "desk-10", "text": "...", "ts": 0 }` using the current Unix timestamp in seconds or milliseconds.
