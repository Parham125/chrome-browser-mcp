# Chrome Browser MCP

Let any MCP agent (Claude Code, Codex, Antigravity, Cursor, or anything that speaks MCP) drive your real, logged-in Chrome. Similar to Claude in Chrome, but open and agent-agnostic.

Each agent works in its own Chrome tab group, named after the agent. It can only touch tabs it opened, tabs those tabs opened, and tabs you drag into its group. Drag a tab out and access is revoked.

The extension popup lists the agents' tab groups, so you can ungroup or close one, or close every group no agent is using. Claude Code, Codex and Antigravity keep their group when they restart the MCP server on compaction or resume.

While an agent works in a tab, the page edges glow orange and a simulated cursor glides to whatever it clicks, types into or drags. Your real mouse is never moved, and the effects are hidden from the screenshots agents take. They fade out about 20 seconds after the last action.

## Setup (~3 min)

Needs Python 3.11+ and Chrome 116+.

1. Install the server dependencies:
   ```bash
   git clone https://github.com/Parham125/chrome-browser-mcp.git
   cd chrome-browser-mcp/server
   pip install -r requirements.txt
   ```
2. Load the extension: open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and pick the `extension` folder.
3. Pair them: run `python -m chrome_mcp token` (from `server/`), paste the token into the extension popup, click **Save and reconnect**.
4. Register with your agent (from `server/`):
   ```bash
   python -m chrome_mcp install claude-code   # runs `claude mcp add` for you
   python -m chrome_mcp install codex         # runs `codex mcp add` for you
   python -m chrome_mcp install antigravity   # runs `agy mcp add` for you
   python -m chrome_mcp install cursor        # prints a ~/.cursor/mcp.json snippet
   ```
   Antigravity's print mode (`agy -p`) cannot ask for permission, so it denies these tools unless you add `"mcp(chrome-browser/*)"` to `permissions.allow` in its `settings.json`.
5. Restart the agent and ask it to open a page.

The popup says "Waiting for an agent to start the server" until an agent first uses a tool. That is normal: the server starts on demand.

## How it works

```
agent ──stdio──> launcher ──HTTP──> daemon (127.0.0.1:17878) <──WebSocket── extension ──CDP──> tabs
agent ──stdio──> launcher ──┘
```

- **Launcher** (`python -m chrome_mcp stdio`): what agents run. Starts the daemon if needed, restarts it if it dies, and gives the agent a stable session id.
- **Daemon** (`python -m chrome_mcp serve`): one per machine, shared by all agents. Serves MCP at `/mcp` and the extension at `/ext`. Exits after 30 min idle with no agents running.
- **Extension**: Manifest V3, uses `chrome.debugger` (Chrome Devtools Protocol) for input, accessibility snapshots, screenshots, console and network.

Agents that support streamable HTTP can also connect straight to `http://127.0.0.1:17878/mcp`.

## Tools

| Tool | What it does |
| --- | --- |
| `tabs_context`, `tabs_create`, `tabs_select`, `tabs_close` | Manage the session's tabs |
| `navigate` | Open a URL, or `back`, `forward`, `reload` |
| `read_page`, `find` | Accessibility tree with element refs like `ref_12` |
| `computer` | Click (left, right, double, triple), hover, type, key combos, scroll, drag |
| `form_input`, `file_upload` | Set inputs, selects, checkboxes; attach local files |
| `screenshot`, `get_page_text` | Viewport or full-page JPEG; readable page text |
| `javascript_exec` | Run JS in the page and return the result |
| `read_console_messages`, `read_network_requests` | Console logs and request list |
| `wait_for`, `resize_window` | Wait for text or a selector; resize the window |
| `handle_dialog` | Answer a confirm, prompt or leave-page dialog (alerts are accepted automatically) |

Refs are tied to one document: after navigation, or if the page replaces the element, call `read_page` or `find` again.

## Security

- Everything listens on `127.0.0.1` only.
- The extension must present the token from `~/.chrome-mcp/token` (created with mode 0600). Connections from non-extension origins are refused.
- `chrome://`, extension pages and the Chrome Web Store are blocked.
- **Disconnect all** in the popup cuts every agent off and detaches the debugger.
- Page-derived output (titles, page text, accessibility tree, console, JS results) is wrapped in `<untrusted_page_content>` tags, and the server instructions tell agents to treat it as data. Fake closing tags inside a page are escaped. This reduces prompt injection risk but cannot eliminate it.
- Agents act with your logged-in sessions. Only connect agents you trust, and treat page content as untrusted input.

## Config

| Setting | Default | Where |
| --- | --- | --- |
| Port | `17878` | `CHROME_MCP_PORT` env var, and the same port in the popup |
| Tab group name | detected from the agent process | `CHROME_MCP_NAME` env var |
| Daemon log | `~/.chrome-mcp/daemon.log` | |
