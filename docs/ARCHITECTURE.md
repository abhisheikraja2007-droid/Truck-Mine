# System Architecture

## Layered Design

1. **Data Input & Integration Layer**: Manual entry, CSV importers (`trucks`, `excavators`, `gps`, `road-network`), and configurable external connector interfaces (`DataSourceConnection`).
2. **Data Processing Layer**: Validation via Pydantic schemas, Haversine & A* travel-time calculations, queue waiting-time estimation, and transparent fuel estimation (`fuel_waiting.py`).
3. **Optimization Engine**:
   - `cost_engine.py`: Hard constraint enforcement + normalized objective $J = \alpha T + \beta Q + \gamma F + \lambda R + \mu C$.
   - `optimizer.py`: Google OR-Tools `SimpleMinCostFlow` and `CpModel` (CP-SAT).
   - `safr_engine.py`: Stability-Aware Affected-Fleet Reoptimization with unaffected preservation and controlled expansion.
4. **Traffic & Routing Engine**:
   - `routing_engine.py`: NetworkX `DiGraph` with admissible A* pathfinding.
   - `intersection.py`: Reservation-based intersection scheduling and conflict delay calculation.
5. **Event Management**: `event_manager.py` with cooldown debouncing, deduplication keys, and automatic SAFR triggering.
6. **Dispatch & Audit Layer**: Human-in-the-loop approval workflow (`DispatchApproval`, `AssignmentHistory`, `AuditLog`).
7. **Frontend Dashboard**: React 18, TypeScript, Tailwind CSS, Leaflet + OpenStreetMap, Recharts, and WebSocket live status indicator.
To watch an AI agent click, type, and test `http://localhost:5173` live in a visible browser window—without writing or running any `test.py` files—use either **Antigravity's built-in `/browser` subagent** or **Playwright MCP** (which runs in headed/visible mode by default).

---

### Option 1: Use Antigravity's Native `/browser` Subagent (Closest to Gemini Auto Browse)

Instead of letting the agent fall back to a Python Playwright script, explicitly invoke the `/browser` command. In the **Antigravity Desktop App**, this opens a live side-panel browser with an animated cursor and a **Stop** button to take over manually; in **Antigravity IDE / VS Code**, it drives your local Google Chrome window live via Chrome DevTools.

1. **Ensure prerequisites are ready:** Make sure your backend (`:8000`) and Vite frontend (`:5173`) are running, and that `npx` (Node.js) and **Google Chrome (v144+)** are installed on your local machine.
   * *Verification:* Run `npx --version` and `google-chrome --version` (or `chromium --version`) in your terminal and confirm both return version numbers.
2. **Allow `localhost` in Browser Actuation Rules (optional, avoids repeated popups):** Open **Antigravity Settings → Browser → Browser Actuation Rules** and add `http://localhost:5173` to the allowlist.
   * *Verification:* `http://localhost:5173` appears in your allowed sites list.
3. **Trigger live browsing with `/browser`:** Paste a direct prompt in the chat panel starting with `/browser`:
   ```text
   /browser Do NOT create or run any Python or test scripts. Open http://localhost:5173 directly in the live browser, log in as admin, load the demo dataset, go to /map and trigger an EX-01 breakdown, then go to /reallocation and verify the Before vs. After SAFR diff card and Preserved badges.
   ```
   * *Verification:* If using Antigravity IDE, Chrome will prompt you to **Allow remote debugging**—click **Allow** within 60 seconds. A visible browser window (or side panel) will open and you will see the cursor clicking through your app in real time.

---

### Option 2: Use Playwright MCP in Headed Mode (Works in Any MCP Client)

If `/browser` isn't available in your current workspace or you want the same live-browsing experience in Cursor, VS Code, or Antigravity, **Playwright MCP** (`@playwright/mcp`) drives a real, visible browser window using accessibility snapshots—zero `test.py` files required.

1. **Add Playwright MCP to your IDE's MCP config:** Playwright MCP runs in **headed (visible) mode by default** (just make sure you do *not* pass `--headless`). Add this to your MCP settings (`mcp.json` / Antigravity settings / Cursor MCP settings):
   ```json
   {
     "mcpServers": {
       "playwright": {
         "command": "npx",
         "args": ["@playwright/mcp@latest", "--viewport-size=1280x720"]
       }
     }
   }
   ```
   * *Verification:* Restart or reload your MCP servers and confirm `playwright` shows as **Connected** with browser tools (`browser_navigate`, `browser_click`, `browser_type`) listed.

2. **If the browser window doesn't appear (Linux/Wayland display isolation fix):** If your IDE's background worker can't attach to your desktop display, launch Playwright MCP as a standalone HTTP server from a normal terminal inside your desktop session:
   ```bash
   npx @playwright/mcp@latest --port 8931 --viewport-size=1280x720
   ```
   Then point your MCP config to the running server instead:
   ```json
   {
     "mcpServers": {
       "playwright": {
         "url": "http://localhost:8931/mcp"
       }
     }
   }
   ```
   * *Verification:* The terminal prints that the MCP server is listening on port `8931`, and your IDE connects without errors.

3. **Prompt the agent to test live:** Tell the agent to use the `playwright` MCP tools directly (and explicitly forbid writing scripts):
   ```text
   Use the Playwright MCP browser tools to test http://localhost:5173 live. Do not write any Python or JS test files. Navigate to /login, log in as admin, test the Fleet Map simulator ticks, run SAFR reallocation, and check /driver as driver101 for duplicate alerts.
   ```
   * *Verification:* A visible Chromium window pops up on your screen and you can watch every navigation, form fill, and click happen live alongside the agent's console/network checks.