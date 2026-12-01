# WAMP Inspector

A Chrome DevTools extension for inspecting WAMP traffic over WebSocket. It shows connections, messages, request/response pairs, and their JSON payloads in a compact panel.

![WAMP Inspector showing captured messages and a JSON payload in Chrome DevTools](docs/images/devtools.png)

## Load in Chrome

1. Clone or download this repository and extract it if needed.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Open a page that uses WAMP. Open Chrome DevTools and select **WAMP Inspector** from the tab bar or the `»` overflow menu.
5. Reload the inspected page to capture connections from the start.

The extension runs directly from the repository with no build step. After editing the source, reload the extension in `chrome://extensions`, refresh the inspected page, and reopen DevTools.

## Inspect traffic

- Open the toolbar popup and select a connection to view its live capture in a new WAMP Inspector tab. In DevTools, select an open or closed connection in the WAMP Inspector panel.
- Search by topic, procedure, request ID, or any text in captured request and response payloads. Use `#ID` for an exact request ID and **Filters** to narrow by message type, response status, or latency.
- Select a message to inspect its payload. Use **Find** in JSON Preview to search keys and values within the selected Request and Response, including collapsed branches.
- Press **Cmd+F** on macOS or **Ctrl+F** on Windows and Linux to search the active JSON Preview tab, or the connection's message list when the preview is hidden.
- Enable **Topic** from **Columns**, or click a key in JSON Preview to add that field as a custom column. Drag a column divider to resize it.
- Use **Clear messages** to clear the current tab’s message history and keep its connection list. The extension retains the latest 1,000 frames per recognized WAMP type per connection.

## Response Overrides

1. Select a captured `CALL` with a final server `RESULT` on an open `wamp.2.json` connection.
2. Click **Override response** in **JSON preview**. Edit the prefilled `RESULT` arguments in the same pane.
3. Click **Enable override** to use the saved response for every matching call. **Apply once** applies it to a single matching call. Matching uses the procedure and exact `kwargs.topic` across WAMP JSON connections in the source document. A call without a topic matches another call without one.

The editor accepts `[]`, `[args]`, or `[args, kwargs]`. **Override payload** in JSON preview shows the saved arguments alongside the captured **Response**. Reopen **Override response** on the source row to edit or apply the saved values again. The extension keeps those values in the connection's capture history, including after the one-shot rule is used.

With focus in the editor, use these shortcuts:

| Action        | macOS          | Windows and Linux      |
| ------------- | -------------- | ---------------------- |
| Open **Find** | Cmd+F          | Ctrl+F                 |
| Format JSON   | Option+Shift+F | Alt+Shift+F            |
| Undo          | Cmd+Z          | Ctrl+Z                 |
| Redo          | Cmd+Shift+Z    | Ctrl+Shift+Z or Ctrl+Y |

In **Find**, use **Enter** for the next match and **Shift+Enter** for the previous match. Undo reverses a format operation in one step.

The table shows **Override pending** on the source row while the rule waits. When the server returns a final `RESULT` for the matching call, the extension substitutes the saved arguments in the browser and keeps the request ID and server details. **Overridden** marks the affected row and its reply in JSON preview. Setting an override sends no WAMP traffic. A server error or missing reply retains its usual behavior.

Above the table, **Response Overrides** lists the persistent rules for the tab. Enable, disable, or delete each rule independently. Select a matching CALL, including one marked **Overridden**, and choose **Edit override** to open the current rule. **Save changes** keeps the rule's enabled or disabled state. After deletion, use **Override response** on the same overridden CALL to start from its original server result while that sample is retained. The **Overridden** badge and the delivered response remain in the capture history.

**Apply once** takes precedence for a single matching call. Persistent rules and their enabled states survive inspected page refreshes and service worker restarts. Chrome clears them when you reload or update the extension itself. Persistent rules follow route changes made within the same page or iframe document.

The extension records the current page and iframe URLs, including routes changed after the socket opened. On a confirmed page reload, the first replacement iframe with the saved origin and path receives the rule, regardless of its position or query string. If a call finishes before the rule is restored, its actual reply is kept. A one-shot rule expires if it misses that call. An enabled persistent rule still applies to later matches. The status above the table shows the saved procedure and topic.

## Project layout

```text
manifest.json       Chrome extension entry points and permissions
icons/              Extension and DevTools icons
src/capture/        WebSocket hook, page bridge, and background storage
src/devtools/       DevTools panel, message filters, and JSON preview
src/popup/          Toolbar popup and current-tab summary
src/shared/         WAMP frame parsing and theme styles
tests/              Node tests for the extension
e2e/                Chrome end-to-end tests
docs/images/        Screenshots captured with local test traffic
```

## Run the tests

Run `npm test` from the repository root with Node.js 22 or newer. Install dependencies with `npm ci` first. The tests use Node’s built-in test runner.

Run `npm run typecheck` to check the capture worker, WAMP frame parser, and DevTools capture transport against the shared TypeScript contracts. The browser continues to run JavaScript from the repository directly.

Run `npm run format` to apply Prettier and `npm run format:check` to check formatting.

With Google Chrome installed, run `npm run test:e2e` to verify message search, one-shot overrides, and persistent overrides in DevTools with a local test fixture and a temporary browser profile.

## Bump the extension version

After **Bump Version** is on `main`, open **Actions → Bump Version → Run workflow** on `main` and choose `patch`, `minor`, or `major`. The workflow updates `manifest.json`, `package.json`, and `package-lock.json`, runs checks, and opens a version PR into `main`. For the first run, choose `patch` to move from `0.1.0` to `0.1.1`.

In **Settings → Actions → General**, enable **Allow GitHub Actions to create and approve pull requests** for the workflow to open the PR with its repository token. If the version branch was already pushed, rerun the job after enabling the setting or use the comparison link in its logs.

## Package a release

Run `npm run build -- chrome` or `npm run build -- edge` to create `dist/wamp-inspector-<version>-chrome.zip` or `dist/wamp-inspector-<version>-edge.zip` locally. Running `npm run build` without a browser still creates `dist/wamp-inspector-<version>.zip` for Chrome.

Run **Package WAMP Inspector** from the repository's **Actions** tab to download both ZIPs as workflow artifacts. The workflow must be on the default branch before you can run it manually.

When a version PR from `release/v<version>` merges into `main`, **Tag Version** creates the matching tag on the merge commit and starts **Package WAMP Inspector** for that tag. After checks pass, the workflow attaches both ZIPs to the same draft on the **Releases** page. Review the draft and publish it when ready.

Each ZIP includes `manifest.json` at its root, along with the runtime files and icons. Use the Chrome ZIP for the Chrome Web Store and the Edge ZIP for Microsoft Edge Add-ons. The Edge package uses Microsoft Edge branding in the manifest.

## Data and permissions

The extension injects a WebSocket hook into supported pages and frames so it can observe WAMP traffic created by the page. It keeps captured traffic in memory in the extension’s service worker. Column preferences are stored locally and do not include payload contents.
