# browser-automate-skill

Control explicitly approved tabs in your **real, signed-in Chrome** from Cursor. The primary path is a Manifest V3 extension connected to a loopback-only MCP server. It shares the browser's existing login state without copying or exposing cookies.

```text
Every Cursor window → MCP client → one loopback bridge → Chrome extension → enabled tab
```

The bridge is a single background process. Cursor windows attach to it; they do not each open the port. The extension can be loaded in several Chrome profiles at once: each keeps its own connection, and every tab action goes to the profile that owns the tab. Every http and https tab is controllable. Browser-internal pages such as `chrome://extensions` are not. The previous temporary-profile Playwright workflow remains available as a fallback.

## Install

```bash
git clone https://github.com/gokulnathan66/browser-automate-skill.git
cd browser-automate-skill
./install.sh
```

Requirements: macOS, Google Chrome 125+, Cursor, Node 18+, and Chrome Developer mode.

The installer installs dependencies, generates a private pairing token, configures Cursor's `browser-automate` MCP server without removing existing servers, and links the skill.

One Chrome step remains manual:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and choose this repository's `extension/` folder.
4. Pin **Browser Automate Bridge**.
5. Restart Cursor.

## Use

1. Open the website in your normal Chrome profile.
2. Confirm you are signed into the intended account.
3. Confirm the extension badge says **ON** (every http and https tab is on by default).
4. Ask Cursor to use `/browser-automate`.

The server exposes status, tab listing, snapshots, clicks, fills, typing, selects, key presses, uploads, navigation, scrolling, and screenshots. Clicks can use stable DOM refs or screenshot-grounded CSS coordinates for custom controls and canvases. Refresh the snapshot or screenshot after page or modal changes.

## Several Chrome profiles

Load the extension in each profile, then give each a label under its **Options** page. `browser_status` lists the connected profiles and `browser_tabs` names the profile of every tab.

With more than one profile connected, `browser_tab_open` needs `profile` (the label or id). A tab action is refused, never redirected, if no profile has reported the tab or its owner is disconnected. Call `browser_tabs` again after the bridge restarts.

## Seeing and stopping the agent

While the agent works on a tab, the page shows a frame, a banner, a pointer that moves to each action, and a tab group marker. They clear after 30 seconds without actions.

Press **Stop** in the banner to block that tab. The extension icon also stops a tab that is being worked on, and clicking it again resumes a stopped one. Only you can resume it.

## Tools

| Area | Tools (`browser_` prefix) |
|---|---|
| Read | `snapshot`, `get_text`, `find`, `screenshot`, `zoom` |
| Act | `click`, `hover`, `drag`, `fill`, `type`, `select_option`, `press_key`, `scroll`, `upload`, `wait`, `dialog` |
| Tabs | `tabs`, `tab_open`, `tab_close`, `tab_switch`, `navigate`, `resize` |
| Debug | `console`, `network`, `javascript` (off by default) |
| Record | `record` (GIF) |

Requires Chrome 125 or later. Running JavaScript is off until you enable it in the extension's **Options** page. A script can read and change anything on a signed-in site and is not limited by the password block or confirmation prompts.

Known limit: chat boxes that send on a plain Enter are not detected as risky.

## Safety (read this)

- The bridge listens on `127.0.0.1` only and requires a generated 256-bit token.
- Only Chrome extension origins are accepted.
- Every http and https tab is enabled automatically. Browser-internal pages are not.
- Password fields are blocked; the extension exposes no cookie or password tools.
- Coordinate clicks inspect the element under the point and apply the same dangerous-action guard as ref clicks.
- Agents must confirm before Submit, Apply, Publish, Pay, Delete, Send, Logout, or security changes.
- The agent must verify the visible username and page hostname before editing.

Rotate the pairing token with `npm run setup -- --rotate`, then reload the extension and restart Cursor.

## Layout

```text
extension/                 Manifest V3 extension
bridge/                    Authenticated loopback WebSocket bridge
mcp-server/                Cursor MCP tools
scripts/                   Setup and Cursor configuration
skills/browser-automate/   Agent workflow and legacy fallback
tests/                     Security and protocol tests
```

## Tests

```bash
npm run check
npm run test:extension   # headed Chromium extension-to-bridge smoke test
```

## Legacy fallback

The old workflow remains under `skills/browser-automate/scripts/`. It copies minimal login state into a private temporary Chrome profile. Use it only when the extension is unavailable and always run `cleanup.sh` afterwards.

## License

MIT
