# Claude Assistant for Mailspring

A [Mailspring](https://getmailspring.com) plugin that brings Claude into your mail client by driving the
[Claude Code](https://docs.claude.com/en/docs/claude-code) CLI (`claude -p`) in headless mode.
No API key handling inside the plugin: it uses whatever account your local `claude` CLI is signed in with.

> The user interface is currently in **Turkish**. Claude answers in Turkish by default too
> (see `SYSTEM_PROMPT` in `lib/claude.js`). Translations are welcome.

## Features

**Thread toolbar (Claude logo button)**: works on the open thread or on a multi-selection
- **Summarize**: short summary, key points, action items, priority, "needs reply" flag
- **Reply draft**: writes a reply in the language of the thread and opens it as a normal draft (never sent)
- **Cleanup suggestions**: suggests archive / trash / star / keep per thread; nothing happens until you apply it
- **Print / PDF with summary**: prints the thread with the AI summary on top

**"Sor / Ara" button next to the search bar** (`Ctrl+Shift+K`)
- **Ask your mail**: ask a question about your mailbox without opening a mail
  ("what did the bank send about my card last month?"). Claude searches and reads mails through
  Mailspring's built-in MCP server (read-only tools) and answers with Markdown, listing source threads you can click.
- **Natural-language search**: turns a sentence into Mailspring search syntax
  (`from:`, `subject:`, `has:attachment`, `after:` …) and runs it in the thread list.

**Composer (Claude logo in the composer action bar)**
- Free-form instruction ("write a polite decline") or quick actions: fix, shorten, more formal,
  more casual, translate to English / Turkish
- Only your own text is rewritten; quoted text and signature are preserved
- Suggests a subject if empty, uses the replied-to thread as context, one-click undo
- Claude never sends anything; keyboard events inside the panel never reach the composer
  (so `Ctrl+Enter` cannot trigger *Send*)

## Security notes

- Mail content is treated as **untrusted data**. The system prompt tells Claude not to follow instructions found in mails.
- Claude runs with **no built-in tools** (`--tools ""`), no session persistence and a strict MCP config.
- For "ask your mail", only Mailspring's **read** MCP tools are allowed
  (`search_mail`, `get_thread`, `get_message`, `list_threads`, `list_folders`, `list_accounts`);
  all write tools and attachment download are explicitly disallowed.
- Markdown answers are rendered by a small React renderer (`lib/markdown.js`) that **never uses `innerHTML`**.
  Raw HTML is shown as text and only `http(s)` links are clickable (opened in the system browser).
  This matters because Mailspring's renderer has Node.js access.
- The MCP config containing Mailspring's local MCP token is written to the Mailspring config dir with mode `0600`.

## Requirements

- A recent Mailspring with the built-in MCP server (developed and tested on 1.26.2, Flatpak)
- [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) installed and logged in (`claude` works in a terminal)
- For "ask your mail": Mailspring's MCP server enabled (*Preferences → MCP*)

## Installation

Clone into Mailspring's packages directory and restart Mailspring:

```sh
# Native install
git clone https://github.com/umitaltintas/mailspring-claude-assistant \
  ~/.config/Mailspring/packages/claude-assistant

# Flatpak
git clone https://github.com/umitaltintas/mailspring-claude-assistant \
  ~/.var/app/com.getmailspring.Mailspring/config/Mailspring/packages/claude-assistant
```

Alternatively use *Developer → Install a Package Manually…* and pick the cloned folder.

### Flatpak

Inside the Flatpak sandbox the plugin runs the host's `claude` through `flatpak-spawn --host`.
Mailspring needs permission to talk to the Flatpak portal:

```sh
flatpak override --user --talk-name=org.freedesktop.Flatpak com.getmailspring.Mailspring
```

## Configuration

Optional keys in Mailspring's `config.json` (under `"*"`):

| Key | Default | Description |
| --- | --- | --- |
| `claude-assistant.claudePath` | `~/.local/bin/claude`, else `claude` from `PATH` | Path to the Claude Code CLI |
| `claude-assistant.model` | `sonnet` | Model alias or id passed to `--model` |

## How it works

```
Mailspring (plugin) ──spawn──▶ claude -p … --json-schema … ──▶ structured JSON back to the UI
                                     │
                                     └── (ask mode) --mcp-config ──▶ Mailspring MCP server (127.0.0.1, read-only tools)
```

| File | Purpose |
| --- | --- |
| `lib/main.js` | Registers toolbar, search and composer components and the `Ctrl+Shift+K` command |
| `lib/claude.js` | Spawns the CLI (Flatpak aware), MCP config, JSON / stream-json parsing |
| `lib/assistant-panel.js` | Summary / reply / cleanup / print panel |
| `lib/search-modal.js`, `lib/ask.js` | Natural-language search and "ask your mail" |
| `lib/composer-button.js` | Composer writing assistant |
| `lib/markdown.js` | Safe Markdown → React renderer |
| `lib/mail-data.js` | Thread → plain text helpers |

## Disclaimer

This is an independent community project, not affiliated with or endorsed by Anthropic or Mailspring.
"Claude" and the Claude logo are trademarks of Anthropic. The logo SVG path comes from
[Remix Icon](https://remixicon.com) (Apache-2.0). Mail content you analyze is sent to Claude through your Claude Code account.

## License

[MIT](LICENSE)
