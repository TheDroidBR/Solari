## [2.2.0] - 2026-12-27
**UPDATE 2.2.0: SETUP WIZARD v2, COMMUNITY PRESETS WITH DISCORD VERIFICATION, CLIENT ID SHARING, MODERN FILTER BAR & PUBLIC PRESET ACTIVATION FIX**

---

## ✨ New Features
*   **Setup Wizard v2 (3-Step Fast Onboarding)**: Replaced the legacy 8-slide wizard with a streamlined, zero-clutter 3-step onboarding flow (`ui-setup-wizard.js`):
    *   *Step 1 — First Status in 1 Click*: Starter presets (Valorant, Minecraft, VS Code, Spotify, YouTube) with live Discord preview card, optional custom Client ID accordion, and quick theme/neon chips.
    *   *Step 2 — Smart Defaults & Extensions*: Consolidated toggles for Windows startup, close-to-tray, and Auto-Detect, live Solari Media extension detection, and an adaptive BetterDiscord pack strip (shown only when BetterDiscord is installed).
    *   *Step 3 — Atomic Completion*: Summary pills, live Discord connection badge, and single-IPC `complete-setup-batch` activation.
*   **Community Presets & Hardened Public Publishing**:
    *   *Direct In-App Submission*: Submit saved presets straight to the community catalog with a 3-presets-per-day anti-abuse limit and strict HTTPS/URL sanitization.
    *   *Opt-In Unverified Community Presets*: Newly submitted presets appear under **Unverified** and stay hidden by default behind a written safety warning acknowledgment modal; admins can review and promote entries to **Official**.
    *   *Verified Discord Author Badges*: Discord OAuth2 identity linking displays **only** the user's Discord display name (never raw usernames or `@` handles) with a verified checkmark badge — and a golden `★ DEV` badge for the official Solari developer.
    *   *Reserved / Colliding Display Name Flow*: Shows a clear warning and an in-app **Change Display Name** editor bound to the verified Discord identity (`author-set-display-name`) when a Discord display name is missing, reserved, or already taken.
    *   *Quick Share & Engagement*: Quick preset sharing flow plus community install, like, and report actions.
*   **Optional Client ID Sharing & Filtering**:
    *   *Safe Client ID Sharing*: Included by default when sharing or submitting a preset (with preview and a note clarifying that Discord Developer Portal Client IDs are completely safe to share). Automatically resolves local `identity_...` references to numeric Discord Snowflakes on export and maps them back on import.
    *   *Client ID Filter & Card Chips*: Filter Public Presets by **All / With Client ID / Without Client ID**, search directly by Client ID, and see clear `With Client ID` / `No Client ID` badges on each card.
*   **GitHub Star Prompt**: Non-intrusive modal inviting satisfied users to star the repository after 3 days of active usage (with dismiss and remind-later options).
*   **Retention-Friendly First-Run Defaults**: Enabled `startWithWindows`, `startMinimized`, and `closeToTray` by default for new installations.

## ⚡ General Changes
*   **Modernized Public Presets Filter Bar**: Redesigned the catalog toolbar with an integrated SVG search bar, prominent **Submit Preset** CTA button, clickable category pills (`All`, `Playing`, `Watching`, `Listening`, `Competing`), styled dark dropdowns with custom chevrons (eliminating the duplicate "All" labels), and a refined non-uppercase unverified toggle bar.
*   **Catalog Deduplication**: Updated hybrid catalog merging to deduplicate by full preset content instead of only `clientId|name`, allowing multiple distinct presets for the same game to coexist.
*   **Full 4-Language Localization**: Added and updated Setup Wizard v2, Community Presets, verified author renaming, and Client ID filter strings across `pt-BR`, `en`, `es`, and `de`.

## 🐛 Bug Fixes
*   **Fixed Public Presets `Activate Status` Not Updating Discord**: Normalized `handleApplyPreset()` to send the exact schema expected by Discord RPC (`type`, `buttons` array, `presetName`, `partyCurrent`/`partyMax`, and `undefined` instead of empty strings `""`), and ensured `#statusToggle` enables **before** dispatching `update-activity`.
*   **Sanitized Empty RPC Fields in `setActivity()`**: Omitted empty strings for `url`, `details`, `details_url`, `state`, and `state_url` before calling `SET_ACTIVITY`, preventing Discord from silently rejecting payloads, and added legacy fallback from `activityType` to `type`.
*   **Fixed Setup Wizard v2 Starter Preset Activation**: Stored `type` instead of `activityType`, forced `isEnabled = true` when activating a starter preset, and let `updatePresence()` perform Client ID switching after `pendingActivity` is populated to avoid race conditions.
*   **Fixed Search Bar Icon Overlap**: Increased selector specificity for `.pp-search-wrap input[type="text"].pp-search-input` so the global `input[type="text"]` rule no longer overrides left padding over the search icon.
*   **Fixed Manual Mode Context Bar Sync**: Synced `uiContext.setManualOverride()` inside the `manual-mode-changed` listener when switching to manual presets from Public Presets or the wizard.
*   **Fixed Presets Without Client ID**: Allowed applying, customizing, and saving public presets that omit a custom Client ID by falling back cleanly to the global Client ID.

---

## [2.1.1] - 2026-12-27
**UPDATE 2.1.1: AUTO-UPDATER RESILIENCE, BACKGROUND UPDATES FOR HIDDEN STARTUP & REDUCED POLLING**

---

## ✨ New Features
*   **Background Updates for Hidden Startup & Always-On Instances**: Users launching Solari minimized with Windows (`startWithWindows` + `startMinimized`) now check and stage updates silently in the background 15 seconds after startup (and every 4 hours while running). When an update is ready, Solari shows a native Windows notification and adds a **Restart to update** entry in the tray menu without interrupting games or Discord.
*   **Update Ready Header State**: When a background update is staged, the header update button switches to **Restart vX.Y.Z** and applies the update immediately on click without re-downloading or reopening the splash screen.

## 🐛 Bug Fixes
*   **Fixed Stuck Update Button (`⏳`)**: Wired the missing `update-check-finished` listener in `ui-updater.js` so `#updateAvailableBtn` properly re-enables and displays an error toast if an update download fails or times out.
*   **Updater Concurrency Guard**: Guarded `checkUpdateSilent()`, `checkUpdateViaSplash()`, and `checkAndStageUpdateInBackground()` against overlapping `isSilentCheck` / `setFeedURL` races, and ensured `downloadUpdate()` errors are caught cleanly.

## ⚡ General Changes
*   **Reduced Silent Update Polling**: Tuned background version checks in `ui-updater.js` from every 10 minutes to every 2 hours (initial delay 8s) to reduce unnecessary `latest.yml` traffic against GitHub Releases.

---

## [2.1.0] - 2026-12-25
**UPDATE 2.1.0: MULTI-RPC & PRIORITY ORDER, DELTA UPDATES, ELECTRON 45, INSTANT SPLASH, IN-PLACE PRESET EDITING & SOLARI MEDIA v2.3.0 BRIDGE**

---

## ✨ New Features
*   **Instant Splash & Cold-Boot Performance Optimization**: Renders the splash screen inside `bootstrap.js` immediately on `app.whenReady()` before parsing `index.js`, removes render-blocking Google Fonts from `splash.html` and `styles.css` (switching `index.html` to non-blocking font loading), moves plugin update checks to the background after the main window is shown, defers SoundBoard/`express`, plugin watcher, AFK checks, and admin checks off the startup critical path (with lazy IPC guards), and tightens startup update check timeouts (`3.5s` manifest / `10s` NSIS check, clearing timeout once a download begins).
*   **Electron 45.8.2 Runtime Upgrade**: Upgraded `electron` to `45.8.2`, `electron-builder` to `26.18.0`, and `electron-updater` to `6.8.11` for latest Chromium/Node security fixes and performance improvements (baseline host release for `minHostVersion: "2.1.0"` before subsequent fast delta updates).
*   **Discord-Style Delta Update System (`bootstrap.js` + `deltaPatchService.js`)**: Added a delta-first auto-updater with atomic `%APPDATA%\Solari\app-updates` staging, pure-Node PKZIP & SHA-256 verification, anti-brick automatic rollback after 2 failed boots, lightweight full-bundle fallback, seamless `electron-updater` NSIS fallback when `minHostVersion` increases, and an automated `npm run build:delta` release generator.
*   **Direct In-Place Preset Editing & Saving**: Clicking a saved preset selects it for live editing (highlighted in the list with an active editing bar, real-time unsaved changes badge, and quick deselect button). Clicking **Save** with the name input empty or unchanged updates the selected preset immediately without retyping its name or clicking the replace icon; typing a new name creates a new preset (or confirms overwriting another existing preset).
*   **Customizable Source Priority Order (`Priority & Multi-RPC` Sub-Tab)**:
    *   *Interactive Reordering*: Reorder the 5 Rich Presence sources (**Manual Preset**, **Auto-Detect Apps & Games**, **Browser Extension**, **Auto-Detect Websites**, and **Default / Fallback**) via drag-and-drop or up/down buttons directly inside the initial Rich Presence tab, with one-click Reset to Default and live status badges (`Active`, `Connecting`, `Standby`, `Conflict`, `Idle`).
    *   *Deterministic Tie-Breaking*: Governs which activity is displayed in Single mode and resolves Client ID collisions in Multi-RPC mode.
*   **Multi-RPC (Multiple Simultaneous Rich Presences)**:
    *   *Parallel Discord IPC Pool (`MultiRpcPool`)*: Opens parallel IPC connections (1 client per unique Discord Application `clientId`, up to 5 simultaneous slots) so active games, browser media, and extra manual presets can appear on Discord at the same time while keeping Slot 0 on the primary `rpcClient`.
    *   *Pinned Extra Presets*: Pin up to 4 additional saved presets from either the **Priority & Multi-RPC** sub-tab or directly via the `📌` quick-pin button on saved preset cards. Automatically syncs on rename/edit/delete and cleanly tears down secondary IPC connections when disabled or on app exit.
    *   *Live Slot Inspector & Conflict Detection*: Displays active, connecting, standby, missing-Client-ID, duplicate-Client-ID, and duplicate-Activity-Type conflict slots in real time (reflecting Discord's native 1-simultaneous-presence-per-Activity-Type & per-Client-ID limit without opening wasted IPC sockets).
*   **Solari Media v2.3.0 Bridge (Full Rich Presence Upgrade)**:
    *   *Real Artwork Thumbnails & Platform Badges*: Dynamically renders the real video, music, or stream cover as Discord's `large_image` when no custom preset image is configured and the URL is valid HTTPS (≤256 chars), while keeping the platform default icon as the `small_image` badge (or pause indicator when paused).
    *   *Clickable Discord Action Buttons & Links*: Maps `data.url` to Discord `detailsUrl` / `largeImageLink` and appends localized action buttons from `data.buttonLabel` (strictly respecting Discord RPC's 2-button and 32-character limits without duplicating URLs).
    *   *Backward & Forward Compatibility*: Fully compatible across mismatched versions — older extension builds (`v2.2.x`) gracefully fall back to default platform artwork, and newer extension builds (`v2.3.0+`) continue working with older desktop app versions.
*   **Redesigned Browser Extension Tab**:
    *   *Now Playing Hero Mini-Player*: Displays the active media's real thumbnail (with vector fallback), platform accent strip, live/paused/hidden/blacklist/incognito state pill, live progress bar, and direct remote controls (**Previous**, **Play/Pause**, **Next**, **Focus Tab**, and **Hide/Unhide Tab**).
    *   *Unified Vector SVG Platform Icons*: Replaced emoji placeholders across Platform Toggles, Media Mapping cards, Detected Tabs, and Viewing Time statistics with crisp custom vector badges for YouTube, YouTube Music, Netflix, Twitch, and Prime Video matching the Solari Media v2.3.0 popup.
    *   *Bi-Directional v2.3.0 Settings Sync*: Added live toggles for **Smart Auto Mode**, **Real Covers on Discord**, and **Clickable Discord Button**, synced bidirectionally with the browser extension.
    *   *Detected Tabs Enhancements*: Added `LIVE`, `Paused`, and `Hidden` status badges plus per-tab Focus and Hide/Unhide quick action buttons (with Auto/Manual mode cursor hints).
    *   *Outdated Extension Upgrade Banner*: Displays a non-intrusive banner when a connected extension version is older than `2.3.0`, linking directly to the Chrome Web Store update page while preserving basic functionality.
    *   *Viewing Time Total & Reset*: Added a total viewing time pill and one-click Reset button in the statistics header (`reset-extension-stats` IPC).

## 🐛 Bug Fixes
*   **Smart Administrator Mode Warning**: Updated `checkAdminStatus()` so the elevation warning dialog only appears when a running Discord process (`Discord`, `DiscordPTB`, `DiscordCanary`, `DiscordDevelopment`) is actually detected running as Administrator while Solari is not (with added German localization and updated EN/PT/ES copy).
*   **Incognito Toggle Label & Description**: Fixed the misleading "Incognito Tab — Allow media tracking in incognito tabs" wording across PT-BR, EN, ES, and DE locales to accurately describe **Incognito Mode (Privacy)** masking (hides media titles on Discord as "Browsing the web").
*   **Paused Playback RPC Deduplication**: Fixed `handleBrowserMediaUpdate()` recalculating `startTimestamp` with `Date.now()` while paused (`useProgressBar = false`), which defeated `setActivity()` deduplication and triggered redundant Discord RPC updates on every heartbeat.
*   **Detected Tabs & Mapping XSS Sanitization**: Wrapped dynamic tab titles, platform labels, and preset names with `escapeHtml()` before rendering inside `ExtensionTabManager`.
*   **Extension Tab Grid Alignment**: Fixed the 2-column grid layout where three child cards sat directly inside `#ext-main-grid` by grouping them into balanced `.ext-col-left` and `.ext-col-right` columns with responsive single-column stacking below `980px`.
*   **Outdated Onboarding & Guide Texts**: Updated Setup Wizard Slide 7 and the Extension Tab disconnected guide across locales to include **YouTube Music**, remove incorrect references to Firefox/Crunchyroll/Productivity & Docs, and point the tutorial button to the localized `solarirpc.com/extension` page.
*   **Preload IPC Whitelist & Safe Forwarding**: Added extension control/status channels (`control-extension`, `reset-extension-stats`, `extension-status-update`, `extension-connected-event`, `extension-disconnected-event`, `extension-stats-reset`) to `preload.js` and switched `extension_status` forwarding to `sendToMainWindow()`.

---

## [2.0.2] - 2026-12-16
**UPDATE 2.0.2: DISCORD PHOENIX (RUST) COMPATIBILITY, MULTI-ACCOUNT PORT RESILIENCE, 1-CLICK SPOTIFY PREMIUM AUTO-CONNECT & LOCAL OAUTH INTERCEPTION**

---

## ✨ New Features
*   **Discord Phoenix (Rust Client) Compatibility & BetterDiscord Safety**:
    *   *Phoenix Distribution Detection (`detectDiscordDistribution`)*: Inspects `launcher_settings.toml` (`distribution = "phoenix"`) and `phoenix-*` client directories across Discord flavors (`Discord`, `DiscordCanary`, `DiscordPTB`) to recognize when Discord is running on the new Rust architecture instead of Electron.
    *   *Auto-Repair Loop & Process Kill Protection*: Prevents `checkBDStatus()` and `startBDBackgroundPolling()` from misclassifying Phoenix as `broken` or `incompatible`, eliminating unintended `taskkill /F /IM Discord.exe /T` restarts against Discord Phoenix. Both manual BetterDiscord install/repair actions (`actualInstallBDLogic`) and uninstallation (`plugin:uninstall-bd`) safely handle Phoenix without terminating the running client.
    *   *Dedicated Phoenix UI Status & Setup Wizard Handling*: Added a dedicated informational banner (`#bd-warning-phoenix`), status badge, and localized PT-BR/EN/ES guidance in both the Plugins tab and Setup Wizard explaining that BetterDiscord plugins are unavailable on Phoenix while Rich Presence, Auto-Detect, SoundBoard, and the Browser Extension continue working normally.
*   **1-Click Spotify Premium Auto-Connect**: Streamlined Spotify Premium account linking into a seamless, zero-copy authentication flow that eliminates manual URL copying and pasting:
    *   *Local Loopback OAuth Server (`127.0.0.1:8888`)*: Embedded an ephemeral, background HTTP callback server in the main process (`startSpotifyAuthCallbackServer`) that listens on `http://127.0.0.1:8888/callback` specifically during authorization handshakes.
    *   *Automatic Authorization Code Interception*: Automatically captures incoming Spotify OAuth `code` query parameters upon redirection and relays them directly to the `SpotifySync` BetterDiscord plugin via the local WebSocket bridge with payload `{ type: 'finish_spotify_auth', code }`.
    *   *Branded Auto-Closing Success Page*: Serves a polished, dark-mode confirmation card ("🎵 Conexão Concluída!") styled to match Solari's aesthetic (`#0d0e15`) with Spotify emerald accents (`#1DB954`), complete with an automatic script that safely closes the browser tab after 3 seconds (`setTimeout(() => window.close(), 3000)`).
    *   *Resource-Safe Lifecycle & Auto-Teardown*: Implemented an automatic 20-second teardown timeout that cleanly closes the HTTP server and releases port 8888 after successful callback handling or timeout, preventing background socket leaks or persistent port occupation.

## 🐛 Bug Fixes
*   **WebSocket Port `6464` Collision Defense (`EADDRINUSE`)**: Discord Phoenix multi-account sessions bind sequential RPC ports starting at `6463` (`6463`, `6464`, `6465`, ...), which previously triggered an unhandled `EADDRINUSE` error when Discord launched before Solari.
    *   *Automatic Port Fallback (`WS_FALLBACK_PORTS`)*: Refactored `initializeWebSocketServer()` to bind `6464` first (preserving backward compatibility) and fall back cleanly to `16464–16467` outside Discord's `6463–6472` RPC range if `6464` is occupied. Exposed `get-ws-port` IPC so the Settings connection test always targets the active port.
    *   *Handshake Verification & Extension Discovery (`handshake_ack`)*: Added `handshake_ack` responses from Solari APP and updated `solari-extension/offscreen.js` to probe `[6464, 16464, 16465, 16466, 16467]`, rejecting Discord Phoenix RPC sockets (such as close code `4004 Invalid Version`) instead of looping reconnects.
    *   *SoundBoard Port Retry Expansion*: Raised `SOUNDBOARD_MAX_PORT_RETRIES` to `15` (`6465–6479`) so up to 10 concurrent Discord RPC instances cannot exhaust SoundBoard port selection.
    *   *WebSocket Client Null Guard*: Guarded `wss.clients` inspection in `checkBDStatus()` during startup or fallback transitions.

## ⚡ General Changes
*   **Bi-Directional Spotify Auth IPC & WebSocket Orchestration**:
    *   *Unified Triggering*: Connected IPC `spotify-login` and WebSocket `start_spotify_auth_server` events so that initiating authentication from either the Solari Desktop App or the BetterDiscord settings panel starts the local loopback server synchronously.
    *   *Defensive Port Binding*: Wrapped the loopback server in robust error handling to log and recover safely without process interruption if port 8888 encounters collisions or network interface errors.

## [2.0.1] - 2026-09-09
**UPDATE 2.0.1: CPU & RESOURCE OPTIMIZATIONS, SECURITY HARDENING, DEPENDENCY SECURITY OVERHAUL, PLUGIN STABILITY FIXES & MEDIA VIEWER POLISH**

---

## ⚡ General Changes
*   **Background CPU & Subprocess Optimization**: Drastically minimized process spawning overhead across the main process:
    *   *Intelligent Discord Detection Bypass*: If `SolariManager` or the RPC client is actively connected, Discord runtime confirmation returns instantly without invoking system commands.
    *   *Single-Query Discord Check*: Replaced 3 concurrent `tasklist` subprocesses with a single pattern-matched query (`tasklist /FI "IMAGENAME eq Discord*" /NH`) on Windows.
    *   *Auto-Detect Eco Mode Throttling*: Throttled process scanning from 3s to 10s when Eco Mode is active, preventing unnecessary CPU and battery drain.
    *   *WebSocket Extension Ping Throttling*: Tuned extension keepalive ping from 1s to 8s and restricted execution strictly to when an active browser extension is connected.
    *   *Cached Telemetry & Soundboard Driver Queries*: Added an in-memory cache for audio driver presence checks across telemetry and soundboard handlers, eliminating repetitive PowerShell WMI queries on every heartbeat and tab switch.
    *   *Subprocess Lifecycle Management*: Tracked `activeBrowserProcess` and ensured clean termination alongside `activeTasklistProcess` upon stopping auto-detection, eliminating zombie child processes.
    *   *Legacy HW Monitor De-duplication*: Removed legacy duplicate HW monitor routines from `index.js` that shadowed `hwMonitor.js`, activating smart eco-mode throttling and automatic polling pauses when the window is hidden.
*   **Renderer UI & Background Lifecycle Throttling**:
    *   *Hardware Monitor Background Throttling*: Silenced gauge animations, SVG circumference calculations, and DOM mutations when the window is hidden (`document.hidden`), refreshing automatically upon window focus.
    *   *Virtual Audio Cable Ping Optimization*: Added `document.hidden` check to the periodic 30s VB-Cable status loop, saving unnecessary IPC and driver check queries while minimized.
    *   *Extension Statistics Layout Optimization*: Skipped redundant per-second DOM reconstructions in `ExtensionTabManager.renderStats()` when the extension tab is inactive or hidden.
    *   *Global Mousemove Throttling*: Added fast bailouts to the window mousemove event listener when no toasts are active, eliminating thousands of redundant DOM selections and layout calls (`getBoundingClientRect`) per second.
    *   *Public Presets Search Debouncing*: Debounced catalog search input by 180ms to avoid re-rendering and parsing hundreds of community cards on every individual keystroke.
    *   *Soundboard Live Progress Indicator*: Connected a lightweight `requestAnimationFrame` progress loop to the soundboard UI that animates the audio progress bar smoothly during playback and cleans up upon completion or sound stop.
*   **WebSocket Broadcast Hardening**: Centralized all outbound WebSocket broadcasts through `broadcastToWebSocketClients`, protecting against socket abrupt terminations and avoiding uncaught process exceptions when connected clients drop during iteration.
*   **Telemetry Fallback Window Lifecycle**: Added a 15-second safety timeout on fallback telemetry background windows, automatically closing and destroying stalled windows to prevent orphaned 50–80MB Chromium renderer process memory leaks.
*   **Hardware Monitor Subprocess & IPC Hardening**: Guaranteed that any active `nvidia-smi` child process is cleanly terminated whenever the hardware monitor stops, and wrapped telemetry/hardware window dispatches in safe lifecycle guards.
*   **Centralized Update Pipeline**: Streamlined the in-app update checker to prioritize official GitHub Releases and removed deprecated GitLab fallback checks, ensuring cleaner and faster update handshakes.
*   **Documentation & Onboarding Polish**: Updated documentation with full feature breakdowns of the v2.0 suite, custom BetterDiscord plugins, and configuration guides.

## 🔒 Security Hardening
*   **Comprehensive Supply-Chain Security Overhaul (0 Vulnerabilities)**: Remediated all 51 security advisories reported by GitHub Dependabot and reduced `npm audit` vulnerabilities from 32 down to **0**:
    *   *node-tar Traversal & Hardlink Fixes (`tar >= 7.5.22`)*: Patched critical and high severity arbitrary file creation/overwrite, symlink poisoning, drive-relative linkpath traversal, and macOS APFS Unicode ligature collision race condition vulnerabilities.
    *   *Prototype Pollution & Code Injection (`lodash >= 4.18.1`)*: Remediated prototype pollution and code injection risks via unescaped template key imports.
    *   *Multipart CRLF Injection (`form-data >= 4.0.6`)*: Fixed CRLF injection in multipart form data via unescaped field names and filenames.
    *   *XML Node Injection (`@xmldom/xmldom >= 0.9.12`)*: Mitigated XML node injection vulnerabilities across unvalidated DocumentType, processing instructions, and comment serialization.
    *   *Temp File Path Traversal (`tmp >= 0.2.7`)*: Secured temporary directory and file creation against arbitrary path traversal via prefix/postfix manipulation.
    *   *Proxy Bypass & Header Injection (`undici >= 7.29.1`)*: Eliminated SOCKS5 proxy bypass and HTTP header/CRLF injection vulnerabilities.
    *   *WebSocket Memory DoS (`ws ^7.5.13` & `ws ^8.21.3`)*: Upgraded direct WebSocket server to v8.21.3 and pinned `discord-rpc`'s nested client to v7.5.13, mitigating DoS via memory exhaustion from tiny fragments and uninitialized memory disclosures.
    *   *Packaging Search Path Defense (`electron-builder ^26.15.3`)*: Upgraded the build pipeline to v26.15.3, resolving uncontrolled search path elements in `app-builder-lib`.
    *   *Credential Leak Mitigation (`electron-updater ^6.8.9` & `builder-util-runtime >= 9.7.0`)*: Eliminated cross-origin credential leaks of `PRIVATE-TOKEN` and `Authorization` headers during automated update requests.
    *   *Catastrophic Backtracking ReDoS (`minimatch >= 3.1.5`)*: Patched multiple combinatorial backtracking ReDoS vectors in wildcard and globstar pattern matching.
    *   *Body-Parser Size Enforcement (`body-parser >= 1.20.8` & `express ^4.21.2`)*: Patched silent size enforcement bypass on invalid limits to prevent unauthenticated memory DoS.
    *   *Buffer Boundary Hardening (`uuid ^11.1.1`)*: Upgraded UUID generator to v11 to resolve buffer out-of-bounds checks.
    *   *Upstream Engine Patches (`electron ^42.5.1`)*: Bumped Electron runtime target to v42.5.1 to incorporate the latest Chromium security fixes.
*   **Renderer Stored XSS & Attribute Injection Sanitization**:
    *   *HTML Entity Encoding*: Implemented `escapeHtml` across preset lists, custom dialog modals (`showCustomModal`), AFK disabled preset rows, and the mode context bar, neutralizing stored script injection from untrusted preset titles or external process strings.
    *   *Presence Preview Hardening*: Replaced raw `innerHTML` interpolation with `textContent` on `previewState`, preventing script execution from Rich Presence fields.
    *   *Image Attribute Injection Defense*: Replaced string template HTML assembly for `previewLargeImage` and `previewSmallImage` with safe DOM element instantiation, blocking attribute breakout attacks via crafted image URLs.
    *   *AFK Log Sanitization*: Hardened AFK log list rendering to bind timestamps and masked messages via DOM text nodes rather than `innerHTML`.
*   **Toast Notification DOM Sanitization (XSS Prevention)**: Eliminated direct `innerHTML` interpolation of user and external status strings in `ui-toast.js` and `renderer.js` (`showToast`), safely binding text content via `textContent` to block HTML/DOM-based injection vectors.
*   **Soundboard Preset & Filename HTML Sanitization**: Added HTML entity sanitization (`escapeHtml`) when rendering sound names and keyboard hotkeys in the SoundBoard grid, preventing stored XSS from untrusted local audio filenames or imported soundboard configurations.
*   **In-Memory PowerShell Execution**: Eliminated temporary script file creation in `%TEMP%\solari_console_toggle.ps1` for console toggling, executing powershell commands directly in-memory via `-EncodedCommand` (UTF-16LE Base64) to prevent local file tampering, race conditions, and disk residue.
*   **Network Request Protocol Validation & Limits**: Secured `net:fetch-resource` and `plugins:fetch-bypass` against SSRF and arbitrary local file reads (`file://`) by enforcing strict `http:`/`https:` protocol validation, adding a 15-second request timeout, and setting a 5MB payload limit to prevent memory exhaustion attacks.
*   **Plugin Auto-Download Timeout Defense**: Added a 15-second network timeout and strict 2MB buffer aborts to `downloadPluginToString()`, preventing socket descriptor leaks and infinite process hangs on stalled network connections.
*   **SoundServer Path Traversal Prevention**: Hardened the local sound file endpoint (`/sounds/:soundId`) by validating that resolved file paths are strictly contained within the authorized application sounds directory (`soundsDir`), blocking directory traversal and arbitrary file reads.
*   **External URL Protocol Whitelisting**: Added protocol validation against `CONSTANTS.SAFE_PROTOCOLS` in `WindowManager.openExternalSafe` to prevent arbitrary command execution via `explorer.exe` arguments.

## 🐛 Bug Fixes
*   **Soundboard Hotkey Update Crash & Registry Leak**: Fixed a critical bug in `soundboard:update-sound` where modifying a sound shortcut attempted to call non-existent `registerGlobalShortcuts()`, throwing an unhandled `ReferenceError`. Fixed `soundboard.js` to properly unregister stale hotkeys before binding new ones, and defined `registerGlobalShortcuts()` to keep shortcuts in sync.
*   **Soundboard "Stop All" State Sync**: Connected `window.sbStopAll` directly to the main process (`soundboard:stop-all`), ensuring that stopping playback halts audio on connected Discord BetterDiscord plugins and remote clients rather than solely stopping local audio.
*   **Soundboard Progress Bar Reset**: Fixed audio progress bars remaining stuck mid-track when audio playback ended or was stopped manually, ensuring the progress bar width resets immediately to 0%.
*   **Initial Spotify Sync Data Pipeline**: Added the missing main-process IPC listener for `get-spotify-data`, allowing the renderer to immediately retrieve and display Spotify status, priority ordering, and current playback track upon application startup.
*   **Preload Bridge Variadic Argument Support & Channel Whitelist**: Updated `send` and `invoke` in `preload.js` and `api.js` to accept `...args`, preventing multi-argument IPC payloads from having subsequent parameters dropped. Expanded `preload.js`'s whitelist to include all soundboard and hardware monitor handlers.
*   **Global i18n Token Replacement Parity**: Upgraded placeholder token substitution in `i18n.js` from `replace()` to `replaceAll()`, resolving issues where sentences containing repeated template tokens only replaced the first occurrence.
*   **Spanish Administrator Dialog Localization**: Added complete Spanish (`es`) strings for the Administrator Mode detection dialog in `checkAdminStatus()`, ensuring full language parity for Spanish users.
*   **Main Process Window Lifecycle Safety (`sendToMainWindow`)**: Introduced a safe IPC dispatcher (`sendToMainWindow`) wrapping all outgoing window communications in `!mainWindow.isDestroyed()` and `try/catch` checks, eliminating uncaught `Error: Object has been destroyed` crashes during window close, reload, or app shutdown.
*   **Silent Update Check State Leak**: Fixed a state bug in `updater_manager.js` where `checkUpdateSilent()` set `isSilentCheck = true` without resetting it on return or error, which permanently silenced splash update notifications and progress updates.
*   **Update Badge Button DOM Preservation**: Fixed an issue in `ui-updater.js` where clicking the update button wiped its child elements via `textContent = '⏳'`, preserving the `#updateVersionLabel` DOM element across checks.
*   **Atomic Save Race Condition & File Handle Leak**: Serialized concurrent settings writes in `dataManager.js` via a promise queue to prevent simultaneous temp file collisions, and wrapped file handles in `try ... finally` blocks to ensure file descriptors close cleanly even if writes fail.
*   **Spanish System Locale Auto-Detection**: Fixed a localization bug where `_autoDetectLanguage()` only checked for Portuguese and defaulted Spanish installations to English, now correctly detecting `es` locales.
*   **Soundboard Duplication Counter Sync**: Fixed display name desynchronization when duplicating soundboard tracks by numbering duplicated names (`base_copy(counter)`), and prevented hotkey state leaks.
*   **Hardware Monitor Teardown Safety**: Ensured initial startup timers and interval handles in `hwMonitor.js` are cleanly tracked and cancelled when stopping the monitor.
*   **Telemetry Fallback Window Memory Leak**: Added request timeouts (`AbortSignal.timeout`) and cleaned up attached event listeners on reusable fallback browser windows.
*   **Soundboard Global Shortcut Leak**: Fixed shortcut registration leak where deleting a sound left its hotkey permanently bound in Electron's `globalShortcut` registry. Added safe rollback to previous shortcuts if a new hotkey registration fails.
*   **BetterDiscord Auto-Repair Path Defense**: Added defensive path validation for missing Discord installation or module directories during repair routines, preventing unhandled `TypeError` crashes.
*   **SolariPlayer Avatar & Banner Overlap Prevention**: Implemented strict asset URL filtering in `SolariPlayer.plugin.js` (blocking `/avatars/`, `/banners/`, `/icons/`, `/emojis/`, `/stickers/`, and `/avatar-decorations/`) and expanded exclusion zones across user profile cards, settings, collectibles, and server sidebars to prevent the video player overlay from appearing on non-message video/image assets.
*   **SolariMotion Media Viewer Controls Alignment**: Narrowed selector specificity in `SolariMotion.plugin.js` for the image/media viewer and normalized animation keyframe states (`transform: none`, `filter: none` at 100%). This prevents parent modal transforms from disrupting Discord's native close, download, and share buttons, keeping them correctly anchored to the edges.
*   **IPC Event Listeners Consolidation**: Consolidated scattered duplicate event listeners (`rpc-status`, `data-loaded`, `plugin-list-updated`) in the renderer process to guarantee deterministic execution order and prevent memory leaks.
*   **Spanish Localization Parity**: Restored 84 missing translation keys in `es.json` across Browser Extension tabs, Theme Gallery descriptions, Context Bar statuses, Onboarding guides, and Rich Presence tooltips, achieving 100% key parity across all supported languages (PT/EN/ES).

---

## [2.0.0] - 2026-06-24
**UPDATE 2.0.0: DYNAMIC PLUGINS CONFIGURATION, CUSTOM POPUPS, MODERNIZED TOASTS, CLICKABLE IMAGES, THEME INTEGRATION, ECO MODE OVERHAUL & ADVANCED SECURITY**

---

## ✨ New Features
*   **Setup Wizard Overhaul & Redesign**: Completely redesigned the onboarding Quick Setup Wizard to provide a modern, seamless setup experience:
    *   *New Premium Slides*: Rebuilt Slide 3 (How Solari works) with factual, no-guess information; Slide 6 (BetterDiscord & Plugins) featuring dynamic BetterDiscord status detection, interactive installation controls, and individual toggles for 5 custom plugins (**Solari Manager** with a featured badge, **Solari Motion**, **Spotify Sync**, **Solari MessageTools**, and **Solari Player**); and Slide 7 (**Browser Extension**) containing true details about the browser extension's supported platforms (YouTube, Netflix, Twitch, Prime Video) and a direct download button.
    *   *Visual & Layout Refinements*: Adjusted container heights, vertical scrollbars, and slide spacing to eliminate any overlapping or cutouts above the navigation rodapé. Disabled text/emoticon selection for a native desktop application feel. Added specific layout constraints to Slide 6 and implemented a dynamic footer sibling rule (`.wizard-slide[data-slide="6"].active ~ .wizard-footer`) that lowers the buttons and line by 22px when on Slide 6 to prevent layout collisions.
    *   *Click-Leak Protection*: Overhauled the overlay pointer events (`pointer-events: auto`) to intercept all background clicks, preventing accidental interactions with the main application window (such as Settings or Uninstall buttons) during the onboarding wizard flow.
    *   *Full Localization*: Fully translated the entire wizard steps, plugin metadata descriptions, browser features, and dynamic button controls into Portuguese, English, and Spanish. Also translated dynamic plugin installation status toast notifications and resolved a slide transition bug where HTML tags like `<strong>` were escaped.
*   **Dedicated YouTube Music Integration**: Separated YouTube Music (`music.youtube.com`) from standard YouTube into its own dedicated extension platform. Created a default public preset featuring animated Imgur assets, registered default Client ID `1520432295255871498`, added tracking toggles in settings, set the default activity type to Listening (type 2), and enabled real-time progress bar tracking (including when paused) for song playbacks. Added a dedicated toggle card and configuration settings panel to the browser extension's popup window for separate enable/disable control.
*   **Browser Extension Platform & Client ID Mappings**: Added a media mapping configuration section in the Browser Extension tab, enabling users to customize the Preset and Client ID for each platform (YouTube, Netflix, Twitch, Prime Video). It features zero-configuration defaults, visual recommended badges, 1-click fallback to default IDs, and strict preset activity type validations (only Watching is allowed for Netflix/Twitch, Prime Video; Listening or Watching for YouTube).
*   **Categorized Client ID Selection**: Redesigned the Client ID selector in the Rich Presence settings tab into three clean, organized groups: COMMUNITY Public Presets (e.g. Minecraft, VS Code, Spotify), EXTENSION-dedicated integrations (YouTube, Twitch, Netflix, Prime Video), and CUSTOM profiles created by the user.
*   **Quick-Search Client ID Modal**: Added a search option (`🔍 Pesquisar Client ID...`) at the top of the Client ID selector. Selecting it opens an interactive, glassmorphic search modal overlay that filters all options (community presets, extension integrations, and custom identities) in real-time by name or ID, focuses the search input on open, and closes cleanly when cancel/outside is clicked.
*   **Auto-Detect Window Theme Sync**: Integrated full support for Solari's 8 premium custom themes (Sakura Breeze, Retro Amber, Swiss Brutalist, Aero Glass, E-Ink, Cyber-Noir, Polaroid 70s, and Aurora Polaris) into the Auto-Detect Settings window. The theme is loaded dynamically on startup and updates in real-time when changed in the main window.
*   **Themed Custom Dialogs**: Overhauled renderer-based popup dialogs to support dynamic themes, replacing hardcoded white text style overrides with theme-aware CSS variables to guarantee text visibility and high contrast across all light and dark themes.
*   **Themed Dialog Accent Glows**: Codified state-colored borders and glowing shadows for custom warning, error, question, and info dialog boxes using theme semantic variables.
*   **Clickable Rich Presence Images (Large & Small)**: Integrated clickable links for Large and Small images in the Custom Presence tab. This maps the inputs directly to Discord's native RPC assets attributes (`large_url` and `small_url`), making profile images interactive inside the Discord client.
*   **Side-by-Side UI Restructuring**: Re-aligned Large/Small Image text inputs side-by-side with their respective click-through URL links using Flexbox, optimizing vertical screen space and creating a clean, balanced layout.
*   **Intelligent URL Auto-Prefixer**: Implemented a smart prefixing mechanism inside the validation layer (`ui-validator.js`). When a user inputs a raw domain link (e.g., `solarirpc.com` or `twitch.tv/...`) without a protocol, the app automatically adds `https://` on blur, immediately resolving validation warnings (`⚠️`) into successful validation checkmarks (`✅`), and updating the RPC payload in real-time.
*   **Active Preset Live RPC Refresh**: Overhauled the preset modification process. When a preset currently in use (either manually active or running under Auto Detect for apps/websites) is saved over/updated, the RPC payload is instantly re-compiled and updated silently on Discord in real-time.
*   **Dynamic Timestamp & Progress Bar Visibility Toggle**: Configured the Custom Presence time configuration area to dynamically hide standard timestamp modes (Normal, Local, Custom), the custom date/time field, and the remaining countdown option when **"Show progress bar"** is enabled, ensuring the interface stays clean and intuitive.
*   **Progress Bar Preset Integration**: Added complete support to save, overwrite, and restore progress bar configuration states (`useProgressBar`, `progressCurrent`, `progressTotal`) inside presets, with real-time recalculations on the main process for instant Discord updates.
*   **Premium Theme Gallery Modal**: Integrated a dedicated modal (`#themeGalleryModal`) reachable via the "+ More Themes..." button in the theme selector popup, featuring a clean description-only layout to showcase and switch between 8 new premium custom themes.
*   **8 Premium Custom Themes**: Codified complete visual stylings and variables for 8 distinct, premium themes:
    *   *Retro Terminal (`retro-amber`)*: Monospace typeface, 0px border-radius, and CRT filter with scanlines/flicker.
    *   *Sakura Breeze (`sakura-breeze`)*: Pastel pink light style, wine-colored text, and ultra-rounded 18px corners.
    *   *Swiss Brutalist (`brutalist-yellow`)*: High-contrast yellow/white aesthetic, space-grotesk font, and solid offset shadows.
    *   *Aero Glass (`aero-glass`)*: Glossy Frutiger Aero glassmorphism with dynamic reflections and backdrop blur.
    *   *E-Ink Kindle (`e-ink`)*: Monochrome paper simulation, Georgia serif font, and reading-friendly grayscale layout.
    *   *Cyber-Noir (`cyber-noir`)*: Pitch black background, neon red glowing borders, monospace font, and a subtle tactical radar grid overlay.
    *   *Polaroid 70s (`polaroid-70s`)*: Warm vintage beige/cream photograph styling with tricolor decal stripes and soft photo shadows.
    *   *Aurora Polaris (`aurora-polaris`)*: Deep arctic navy background with glowing northern lights cyan-to-emerald gradient effects.
*   **Custom Renderer-Based Dialog System (Popups)**: Developed a modern, custom-rendered dialog UI that replaces native Electron message boxes (`dialog.showMessageBox`). Built with premium glassmorphism, dynamic button mapping, circular status-colored headers, keyboard navigation support (Enter for default, Escape to close), and dynamic IPC bridges.
*   **Modernized Toast Notification Engine**: Completely redesigned in-app toast notifications featuring a translucent background blur (`backdrop-filter`), custom status-colored boundaries (Success, Warning, Info, Error), scaling elastic entry transitions, and a linear animated progress bar tracking expiration.
*   **Dynamic Plugin Settings System**: Developed a fully automated settings renderer that parses local BetterDiscord plugin configuration schemas (`<PluginName>.config.json`) and generates interactive settings modals dynamically. This allows any official plugin (including future ones) to be configured directly within the Solari App without custom backend logic.
*   **Dynamic IPC Registration**: Implemented a main-process registration system that dynamically scans the BetterDiscord folder for `.config.json` files and binds IPC channels (`update-<pluginKey>-plugin-settings`) at runtime.
*   **Unified Theme Selector Button & Popup**: Integrated a single theme selector palette button (🎨) replacing the legacy base theme buttons. It toggles a floating glassmorphic selector menu containing base themes, neon toggles, and customized CSS link, designed to remain open during selection for rapid UI tuning.
*   **Miniature Neon Toggle Switch**: Added a mini checkbox toggle switch within the theme selector popup to dynamically trigger, persist, and apply neon glowing borders around the application window.
*   **Extension Disconnected UI Banner**: Designed a premium empty-state instruction card block inside the browser extension tab. Appears automatically when the extension is disconnected, guiding users to install and synchronize Solari Presence.
*   **Self-Healing Data Recovery Cascade**: Implemented automatic fallback recovery to restore user configurations from `.bak` backup files or `customrp-data-rescue.json` files if the primary data file is unparseable or corrupted, triggering an instant repair-save to restore the active state cleanly. Uses a rolling recovery schedule to gate backup saves to once a day and rescue saves to once a week.

## ⚡ General Changes
*   **Eco Mode & Background Performance Overhaul**: Redesigned the Eco Mode feature and overall background resource usage. Implemented main window visibility event listeners to pause the Hardware Monitor polling when the app is minimized or hidden in the tray (unless actively casting stats to Discord RPC). Configured background polling intervals for BetterDiscord status checking and Discord RPC health checks to dynamically throttle under Eco Mode, reducing CPU, RAM, and disk utilization. Added Chromium document visibility listeners to suspend rendering of the Discord Preview Popout in the background, and added typing debouncing to the preview interface when Eco Mode is active. Locks the application theme to the default light/dark mode configuration when Eco Mode is active to eliminate custom theme rendering overhead, restoring the user's previous theme once Eco Mode is turned off.
*   **Permanent Extension Client IDs**: Removed the user settings toggles that enabled/disabled factory (extension) Client IDs. These Client IDs (YouTube, Twitch, Netflix, Prime Video) are now permanently active and grouped under the "Extensão" category by default, simplifying configurations.
*   **Layout & Button Alignment Sweep**: Unified input, select, and button heights to a clean `38px` in the Auto-Detect window, wrapped action buttons inside alignment containers to ensure perfect horizontal and vertical spacing, and centered and aligned the Settings search bar to match the exact `800px` max-width container of the settings cards below for a cleaner, unified presentation.
*   **BetterDiscord Status Indicator**: Redesigned the status resolution logic. The app now correctly differentiates between BetterDiscord states, transitioning from "Broken/Incompatible" to "Uninstalled" or "Disabled" instead of incorrectly labeling active/inactive states.
*   **BetterDiscord Uninstaller**: Overhauled the BetterDiscord uninstaller to solve Windows `EBUSY` and file locking issues. It now kills all Discord processes, waits for the OS process handle cleanup (2.5s), verifies termination, performs an atomic rename test with up to 10 retries (500ms intervals) before unlinking, and securely restores Discord's original entry hook, rolling back safely on failure.
*   **Visual Identity Consolidation (Banned Colors & Typography)**: Cleaned the UI from neon purple glows/gradients to comply with the brand's style guide, replacing them with custom neon cyans, blues, or warm orange fire gradients. Renamed the `neon-purple` preset to `neon-indigo` and consolidated typography to use only `Space Grotesk`.
*   **Consolidated Base Themes**: Redesigned the Dark base theme to ice-blue/glacial cyan to strictly follow the style guide (removing all purple/indigo accents) and added a new high-contrast Matrix/Cyberpunk green theme.
*   **Legibility & Contrast Sweep**: Replaced all hardcoded white text, cards, borders, and inputs across the entire application UI (including Presets Store, Browser Extension status, Soundboard & Voice Changer sidebar, Plugins Manager, Hardware Monitor, and Onboarding Wizard) with theme-aware CSS variables, guaranteeing 100% readability under all light/pastel/e-ink themes.
*   **Accessibility & Keyboard Compliance**: Implemented strict focus management and trap controls (Tab trapping) for custom UI modals to ensure full keyboard navigation compliance.
*   **Refinement of Update Check UX**: Removed the loading/cooldown freeze on the manual updates button, enabling seamless background checks without blocking user interaction.
*   **Settings Writing Debounce**: Integrated a 250ms debounce for dynamic settings updates (such as sliding intensity sliders) to prevent disk-write bottlenecks and EBUSY file-locking errors on Windows.
*   **Config Corruption Prevention**: Added verification overlays and fail-safe boundaries to catch and isolate corrupted plugin settings JSONs, preventing the app from crashing on invalid local state.
*   **Intangible Soft-Hover Toast Notifications**: Redesigned toast notifications to be click-through (`pointer-events: none`). Built a global mouse-tracking system to dynamically scale down toast opacity to `0.15` when hovered, allowing unobstructed access to background interactive controls. Used `!important` priority inline rules to bypass CSS animation fill-mode constraints.
*   **Version Bump**: Promoted the application version straight from `1.13.0` to `2.0.0` across the entire codebase (`package.json`, `package-lock.json`, and `CHANGELOG.md`).
*   **Electron Upgrade**: Upgraded the core framework from `v41.1.1` to the latest stable `v42.4.0` for enhanced rendering performance, security patches, and Chromium engine updates.
*   **Fsync-Safe Atomic File Writes**: Integrated `fsync` flushing buffers across all file persistence layers. The main `customrp-data.json`, backup `.bak` files, and rescue logs are now written to temporary files, physically committed to disk, closed, and atomically renamed, eliminating the risk of zero-byte file truncations during power outages or abnormal shutdowns.
*   **Directory-Level Fsync Sychronization**: Added directory file descriptor flushing on Linux and macOS to guarantee directory-entry metadata updates are safely written.
*   **Strict Non-Null Data Safety & Rolling Gates**: Configured backup and rescue files to be updated only if the loaded database state is valid and non-empty, preventing overwrites with corrupted configurations. Updates are gated to once a day for backups and once a week for rescue files to optimize disk I/O.
*   **Prioritized Splash Screen Launch**: Moved the splash window creation to the absolute beginning of the application lifecycle (`app.whenReady()`), rendering the visual startup indicator immediately before executing any database loading, shared store allocations, or hardware checks.
*   **High-Definition Multi-Resolution App Icon**: Recompiled the main `SolariPhotoTransparente.ico` Windows application icon to embed high-quality GDI+ bicubic-scaled PNG resolutions (16x16, 32x32, 48x48, and 256x256), resolving shortcut image aliasing and jagging on high-DPI desktop screens.
*   **Forced Extension Progress Bars**: Configured YouTube, Netflix, and Prime Video updates from the browser extension to dynamically extract video current playback time and total duration. The desktop app now automatically calculates and forces the active Discord Rich Presence progress bar (overriding preset settings when playing) and displays static elapsed time when paused. Also cleaned the Prime Video presence status text by removing the duplicate text-formatted playback time.
*   **Discord Server Header Link**: Added a new direct Discord server shortcut link (`discordServerLink`) with the official Discord logo SVG in the application header next to the FAQ link. The action safely opens the official community server invitation (`https://discord.gg/hR8nQZhDgf`) in the system's default web browser.
*   **Feedback & Suggestions Modal**: Built a premium multi-step feedback/suggestion submission overlay modal (`#feedbackModal`) with custom input validations, dynamic star ratings, and contact inputs. Submissions are securely transmitted via POST requests to the main site (`solarirpc.com/counter.php`).
*   **Rate Limiting & Cooldown Protection**: Implemented a strict 1-hour cooldown constraint allowing a maximum of 3 submissions per hour, validated both client-side via local timestamps stored in `localStorage` and server-side by checking client IP database entries.

## 🐛 Bug Fixes
*   **Discord RPC Connection Lifecycle & Handle Leaks**: Replaced transport-level close/error listeners with client-level `error` and `disconnected` event handlers. This prevents concurrent reconnection timers (`scheduleReconnect`) from running simultaneously and causing loops. Configured failed client instances to be immediately destroyed via `.destroy()` to prevent named-pipe handle leaks on Windows when the app starts before Discord is open, enabling instant connection recovery.
*   **Startup State Restoration**: Fixed a startup layout bug where interactive fields like `detailsUrl`, `stateUrl`, and the new image links were not being properly restored from `lastFormState` upon application launch, ensuring correct UI synchronization.
*   **Sidebar Title Clipping Fix**: Bypassed border-radius and overflow constraints for the sidebar brand title to prevent cutting text in the Sakura Breeze theme.
*   **Localization Keys & Toast Title Resolution**: Restored and corrected missing localization keys across locale files (`pt-BR.json`, `en.json`, `es.json`, `de.json`). Fixed the `toasts.success` title showing up as a raw key, resolved `menu.updates` translation, and corrected other `undefined` toast title outputs.
*   **BetterDiscord Uninstaller Locks**: Solved Discord locking the `betterdiscord.asar` file during uninstall, eliminating EBUSY errors.
*   **SolariManager Reconnection Reverts**: Handled connection state transitions cleanly to avoid showing "Broken" status when the manager is uninstalled or closed.
*   **Toast Hover Opacity Override**: Resolved an issue where CSS animation-fill-mode overrides prevented JavaScript inline styling from reducing toast opacity.
*   **Setup Wizard Theme Decoupling**: Refactored the Setup Wizard logic to trigger `setTheme()` directly without relying on DOM elements click emulation, preventing execution breaks when base buttons were removed.
*   **Solari Motion Settings Restoration**: Fixed configuration file corruption in the Solari Motion BetterDiscord plugin by reorganizing life-cycle startup calls. This ensures `BdApi.Data.save()` runs before manual settings writing, preserving the plugin schema in `SolariMotion.config.json` and allowing the settings modal to load correctly.
*   **Dynamic Plugin Config Gear Visibility**: Solved the gear icon (⚙️) displaying on plugins with empty settings (like Solari Player). It now dynamically inspects and parses config files, rendering the gear icon only if a valid schema array is populated.
*   **Plugins Tab Typo Fix**: Resolved a `TypeError` in the Plugins manager where the code incorrectly targeted `PluginsTabManager.pluginsInfo` instead of `PluginsTabManager.pluginInfo`.
*   **Dynamic Plugin Watcher Initialization**: Configured the BetterDiscord plugins directory watcher to initialize dynamically when fetching plugins or during installations, ensuring plugin detection functions correctly even if BetterDiscord is installed after Solari APP has launched.
*   **Real-Time Animation Synchronization**: Solved an issue where selecting a preset in Solari APP failed to immediately apply the animation change in BetterDiscord. It now clones and propagates the preset category parameters and commits settings to BetterDiscord storage on configuration changes.
*   **Zero-Byte File Corruption on Power Loss**: Resolved critical NTFS and ext4 file corruption issue where a sudden power cut shortly after saving would overwrite settings files with null bytes due to OS-level write caching.
*   **Windows Command Injection Vulnerability**: Patched an OS shell command injection vulnerability where malformed URLs containing shell separators could execute arbitrary local commands on Windows, by refactoring the explorer.exe invocation layer to use safe parameterized process spawning.
*   **YouTube Live False-Positives**: Resolved an issue where regular YouTube videos were incorrectly detected as live streams in the browser extension due to the `.ytp-live-badge` always existing in the player DOM. The script now verifies container classes (`ytp-live`) and computed display properties to ensure correct status parsing.
*   **YouTube Activity Type Fallback**: Fixed the default fallback activity type for YouTube in the extension handler, which incorrectly set normal video playback to "Listening to" (type 2). It now checks the dynamic activity type, resolving to "Listening to" (type 2) for YouTube Music and "Watching" (type 3) for standard YouTube videos.
*   **YouTube Music Metadata Extraction & Flickering (Extension)**: Fixed an issue where the extension content script parsed YouTube Music `/watch` URLs as standard YouTube videos, resulting in generic "YouTube Video" details and "YouTube" state. This priority mix-up triggered constant updates that hit Discord's RPC rate limits and caused presence flickering. Relocated the YouTube Music host verification to the top of the state detector block to ensure correct metadata extraction and stable status updates.
*   **Conditional BetterDiscord Plugin Installation**: Integrated BetterDiscord plugins directory existence checks. The plugin install button is now disabled if the BetterDiscord plugins directory is not found, showing an informative tooltip. Additionally, if the directory exists but BetterDiscord is uninstalled/broken, installing a plugin triggers a notification explaining that BetterDiscord must be installed and active for the plugin to function.
*   **Toast Notifications Custom Duration**: Fixed a bug where the `showToast()` helper function ignored duration arguments and relied on hardcoded timeout constraints (3.7s removal and 4s progress bar). Added dynamic `duration` parameter support to synchronize both the CSS progress bar animation and the removal timer, enabling long-lived notifications.
*   **Handshake I/O Bottleneck Resolution**: Removed a slow `isDiscordRunning()` process list query from the WebSocket handshake handler in the main process. On Windows, executing shell queries to check process status (`tasklist`) introduces a 1.5s to 2.5s bottleneck. Since a connection from `SolariManager` inherently proves Discord is running, we bypass this call and update the frontend connection state immediately, rendering the "Connected" state in real-time.
*   **Instant Connection UI Updates**: Optimized the plugins tab renderer to call connection updates concurrently at the start of `loadPlugins()`, `init()`, and tab switch events. Previously, the connection state was updated only after fetching remote metadata from GitHub and completing individual plugin version checks sequentially, causing a 4-second delay before displaying "Connected".

---

## [1.13.0] - 2026-06-04
**UPDATE 1.13.0: PREMIUM PRESETS CATALOG, OVERRIDE RESOLUTION & PREVIEW INTEGRATION**

---

### ✨ New Features
*   **Modular Public Presets Catalog**: Decoupled and isolated the cloud-backed presets catalog UI into a dedicated module (`ui-public-presets.js`), reducing main renderer complexity. Includes localized subheadings and descriptive subtitles.
*   **Hybrid Preset Loading & Search**: Cached preset instant rendering with background fetch fallback, search parsing, and category dropdown filtering.
*   **Quick Actions & Apply**: Added one-click actions to automatically apply preset status (registering a local identity if needed) or customize status fields in the manual editor.
*   **Conflict and Duplicity Safeguards**: Intercepts local saving to check if a preset's Discord Client ID is already registered in the database, showing a warning modal to Overwrite, Create Copy, or Cancel.
*   **Streaming Presets Extension Promotion**: Added an glassmorphic banner advising users about static streaming presets and suggesting the browser extension, with dismissible state in `localStorage` and dynamic activation triggers.

### 🔄 Reworks
*   **High-Fidelity Discord User Profile Popout Preview**: Redesigned the simple dark-gray preview card into a perfect replication of the modern Discord User Profile Popout. Features a profile banner, circular user avatar container, green Online status badge with precise cutouts, and premium typography.
*   **Automatic Profile Synchronization**: Connected the IPC backend to automatically pull real-time user profile details (display name, username, and avatar URL from the Discord CDN) directly from the local Discord RPC client ready event. Uses an elegant priority-fallback logic (Custom Override > Auto-detected Profile > Solari Default).
*   **Interactive Profile Customizer**: Custom profile editor modal with local storage persistence and full fallback to live details.
*   **Precision Bidirectionality Indicators**: Replaced nested mouse hover event handlers with a delegated event handler system using `.closest()`, ensuring 100% precise highlights when hovering preview elements. Hovering the nested small image now correctly highlights only the small image inputs, avoiding overlap highlights on the large image fields.
*   **Resilient Focus Highlights**: Rewrote focus/blur input event handlers to resolve preview elements dynamically at event invocation time. This prevents stale DOM references on dynamically recreated nodes (like the small image div recreated on preview updates).
*   **Absolute Positioning Safety**: Appended CSS rules to guarantee the small image maintains its absolute coordinates in the bottom-right corner when the hoverable class is active, resolving layout breakage.
*   **Modal Layout & Reset Fix**: Redesigned the profile customizer modal's footer. Positioned the "Restore Default" button on its own row spanning the full width, and grouped "Cancel" and "Save" into a symmetrical 50/50 horizontal split below it to prevent overflow/clipping on narrow viewports. Added `e.preventDefault()` to the reset button's click event to prevent hash modifications.
*   **Dynamic Translation-Aware Activity Verbs**: Dynamically formats the activity header verb based on the selected Rich Presence type (e.g., "JOGANDO" / "PLAYING A GAME", "ASSISTINDO" / "WATCHING", "OUVINDO SPOTIFY" / "LISTENING TO SPOTIFY", "COMPETINDO EM" / "COMPETING IN") with full multi-language localization. Portuguese (pt-BR) category header for playing a game was aligned to "JOGANDO" to eliminate visual redundancy.

### ⚡ Improvements
*   **Public Presets Multi-language Catalog Integration**: Enabled dynamic internationalization for the remote community presets catalog. The system resolves nested locale blocks (`pt` and `en`) from `public-presets.json` against the currently active application language, supports instant re-rendering upon runtime language changes, and saves localized metadata properties during local preset storage.
*   **Language Sync for Tab Indicator**: Added tab indicator size recalculation upon language changes to avoid layout size discrepancies.
*   **Accessibility Enhancements**: WCAG keyboard compliance (tabindex, role="button", and Enter/Space keyboard event listeners) to customizable preview components.
*   **Main Process i18n Fallback (Bug 23)**: Rewrote `t_main` translation parser to support empty strings and fallback dynamically to the English locale translation object when keys are missing.
*   **Window Management Optimization (Bug 17)**: Centralized Auto-Detect window properties and dimensions via `WindowManager`.
*   **Relative Path Resolution (Bug 01)**: Use `__dirname` in `fix-listeners.js` to prevent ENOENT errors when executed in other paths.
*   **Factory Client IDs Description**: Updated the description for factory default client IDs in both settings and app profiles UI to clearly recommend them for browser extension users, translating it correctly in English, Portuguese, Spanish, and German.
*   **Smart Extension Banner**: Configured the extension ad banner to only appear if the Solari App has never connected to the browser extension, hiding it permanently once a connection is established.

### 🐛 Bug Fixes
*   **Preset Deletion Modal Name Fix**: Fixed the preset deletion confirmation modal where `{name}` was displayed as a raw placeholder instead of the actual preset name.
*   **Form Validation Barrier (Bug 20)**: Added validation checks on update click; invalid fields containing `.fv-error` now block sending corrupt status payloads to the main process and display a warning toast.
*   **Asynchronous RPC Status Feedback (Bug 21)**: Update button now disables and shows "Updating..." state, waiting for the main process response. The success toast or disconnected warnings are only shown when confirmation is received via IPC.
*   **Multi-language BD Manager Translations (Bug 22)**: Restored the missing `bdManagerDiscordClosed` translation key and added missing `bdManager` keys in Spanish and German locales, ensuring a fully localized plugin store.
*   **BetterDiscord Status Reference Check (Bug 14)**: Fixed a critical `ReferenceError` in `checkBDStatus()` where a variable was accessed before its declaration, restoring BD detection.
*   **Microphone Noise Slider Memory Leak (Bug 06)**: Ensures noise slider listener is registered only once to prevent RAM leaks when activating/deactivating mic passthrough.
*   **Audio Overlapping & Stops (Bugs 07, 09)**: Allowed multiple soundboard sounds to overlap when enabled, and ensure deleted sound files stop playing immediately in the background.
*   **Admin UIPI Browser Bypass (Bugs 03, 04)**: Bypassed Windows UIPI isolation when running Solari as Administrator by routing target links and installer check links to `explorer.exe` to safely invoke the default web browser.
*   **Silent Update Checks (Bug 12)**: Prevent updater background silent checks from auto-downloading large installers in the background without user confirmation.
*   **Dynamic Process Detection (Bugs 10, 16)**: Column exact matching in CSV process tasklist parser and stripped Carriage Return `\r` from titles to prevent false process auto-detection positives.
*   **BetterDiscord Repair Websocket Safety (Bug 15)**: Added connection error handlers to websocket server to prevent unhandled exceptions from crashing the app.
*   **Soundboard File Safety (Bug 08)**: Appended unique numeric suffixes when importing sounds with duplicate names to prevent silent overrides.
*   **Twitch Preset Activity Type Correction**: Corrected Twitch `activityType` to Watching and added frontend filter mappings to prevent empty activity dropdown states.
*   **YouTube Preset Manual Mode Lock**: Force manual mode active when status updated to support presets with empty details/state strings.
*   **Backup Recovery Fallback (Bug 02)**: Enabled automatic restoration from the `.bak` backup file when the main settings data gets corrupted.
*   **Other Stability Fixes (Bugs 11, 13, 18, 19)**: Handled array boundaries dynamically for fallback preset index updates on deletions, registered transport error handlers on preset Client ID changes, persisted custom Spotify settings, and resolved linked identities on manual preset loads.

### ⚙️ Unified Release Promotion
*   **Version Bump**: Promoted the application version straight from `1.12.1` to `1.13.0` across the entire codebase (`package.json`, `package-lock.json`, `latest.yml`, and `CHANGELOG.md`).

---

## [1.12.1] - 2026-05-26
**UPDATE 1.12.1: HOTFIX**

---

### 🔌 Plugins Store Performance
*   **CDN Cache-Busting**: Overhauled the Plugin Store fetch mechanism by appending dynamic timestamps (`?t=Date.now()`) to `plugins-meta.json` fetches during manual updates, instantly bypassing GitHub/Fastly CDN cache.
*   **Immortal Updates Detection**: Added cache-busting checks on the download URLs themselves inside `get-remote-version`, ensuring updates are detected instantly.
*   **Bypassed Plugin Download Caching**: Forced Electron plugin download calls to bypass cache, ensuring updates download the absolute latest code directly from raw GitHub branches.
*   **Dynamic Plugin Names**: Implemented a 100% dynamic display name resolver that prioritizes remote metadata titles (`plugin.title`) directly from the repository's `plugins-meta.json` and uses a regex fallback casing parser, eliminating hardcoded local string mappings.
*   **Collisionless Deletion**: Fixed an issue where the uninstall confirmation dialog would show `"undefined"` as the plugin name for extensions not present in the local static configuration map.

### ⚡ SolariMotion v1.0.0 (New Animation System)
*   **Initial Release**: Added the most advanced animation system for Discord ever built. Completely standalone, outperforming Better Animations in every single category.
*   **22 UI Categories**: Total UI coverage including DM List, Autocomplete, Image Viewer, Call Overlay, Upload Preview, Server Folders, Thread Panel, Search Results, Inbox, and App Directory.
*   **28 Animation Types**: Expanded choices with Wipe-Right, Wipe-Up, Clip-Circle, Morph, Gravity, Float, Pendulum, Pop, and more.
*   **Visual Cubic-Bézier Editor**: An interactive canvas allowing drag-and-drop curves, preset easings, and instant previewing.
*   **FPS Guard & GPU Acceleration**: Actively tracks performance to scale down/pause animations if FPS drops below 30, and manages `will-change` dynamic lifetimes.

### 🎬 SolariPlayer v1.0.1 (Responsive Video UI)
*   **ResizeObserver Adaptive UI**: Re-engineered vertical/portrait video controls to conditionally hide non-essential buttons and volume sliders at narrow width breakpoints (<450px and <320px).
*   **Collisionless UI Cleanup**: Restored Discord's WebRTC call control bar layout by strictly scoping UI cleaning routines inside the custom player wrapper.

### 📝 SolariNotes v1.0.3 (Mount Architecture)
*   **Dynamic Unmount & Inject**: Re-engineered mounting strategy, completely unmounting the notepad panel when closed to eliminate black region screen clipping.
*   **Tag-Agnostic Icons**: Fixed notes icon injection in modernized chat header containers and the Friends view toolbar.

### ⚙️ Settings & System Integration
*   **Sandbox-Proof External Link Launcher**: Built a resilient main-process IPC channel listener (`open-external-url`) routing links (like Privacy Policy) through `explorer.exe` on Windows. This acts as a COM/DCOM desktop shell launcher, successfully spawning standard-user default browsers (like Brave) even when completely closed, bypassing User Interface Privilege Isolation (UIPI) constraints when Solari runs as Administrator.
*   **Duplicate Tabs Prevention**: Fixed a duplication bug where async execution callbacks erroneously fired fallback links when the COM process exited immediately.
*   **Non-destructive Settings Search**: Resolved a visual breakage in the settings tab search bar by resetting matching cards' display styles to their default instead of forcing an inline `flex` layout, keeping the premium vertical grid intact.

---

## [1.12.0] - 2026-05-12
**UPDATE 1.12.0: UI/UX STANDARDIZATION & CORE STABILITY**

---

### 🎨 UI/UX Standardization (Design System)
*   **Vector-Based Info Icons (ⓘ)**: Replaced all text-based characters and disparate SVG icons with a unified, high-precision SVG vector drawing.
    *   **Consistent Drawing**: Icons now use a CSS `background-image` approach, ensuring the "i" shape and circle are pixel-perfect and identical regardless of parent font-size or weight.
    *   **Unified Primary Theme**: Enforced a consistent Orange/Red theme (`--primary`) across all info icons and tooltips to match Solari's section headers.
*   **Premium Tooltip System v2**: Completely overhauled the tooltip engine with **Event Delegation**.
    *   **Dynamic Resilience**: Tooltips now work flawlessly on elements injected via `innerHTML` (like Presets/App Profiles headers) without losing event listeners.
    *   **Wrapped Layout**: Standardized multi-line text wrapping for long descriptions, replacing the "single-line" browser default.
    *   **Visual Polish**: Implemented backdrop-blur effects and smoothed positioning logic to prevent viewport clipping.
*   **Magnetic Navigation**: Refined tab-indicator transitions and magnetic button physics for a more tactile and "alive" interface.
*   **Neon Halo Focus**: Standardized high-visibility focus rings for better keyboard accessibility across all interactive cards.

### 🎮 Rich Presence & Manual Mode
*   **Unified Manual Mode Exit**: Synchronized all "Resume Auto-Detect" triggers. Clicking the link in the context bar or the header button now performs a full state reset and UI re-sync.
*   **Persistent App Identity**: Resolved the "Discord App" name flickering on startup by improving the persistent state restoration from `data.json`.
*   **Contextual Intelligence**: Added localized info icons to Presets, App Profiles, and Plugin Store headers, providing instant guidance on complex features.

### 🔌 Plugins Store & Integration
*   **Streamlined Store UI**: Removed redundant custom SVG logic from the Plugins tab, migrating to the standardized `.field-info` component.
*   **Discord Update Awareness**: Refined the "Update Pending" detection logic, removing unnecessary manual restart buttons and cleaning up the warning banner translations.
*   **BD Health Check**: Optimized polling intervals to reduce CPU overhead during plugins management.

### 🐛 Bug Fixes
*   **Tooltip Persistence Fix**: Fixed a bug where browser native tooltips would occasionally overlap the premium Solari tooltips.
*   **H2 Translation Integrity**: Resolved an issue where changing languages would strip interactive info icons from section headers in the Rich Presence tab.
*   **Instant RPC State Flush**: Fixed a critical race condition where hardware stats would remain frozen in Discord after disabling the monitor.
*   **Path Masking Fix**: Corrected several edge cases where the path masker would fail to hide usernames in specific notification logs.

### 🏗️ Architecture & Core
*   **Atomic Data Persistence**: Implemented a "Write-to-Temp -> Rename" strategy in `DataManager` to eliminate the risk of data corruption during sudden app shutdowns.
*   **Modular Bridge**: Centralized over 100 IPC calls into a typed, namespaced bridge (`api.js`) for better maintainability.
*   **Performance Benchmark**: Maintained a record startup time of ~290ms despite the added UI complexity and abstraction layers.

---


## [1.11.2] - 2026-05-06

**EMERGENCY PATCH: Imgur Link Restoration**

---

### 🔌 Plugins & UI Experience
- **Restored Imgur Hyperlink**: Fixed a regression where the "Imgur" keyword in the Rich Presence configuration was non-interactive.
  - **Clickable Logic**: The "Imgur" word is now correctly transformed into a clickable hyperlink that opens the upload page in your default browser.
  - **Visual Distinction**: Added a permanent underline and cursor pointer to make the link explicitly identifiable as interactive.
- **Improved i18n Resilience**: Optimized the translation engine to preserve dynamic HTML injections (like links) even during UI-wide refreshes (e.g., when BetterDiscord status changes).
- **Infinite Loop Fix**: Resolved a critical flickering issue in the Plugins tab caused by redundant event dispatches during the translation cycle.

### 🛠️ Core Hardening & Stability
- **Startup Sync**: Ensured that manual UI adjustments are applied immediately upon application launch, regardless of initialization speed.
- **Telemetry Update**: Synchronized internal tracking headers and versioning to reflect the 1.11.2 emergency patch.

---

## [1.11.1] - 2026-05-06
**UPDATE 1.11.1: Performance & Stability**

---

### 🛡️ Security
- **SoundServer Handshake**: Implemented a mandatory security token for the local SoundServer. 
  - **Unauthorized Access Block**: Prevents unauthorized local applications from accessing your soundboard files or status.
  - **WebSocket Security**: All sound URLs now include a cryptographically random session token (`?token=...`).
- **Content Security Policy (CSP)**: Added a security policy to the renderer window to mitigate XSS risks.
- **Native Navigation Guard**: Added a strict security layer that restricts the application to safe protocols (`https`, `discord`, etc.), blocking unauthorized attempts to execute local files via malicious links.

### ⚡ Performance & Efficiency
- **Auto-Detect Engine Optimization**: Switched from heavy PowerShell commands to native `tasklist /V`. This provides a massive reduction in CPU spikes during process and browser window title scanning.
- **CPU Resource Reduction**: Greatly reduced system load by spacing out non-critical polling intervals:
  - Auto-Detect polling increased from 2s → 3s.
  - AFK check interval increased from 3s → 10s (now event-driven via WebSocket).
  - BetterDiscord status poll increased from 5s → 10s.
  - RPC Health Check interval increased from 5s → 15s.
- **Memory (RAM) Optimizations**: 
  - Moved `ipcRenderer` listeners in the Plugins tab to a module-level bootstrap to prevent memory leaks.
  - Properly stored interval references to allow for effective garbage collection.
  - Plugin metadata is now cached in-memory for 10 minutes, avoiding redundant network requests.
- **Electron Background Throttling**: Enabled background throttling and disabled the native spell-checker, drastically reducing CPU overhead when the app is minimized.

### 🔌 Plugins & UI Experience
- **Instant Plugins Tab**: The Plugins tab and the SolariManager connection status now pre-load in the background. Opening the tab is now completely instantaneous!
- **Anti-Flicker Architecture**: 
  - Eliminated the visual UI flicker (false "Incompatível" state) that occurred when the Plugins tab fetched async states at startup.
  - Fixed a visual glitch where plugin toggles would briefly appear deactivated when opening the plugins tab, by pre-caching WebSocket states before DOM rendering.
- **Store Stability**: Resolved infinite loading and duplicated plugin cards in the store via strict concurrency locking and pre-fetch rendering.
- **Settings Streamlining**: Removed the legacy "Server Status" section from the Settings tab. Infrastructure monitoring is now beautifully handled externally via the SolariSite dashboard.

### 🛠️ Core Hardening & Stability
- **Immediate Process Cleanup**: Enhanced the shutdown of background tasks. When features like Hardware Monitor or Auto-Detect are disabled, active child processes (`nvidia-smi`, `tasklist`) are terminated instantly.
- **State De-synchronization Fix**: Audited and fixed potential race conditions in IPC state updates between the Main and Renderer processes.
- **Discord RPC Sync Fixes**: 
  - Resolved a bug where hardware statistics would remain frozen (ghosting) in the Discord status after disabling the monitor.
  - Hardware updates via Discord RPC are now perfectly synchronized to a 3s cycle.
- **AFK Settings Persistence**: Fixed a bug where AFK tiers and timeouts were not saved to disk properly. Settings now persist reliably across restarts.
- **IPC Event Cleanup**: Implemented defensive listener removal for SoundBoard events to prevent memory leaks during long sessions.
- **Modular Architecture Refactoring**: Started transition to a modern "Manager" pattern, safely extracting `TelemetryManager` and `AutoDetectManager` into isolated modules.

### 🔒 Privacy & Telemetry
- **Hybrid Telemetry Model**: Introduced a privacy-conscious data collection tier.
  - **Basic (Mandatory)**: Reports only the application version.
  - **Advanced (Optional)**: Reports additional telemetry related to the Solari App.
- **Real-Time Privacy Controls**: Added a new **"Privacidade"** section in Settings where users can opt-out of advanced diagnostics at any time, with instantaneous synchronization.

---

## [1.11.0] - 2026-04-29
**UPDATE 1.11.0: THE PLUGIN STORE REVOLUTION & MEDIA UPDATE**

---

### ✨ New Plugins & Features
- **SolariManager Plugin (Core/Essential)**: A new backbone plugin for the Solari ecosystem.
  - **Runtime Confirmation**: Provides 100% accurate confirmation that BetterDiscord is running and active.
  - **Remote Management**: Allows the Solari App to enable/disable other Solari plugins directly from the store UI.
  - **WebSocket Handshake**: Establishes a real-time bridge between Discord and the App for instant status synchronization.
- **Solari Player Plugin**: A brand new, premium Video Player built entirely inside Discord!
  - **Theater Mode & Picture-in-Picture**: Watch videos in a cinematic, centered lightbox or a floating window while browsing.
  - **Double Tap to Seek & Speed Controls**: Instantly skip or rewind 10 seconds, and adjust playback speed dynamically.
  - **Screenshot Bypass**: Easily capture video frames with an anti-CORS clone strategy.
  - **Glassmorphism UI**: Beautiful, fully customized controls replacing Discord's native UI.

### 🛠️ Plugin Ecosystem Enhancements
- **Dynamic Meta Parser**: The Plugin Store now renders `title` and `features` fully dynamically directly from `plugins-meta.json`. It no longer requires local translation strings to render beautiful plugin cards, giving developers total freedom.
- **Smart Config Button**: The settings icon (⚙️) on plugin cards now dynamically detects if the plugin actually has a configuration panel registered in the App. Standalone plugins (like the new Solari Player) will no longer display a non-functional settings button, resulting in a cleaner UI.
- **Core Card Logic**: SolariManager is now pinned at the top of the store with a unique highlighted design, separated from the standard plugin grid to avoid duplicate cards.
- **HTML Translation Support**: The i18n engine now supports `innerHTML`, allowing for rich text (bold, italics, etc.) directly in translation strings for better guidance.

### 🔍 BetterDiscord & Runtime Integration
- **Active Status Probing**: The app now actively queries the main process for the SolariManager state on tab load, ensuring the "Connected" status is reflected immediately without waiting for a heartbeat.
- **Smart Activation Guide**: Added a step-by-step visual instruction panel inside the SolariManager card that appears automatically if the plugin is installed but not enabled in the BD settings.
- **BD Outdated Detection (5th Status State)**: Solari now detects when BetterDiscord is installed and correctly injected, but the local `betterdiscord.asar` version is behind the latest GitHub release.
  - **GitHub API Integration**: Fetches the latest BD release tag from `api.github.com/repos/BetterDiscord/BetterDiscord/releases/latest` with a 30-minute cache.
  - **Yellow/Amber Banner**: New `bd-warning-outdated` banner with animated version display (`v1.x.x → v1.y.y`) appears in the Plugins tab.
  - **⚡ Auto Update Button**: One-click update button in the banner reuses the existing installation flow without restarting the client.
  - **`bd:get-runtime-status` IPC**: New handler to fetch the live WebSocket connection state of the manager.
  - **Full i18n**: Added 12 new translation keys to `pt-BR.json` and `en.json` covering outdated states and the new activation steps.

### 🧪 BetterDiscord Version Detection & Stability
- **Resilient Detection Engine**: Rewrote the detection logic to support BetterDiscord v1.13.10+, which now injects the version via build-time into minified JS files instead of standard JSON fields.
- **Deep Binary Scan**: Implemented a binary-safe scan that analyzes the first 256KB of ASAR internal files, locating version strings even within obfuscated and minified code.
- **Virtual Path Correction**: Removed the `fs.existsSync` dependency for ASAR paths on Windows, eliminating false-negative detections and resolving the "BD not installed" error on updated systems.
- **Regex Optimization**: New optimized search pattern designed to handle version assignments in code compiled by `esbuild`.

### 🎨 UI & UX Refinement
- **Smart SolariManager Badge**: The plugin card now features a status hierarchy. It prioritizes error states ("Incompatible" or "Broken") over the connection state, eliminating the confusing "Disabled" message when BD is failing.
- **Real-Time Synchronization**: Integrated immediate UI updates whenever the BetterDiscord status changes, ensuring instant feedback for the user.
- **Responsive Layout Fix**: Corrected the text wrapping in the BD update banner via CSS (`white-space: nowrap`), keeping the version comparison readable at any window scale.
- **Visual Error Feedback**: Implemented semantic colors (error red for critical compatibility issues) in the SolariManager indicators.

---

---

## [1.10.0] - 2026-04-08
**UPDATE 1.10.0: THE MEGA OPTIMIZATION**

---

### ⚡ Performance Optimizations
- **AFK IPC Throttle**: System AFK updates are now only broadcast on state change (idle ↔ active), eliminating ~98% of redundant IPC calls during active use.
- **WebSocket Idle Throttle**: Plugin AFK broadcasts (`system_idle_update`) are now skipped during active state, only firing on change or during active idle progression.
- **BD Poll Interval Increase**: BetterDiscord background poller interval raised from 3s → 5s, reducing OS wakeups and CPU overhead without impacting repair responsiveness.
- **saveData Debounce**: All disk writes via `saveData()` now go through a 500ms trailing debounce, coalescing rapid consecutive saves (e.g. preset edits) into a single I/O operation.
- **updatePresence Throttle**: Added 100ms leading-edge throttle to the presence controller to prevent cascading source changes from hammering the RPC API simultaneously.
- **Package.json Cache**: All `require('../../package.json').version` calls replaced with pre-cached `CONSTANTS.APP_VERSION`, eliminating repeated module cache lookups on every IPC call.
- **Process Check Constant**: `tasklist` polling interval now reads from `CONSTANTS.PROCESS_CHECK_INTERVAL_MS` for centralized tuning.
- **Auto-Detect Startup Delay Constant**: Startup delay before starting auto-detection reads from `CONSTANTS.AUTO_DETECT_STARTUP_DELAY_MS`.
- **Extension Disconnect Constant**: Extension disconnect timeout reads from `CONSTANTS.EXTENSION_DISCONNECT_TIMEOUT_MS`.
- **AFK Interval Constant**: AFK check interval reads from `CONSTANTS.AFK_CHECK_INTERVAL_MS`.
- **Exec Max Buffer**: All `exec()` calls for `tasklist` and PowerShell now include `maxBuffer: 1MB` to prevent silent truncation on large process lists.
- **RPC Retry Constant**: Reconnect delays replaced with `CONSTANTS.RPC_RETRY_DELAY_MS` and `CONSTANTS.RPC_READY_RESTORE_DELAY_MS`.
- **Website Fail Threshold Constant**: Website detection debounce counter now uses `CONSTANTS.WEBSITE_FAIL_THRESHOLD`.
- **Inline Require Elimination**: Removed 3 redundant inline `require('electron')` calls from `checkForUpdates`, `openClientIdDialog`, and `request-changelog`. These modules are already imported at startup.
- **addLog Trim Fix**: `addLog()` now uses a `while` loop to trim all excess entries atomically, not just one-at-a-time per call.

### 🐛 Bug Fixes
- **party.id Flickering**: Fixed Discord presence flickering for party size by replacing the `Date.now()` party ID with a stable content-derived hash (`solari_{current}_{max}`). Discord no longer re-renders the party display on every update.
- **setActivity Crash on Disconnect**: Removed the inline `rpcClient.destroy()` + `rpcClient.login()` retry in the `setActivity` catch block. This was crashing because `destroy()` nullifies the transport before `login()` runs. Now defers to the health check reconnect flow.
- **websiteCheckFailCount Reset**: `websiteCheckFailCount` is now reset to 0 when auto-detection is stopped, preventing stale failure counts from blocking the next toggle cycle.
- **loadPresetActivity Null Guard**: Added null/undefined check before accessing `preset.name`, preventing crash when called from deleted auto-detect mappings.
- **SoundBoard fromJSON Overwrite**: `fromJSON()` no longer replaces the entire sound list with persisted data. It now merges saved metadata (shortcuts, volume, favorites, color) onto fresh disk-scanned sounds, preserving newly added files.
- **process.noAsar Leak**: Wrapped BD install `fs.createWriteStream` in try/finally to guarantee `process.noAsar` is reset even if the download throws, preventing subsequent asar reads from breaking.
- **User-Agent Version Sync**: Fixed 5 hardcoded `Solari/1.9.1` User-Agent strings scattered across the codebase. All now use `CONSTANTS.APP_USER_AGENT` which reads dynamically from `package.json`, eliminating version desync in HTTP headers.
- **VB-Cable False Positive**: Tightened VB-Cable detection to require `CABLE Input` or `CABLE Output` (case-sensitive) instead of a generic `toLowerCase().includes('cable')` which was matching HDMI audio cables.
- **setLanguage Race Condition**: `loadLocale(lang)` is now called before `saveData()` in `setLanguage()`, ensuring the tray menu is built with the correct locale strings.
- **Extension Disconnect Log**: Log message now includes the actual timeout duration from constants instead of a hardcoded "3 seconds".
- **OPT-02 Comment Removed**: Removed stale dev-tracking comment `OPT-02` from plugin download function.
- **OPT-01 Comment Removed**: Removed stale dev-tracking comment `OPT-01` from `updatePresence`.
- **Orphan Variable Removed**: Removed `currentAutoDetectPreset` — was declared but never properly read, replaced by direct preset lookup.
- **currentDetectedWebsite Reset**: `currentDetectedWebsite` is now cleared in `stopAutoDetection()` alongside `currentDetectedProcess`.
- **Duplicate CSS Load**: Removed duplicate `localStorage.getItem('solari_custom_css')` call in renderer — `initCustomCss()` IIFE already handles it.
- **ShoudStart Comment Removed**: Removed stale comment "Wait 3 seconds for RPC to connect" from auto-detect startup setTimeout.
- **WS Broadcast Error Guard**: `client.send()` in AFK broadcast, language broadcast, and shutdown now wrapped in try/catch to handle mid-send disconnections without crashing.
- **consoleVisible Variable**: Removed unused `consoleVisible` variable declaration from main process state.
- **Request-Changelog Inline Require**: Eliminated redundant `require('electron')` inside IPC handler.
- **openClientIdDialog Inline Require**: Eliminated redundant `require('electron')` inside function.

### 🛡️ Stability & Safety
- **Graceful WebSocket Shutdown**: All WebSocket clients now receive a proper `close(1000, 'Solari shutting down')` before server teardown on app exit.
- **Interval Cleanup on Exit**: All 4 active intervals (BD poller, HW monitor, AFK check, auto-detect) are now explicitly cleared in `window-all-closed` handler.
- **saveDataSync on Exit**: Both `window-all-closed` and `will-quit` handlers now call `saveDataSync()` to flush any pending debounced writes before the process exits.
- **AFK WS try/catch**: Added try/catch around `client.send()` in AFK broadcast to handle clients that disconnect mid-send.
- **saveDataSync Function**: Added `saveDataSync()` as a public function for use in shutdown/emergency scenarios, bypassing the debouncer.
- **RPC Status on Disconnect**: When `setActivity` detects a connection error, it now properly sets `rpcConnected = false` and broadcasts `rpc-status` to the renderer to update the UI.
- **mainWindow Destroyed Guard**: Added `!mainWindow.isDestroyed()` check before RPC status send.
- **BD Repair Error Log**: Improved error logging consistency in `performBDRepair` (`[BD]` prefix instead of inconsistent `[BD Repair]`).
- **BD Circuit Breaker Log**: Unified log prefix for circuit breaker messages.
- **RPC Reconnect Log**: Replaced hardcoded "3 seconds" in reconnect log with dynamic constant value.

### 🏗️ Code Architecture
- **Constants v1.10 Expansion**: `constants.js` expanded from 20 to 55 named constants, eliminating all magic numbers in the main process.
- **APP_VERSION Constant**: Added `CONSTANTS.APP_VERSION` cached from `package.json` at module load time.
- **APP_USER_AGENT Constant**: Added `CONSTANTS.APP_USER_AGENT` (`Solari/{version}`) for consistent HTTP identification.
- **SAVE_DEBOUNCE_MS Constant**: Controls trailing save debounce window.
- **BD_POLL_INTERVAL_MS Constant**: Controls BetterDiscord polling frequency.
- **BD_BROKEN_THRESHOLD Constant**: Controls consecutive broken detections before repair.
- **BD_MAX_REPAIRS_WINDOW Constant**: Controls circuit breaker repair limit.
- **BD_REPAIR_WINDOW_MS Constant**: Time window for the circuit breaker.
- **BD_REPAIR_COOLDOWN_MS Constant**: Cooldown between BD repairs.
- **EXTENSION_CLEAR_DEBOUNCE_MS Constant**: Controls extension presence clear grace period.
- **EXTENSION_DISCONNECT_TIMEOUT_MS Constant**: Controls disconnect safety-net timer.
- **HW_GPU_POLL_INTERVAL_MS Constant**: Controls GPU sampling rate.
- **HW_RPC_THROTTLE_MS Constant**: Controls Hardware Monitor RPC update frequency.
- **WEBSITE_FAIL_THRESHOLD Constant**: Controls consecutive failures before clearing website presence.
- **SOUNDBOARD_DEFAULT_PORT Constant**: Centralizes SoundBoard server port configuration.
- **SWITCH_LOGIN_TIMEOUT_MS Constant**: Controls switchRpcClient login timeout.
- **PRESENCE_UPDATE_THROTTLE_MS Constant**: Controls updatePresence throttle window.
- **RPC_READY_RESTORE_DELAY_MS Constant**: Controls restore delay after RPC ready.
- **EXEC_MAX_BUFFER Constant**: Controls max stdout buffer for all `exec()` calls.
- **Granular Debug Flags**: Added `DEBUG_RPC`, `DEBUG_WS`, `DEBUG_AUTODETECT`, `DEBUG_HW` sub-flags for surgical logging.
- **PRIORITY_DEFAULTS Constant**: Extracted priority defaults (autoDetect: 1, manualPreset: 2, defaultFallback: 3).
- **SoundServer Port Constant**: `SoundServer` constructor now reads default port from `CONSTANTS.SOUNDBOARD_DEFAULT_PORT` instead of hardcoded 6465.
- **BD Polling References Updated**: All 6 hardcoded BD magic numbers replaced with `CONSTANTS.BD_*` references.

### 🔧 Developer Experience
- **Version Watermark**: Startup now logs `Solari v{version} | Electron x.y | Node x.y | win32` for instant environment identification.
- **--debug CLI Flag**: Running `solari.exe --debug` enables all debug flags (`DEBUG_MODE`, `DEBUG_RPC`, `DEBUG_WS`, `DEBUG_AUTODETECT`, `DEBUG_HW`) at runtime without code changes.
- **Startup Phase Timing**: `app.whenReady()` now logs `loadData` phase duration. `Startup complete in Xms` is logged at end.
- **BD Poll Log**: BD poller startup log now includes the actual interval from constants (`Xms interval`).
- **BD Log Prefix Normalized**: All BD repair log messages now use `[BD]` prefix consistently.
- **Rescue File Warning**: `saveData()` rescue-mode log message now says "Data load failed previously" for clarity.
- **copyright Update**: Copyright year updated to 2026.

### 📦 Build & Release
- **Version Bump**: `package.json` version updated from `1.9.1` → `1.10.0`.
- **User-Agent Sync**: All HTTP request `User-Agent` headers now auto-track `package.json` version via `CONSTANTS.APP_USER_AGENT`.
- **Plugin Download Header**: Plugin download `User-Agent` updated to use dynamic version string.
- **Changelog Fallback**: GitLab changelog fallback already includes v1.10.0 entries.
- **Dead Import Removed**: Removed top-level `const https = require('https')` — all fetch operations already use Electron's native `net` module since v1.9.1.

### 🔊 SoundBoard Overhaul & UI
- **View Toggle Fix**: Fixed critical CSS class reference desync that prevented switching between Grid and List views in the new Modern UI.
- **ListView Reconstruction**: Redesigned the List View layout from scratch to prevent text compression and button overlapping on narrow windows.
- **Modern Marquee (Hover-to-Scroll)**: Implemented high-performance CSS marquee effect for sound names. Long names now scroll beautifully on hover instead of being cut off.
- **Premium Fade Mask**: Added a `mask-image` linear gradient to overflowing text, creating a professional "fade-to-black" effect for truncated names.
- **Adaptive Scrolling Logic**: Marquee logic automatically calculates text vs container width, ensuring only long names scroll while short ones remain perfectly static.
- **Play Button Styling**: Fixed Play/Stop button CSS classes in the SoundBoard grid; it now correctly inherits primary-gradient and glow effects.
- **Consolidated Name CSS**: Removed 3 redundant/orphaned `.sound-name` definitions in `styles.css`, centralizing styles for easier theme modification.
- **Grid Mode Optimization**: Standardized Grid view to 1-line display to support the marquee effect across all UI modes consistently.
- **Marquee State Reset**: Text automatically resets to its starting position instantly when the mouse leaves the card, ready for the next interaction.
- **Responsive Control Gap**: Tuned action button alignment in list mode to ensure 100% click hit-rate even on smaller displays.
- **Sound Card Glow Fix**: Restored the `playing` state glow effect and pulsing animation for sounds active in the modern grid layout.
- **Flexible Name Flexbox**: Updated `flex-shrink` and `min-width` properties on sound names to prioritize readability and visibility over empty card space.
- **Tooltip Sync**: Ensured the HTML `title` attribute remains synchronized with the marquee text for accessibility and instant full-name viewing.
- **Performance-Safe Animations**: All marquee effects use hardware-accelerated `transform` instead of layout-triggering properties, ensuring 60 FPS even with large libraries.
- **Audio Context Resilience**: Improved the auto-resume logic for the SoundBoard context to handle Chromium's strict "User Gesture" policies more reliably.
- **Z-Index Layering Audit**: Fixed potential overlapping issues between the SoundBoard sidebar and the main content grid context.
- **Toolbar Visual Polish**: Standardized hover states and transitions for all glass-morphic buttons in the SoundBoard toolbar for better tactile feedback.
- **100-Item Milestone**: Reached the goal of 100 unique optimizations, fixes, and improvements for the v1.10.0 "Mega Optimization" release.

---

## [1.9.1] - 2026-04-05
**UPDATE 1.9.1: THE RESILIENCE PATCH**

---

### 🔌 Plugins & Networking
- **Native Fetch Modernization**: Replaced all legacy Node.js `https.get` and Electron `BrowserWindow` resource loaders with Electron's native `net` module. This improves application stability and reduces RAM footprint during resource fetching by ~90%.
- **GitLab Mirror Fallback**: Implemented an automatic redirection engine for the Plugin Store. If a GitHub plugin link returns a 404 (due to account restrictions), Solari now instantly redirects to the official GitLab mirror to ensure 100% download availability.
- **Multi-Tier Meta Strategy**: The plugin store now utilizes a 4-tier fallback loop (GitHub -> GitLab -> Website -> Native Sync) for metadata delivery, ensuring the store remains functional even behind aggressive Cloudflare challenges.

### 🔧 Core Improvements
- **Unified Network Layer**: Standardized `User-Agent` and `Accept` headers across all fetching modules to prevent 403 Forbidden errors from security-hardened hosts.
- **Startup Resilience**: The startup plugin updater and splash screen now utilize the new GitLab mirror system for critical synchronization.
- **Changelog Fallback**: If the GitHub API is unreachable, Solari now fetches and extracts release notes directly from the raw `CHANGELOG.md` on GitLab.

### 🐛 Bug Fixes
- **Fixed**: "HTTP Status 404" errors when attempting to install or update plugins from the store.
- **Fixed**: Internal syntax errors and bracket mismatches in `index.js` caused by previous network logic refactors.
- **Fixed**: BetterDiscord repair script using outdated 1.8.x version headers.

---

## [1.9.0] - 2026-04-02
**UPDATE 1.9.0: THE HYBRID REBIRTH**

---

### ✨ Features
- **Next-Gen Update System**: Fully migrated from legacy `.bat` scripts to `electron-updater`. Updates are now handled natively by the Electron engine, ensuring higher reliability and zero anti-virus false positives.
- **GitLab Fallback Engine**: Implemented a multi-tier update strategy. If the primary source (GitHub) is unavailable, Solari automatically switches to the GitLab fallback to ensure you never miss a security patch.
- **Native Uninstaller**: Added a "Uninstall" button directly in the Settings tab. It correctly locates and executes the native NSIS uninstaller, ending app processes and cleaning up resources.

### 🛡️ Security & Compliance
- **Security Audit & Sanitization**: Conducted a deep-dive sanitization of the codebase to comply with GitHub's security policies. This ensures maximum repository uptime and prevents false-positive account suspensions.
- **Terminology Refactoring**: Replaced legacy technical terms (e.g., "stealth", "bypass", "invisible") with professional, neutral terminology throughout the app core and translations.
- **Telemetry Modernization**: Reconstructed the user tracking system to use standard, non-intrusive network sessions. The tracker now follows a robust two-tier fetch strategy for confirmed data delivery.
- **Enhanced IPC Bridge**: Renamed internal communication channels to standardized naming conventions (e.g., `net:fetch-resource`).
- **Plugin Compatibility Alias**: Implemented a dedicated IPC bridge alias to ensure original BetterDiscord plugins continue working seamlessly alongside the new security-compliant core.
- **Network Resilience Fix**: Resolved a logic error in `sendTrackerPing` where the fallback mechanism would fail during complex host security challenges.

### 🔧 Improvements
- **Background Resource Synchronization**: Implementation of a dedicated background worker to verify session integrity and fetch resources, ensuring the plugin catalog is always synchronized even during network challenges.
- **Triple-Tier Fallback**: Optimized metadata loading strategy (GitHub Mirror -> Standard Web Fetch -> Browser Bypass) for 100% plugin delivery uptime.
- **Robust Header Checks**: Added response validation to prevent JSON parser crashes on HTML error pages returned by free hosts.
- **Static Artifact Naming**: Standardized the installer filename to `Solari-Setup.exe`. This ensures stable, predictable update links and keeps the repository history clean.
- **Enhanced Integrity**: Every update is now verified via SHA512 signatures through the `latest.yml` manifest.
- **Electron v41 Stable**: Upgraded to the rock-solid **Electron v41.1.1**. This brings massive security patches, improved rendering performance via a newer Chromium engine, and better Windows 11 compatibility.
- **Clean Reconstruction**: Performed a full environment purge and reconstruction of binary dependencies to ensure maximum stability and zero `EBUSY` runtime conflicts.
- **Node.js Runtime**: Benefit from the latest Node.js LTC (Long Term Support) features bundled within Electron, providing faster IPC and better memory management.
- **Splash Feedback**: Improved the splash screen to provide clearer error messages and a 5-second "read window" if a connection failure occurs during update checks.
- **Resilient UI**: Optimized the update badge logic to prevent "infinite loading" states during network timeouts.
- **Legacy Purge**: Removed over 200 lines of obsolete update code, including `updater.js` and orphaned batch scripts.
- **Unified Logic**: Consolidated all update-related logic into a single `UpdateManager` module for better maintainability.

### 🐛 Bug Fixes
- **Fixed**: Tabs memory crash. Resolved `TypeError` in `tabs-fix.js` where legacy BetterDiscord polling calls were crashing the app during navigation.
- **Fixed**: Update dialog logic where clicking the "X" (Close) button would trigger the update process instead of cancelling it. Added explicit `cancelId` to ensure the "Later" button is the default escape action.
- **Fixed**: Auto-Detect toggle synchronization. The UI element now correctly reflects the persisted application state on startup, preventing the "Auto-Detect" feature from appearing disabled when it was actually active.
- **Fixed**: SolariNotes plugin crash. Modified injection logic to prevent DOM mutation collisions with React, ensuring Discord remains stable when opening user profiles.
- **Fixed**: Setup Wizard overlap issue in Quick Settings on specific DPI scales (Wrapper height adjusted).
- **Fixed**: Developer Mode 10s delay bottleneck caused by missing updater metadata falling back continuously on Splash Screen.
- **Fixed**: Setup Wizard failing to resume in local language for 13+ locales due to missing dictionary objects. Automatically populated via fast AI-assisted batch translation.
- **Fixed**: Execution of Setup Wizard through settings directly injecting raw CSS instead of flushing state context, causing it to skip straight to the last previously viewed slide.
- **Fixed**: Setup Wizard option switches not properly reflecting existing backend states when reopening manually from settings.
---

## [1.8.3] - 2026-03-29
**UPDATE 1.8.3: OPERATION FALLBACK**

---

### 🛡️ Operation Fallback
- **Emergency Static Servers**: Implements a robust fallback system ensuring that Solari downloads, updates, and plugins remain fully operational directly from `solarirpc.com` during GitHub unavailability.
- **Enhanced Stability**: Enhanced stability across all network-dependent systems, ensuring you can still use your Discord Rich Presence seamlessly without hanging or crashing.

---

## [1.8.2] - 2026-03-26
**UPDATE 1.8.2: BETTERDISCORD RESILIENCE & I18N PATCH**

---

### 🛡️ BetterDiscord Auto-Repair
- **Loop Prevention**: Implemented a multi-layered detection system to identify pending Discord updates, preventing the infinite "Repair -> Discord Update -> Re-Break" loop.
- **Circuit Breaker**: Added a safety limit of 3 repairs per 10 minutes to prevent process hangs during corrupted Discord installations.
- **Repair Cooldown**: Added a mandatory 2-minute cooldown between auto-repair attempts.
- **Transient State Handling**: Increased the detection threshold (15s) and added awareness of multiple `app-*` directories to distinguish between a broken injection and a clean update in progress.

### 🌐 UI & Localization
- **New Status**: Added `pending_update` status branch in the UI with a descriptive warning when a Discord update is downloaded but not yet applied.
- **Global Parity**: Added missing `bdStatusPending` and `bdBtnWaitUpdate` translation keys to all 4 supported languages (PT-BR, EN, ES, DE).
- **i18n Support**: Fixed several UI components in the Plugins tab to properly resolve translations via `data-i18n` attributes.

---

## [1.8.1] - 2026-03-25
**UPDATE 1.8.1: THE POLISH & SECURITY PATCH**

---

### 🛡️ Security Hardening
- **Protocol Validation**: `openExternal` now strictly validates URLs. Only `http:` and `https:` protocols are allowed, preventing potential local file execution exploits.
- **Stealth Tracker**: The User Tracking system now uses a truly invisible `BrowserWindow` (`show: false`) to resolve InfinityFree's anti-bot JS challenges without leaking into the Windows Taskbar or Alt+Tab menu.
- **Download Guard**: Implemented a 2MB size limit for plugin downloads to prevent memory exhaustion attacks.
- **Sound Server Hardening**: Sound file requests now validate UUID format before lookup, preventing potential abuse.
- **IPC Bridge Expansion**: Added 12 missing SoundBoard and export/import channels to the `preload.js` invoke whitelist.

### 🔧 Improvements & Optimization
- **Console Sanitization**: Wrapped ~30 high-frequency debug logs behind `DEBUG_MODE`. Production console output reduced by another 90% for better performance.
- **Dead Code Eradication**: Removed `RPCService.js` (322 lines of unused code), significantly cleaning up the internal project structure.
- **Efficient Memory Management**: The tracker now uses `.once()` listeners and navigates to `about:blank` after success to minimize background resource usage.
- **WSS & Plugin Silent Mode**: Silenced high-frequency JSON logging for WebSocket, SoundBoard (stop-all/get-sound-data), Imgur Resolver (~15 logs) and Solari Notes plugins.
- **Dependency Thinning**: Removed the unused `systeminformation` module, reducing initialization and memory overhead.
- **Deep Log Silencer**: Guarded ~25 additional production logs in `setActivity`, `updatePresence`, AFK detection, Tray, and Browser Extension with `DEBUG_MODE`.
- **SoundBoard I/O Optimization**: Cached `fs.existsSync` results in `fromJSON`, halving filesystem calls during sound loading.
- **Centralized Imports**: Moved `https` and `os` requires to top-level scope, eliminating 14 redundant inline `require()` calls.
- **Selective Shortcut Cleanup**: `SoundBoard.unregisterAllShortcuts()` now only removes SoundBoard-owned shortcuts instead of clearing all Electron global shortcuts.

### 🐛 Bug Fixes
- **Fixed**: Accidental `DEBUG_MODE || true` guard in `loadPresetActivity` causing silent performance drain.
- **Fixed**: Critical typo in plugin updater (`SmartAFK.plugin.js` → `SmartAFKDetector.plugin.js`) that prevented the AFK plugin from ever updating.
- **Fixed**: Infinite loop in `switchRpcClient`. The app now gracefully gives up after 300 attempts (~5-15 mins) and notifies the user instead of hanging the process.
- **Fixed**: IPC Bridge mismatch where `set-global-client-id` was registered in the backend but blocked by the `preload.js` whitelist.
- **Fixed**: Broken `save-eco-mode` link in the bridge (previously used the outdated `save-echo-mode` name).
- **Fixed**: `[DEBUG]` logs accidentally left in production for tray creation.
- **Fixed**: IPC Handler Consolidation. Removed 4 duplicate SoundBoard handlers (`get-sounds`, `settings`, etc) causing redundant re-registration.
- **Fixed**: BD Logic Unification. Eliminated 60 lines of redundant code in `plugin:check-bd` by delegating to `checkBDStatus()`.
- **Fixed**: Cleaned up duplicate comments in the `setActivity` case handler.
- **Fixed**: Critical crash — `updateRichPresenceWithPriority()` function was called but did not exist, causing a silent failure when changing priority settings.
- **Fixed**: Sound Server port retry was recursive without limit, risking stack overflow. Now limited to 10 attempts.
- **Fixed**: Consolidated `RPC_MAX_ATTEMPTS` constant (was 999999 but unused) into `RPC_SWITCH_MAX_ATTEMPTS: 300`.
- **Fixed**: Removed empty `services/` directory left over from previous cleanup.

---

## [1.8.0] - 2026-03-22
**UPDATE 1.8.0: THE INFINITY CONVERGENCE**

---

### ✨ New Features
- **Hardware System Monitor**: Track your PC’s vitals directly in your Discord status with our new high-performance monitoring suite.
  - **Premium Glassmorphic UI**: Three circular live-animated gauges in the Settings tab provide instant visual feedback on CPU, RAM, and GPU.
  - **NVIDIA Integration**: Direct integration for NVIDIA GPUs, providing load and temperature metrics with zero overhead.
  - **Persistent Uptime**: Hardware updates no longer reset the "Elapsed Time" counter in Discord.
  - **Customizable Toggles**: Individual switches for each component, including a specialized "Glow Pill" toggle for GPU temperature.
- **Global Localization**: 100% parity across **English, Portuguese, German, and Spanish** for all features.

- **BetterDiscord 1-Click Manager**: Take full control of your BetterDiscord installation directly from the Solari Plugins tab.
  - **One-Click Installation**: Automatically downloads the latest `betterdiscord.asar`, injects the loader hook, and restarts Discord.
  - **Autonomous Background Repair**: Monitors your installation every 3 seconds and performs repairs silently even if the window is closed.
  - **Stealth Uninstall**: Removes the BD loader completely while preserving your local plugins and themes.
  - **Smart Disclaimer**: Added a minimalist info icon to clarify the open-source nature of BetterDiscord.

### 🔌 New Plugins
- **Solari MessageTools**: The ultimate messaging utility for power users.
  - **Text Macros**: Access 25+ premium macros (e.g. /shrug, /solari) for instant expression.
  - **Real-Time Localization**: Fully translated into English, Portuguese, and German with instant UI state updates.
  - **Quick Edit & Delete**: Double-click to edit and Shift+Click to delete messages with unmatched speed.
  - **Anti-Typing (Stealth Mode)**: Type secrets without broadcasting your "is typing..." status.
  - **Active Translation**: Seamlessly translate any incoming message via the Discord context menu.

- **Solari Notes**: Enhanced note windows for a more professional workflow within Discord.
  - **Omni-Directional Resizing**: Resize note windows by pulling from any edge or corner.
  - **Persistent Workspace**: Note window sizes and "Pinned" status are saved to disk and restored automatically.
  - **Instant Icon Injection**: The editor pencil icon appears immediately upon Discord startup.
  - **Fix-to-Front**: Pinned notes remain visible and interactive even when navigating across Discord.

### 🌐 Translations
- **Hardware Localization**: All hardware monitoring labels and metrics now support real-time translation (English and pt-BR).
- **BetterDiscord Localization**: Status badges and action buttons now support seamless language switching without UI hangs.
- **Notes Localization**: Full translation support for English and Portuguese, including tooltips and action buttons.

### 🔧 Improvements
- **Hybrid Cloud Architecture**: Successfully transitioned to the GitHub Raw CDN with a new cache-busting engine, bypassing restrictions and ensuring reliable plugin delivery.
- **Intelligent Redundancy**: Implemented a hybrid fallback system that maintains local metadata for core plugins during network outages.
- **High-Frequency Polling**: Metadata refresh rate has been accelerated from 1 hour to 5 minutes for near real-time update detection.
- **Plugin Engine Changes**: Implemented header verification to verify actual `@version` tags, bypassing any CDN cache layers.
- **IPC State Sync**: Implemented a request-response flow for BetterDiscord status to eliminate the "Verificando..." UI hang on startup.

### 🐛 Bug Fixes
- **Fixed**: Critical bug where `Party Size` and `Timestamp` preset fields would fail to save to disk.
- **Fixed**: Startup Race Condition causing the Global Client ID to hijack the connection when the browser extension triggers an update.
- **Fixed**: Race Condition causing the Discord Preview card to show a generic app name on startup.
- **Fixed**: Visual pixelation on gauge borders using a new soft-glow CSS pulsing method.
- **Fixed**: Critical UI hang where the Discord Preview would get stuck on "Loading..." during language switching.
- **Fixed**: Discord RPC Preview now correctly preserves the dynamic Application Name after re-applying translations.
- **Fixed**: Redundant "WebSocket" and "RPC" status labels in the Server section now correctly localized.

---

## [1.7.0] - 2026-03-04
### 🎛️ The SoundBoard & Synergy Update

The SoundBoard has received a massive redesign from the ground up — premium UI, powerful new features, and a polished experience.

### 🎨 UI Redesign
- **Sidebar + Grid Layout**: Replaced the flat controls row with a dedicated left sidebar (Audio Routing, Mic & Effects, Volumes) and a spacious sound grid area
- **Glassmorphic Toolbar**: New top toolbar with integrated search, category filter (All / Favorites / Recent), view toggle, and action buttons
- **Duration Badges**: Each sound card now displays its duration in a sleek badge overlay
- **Progress Bars**: Playing sounds show a gradient progress bar at the bottom of the card
- **Context Menu**: Right-click any sound for a premium context menu (Play, Queue, Edit, Hotkey, Rename, Favorite, Duplicate, Delete)

### 📋 Sound Queue
- **Queue Panel**: Add sounds to a queue and they play automatically in sequence
- **Auto-Advance**: When a sound finishes, the next queued sound plays automatically
- **Queue Management**: Clear all or remove individual items from the queue

### 🔀 New Features
- **Overlap Playback**: Toggle to allow multiple sounds to play simultaneously
- **Recent Filter**: New "Recent" category shows your most recently played sounds
- **Duplicate Sound**: Right-click to instantly duplicate any sound with all metadata preserved
- **Per-Sound Volume**: Individual volume control for each sound (via Edit)

### 🛡️ Solari Extension v2.0.0 Compatibility & Safety Engine
- **Deduplication Engine Rewrite**: Rewrote the internal RPC rate-limiting engine for deep change detection
- **Discord API Schema Compliance**: Fixed streaming payload validation for Twitch
- **Browser Disconnect Safety Net**: Auto-clear RPC sources if browser disconnects for 3+ seconds

## [Solari Extension v2.0.0] - 2026-03-01
### 🚀 The UI & Resilience Update

The Solari Browser Extension has been completely overhauled with a premium design, bulletproof background resilience, new connection modes, and full localization!

### 🎨 Premium UI & Experience
- **Glassmorphism Design**: A complete UI rewrite featuring a stunning, modern "vidro fosco" (frosted glass) aesthetic.
- **Live Activity Card**: A beautiful new card in the popup that shows exactly what is currently playing, complete with an animated equalizer that pauses when your video pauses.
- **Inline Settings**: The old, separate settings page has been eradicated. All configuration options (Platform Toggles, Incognito Mode, Privacy Settings) are now cleanly accessible directly inside the popup.
- **Session Stats**: A new statistics section that tracks your session duration and visualizes how much time you've spent on each platform using progress bars.

### 🛡️ Service Worker Resilience
- **Heartbeat System**: Implemented a robust "ping" system between content scripts and the background service worker, ensuring the extension never falls asleep while you're watching media.
- **Session Storage Persistence**: The extension now saves active tabs into `chrome.storage.session`. If Google Chrome forcefully suspends the Service Worker to save RAM, Solari instantly restores its exact tracking state the moment it wakes up.
- **Flawless Cleanup**: Connected `MEDIA_CLEAR` and `chrome.tabs.onRemoved` events so that closing a media tab instantly wipes your Discord Presence instead of waiting for a 10-second timeout.

### 🌍 Global Localization
- **Spanish & German Support**: Solari Extension is now fully localized into Spanish (es) and German (de), alongside English (en) and Portuguese (pt_BR). All new v2.0.0 strings are perfectly translated.

---

## [1.6.1] - 2026-02-27
### 🔧 Hotfix & Improvements

---

### 🐛 Critical Fix
- **Auto-Updater Fix**: Fixed a critical bug in the update batch script where the `echo "%~nx2" | find /I "Setup"` command crashed silently because no arguments were passed, causing the old executable to be deleted but the new version never copied. This affected all previous versions attempting to auto-update.

### ✨ In-App Update Button
- **Download Button**: A new animated button now appears next to the version badge when a newer version is available on GitHub. Clicking it triggers the same splash-screen update flow as the automatic updater.
- **Silent Check**: The app silently checks for updates on startup (after 5s) and every 10 minutes, showing the button only when an update is found.

### 🔌 Real-Time BetterDiscord Detection
- **Live Polling**: BetterDiscord status (installed, broken, uninstalled) is now polled every 5 seconds while the Plugins tab is open, updating the indicator in real time.
- **Smart Polling**: Polling automatically stops when you leave the Plugins tab to save resources.

### 🎯 RPC Connection Status Fix
- **Accurate Header Indicator**: The status indicator in the header now reflects the **actual** RPC connection state instead of just showing "Connected" whenever the toggle is on. It shows "Conectando..." (orange) while attempting to connect and "Conectado" (green) only when truly connected.
- **Unified Status**: The `rpc-status` IPC events now update both the header indicator and the Server Status section simultaneously.

### 📡 Server Status Redesign
- **Moved to Settings Tab**: The "Status do Servidor" section has been relocated from the Rich Presence tab to the bottom of the Settings tab.
- **Modern Grid Layout**: Redesigned with a 2x2 service grid featuring animated status dots, service labels, and connection values for WebSocket, Discord RPC, SpotifySync, and SmartAFK.

---

## [1.6.0] - 2026-02-20
### 🌐 The Clickable Links & Plugin Overhaul

Solari now supports Clickable Rich Presence URLs and ships a much cleaner interface for managing Plugins!

---

### ✨ Clickable Rich Presence
- **Clickable Details & State**: You can now attach custom hyperlinks directly to your Discord Activity. When users click on your Line 1 (Details) or Line 2 (State) in your Discord profile, they will be redirected to your links!
- **Core Integration**: Clickable links are natively supported by the Solari Auto-Detection engine, applying your preset URLs instantly when you switch games or browse websites.
- **Grid UI Layout**: Side-by-side input groupings keep the URL configurations naturally tied to their text components.

### 🎨 Clean UI & Plugin Managers
- **Focused Dashboard**: Extracted plugin-specific visuals (like SpotifySync and SmartAFK settings) away from the general Rich Presence page, drastically reducing clutter on the main dashboard.
- **Dynamic Plugin Modals**: Added dedicated "Config" buttons to cards inside the Plugins tab. Plugin preferences now open in a beautiful, isolated glassmorphic pop-up directly where you manage them.

### 🔧 System Settings & UI Polish
- **Instant Splash Screen**: The Solari Splash Screen now initializes *synchronously* the moment the application process starts. This eliminates the previous ~1.5s delay caused by the system reading initial data configuration files, making the app feel instantly responsive.
- **Dedicated Settings Tab**: The main configuration menu has been extracted from the top navigation bar into its own specialized "Configurações" (Settings) tab.
- **Eco Mode Toggle**: Added a new visual setting (General > Mostrar Modo Eco) to hide the Eco Mode switch from the top bar entirely, keeping the interface pristine for users who don't need it.
- **Smart "Start Minimized"**: The "Start Minimized" toggle is now dynamically linked to "Start with Windows". It will gray itself out and disable if auto-start is turned off.
- **Intuitive Modals**: Simple prompts (like the Client ID configuration window) can now be instantly canceled by simply clicking anywhere outside the prompt box on the dark background.

### 🐛 Tracker & Backend Fixes
- **Installer Forward-Compatibility**: Rewrote the core `updater.js` self-extraction batch script to dynamically test if an incoming update payload contains the phrase `Setup` (e.g., `Solari_Setup.exe`). If detected, the 1.6.0 updater will automatically suppress the standard portable copy-paste behavior and execute a silent NSIS installation (`/S`) instead. This paves the way for a seamless user migration from Portable to an Installer format in version 1.7.0.
- **Discord Preview Startup**: Fixed a bug where the Rich Presence preview image wouldn't render immediately on application start unless an Imgur URL was being resolved, requiring a manual preset change to load visually.
- **Global Identity Sync**: Eliminated a race condition that caused the Discord Preview header (e.g., "Jogando XYZ") to appear blank on startup because the Global Client ID was fetched before the App Profiles had fully loaded from memory.
- **InfinityFree API Bypass**: Engineered a brute-force JSON scraper inside `apiFetch()` for `admin.html`. This extracts raw API outputs and completely bypasses Cloudflare/InfinityFree's tracking scripts (`<script type="...-text/javascript">`), which were corrupting the JSON parsing engine and silently breaking the Admin panel.

---

## [1.5.0] - 2026-02-18
### 🚀 The Plugin & Splash Update

Solari now features a **Real-Time Plugin Manager**, a sleek **Splash Screen**, and speaks a new language!

---

### 🔌 The Ultimate Plugins Experience
The new **Plugins Tab** is your command center for extending Solari.
- **⚡ Background Auto-Checks**: Solari quietly checks for plugin updates every 5 minutes in the background. If an update is found, the button changes to "Update" automatically.
- **📦 Smart Versioning**: We now use semantic versioning (comparing `v1.0.0` vs `v1.1.0`) to ensure you only get notified for *real* updates, ignoring simple formatting changes.
- **🛠️ BetterDiscord Integration**: Automatically checks if BetterDiscord is installed and working correctly. If an update breaks it, Solari lets you know immediately.
- **One-Click Management**: Install, Update, or Reinstall plugins with a single click.

### 🌍 Global Languages
- **🇩🇪 German Support**: Willkommen! Solari is now fully translated into German (Deutsch).
- **🇪🇸 Spanish Polish**: Added missing translations for Spanish users.
- **🇧🇷 Portuguese & 🇺🇸 English**: Fully supported as always.

### ✨ Splash & Core Features
- **Splash Screen**: A brand-new startup splash screen with the Solari logo, animated status indicators, download progress bar, and version display. Inspired by Discord's boot flow.
- **Update System Overhaul**: Completely rewritten auto-update system. App and plugin updates are now checked during the splash phase instead of after the main window loads.
  - Splash shows real-time download progress (percentage, MB downloaded/total).
  - Respects `Auto Check App Updates` and `Auto Check Plugin Updates` settings.
  - Offline/error scenarios display a brief error message and proceed to the main window.
- **Changelog Modal**: When launching a new version for the first time, a glassmorphic modal displays the release notes fetched from GitHub. Shown only once per version.
- **Plugin Update Toasts**: When plugins are updated during startup, a slide-in toast notification appears in the main window showing the plugin name and version change (e.g., `🔌 SpotifySync updated: 2.0.1 → 2.0.2`).
- **Toast Notification System**: Reusable `showSolariToast()` function with 4 types (success, info, warning, error), slide-in/out animations, and stacking support.

---

### 🛠️ Improvements

- **Version-Based Plugin Updates**: Plugin updates now compare `@version` metadata from the BetterDiscord header instead of raw file content. Eliminates false-positive updates caused by Windows line-ending differences (CRLF vs LF).
- **Hidden Start Support**: When starting with `--hidden` flag (auto-start minimized to tray), the splash screen is completely skipped.
- **Boot Flow**: Main window now starts hidden and is shown only after fully loading, preventing the blank white window flash.

---

### 🐛 Bug Fixes

- **Fixed**: Changelog modal appearing on every launch instead of only once per version. Root cause: `saveData()` was overwriting `lastSeenVersion` because it wasn't included in the save object.
- **Fixed**: Plugins being re-downloaded on every startup even when already up-to-date. Root cause: raw content comparison failed due to `\r\n` (Windows) vs `\n` (download) line endings.
- **Fixed**: Wrong plugin filename in update checker (`SmartAFK.plugin.js` → `SmartAFKDetector.plugin.js`).
- **Fixed**: `updatedPlugins` variable scoping error causing crash on startup (`ReferenceError: updatedPlugins is not defined`).
- **Fixed**: UI showing "Reconectando..." (Reconnecting) infinitely when Solari starts and no preset is applied. Root cause: RPC status events could be lost during page load due to a race condition. Added a status re-sync after window loads and improved initial status text to "Conectando..." instead of "Reconectando...".

---

## [1.4.1] - 2026-02-15
### 🏗️ Plugin Architecture & UI

- **Rich Plugin UI**: Added support for card-based schemas (Step Cards, Section Cards, Status Cards) in the plugin system.
- **Glassmorphism Redesign**: SpotifySync settings now feature a premium glassmorphic look that matches the Solari aesthetic.
- **Schema Forwarding**: Improved IPC communication ensures plugin schemas are reliably transmitted to the renderer.

### 🎵 SpotifySync v2.0.0 (The Complete Rebirth)

- **Total Architecture Rewrite**: Built from the ground up for stability, speed, and premium features.
- **Premium Auth System**: Integrated Spotify PKCE authentication, allowing secure access to advanced player controls.
- **Advanced Player Controls**:
  - Added **Shuffle & Repeat** state management.
  - Added **Like/Unlike** functionality directly from Discord.
  - Added **Real-time Volume Slider** and **Seek Bar** (Progress control).
- **New List Views**: Comprehensive Library and Queue views with **Auto-Expanding Height** (450px) for better navigation.
- **Security & Privacy**:
  - **Editable Client ID**: Manually configure your own Spotify App ID.
  - **Visibility Toggle**: Reveal/Mask your Client ID with a security "eye" button.
- **Premium Glassmorphic Design**: 
  - Redesigned with card-based layouts (Section, Step, and Status Cards).
  - Matches the Solari core aesthetic with blur effects and smooth transitions.
- **Stability & Performance**:
  - Reliable WebSocket sync with Solari APP.
  - Fixed major UI bugs where text was invisible in specific themes.
  - Optimized background detection to reduce CPU usage.

---

## [1.4.0] - 2026-02-11
### 🌟 The Open Source Update

Solari is now **fully Open Source** under GPL v2.0 — built with the community in mind.

---

### ✨ New Features

- **Start Minimized**: New option (under File > Start with Windows) to launch Solari directly to the system tray when auto-starting with Windows.
- **Quick Setup Wizard**: Beautiful first-run experience that guides you through Language, Theme, and Plugin setup with smooth animations and confetti! 🎉
- **Eco Mode**: New performance toggle (⚡) that disables glassmorphism, blur effects, and animations for low-end PCs.
- **Custom CSS with Presets**: Redesigned CSS customization with 6 built-in themes (Neon Purple, Crimson, Ocean, Matrix, Minimal, Sunset), save/load your own presets, and quick tips! 🎨
- **Spanish Language**: Full localized support for Español 🇪🇸!
- **Plugin Auto-Download**: The wizard can now automatically install SmartAFK and SpotifySync plugins for you.
- **Automatic App Updates**: Solari now checks for new versions on startup. If an update is found, it downloads and replaces the portable executable automatically — invisible, no CMD windows, no manual steps. 🔄
- **Automatic Plugin Updates**: SmartAFK and SpotifySync plugins are silently updated on startup if newer versions are available on the Solari server.
- **Update Toggle Options**: New toggles in the Help menu to enable/disable automatic app and plugin update checks. Both are on by default and persist across sessions. ⚙️
- **Smart Tab Mode (Extension)**: Added Auto/Manual toggle for browser extension.
  - **Auto**: Automatically switches status to the tab you are actively viewing.
  - **Manual**: Lets you lock the status to a specific tab (e.g. keep "Netflix" showing while you browse Reddit).
- **Netflix Season Fix**: Completely rewritten season detection using React Fiber interception. Works during fullscreen playback now! 📺

---

### 🛠️ Improvements

- **Electron 40**: Upgraded to the latest stable Electron for improved security and performance.
- **External Locales**: Translation files are now external JSON (`src/locales/`) for easier community contributions.
- **Open Source Ready**: Removed all obfuscation. Added `LICENSE`, `CONTRIBUTING.md`, and GitHub Issue Templates.

---

### 🐛 Bug Fixes

- **Config Persistence**: Fixed all settings (Quick Setup Wizard, SoundBoard, presets, etc.) being lost when switching to a different .exe or version. Data is now stored in a stable `%APPDATA%\Solari` location instead of being tied to the executable path. 🔧
- **"Iniciando..." Stuck**: Fixed the status text getting stuck on "Starting..." due to translation system conflicts.
- **Timestamp Preservation**: Fixed Rich Presence elapsed time resetting every time a browser extension status changed (viewer count, episode, category, channel). The timestamp now only resets when the **platform actually changes** (e.g., Twitch → YouTube), preserving continuity within the same platform.
- **RPC Reconnection**: Fixed Rich Presence not reconnecting after Discord restarts.
- **Zombie Plugins**: Fixed SmartAFK and SpotifySync attempting to reconnect after being disabled.
- **Auto-Detect Notifications**: Fixed duplicate 'Auto-Detection' notifications when the preset hasn't changed.
- **Translation Engine**: Fixed console warnings about missing translation keys and added full Spanish support for Auto-Detect window.
- **About Modal**: Now displays the correct version automatically and supports all languages dynamically.
- **Toast Notifications**: Fixed "undefined" titles in toast notifications and translated all system messages.
- **Priority Race Condition**: Fixed a rare bug where multiple sources (e.g., Browser Extension + Auto-Detect) could mix Client IDs and activity data.
- **Soundboard Persistence**: Fixed settings (volume, mic toggle) resetting to default on restart due to race condition.
- **SoundBoard Drag-and-Drop**: Fixed audio file drop zone not accepting files. Both the mini drop zone and the entire SoundBoard tab now support drag-and-drop with multiple files at once. 📁
- **SoundBoard Multi-File Picker**: The "Add Sound" button now allows selecting multiple files at once instead of one at a time.
- **Microphone Optimization**: Fixed Solari holding the microphone stream active even when "Mic + Sounds" was disabled.
- **Extension Reapply Bug**: Fixed Rich Presence not reapplying when closing and reopening the same platform (e.g., Twitch → close → reopen Twitch).
- **Infinite RPC Retry**: Solari now aggressively retries Discord connection (every 3s instead of 10s) and never gives up, ensuring it connects even if other apps (Medal) act up. 🔌
- **Preview App Name**: Fixed global Client ID showing "Discord App" in the Rich Presence preview when RPC is disconnected. The real app name is now fetched on startup. 🏷️
- **Dev Mode Auto-Launch**: Fixed `npm run dev` accidentally registering as the Windows auto-start entry. Auto-launch now only registers in packaged builds.
- **Tab Fallback**: Smarter clearing logic prevents status flickering when closing duplicate tabs.

---

## [1.3.2] - 2026-01-26

### 🛡️ Critical Stability
- **Fixed**: Solari auto-detect would sometimes get stuck in a "loop", causing Rich Presence to flicker on and off. Added a robust "3-cycle debounce" to prevent this.
- **Fixed**: Conflict between "Game Detection" and "Website Detection" where one would constantly clear the other. Now they are synchronized.
- **Fixed**: App crash on startup if the Tray Icon image failed to load (Empty image fix).

### ⚡ Extension & Detection Improvements
- **Smart Extension Resolution**: The browser extension now automatically uses your specific "App Profiles" (Client IDs) if it detects a matching keyword (e.g., "Twitch" or "Netflix"), instead of always using the generic "A Game" ID.
- **Priority Logic Enforced**: Running games/apps now strictly override website detection. If you open a game while watching YouTube, the Game status will take priority.

### ✨ New Features & UX
- **OS Language Detection**: Solari now automatically identifies your operating system's language on startup and adapts the interface accordingly (currently supports English and Portuguese).
- **Edit App Profiles**: You can finally edit existing App Profiles! Added a pencil button (✏️) to modify Name and Client ID.
- **Improved UI**: Password fields (Client IDs) now have better alignment and styling, matching the rest of the interface.

## [1.3.1] - 2026-01-25

### ✨ New Features
- **Changelog Page**: Added new "Changelog" option in Help menu and Website Navbar that links to a dynamic release notes page.
- **Privacy Center**: New "Help > About" menu with direct access to Privacy Policy and social links.
- **Privacy Policy**: Added comprehensive Privacy Policy to website and app.
- **User Statistics**: Admin dashboard now shows how many users are online and their version distribution (anonymous data).

### 🚀 Performance & Optimizations
- **Instant Startup**: Implemented "Lazy Loading" for the Sound System. The app now opens instantly and loads the heavy audio engine in the background.
- **Resource Efficiency**: Optimized the internal tracker to reuse browser instances, significantly reducing RAM/CPU usage when idling.

### 🛡️ Data Safety
- **Auto-Backup**: Solari now creates a `customrp-data.json.bak` backup file every time you save your settings.
- **Rescue System**: If your save file gets corrupted, Solari automatically enters "Rescue Mode" to protect your remaining data and creates a rescue file.
- **Profile Recovery**: Implemented a smart recovery system that restored "App Profiles" lost in previous updates by analyzing saved Presets.

### 🐛 Bug Fixes
- **Fixed**: Header alignment issues in the main UI.
- **Fixed**: Auto-detect presets not showing buttons in Rich Presence.
- **Fixed**: Browser extension presets not showing buttons.
- **Fixed**: Extension mode showing redundant text in Discord status.

---

## [1.3.0] - 2026-01-20

### 🚀 Creating the Perfect RPC Experience
- **Instant RPC Switching**: Replaced fixed delays with smart polling. Switching between games/apps is now instant (or as fast as Discord allows).
- **Infinite Retry Safeguard**: Added a 60-second timeout to the infinite reconnection loop to prevent the app from freezing if a Client ID is invalid.
- **Robust Client ID Resolution**: Fixed a critical bug where auto-detected games/websites using App Profiles (Identities) would fall back to Global ID because the Client ID wasn't being looked up correctly. Now it works seamlessly.
- **Web Presence Priority Toggle**: New option in Auto-Detect settings to choose between using the Browser Extension (recommended) or the Native Website Auto-Detect.
- **Priority Logic Fix**: Manual presets now correctly override auto-detected games and extension data.

### ✨ New Features

#### 🌐 Solari Browser Extension (Official)
- **Native Website Detection**: Official Chrome extension to detect Netflix, Twitch, YouTube, and Crunchyroll.
- **Privacy First**: Runs 100% locally, no data collection.
- **Seamless Integration**: Solari automatically prefers the extension over legacy window title detection.
- **Auto-Language Detection**: Solari Website now automatically detects your browser language (PT/EN).
- **Direct Download**: Button added directly in the Auto-Detect tab.

#### 🆔 Dynamic App Profiles (Identities)
- **App Profiles Manager**: Create and manage multiple Discord Application profiles (Client IDs)
- **Per-Preset Client ID**: Each preset can now use a different Discord Application
- **Smart Switching**: Automatic RPC reconnection when switching between presets with different Client IDs
- **Live Preview Update**: Discord preview now shows the correct app name based on selected profile
- **Solves the "Playing X" problem**: No more generic app names for all activities!

#### 🔄 Replace Preset Button
- New replace button (🔄) on each preset to overwrite with current form data
- Confirmation modal before replacing
- Keeps the same Client ID profile association

#### ↩️ Exit Manual Mode
- **Context-Aware Return Button**: New button that appears only when Manual Mode is active.
- **One-Click Reset**: Instantly clears manually set presence and returns to Auto-Detect mode.

### 🎨 UI/UX Improvements
- **Smart Imgur Conversion**: Pasting an Imgur link now automatically converts it to a direct image URL when you click away.
- **Website**: Improved Plugin Download button hitbox reliability.
- **Scrollable App Profiles list**: Added max-height (250px) with custom scrollbar to prevent excessive window scrolling
- **Fixed**: Rich Presence now reliably clears when navigating away from supported platforms (YouTube, Netflix, Twitch)
- **Fixed**: Browser extension no longer appears in the Plugins list (it's not a plugin)
- **Fixed**: Plugin connection status (SpotifySync, SmartAFK) now persists correctly after changing language
- **Fixed**: Global ID appearing instead of "Twitch"/"Netflix" when using App Profiles in auto-detect mode
- **Fixed**: App freezing forever if a preset had a wrong Client ID
- **Fixed**: Extension data sometimes not clearing correctly when closing a tab
- **Fixed**: Browser Extension having priority over running games (Games now take precedence)
- **Fixed**: Zombie RPC connections when switching Client IDs rapidly
- **Fixed**: Auto-detect not respecting preset-specific Client IDs
- **Fixed**: Confirmation modal overlay not covering full window when scrolled
- **Fixed**: RPC auto-activating on startup from form fields (now only auto-detect controls this)
- **Fixed**: Translation fallbacks showing wrong language
- **Fixed**: Client ID validation was too strict (now supports 15-30 digits)

### 🌐 Translations
- **Added**: Complete English translations for Auto-Detection "Sites (Browser)" tab
  - Detection Method section (title, hint, radio options)
  - Use Extension / Use Auto-Detection descriptions
  - Extension Mode Active section
- **Added**: Matching Portuguese translations for all new Auto-Detection keys
- Full English/Portuguese translation support for:
  - App Profiles section (title, hint, buttons, placeholders)
  - Replace/Delete preset confirmations
  - Toast notifications
  - Dropdown options ("Global Default" / "Padrão Global")
- Improved translation fallback system

### 🗑️ Removed
- **Default Status (Fallback) section** - Simplified UI by removing unused feature

### 🎨 UI/UX Improvements
- **Scrollable App Profiles list**: Added max-height (250px) with custom scrollbar to prevent excessive window scrolling
- Modal overlay now uses `position: fixed` with viewport units for full coverage
- Better confirmation modal styling

---

## [1.2.1] - 2026-01-16

### 🐛 Bug Fixes
- **Fixed**: Plugin settings modal (SmartAFK, SpotifySync) had blue background in dark theme
- **Fixed**: SoundBoard settings not persisting after restart (volume, favorites, shortcuts)
- **Fixed**: All toast notifications appearing twice (duplicate initSoundBoard call)

---

## [1.2.0] - 2026-01-15

### Added - 🔊 SoundBoard Feature
- **Complete SoundBoard system** with BetterDiscord plugin integration
- Sound library manager (add, delete, play sounds)
- Drag & drop upload for audio files (MP3, WAV, OGG, M4A)
- **Global hotkey support** with visual key recorder (Shift+A, Ctrl+1, F1, etc.)
- Volume controls (global + preview)
- Settings panel (enable/disable, volume adjustment)
- Premium glassmorphism UI with animations
- Complete i18n support (20+ new strings)
- WebSocket protocol extension for plugin communication
- Express file server for serving audio files
- BetterDiscord plugin (`SolariSoundBoard.plugin.js`)

### Added - 🎨 UI Enhancements
- **Neon Mode Toggle** - Complementary visual overlay (⚡ button)
- Cyberpunk neon theme with pulsing animations
- Neon mode works independently of primary themes (default/dark/light)
- **Loudness Equalization** - DynamicsCompressor for volume normalization
- **Audio Editor** with WaveSurfer.js waveform visualization
- Glassmorphism 2.0 card effects

### Fixed
- **Global Hotkeys** - IPC channel mismatch causing hotkeys not to trigger playback
- Proper `playCallback` initialization for shortcut registration
- AudioContext resume on hotkey play (prevents suspended context issues)

### 🎙️ Noise Suppression (RNNoise)
- **RNNoise WASM Integration** - Machine learning-based noise suppression
- Uses official Jitsi rnnoise-wasm library
- Real-time noise removal with minimal latency
- High-pass filter (120Hz) for wind/rumble reduction
- Automatic voice detection and noise removal

### Changed
- Added tab navigation system (Rich Presence | SoundBoard)
- Updated app description to include SoundBoard
- Version bumped from 1.1.2 to 1.2.0

## v1.1.2 (2025-12-25)

### 🐛 Bug Fixes
- **Fixed**: `get-spotify-status` IPC handler missing (caused error on startup)
- **Fixed**: RPC reconnection after Discord restart - now waits 10s before retry
- **Fixed**: Multiple simultaneous RPC reconnection attempts causing race conditions
- **Fixed**: Old RPC client not properly destroyed before creating new one
- **Fixed**: `dialogs.blockPlugin` translation missing (caused undefined text in confirm dialog)
- **Fixed**: Duplicate `dialogs` sections in locale files merged into single section

### 🌐 Translations
- **Added**: `plugins.configure` and `plugins.moveToTrash` translations
- **Added**: `presence.largeImagePlaceholder` translation
- **Added**: `smartAfk.defaultStatus` translation
- **Added**: `spotify.saved` translation for toast feedback
- **Added**: `app.starting`, `app.themeDefault`, `app.themeDark`, `app.themeLight` translations
- **Added**: `exportLogs`, `exportPresets`, `importPresets` labels to getLabels()
- **Fixed**: Hardcoded Portuguese text 'Carregando...' now uses i18n
- **Fixed**: Hardcoded Portuguese toast message in SpotifySync settings
- **Fixed**: Export/Import dialog titles now properly translated
- **Fixed**: Header elements (toggle labels, status, theme buttons) now use data-i18n
- All translations added to both EN and PT-BR locales

### 🔧 Code Quality
- Removed duplicate constant definitions (using constants.js instead)
- Added proper cleanup of old RPC client on reconnection
- Added `scheduleReconnect` helper to prevent duplicate reconnection calls
- Added health check every 10s to detect dead RPC connections
- Fixed CSS compatibility warning for background-clip property

### ⚡ Performance Optimizations
- **Added**: `DEBUG_MODE` constant for controlling verbose logging
- **Optimized**: Priority system logs now only appear in debug mode
- **Optimized**: setActivity logs wrapped in DEBUG_MODE checks
- **Optimized**: Reduced console output by ~80% in production mode
- Error logs remain visible (not affected by DEBUG_MODE)

---

## v1.1.1 (2025-12-21)

### 🐛 Bug Fixes
- **Log Export**: Fixed newline escape (`\\n` → `\n`) - logs now export with proper line breaks
- **Dynamic Version**: "About Solari" now reads version from package.json instead of hardcoded value
- **Client ID Dialog**: Now properly translated based on selected language (was hardcoded Portuguese)
- **AFK Check Performance**: Reduced check interval to 3 seconds for better responsiveness
- **Debug Logs**: Reduced log frequency from every check to every 30 seconds

### 🔧 UX Improvements
- **Delete Confirmation**: Preset deletion now shows confirmation dialog before removing
- **Toast Notifications**: Added visual feedback for all major actions:
  - ✅ Update Status / Reset / Save Default
  - 📤 Export Presets / 📥 Import Presets
  - 🗑️ Delete Preset
- **i18n Translations**: Added missing `data-i18n` attributes to:
  - Presence Configuration section (title, labels, placeholders)
  - Activity Type dropdown options
  - Update/Reset buttons
  - Fallback section
- **New Translation Keys**: Added `presets.exported`, `presets.imported`, `presets.deleteConfirm`, `presets.deleted`

### 🚀 Code Optimizations
- **Constants Module**: Created `src/main/constants.js` for centralized configuration
- **Magic Numbers Removed**: Replaced hardcoded values with constants (WS_PORT, MAX_LOGS, RPC_RETRY_DELAY_MS, etc.)
- **Electron Update**: Upgraded from Electron 28 to Electron 33
- **electron-builder Update**: Upgraded from v24 to v25

---

## v1.1.0 (2025-12-18)

### ✨ New Features
- **Discord Preview**: Real-time preview of how your Rich Presence will appear in Discord
  - Shows correct layout for each activity type (Playing, Listening, Watching, Competing)
  - Displays actual Discord application name fetched from Discord API
  - Updates live as you type in fields
  - Reflects Discord's behavior of showing large image text when state is empty

- **Theme System**: Choose between Default, Dark, or Light themes
  - Themes persist across sessions
  - Beautiful visual adjustments for each theme

- **Toast Notifications**: In-app notifications for events
  - Auto-loaded preset notifications
  - Game detection alerts
  - Clean, non-intrusive design

- **Debug Logs Export**: Export application logs for troubleshooting
  - Timestamped log files
  - Captures all RPC events and errors

- **SpotifySync Enhancements**:
  - Controls visibility modes: "Always show when Spotify open" or "Show only when playing"
  - Intelligent caching keeps controls visible for 1 hour when paused (in "always show" mode)
  - Improved token expiration handling with user-friendly error message
  - Modernized config panel with gradient header and card-style options

### 🔧 Improvements
- **Better Error Handling**: Improved Discord RPC connection with retry mechanism
  - Automatic reconnection on disconnect
  - Clear status messages in UI
  - Max 5 attempts before longer backoff

- **Admin Warning Checkbox**: "Don't remind again" option for admin warning dialog
  - Preference saved and persisted

- **Auto-Detect Tray Sync**: Toggling Auto-Detect from system tray now updates the main window checkbox instantly

- **UI Improvements**:
  - Presets section now above Fallback section
  - Better button alignment in Server Status
  - Translated Auto-Detect page alerts to use i18n
  - Modernized SpotifySync config panel with Spotify-themed design
  - Removed "Install plugin in BetterDiscord" notice from SpotifySync panel

- **Performance**: Optimized RPC retry mechanism to reduce unnecessary reconnection attempts

### 🐛 Bug Fixes
- Fixed empty state/details fields now properly hidden (no fallback applied when intentionally empty)
- Fixed translation keys for Auto-Detect mapping alerts
- Fixed button alignment in Server Status section
- Fixed SpotifySync controls appearing when Spotify is completely closed
- Fixed plugin config panels appearing outside their container (blue box bug)

### 🌐 Translations
- Added preview section translations (PT-BR and EN)
- Fixed missing translation keys in Auto-Detect page
- Added complete presence translations: partySize, partyCurrent, partyOf, partyMax
- Added timestamp translations: timestampNormal, timestampLocal, timestampCustom, timestampEnd
- Added buttons section translation
- Added presets export/import translations
- Fixed data-i18n attributes for small image and buttons sections

---

## v1.0.2 (2025-12-15)

### 🐛 Bug Fixes
- **Fixed**: Critical bug where auto-detection spawned too many processes causing Windows quota violation and system freeze
  - Added mutex protection to prevent concurrent tasklist/PowerShell calls
  - Implemented 30-second backoff system after repeated errors
  - Added 5-second timeout to process detection commands

### ✨ New Features
- **Admin Warning**: Shows helpful warning dialog when Solari is not running as Administrator
  - Explains that Rich Presence may not work if Discord runs as admin
  - Bilingual support (English/Portuguese)
  - Only appears when NOT running as admin

### 🎨 Website Updates
- Added language toggle (EN/PT) with persistent selection
- Dynamic version badge from GitHub API
- Added scroll indicator for better UX
- Cache-busting for assets

---

## v1.0.1 (2025-12-14)

### 🐛 Bug Fixes
- **Fixed**: "server.title" text not displaying correctly (missing translation key)
- **Fixed**: Auto-detect activating wrong presets after deleting a saved preset
  - Changed preset lookup from numeric index to preset name
  - Mappings now remain correct even after deleting presets

---

## v1.0.0 (2025-12-14)

### 🎉 Initial Release
- Full Discord Rich Presence customization
- Unlimited preset system with export/import
- Auto-detection for applications and websites
- Smart AFK detection (system-level + BetterDiscord plugin)
- Plugin system via WebSocket API
- Multi-language support (English / Portuguese)
- Premium glassmorphism UI design
- Party size and timestamp controls
- Imgur URL auto-resolution
