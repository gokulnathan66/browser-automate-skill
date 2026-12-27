# Troubleshooting

## Extension MCP server is missing

- Run `./install.sh` from the repository.
- Restart Cursor after the installer updates `~/.cursor/mcp.json`.
- Check that `browser-automate` is enabled in Cursor MCP settings.

## `EADDRINUSE` or the MCP server fails to connect

Cursor opens one MCP client per window. Those clients share `127.0.0.1:32145`; only the background bridge listens there. If an older bridge process is still running, toggle **browser-automate** off and on in Cursor MCP settings. The new client starts the shared bridge if it is not already running. Logs are in `~/.browser-automate/bridge.log`.

## Extension is disconnected

- Keep normal Google Chrome running.
- Open `chrome://extensions` and confirm **Browser Automate Bridge** is enabled.
- If extension code or the pairing token changed, click **Reload** on the extension.
- Run `npm run setup` again only when config is missing; use `-- --rotate` only when intentionally rotating the token.

## Several Chrome profiles

- **An action is refused for a tab:** call `browser_tabs` again. The bridge only acts on tabs a connected profile has reported, and forgets them when it restarts.
- **`browser_tab_open` asks for a profile:** pass the label or id shown by `browser_status`. Set labels on each profile's extension **Options** page.
- **Connection keeps dropping (`connectedAt` keeps changing) or `No tab with id`:** an older extension or bridge is still running. Reload the extension in every profile and restart the bridge.

## Tab is listed but disabled

Open the target tab and click the Browser Automate extension icon. The badge must say **ON**. Tools cannot bypass this user gesture.

## Tab says another debugger is attached

Chrome DevTools or another debugging extension can conflict with `chrome.debugger`. Close DevTools for that tab, toggle Browser Automate OFF and ON, then retry.

## Element ref is stale

Take a new `browser_snapshot`. Refs are regenerated after page navigation and dynamic UI changes.

## Upload fails

- Confirm the ref belongs to an `<input type="file">`.
- Use an absolute local path.
- Confirm the user explicitly named the file.

## Pairing reset

Run `npm run setup -- --rotate`, reload the unpacked extension, and restart Cursor.

## Legacy cloned-profile workflow

The sections below apply only to the fallback workflow.

## Login page still appears

- You are in Playwright MCP's empty profile, not the clone. Close it and use CDP against the session port from `launch_profile_chrome.sh`.
- Wrong Chrome profile folder. Run `list_profiles.py --site <domain>` and pick the folder with session cookies.
- Cookies copied but the site needs local storage: sign in once in the clone, then retry (still same Mac user only).

## `ECONNREFUSED` on the CDP port

- Launch script not running or exited. Start `launch_profile_chrome.sh` in the background and wait for `CDP ready`.
- Session already cleaned up. Launch again and use the new `SESSION_ID`.

## Wrong account on the site

- Profile folder does not match the user's intended Google account. List profiles and cookies per site; verify the visible username before acting.

## Shell hangs after a Node script

- `connectOverCDP` keeps the event loop open. End with `process.exit(0)`. Do not call `browser.close()` unless you intend to close Chrome.

## Session or temp dir left behind

- Run `scripts/cleanup.sh --session <SESSION_ID>` or `scripts/cleanup.sh --stale`.
- Crashed runs: stale cleanup on next launch removes sessions older than 15 minutes.

## CDP security

The debugging port listens on loopback only, but **any local process** on your Mac can connect to it while the session is open. Do not share the port or leave a session running unattended.

## AppleScript errors

- "Executing JavaScript through AppleScript is turned off": enable per profile under View → Developer, or use this CDP workflow instead.
- "osascript is not allowed assistive access": not needed for CDP.

## Clones on another machine

Cookie encryption uses this Mac's Keychain user. Copies do not decrypt on another machine or another OS user.
