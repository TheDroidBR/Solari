/*
 * Solari RPC - Premium Discord Rich Presence Manager
 * Copyright (C) 2026 TheDroid
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

const _startupBegin = Date.now();
const { app, BrowserWindow, ipcMain, Menu, Tray, nativeImage, shell, powerMonitor, globalShortcut, dialog, net, session, Notification } = require('electron');
if (!app.isReady()) {
    app.setName('Solari');
    app.setPath('userData', require('path').join(require('os').homedir(), 'AppData', 'Roaming', 'Solari'));
}

// Single Instance Lock - Prevent multiple Solari processes
const gotTheLock = Boolean(global.__SOLARI_HAS_SINGLE_INSTANCE_LOCK__) || app.requestSingleInstanceLock();
if (!gotTheLock) {
    console.log('[Solari] Another instance is already running. Quitting this one.');
    app.quit();
    process.exit(0); // Force exit the process immediately
}

app.on('second-instance', () => {
    // Someone tried to run a second instance, focus our window instead
    if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    }
});

const path = require('path');
let DiscordRPC = null;
let WebSocket = { OPEN: 1 };
const fs = require('fs');
const http = require('http');
const { exec, execFile, spawn } = require('child_process');
const UpdateManager = require('./updater_manager');
const TelemetryManager = require('./telemetryManager'); // v1.11.1
const CONSTANTS = require('./constants');
const crypto = require('crypto');
let SoundBoard = null;
let SoundServer = null;
let soundServer = null;
let telemetry = null; // v1.11.1
const soundboardToken = crypto.randomBytes(32).toString('hex'); // v1.11.1: Security token
let activeTasklistProcess = null; // Track child process for tasklist
let activeBrowserProcess = null; // Track child process for browser window titles

// ── Managers (modularization) ────────────────────────────────────────────
const WindowManager = require('./managers/windowManager');
const DataManager = require('./managers/dataManager');
const HWMonitor = require('./managers/hwMonitor');
let ProfileCardManager;
try {
    ProfileCardManager = require('./managers/profileCardManager');
} catch (_) {
    ProfileCardManager = {
        isLinked: async () => ({ linked: false }),
        openAuthFlow: () => { },
        unlink: async () => false,
        updateCard: async () => false
    };
}
const MultiRpcManager = require('./managers/multiRpcManager');

// v1.10: --debug CLI flag support
if (process.argv.includes('--debug')) {
    CONSTANTS.DEBUG_MODE = true;
    CONSTANTS.DEBUG_RPC = true;
    CONSTANTS.DEBUG_WS = true;
    CONSTANTS.DEBUG_AUTODETECT = true;
    CONSTANTS.DEBUG_HW = true;
    console.log('[Solari] DEBUG MODE enabled via --debug flag');
}

// v1.10: Version watermark
console.log(`[Solari] v${CONSTANTS.APP_VERSION} | Electron ${process.versions.electron} | Node ${process.versions.node} | ${process.platform}`);


let mainWindow;
let autoDetectWindow = null;
let tray = null;
let rpcClient;
let rpcConnected = false; // Track if RPC is actually connected
let profileCardUpdateTimer = null; // v2.0.1: Track pending Profile Card updates
let extensionWsId = null;
let extensionVersion = '0.0.0';

function sendToMainWindow(channel, ...args) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        try {
            mainWindow.webContents.send(channel, ...args);
            return true;
        } catch (e) {
            console.warn(`[Solari] Failed to send to mainWindow on channel ${channel}:`, e.message);
        }
    }
    return false;
}

function broadcastToWebSocketClients(payload) {
    if (!wss) return;
    const msg = typeof payload === 'string' ? payload : JSON.stringify(payload);
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            try {
                client.send(msg, (err) => {
                    if (err) console.warn('[Solari WS] Client send error:', err.message);
                });
            } catch (e) {
                console.warn('[Solari WS] Client send exception:', e.message);
            }
        }
    });
}

function getRpcStatusPayload(additionalFields = {}) {
    const base = { connected: rpcConnected, ...additionalFields };
    if (!rpcConnected || !rpcClient || !rpcClient.user) {
        return base;
    }
    const discordUser = rpcClient.user;
    let avatarUrl = 'SolariPhotoTransparente.png';
    if (discordUser.avatar) {
        const isAnimated = discordUser.avatar.startsWith('a_');
        const ext = isAnimated ? 'gif' : 'png';
        avatarUrl = `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.${ext}?size=256`;
    }
    const loggedId = discordUser.id || '';
    const isProfileCardAllowed = crypto.createHash('sha256').update(loggedId).digest('hex') === '9057badc1bc821a44b122ebf1c10654b891874b0780656b465753cf0b100338e';

    return {
        ...base,
        isProfileCardAllowed,
        user: {
            id: discordUser.id,
            username: discordUser.username,
            globalName: discordUser.globalName || discordUser.global_name || discordUser.username,
            avatar: avatarUrl
        }
    };
}

function getProfileCardStore() {
    return {
        presets: presets || [],
        identities: identities || [],
        clientId: clientId || '',
        extensionStats: extensionStats || {},
        discordUserId: rpcClient && rpcClient.user ? rpcClient.user.id : null
    };
}

let wss;
let activeWsPort = CONSTANTS.WS_PORT;
let isEnabled = true;
let isQuitting = false;
let telemetryWindow = null; // v1.11.1: Shared window for telemetry fallback
let extensionPingInterval = null;

// Debug log collection
const debugLogs = [];

function addLog(message) {
    const timestamp = new Date().toISOString();
    debugLogs.push(`[${timestamp}] ${message}`);
    if (debugLogs.length > CONSTANTS.MAX_LOGS) {
        debugLogs.splice(0, debugLogs.length - CONSTANTS.MAX_LOGS);
    }
    console.log(message);
}

/** 
 * Centralized error logger
 * @param {string} context - Where the error happened
 * @param {Error|string} error - The error object or message
 */
function logError(context, error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : '';
    addLog(`[ERROR][${context}] ${errMsg}`);
    if (stack && CONSTANTS.DEBUG_MODE) {
        console.error(`[${context}] Stack:`, stack);
    }
}


let currentActivity = {};
let defaultActivity = {};
let presets = [];
let updateTimeout = null;
let lastFormState = {};

// Auto-detection state
let autoDetectEnabled = false;
let autoDetectMappings = [];
let websiteMappings = [];
let setupCompleted = false; // Track if wizard has run
let lastSeenVersion = '0.0.0'; // Track last seen version for changelog
let useExtensionForWeb = true; // true = use extension, false = use autoDetect websites
let websiteCheckFailCount = 0; // Debounce counter for website detection failures (v1.10: reset on toggle)

// Spotify API State
let spotifyClientId = '';
let spotifyTokens = { accessToken: null, refreshToken: null, tokenExpiry: 0 };
let autoDetectInterval = null;
let currentDetectedProcess = null;
let currentDetectedWebsite = null;
let currentDetectedPresetName = null; // Track preset name for AFK disable check
// v1.10: removed orphan variable `currentAutoDetectPreset` (was never properly used)
let fallbackPresetIndex = -1;

// Process check mutex and backoff to prevent quota violation
let isProcessCheckRunning = false;
let isBrowserCheckRunning = false;
let processCheckErrorCount = 0;
let processCheckBackoffUntil = 0;
// Note: MAX_PROCESS_CHECK_ERRORS and BACKOFF_DURATION_MS are defined in constants.js

const DEFAULT_EXTENSION_CLIENT_IDS = {
    youtube: '1461859944390332496',
    youtubemusic: '1520432295255871498',
    twitch: '1461860225765347472',
    netflix: '1461881250498482409',
    primevideo: '1511842632240730112'
};

const DEFAULT_EXTENSION_IMAGES = {
    youtube: 'https://i.imgur.com/CwT4UbN.jpg',
    youtubemusic: 'https://i.imgur.com/8nxoBHs.gif',
    twitch: 'https://i.imgur.com/zUzEsWO.gif',
    netflix: 'https://i.imgur.com/hrk1OyC.gif',
    primevideo: 'https://i.imgur.com/huFfYqk.gif'
};

let appSettings = {
    startWithWindows: true,
    startMinimized: true,
    closeToTray: true,
    language: 'en', // 'en' or 'pt-BR'
    dontRemindAdmin: false, // Don't show admin warning
    theme: 'default', // 'default', 'dark', 'light'
    autoCheckAppUpdates: true,
    autoCheckPluginUpdates: true,
    showEcoMode: true,
    bdAutoRepair: true, // Background Auto-Repair for BetterDiscord
    advancedTelemetry: true, // v1.11.1: Detailed telemetry toggle
    trayPromptShown: false,
    firstRunAt: 0,
    starModalDismissed: false,
    starModalRemindAt: 0,
    showUnverifiedPresets: false,
    authorToken: '',
    authorProfile: null,
    useDefaultExtensionClientIds: true,
    extensionMappings: {
        youtube: { presetId: '', clientId: '1461859944390332496' },
        youtubemusic: { presetId: '', clientId: '1520432295255871498' },
        netflix: { presetId: '', clientId: '1461881250498482409' },
        twitch: { presetId: '', clientId: '1461860225765347472' },
        primevideo: { presetId: '', clientId: '1511842632240730112' }
    },
    extensionEverUsed: false
};

let extensionStats = {
    youtube: 0,
    youtubemusic: 0,
    netflix: 0,
    twitch: 0,
    primevideo: 0
};
let extensionStatsInterval = null;
let extensionStatsSaveCounter = 0;


let connectedPlugins = new Map();
let pluginIdCounter = 1;
let blockedPlugins = new Set();

// SolariManager — BD runtime confirmation
let solariManagerWsId = null;    // wsId of the active SolariManager client
let lastBDHeartbeat = 0;         // timestamp of last heartbeat from SolariManager
let cachedBDPlugins = [];        // last known plugin list from SolariManager
const BD_HEARTBEAT_TIMEOUT_MS = 90000; // 90s without heartbeat → fallback to 'ok'

// SoundBoard
let soundBoard = null;
// soundServer is already declared above

let consoleVisible = true; // Required for dev menu tray toggle

// ===== HARDWARE SYSTEM MONITOR =====
let hwMonitorEnabled = false;
let hwMonitorSettings = {
    showCPU: true,
    showRAM: true,
    showGPU: true,
    intervalMs: 3000,
    mode: 'overlay' // 'overlay' or 'dedicated'
};
let hwMonitorInterval = null;
let latestHwStats = null;
let hwGpuAvailable = null; // null = not checked yet, true/false after first check

// System-wide AFK detection
let systemAFKCheckInterval = null;
let systemAFKSettings = {
    enabled: true,
    timeoutMinutes: 5,
    afkDisabledPresets: [], // Presets that disable AFK when active
    afkTiers: [] // v1.11.1: Persisted tiers
};
let lastSystemIdleState = false; // Track state to only send on change
let cachedPluginAfkConfig = null; // Store last config from plugin to sync with Renderer on load

// Solari Notes Settings
let solariNotesSettings = {
    panelOpacity: 100,
    fontSize: 14,
    fontFamily: 'sans',
    language: 'pt-BR'
};

// Rich Presence Priority System
// Lower number = higher priority (legacy fields preserved for backward compatibility)
let prioritySettings = {
    autoDetect: 1,      // Auto-detected game/app (highest priority)
    manualPreset: 2,    // Manually selected preset
    defaultFallback: 3, // Default/fallback (lowest priority)
    order: [...MultiRpcManager.DEFAULT_PRIORITY_ORDER]
};

// Multi-RPC (simultaneous Rich Presences across distinct Discord Client IDs)
let multiRpcSettings = {
    enabled: false,
    pinnedPresets: []
};
let lastOrchestratorState = null;

const multiRpcPool = new MultiRpcManager.MultiRpcPool({
    getRPC: () => {
        if (!DiscordRPC) DiscordRPC = require('discord-rpc');
        return DiscordRPC;
    },
    translateLabel: (k, d) => t_main(k, d),
    onStatusChange: () => {
        if (typeof broadcastOrchestratorState === 'function') {
            broadcastOrchestratorState();
        }
    },
    debugMode: CONSTANTS.DEBUG_MODE
});

let pluginWatcher = null; // Watcher for BetterDiscord plugins folder

// ===== MAIN PROCESS I18N SYSTEM =====
let currentLocaleData = {};
let fallbackLocaleData = {};
function loadLocale(lang = 'en') {
    try {
        const enPath = path.join(__dirname, '..', 'locales', 'en.json');
        if (fs.existsSync(enPath)) {
            fallbackLocaleData = JSON.parse(fs.readFileSync(enPath, 'utf8'));
        }
        const localePath = path.join(__dirname, '..', 'locales', `${lang}.json`);
        if (fs.existsSync(localePath)) {
            currentLocaleData = JSON.parse(fs.readFileSync(localePath, 'utf8'));
            if (CONSTANTS.DEBUG_MODE) console.log(`[i18n] Loaded Main locale: ${lang}`);
        } else {
            currentLocaleData = fallbackLocaleData;
        }
    } catch (e) {
        console.error('[i18n] Failed to load locale:', e);
    }
}


/**
 * Basic translation helper for Main Process
 * @param {string} key Dot-notation key (ex: "tray.openSolari")
 * @param {string} defaultValue Optional default if key not found
 */
function t_main(key, defaultValue = '') {
    const keys = key.split('.');

    const getValue = (obj) => {
        let value = obj;
        for (const k of keys) {
            if (value && value[k] !== undefined) {
                value = value[k];
            } else {
                return undefined;
            }
        }
        return typeof value === 'string' ? value : undefined;
    };

    const currentVal = getValue(currentLocaleData);
    if (currentVal !== undefined) return currentVal;

    const fallbackVal = getValue(fallbackLocaleData);
    if (fallbackVal !== undefined) return fallbackVal;

    return defaultValue !== undefined ? defaultValue : key;
}


// ===== BD AUTO-REPAIR SYSTEM (v1.8.2 ANTI-LOOP, v1.10: constants centralized) =====
let bdStatusPollInterval = null;
let bdBrokenCount = 0;
let isRepairing = false;
let isUninstalling = false;
let lastKnownBDStatus = 'unknown';
let bdRepairCooldownUntil = 0;
let bdRepairHistory = [];
// BD remote version cache (avoid GitHub API rate-limit)
let cachedBDRemoteVersion = null;
let bdRemoteVersionFetchedAt = 0;
const BD_VERSION_CACHE_MS = 30 * 60 * 1000; // 30 minutes
// v1.11.1: Startup grace period — skip incompatible detection for first N ms
const BD_STARTUP_GRACE_MS = 8000; // 8 seconds for SolariManager WS to connect
const BD_STARTUP_TIME = Date.now();
let bdIncompatibleCounter = 0; // Moved from inline to declared for clarity

let currentPrioritySource = null; // Track what's currently controlling RPC
let lastNotifiedPresetName = null; // Track last preset name that triggered a notification

const DATA_PATH = path.join(app.getPath('userData'), 'customrp-data.json');
// Icon path: works in both dev and packaged app
const ICON_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '..', '..', 'SolariPhotoTransparente.png');
const DEFAULT_CLIENT_ID = ''; // User must configure their own Client ID
let clientId = DEFAULT_CLIENT_ID; // Can be changed by user (global default)
let globalAppName = 'Discord App'; // Real application name (persisted)
let identities = []; // Array of { id: string, name: string } - Multiple App Profiles
let currentClientId = null; // Currently active Client ID for RPC connection
let pendingActivity = null; // Activity to set after Client ID switch completes
let isSwitching = false; // Flag to prevent multiple concurrent switches
let switchingTargetClientId = null; // Target Client ID currently being switched to

// ===== USER TRACKING SYSTEM =====
const TRACKER_URL = 'https://solarirpc.com/counter.php';
let trackerInterval = null;
let trackingUserId = null; // Unique ID for this instance

// Generate/load unique tracking ID
function getTrackingUserId() {
    if (trackingUserId) return trackingUserId;

    // Try to load existing ID from data file
    try {
        if (fs.existsSync(DATA_PATH)) {
            const data = JSON.parse(fs.readFileSync(DATA_PATH));
            if (data.trackingUserId) {
                trackingUserId = data.trackingUserId;
                return trackingUserId;
            }
        }
    } catch (e) { /* ignore */ }

    // Generate new ID
    trackingUserId = 'solari_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    return trackingUserId;
}

// Start tracking heartbeat (v1.11.1: Refactored to Class)
function startTracking() {
    if (!telemetry) {
        telemetry = new TelemetryManager(TRACKER_URL, CONSTANTS.DEBUG_MODE);
        telemetry.setUserId(getTrackingUserId());
    }

    telemetry.setExtensionCheckers(
        () => appSettings.extensionEverUsed || false,
        () => extensionWsId !== null,
        () => extensionVersion
    );

    // v1.11.1: Set level based on user preference
    telemetry.setAdvancedEnabled(appSettings.advancedTelemetry);

    // v1.11.1: Ensure we have an initial BD status before first ping
    checkBDStatus().then(result => {
        if (telemetry) telemetry.setBDStatus(result.status);
    }).catch(() => { });

    telemetry.start();
}

function stopTracking() {
    if (telemetry) {
        telemetry.stop();
    }
}

function loadData() {
    DataManager.loadData();
}

// v1.10: Trailing debounce to prevent disk thrashing on rapid settings changes
function saveData() {
    DataManager.saveData();
}

// Force immediate save (for shutdown scenarios)
function saveDataSync() {
    DataManager.saveDataSync();
}


// IPC handler for child windows to get current language
// Resource fetcher for plugins (standard network sync)
ipcMain.handle('net:fetch-resource', async (event, url) => {
    return handleFetchResource(url);
});

// Compatibility alias for original plugins
ipcMain.handle('plugins:fetch-bypass', async (event, url) => {
    return handleFetchResource(url);
});

async function handleFetchResource(url) {
    if (!url || typeof url !== 'string') {
        throw new Error('Invalid URL parameter');
    }
    let parsedUrl;
    try {
        parsedUrl = new URL(url);
    } catch {
        throw new Error('Malformed URL: ' + url);
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        throw new Error(`Forbidden protocol: ${parsedUrl.protocol}. Only http: and https: are permitted.`);
    }

    console.log('[Solari Net] Fetching native:', url);
    return new Promise((resolve, reject) => {
        const request = net.request({
            url: url,
            method: 'GET',
            redirect: 'follow', // Automatically follow redirects
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/plain, */*'
            }
        });

        // 15s timeout to prevent hanging sockets
        const timeout = setTimeout(() => {
            try { request.abort(); } catch { }
            reject(new Error('Network request timed out'));
        }, 15000);

        request.on('response', (response) => {
            if (response.statusCode === 200) {
                const chunks = [];
                let totalSize = 0;
                const MAX_RESOURCE_SIZE = 5 * 1024 * 1024; // 5MB limit
                response.on('data', (chunk) => {
                    totalSize += chunk.length;
                    if (totalSize > MAX_RESOURCE_SIZE) {
                        clearTimeout(timeout);
                        try { request.abort(); } catch { }
                        reject(new Error('Resource exceeds maximum size limit (5MB)'));
                        return;
                    }
                    chunks.push(chunk);
                });
                response.on('end', () => {
                    clearTimeout(timeout);
                    const body = Buffer.concat(chunks).toString('utf-8');
                    resolve(body);
                });
            } else {
                clearTimeout(timeout);
                reject(new Error(`Fetch failed: HTTP Status ${response.statusCode}`));
            }
        });

        request.on('error', (error) => {
            clearTimeout(timeout);
            console.error('[Solari Net] Error:', error.message);
            reject(error);
        });

        request.end();
    });
}
;

ipcMain.handle('get-current-language', () => {
    return appSettings.language || 'en';
});

ipcMain.on('window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
});

ipcMain.on('window-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
        if (win.isMaximized()) {
            win.unmaximize();
        } else {
            win.maximize();
        }
    }
});

ipcMain.on('window-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.close();
});

// IPC handler for Spotify status
ipcMain.handle('get-spotify-status', () => {
    return {
        connected: !!(spotifyTokens.accessToken && spotifyTokens.refreshToken),
        accessToken: spotifyTokens.accessToken,
        clientId: spotifyClientId || clientId // Use specific or global
    };
});

// IPC handler for initial Spotify data request from renderer
ipcMain.on('get-spotify-data', () => {
    sendToMainWindow('spotify-data-loaded', {
        settings: {
            spotifyClientId: spotifyClientId || '',
            enabled: true,
            showInRichPresence: true
        },
        prioritySettings: prioritySettings,
        track: (presenceSources && presenceSources.spotify) ? presenceSources.spotify.track : null
    });
});

// IPC: Set Spotify Client ID
ipcMain.on('set-spotify-client-id', (event, id) => {
    spotifyClientId = id;
    saveData();
    console.log('[Solari] Spotify Client ID updated:', id);

    // Broadcast to plugins
    broadcastToWebSocketClients({
        type: 'update_spotify_settings',
        settings: { spotifyClientId: id }
    });
});

let spotifyAuthServer = null;

function startSpotifyAuthCallbackServer() {
    if (spotifyAuthServer) return;
    const http = require('http');
    try {
        spotifyAuthServer = http.createServer((req, res) => {
            try {
                const reqUrl = new URL(req.url, 'http://127.0.0.1:8888');
                if (reqUrl.pathname === '/callback') {
                    const code = reqUrl.searchParams.get('code');
                    const error = reqUrl.searchParams.get('error');

                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    if (code) {
                        res.end(`<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <title>Spotify Conectado - Solari</title>
    <style>
        body {
            background: #0d0e15; color: #fff;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            display: flex; flex-direction: column; align-items: center; justify-content: center;
            height: 100vh; margin: 0; text-align: center;
        }
        .card {
            background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1);
            border-radius: 16px; padding: 32px 40px; box-shadow: 0 12px 36px rgba(0,0,0,0.5);
            max-width: 420px;
        }
        h1 { color: #1DB954; margin: 0 0 10px 0; font-size: 24px; }
        p { color: #aaa; margin: 6px 0; font-size: 14px; line-height: 1.5; }
        .badge {
            display: inline-block; background: rgba(29,185,84,0.15); color: #1DB954;
            padding: 6px 14px; border-radius: 20px; font-weight: 600; font-size: 12px; margin-top: 16px;
        }
    </style>
</head>
<body>
    <div class="card">
        <h1>🎵 Conexão Concluída!</h1>
        <p>Sua conta do Spotify foi vinculada ao <b>Solari</b> e ao <b>Discord</b> com sucesso.</p>
        <p>Você pode fechar esta aba e voltar para o Discord.</p>
        <div class="badge">Pronto para tocar! 🎸</div>
    </div>
    <script>setTimeout(() => window.close(), 3000);</script>
</body>
</html>`);
                        broadcastToWebSocketClients({
                            type: 'finish_spotify_auth',
                            code: code
                        });
                        console.log('[Solari Spotify Auth] OAuth code captured and forwarded to SpotifySync plugin!');
                    } else {
                        res.end(`<!DOCTYPE html>
<html><body style="background:#0d0e15;color:#ef4444;font-family:sans-serif;padding:40px;text-align:center;">
    <h2>❌ Falha na Autenticação</h2>
    <p>${error || 'Nenhum código de autorização foi recebido.'}</p>
</body></html>`);
                    }

                    setTimeout(() => {
                        if (spotifyAuthServer) {
                            try { spotifyAuthServer.close(); } catch (e) {}
                            spotifyAuthServer = null;
                        }
                    }, 20000);
                    return;
                }
            } catch (err) {
                console.error('[Solari Spotify Auth] Callback error:', err);
            }
            res.writeHead(404);
            res.end('Not Found');
        });

        spotifyAuthServer.listen(8888, '127.0.0.1', () => {
            console.log('[Solari Spotify Auth] Callback server listening on http://127.0.0.1:8888/callback');
        });

        spotifyAuthServer.on('error', (e) => {
            console.warn('[Solari Spotify Auth] Server port 8888 error:', e.message);
            spotifyAuthServer = null;
        });
    } catch (e) {
        console.error('[Solari Spotify Auth] Server initialization failed:', e);
    }
}

// IPC: Spotify Login (Trigger Auth in Plugin)
ipcMain.on('spotify-login', () => {
    console.log('[Solari] Triggering Spotify Login in Plugin...');
    startSpotifyAuthCallbackServer();
    broadcastToWebSocketClients({
        type: 'start_spotify_auth'
    });
});

// IPC: Spotify Finish Auth
ipcMain.on('spotify-finish-auth', (event, codeOrUrl) => {
    console.log('[Solari] Finishing Spotify Auth in Plugin...');
    broadcastToWebSocketClients({
        type: 'finish_spotify_auth',
        code: codeOrUrl
    });
});

// IPC: Spotify Logout
ipcMain.on('spotify-logout', () => {
    console.log('[Solari] Spotify Logout...');
    spotifyTokens = { accessToken: null, refreshToken: null, tokenExpiry: 0 };
    saveData();

    // Tell plugin to clear tokens
    broadcastToWebSocketClients({
        type: 'update_spotify_settings',
        settings: {
            spotifyAccessToken: '',
            spotifyRefreshToken: '',
            spotifyTokenExpiry: 0
        }
    });

    // Notify renderer
    sendToMainWindow('spotify-status-update', {
        loggedIn: false,
        clientId: spotifyClientId
    });
});

// ===== IDENTITIES (App Profiles) IPC HANDLERS =====
ipcMain.handle('get-identities', () => {
    return identities;
});

ipcMain.handle('get-presets', () => {
    return presets;
});

ipcMain.handle('get-global-client-id', () => {
    return clientId;
});

ipcMain.handle('add-identity', (event, identity) => {
    // identity = { id: string, name: string }
    const existing = identities.find(i => i.id === identity.id);
    if (existing) {
        // Update existing
        existing.name = identity.name;
        if (identity.clientId) existing.clientId = identity.clientId;
    } else {
        identities.push(identity);
    }
    saveData();
    return { success: true, identities };
});

ipcMain.handle('delete-identity', (event, identityId) => {
    identities = identities.filter(i => i.id !== identityId);

    // Unlink any preset associated with the deleted identity
    let presetsChanged = false;
    presets.forEach(p => {
        if (p.clientId === identityId) {
            p.clientId = '';
            presetsChanged = true;
        }
    });

    saveData();

    // Notify renderer if presets changed
    if (presetsChanged && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('presets-updated', presets);
    }

    return { success: true, identities };
});



ipcMain.handle('set-global-client-id', (event, newClientId) => {
    clientId = newClientId;
    saveData();
    return { success: true };
});

ipcMain.on('save-eco-mode', (event, enabled) => {
    global.ecoMode = enabled;
    saveData();
    startBDBackgroundPolling();
    startHWMonitor();
    if (autoDetectEnabled && autoDetectInterval) {
        stopAutoDetection();
        startAutoDetection();
    }
});

ipcMain.on('complete-setup', () => {
    setupCompleted = true;
    saveData();
});

// Setup Wizard v2: live environment snapshot (Discord, extension, BD, current settings)
ipcMain.handle('wizard:get-live-status', () => {
    return {
        rpcConnected: !!rpcConnected,
        extensionConnected: extensionWsId !== null,
        bdStatus: lastKnownBDStatus || 'unknown',
        setupCompleted: !!setupCompleted,
        autoDetectEnabled: !!autoDetectEnabled,
        clientId: clientId || '',
        language: appSettings.language || 'en',
        theme: appSettings.theme || 'default',
        appSettings: {
            startWithWindows: !!appSettings.startWithWindows,
            startMinimized: !!appSettings.startMinimized,
            closeToTray: !!appSettings.closeToTray,
            autoCheckAppUpdates: appSettings.autoCheckAppUpdates !== false
        }
    };
});

// Setup Wizard v2: single atomic completion handler (avoids 10+ separate IPC saves)
ipcMain.handle('complete-setup-batch', async (event, payload = {}) => {
    const wasCompleted = !!setupCompleted;

    if (payload && payload.skipped === true) {
        if (!wasCompleted) {
            setupCompleted = true;
            appSettings.autoCheckAppUpdates = true;
            applyAppSettings();
            saveData();
        }
        sendToMainWindow('app-data-synced', appSettings);
        return { success: true, skipped: true };
    }

    if (typeof payload.startWithWindows === 'boolean') {
        appSettings.startWithWindows = payload.startWithWindows;
    }
    if (typeof payload.startMinimized === 'boolean') {
        appSettings.startMinimized = payload.startMinimized;
    }
    if (typeof payload.closeToTray === 'boolean') {
        appSettings.closeToTray = payload.closeToTray;
        if (payload.closeToTray) appSettings.trayPromptShown = true;
    }
    if (typeof payload.autoCheckAppUpdates === 'boolean') {
        appSettings.autoCheckAppUpdates = payload.autoCheckAppUpdates;
    }
    if (typeof payload.language === 'string' && payload.language.trim()) {
        appSettings.language = payload.language.trim();
    }
    if (typeof payload.theme === 'string' && payload.theme.trim()) {
        appSettings.theme = payload.theme.trim();
    }

    if (typeof payload.autoDetectEnabled === 'boolean') {
        autoDetectEnabled = payload.autoDetectEnabled;
        if (autoDetectEnabled) {
            startAutoDetection();
        } else {
            stopAutoDetection();
        }
        sendToMainWindow('autodetect-toggled', autoDetectEnabled);
    }

    if (typeof payload.clientId === 'string') {
        const cleanId = payload.clientId.trim().replace(/\D/g, '');
        if (cleanId) {
            clientId = cleanId;
            appSettings.clientId = cleanId;
        }
    }

    const willActivateStarter = !!(payload.starterPreset && payload.activateStarterPreset && typeof payload.starterPreset === 'object');
    if (willActivateStarter) {
        const sp = payload.starterPreset;
        const starterName = String(sp.name || '').trim();
        const starterClientId = String(sp.clientId || clientId || '').trim().replace(/\D/g, '');
        if (starterName) {
            const actType = Number.isFinite(Number(sp.activityType)) ? Number(sp.activityType) : 0;
            const starterObj = {
                name: starterName,
                clientId: starterClientId,
                type: [0, 2, 3, 5].includes(actType) ? actType : 0,
                details: String(sp.details || ''),
                state: String(sp.state || ''),
                largeImageKey: String(sp.largeImageKey || ''),
                largeImageText: String(sp.largeImageText || starterName),
                smallImageKey: '',
                smallImageText: '',
                timestampMode: 'normal',
                useTimer: sp.useTimer !== false,
                timerType: 'elapsed',
                buttons: []
            };

            if (!presets.some(p => p && p.name === starterObj.name)) {
                presets.push(starterObj);
            }

            const starterActivity = buildActivityFromPreset(starterObj);
            starterActivity.clientId = starterClientId || clientId;
            starterActivity.presetName = starterObj.name;
            starterActivity.startTimestamp = Date.now();

            isEnabled = true;
            presenceSources.manualPreset.data = starterActivity;
            presenceSources.manualPreset.active = true;
            presenceSources.manualPreset.clientId = starterActivity.clientId;
            presenceSources.manualPreset.presetName = starterObj.name;
            sendToMainWindow('manual-mode-changed', true);
            // Let updatePresence() handle any required Client ID switch WITH pendingActivity populated
            updatePresence();
        }
    } else if (clientId && clientId !== currentClientId) {
        switchRpcClient(clientId).catch(err => {
            console.error('[Solari] Wizard switchRpcClient error:', err.message);
        });
    }

    setupCompleted = true;
    applyAppSettings();
    saveData();

    sendToMainWindow('app-data-synced', appSettings);
    sendToMainWindow('presets-updated', presets);
    return { success: true };
});

function applyAppSettings() {
    // Only register auto-launch in packaged builds, never in dev mode
    if (app.isPackaged) {
        // Register with --hidden arg when startMinimized is on, so Windows passes it during auto-launch
        const loginArgs = (appSettings.startWithWindows && appSettings.startMinimized) ? ['--hidden'] : [];

        app.setLoginItemSettings({
            openAtLogin: appSettings.startWithWindows,
            path: app.getPath('exe'),
            args: loginArgs
        });
    } else {
        console.log('[Solari] Dev mode: skipping auto-launch registration');
    }
}

// Helper to load translations dynamically from renderer/locales matching language code


// Frontend IPC triggers for the Settings Tab
ipcMain.on('save-app-settings', (event, newSettings) => {
    // Merge newSettings into the global appSettings object
    Object.assign(appSettings, newSettings);

    // v1.11.1: Update telemetry level immediately
    if (telemetry) {
        telemetry.setAdvancedEnabled(appSettings.advancedTelemetry);
    }

    // Check if factory client IDs were disabled
    if (newSettings.useDefaultExtensionClientIds === false) {
        const factoryClientIds = [
            '1461859944390332496', // YouTube
            '1520432295255871498', // YouTube Music
            '1461860225765347472', // Twitch
            '1461881250498482409', // Netflix
            '1511842632240730112'  // Prime Video
        ];
        let presetsChanged = false;
        presets.forEach(p => {
            if (factoryClientIds.includes(p.clientId)) {
                p.clientId = '';
                presetsChanged = true;
            }
        });
        if (presetsChanged && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('presets-updated', presets);
        }
    }

    // Re-apply extension mapping immediately if it changed and extension is active
    if (newSettings.extensionMappings &&
        presenceSources.browserExtension.active &&
        presenceSources.browserExtension._rawData &&
        presenceSources.browserExtension.platform) {
        console.log('[Solari] Extension mapping changed — re-applying current media data immediately...');
        handleBrowserMediaUpdate({
            platform: presenceSources.browserExtension.platform,
            data: presenceSources.browserExtension._rawData
        }, null);
    }

    applyAppSettings(); // Re-register OS-level settings like auto-launch
    saveData();
    console.log('[Solari] Settings unified from frontend:', appSettings);
});

// Single setting update (useful for Wizard toggles)
ipcMain.on('set-setting', (event, key, value) => {
    appSettings[key] = value;

    if (key === 'clientId') {
        const val = String(value || '').trim();
        clientId = val;
        switchRpcClient(val).catch(err => {
            console.error('[Solari] Error switching RPC Client ID on set-setting:', err.message);
        });
    }

    // v1.11.1: Update telemetry level immediately if this key changed
    if (key === 'advancedTelemetry' && telemetry) {
        telemetry.setAdvancedEnabled(value);
    }

    // Check if factory client IDs were disabled
    if (key === 'useDefaultExtensionClientIds' && value === false) {
        const factoryClientIds = [
            '1461859944390332496', // YouTube
            '1520432295255871498', // YouTube Music
            '1461860225765347472', // Twitch
            '1461881250498482409', // Netflix
            '1511842632240730112'  // Prime Video
        ];
        let presetsChanged = false;
        presets.forEach(p => {
            if (factoryClientIds.includes(p.clientId)) {
                p.clientId = '';
                presetsChanged = true;
            }
        });
        if (presetsChanged && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('presets-updated', presets);
        }
    }

    applyAppSettings();
    saveData();
    console.log(`[Solari] Setting updated: ${key} = ${value}`);
});

let activeDialogPromise = null;

function showRendererDialog(options) {
    return new Promise((resolve) => {
        if (!mainWindow || mainWindow.isDestroyed()) {
            resolve({ response: -1, checkboxChecked: false });
            return;
        }
        if (activeDialogPromise) {
            activeDialogPromise.resolve({ response: -1, checkboxChecked: false });
        }
        activeDialogPromise = { resolve };
        sendToMainWindow('show-custom-dialog', options);
    });
}

ipcMain.on('dialog-response', (event, result) => {
    if (activeDialogPromise) {
        activeDialogPromise.resolve(result);
        activeDialogPromise = null;
    }
});

// ===== UNINSTALL HANDLER =====
ipcMain.on('uninstall-app', async () => {
    // Step 1: Confirm with user
    const { response } = await showRendererDialog({
        type: 'warning',
        title: 'Desinstalar Solari',
        message: 'Tem certeza que quer desinstalar o Solari?',
        detail: 'O aplicativo será removido do sistema. Seus dados de configuração serão mantidos.',
        buttons: ['Cancelar', 'Desinstalar'],
        defaultId: 0,
        cancelId: 0
    });

    if (response !== 1) return; // User cancelled

    // Step 2: Find the NSIS uninstaller
    // Safer way: Look exactly where the current Solari.exe is running from
    const uninstallerPath = path.join(path.dirname(process.execPath), 'Uninstall Solari.exe');

    if (!fs.existsSync(uninstallerPath)) {
        // Fallback for some NSIS configurations that might put it in LocalAppData
        const fallbackPath = path.join(
            app.getPath('appData').replace('Roaming', 'Local'),
            'solari',
            'Uninstall Solari.exe'
        );

        if (fs.existsSync(fallbackPath)) {
            runUninstaller(fallbackPath);
            return;
        }

        // Portable/dev mode — no uninstaller available
        await showRendererDialog({
            type: 'info',
            title: 'Solari',
            message: 'Desinstalador não encontrado.',
            detail: `O desinstalador deveria estar em: ${uninstallerPath}\n\nSe você está em modo de desenvolvimento ou usando a versão portátil, não há desinstalador.`
        });
        return;
    }

    runUninstaller(uninstallerPath);

    function runUninstaller(p) {
        console.log('[Solari] Launching uninstaller:', p);
        const child = spawn(p, [], {
            detached: true,
            stdio: 'ignore'
        });
        child.unref();
        setTimeout(() => app.exit(0), 500);
    }
});

ipcMain.on('trigger-update-check', async (event, labels) => {
    // the label texts will now be built directly from the frontend strings
    await checkForUpdates(labels || {
        title: 'Atualizações',
        updateAvailable: 'Update Available!',
        updateMessage: 'A new version of Solari is available.',
        downloadNow: 'Download Now',
        later: 'Later',
        noUpdates: 'You are using the latest version!',
        checkingUpdates: 'Checking for updates...'
    });
});

// ===== IN-APP UPDATE BUTTON (v1.10.0) =====

// Obsolete fetch function removed. Manual flow now uses UpdateManager.

// Silent update check — returns {hasUpdate, latestVersion} without showing dialogs
ipcMain.handle('check-update-silent', async () => {
    return await UpdateManager.checkUpdateSilent();
});

let pendingBackgroundUpdateVersion = null;
let backgroundUpdateInterval = null;

function notifyUpdateReady(info) {
    const version = (info && info.version) ? String(info.version) : '';
    if (!version) return;
    pendingBackgroundUpdateVersion = version;

    if (tray) {
        tray.setToolTip(`Solari — Update v${version} ready`);
        updateTrayMenu();
    }

    sendToMainWindow('update-ready-notify', { version, mode: info.mode || 'delta_ready' });

    try {
        if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
            const notif = new Notification({
                title: `Solari v${version} ready`,
                body: t_main('tray.updateReadyBody', 'Click to restart and apply the update.'),
                icon: ICON_PATH
            });
            notif.on('click', () => {
                UpdateManager.installUpdateAndRestart();
            });
            notif.show();
        }
    } catch (err) {
        console.warn('[Solari] Failed to show update notification:', err.message);
    }
}

UpdateManager.setBackgroundUpdateReadyHandler(notifyUpdateReady);

// Trigger update via splash: use the SAME flow as the auto-update that already works
// Instead of relaunching, hide the main window and run checkUpdateViaSplash() directly
ipcMain.on('trigger-update-via-splash', async () => {
    if (UpdateManager.isUpdateReady()) {
        console.log('[Solari] Update already staged in background. Restarting to apply...');
        UpdateManager.installUpdateAndRestart();
        return;
    }

    console.log('[Solari] User requested update via in-app button. Running update flow in current instance...');

    // 1. Hide the main window (same as if we were on splash screen)
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.hide();
    }

    // 2. Create fresh splash window
    createSplashWindow();

    // 3. Connect updater_manager to this splash window
    UpdateManager.setSplashSenders(sendSplashStatus, sendSplashProgress);

    // 4. Run the update check via electron-updater / delta updater
    const willRestart = await UpdateManager.checkUpdateViaSplash();

    if (willRestart) {
        // electron-updater or delta relaunch will handle install and restart natively
        console.log('[Solari] Update ready, restarting to apply.');
        setTimeout(() => UpdateManager.installUpdateAndRestart(), 1000);
        return;
    }

    // 5. If no update found or error occurred, close splash and show main
    console.log('[Solari] No update found or error during download. Restoring main window.');

    // Notify renderer to stop the infinite loading spinner on the badge
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-check-finished', false);
    }

    if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.close();
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
    }
});


// Check for updates via UpdateManager (unified flow)
async function checkForUpdates(labels) {

    // 1. Show "Checking..." state to user if app is already open
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('show-toast', {
            title: labels.title || 'Atualizações',
            message: labels.checkingUpdates || 'Checking for updates...',
            type: 'info'
        });
    }

    try {
        const result = await UpdateManager.checkUpdateSilent();

        if (result.hasUpdate) {
            showRendererDialog({
                type: 'info',
                title: labels.updateAvailable,
                message: labels.updateMessage,
                detail: `${labels.updateAvailable}\n\nVersão atual: v${result.currentVersion}\nNova versão: v${result.latestVersion}`,
                buttons: [labels.downloadNow, labels.later],
                defaultId: 0,
                cancelId: 1
            }).then((boxResult) => {
                if (boxResult && boxResult.response === 0) {
                    // Trigger the splash download UI
                    ipcMain.emit('trigger-update-via-splash');
                }
            });
        } else {
            showRendererDialog({
                type: 'info',
                title: labels.title || 'Solari',
                message: labels.noUpdates,
                detail: `Versão atual: v${result.currentVersion}`
            });
        }
    } catch (err) {
        console.error('[Solari] Manual update check error:', err);
        showRendererDialog({
            type: 'info',
            title: labels.title || 'Solari',
            message: labels.noUpdates,
            detail: `Versão atual: v${CONSTANTS.APP_VERSION}`
        });
    }
}

// ===== SPLASH SCREEN & AUTO UPDATE SYSTEM =====

let splashWindow = null;

function createSplashWindow() {
    splashWindow = WindowManager.createSplashWindow();
    return splashWindow;
}

function sendSplashStatus(state, message) {
    WindowManager.sendSplashStatus(state, message);
    // Keep local ref in sync
    splashWindow = WindowManager.getSplashWindow();
}

function sendSplashProgress(percent, downloaded, total) {
    WindowManager.sendSplashProgress(percent, downloaded, total);
}

/**
 * Check for app updates during splash. Returns true if an update is being installed (app will restart).
 * Delegates to UpdateManager (electron-updater) with fallback support.
 */
async function checkUpdateViaSplash() {
    if (process.env.NODE_ENV === 'development') {
        return false;
    }

    // Connect updater_manager to the current splash window
    UpdateManager.setSplashSenders(sendSplashStatus, sendSplashProgress);

    const willRestart = await UpdateManager.checkUpdateViaSplash();

    if (willRestart) {
        // Give splash screen a brief moment to show "Applying/Installing..." before restart
        const delayMs = (typeof UpdateManager.isPendingDeltaRestart === 'function' && UpdateManager.isPendingDeltaRestart())
            ? 600
            : 1500;
        await new Promise(r => setTimeout(r, delayMs));
        UpdateManager.installUpdateAndRestart();
    }

    return willRestart;
}

/**
 * Extract @version from BetterDiscord plugin metadata header.
 * Returns version string (e.g. '2.0.2') or null if not found.
 */
function extractPluginVersion(content) {
    const match = content.match(/@version\s+(\S+)/);
    return match ? match[1] : null;
}

/**
 * Update plugins during splash screen.
 * Compares @version metadata instead of raw content to avoid
 * false positives from line-ending differences (CRLF vs LF).
 */
function updatePluginsViaSplash({ silentSplash = false } = {}) {
    return new Promise((resolve) => {
        const updatedPlugins = [];
        if (!silentSplash) {
            sendSplashStatus('updating-plugins', 'Checking plugin updates...');
        }

        const pluginsPath = getBDPluginsPath();
        if (!pluginsPath || !fs.existsSync(pluginsPath)) {
            resolve(updatedPlugins);
            return;
        }

        const plugins = [
            { name: 'SpotifySync.plugin.js', url: 'https://gitlab.com/TheDroidBR/solari/-/raw/main/plugins/SpotifySync.plugin.js' },
            { name: 'SmartAFKDetector.plugin.js', url: 'https://gitlab.com/TheDroidBR/solari/-/raw/main/plugins/SmartAFKDetector.plugin.js' }
        ];

        let remaining = 0;
        let updatedCount = 0;

        // Count installed plugins
        for (const plugin of plugins) {
            if (fs.existsSync(path.join(pluginsPath, plugin.name))) {
                remaining++;
            }
        }

        if (remaining === 0) {
            resolve(updatedPlugins);
            return;
        }

        for (const plugin of plugins) {
            const filePath = path.join(pluginsPath, plugin.name);
            if (!fs.existsSync(filePath)) continue;

            downloadPluginToString(plugin.url).then(remoteContent => {
                if (remoteContent) {
                    try {
                        const localContent = fs.readFileSync(filePath, 'utf8');
                        const localVersion = extractPluginVersion(localContent);
                        const remoteVersion = extractPluginVersion(remoteContent);

                        console.log(`[Solari Updater] ${plugin.name}: local=${localVersion}, remote=${remoteVersion}`);

                        if (remoteVersion && localVersion !== remoteVersion) {
                            fs.writeFileSync(filePath, remoteContent, 'utf8');
                            updatedCount++;
                            updatedPlugins.push({ name: plugin.name, from: localVersion, to: remoteVersion });
                            console.log(`[Solari Updater] Plugin updated: ${plugin.name} (${localVersion} -> ${remoteVersion})`);
                        }
                    } catch (e) {
                        console.error(`[Solari Updater] Plugin update error (${plugin.name}):`, e);
                    }
                }

                remaining--;
                if (remaining <= 0) {
                    if (updatedCount > 0 && !silentSplash) {
                        sendSplashStatus('updating-plugins', `${updatedCount} plugin(s) updated!`);
                    }
                    resolve(updatedPlugins);
                }
            }).catch(() => {
                remaining--;
                if (remaining <= 0) resolve(updatedPlugins);
            });
        }
    });
}

/**
 * Show changelog if this is the first launch of a new version.
 * Uses the in-memory `lastSeenVersion` variable (loaded by loadData, saved by saveData).
 */
function showChangelog(force = false) {
    try {
        const pkg = { version: CONSTANTS.APP_VERSION };
        const currentVersion = pkg.version;

        if (!force && currentVersion === lastSeenVersion) {
            console.log('[Solari] Same version as last launch, skipping changelog.');
            return;
        }

        if (!force) {
            console.log(`[Solari] New version detected! ${lastSeenVersion} -> ${currentVersion}`);
            // Update in-memory variable and persist via saveData()
            lastSeenVersion = currentVersion;
            saveData();
        }

        // Fetch changelog from GitHub first
        const request = net.request({
            url: `https://api.github.com/repos/TheDroidBR/Solari/releases/tags/v${currentVersion}`,
            method: 'GET',
            headers: {
                'User-Agent': 'Solari-AutoUpdater',
                'Accept': 'application/vnd.github.v3+json'
            }
        });

        request.on('response', (res) => {
            let data = Buffer.alloc(0);
            res.on('data', chunk => data = Buffer.concat([data, chunk]));
            res.on('end', async () => {
                if (res.statusCode === 200) {
                    try {
                        const release = JSON.parse(data.toString());
                        if (release.body && mainWindow && !mainWindow.isDestroyed()) {
                            console.log('[Solari] Sending GitHub changelog to renderer...');
                            mainWindow.webContents.send('show-changelog', {
                                version: currentVersion,
                                body: release.body,
                                name: release.name || `v${currentVersion}`
                            });
                        }
                    } catch (e) { console.error('[Solari] GitHub changelog parse error:', e); }
                } else {
                    console.warn(`[Solari] GitHub changelog failed (${res.statusCode}). Trying GitLab Fallback...`);
                    // FALLBACK: Fetch CHANGELOG.md from GitLab
                    try {
                        const gitlabUrl = 'https://gitlab.com/TheDroidBR/solari/-/raw/main/CHANGELOG.md';
                        const glRequest = net.request(gitlabUrl);
                        glRequest.on('response', (glRes) => {
                            let glData = '';
                            glRes.on('data', c => glData += c.toString('utf8'));
                            glRes.on('end', () => {
                                if (glRes.statusCode === 200 && mainWindow && !mainWindow.isDestroyed()) {
                                    // Simple extract: find ## [version] section
                                    const lines = glData.split('\n');
                                    let found = false;
                                    let body = '';
                                    for (const line of lines) {
                                        if (line.includes(`## [${currentVersion}]`)) { found = true; continue; }
                                        if (found && line.startsWith('## ')) break;
                                        if (found) body += line + '\n';
                                    }
                                    if (found && body.trim()) {
                                        console.log('[Solari] Sending GitLab changelog (extracted) to renderer...');
                                        mainWindow.webContents.send('show-changelog', {
                                            version: currentVersion,
                                            body: body.trim(),
                                            name: `v${currentVersion}`
                                        });
                                    }
                                }
                            });
                        });
                        glRequest.end();
                    } catch (e) { console.error('[Solari] GitLab fallback error:', e); }
                }
            });
        });
        request.on('error', (e) => {
            console.error('[Solari] Changelog network error:', e);
        });
        request.end();
    } catch (e) {
        console.error('[Solari] showChangelog error:', e);
    }
}

ipcMain.on('request-changelog', () => {
    shell.openExternal('https://solarirpc.com/changelog.html');
});

ipcMain.on('open-external-url', (event, url) => {
    try {
        const protocol = new URL(url).protocol;
        if (['https:', 'http:'].includes(protocol)) {
            if (process.platform === 'win32') {
                try {
                    const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
                    child.unref();
                    child.on('error', (err) => {
                        console.error('[Solari] explorer open failed, falling back to shell:', err);
                        shell.openExternal(url).catch(() => { });
                    });
                } catch (e) {
                    console.error('[Solari] explorer spawn threw, falling back to shell:', e);
                    shell.openExternal(url).catch(() => { });
                }
            } else {
                shell.openExternal(url).catch(() => { });
            }
        }
    } catch (e) {
        console.error('[Solari] Failed to open external URL:', e);
    }
});



async function updatePluginsOnStartup() {
    console.log('[Solari] Checking for plugin updates...');
    const pluginsPath = getBDPluginsPath();
    if (!fs.existsSync(pluginsPath)) return;

    const plugins = [
        { name: 'SpotifySync.plugin.js', url: 'https://gitlab.com/TheDroidBR/solari/-/raw/main/plugins/SpotifySync.plugin.js' },
        { name: 'SmartAFKDetector.plugin.js', url: 'https://gitlab.com/TheDroidBR/solari/-/raw/main/plugins/SmartAFKDetector.plugin.js' }
    ];

    let updatedCount = 0;

    for (const plugin of plugins) {
        const filePath = path.join(pluginsPath, plugin.name);
        if (fs.existsSync(filePath)) {
            downloadPluginToString(plugin.url).then(remoteContent => {
                if (!remoteContent) return;

                try {
                    const localContent = fs.readFileSync(filePath, 'utf8');
                    if (localContent.trim() !== remoteContent.trim()) {
                        fs.writeFileSync(filePath, remoteContent);
                        console.log(`[Solari] Updated plugin: ${plugin.name}`);
                        updatedCount++;
                        sendToast('Plugin Updated', `${plugin.name} was auto-updated`, 'success');
                    }
                } catch (e) {
                    console.error(`[Solari] Error updating ${plugin.name}:`, e);
                }
            });
        }
    }
}

// Plugin download with 2MB size limit to prevent memory abuse
const MAX_PLUGIN_SIZE = 2 * 1024 * 1024; // 2MB

function downloadPluginToString(url) {
    return new Promise(resolve => {
        let settled = false;
        let timeout = null;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            if (timeout) clearTimeout(timeout);
            resolve(val);
        };

        const request = net.request({
            url: url,
            method: 'GET',
            redirect: 'follow',
            headers: {
                'User-Agent': `Mozilla/5.0 (${CONSTANTS.APP_USER_AGENT}; Windows 10)`,
                'Accept': '*/*'
            }
        });

        timeout = setTimeout(() => {
            try { request.abort(); } catch { }
            finish(null);
        }, 15000);

        request.on('response', (res) => {
            if (res.statusCode !== 200) { finish(null); return; }
            let data = '';
            let size = 0;
            res.on('data', c => {
                size += c.length;
                if (size > MAX_PLUGIN_SIZE) {
                    console.error('[Solari] Plugin download exceeds 2MB limit, aborting.');
                    try { request.abort(); } catch { }
                    finish(null);
                    return;
                }
                data += c.toString('utf8');
            });
            res.on('end', () => finish(data));
        });

        request.on('error', () => finish(null));
        request.end();
    });
}

// Compare version strings (returns 1 if v1 > v2, -1 if v1 < v2, 0 if equal)
function compareVersions(v1, v2) {
    if (!v1 || !v2) return 0;
    const parts1 = String(v1).split('.').map(p => parseInt(p, 10) || 0);
    const parts2 = String(v2).split('.').map(p => parseInt(p, 10) || 0);

    for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
        const p1 = parts1[i] || 0;
        const p2 = parts2[i] || 0;
        if (p1 > p2) return 1;
        if (p1 < p2) return -1;
    }
    return 0;
}

function setLanguage(lang) {
    // v1.10 fix: Load locale BEFORE saveData to prevent stale locale in tray menu
    loadLocale(lang);
    appSettings.language = lang;
    saveData();
    updateTrayMenu(); // Update tray menu with new language

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('language-changed', lang);
    }
    if (autoDetectWindow && !autoDetectWindow.isDestroyed()) {
        autoDetectWindow.webContents.send('language-changed', lang);
    }
    // Broadcast language change to all connected plugins
    if (wss) {
        wss.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                try {
                    client.send(JSON.stringify({ type: 'set_language', language: lang }));
                } catch (e) { /* client disconnected */ }
            }
        });
    }
}

// IPC Listener for Language Change
ipcMain.on('save-language', (event, lang) => {
    setLanguage(lang);
});

function getLabels() {
    const isEn = appSettings && appSettings.language === 'en';
    return {
        clientIdTitle: isEn ? 'Discord Client ID' : 'Client ID do Discord',
        clientIdNotConfigured: isEn ? 'Not configured' : 'Não configurado',
        clientIdUpdated: isEn ? 'Client ID Updated' : 'Client ID Atualizado',
        clientIdMessage: isEn ? 'Your Client ID has been updated to:' : 'Seu Client ID foi atualizado para:',
        restartRequired: isEn ? 'Please toggle Solari off and on to apply.' : 'Por favor, desligue e ligue o Solari para aplicar.',
        rpcErrorTitle: isEn ? 'Discord RPC Error' : 'Erro no Discord RPC',
        rpcErrorClient: isEn ? 'Verification failed. Please check your Client ID.' : 'Falha na verificação. Verifique seu Client ID.',
        discordNotRunning: isEn ? 'Discord is not running' : 'O Discord não está aberto'
    };
}

function openClientIdDialog() {
    const labels = getLabels();

    // Create a simple input window
    const inputWindow = new BrowserWindow({
        width: 500,
        height: 300,
        parent: mainWindow,
        modal: true,
        resizable: false,
        title: labels.clientIdTitle,
        icon: ICON_PATH,
        webPreferences: { nodeIntegration: true, contextIsolation: false }
    });

    inputWindow.setMenu(null);

    let currentId = labels.clientIdNotConfigured;
    if (clientId && clientId.length > 4) {
        currentId = '••••••' + clientId.slice(-4);
    } else if (clientId) {
        currentId = '••••••'; // If very short, mask all
    }
    const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
        <style>
            body {
                font-family: 'Segoe UI', sans-serif;
                background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
                color: white;
                padding: 20px;
                margin: 0;
            }
            h2 { margin-top: 0; color: #5865f2; }
            .info { font-size: 12px; color: #aaa; margin: 10px 0; }
            input {
                width: 100%;
                padding: 12px;
                font-size: 14px;
                border: 2px solid #5865f2;
                border-radius: 8px;
                background: #2a2a4a;
                color: white;
                box-sizing: border-box;
                margin: 10px 0;
            }
            input:focus { outline: none; border-color: #7289da; }
            .buttons { display: flex; gap: 10px; margin-top: 15px; }
            button {
                flex: 1;
                padding: 12px;
                border: none;
                border-radius: 8px;
                font-size: 14px;
                cursor: pointer;
                transition: all 0.2s;
            }
            .btn-cancel { background: #4a4a6a; color: white; }
            .btn-cancel:hover { background: #5a5a7a; }
            .btn-save { background: #5865f2; color: white; }
            .btn-save:hover { background: #4752c4; }
            .current { background: #2a2a4a; padding: 10px; border-radius: 8px; font-family: monospace; word-break: break-all; }
        </style>
    </head>
    <body>
        <h2>${labels.clientIdHeader}</h2>
        <p class="info">${labels.clientIdCurrent} <span class="current">${currentId}</span></p>
        <p class="info">
            ${labels.clientIdInstructions}<br>
            ${labels.clientIdStep1}<br>
            ${labels.clientIdStep2}
        </p>
        <div style="position: relative;">
            <input type="password" id="clientId" placeholder="${labels.clientIdPlaceholder}" value="${clientId}" style="padding-right: 40px;">
            <button onclick="toggleVisibility()" style="position: absolute; right: 5px; top: 11px; background: transparent; color: #aaa; width: auto; padding: 5px; font-size: 16px; border: none; cursor: pointer;">👁️</button>
        </div>
        <div class="buttons">
            <button class="btn-cancel" onclick="window.close()">${labels.clientIdCancel}</button>
            <button class="btn-save" onclick="save()">${labels.clientIdSave}</button>
        </div>
        <script>
            const { ipcRenderer } = require('electron');
            const errorMsg = "${labels.clientIdInvalid}";
            function save() {
                const newId = document.getElementById('clientId').value.trim();
                if (newId) {
                    ipcRenderer.send('set-client-id', newId);
                    window.close();
                } else {
                    alert(errorMsg);
                }
            }
            document.getElementById('clientId').addEventListener('keypress', (e) => {
                if (e.key === 'Enter') save();
            });
            function toggleVisibility() {
                const input = document.getElementById('clientId');
                const btn = document.querySelector('button[onclick="toggleVisibility()"]');
                if (input.type === 'password') {
                    input.type = 'text';
                    btn.innerText = '🔒';
                } else {
                    input.type = 'password';
                    btn.innerText = '👁️';
                }
            }
        </script>
    </body>
    </html>
    `;

    inputWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(htmlContent));
}

function createTray() {
    let icon;
    try {
        const iconBuffer = fs.readFileSync(ICON_PATH);
        // Check PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
        const header = iconBuffer.slice(0, 8);
        const isValidPNG = header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4E && header[3] === 0x47;
        icon = nativeImage.createFromBuffer(iconBuffer);
        if (!isValidPNG) {
            console.error('[Solari] Icon file is not a valid PNG');
        }
    } catch (error) {
        console.error('[Solari] Failed to read icon file:', error.message);
        icon = nativeImage.createEmpty();
    }

    if (icon.isEmpty()) {
        console.error('[Solari] Tray icon is empty! Skipping Tray creation to prevent crash.');
        return; // Don't create tray if icon is invalid
    }

    try {
        tray = new Tray(icon);
        tray.setToolTip('Solari');

        updateTrayMenu();
        tray.on('double-click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });

        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Tray created successfully.');

        // Hide console on startup
        setTimeout(() => {
            toggleConsoleWindow(false);
        }, 500);
    } catch (error) {
        console.error('[ERROR] Failed to create Tray:', error);
    }
}

function updateTrayMenu() {
    const labels = {
        open: t_main('tray.openSolari', 'Open Solari'),
        showConsole: t_main('tray.showConsole', '🔳 Show Console'),
        hideConsole: t_main('tray.hideConsole', '🔲 Hide Console'),
        autoDetect: t_main('app.autoDetect', 'Auto-Detect'),
        presets: t_main('presets.title', 'Presets'),
        noPresets: t_main('presets.noPresets', '(No presets)'),
        exit: t_main('tray.exit', 'Exit')
    };


    // Build presets submenu
    const presetMenuItems = presets.length > 0
        ? presets.map(preset => ({
            label: preset.name,
            click: () => {
                loadPresetActivity(preset, true); // True = Manual Mode
                if (mainWindow) {
                    mainWindow.webContents.send('preset-auto-loaded', preset.name);
                }
            }
        }))
        : [{ label: labels.noPresets, enabled: false }];

    const contextMenu = Menu.buildFromTemplate([
        ...(pendingBackgroundUpdateVersion ? [
            {
                label: `🔄 ${t_main('tray.restartToUpdate', 'Restart to update')} (v${pendingBackgroundUpdateVersion})`,
                click: () => { UpdateManager.installUpdateAndRestart(); }
            },
            { type: 'separator' }
        ] : []),
        { label: labels.open, click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
        { type: 'separator' },
        {
            label: `${autoDetectEnabled ? '✅' : '⬜'} ${labels.autoDetect}`,
            click: () => {
                autoDetectEnabled = !autoDetectEnabled;
                if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Auto-detect toggled:', autoDetectEnabled);
                saveData();
                if (autoDetectEnabled) {
                    startAutoDetection();
                } else {
                    stopAutoDetection();
                }
                updateTrayMenu(); // Refresh menu to show new state
                if (mainWindow) {
                    mainWindow.webContents.send('autodetect-toggled', autoDetectEnabled);
                }
            }
        },
        {
            label: `📋 ${labels.presets}`,
            submenu: presetMenuItems
        },
        // Console toggle - only show in dev mode (not packaged)
        ...(app.isPackaged ? [] : [{
            label: consoleVisible ? labels.hideConsole : labels.showConsole,
            click: () => { toggleConsoleWindow(!consoleVisible); }
        }]),
        { type: 'separator' },
        { label: labels.exit, click: () => { isQuitting = true; app.quit(); } }
    ]);
    if (tray) tray.setContextMenu(contextMenu);
}

function toggleConsoleWindow(show) {
    if (process.platform !== 'win32') return;

    consoleVisible = show;
    const showState = show ? 5 : 0; // 5 = SW_SHOW, 0 = SW_HIDE

    const psScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class ConsoleHelper {
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    
    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    
    [DllImport("user32.dll")]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    
    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);
    
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
}
"@

$callback = {
    param($hwnd, $lparam)
    $length = [ConsoleHelper]::GetWindowTextLength($hwnd)
    if ($length -gt 0) {
        $sb = New-Object System.Text.StringBuilder($length + 1)
        [ConsoleHelper]::GetWindowText($hwnd, $sb, $sb.Capacity) | Out-Null
        $title = $sb.ToString()
        if ($title -like "*cmd.exe*" -or $title -like "*Administrador*cmd*") {
            [ConsoleHelper]::ShowWindow($hwnd, ${showState})
        }
    }
    return $true
}

[ConsoleHelper]::EnumWindows($callback, [IntPtr]::Zero)
`;

    try {
        const encodedScript = Buffer.from(psScript, 'utf16le').toString('base64');
        const child = spawn('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy', 'Bypass',
            '-EncodedCommand', encodedScript
        ], { windowsHide: true });

        child.on('close', (code) => {
            if (code === 0) {
                console.log(`[Solari] Console window ${show ? 'shown' : 'hidden'}`);
            } else {
                console.warn(`[Solari] Console toggle exited with code ${code}`);
            }
            updateTrayMenu();
        });

        child.on('error', (err) => {
            console.error('[Solari] Console toggle spawn error:', err);
            updateTrayMenu();
        });
    } catch (e) {
        console.error('[Solari] Failed to execute console toggle:', e.message);
        updateTrayMenu();
    }
}

function startExtensionStatsTracking() {
    if (extensionStatsInterval) {
        clearInterval(extensionStatsInterval);
    }

    extensionStatsInterval = setInterval(() => {
        if (presenceSources.browserExtension.active && presenceSources.browserExtension.platform) {
            const plat = presenceSources.browserExtension.platform.toLowerCase();
            if (extensionStats[plat] === undefined) {
                extensionStats[plat] = 0;
            }
            extensionStats[plat] += 1000;

            extensionStatsSaveCounter++;
            if (extensionStatsSaveCounter >= 10) {
                extensionStatsSaveCounter = 0;
                saveData();
            }
        }
    }, 1000);
}

// System-wide AFK detection using Electron's powerMonitor
function startSystemAFKCheck() {
    if (systemAFKCheckInterval) {
        clearInterval(systemAFKCheckInterval);
    }

    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari] Starting system AFK check (timeout: ${systemAFKSettings.timeoutMinutes} min)`);

    let debugCounter = 0;

    systemAFKCheckInterval = setInterval(() => {
        if (!systemAFKSettings.enabled) return;

        try {
            // FEATURE: Disable AFK when specific preset is active
            // Only skip AFK if the current preset is in the afkDisabledPresets list
            const shouldDisableAfk = currentDetectedPresetName &&
                systemAFKSettings.afkDisabledPresets &&
                systemAFKSettings.afkDisabledPresets.includes(currentDetectedPresetName);

            if (shouldDisableAfk) {
                // Send "not idle" to plugins when AFK-disabled preset is active
                if (wss) {
                    wss.clients.forEach(client => {
                        if (client.readyState === WebSocket.OPEN) {
                            client.send(JSON.stringify({
                                type: 'system_idle_update',
                                idleSeconds: 0,
                                idleMinutes: 0,
                                isIdle: false,
                                presetActive: true, // Flag to indicate preset override
                                timeoutMinutes: systemAFKSettings.timeoutMinutes
                            }));
                        }
                    });
                }
                // Reset state so when preset ends, AFK can trigger again
                if (lastSystemIdleState === true) {
                    lastSystemIdleState = false;
                    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari] AFK disabled for preset: ${currentDetectedPresetName}`);
                }
                return; // Skip normal idle check
            }

            const idleSeconds = powerMonitor.getSystemIdleTime();
            const idleMinutes = idleSeconds / 60;
            const isIdle = idleMinutes >= systemAFKSettings.timeoutMinutes;

            // Log every 6th check (every 30 seconds) for debugging
            // Log every check (every 5 seconds) for deep debugging requested by user
            debugCounter++;
            if (debugCounter >= 6) {
                debugCounter = 0;
                if (CONSTANTS.DEBUG_MODE) console.log(`[Solari] Idle check: ${idleSeconds}s (${idleMinutes.toFixed(2)} min) | State: ${isIdle ? 'IDLE' : 'ACTIVE'} | LastState: ${lastSystemIdleState ? 'IDLE' : 'ACTIVE'}`);
            }

            // Send update if:
            // 1. State changed (idle <-> active), OR
            // 2. Currently idle (so plugin can upgrade tiers based on increasing idle time)
            const stateChanged = isIdle !== lastSystemIdleState;

            // Update state tracking
            if (stateChanged) {
                lastSystemIdleState = isIdle;
                if (CONSTANTS.DEBUG_MODE) console.log(`[Solari] *** STATE CHANGED *** System idle: ${isIdle ? 'IDLE' : 'ACTIVE'} (idle for ${idleMinutes.toFixed(2)} min)`);
            }

            // v1.10 optimization: Only send to renderer on state change (not every poll)
            if (stateChanged && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('system-afk-update', {
                    isIdle,
                    idleSeconds,
                    idleMinutes: parseFloat(idleMinutes.toFixed(2))
                });
            }

            // v1.10 optimization: Only send to plugins on state change OR while idle (for tier progression)
            if ((stateChanged || isIdle) && wss) {
                wss.clients.forEach(client => {
                    if (client.readyState === WebSocket.OPEN) {
                        try {
                            client.send(JSON.stringify({
                                type: 'system_idle_update',
                                idleSeconds,
                                idleMinutes: parseFloat(idleMinutes.toFixed(2)),
                                isIdle,
                                timeoutMinutes: systemAFKSettings.timeoutMinutes
                            }));
                        } catch (e) { /* client disconnected mid-send */ }
                    }
                });
            }
        } catch (e) {
            console.error('[Solari] Error checking system idle time:', e);
        }
    }, CONSTANTS.AFK_CHECK_INTERVAL_MS);
}

function stopSystemAFKCheck() {
    if (systemAFKCheckInterval) {
        clearInterval(systemAFKCheckInterval);
        systemAFKCheckInterval = null;
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] System AFK check stopped');
    }
}

let _trayPromptOpen = false;

function getTrayPromptCopy() {
    const lang = String(appSettings.language || 'en').toLowerCase();
    if (lang.startsWith('pt')) {
        return {
            title: 'Manter o Solari ativo na bandeja?',
            message: 'Fechar o app encerra seu Rich Presence no Discord.',
            detail: 'Se minimizar para a bandeja, o Solari continua leve em segundo plano exibindo seu status e atualizando silenciosamente.',
            buttons: ['Fechar o app', 'Minimizar para a bandeja']
        };
    }
    if (lang.startsWith('es')) {
        return {
            title: '¿Mantener Solari en la bandeja?',
            message: 'Cerrar la app detiene tu Rich Presence en Discord.',
            detail: 'Al minimizar a la bandeja, Solari sigue ligero en segundo plano mostrando tu estado y actualizándose en silencio.',
            buttons: ['Cerrar la app', 'Minimizar a la bandeja']
        };
    }
    if (lang.startsWith('de')) {
        return {
            title: 'Solari in der Taskleiste aktiv halten?',
            message: 'Beim Schließen wird deine Discord Rich Presence beendet.',
            detail: 'Im Infobereich bleibt Solari leichtgewichtig aktiv und hält deinen Status sowie Updates im Hintergrund aktuell.',
            buttons: ['App schließen', 'In den Infobereich minimieren']
        };
    }
    return {
        title: 'Keep Solari running in the tray?',
        message: 'Closing the app stops your Discord Rich Presence.',
        detail: 'Minimizing to the tray keeps Solari lightweight in the background so your status stays live and updates silently.',
        buttons: ['Quit App', 'Minimize to Tray']
    };
}

function createWindow() {
    // Log process args for debugging auto-launch detection
    if (CONSTANTS.DEBUG_MODE) console.log('[Solari] process.argv:', JSON.stringify(process.argv));

    mainWindow = WindowManager.createMainWindow({
        onClose: (event) => {
            if (!isQuitting) {
                if (appSettings.closeToTray) {
                    event.preventDefault();
                    mainWindow.hide();
                    return false;
                }
                if (!appSettings.trayPromptShown && setupCompleted && !_trayPromptOpen) {
                    event.preventDefault();
                    _trayPromptOpen = true;
                    const copy = getTrayPromptCopy();
                    showRendererDialog({
                        type: 'question',
                        title: copy.title,
                        message: copy.message,
                        detail: copy.detail,
                        buttons: copy.buttons,
                        defaultId: 1,
                        cancelId: 0
                    }).then(({ response }) => {
                        _trayPromptOpen = false;
                        appSettings.trayPromptShown = true;
                        if (response === 1) {
                            appSettings.closeToTray = true;
                            saveData();
                            if (mainWindow && !mainWindow.isDestroyed()) {
                                sendToMainWindow('app-data-synced', appSettings);
                                mainWindow.hide();
                            }
                        } else if (response === 0) {
                            saveData();
                            isQuitting = true;
                            app.quit();
                        } else {
                            saveData();
                        }
                    }).catch(() => {
                        _trayPromptOpen = false;
                    });
                    return false;
                } else {
                    isQuitting = true;
                    app.quit();
                }
            }
            return true;
        }
    });

    global.isMainWindowVisible = true;

    mainWindow.on('minimize', () => {
        global.isMainWindowVisible = false;
        handleMainWindowVisibilityChange();
    });

    mainWindow.on('restore', () => {
        global.isMainWindowVisible = true;
        handleMainWindowVisibilityChange();
    });

    mainWindow.on('hide', () => {
        global.isMainWindowVisible = false;
        handleMainWindowVisibilityChange();
    });

    mainWindow.on('show', () => {
        global.isMainWindowVisible = true;
        handleMainWindowVisibilityChange();
    });
}

app.on('before-quit', () => { isQuitting = true; });

let rpcHealthCheckInterval = null; // Global reference to health check interval

function initializeDiscordRPC(targetClientId = null) {
    // Stop any previous health checks from older instances
    if (rpcHealthCheckInterval) {
        clearInterval(rpcHealthCheckInterval);
        rpcHealthCheckInterval = null;
    }

    // Use specified targetClientId, or fall back to global clientId
    const useClientId = targetClientId || clientId;
    currentClientId = useClientId;

    // Register the client ID - required for activity types to work
    console.log('[Solari] Initializing Discord RPC with clientId:', useClientId || '(EMPTY)');
    if (!useClientId) {
        console.log('[Solari] WARNING: clientId is empty! RPC will not work.');
    }

    // Lazy Load module
    if (!DiscordRPC) DiscordRPC = require('discord-rpc');

    DiscordRPC.register(useClientId);

    let connectionAttempts = 0;
    let isReconnecting = false; // Prevent multiple simultaneous reconnection attempts
    let reconnectTimeout = null;
    // initializeDiscordRPC reconnects infinitely by design (never give up)
    // maxAttempts is only used for logging, not for stopping

    const scheduleReconnect = (delayMs) => {
        // GUARD: If global Client ID has changed since this closure was created, abort!
        if (currentClientId !== useClientId) {
            console.log('[Solari] Aborting reconnect for old Client ID:', useClientId);
            return;
        }

        if (reconnectTimeout) {
            clearTimeout(reconnectTimeout);
        }
        reconnectTimeout = setTimeout(() => {
            reconnectTimeout = null;
            attemptConnection();
        }, delayMs);
    };

    const attemptConnection = () => {
        // GUARD: If global Client ID has changed since this closure was created, abort!
        if (currentClientId !== useClientId) {
            console.log('[Solari] Aborting connection attempt for old Client ID:', useClientId);
            return;
        }

        // Prevent multiple simultaneous connection attempts
        if (isReconnecting) {
            console.log('[Solari] Already attempting reconnection, skipping...');
            return;
        }
        isReconnecting = true;

        connectionAttempts++;
        if (connectionAttempts <= 3 || connectionAttempts % 10 === 0) {
            console.log('[Solari] Attempting RPC connection, attempt:', connectionAttempts);
        }

        try {
            // Properly cleanup old client if exists
            if (rpcClient) {
                try {
                    rpcClient.removeAllListeners();
                    if (rpcClient.transport) {
                        rpcClient.transport.removeAllListeners();
                    }
                    rpcClient.destroy().catch(() => { }); // Ignore errors on destroy
                } catch (e) {
                    // Ignore cleanup errors
                }
                rpcClient = null;
            }

            const connectionClient = new DiscordRPC.Client({ transport: 'ipc' });

            connectionClient.on('ready', async () => {
                // GUARD: If global Client ID has changed since this connection started, ABORT!
                if (currentClientId !== useClientId) {
                    console.log('[Solari] Abandoning client (ready): ID mismatch', useClientId, '!==', currentClientId);
                    try { connectionClient.destroy(); } catch (e) { }
                    return;
                }

                console.log('[Solari] Discord RPC Connected!');
                rpcClient = connectionClient; // Successfully connected, promote to global!
                rpcConnected = true;
                isReconnecting = false; // Fix: Reset reconnection lock so health checks and Client ID switching work
                connectionAttempts = 0;
                if (mainWindow) {
                    mainWindow.webContents.send('rpc-status', getRpcStatusPayload());
                }

                // Auto-update Discord Profile Card 5s after connecting (only if user has permission)
                if (profileCardUpdateTimer) {
                    clearTimeout(profileCardUpdateTimer);
                    profileCardUpdateTimer = null;
                }
                const rpcPayload = getRpcStatusPayload();
                if (rpcPayload && rpcPayload.isProfileCardAllowed) {
                    profileCardUpdateTimer = setTimeout(() => {
                        ProfileCardManager.updateCard(getProfileCardStore(), CONSTANTS.APP_VERSION);
                        profileCardUpdateTimer = null;
                    }, 5000);
                }

                // Try to get app name from rpcClient or fetch from Discord API
                let appName = rpcClient.application?.name;
                if (!appName) {
                    try {
                        // Fetch app info from Discord API with timeout
                        // Fetch app info from Discord API with native Electron net
                        const res = await new Promise((resolve, reject) => {
                            const request = net.request({
                                url: `https://discord.com/api/v10/applications/${clientId}/rpc`,
                                method: 'GET',
                                headers: {
                                    'User-Agent': CONSTANTS.APP_USER_AGENT,
                                    'Accept': 'application/json'
                                }
                            });
                            request.on('response', (resp) => {
                                let data = '';
                                resp.on('data', (chunk) => data += chunk);
                                resp.on('end', () => {
                                    try {
                                        resolve(JSON.parse(data));
                                    } catch (e) { reject(e); }
                                });
                            });
                            request.on('error', reject);
                            request.end();

                            // Timeout handling
                            setTimeout(() => {
                                if (!request.destroyed) {
                                    request.abort();
                                    reject(new Error('Timeout'));
                                }
                            }, 5000);
                        });
                        appName = res.name || 'Discord App';
                        console.log('[Solari] Fetched app name from API:', appName);
                    } catch (err) {
                        console.log('[Solari] Could not fetch app name:', err.message, '- using fallback');
                        appName = 'Discord App';
                    }
                }

                if (rpcClient === connectionClient && mainWindow) {
                    globalAppName = appName;
                    saveData();
                    mainWindow.webContents.send('app-name-loaded', appName);
                }

                // ALWAYS restore activity on connection to prevent "away" status
                if (isEnabled) {
                    console.log(`[Solari] RPC Ready - Waiting ${CONSTANTS.RPC_READY_RESTORE_DELAY_MS}ms before restoring activity...`);

                    // Force clear again just to be safe
                    currentActivity = {};

                    // Check if we have a pending activity from Client ID switch
                    if (pendingActivity) {
                        console.log('[Solari] Applying pending activity from Client ID switch');
                        const activityToApply = pendingActivity;
                        pendingActivity = null; // Clear pending
                        setActivity(activityToApply); // Apply the stored activity
                    } else {
                        // Use priority system to get the best activity source
                        setTimeout(() => {
                            console.log('[Solari] Restoring activity now...');
                            updatePresence(); // Force update on reconnection
                        }, CONSTANTS.RPC_READY_RESTORE_DELAY_MS);
                    }
                }
            });

            // Catch client-level errors to prevent unhandled exception crashes
            connectionClient.on('error', (err) => {
                if (currentClientId !== useClientId) return;
                console.log('[Solari] Discord RPC client error:', err.message);
            });

            // Handle client disconnection (covers socket close, app closed, errors)
            connectionClient.on('disconnected', () => {
                // GUARD: If this client is no longer the active one, ignore
                if (currentClientId !== useClientId) return;

                // If we are intentionally switching, ignore this event
                if (isSwitching) return;

                console.log('[Solari] Discord RPC disconnected, retrying soon...');
                rpcConnected = false;
                currentActivity = {}; // Reset current activity so next update forces a refresh
                isReconnecting = false; // Allow new reconnection attempt
                connectionAttempts = 0; // Reset counter for fresh reconnection cycle
                
                sendToMainWindow('rpc-status', { connected: false, reconnecting: true });

                // Cleanup failed client instance to release resource handles
                try {
                    connectionClient.removeAllListeners();
                    connectionClient.destroy().catch(() => {});
                } catch (cleanupErr) {
                    // Ignore
                }
                if (rpcClient === connectionClient) {
                    rpcClient = null;
                }

                scheduleReconnect(CONSTANTS.RPC_RETRY_DELAY_MS);
            });

            connectionClient.login({ clientId: useClientId }).catch((err) => {
                // GUARD: If global Client ID has changed, this failure is irrelevant
                if (currentClientId !== useClientId) return;

                if (connectionAttempts <= 3 || connectionAttempts % 10 === 0) {
                    console.error('[Solari] Discord RPC connection failed (attempt ' + connectionAttempts + '):', err.message);
                }
                addLog('[RPC] Connection failed: ' + err.message);
                rpcConnected = false;
                currentActivity = {}; // Reset current activity
                isReconnecting = false; // Allow new reconnection attempt

                // Cleanup failed client transport to release socket/pipe handle
                try {
                    connectionClient.removeAllListeners();
                    if (connectionClient.transport) {
                        connectionClient.transport.removeAllListeners();
                    }
                    connectionClient.destroy().catch(() => {});
                } catch (cleanupErr) {
                    // Ignore cleanup errors
                }

                // ALWAYS send reconnecting status so UI never shows plain "Disconnected"
                sendToMainWindow('rpc-status', { connected: false, reconnecting: true });

                // Persistent Reconnection Logic — NEVER GIVE UP
                if (connectionAttempts >= 10) {
                    // Slow down after 10 attempts to reduce resource usage
                    scheduleReconnect(CONSTANTS.RPC_LONG_RETRY_DELAY_MS);
                } else {
                    scheduleReconnect(CONSTANTS.RPC_RETRY_DELAY_MS);
                }
            });

        } catch (unexpectedErr) {
            // SAFETY NET: If anything unexpected throws during attemptConnection,
            // reset isReconnecting and schedule another attempt
            console.error('[Solari] Unexpected error during connection attempt:', unexpectedErr.message);
            isReconnecting = false;
            scheduleReconnect(CONSTANTS.RPC_LONG_RETRY_DELAY_MS);
        }
    };
    attemptConnection();

    // Proactive health check & reconnection safety net
    // Runs every 5 seconds:
    // - If connected: verify the transport is still alive
    // - If NOT connected: ensure a reconnection attempt is scheduled (safety net)
    let checkCounter = 0;
    rpcHealthCheckInterval = setInterval(() => {
        // GUARD: If Client ID changed, this health check becomes stale — stop it
        if (currentClientId !== useClientId) {
            clearInterval(rpcHealthCheckInterval);
            rpcHealthCheckInterval = null;
            return;
        }

        // Eco Mode optimization: skip checks to reduce execution frequency
        if (global.ecoMode) {
            checkCounter++;
            // Check only once every 9 ticks (approx 45s instead of 5s)
            if (checkCounter % 9 !== 0) {
                return;
            }
        }

        if (rpcConnected && rpcClient && !isReconnecting && currentClientId === useClientId) {
            // Connected: verify transport is alive
            try {
                const transport = rpcClient.transport;
                if (!transport || !transport.socket || transport.socket.destroyed) {
                    console.log('[Solari] RPC health check: Connection appears dead, scheduling reconnect...');
                    rpcConnected = false;
                    isReconnecting = false;
                    sendToMainWindow('rpc-status', { connected: false, reconnecting: true });
                    scheduleReconnect(CONSTANTS.RPC_RETRY_DELAY_MS);
                }
            } catch (e) {
                console.log('[Solari] RPC health check error:', e.message);
                rpcConnected = false;
                currentActivity = {};
                isReconnecting = false;
                scheduleReconnect(CONSTANTS.RPC_RETRY_DELAY_MS);
            }
        } else if (!rpcConnected && !isReconnecting && !reconnectTimeout && !isSwitching) {
            // SAFETY NET: Not connected, not reconnecting, and no reconnect scheduled.
            // This should NEVER happen, but if it does, force a reconnection attempt.
            console.log('[Solari] RPC safety net: No reconnect scheduled while disconnected! Forcing reconnect...');
            scheduleReconnect(CONSTANTS.RPC_RETRY_DELAY_MS);
        }
    }, 5000); // Check every 5 seconds
}

// Helper to switch RPC connection to a different Client ID (SMART POLLING METHOD)
async function switchRpcClient(newClientId) {
    // Prevent redundant switches
    // Sanitization: Remove spaces and invisible chars
    if (newClientId) newClientId = String(newClientId).trim();

    if (currentClientId === newClientId && rpcConnected) {
        return true;
    }

    isSwitching = true;
    switchingTargetClientId = newClientId;
    console.log('[Solari] Switching RPC from', currentClientId, 'to', newClientId);

    // Notify UI
    sendToMainWindow('show-toast', {
        messageKey: 'rpc.switching',
        title: '🔄',
        type: 'info'
    });

    // 1. Destroy current connection
    rpcConnected = false;
    if (rpcClient) {
        try {
            await rpcClient.clearActivity().catch(() => { });
            await rpcClient.destroy();
        } catch (e) { console.error('Error destroying RPC:', e); }
        rpcClient = null;
    }

    // Reset current activity tracking so deduplication doesn't skip the first update on the new connection
    currentActivity = {};

    // 2. Update current ID immediately
    currentClientId = newClientId;

    // 3. Smart reconnection with max attempts guard (BUG-08)
    let retryDelay = 1000;
    let attempt = 1;
    const MAX_SWITCH_ATTEMPTS = CONSTANTS.RPC_SWITCH_MAX_ATTEMPTS;

    if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Starting smart switch to', newClientId);

    while (attempt <= MAX_SWITCH_ATTEMPTS) {
        // ABORT CHECK 1: If user wants to switch to yet ANOTHER client ID, abort this one
        if (switchingTargetClientId !== newClientId) {
            console.log('[Solari] Switch aborted: Target Client ID changed');
            isSwitching = false;
            switchingTargetClientId = null;
            return false;
        }

        if (attempt === 1 || attempt % 5 === 0) {
            const elapsed = Math.round((attempt * retryDelay) / 1000);
            console.log(`[Solari] Switch attempt ${attempt} (${elapsed}s elapsed)...`);
        }

        let newClient = null;
        try {
            if (!DiscordRPC) DiscordRPC = require('discord-rpc');

            // Create new client and try to connect
            DiscordRPC.register(newClientId);
            newClient = new DiscordRPC.Client({ transport: 'ipc' });

            // Catch client-level errors to prevent unhandled exception crashes
            newClient.on('error', (err) => {
                if (currentClientId !== newClientId) return;
                console.log('[Solari] Discord RPC switch client error:', err.message);
            });

            // Attempt login with timeout (Increased to 10s for stability)
            await Promise.race([
                newClient.login({ clientId: newClientId }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 10000))
            ]);

            // VALIDATION: Test if the connection actually works by attempting a simple operation
            // This catches "ghost connections" where login succeeds but the pipe is non-functional
            try {
                await newClient.clearActivity();
            } catch (validationErr) {
                console.log(`[Solari] Post-login validation failed: ${validationErr.message}. Connection is not functional.`);
                try { newClient.destroy(); } catch (_) { }
                throw new Error('Post-login validation failed: ' + validationErr.message);
            }

            // Success! 
            // FINAL RACE GUARD: Ensure another switch hasn't started while we were awaiting login
            if (switchingTargetClientId !== newClientId) {
                console.log('[Solari] Smart switch aborted: newer Client ID is now active');
                try { newClient.destroy(); } catch (_) { }
                isSwitching = false;
                switchingTargetClientId = null;
                return false;
            }

            // Store the client and mark as connected
            rpcClient = newClient;
            rpcConnected = true;
            isSwitching = false;
            switchingTargetClientId = null;

            if (CONSTANTS.DEBUG_MODE) console.log(`[Solari] Switch successful on attempt ${attempt}! (validated)`);

            // Setup disconnection handler
            newClient.on('disconnected', () => {
                if (currentClientId !== newClientId) return;
                if (isSwitching) return;

                console.log('[Solari] Discord RPC disconnected after switch, retrying soon...');
                rpcConnected = false;
                currentActivity = {}; // Reset so next update forces refresh

                // Notify UI
                sendToMainWindow('rpc-status', { connected: false, reconnecting: true });

                // Clean up this client instance to avoid handle leaks
                try {
                    newClient.removeAllListeners();
                    newClient.destroy().catch(() => {});
                } catch (cleanupErr) {
                    // Ignore
                }
                if (rpcClient === newClient) {
                    rpcClient = null;
                }

                // Reconnect after delay
                setTimeout(() => {
                    console.log('[Solari] Reconnecting RPC after Discord restart...');
                    initializeDiscordRPC(currentClientId);
                }, CONSTANTS.RPC_RETRY_DELAY_MS);
            });

            // Apply pending activity if any - but VALIDATE it's for THIS Client ID
            if (pendingActivity) {
                // RACE CONDITION FIX: Only apply if the pending activity is for this Client ID
                const pendingTarget = pendingActivity._targetClientId;
                if (!pendingTarget || pendingTarget === newClientId) {
                    console.log('[Solari] Applying pending activity after successful switch to:', newClientId);
                    const activityToApply = pendingActivity;
                    pendingActivity = null;
                    // Remove the tracking property before applying
                    delete activityToApply._targetClientId;
                    // CRITICAL: Pass newClientId so setActivity doesn't try to switch AGAIN
                    setActivity(activityToApply, newClientId);
                } else {
                    // Pending activity is for a DIFFERENT Client ID - need to switch again
                    console.log('[Solari] Pending activity is for different Client ID:', pendingTarget, '- Switching again...');
                    isSwitching = false; // Reset flag so switchRpcClient can run
                    switchRpcClient(pendingTarget);
                    return true; // Exit this switch, the new one will handle the activity
                }
            } else {
                // Trigger updatePresence to apply current state
                updatePresence();
            }

            // Notify UI of success
            sendToMainWindow('rpc-status', getRpcStatusPayload());
            sendToMainWindow('show-toast', {
                messageKey: 'rpc.switched',
                title: '✅',
                type: 'success'
            });

            return true;

        } catch (err) {
            if (newClient) {
                try {
                    newClient.removeAllListeners();
                    if (newClient.transport) {
                        newClient.transport.removeAllListeners();
                    }
                    newClient.destroy().catch(() => {});
                } catch (cleanupErr) {
                    // Ignore
                }
            }

            // Only log errors every few attempts to avoid spam, unless it's the first one
            if (attempt <= 1 || attempt % 5 === 0) {
                console.log(`[Solari] Switch attempt ${attempt} failed: ${err.message}. Retrying...`);
            }

            // Slow down after 60 attempts (~60s) to reduce resource usage
            if (attempt >= 60) {
                retryDelay = 5000; // 5 seconds between attempts after 1 minute
            }

            // Wait before next attempt
            await new Promise(resolve => setTimeout(resolve, retryDelay));
            attempt++;
        }
    }

    // BUG-08: Max attempts reached — stop trying
    console.error(`[Solari] Switch to ${newClientId} failed after ${MAX_SWITCH_ATTEMPTS} attempts. Giving up.`);
    isSwitching = false;
    switchingTargetClientId = null;
    rpcConnected = false;
    sendToMainWindow('show-toast', {
        messageKey: 'rpc.switchFailed',
        title: '❌',
        type: 'danger'
    });
    sendToMainWindow('rpc-status', { connected: false, reconnecting: false });
    return false;
}

let coreActivityStartTimestamp = Date.now();
let lastCoreActivitySignature = '';

function setActivity(activity, presetClientId = null) {
    // Check if we need to switch Client ID for this preset
    // Priority: Explicit Argument > Activity Object Property > Global Default
    let targetClientId = presetClientId || (activity && activity.clientId) || clientId;

    // Preserve the original timestamp if the base activity hasn't changed (ignoring HW Stats)
    const presetName = presenceSources[currentPrioritySource]?.presetName || activity.details || '';
    const coreSignature = `${currentPrioritySource}:${presetName}:${activity.details || ''}:${activity.state || ''}:${activity.largeImageKey || ''}`;
    if (coreSignature !== lastCoreActivitySignature) {
        coreActivityStartTimestamp = Date.now();
        lastCoreActivitySignature = coreSignature;
    }

    // RESOLVE IDENTITY ID TO REAL CLIENT ID
    // If the targetClientId looks like an internal identity ID (identity_...), resolve it!
    if (targetClientId && String(targetClientId).startsWith('identity_')) {
        const foundIdentity = identities.find(i => i.id === targetClientId);
        if (foundIdentity && foundIdentity.clientId) {
            console.log(`[Solari] Resolved internal identity ${targetClientId} -> ${foundIdentity.clientId}`);
            targetClientId = foundIdentity.clientId;
        } else {
            console.warn(`[Solari] WARNING: Could not resolve identity ${targetClientId} to a Client ID!`);
        }
    }

    if (targetClientId && targetClientId !== currentClientId) {
        // RACE CONDITION FIX: Always update pendingActivity with the LATEST request
        // Even if a switch is already in progress, we want to apply the most recent activity
        pendingActivity = activity;
        pendingActivity._targetClientId = targetClientId; // Track which Client ID this is for

        if (!isSwitching) {
            console.log('[Solari] Preset requires different Client ID:', targetClientId);
            switchRpcClient(targetClientId);
        } else {
            console.log('[Solari] Switch in progress. Updated pending activity for:', targetClientId);
            // If the new target differs from the ongoing switch target, abort and restart
            if (currentClientId !== targetClientId) {
                console.log('[Solari] New target differs from ongoing switch. Will restart after current completes.');
            }
        }
        return;
    }

    const finalActivity = { ...activity };
    // Only apply fallback if the fields are not explicitly set (including undefined)
    // Check if the original activity had these fields - if not provided at all, use fallback
    if (!('details' in activity) && defaultActivity.details) finalActivity.details = defaultActivity.details;
    if (!('state' in activity) && defaultActivity.state) finalActivity.state = defaultActivity.state;

    if (hwMonitorEnabled) {
        const hwStr = typeof formatHWStatsForRPC === 'function' ? formatHWStatsForRPC() : null;
        if (hwStr) {
            finalActivity.state = finalActivity.state ? `${finalActivity.state} | ${hwStr}` : hwStr;
        }
    }


    // Get activity type (0=Playing, 1=Streaming, 2=Listening, 3=Watching, 5=Competing)
    const rawActivityType = finalActivity.type !== undefined ? finalActivity.type : finalActivity.activityType;
    const activityType = rawActivityType !== undefined ? Number(rawActivityType) : 0;
    if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Activity type:', activityType);

    // DEDUPLICATION CHECK:
    // If the activity content is identical to the current one, SKIP the update.
    // This prevents timestamp resets and flickering when lower-priority sources trigger evaluations.
    if (currentActivity && rpcConnected && currentClientId === targetClientId) {
        const isContentSame =
            finalActivity.details === currentActivity.details &&
            finalActivity.detailsUrl === currentActivity.detailsUrl &&
            finalActivity.state === currentActivity.state &&
            finalActivity.stateUrl === currentActivity.stateUrl &&
            finalActivity.url === currentActivity.url &&
            finalActivity.largeImageKey === currentActivity.largeImageKey &&
            finalActivity.largeImageText === currentActivity.largeImageText &&
            finalActivity.largeImageLink === currentActivity.largeImageLink &&
            finalActivity.smallImageKey === currentActivity.smallImageKey &&
            finalActivity.smallImageText === currentActivity.smallImageText &&
            finalActivity.smallImageLink === currentActivity.smallImageLink &&
            finalActivity.type === currentActivity.type &&
            finalActivity.startTimestamp === currentActivity.startTimestamp &&
            finalActivity.endTimestamp === currentActivity.endTimestamp &&
            finalActivity.useProgressBar === currentActivity.useProgressBar &&
            finalActivity.timestampMode === currentActivity.timestampMode &&
            finalActivity.customTimestamp === currentActivity.customTimestamp &&
            finalActivity.useEndTimestamp === currentActivity.useEndTimestamp &&
            JSON.stringify(finalActivity.buttons) === JSON.stringify(currentActivity.buttons) &&
            // Check party deeply if needed, or simple stringify if object
            JSON.stringify(finalActivity.partyCurrent) === JSON.stringify(currentActivity.partyCurrent) &&
            JSON.stringify(finalActivity.partyMax) === JSON.stringify(currentActivity.partyMax);

        if (isContentSame) {
            console.log('[Solari] Activity content matches current state. Skipping redundant update.');
            return;
        }
    }

    // Build assets object for Discord RPC - don't force default texts
    const assets = {};
    if (finalActivity.largeImageKey) {
        assets.large_image = finalActivity.largeImageKey;
        if (finalActivity.largeImageText) {
            assets.large_text = finalActivity.largeImageText;
        }
        if (finalActivity.largeImageLink) {
            assets.large_url = finalActivity.largeImageLink;
        }
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Using large image:', finalActivity.largeImageKey);
    } else {
        assets.large_image = 'logo';
    }

    if (finalActivity.smallImageKey) {
        assets.small_image = finalActivity.smallImageKey;
        if (finalActivity.smallImageText) {
            assets.small_text = finalActivity.smallImageText;
        }
        if (finalActivity.smallImageLink) {
            assets.small_url = finalActivity.smallImageLink;
        }
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Using small image:', finalActivity.smallImageKey);
    }

    // Build timestamps based on mode
    let timestamps = {};
    if (finalActivity.useProgressBar && finalActivity.startTimestamp && finalActivity.endTimestamp) {
        // Set both start and end to render ticking progress bar in Discord
        timestamps.start = parseInt(finalActivity.startTimestamp, 10);
        timestamps.end = parseInt(finalActivity.endTimestamp, 10);
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Progress bar active - start:', timestamps.start, 'end:', timestamps.end);
    } else {
        const timestampMode = finalActivity.timestampMode || 'normal';
        const useEndTimestamp = finalActivity.useEndTimestamp || false;

        // Calculate base timestamp
        let baseTimestamp;
        if (timestampMode === 'normal') {
            // Normal: timer since status was originally set for this exact activity mapping
            baseTimestamp = coreActivityStartTimestamp;
        } else if (timestampMode === 'local') {
            // Local: sync with Windows clock (show current time as start of day)
            const now = new Date();
            const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
            baseTimestamp = startOfDay;
        } else if (timestampMode === 'custom' && finalActivity.customTimestamp) {
            // Custom: user-defined timestamp (ensure it's a number, not string)
            baseTimestamp = parseInt(finalActivity.customTimestamp, 10) || Date.now();
        } else {
            baseTimestamp = coreActivityStartTimestamp;
        }

        // Apply start or end timestamp (ends in... countdown is only supported in custom mode)
        if (useEndTimestamp && timestampMode === 'custom') {
            // End timestamp: shows "ends in X" countdown
            timestamps.end = baseTimestamp;
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Using end timestamp:', new Date(baseTimestamp).toISOString());
        } else {
            // Start timestamp: shows "X elapsed"
            timestamps.start = baseTimestamp;
        }
    }

    // Build party info if provided
    let party = null;
    if (finalActivity.partyCurrent && finalActivity.partyMax && finalActivity.partyMax > 0) {
        // v1.10 fix: Use stable party ID based on content hash instead of Date.now()
        // Prevents Discord from flickering the party display on every update
        const partyHash = `solari_${finalActivity.partyCurrent}_${finalActivity.partyMax}`;
        party = {
            id: partyHash,
            size: [finalActivity.partyCurrent, finalActivity.partyMax]
        };
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Using party:', JSON.stringify(party));
    }

    currentActivity = finalActivity;
    if (!rpcClient || !isEnabled || !rpcConnected) {
        if (!rpcConnected && rpcClient) {
            console.log('[Solari] Skipping setActivity - RPC not connected');
        }
        return;
    }
    if (updateTimeout) clearTimeout(updateTimeout);

    updateTimeout = setTimeout(async () => {
        // Build the activity object with proper Discord RPC format (omit empty strings — Discord rejects empty URLs/fields)
        const rpcActivity = {
            type: activityType,
            url: finalActivity.url || undefined,
            details: finalActivity.details || undefined,
            details_url: finalActivity.detailsUrl || undefined,
            state: finalActivity.state || undefined,
            state_url: finalActivity.stateUrl || undefined,
            timestamps: timestamps,
            assets: assets,
            instance: false
        };

        // Add party if provided
        if (party) {
            rpcActivity.party = party;
        }

        // Add buttons if provided
        if (finalActivity.buttons && finalActivity.buttons.length > 0) {
            rpcActivity.buttons = finalActivity.buttons.map(btn => {
                let translatedLabel = btn.label;
                if (btn.label && btn.label.startsWith('general.button')) {
                    translatedLabel = t_main(btn.label, btn.label);
                }
                return {
                    label: translatedLabel,
                    url: btn.url
                };
            });
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Using buttons:', JSON.stringify(rpcActivity.buttons));
        }

        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Setting activity:', JSON.stringify(rpcActivity));

        try {
            // Use request method directly to include type field
            await rpcClient.request('SET_ACTIVITY', {
                pid: process.pid,
                activity: rpcActivity
            });
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Activity set successfully');
        } catch (err) {
            logError('setActivity', err);
            // v1.10 fix: Don't attempt inline reconnect — it was crashing because
            // rpcClient.destroy() nullifies the transport, then login() fails.
            // Instead, mark as disconnected and let the health check handle reconnection.
            if (err.message && (err.message.includes('connection') || err.message.includes('closed'))) {
                console.log('[Solari] Connection lost during setActivity — deferring to health check reconnect');
                rpcConnected = false;
                currentActivity = {};
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('rpc-status', { connected: false, reconnecting: true });
                }
            }
        }
    }, CONSTANTS.ACTIVITY_UPDATE_DEBOUNCE_MS);
}

// ===== CENTRALIZED PRESENCE CONTROLLER =====
// Unified state for all presence sources
const presenceSources = {
    // 1. Browser Extension (Highest Priority) - Overrides everything when active
    browserExtension: {
        active: false,
        data: null,
        _rawData: null, // Raw data from extension for re-processing on mapping change
        platform: null,
        clientId: null,
        presetName: null,
        timestamp: 0
    },

    // 2. Manual Preset (User clicked a button) - High priority
    manualPreset: {
        active: false,
        data: null,
        clientId: null,
        presetName: null
    },

    // 3. Auto-Detect (System Monitor) - Medium priority
    autoDetect: {
        active: false,
        data: null,
        clientId: null,
        presetName: null,
        source: null // 'process' or 'website'
    },

    // 5. Default/Fallback - Lowest priority
    defaultFallback: {
        active: true,
        data: null
    }
};

// v1.10: Leading-edge throttle to coalesce cascade updatePresence() calls
let _updatePresenceThrottleTimer = null;
let _updatePresencePending = false;

function resolveClientIdString(rawId) {
    let target = rawId || clientId || '';
    if (target && String(target).startsWith('identity_')) {
        const found = identities.find(i => i.id === target);
        if (found && found.clientId) {
            return String(found.clientId).trim();
        }
        return String(clientId || '').trim();
    }
    return String(target || '').trim();
}

function buildOrchestratorPayload(plan) {
    const order = MultiRpcManager.normalizePriorityOrder(prioritySettings.order);
    const mergedSlots = (plan?.slotReport || []).map(slot => {
        if (!slot.isPrimary && slot.status === 'active' && slot.clientId) {
            const liveState = multiRpcPool.getConnectionState(slot.clientId);
            return { ...slot, connectionState: liveState };
        }
        return {
            ...slot,
            connectionState: slot.isPrimary
                ? (rpcConnected ? 'active' : 'connecting')
                : slot.status
        };
    });

    const sourceStates = {
        manualPreset: {
            active: !!(presenceSources.manualPreset.active && presenceSources.manualPreset.data),
            label: presenceSources.manualPreset.presetName || '',
            clientId: resolveClientIdString(presenceSources.manualPreset.clientId)
        },
        autoDetectProcess: {
            active: !!(presenceSources.autoDetect.active && presenceSources.autoDetect.source === 'process' && presenceSources.autoDetect.data),
            label: presenceSources.autoDetect.presetName || '',
            clientId: resolveClientIdString(presenceSources.autoDetect.clientId)
        },
        browserExtension: {
            active: !!(presenceSources.browserExtension.active && presenceSources.browserExtension.data),
            label: presenceSources.browserExtension.presetName || presenceSources.browserExtension.platform || '',
            clientId: resolveClientIdString(presenceSources.browserExtension.clientId)
        },
        autoDetectWebsite: {
            active: !!(presenceSources.autoDetect.active && presenceSources.autoDetect.source === 'website' && presenceSources.autoDetect.data),
            label: presenceSources.autoDetect.presetName || '',
            clientId: resolveClientIdString(presenceSources.autoDetect.clientId)
        },
        defaultFallback: {
            active: !!(presenceSources.defaultFallback.active && ((defaultActivity.details && defaultActivity.details !== '') || (defaultActivity.state && defaultActivity.state !== ''))),
            label: defaultActivity.details || defaultActivity.state || '',
            clientId: resolveClientIdString(clientId)
        }
    };

    return {
        priorityOrder: order,
        multiRpcEnabled: !!multiRpcSettings.enabled,
        pinnedPresets: Array.isArray(multiRpcSettings.pinnedPresets) ? [...multiRpcSettings.pinnedPresets] : [],
        maxSlots: MultiRpcManager.MAX_MULTI_RPC_SLOTS,
        maxPinnedPresets: MultiRpcManager.MAX_PINNED_PRESETS,
        isEnabled: !!isEnabled,
        slots: mergedSlots,
        sourceStates
    };
}

function broadcastOrchestratorState(planOverride = null) {
    if (planOverride) {
        lastOrchestratorState = planOverride;
    }
    const payload = buildOrchestratorPayload(lastOrchestratorState);
    sendToMainWindow('rpc-orchestrator-state', payload);
}

function buildPresenceCandidates() {
    const order = MultiRpcManager.normalizePriorityOrder(prioritySettings.order);
    const candidates = [];

    for (const sourceKey of order) {
        if (sourceKey === 'manualPreset' && presenceSources.manualPreset.active && presenceSources.manualPreset.data) {
            candidates.push({
                sourceKey,
                sourceType: 'manualPreset',
                label: presenceSources.manualPreset.presetName || 'Manual',
                presetName: presenceSources.manualPreset.presetName || 'Manual',
                clientId: resolveClientIdString(presenceSources.manualPreset.clientId),
                activity: presenceSources.manualPreset.data,
                isExtraPreset: false
            });
        } else if (sourceKey === 'autoDetectProcess' && presenceSources.autoDetect.active && presenceSources.autoDetect.source === 'process' && presenceSources.autoDetect.data) {
            candidates.push({
                sourceKey,
                sourceType: 'autoDetect',
                label: presenceSources.autoDetect.presetName || 'Auto-Detect',
                presetName: presenceSources.autoDetect.presetName || 'Auto-Detect',
                clientId: resolveClientIdString(presenceSources.autoDetect.clientId),
                activity: presenceSources.autoDetect.data,
                isExtraPreset: false
            });
        } else if (sourceKey === 'browserExtension' && presenceSources.browserExtension.active && presenceSources.browserExtension.data) {
            candidates.push({
                sourceKey,
                sourceType: 'browserExtension',
                label: presenceSources.browserExtension.presetName || presenceSources.browserExtension.platform || 'Extension',
                presetName: presenceSources.browserExtension.presetName || presenceSources.browserExtension.platform || 'Extension',
                clientId: resolveClientIdString(presenceSources.browserExtension.clientId),
                activity: presenceSources.browserExtension.data,
                isExtraPreset: false
            });
        } else if (sourceKey === 'autoDetectWebsite' && presenceSources.autoDetect.active && presenceSources.autoDetect.source === 'website' && presenceSources.autoDetect.data) {
            candidates.push({
                sourceKey,
                sourceType: 'autoDetect',
                label: presenceSources.autoDetect.presetName || 'Website',
                presetName: presenceSources.autoDetect.presetName || 'Website',
                clientId: resolveClientIdString(presenceSources.autoDetect.clientId),
                activity: presenceSources.autoDetect.data,
                isExtraPreset: false
            });
        } else if (sourceKey === 'defaultFallback' && presenceSources.defaultFallback.active &&
            ((defaultActivity.details && defaultActivity.details !== '') ||
                (defaultActivity.state && defaultActivity.state !== ''))) {
            presenceSources.defaultFallback.data = defaultActivity;
            candidates.push({
                sourceKey,
                sourceType: 'defaultFallback',
                label: 'Default Status',
                presetName: 'Default Status',
                clientId: resolveClientIdString(clientId),
                activity: defaultActivity,
                isExtraPreset: false
            });
        }
    }

    if (multiRpcSettings.enabled && Array.isArray(multiRpcSettings.pinnedPresets)) {
        const activeManualName = (presenceSources.manualPreset.active && presenceSources.manualPreset.presetName)
            ? presenceSources.manualPreset.presetName
            : null;
        for (const presetName of multiRpcSettings.pinnedPresets) {
            if (!presetName || presetName === activeManualName) continue;
            const preset = presets.find(p => p.name === presetName);
            if (!preset) continue;
            const built = buildActivityFromPreset(preset);
            candidates.push({
                sourceKey: `pinnedPreset:${preset.name}`,
                sourceType: 'pinnedPreset',
                label: preset.name,
                presetName: preset.name,
                clientId: resolveClientIdString(built.clientId),
                activity: built,
                isExtraPreset: true
            });
        }
    }

    return candidates;
}

async function updatePresence() {
    if (!isEnabled) {
        multiRpcPool.clearAll();
        broadcastOrchestratorState({ primarySlot: null, secondarySlots: [], slotReport: [] });
        return;
    }

    // If a throttle window is active, defer to the end of it
    if (_updatePresenceThrottleTimer) {
        _updatePresencePending = true;
        return;
    }

    _updatePresenceThrottleTimer = setTimeout(() => {
        _updatePresenceThrottleTimer = null;
        if (_updatePresencePending) {
            _updatePresencePending = false;
            updatePresence(); // Execute the deferred call
        }
    }, CONSTANTS.PRESENCE_UPDATE_THROTTLE_MS);

    if (CONSTANTS.DEBUG_MODE) {
        console.log('[Solari-Core] updatePresence called. Order:', prioritySettings.order, '| MultiRPC:', multiRpcSettings.enabled);
    }

    // 1. EVALUATE SOURCES USING USER PRIORITY ORDER & MULTI-RPC PLANNER
    const candidates = buildPresenceCandidates();
    const plan = MultiRpcManager.resolveMultiRpcPlan({
        candidates,
        multiRpcEnabled: !!multiRpcSettings.enabled,
        maxSlots: MultiRpcManager.MAX_MULTI_RPC_SLOTS
    });

    // Sync secondary parallel RPC clients
    if (multiRpcSettings.enabled) {
        multiRpcPool.syncSlots(plan.secondarySlots);
    } else {
        multiRpcPool.clearAll();
    }

    broadcastOrchestratorState(plan);

    const activeSource = plan.primarySlot;
    const sourceType = activeSource ? activeSource.sourceType : null;

    if (CONSTANTS.DEBUG_MODE) console.log('[Solari-Core] Selected primary source:', sourceType || 'NONE', '| Secondary count:', plan.secondarySlots.length);

    if (!activeSource) {
        // ALWAYS try to clear if we have no active source
        if (currentPrioritySource !== 'none' || (rpcClient && rpcConnected)) {
            console.log('[Solari-Core] No active source, clearing activity');
            currentPrioritySource = 'none';
            currentActivity = {};
            if (rpcClient && rpcConnected) {
                rpcClient.clearActivity().catch(err => logError('clearActivity', err));
            }
        }
        return;
    }

    // 2. DETERMINE TARGET CLIENT ID
    const targetClientId = resolveClientIdString(activeSource.clientId);

    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari-Core] TargetClientID: ${targetClientId}, CurrentClientID: ${currentClientId}`);

    // 3. HANDLE CLIENT ID SWITCHING
    if (targetClientId !== currentClientId) {
        if (!isSwitching || targetClientId !== switchingTargetClientId) {
            console.log(`[Solari-Core] Switching Client ID from ${currentClientId} to ${targetClientId}`);

            pendingActivity = activeSource.activity;

            if (activeSource.presetName) {
                lastNotifiedPresetName = activeSource.presetName;
            }

            currentPrioritySource = sourceType;

            isSwitching = false;
            switchRpcClient(targetClientId);
        } else {
            console.log('[Solari-Core] Switch in progress to same target, updating pending buffer');
            pendingActivity = activeSource.activity;
        }
        return;
    }

    // 4. APPLY PRIMARY PRESENCE
    const previousPrioritySource = currentPrioritySource;
    currentPrioritySource = sourceType;

    const finalActivity = activeSource.activity;
    finalActivity.clientId = targetClientId;

    if (isSwitching) {
        pendingActivity = finalActivity;
    } else {
        setActivity(finalActivity, targetClientId);

        let notificationText = '';
        let currentPresetName = '';
        switch (sourceType) {
            case 'browserExtension':
                currentPresetName = presenceSources.browserExtension.presetName || presenceSources.browserExtension.platform || 'Extension';
                notificationText = `${currentPresetName} (Extension)`;
                break;
            case 'autoDetect':
                currentPresetName = presenceSources.autoDetect.presetName || 'Auto-Detect';
                notificationText = `🌐 ${currentPresetName}`;
                break;
            case 'manualPreset':
                currentPresetName = presenceSources.manualPreset.presetName || 'Manual';
                notificationText = currentPresetName;
                break;
            case 'pinnedPreset':
                currentPresetName = activeSource.presetName || 'Pinned Preset';
                notificationText = `📌 ${currentPresetName}`;
                break;
            case 'defaultFallback':
                currentPresetName = 'Default Status';
                notificationText = currentPresetName;
                break;
        }

        const sourceChanged = currentPrioritySource !== previousPrioritySource;
        const presetChanged = currentPresetName !== lastNotifiedPresetName;

        if (notificationText && (sourceChanged || presetChanged)) {
            sendToMainWindow('preset-auto-loaded', notificationText);
            lastNotifiedPresetName = currentPresetName;
        }
    }
}


// ===== BROWSER EXTENSION MEDIA UPDATE HANDLER =====

/**
 * ROBUST CLIENT ID RESOLVER
 * Resolves the correct Discord Client ID for a given platform/preset.
 * Priority:
 * 1. Direct preset.clientId (if preset has linked App Profile)
 * 2. Identity by preset.identityId 
 * 3. Identity matched by platform name (case-insensitive)
 * 4. Identity matched by preset name (case-insensitive)
 * 5. Returns null (falls back to global)
 */
function resolveClientIdForPlatform(platform, preset) {
    const normalize = s => s ? s.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

    if (CONSTANTS.DEBUG_MODE) {
        console.log(`[Solari Resolver] Starting resolution for platform: "${platform}"`);
        console.log(`[Solari Resolver] Preset: ${preset ? preset.name : 'null'}, preset.clientId: ${preset?.clientId || 'undefined'}`);
    }

    // Priority 1: Direct clientId on preset
    if (preset && preset.clientId) {
        if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Resolver] ✅ RESOLVED via preset.clientId: ${preset.clientId}`);
        return preset.clientId;
    }

    // Priority 2: Identity via preset.identityId
    if (preset && preset.identityId && identities && identities.length > 0) {
        const identity = identities.find(i => i.id === preset.identityId);
        if (identity) {
            const id = identity.id;
            if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Resolver] ✅ RESOLVED via identityId link: ${id}`);
            return id;
        }
    }

    // Priority 3: Identity matched by PLATFORM name (most important for extension)
    if (platform && identities && identities.length > 0) {
        const normPlatform = normalize(platform);
        const identityByPlatform = identities.find(i =>
            i.name && normalize(i.name) === normPlatform
        );
        if (identityByPlatform) {
            if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Resolver] ✅ RESOLVED via platform name match: ${identityByPlatform.id}`);
            return identityByPlatform.id;
        }
    }

    // Priority 4: Identity matched by PRESET name
    if (preset && preset.name && identities && identities.length > 0) {
        const normPresetName = normalize(preset.name);
        const identityByPreset = identities.find(i =>
            i.name && normalize(i.name) === normPresetName
        );
        if (identityByPreset) {
            if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Resolver] ✅ RESOLVED via preset name match: ${identityByPreset.id}`);
            return identityByPreset.id;
        }
    }

    // Priority 5: Default Client ID (if enabled in appSettings)
    const useDefault = appSettings.useDefaultExtensionClientIds !== false;
    if (useDefault && platform) {
        const normPlatform = normalize(platform);
        const defaultClientId = DEFAULT_EXTENSION_CLIENT_IDS[normPlatform];
        if (defaultClientId) {
            if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Resolver] ✅ RESOLVED via DEFAULT extension client ID for ${normPlatform}: ${defaultClientId}`);
            return defaultClientId;
        }
    }

    // No match found
    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Resolver] ❌ NO CLIENT ID FOUND - will use Global default`);
    return null;
}

// ===== BROWSER EXTENSION INTEGRATION =====
function handleBrowserMediaUpdate(message, ws) {
    const { platform, data } = message;

    if (!platform) {
        console.log('[Solari Extension] Invalid media_update: missing platform');
        return;
    }

    // Skip extension data if user has chosen to use autoDetect website mode instead
    if (!useExtensionForWeb) {
        console.log('[Solari Extension] Ignoring extension data (autoDetect website mode is active)');
        return;
    }

    // 1. CLEAR LOGIC
    if (!data) {
        const normalizePlatform = s => s ? s.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
        const activePlatformNormalized = normalizePlatform(presenceSources.browserExtension.platform);
        const incomingPlatformNormalized = normalizePlatform(platform);
        if (presenceSources.browserExtension.active && activePlatformNormalized === incomingPlatformNormalized) {
            if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Clearing ${platform} state (debounce started)`);

            // Debounce: Wait 1s before actually clearing to prevent flickering on tab switches
            if (presenceSources.browserExtension.clearTimeout) {
                clearTimeout(presenceSources.browserExtension.clearTimeout);
            }

            presenceSources.browserExtension.clearTimeout = setTimeout(() => {
                if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Debounce finished, clearing ${platform}`);
                presenceSources.browserExtension.active = false;
                presenceSources.browserExtension.data = null;
                presenceSources.browserExtension.platform = null;
                presenceSources.browserExtension.clearTimeout = null;
                presenceSources.browserExtension.startTimestamp = null; // Reset preserved timestamp
                saveData(); // Save immediately when cleared

                // ALSO clear autoDetect if it's detecting the same platform via website
                // This prevents autoDetect from immediately taking over with stale data
                if (presenceSources.autoDetect.active &&
                    presenceSources.autoDetect.source === 'website' &&
                    presenceSources.autoDetect.presetName &&
                    presenceSources.autoDetect.presetName.toLowerCase().includes(platform.toLowerCase())) {
                    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Also clearing autoDetect website for ${platform}`);
                    presenceSources.autoDetect.active = false;
                    presenceSources.autoDetect.data = null;
                    presenceSources.autoDetect.source = null;
                    presenceSources.autoDetect.presetName = null;
                    broadcastAutoDetectState();
                }

                // EXPLICIT CLEAR REMOVED: Rely on updatePresence() to manage priorities.
                // Previously, this forced a clear even if a higher priority source (like a game) was active,
                // causing the game status to vanish because setActivity's deduplication logic thought it was still set.

                // Trigger update to show next priority source (fallback handling)
                updatePresence();

                // Notify renderer
                sendToMainWindow('extension-media-cleared', { platform });
            }, 1000); // 1s grace period
        }
        return;
    }

    // 2. CANCEL PENDING CLEAR (if any) - Important for platform switching
    if (presenceSources.browserExtension.clearTimeout) {
        const pendingPlatform = presenceSources.browserExtension.platform;
        if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Cancelling pending clear for ${pendingPlatform} (new data received for ${platform})`);
        clearTimeout(presenceSources.browserExtension.clearTimeout);
        presenceSources.browserExtension.clearTimeout = null;
    }

    // 2.5. Handle platform switch (e.g., Twitch -> YouTube)
    const previousPlatform = presenceSources.browserExtension.platform;
    if (previousPlatform && previousPlatform !== platform) {
        if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Platform switch detected: ${previousPlatform} -> ${platform}`);
        saveData(); // Save previous platform's time immediately before switching
    }

    // 3. PREPARE DATA
    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Received ${platform} update:`, JSON.stringify(data));

    // Find matching preset for assets/Client ID (taking settings mappings into account first)
    const normalize = s => s ? s.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
    const normPlatform = normalize(platform);

    // Check if platform mapping exists
    const mapping = appSettings.extensionMappings?.[normPlatform];
    let presetToUse = null;

    if (mapping && mapping.presetId) {
        presetToUse = presets.find(p => p.id === mapping.presetId || p.name === mapping.presetId);
    }

    if (!presetToUse) {
        // Use a generic default fallback instead of searching presets by name
        let defaultType = 3; // Default to Watching
        if (normPlatform === 'youtubemusic') {
            defaultType = 2; // Listening
        } else if (normPlatform === 'youtube') {
            defaultType = (data.activity === 'music') ? 2 : 3; // Listening to YouTube Music, or Watching YouTube Video
        }
        presetToUse = { name: platform, type: defaultType };
    }

    // Build buttons array from preset fields (same as loadPresetActivity)
    const buttons = [];
    if (presetToUse.button1Label && presetToUse.button1Url) {
        buttons.push({ label: presetToUse.button1Label, url: presetToUse.button1Url });
    }
    if (presetToUse.button2Label && presetToUse.button2Url) {
        buttons.push({ label: presetToUse.button2Label, url: presetToUse.button2Url });
    }

    // Only log button building in debug mode
    if (CONSTANTS.DEBUG_MODE) {
        console.log('[Solari Extension] Preset button fields:', {
            button1Label: presetToUse.button1Label,
            button1Url: presetToUse.button1Url,
            button2Label: presetToUse.button2Label,
            button2Url: presetToUse.button2Url,
            builtButtons: buttons
        });
    }

    // Construct Activity Object
    // NOTE: Don't include largeImageText for extension updates - it shows as extra text in Discord
    // The extension provides dynamic title/subtitle, so static preset text would be redundant

    // Skip details if it's just the platform name (redundant since app name shows "ASSISTINDO TWITCH" etc)
    let finalDetails = data.title || presetToUse.details;
    if (finalDetails && finalDetails.toLowerCase() === platform.toLowerCase()) {
        finalDetails = undefined; // Don't show redundant platform name
    }

    // TIMESTAMP PRESERVATION:
    // Only reset the timestamp when the platform actually changes.
    // When the platform stays the same but details change (viewer count, episode, category, channel),
    // we preserve the original timestamp to avoid the "elapsed time" resetting on Discord.
    const platformChanged = previousPlatform !== platform;
    if (platformChanged || !presenceSources.browserExtension.startTimestamp) {
        presenceSources.browserExtension.startTimestamp = Date.now();
        if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] New timestamp set for ${platform}`);
    } else {
        if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Preserving existing timestamp for ${platform}`);
    }

    let activityType = presetToUse.type || 3; // Default to Watching
    let activityState = data.subtitle || presetToUse.state;
    let detailsUrl = undefined;
    let stateUrl = undefined;
    let streamUrl = undefined;

    const isValidExternalUrl = (u, maxLen = 256) =>
        typeof u === 'string' && /^https:\/\//i.test(u) && u.length <= maxLen;

    const PRETTY_PLATFORM_NAMES = {
        youtube: 'YouTube',
        youtubemusic: 'YouTube Music',
        netflix: 'Netflix',
        twitch: 'Twitch',
        primevideo: 'Prime Video'
    };

    // Special handling for Twitch streams to make the streamer name natively clickable
    if (platform.toLowerCase() === 'twitch' && data.activity === 'live') {
        const rawChannelName = data.extra?.channel || data.title;
        const displayName = data.title || rawChannelName;

        if (rawChannelName && rawChannelName !== 'Twitch') {
            streamUrl = `https://twitch.tv/${rawChannelName.toLowerCase().replace(/\s+/g, '')}`;

            // Swap so Streamer Name becomes the top line (details) and Category becomes bottom line (state)
            // Just like the Solari App native UI handles it
            finalDetails = displayName;
            activityState = data.subtitle || 'Twitch';

            // Apply URLs to make text clickable natively in Discord
            detailsUrl = streamUrl;
            stateUrl = streamUrl;
        }
    }

    const safeContentUrl = isValidExternalUrl(data.url, 512) ? data.url : undefined;
    if (!detailsUrl && safeContentUrl) {
        detailsUrl = safeContentUrl;
    }

    // Add dynamic action button from extension (respecting Discord RPC 2-button / 32-char limits)
    if (safeContentUrl && typeof data.buttonLabel === 'string') {
        const cleanLabel = data.buttonLabel.trim().slice(0, 32);
        const alreadyExists = buttons.some(btn => btn.url === safeContentUrl);
        if (cleanLabel.length > 0 && !alreadyExists && buttons.length < 2) {
            buttons.push({ label: cleanLabel, url: safeContentUrl });
        }
    }

    const hasCustomPresetImage = !!(presetToUse.largeImageKey && presetToUse.largeImageKey !== 'logo');
    let finalLargeImageKey = presetToUse.largeImageKey;
    let usedDynamicThumbnail = false;
    const isUsingDefaultClientIds = appSettings.useDefaultExtensionClientIds !== false;

    if (!hasCustomPresetImage && isValidExternalUrl(data.thumbnail, 256)) {
        finalLargeImageKey = data.thumbnail;
        usedDynamicThumbnail = true;
    } else if (isUsingDefaultClientIds && DEFAULT_EXTENSION_IMAGES[normPlatform]) {
        if (!hasCustomPresetImage) {
            finalLargeImageKey = DEFAULT_EXTENSION_IMAGES[normPlatform];
        }
    } else if (!finalLargeImageKey) {
        finalLargeImageKey = 'logo';
    }

    const finalLargeImageLink = safeContentUrl || undefined;
    let finalSmallImageKey = presetToUse.smallImageKey || 'play';
    let finalSmallImageText = undefined;
    if (data.state === 'paused') {
        finalSmallImageKey = 'pause';
        finalSmallImageText = 'Paused';
    } else if (usedDynamicThumbnail && DEFAULT_EXTENSION_IMAGES[normPlatform]) {
        finalSmallImageKey = DEFAULT_EXTENSION_IMAGES[normPlatform];
        finalSmallImageText = PRETTY_PLATFORM_NAMES[normPlatform] || platform;
    }

    const lowerPlatform = platform.toLowerCase();
    const isPlaybackPlatform = ['netflix', 'primevideo', 'youtube', 'youtubemusic'].includes(lowerPlatform);
    
    let useProgress = presetToUse.useProgressBar || false;
    let startTimestamp = undefined;
    let endTimestamp = undefined;
    let customTimestamp = presenceSources.browserExtension.startTimestamp;
    let timestampMode = 'custom';

    if (isPlaybackPlatform && data.extra && data.extra.duration > 0 && data.extra.currentTime !== undefined) {
        const currentTime = data.extra.currentTime;
        const duration = data.extra.duration;
        
        if (data.state === 'playing') {
            useProgress = true; // Override preset setting
            startTimestamp = Math.round(Date.now() - (currentTime * 1000));
            endTimestamp = Math.round(startTimestamp + (duration * 1000));
        } else {
            // Paused: keep progress timestamps undefined so setActivity deduplication stays stable
            startTimestamp = undefined;
            endTimestamp = undefined;
            useProgress = false;
        }
    }

    const activity = {
        type: activityType,
        details: finalDetails,
        detailsUrl: detailsUrl,
        state: activityState,
        stateUrl: stateUrl,
        largeImageKey: finalLargeImageKey,
        largeImageLink: finalLargeImageLink,
        // largeImageText intentionally omitted for extension (causes duplicate text in Discord)
        smallImageKey: finalSmallImageKey,
        smallImageText: finalSmallImageText,
        buttons: buttons.length > 0 ? buttons : undefined,
        useProgressBar: useProgress,
        startTimestamp: startTimestamp,
        endTimestamp: endTimestamp,
        timestampMode: useProgress ? undefined : timestampMode,
        customTimestamp: useProgress ? undefined : customTimestamp
    };

    if (CONSTANTS.DEBUG_MODE) console.log('[Solari Extension] Constructed activity:', JSON.stringify(activity, null, 2));

    // RESOLVE CLIENT ID (USING ROBUST RESOLVER & MAPPINGS)
    let finalClientId = null;
    if (mapping && mapping.clientId) {
        // Resolve custom profiles UUID mapping to numeric IDs if needed
        const identity = identities.find(i => i.id === mapping.clientId || i.clientId === mapping.clientId);
        finalClientId = identity ? identity.clientId : mapping.clientId;
    } else {
        finalClientId = resolveClientIdForPlatform(platform, presetToUse);
    }

    // 4. UPDATE SOURCE STATE
    presenceSources.browserExtension.active = true;
    presenceSources.browserExtension.data = activity;
    presenceSources.browserExtension._rawData = data; // Cache raw data for mapping re-apply
    presenceSources.browserExtension.platform = platform;
    presenceSources.browserExtension.clientId = finalClientId || null;
    presenceSources.browserExtension.presetName = presetToUse.name;
    presenceSources.browserExtension.timestamp = Date.now();

    // 5. TRIGGER UPDATE
    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] Calling updatePresence for ${platform}...`);
    updatePresence();
    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari Extension] updatePresence completed for ${platform}`);

    // 6. CONFIRMATION
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
            type: 'media_update_applied',
            platform,
            preset: presetToUse.name,
            noClientId: !finalClientId
        }));
    }
}


function broadcastPluginList() {
    // Filter out blocked plugins AND the browser extension (not a real plugin)
    const plugins = Array.from(connectedPlugins.values())
        .filter(p => !blockedPlugins.has(p.name))
        .filter(p => p.name !== 'Solari Extension') // Browser extension is not a plugin
        .map(p => ({ id: p.id, name: p.name }));
    sendToMainWindow('plugin-list-updated', plugins);
    sendToMainWindow('blocked-list-updated', Array.from(blockedPlugins));
}

function broadcastAutoDetectState() {
    sendToMainWindow('auto-detect-result', {
        presetName: presenceSources.autoDetect.presetName
    });
}


ipcMain.on('update-activity', (event, activity) => {
    // 1. Update Manual Source
    presenceSources.manualPreset.data = activity;
    presenceSources.manualPreset.active = true; // Always active when manually updated
    presenceSources.manualPreset.clientId = activity.clientId;
    presenceSources.manualPreset.presetName = activity.presetName || "Manual Update";

    // Notify Renderer of manual mode state
    sendToMainWindow('manual-mode-changed', true);

    // 2. Trigger Update
    if (isEnabled) {
        updatePresence();
        event.reply('activity-updated', true);
    } else {
        // Store it but don't apply if disabled
        event.reply('activity-updated', false);
    }
});

ipcMain.on('exit-manual-mode', (event) => {
    presenceSources.manualPreset.active = false;
    presenceSources.manualPreset.data = null;
    presenceSources.manualPreset.clientId = null;
    presenceSources.manualPreset.presetName = null;

    console.log('[Solari] Exiting manual mode via UI request');
    sendToMainWindow('manual-mode-changed', false);

    updatePresence();
});

ipcMain.on('reset-activity', (event) => {
    // Clear manual source
    presenceSources.manualPreset.active = false;
    presenceSources.manualPreset.data = null;
    presenceSources.manualPreset.clientId = null;

    updatePresence();
    sendToMainWindow('manual-mode-changed', false);
    event.reply('activity-reset');
});

ipcMain.on('toggle-activity', (event, enabled) => {
    isEnabled = enabled;
    if (updateTimeout) clearTimeout(updateTimeout);

    if (isEnabled) {
        // Re-apply current state
        updatePresence();
    } else {
        // Clear primary and secondary RPC clients
        if (rpcClient) rpcClient.clearActivity().catch(() => { });
        multiRpcPool.clearAll();
        broadcastOrchestratorState({ primarySlot: null, secondarySlots: [], slotReport: [] });
    }
});

// Theme System
ipcMain.on('save-theme', (event, theme) => {
    appSettings.theme = theme;
    saveData();
    console.log('[Solari] Theme saved:', theme);

    if (autoDetectWindow && !autoDetectWindow.isDestroyed()) {
        autoDetectWindow.webContents.send('theme-loaded', theme);
    }
});

ipcMain.on('get-theme', (event) => {
    event.reply('theme-loaded', appSettings.theme || 'default');
});


ipcMain.on('update-priority-settings', (event, priorities) => {
    prioritySettings = { ...prioritySettings, ...priorities };
    if (Array.isArray(priorities?.order)) {
        prioritySettings.order = MultiRpcManager.normalizePriorityOrder(priorities.order);
    }
    saveData();
    console.log('[Solari] Priority settings updated:', prioritySettings);

    currentPrioritySource = null;
    updatePresence();
});

ipcMain.on('update-priority-order', (event, order) => {
    prioritySettings.order = MultiRpcManager.normalizePriorityOrder(order);
    saveData();
    console.log('[Solari] Priority order updated:', prioritySettings.order);
    currentPrioritySource = null;
    updatePresence();
});

ipcMain.on('reset-priority-order', () => {
    prioritySettings.order = [...MultiRpcManager.DEFAULT_PRIORITY_ORDER];
    saveData();
    currentPrioritySource = null;
    updatePresence();
});

ipcMain.on('update-multi-rpc-settings', (event, payload = {}) => {
    if (typeof payload.enabled === 'boolean') {
        multiRpcSettings.enabled = payload.enabled;
    }
    if (Array.isArray(payload.pinnedPresets)) {
        multiRpcSettings.pinnedPresets = [...new Set(
            payload.pinnedPresets.filter(n => typeof n === 'string' && n.trim().length > 0)
        )].slice(0, MultiRpcManager.MAX_PINNED_PRESETS);
    }
    if (!multiRpcSettings.enabled) {
        multiRpcPool.clearAll();
    }
    saveData();
    updatePresence();
});

ipcMain.on('toggle-pinned-preset', (event, presetName) => {
    if (typeof presetName !== 'string' || !presetName.trim()) return;
    const list = Array.isArray(multiRpcSettings.pinnedPresets) ? [...multiRpcSettings.pinnedPresets] : [];
    const idx = list.indexOf(presetName);
    if (idx >= 0) {
        list.splice(idx, 1);
    } else if (list.length < MultiRpcManager.MAX_PINNED_PRESETS) {
        list.push(presetName);
    }
    multiRpcSettings.pinnedPresets = list;
    saveData();
    updatePresence();
});

ipcMain.on('get-rpc-orchestrator-state', () => {
    broadcastOrchestratorState();
});

ipcMain.on('spotify-control', (event, action) => {
    console.log('[Solari] Sending Spotify control to plugin:', action);
    if (wss) {
        wss.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                client.send(JSON.stringify({
                    type: 'spotify_control',
                    action: action
                }));
            }
        });
    }
});

ipcMain.on('control-extension', (event, cmdData) => {
    if (extensionWsId) {
        const extPlugin = connectedPlugins.get(extensionWsId);
        if (extPlugin && extPlugin.ws && extPlugin.ws.readyState === WebSocket.OPEN) {
            extPlugin.ws.send(JSON.stringify({
                type: 'control_extension',
                ...cmdData
            }));
        }
    }
});

ipcMain.on('reset-extension-stats', () => {
    extensionStats = {
        youtube: 0,
        youtubemusic: 0,
        netflix: 0,
        twitch: 0,
        primevideo: 0
    };
    saveData();
    sendToMainWindow('extension-stats-reset', { ...extensionStats });
    if (extensionWsId) {
        const extPlugin = connectedPlugins.get(extensionWsId);
        if (extPlugin && extPlugin.ws && extPlugin.ws.readyState === WebSocket.OPEN) {
            extPlugin.ws.send(JSON.stringify({ type: 'control_extension', action: 'get_status' }));
        }
    }
});

// Show toast to renderer
function sendToast(title, message, type = 'info') {
    sendToMainWindow('show-toast', { title, message, type });
}

// Export debug logs
ipcMain.handle('export-logs', async () => {
    const { dialog } = require('electron');
    const labels = getLabels();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const result = await dialog.showSaveDialog(mainWindow, {
        title: labels.exportLogs,
        defaultPath: `solari-debug-${timestamp}.txt`,
        filters: [{ name: 'Text', extensions: ['txt'] }]
    });

    if (!result.canceled && result.filePath) {
        const logContent = [
            '=== Solari Debug Logs ===',
            `Generated: ${new Date().toLocaleString()}`,
            `Version: ${CONSTANTS.APP_VERSION}`,
            `Platform: ${process.platform}`,
            `Electron: ${process.versions.electron}`,
            '',
            '=== Logs ===',
            ...debugLogs
        ].join('\n');

        fs.writeFileSync(result.filePath, logContent);
        addLog('[Debug] Logs exported to: ' + result.filePath);
        return { success: true };
    }
    return { success: false };
});



// Export presets to JSON file
ipcMain.handle('export-presets', async () => {
    const { dialog } = require('electron');
    const labels = getLabels();
    const result = await dialog.showSaveDialog(mainWindow, {
        title: labels.exportPresets,
        defaultPath: 'solari-presets.json',
        filters: [{ name: 'JSON', extensions: ['json'] }]
    });

    if (!result.canceled && result.filePath) {
        const exportData = {
            version: '1.0',
            presets: presets,
            autoDetectMappings: autoDetectMappings,
            websiteMappings: websiteMappings
        };
        fs.writeFileSync(result.filePath, JSON.stringify(exportData, null, 2));
        console.log('[Solari] Presets exported to:', result.filePath);
        return { success: true };
    }
    return { success: false };
});

// Import presets from JSON file
ipcMain.handle('import-presets', async () => {
    const { dialog } = require('electron');
    const labels = getLabels();
    const result = await dialog.showOpenDialog(mainWindow, {
        title: labels.importPresets,
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['openFile']
    });

    if (!result.canceled && result.filePaths.length > 0) {
        try {
            const content = fs.readFileSync(result.filePaths[0], 'utf-8');
            const importData = JSON.parse(content);

            // Merge or replace presets
            if (importData.presets && Array.isArray(importData.presets)) {
                presets = [...presets, ...importData.presets];
            }
            if (importData.autoDetectMappings && Array.isArray(importData.autoDetectMappings)) {
                autoDetectMappings = [...autoDetectMappings, ...importData.autoDetectMappings];
            }
            if (importData.websiteMappings && Array.isArray(importData.websiteMappings)) {
                websiteMappings = [...websiteMappings, ...importData.websiteMappings];
            }

            saveData();
            sendToMainWindow('presets-updated', presets);
            console.log('[Solari] Presets imported successfully');
            return { success: true };
        } catch (err) {
            console.error('[Solari] Import error:', err);
            return { success: false, error: err.message };
        }
    }
    return { success: false };
});

// Quick Preset Sharing & Verified Community Catalog (3 presets / 24h / IP)
const PRESETS_SHARE_API_URL = 'https://solarirpc.com/presets.php';

function sanitizePresetText(val, maxLen = 128) {
    if (typeof val !== 'string') return '';
    return val
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
        .trim()
        .slice(0, maxLen);
}

function sanitizeHttpsUrl(val, maxLen = 256) {
    const s = sanitizePresetText(val, maxLen);
    if (!s) return '';
    try {
        const parsed = new URL(s);
        if (parsed.protocol !== 'https:') return '';
        if (parsed.username || parsed.password) return '';
        const h = parsed.hostname.toLowerCase();
        if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1') return '';
        return parsed.toString();
    } catch (_) {
        return '';
    }
}

function sanitizeImageKeyOrUrl(val, maxLen = 256) {
    const s = sanitizePresetText(val, maxLen);
    if (!s) return '';
    if (s.includes('://') || /^[a-z][a-z0-9+.-]*:/i.test(s)) {
        return sanitizeHttpsUrl(s, maxLen);
    }
    return /^[a-zA-Z0-9_\-.]{1,128}$/.test(s) ? s : '';
}

function sanitizePresetData(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = sanitizePresetText(raw.name || '', 80);
    if (!name) return null;
    const actNum = parseInt(raw.activityType ?? raw.type ?? 0, 10);
    const activityType = [0, 2, 3, 5].includes(actNum) ? actNum : 0;
    const clientIdDigits = String(raw.clientId || '').replace(/\D/g, '');
    const clientId = (clientIdDigits.length >= 15 && clientIdDigits.length <= 24) ? clientIdDigits : '';
    const buttons = Array.isArray(raw.buttons)
        ? raw.buttons.slice(0, 2).map(b => ({
            label: sanitizePresetText(b?.label || '', 32),
            url: sanitizeHttpsUrl(b?.url || '', 512)
        })).filter(b => b.label && b.url)
        : [];
    const btn1Url = sanitizeHttpsUrl(raw.button1Url || buttons[0]?.url || '', 512);
    const btn2Url = sanitizeHttpsUrl(raw.button2Url || buttons[1]?.url || '', 512);
    return {
        name,
        clientId,
        activityType,
        type: activityType,
        details: sanitizePresetText(raw.details || '', 128),
        detailsUrl: sanitizeHttpsUrl(raw.detailsUrl || '', 256),
        state: sanitizePresetText(raw.state || '', 128),
        stateUrl: sanitizeHttpsUrl(raw.stateUrl || '', 256),
        largeImageKey: sanitizeImageKeyOrUrl(raw.largeImageKey || raw.largeImage || '', 256),
        largeImageText: sanitizePresetText(raw.largeImageText || '', 128),
        largeImageUrl: sanitizeHttpsUrl(raw.largeImageUrl || raw.largeImageLink || '', 256),
        smallImageKey: sanitizeImageKeyOrUrl(raw.smallImageKey || raw.smallImage || '', 256),
        smallImageText: sanitizePresetText(raw.smallImageText || '', 128),
        smallImageUrl: sanitizeHttpsUrl(raw.smallImageUrl || raw.smallImageLink || '', 256),
        button1Label: btn1Url ? sanitizePresetText(raw.button1Label || buttons[0]?.label || '', 32) : '',
        button1Url: btn1Url,
        button2Label: btn2Url ? sanitizePresetText(raw.button2Label || buttons[1]?.label || '', 32) : '',
        button2Url: btn2Url,
        partySize: Math.max(0, Math.min(9999, parseInt(raw.partySize ?? raw.partyCurrent ?? 0, 10) || 0)),
        partyMax: Math.max(0, Math.min(9999, parseInt(raw.partyMax ?? 0, 10) || 0)),
        useTimer: Boolean(raw.useTimer),
        timerType: ['none', 'elapsed', 'custom', 'remaining', 'local'].includes(raw.timerType) ? raw.timerType : 'none',
        buttons
    };
}

function getSafeAuthorToken() {
    return (appSettings && typeof appSettings.authorToken === 'string') ? appSettings.authorToken.trim() : '';
}

ipcMain.handle('share-preset', async (event, preset) => {
    try {
        const rawInput = (preset && typeof preset === 'object' && preset.preset && typeof preset.preset === 'object')
            ? preset.preset
            : preset;
        const includeClientId = !(preset && typeof preset === 'object' && preset.includeClientId === false);
        const clean = sanitizePresetData(rawInput);
        if (!clean) {
            return { success: false, error: 'invalid_preset' };
        }
        if (!includeClientId) {
            clean.clientId = '';
        }
        const payload = { preset: clean };
        const tok = getSafeAuthorToken();
        if (tok) payload.authorToken = tok;

        const response = await fetch(`${PRESETS_SHARE_API_URL}?action=share`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': CONSTANTS.APP_USER_AGENT
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            return {
                success: false,
                error: data.error || `http_${response.status}`,
                status: response.status,
                remaining: data.remaining ?? 0,
                limit: data.limit ?? 3,
                retryAfterHours: data.retryAfterHours ?? null
            };
        }
        return data;
    } catch (err) {
        console.error('[Solari] share-preset error:', err.message);
        return { success: false, error: 'network_error' };
    }
});

ipcMain.handle('fetch-shared-preset', async (event, rawCodeOrUrl) => {
    try {
        let raw = String(rawCodeOrUrl || '').trim();
        const urlMatch = raw.match(/[?&]code=([A-Za-z0-9]{4,10})/i);
        if (urlMatch) raw = urlMatch[1];
        const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!/^[A-Z0-9]{4,10}$/.test(code)) {
            return { success: false, error: 'invalid_code' };
        }
        const response = await fetch(`${PRESETS_SHARE_API_URL}?action=get&code=${encodeURIComponent(code)}`, {
            method: 'GET',
            headers: {
                'User-Agent': CONSTANTS.APP_USER_AGENT,
                'Cache-Control': 'no-cache'
            },
            signal: AbortSignal.timeout(10000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            return {
                success: false,
                error: data.error || `http_${response.status}`,
                status: response.status
            };
        }
        const clean = sanitizePresetData(data.preset);
        if (!clean) {
            return { success: false, error: 'invalid_preset' };
        }
        return {
            success: true,
            code: data.code,
            preset: clean,
            author: data.author && typeof data.author === 'object' ? {
                displayName: sanitizePresetText(data.author.displayName || '', 64),
                isVerified: Boolean(data.author.isVerified),
                isDeveloper: Boolean(data.author.isDeveloper)
            } : null,
            downloads: data.downloads || 0
        };
    } catch (err) {
        console.error('[Solari] fetch-shared-preset error:', err.message);
        return { success: false, error: 'network_error' };
    }
});

// Submit preset to public community catalog (immediately visible under "Unverified", queued for Official review)
ipcMain.handle('submit-catalog-preset', async (event, { preset, author, note, includeClientId = true } = {}) => {
    try {
        const clean = sanitizePresetData(preset);
        if (!clean) {
            return { success: false, error: 'invalid_preset' };
        }
        if (includeClientId === false) {
            clean.clientId = '';
        }
        const payload = {
            preset: clean,
            author: sanitizePresetText(author || '', 32),
            note: sanitizePresetText(note || '', 300)
        };
        const tok = getSafeAuthorToken();
        if (tok) payload.authorToken = tok;

        const response = await fetch(`${TRACKER_URL}?action=submit_catalog_preset`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': CONSTANTS.APP_USER_AGENT
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) {
            return {
                success: false,
                error: data.error || `http_${response.status}`,
                status: response.status,
                remaining: data.remaining ?? 0,
                limit: data.limit ?? 3,
                retryAfterHours: data.retryAfterHours ?? null
            };
        }
        return data;
    } catch (err) {
        console.error('[Solari] submit-catalog-preset error:', err.message);
        return { success: false, error: 'network_error' };
    }
});

// Community catalog list (official approved presets + optional unverified community presets)
ipcMain.handle('community-list-presets', async (event, options = {}) => {
    try {
        const qs = new URLSearchParams({
            action: 'community_list',
            include_unverified: options.includeUnverified ? '1' : '0',
            source: ['all', 'official', 'unverified'].includes(options.source) ? options.source : 'all',
            sort: ['trending', 'recent', 'name'].includes(options.sort) ? options.sort : 'trending',
            type: ['all', 'playing', 'watching', 'listening', 'competing'].includes(options.type) ? options.type : 'all',
            client_id: ['all', 'with', 'without'].includes(options.clientId) ? options.clientId : 'all'
        });
        const response = await fetch(`${PRESETS_SHARE_API_URL}?${qs.toString()}`, {
            method: 'GET',
            headers: {
                'User-Agent': CONSTANTS.APP_USER_AGENT,
                'Cache-Control': 'no-cache'
            },
            signal: AbortSignal.timeout(10000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || !Array.isArray(data.presets)) {
            return { success: false, error: data.error || `http_${response.status}`, presets: [] };
        }
        return { success: true, presets: data.presets };
    } catch (err) {
        console.error('[Solari] community-list-presets error:', err.message);
        return { success: false, error: 'network_error', presets: [] };
    }
});

ipcMain.handle('community-engage-preset', async (event, { id, type, reason } = {}) => {
    try {
        const presetId = parseInt(id, 10);
        if (!presetId || !['install', 'like', 'report'].includes(type)) {
            return { success: false, error: 'invalid_params' };
        }
        const response = await fetch(`${PRESETS_SHARE_API_URL}?action=community_engage`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': CONSTANTS.APP_USER_AGENT
            },
            body: JSON.stringify({
                id: presetId,
                type,
                reason: sanitizePresetText(reason || '', 120)
            }),
            signal: AbortSignal.timeout(8000)
        });
        return await response.json().catch(() => ({ success: false }));
    } catch (err) {
        return { success: false, error: 'network_error' };
    }
});

// Server-side Discord OAuth2 identity verification (zero-secret open-source safe pairing)
ipcMain.handle('author-oauth-status', async () => {
    try {
        const res = await fetch(`${PRESETS_SHARE_API_URL}?action=oauth_status`, {
            headers: { 'User-Agent': CONSTANTS.APP_USER_AGENT },
            signal: AbortSignal.timeout(8000)
        });
        const data = await res.json().catch(() => ({}));
        const tok = getSafeAuthorToken();
        let profile = null;
        if (tok) {
            const ver = await fetch(`${PRESETS_SHARE_API_URL}?action=author_verify_check`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'User-Agent': CONSTANTS.APP_USER_AGENT },
                body: JSON.stringify({ token: tok }),
                signal: AbortSignal.timeout(8000)
            });
            const verData = await ver.json().catch(() => ({}));
            if (ver.ok && verData.success && verData.author) {
                profile = verData.author;
                appSettings.authorProfile = profile;
                saveData();
            } else {
                appSettings.authorToken = '';
                appSettings.authorProfile = null;
                saveData();
            }
        }
        return {
            success: true,
            oauthConfigured: Boolean(data.oauthConfigured),
            author: profile
        };
    } catch (err) {
        return { success: false, oauthConfigured: false, author: appSettings.authorProfile || null };
    }
});

ipcMain.handle('author-oauth-start', async () => {
    try {
        const pair = crypto.randomBytes(16).toString('hex');
        const url = `${PRESETS_SHARE_API_URL}?action=oauth_start&pair=${pair}`;
        shell.openExternal(url);
        return { success: true, pair };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('author-oauth-poll', async (event, pair) => {
    try {
        const cleanPair = String(pair || '').toLowerCase();
        if (!/^[a-f0-9]{32}$/.test(cleanPair)) {
            return { success: false, error: 'invalid_pair' };
        }
        const res = await fetch(`${PRESETS_SHARE_API_URL}?action=oauth_poll&pair=${cleanPair}`, {
            headers: { 'User-Agent': CONSTANTS.APP_USER_AGENT, 'Cache-Control': 'no-cache' },
            signal: AbortSignal.timeout(8000)
        });
        const data = await res.json().catch(() => ({}));
        if (data && data.success && data.verified && data.token && data.author) {
            appSettings.authorToken = data.token;
            appSettings.authorProfile = data.author;
            saveData();
            return { success: true, verified: true, author: data.author };
        }
        return data;
    } catch (err) {
        return { success: false, error: 'network_error' };
    }
});

ipcMain.handle('author-verify-token', async () => {
    const tok = getSafeAuthorToken();
    if (!tok) return { success: false, author: null };
    try {
        const ver = await fetch(`${PRESETS_SHARE_API_URL}?action=author_verify_check`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': CONSTANTS.APP_USER_AGENT },
            body: JSON.stringify({ token: tok }),
            signal: AbortSignal.timeout(8000)
        });
        const data = await ver.json().catch(() => ({}));
        if (ver.ok && data.success && data.author) {
            appSettings.authorProfile = data.author;
            saveData();
            return { success: true, author: data.author };
        }
        return { success: false, author: null };
    } catch (err) {
        return { success: false, author: appSettings.authorProfile || null };
    }
});

ipcMain.handle('author-set-display-name', async (event, displayName) => {
    const tok = getSafeAuthorToken();
    if (!tok) return { success: false, error: 'not_verified' };
    try {
        const cleanName = sanitizePresetText(String(displayName || ''), 32);
        const res = await fetch(`${PRESETS_SHARE_API_URL}?action=author_set_display_name`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'User-Agent': CONSTANTS.APP_USER_AGENT },
            body: JSON.stringify({ token: tok, displayName: cleanName }),
            signal: AbortSignal.timeout(8000)
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && data.author) {
            appSettings.authorProfile = data.author;
            saveData();
            return { success: true, author: data.author };
        }
        return { success: false, error: data.error || 'invalid_display_name' };
    } catch (err) {
        return { success: false, error: 'network_error' };
    }
});

ipcMain.handle('author-unlink', () => {
    appSettings.authorToken = '';
    appSettings.authorProfile = null;
    saveData();
    return { success: true };
});

// Get App Version
ipcMain.handle('get-app-version', () => {
    return CONSTANTS.APP_VERSION;
});

// Resolve Imgur album/page URLs to direct image URLs
ipcMain.handle('resolve-imgur-url', async (event, url) => {
    const https = require('https');
    const http = require('http');

    if (CONSTANTS.DEBUG_MODE) console.log('[Solari] ========== IMGUR RESOLVER ==========');
    if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Input URL:', url);

    try {
        // If it's already a direct image URL (i.imgur.com with extension), just clean and return
        if (url.includes('i.imgur.com') && /\.(png|jpg|jpeg|gif|webp)/i.test(url)) {
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Already direct URL');
            return cleanImgurUrl(url);
        }

        // Function to fetch URL with redirect following
        const fetchWithRedirects = (targetUrl, maxRedirects = 5) => {
            return new Promise((resolve, reject) => {
                const doFetch = (currentUrl, redirectsLeft) => {
                    const protocol = currentUrl.startsWith('https') ? https : http;
                    const options = {
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                            'Accept-Language': 'en-US,en;q=0.5'
                        }
                    };

                    protocol.get(currentUrl, options, (res) => {
                        // Handle redirects
                        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                            if (redirectsLeft <= 0) {
                                reject(new Error('Too many redirects'));
                                return;
                            }
                            let newUrl = res.headers.location;
                            if (!newUrl.startsWith('http')) {
                                const urlObj = new URL(currentUrl);
                                newUrl = urlObj.origin + newUrl;
                            }
                            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Redirect to:', newUrl);
                            doFetch(newUrl, redirectsLeft - 1);
                            return;
                        }

                        let data = '';
                        res.on('data', chunk => data += chunk);
                        res.on('end', () => resolve(data));
                    }).on('error', reject);
                };
                doFetch(targetUrl, maxRedirects);
            });
        };

        const html = await fetchWithRedirects(url);
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Fetched HTML length:', html.length);

        if (html.length < 100) {
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] HTML too short, likely error page');
            return url;
        }

        // Strategy 1: og:image meta tag - MOST RELIABLE
        // Try multiple regex patterns
        let ogUrl = null;
        const ogPatterns = [
            /property="og:image"\s+content="([^"]+)"/i,
            /content="([^"]+)"\s+property="og:image"/i,
            /property='og:image'\s+content='([^']+)'/i,
            /content='([^']+)'\s+property='og:image'/i,
            /<meta[^>]+og:image[^>]+content="([^"]+)"/i
        ];

        for (const pattern of ogPatterns) {
            const match = html.match(pattern);
            if (match && match[1] && match[1].includes('imgur')) {
                ogUrl = match[1].split('?')[0].replace('http://', 'https://');
                if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Found og:image:', ogUrl);
                break;
            }
        }

        if (ogUrl) {
            return cleanImgurUrl(ogUrl);
        }

        // Strategy 2: Look for i.imgur.com URLs directly in HTML
        const directMatch = html.match(/https?:\/\/i\.imgur\.com\/[a-zA-Z0-9]+\.(png|jpg|jpeg|gif|webp)/i);
        if (directMatch) {
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Found direct URL in HTML:', directMatch[0]);
            return cleanImgurUrl(directMatch[0]);
        }

        // Strategy 3: JSON data
        const hashMatch = html.match(/"hash"\s*:\s*"([a-zA-Z0-9]{5,10})"/);
        const extMatch = html.match(/"ext"\s*:\s*"\.?(png|jpg|jpeg|gif|webp)"/i);

        if (hashMatch && extMatch) {
            const ext = extMatch[1].replace('.', '');
            const imageUrl = `https://i.imgur.com/${hashMatch[1]}.${ext}`;
            if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Found via JSON:', imageUrl);
            return imageUrl;
        }

        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Could not find image URL');
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] HTML preview:', html.substring(0, 500));
        return url;

    } catch (err) {
        console.error('[Solari] Error:', err.message);
        return url;
    }
});

// Helper function to clean Imgur URLs (remove thumbnail suffixes)
function cleanImgurUrl(url) {
    if (!url) return url;
    url = url.split('?')[0]; // Remove query params

    // Validate that the URL looks like a proper Imgur direct URL
    // Minimum ID length should be 5 characters (Imgur uses 5-7 char IDs)
    const validCheck = url.match(/https:\/\/i\.imgur\.com\/([a-zA-Z0-9]{5,})\.(png|jpg|jpeg|gif|webp)/i);
    if (!validCheck) {
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] URL does not match valid Imgur format:', url);
        return url;
    }

    // Pattern: https://i.imgur.com/ID[suffix].extension
    // Suffixes: s, b, t, m, l, h (thumbnails)
    // ID must be at least 4 chars + 1 suffix = 5 total
    const match = url.match(/https:\/\/i\.imgur\.com\/([a-zA-Z0-9]{4,})([sbtmlh])(\.(png|jpg|jpeg|gif|webp))/i);
    if (match) {
        const id = match[1];
        const suffix = match[2];
        const ext = match[3];
        if (CONSTANTS.DEBUG_MODE) console.log('[Solari] Cleaned URL:', `https://i.imgur.com/${id}${ext}`, '(removed suffix:', suffix + ')');
        return `https://i.imgur.com/${id}${ext}`;
    }
    return url;
}

ipcMain.on('send-toast', (event, message) => {
    broadcastToWebSocketClients({ type: 'show_toast', message, toastType: 'info' });
});
ipcMain.on('update-afk-settings', (event, settings) => {
    // Sync with Solari's system AFK
    if (settings.timeoutMinutes) {
        systemAFKSettings.timeoutMinutes = settings.timeoutMinutes;
        console.log(`[Solari] Updated AFK timeout from UI: ${systemAFKSettings.timeoutMinutes} min`);
    }
    if (settings.enabled !== undefined) {
        systemAFKSettings.enabled = settings.enabled;
    }
    if (settings.afkDisabledPresets) {
        systemAFKSettings.afkDisabledPresets = settings.afkDisabledPresets;
        console.log(`[Solari] Updated AFK disabled presets: ${settings.afkDisabledPresets.join(', ') || 'none'}`);
    }
    if (settings.afkTiers) {
        systemAFKSettings.afkTiers = settings.afkTiers;
    }

    saveData(); // v1.11.1: Persist settings!

    // Forward to all connected plugins
    broadcastToWebSocketClients({ type: 'update_afk_settings', settings });
});
ipcMain.on('save-default', (event, activity) => { defaultActivity = activity; saveData(); if (!currentActivity.details && !currentActivity.state) setActivity({}); event.reply('default-saved'); });
ipcMain.on('save-preset', (event, preset) => { presets.push(preset); saveData(); event.reply('presets-updated', presets); });
ipcMain.on('update-preset', (event, { index, preset }) => {
    if (index >= 0 && index < presets.length) {
        const oldPresetName = presets[index].name;
        presets[index] = preset;
        saveData();
        event.reply('presets-updated', presets);
        console.log(`[Solari] Preset updated at index ${index}: ${preset.name}`);

        // Refresh active RPC presence silently if this preset is in use
        refreshActivePresetPresence(oldPresetName, preset);

        // Keep pinned Multi-RPC presets synced on rename or edit
        if (Array.isArray(multiRpcSettings.pinnedPresets)) {
            const pIdx = multiRpcSettings.pinnedPresets.indexOf(oldPresetName);
            if (pIdx >= 0) {
                multiRpcSettings.pinnedPresets[pIdx] = preset.name;
                saveData();
                updatePresence();
            } else if (multiRpcSettings.pinnedPresets.includes(preset.name)) {
                updatePresence();
            }
        }
    }
});
ipcMain.on('delete-preset', (event, index) => {
    const deletedName = presets[index]?.name;
    presets.splice(index, 1);

    // Remove from pinned Multi-RPC presets if deleted
    let pinnedChanged = false;
    if (deletedName && Array.isArray(multiRpcSettings.pinnedPresets)) {
        const before = multiRpcSettings.pinnedPresets.length;
        multiRpcSettings.pinnedPresets = multiRpcSettings.pinnedPresets.filter(n => n !== deletedName);
        pinnedChanged = multiRpcSettings.pinnedPresets.length !== before;
    }

    // Adjust fallbackPresetIndex dynamically (Bug 18)
    if (fallbackPresetIndex === index) {
        fallbackPresetIndex = -1; // Reset fallback
    } else if (fallbackPresetIndex > index) {
        fallbackPresetIndex--; // Shift down to align index
    }

    saveData();
    event.reply('presets-updated', presets);
    if (pinnedChanged) {
        updatePresence();
    }
});
ipcMain.on('get-data', (event) => {
    console.log(`[Solari DEBUG] Sending get-data reply. Presets: ${presets.length}, Mappings: ${autoDetectMappings.length}, Identities: ${identities.length}`);
    const loggedId = rpcClient && rpcClient.user ? rpcClient.user.id : '';
    const isProfileCardAllowed = crypto.createHash('sha256').update(loggedId).digest('hex') === '9057badc1bc821a44b122ebf1c10654b891874b0780656b465753cf0b100338e';

    event.reply('data-loaded', {
        defaultActivity,
        presets,
        lastFormState,
        autoDetectEnabled,
        autoDetectMappings, // For AFK disable preset selection
        afkConfig: cachedPluginAfkConfig, // Send cached config from plugin
        language: appSettings.language, // Send current language
        manualMode: presenceSources.manualPreset.active, // Send manual mode status
        setupCompleted: setupCompleted, // Send setup completion status
        rpcConnected: rpcConnected, // Send current RPC connection status
        ecoMode: global.ecoMode, // Send eco mode status
        appSettings: appSettings, // CRITICAL: Send full settings for Settings Tab
        identities: identities, // FIXED: Added missing identities list
        globalClientId: clientId, // v1.12.0: Used by onboarding banner
        prioritySettings: prioritySettings,
        multiRpcSettings: multiRpcSettings,
        autoDetectPreset: presenceSources.autoDetect.presetName, // v1.12.0: Current detected preset
        isProfileCardAllowed: isProfileCardAllowed // Security check for owner
    });
    broadcastOrchestratorState();
    updateTrayMenu();
    Menu.setApplicationMenu(null); // Ensure top menu bar is disabled!
    broadcastPluginList();
});

// ── Discord Profile Card (Role Connections) IPC Handlers (Exclusive Developer Feature) ──
function isProfileCardAuthorized() {
    const loggedId = rpcClient && rpcClient.user ? rpcClient.user.id : '';
    return crypto.createHash('sha256').update(loggedId).digest('hex') === '9057badc1bc821a44b122ebf1c10654b891874b0780656b465753cf0b100338e';
}

ipcMain.handle('profile-card-status', async () => {
    if (!isProfileCardAuthorized()) return { linked: false };
    const discordUserId = rpcClient && rpcClient.user ? rpcClient.user.id : null;
    return await ProfileCardManager.isLinked(discordUserId);
});

ipcMain.on('profile-card-connect', () => {
    if (!isProfileCardAuthorized()) return;
    ProfileCardManager.openAuthFlow(shell);
});

ipcMain.handle('profile-card-unlink', async () => {
    if (!isProfileCardAuthorized()) return false;
    const discordUserId = rpcClient && rpcClient.user ? rpcClient.user.id : null;
    if (discordUserId) {
        await ProfileCardManager.unlink(discordUserId);
        return true;
    }
    return false;
});

ipcMain.handle('profile-card-update', async () => {
    if (!isProfileCardAuthorized()) return false;
    return await ProfileCardManager.updateCard(getProfileCardStore(), CONSTANTS.APP_VERSION);
});
ipcMain.on('save-form-state', (event, formState) => { lastFormState = formState; saveData(); });
ipcMain.on('block-plugin', (event, pluginName) => { blockedPlugins.add(pluginName); saveData(); broadcastPluginList(); });
ipcMain.on('unblock-plugin', (event, pluginName) => { blockedPlugins.delete(pluginName); saveData(); broadcastPluginList(); });
ipcMain.on('update-spotify-plugin-settings', (event, settings) => {
    // Forward to all connected SpotifySync plugins
    broadcastToWebSocketClients({
        type: 'spotify_sync_settings_update',
        settings: settings
    });
});

ipcMain.on('update-messagetools-plugin-settings', (event, settings) => {
    try {
        const bdConfigPath = path.join(app.getPath('userData').replace('solari-app', 'BetterDiscord'), 'plugins', 'SolariMessageTools.config.json');

        let fileData = { settings: settings, schema: [] };
        if (fs.existsSync(bdConfigPath)) {
            try {
                let existing = JSON.parse(fs.readFileSync(bdConfigPath, 'utf8'));
                fileData = { ...existing, settings: { ...existing.settings, ...settings } };
            } catch (e) { }
        }
        fs.writeFileSync(bdConfigPath, JSON.stringify(fileData, null, 4), 'utf8');
        console.log('[Solari] Solari MessageTools BD Plugin config updated via UI Schema!');
    } catch (error) {
        console.error("[Solari] Solari MessageTools IPC Saving Error:", error);
    }
});

ipcMain.on('update-notes-plugin-settings', (event, settings) => {
    // Check if it's a reset action
    if (settings && settings.action === 'reset_position') {
        console.log('[Solari] Resetting Solari Notes settings to defaults');
        solariNotesSettings = {
            panelOpacity: 100,
            blurIntensity: 16,
            fontSize: 14,
            fontFamily: 'sans',
            accentColor: '#5865F2',
            editorPadding: 16,
            autoSaveDelay: 1000,
            language: appSettings.language || 'en'
        };
        // We don't reset windows position from here to avoid jarring UX if they just wanted to reset styles,
        // but the plugin's internal reset does it. Let's stay consistent with the plugin's "Reset All".
    } else {
        solariNotesSettings = { ...solariNotesSettings, ...settings };
    }

    saveData();
    if (wss) {
        wss.clients.forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                // Not the most efficient but works: broad-broadcast to all clients, plugins filter by type anyway
                client.send(JSON.stringify({ type: 'update_notes_settings', settings: solariNotesSettings }));
            }
        });
    }
});

// ===== SOUNDBOARD HOTKEY PLAYBACK HELPER =====
// Play sound via IPC to renderer (called when global hotkey is pressed)
function playSoundByIdFromHotkey(soundId) {
    sendToMainWindow('soundboard:play-from-hotkey', soundId);
}

// Callback for global shortcut - this is called when global hotkey is pressed
function handleShortcutPlay(soundId) {
    if (!soundBoard || !soundServer || !wss || !soundBoard.settings.enabled) return;

    const sound = soundBoard.getSoundById(soundId);
    if (!sound) return;

    const url = `${soundServer.getBaseUrl()}/sounds/${soundId}?token=${soundboardToken}`;
    const volume = sound.volume * soundBoard.settings.globalVolume;
    const loop = sound.loop || false;

    // Add to specific soundboard history (optional, kept mainly for consistency)
    // soundBoard.addToHistory(soundId); 

    // Send to all connected plugins/renderers via WebSocket
    broadcastToWebSocketClients({
        type: 'soundboard:play',
        payload: { soundId, url, volume, loop }
    });

    // Also notify main window directly if desired (redundant if using WS everywhere)
    sendToMainWindow('soundboard:play-direct', { soundId, url, volume, loop });
}

// Initialize soundboard shortcuts after app is ready
function initializeSoundBoardShortcutsOnStartup() {
    if (soundBoard) {
        soundBoard.initializeShortcuts(handleShortcutPlay);
    }
}

// Lazy idempotent SoundBoard/SoundServer initialization (keeps express off cold-boot critical path)
let soundSystemInitialized = false;
function ensureSoundSystemInitialized() {
    if (soundSystemInitialized) return;
    soundSystemInitialized = true;
    try {
        console.log('[Solari] Initializing SoundSystem...');
        if (!SoundBoard) SoundBoard = require('./soundboard');
        if (!SoundServer) SoundServer = require('./soundServer');

        soundBoard = new SoundBoard();
        soundBoard.loadSounds();

        try {
            if (global.pendingSoundBoardData !== undefined && global.pendingSoundBoardData !== null) {
                soundBoard.fromJSON(global.pendingSoundBoardData);
                console.log('[Solari] Applied saved soundboard metadata from pending.');
            } else if (fs.existsSync(DATA_PATH)) {
                const savedData = JSON.parse(fs.readFileSync(DATA_PATH));
                if (savedData.soundBoardData) {
                    soundBoard.fromJSON(savedData.soundBoardData);
                    console.log('[Solari] Applied saved soundboard metadata from file.');
                }
            }
        } catch (e) {
            console.error('[Solari] Error loading saved soundboard data:', e);
        }

        soundServer = new SoundServer(soundBoard, null, soundboardToken);
        soundServer.start().then(port => {
            console.log(`[Solari] SoundServer started on port ${port}`);
            soundBoard.initializeShortcuts((soundId) => handleShortcutPlay(soundId));
        }).catch(err => {
            console.error('[Solari] Failed to start SoundServer:', err);
        });
    } catch (e) {
        console.error('[Solari] CRITICAL: Failed to initialize SoundBoard:', e);
    }
}

// ===== PLUGIN MANAGER HANDLERS =====

// Helper to get BetterDiscord plugins path (Standard Windows Path)
function getBDPluginsPath() {
    return path.join(app.getPath('appData'), 'BetterDiscord', 'plugins');
}

// ===== DYNAMIC PLUGIN CONFIG IPC HANDLERS =====
const registeredDynamicIPCOntrollers = new Set();
function registerPluginSettingsIPCHandler(pluginKey) {
    const channel = `update-${pluginKey.toLowerCase()}-plugin-settings`;
    // Avoid double-registering or overriding core/special ones
    const specialChannels = [
        'update-spotify-plugin-settings',
        'update-notes-plugin-settings',
        'update-messagetools-plugin-settings'
    ];
    if (specialChannels.includes(channel)) return;
    if (registeredDynamicIPCOntrollers.has(channel)) return;

    registeredDynamicIPCOntrollers.add(channel);
    ipcMain.on(channel, (event, settings) => {
        try {
            const bdPluginsPath = getBDPluginsPath();
            if (!fs.existsSync(bdPluginsPath)) return;
            const files = fs.readdirSync(bdPluginsPath);
            const configFile = files.find(f => f.toLowerCase() === `${pluginKey.toLowerCase()}.config.json`);
            if (!configFile) return;

            const bdConfigPath = path.join(bdPluginsPath, configFile);
            let fileData = { settings: {}, schema: [] };
            if (fs.existsSync(bdConfigPath)) {
                try {
                    fileData = JSON.parse(fs.readFileSync(bdConfigPath, 'utf8'));
                } catch (e) {
                    console.error(`[Solari] Config corruption detected for ${pluginKey}, rewriting.`, e);
                }
            }

            // Merge settings
            fileData.settings = { ...fileData.settings, ...settings };

            fs.writeFileSync(bdConfigPath, JSON.stringify(fileData, null, 4), 'utf8');
            console.log(`[Solari] Dynamic plugin config updated for ${pluginKey}`);
        } catch (error) {
            console.error(`[Solari] Dynamic IPC saving error for ${pluginKey}:`, error);
        }
    });
}

function scanAndRegisterDynamicIPCHandlers() {
    try {
        const bdPluginsPath = getBDPluginsPath();
        if (fs.existsSync(bdPluginsPath)) {
            const files = fs.readdirSync(bdPluginsPath);
            files.forEach(file => {
                if (file.toLowerCase().endsWith('.config.json')) {
                    const pluginKey = file.substring(0, file.indexOf('.config.json')).toLowerCase();
                    registerPluginSettingsIPCHandler(pluginKey);
                }
            });
        }
    } catch (err) {
        console.error('[Solari] Error scanning dynamic plugin configs:', err);
    }
}

function setupPluginWatcher() {
    if (pluginWatcher) return;
    try {
        const pluginsPath = getBDPluginsPath();

        // Ensure folder exists to avoid error
        if (!fs.existsSync(pluginsPath)) return;

        let debounceTimer = null;
        pluginWatcher = fs.watch(pluginsPath, (eventType, filename) => {
            if (filename && (filename.endsWith('.js') || filename.endsWith('.json'))) {
                // Debounce to avoid multiple events for single file change
                if (debounceTimer) clearTimeout(debounceTimer);
                debounceTimer = setTimeout(() => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        console.log('[Solari] Local plugin change detected:', filename);
                        scanAndRegisterDynamicIPCHandlers(); // Scan/Register new configs if any added
                        mainWindow.webContents.send('plugins:local-change');
                    }
                }, 200);
            }
        });
        console.log('[Solari] Plugin watcher started on:', pluginsPath);
    } catch (e) {
        // Folder might not exist yet if BD is not installed
        // console.error('[Solari] Failed to setup plugin watcher:', e.message);
    }
}



// P2-BUG-02: Unified — delegates to checkBDStatus() to avoid 60 lines of duplicated logic
ipcMain.handle('plugin:check-bd', async () => {
    return await checkBDStatus();
});

// Uninstall BetterDiscord (remove hook + asar, keep plugins/themes)
ipcMain.handle('plugin:uninstall-bd', async () => {
    if (isPhoenixPreviewEnabled()) {
        const env = await detectLoaderEnvironment(true);
        if (env.activeType === 'phoenix') {
            return { success: false, error: 'BetterDiscord is not available while Discord Phoenix is active.' };
        }
    }
    console.log('[BD UNINSTALLER] Starting uninstall...');
    isUninstalling = true;
    try {
        const { exec, execFile, spawn } = require('child_process');

        // 1. Find Discord's index.js
        const localAppData = process.env.LOCALAPPDATA;
        const discordBase = path.join(localAppData, 'Discord');
        let injectionTarget = null;

        if (fs.existsSync(discordBase)) {
            const appDirs = fs.readdirSync(discordBase)
                .filter(d => d.startsWith('app-'))
                .sort().reverse();

            if (appDirs.length > 0) {
                const modulesDir = path.join(discordBase, appDirs[0], 'modules');
                if (fs.existsSync(modulesDir)) {
                    const coreDirs = fs.readdirSync(modulesDir).filter(d => d.startsWith('discord_desktop_core'));
                    if (coreDirs.length > 0) {
                        injectionTarget = path.join(modulesDir, coreDirs[0], 'discord_desktop_core', 'index.js');
                    }
                }
            }
        }

        // Helper to kill a process on Windows
        const killProcess = (exeName) => {
            return new Promise((resolve) => {
                exec(`taskkill /F /IM ${exeName} /T`, (err, stdout, stderr) => {
                    if (err) {
                        console.warn(`[BD UNINSTALLER] taskkill error/warning for ${exeName}:`, stderr || err.message);
                    } else {
                        console.log(`[BD UNINSTALLER] taskkill output for ${exeName}:`, stdout);
                    }
                    resolve();
                });
            });
        };

        const dist = detectDiscordDistribution();

        // 2. Kill Discord (skip killing Phoenix since it does not load Electron BD files)
        if (!dist.isPhoenix) {
            console.log('[BD UNINSTALLER] Killing Discord...');
            if (process.platform === 'win32') {
                await Promise.all([
                    killProcess('Discord.exe'),
                    killProcess('DiscordCanary.exe'),
                    killProcess('DiscordPTB.exe')
                ]);
            } else {
                await new Promise((resolve) => {
                    exec('pkill -f Discord', () => resolve());
                });
            }

            // Wait 2.5 seconds for OS to clean up processes and handles
            await new Promise((resolve) => setTimeout(resolve, 2500));

            // Check if Discord is still running (suggests elevation / Access Denied)
            const stillRunning = await isDiscordRunning();
            if (stillRunning) {
                console.log('[BD UNINSTALLER] Discord is still running after kill attempt.');
                const err = new Error('O Discord está aberto e não pôde ser fechado automaticamente (Acesso Negado). Por favor, feche o Discord manualmente (no Gerenciador de Tarefas ou bandeja) e tente novamente.');
                err.code = 'EBUSY';
                throw err;
            }
        } else {
            console.log('[BD UNINSTALLER] Discord Phoenix detected — cleaning legacy BD files without closing Phoenix.');
        }

        const bdAsarPath = path.join(app.getPath('appData'), 'BetterDiscord', 'data', 'betterdiscord.asar');
        const tmpAsarPath = bdAsarPath + '.tmp_uninstall';
        let renamed = false;
        let lastError = null;

        const prevNoAsar = process.noAsar;
        process.noAsar = true;
        try {
            // Test if we can rename betterdiscord.asar (atomic test for file locks)
            if (fs.existsSync(bdAsarPath)) {
                for (let attempt = 1; attempt <= 10; attempt++) {
                    try {
                        fs.renameSync(bdAsarPath, tmpAsarPath);
                        console.log('[BD UNINSTALLER] Renamed asar to temp file successfully on attempt:', attempt);
                        renamed = true;
                        break;
                    } catch (err) {
                        lastError = err;
                        if (err.code === 'EBUSY' || err.code === 'EPERM') {
                            console.log(`[BD UNINSTALLER] File locked, retrying rename in 500ms... (Attempt ${attempt}/10)`);
                            await new Promise(r => setTimeout(r, 500));
                        } else {
                            throw err;
                        }
                    }
                }
                if (!renamed && lastError) {
                    throw lastError;
                }
            }

            // 3. Restore original index.js (remove BD hook) - Safe because we renamed the ASAR!
            if (injectionTarget && fs.existsSync(injectionTarget)) {
                const originalContent = `module.exports = require('./core.asar');`;
                fs.writeFileSync(injectionTarget, originalContent, 'utf8');
                console.log('[BD UNINSTALLER] Hook removed from:', injectionTarget);
            }

            // 4. Delete the temporary asar file
            if (renamed && fs.existsSync(tmpAsarPath)) {
                fs.unlinkSync(tmpAsarPath);
                console.log('[BD UNINSTALLER] Deleted temp asar successfully');
            }
        } catch (err) {
            console.error('[BD UNINSTALLER] Failed during uninstall execution:', err);
            // Rollback renaming if we renamed but index.js restore or deletion failed
            if (renamed && fs.existsSync(tmpAsarPath)) {
                try {
                    fs.renameSync(tmpAsarPath, bdAsarPath);
                    console.log('[BD UNINSTALLER] Rollback: Restored asar file successfully');
                } catch (rollbackErr) {
                    console.error('[BD UNINSTALLER] Rollback failed:', rollbackErr);
                }
            }
            throw err;
        } finally {
            process.noAsar = prevNoAsar;
        }

        // 5. Restart Discord (only when Electron Discord was stopped)
        if (!dist.isPhoenix) {
            console.log('[BD UNINSTALLER] Restarting Discord...');
            const updateExe = path.join(discordBase, 'Update.exe');
            if (fs.existsSync(updateExe)) {
                const child = spawn(updateExe, ['--processStart', 'Discord.exe'], {
                    detached: true,
                    stdio: 'ignore'
                });
                child.unref();
            }
        }

        console.log('[BD UNINSTALLER] Complete!');
        broadcastBDStatus(dist.isPhoenix ? 'phoenix' : 'not_installed');
        return { success: true };
    } catch (e) {
        console.error('[BD UNINSTALLER] Error:', e);
        let errorMsg = e.message;
        if (e.code === 'EBUSY' || e.code === 'EPERM') {
            const running = await isDiscordRunning();
            if (running) {
                errorMsg = 'O Discord está aberto e bloqueando a desinstalação (Acesso Negado para fechá-lo automaticamente). Por favor, feche o Discord manualmente (no Gerenciador de Tarefas ou bandeja) e tente novamente.';
            } else {
                errorMsg = 'O arquivo betterdiscord.asar está bloqueado por outro processo. Feche os programas em segundo plano e tente novamente.';
            }
        }
        return { success: false, error: errorMsg };
    } finally {
        isUninstalling = false;
    }
});

// Helper to broadcast BD status to all renderer windows
// Payload now includes optional bdVersion (local) and latestVersion (remote)
function broadcastBDStatus(status, extraPayload = {}, force = false) {
    if (!force && lastKnownBDStatus === status && status !== 'repairing') return;
    lastKnownBDStatus = status;

    // v1.11.1: Update telemetry with BD status
    if (telemetry) {
        telemetry.setBDStatus(status);
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('bd-status-update', { status, ...extraPayload });
    }
}

ipcMain.handle('bd:get-status', async () => {
    // If we don't have a status yet, do a quick check
    if (!lastKnownBDStatus || lastKnownBDStatus === 'unknown') {
        const result = await checkBDStatus();
        lastKnownBDStatus = result.status;
        return result;
    }
    return { status: lastKnownBDStatus };
});

// Force-refresh BD status + version check (invalidates remote version cache)
ipcMain.handle('bd:check-update', async () => {
    cachedBDRemoteVersion = null; // invalidate cache for fresh check
    bdRemoteVersionFetchedAt = 0;
    const result = await checkBDStatus();
    const { status, ...extra } = result;
    broadcastBDStatus(status, extra, true);
    return result;
});

// Fetch the latest BetterDiscord release tag from GitHub API (cached 30 min)
async function fetchBDLatestVersion() {
    const now = Date.now();
    if (cachedBDRemoteVersion && (now - bdRemoteVersionFetchedAt) < BD_VERSION_CACHE_MS) {
        return cachedBDRemoteVersion;
    }
    try {
        const result = await new Promise((resolve, reject) => {
            const req = net.request({
                url: 'https://api.github.com/repos/BetterDiscord/BetterDiscord/releases/latest',
                method: 'GET',
                headers: {
                    'User-Agent': CONSTANTS.APP_USER_AGENT || 'Solari-App',
                    'Accept': 'application/vnd.github+json'
                }
            });
            req.on('response', (res) => {
                const chunks = [];
                res.on('data', c => chunks.push(c));
                res.on('end', () => {
                    try {
                        const json = JSON.parse(Buffer.concat(chunks).toString());
                        resolve(json.tag_name ? json.tag_name.replace(/^v/, '') : null);
                    } catch { resolve(null); }
                });
            });
            req.on('error', () => resolve(null));
            req.end();
        });
        if (result) {
            cachedBDRemoteVersion = result;
            bdRemoteVersionFetchedAt = now;
        }
        return result;
    } catch {
        return null;
    }
}

// Read the version from the local betterdiscord.asar package.json
function getLocalBDVersion(bdAsarPath) {
    const prevNoAsar = process.noAsar;
    try {
        process.noAsar = true;
        if (!fs.existsSync(bdAsarPath)) {
            return null;
        }

        const buf = fs.readFileSync(bdAsarPath);
        // We only scan the first 500KB since the package.json metadata is always at the very beginning of the ASAR archive
        const chunk = buf.toString('utf8', 0, Math.min(500 * 1024, buf.length));

        // Match version inside package.json
        const match = chunk.match(/"version"\s*:\s*"(\d+\.\d+\.\d+)"/i) || chunk.match(/version["']?\s*[:=]\s*["'](\d+\.\d+\.\d+)["']/i);
        if (match && match[1]) {
            return match[1];
        }
        return null;
    } catch (e) {
        return null;
    } finally {
        process.noAsar = prevNoAsar;
    }
}

// Semver comparison helper — returns true if v1 > v2
function semverGt(v1, v2) {
    if (!v1 || !v2) return false;
    const a = String(v1).replace(/^v/, '').split('.').map(Number);
    const b = String(v2).replace(/^v/, '').split('.').map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) > (b[i] || 0)) return true;
        if ((a[i] || 0) < (b[i] || 0)) return false;
    }
    return false;
}

// Check if Discord is currently running
async function isDiscordRunning() {
    // Optimization: If SolariManager or Discord client is actively connected, Discord is confirmed running!
    if (solariManagerWsId || rpcConnected) {
        return true;
    }

    if (process.platform === 'win32') {
        return new Promise((resolve) => {
            // Single command matching Discord.exe, DiscordCanary.exe, DiscordPTB.exe
            exec('tasklist /FI "IMAGENAME eq Discord*" /NH', { timeout: 3000 }, (err, stdout) => {
                if (err || !stdout) return resolve(false);
                const out = stdout.toLowerCase();
                resolve(out.includes('discord.exe') || out.includes('discordcanary.exe') || out.includes('discordptb.exe'));
            });
        });
    } else {
        return new Promise((resolve) => {
            exec('pgrep Discord || pgrep DiscordCanary || pgrep DiscordPTB', (err, stdout) => {
                if (err) return resolve(false);
                resolve(stdout.trim().length > 0);
            });
        });
    }
}

// Read BD plugins configuration to check if SolariManager is supposed to be active
function isSolariManagerEnabledInBD() {
    try {
        const bdPath = path.join(app.getPath('appData'), 'BetterDiscord', 'data');
        const flavors = ['stable', 'canary', 'ptb'];
        for (const flavor of flavors) {
            const pluginsJsonPath = path.join(bdPath, flavor, 'plugins.json');
            if (fs.existsSync(pluginsJsonPath)) {
                const config = JSON.parse(fs.readFileSync(pluginsJsonPath, 'utf8'));
                if (config['SolariManager'] === true) return true;
            }
        }
        return false;
    } catch { return false; }
}

// Detect whether Discord is running on Phoenix (Rust client) instead of Electron
function detectDiscordDistribution() {
    if (process.platform !== 'win32') {
        return { isPhoenix: false, flavor: null, reason: null, hasLegacyInstalled: false, hasPhoenixInstalled: false, distributionConfig: null };
    }
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) {
        return { isPhoenix: false, flavor: null, reason: null, hasLegacyInstalled: false, hasPhoenixInstalled: false, distributionConfig: null };
    }

    const flavors = ['Discord', 'DiscordCanary', 'DiscordPTB', 'DiscordPhoenix'];
    let hasLegacyInstalled = false;
    let hasPhoenixInstalled = false;
    let firstLegacyFlavor = null;
    let firstPhoenixFlavor = null;
    let distributionConfig = null;
    let configuredPhoenixFlavor = null;
    let configuredLegacyFlavor = null;

    for (const flavor of flavors) {
        const discordBase = path.join(localAppData, flavor);
        if (!fs.existsSync(discordBase)) continue;

        try {
            const entries = fs.readdirSync(discordBase);
            const isStandalonePhoenix = flavor === 'DiscordPhoenix';
            const hasPhoenixDir = isStandalonePhoenix || entries.some(d => d === 'phoenix' || d.startsWith('phoenix-'));
            const hasAppDir = !isStandalonePhoenix && entries.some(d => d.startsWith('app-'));
            if (hasPhoenixDir) {
                hasPhoenixInstalled = true;
                if (!firstPhoenixFlavor) firstPhoenixFlavor = flavor;
            }
            if (hasAppDir) {
                hasLegacyInstalled = true;
                if (!firstLegacyFlavor) firstLegacyFlavor = flavor;
            }

            const launcherSettingsPath = path.join(discordBase, 'launcher_settings.toml');
            if (fs.existsSync(launcherSettingsPath)) {
                const toml = fs.readFileSync(launcherSettingsPath, 'utf8');
                if (/distribution\s*=\s*["']phoenix["']/i.test(toml)) {
                    distributionConfig = 'phoenix';
                    if (!configuredPhoenixFlavor) configuredPhoenixFlavor = flavor;
                } else if (/distribution\s=\s*["'](?:electron|legacy|app)["']/i.test(toml)) {
                    if (!distributionConfig) distributionConfig = 'legacy';
                    if (!configuredLegacyFlavor) configuredLegacyFlavor = flavor;
                }
            }
        } catch (e) {
            // Ignore filesystem race conditions
        }
    }

    if (configuredPhoenixFlavor) {
        return {
            isPhoenix: true,
            flavor: configuredPhoenixFlavor,
            reason: 'launcher_settings.toml',
            hasLegacyInstalled,
            hasPhoenixInstalled,
            distributionConfig: 'phoenix'
        };
    }

    if (configuredLegacyFlavor) {
        return {
            isPhoenix: false,
            flavor: configuredLegacyFlavor,
            reason: 'launcher_settings.toml',
            hasLegacyInstalled,
            hasPhoenixInstalled,
            distributionConfig: 'legacy'
        };
    }

    if (hasPhoenixInstalled && !hasLegacyInstalled) {
        return {
            isPhoenix: true,
            flavor: firstPhoenixFlavor,
            reason: 'phoenix-dir-only',
            hasLegacyInstalled,
            hasPhoenixInstalled,
            distributionConfig: null
        };
    }

    return {
        isPhoenix: false,
        flavor: firstLegacyFlavor || firstPhoenixFlavor || null,
        reason: hasLegacyInstalled ? 'app-dir' : null,
        hasLegacyInstalled,
        hasPhoenixInstalled,
        distributionConfig
    };
}

let cachedLoaderEnvKey = null;
let cachedProcessInfo = null;
let cachedProcessInfoAt = 0;
const PROCESS_INFO_CACHE_MS = 3000;

function getRunningDiscordProcessInfo(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedProcessInfo && (now - cachedProcessInfoAt) < PROCESS_INFO_CACHE_MS) {
        return Promise.resolve(cachedProcessInfo);
    }

    if (process.platform !== 'win32') {
        const info = { running: false, activeType: null, flavor: null, sunbirdRunning: false, executablePath: null };
        cachedProcessInfo = info;
        cachedProcessInfoAt = now;
        return Promise.resolve(info);
    }

    return new Promise((resolve) => {
        const psCmd = `Get-CimInstance Win32_Process -Filter "Name LIKE 'Discord%' OR Name LIKE 'sunbird%'" | Select-Object Name,ExecutablePath | ConvertTo-Json -Compress`;
        const { execFile } = require('child_process');
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { timeout: 3500, windowsHide: true }, (err, stdout) => {
            const info = { running: false, activeType: null, flavor: null, sunbirdRunning: false, executablePath: null };
            if (!err && stdout && stdout.trim()) {
                try {
                    const parsed = JSON.parse(stdout.trim());
                    const list = Array.isArray(parsed) ? parsed : [parsed];
                    for (const proc of list) {
                        const procName = String(proc?.Name || '').toLowerCase();
                        const exePath = String(proc?.ExecutablePath || '');
                        const exeLower = exePath.toLowerCase();

                        if (procName.includes('sunbird')) {
                            info.sunbirdRunning = true;
                            continue;
                        }

                        if (!procName.startsWith('discord')) continue;
                        info.running = true;

                        let procFlavor = 'Discord';
                        if (exeLower.includes('\\discordphoenix\\') || procName.includes('discordphoenix')) procFlavor = 'DiscordPhoenix';
                        else if (procName.includes('canary')) procFlavor = 'DiscordCanary';
                        else if (procName.includes('ptb')) procFlavor = 'DiscordPTB';

                        if (
                            exeLower.includes('\\discordphoenix\\') ||
                            exeLower.includes('\\phoenix-') ||
                            exeLower.includes('\\phoenix\\') ||
                            procName.includes('phoenix')
                        ) {
                            info.activeType = 'phoenix';
                            info.flavor = procFlavor;
                            info.executablePath = exePath;
                        } else if (exeLower.includes('\\app-') && info.activeType !== 'phoenix') {
                            info.activeType = 'legacy';
                            info.flavor = procFlavor;
                            info.executablePath = exePath;
                        } else if (!info.flavor) {
                            info.flavor = procFlavor;
                            if (!info.executablePath && exePath) info.executablePath = exePath;
                        }
                    }
                } catch {
                    // Ignore JSON parse issues from transient process output
                }
            }
            cachedProcessInfo = info;
            cachedProcessInfoAt = Date.now();
            resolve(info);
        });
    });
}

function detectSunbirdInstallation() {
    const empty = { installed: false, path: null, exePath: null, version: null, running: false };
    if (process.platform !== 'win32') return empty;
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return empty;

    const sunbirdDir = path.join(localAppData, 'Sunbird');
    if (!fs.existsSync(sunbirdDir)) return empty;

    let exePath = null;
    const candidateNames = ['sunbird.exe', 'Sunbird.exe', 'sunbird-launcher.exe', 'SunbirdLauncher.exe'];
    for (const candidate of candidateNames) {
        const full = path.join(sunbirdDir, candidate);
        if (fs.existsSync(full)) {
            exePath = full;
            break;
        }
    }

    if (!exePath) {
        try {
            const entries = fs.readdirSync(sunbirdDir);
            const matchedExe = entries.find(name => name.toLowerCase().endsWith('.exe') && name.toLowerCase().includes('sunbird'));
            if (matchedExe) exePath = path.join(sunbirdDir, matchedExe);
        } catch {
            // Ignore directory read error
        }
    }

    let version = null;
    for (const verFile of ['version.json', 'manifest.json', 'package.json']) {
        const full = path.join(sunbirdDir, verFile);
        if (!fs.existsSync(full)) continue;
        try {
            const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
            if (raw && typeof raw.version === 'string' && raw.version.trim()) {
                version = raw.version.trim();
                break;
            }
        } catch {
            // Ignore malformed metadata
        }
    }
    if (!version) {
        const versionTxt = path.join(sunbirdDir, 'version.txt');
        if (fs.existsSync(versionTxt)) {
            try {
                const rawTxt = fs.readFileSync(versionTxt, 'utf8').trim();
                if (rawTxt) version = rawTxt.split(/[\r\n]+/)[0].trim();
            } catch {
                // Ignore read errors
            }
        }
    }

    return {
        installed: true,
        path: sunbirdDir,
        exePath,
        version,
        running: false
    };
}

function isPhoenixPreviewEnabled() {
    return !app.isPackaged;
}

async function detectLoaderEnvironment(forceRefresh = false) {
    const smConnected = (wss && wss.clients)
        ? Array.from(wss.clients).some(c => c.isSolariManager && c.readyState === 1)
        : false;
    let bdInstalled = false;
    try {
        const bdAsar = path.join(app.getPath('appData'), 'BetterDiscord', 'data', 'betterdiscord.asar');
        bdInstalled = fs.existsSync(bdAsar);
    } catch {
        bdInstalled = false;
    }

    if (!isPhoenixPreviewEnabled()) {
        return {
            phoenixPreviewEnabled: false,
            activeType: 'legacy',
            supportedLoader: 'betterdiscord',
            flavor: 'Discord',
            detectionSource: 'production-legacy-only',
            hasLegacyInstalled: true,
            hasPhoenixInstalled: false,
            runningProcess: false,
            sunbird: {
                installed: false,
                path: null,
                exePath: null,
                version: null,
                running: false,
                bridgeActive: false,
                bridgePort: null,
                bridgeConnected: false,
                connectedPlugins: [],
                availablePlugins: [],
                pluginVersion: null,
                lastHeartbeat: null,
                pilotPluginPath: null,
                pluginsDir: null,
                installedPlugins: {}
            },
            betterdiscord: {
                installed: bdInstalled,
                status: lastKnownBDStatus || 'unknown',
                smConnected
            },
            checkedAt: Date.now()
        };
    }

    const dist = detectDiscordDistribution();
    const procInfo = await getRunningDiscordProcessInfo(forceRefresh);
    const sunbirdInfo = detectSunbirdInstallation();
    sunbirdInfo.running = !!procInfo.sunbirdRunning;

    let activeType = 'unknown';
    let detectionSource = 'none';
    let flavor = procInfo.flavor || dist.flavor || null;

    if (procInfo.activeType === 'phoenix') {
        activeType = 'phoenix';
        detectionSource = 'process';
    } else if (smConnected) {
        activeType = 'legacy';
        detectionSource = 'solari-manager';
    } else if (procInfo.activeType === 'legacy') {
        activeType = 'legacy';
        detectionSource = 'process';
    } else if (dist.isPhoenix) {
        activeType = 'phoenix';
        detectionSource = dist.reason || 'launcher_settings.toml';
    } else if (dist.hasLegacyInstalled) {
        activeType = 'legacy';
        detectionSource = dist.reason || 'app-dir';
    } else if (dist.hasPhoenixInstalled) {
        activeType = 'phoenix';
        detectionSource = 'phoenix-dir';
    }

    const supportedLoader = activeType === 'phoenix'
        ? 'sunbird'
        : activeType === 'legacy'
            ? 'betterdiscord'
            : null;

    return {
        phoenixPreviewEnabled: true,
        activeType,
        supportedLoader,
        flavor,
        detectionSource,
        hasLegacyInstalled: !!dist.hasLegacyInstalled,
        hasPhoenixInstalled: !!dist.hasPhoenixInstalled,
        runningProcess: !!procInfo.running,
        sunbird: {
            installed: sunbirdInfo.installed,
            path: sunbirdInfo.path,
            exePath: sunbirdInfo.exePath,
            version: sunbirdInfo.version,
            running: sunbirdInfo.running,
            bridgeActive: !!httpBridgeServer && !!activeWsPort,
            bridgePort: activeWsPort || CONSTANTS.WS_PORT,
            bridgeConnected: isSunbirdBridgeConnected(),
            connectedPlugins: getActiveSunbirdPlugins(),
            availablePlugins: getAvailableSunbirdPluginFiles(),
            pluginVersion: sunbirdClientInfo?.version || null,
            lastHeartbeat: lastSunbirdHeartbeat || null,
            pilotPluginPath: getSunbirdPilotPluginPath(),
            pluginsDir: getSunbirdPluginsDir(),
            installedPlugins: getInstalledSunbirdPluginsStatus()
        },
        betterdiscord: {
            installed: bdInstalled,
            status: lastKnownBDStatus || 'unknown',
            smConnected
        },
        checkedAt: Date.now()
    };
}

const SUNBIRD_HEARTBEAT_TTL_MS = 35000;
const SUNBIRD_MAX_HTTP_BODY_BYTES = 64 * 1024;
const SUNBIRD_MAX_NOTES_LENGTH = 50000;
const SUNBIRD_MAX_TRANSLATE_LENGTH = 2000;
const SUNBIRD_PLUGIN_FILES = Object.freeze([
    'solari-manager.js',
    'smart-afk.js',
    'spotify-sync.js',
    'solari-message-tools.js',
    'solari-notes.js'
]);
const SUNBIRD_SPOTIFY_ACTIONS = new Set([
    'play',
    'pause',
    'toggle',
    'next',
    'previous',
    'prev',
    'shuffle',
    'repeat',
    'seek',
    'volume',
    'like',
    'unlike',
    'play_uri',
    'transfer',
    'smart_play',
    'open_app'
]);
const SUNBIRD_REPEAT_STATES = new Set(['off', 'context', 'track']);
const SUNBIRD_SPOTIFY_ID_RE = /^[A-Za-z0-9]{10,40}$/;
const SUNBIRD_DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SUNBIRD_TRACK_URI_RE = /^spotify:track:[A-Za-z0-9]{10,40}$/;
const SUNBIRD_CONTEXT_URI_RE = /^spotify:(playlist|album|artist):[A-Za-z0-9]{10,40}$/;
const sunbirdPluginsMap = new Map();
let httpBridgeServer = null;
let lastSunbirdHeartbeat = 0;
let sunbirdClientInfo = null;
let sunbirdPendingCommands = [];
let spotifyRefreshPromise = null;

function normalizeSunbirdPluginId(rawId, fallback = 'unknown') {
    const cleaned = String(rawId || fallback)
        .trim()
        .toLowerCase()
        .replace(/\.js$/i, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return cleaned || 'unknown';
}

function getActiveSunbirdPlugins() {
    const now = Date.now();
    const active = [];
    for (const [id, entry] of sunbirdPluginsMap.entries()) {
        if ((now - entry.lastHeartbeat) < SUNBIRD_HEARTBEAT_TTL_MS) {
            active.push({
                id: entry.id,
                plugin: entry.plugin,
                version: entry.version,
                platform: entry.platform,
                lastHeartbeat: entry.lastHeartbeat
            });
        } else {
            sunbirdPluginsMap.delete(id);
        }
    }
    if (active.length > 0) {
        const manager = active.find(p => p.id === 'solari-manager' || p.id === 'solarimanager');
        const newest = manager || active.reduce((a, b) => (a.lastHeartbeat >= b.lastHeartbeat ? a : b));
        lastSunbirdHeartbeat = newest.lastHeartbeat;
        sunbirdClientInfo = {
            plugin: newest.plugin,
            version: newest.version,
            platform: newest.platform,
            connectedAt: sunbirdPluginsMap.get(newest.id)?.connectedAt || newest.lastHeartbeat
        };
    } else {
        lastSunbirdHeartbeat = 0;
        sunbirdClientInfo = null;
    }
    return active;
}

function getSunbirdPluginsKey() {
    return getActiveSunbirdPlugins()
        .map(p => `${p.id}:${p.version}`)
        .sort()
        .join(',');
}

function isSunbirdBridgeConnected() {
    return getActiveSunbirdPlugins().length > 0;
}

function getSunbirdPluginFilePath(fileName) {
    if (typeof fileName !== 'string' || !SUNBIRD_PLUGIN_FILES.includes(fileName)) {
        return null;
    }
    const candidates = [
        path.join(__dirname, '..', '..', 'plugins', 'sunbird', fileName),
        path.join(process.resourcesPath || '', 'plugins', 'sunbird', fileName)
    ];
    for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate)) return candidate;
    }
    return candidates[0];
}

function getAvailableSunbirdPluginFiles() {
    const available = [];
    for (const fileName of SUNBIRD_PLUGIN_FILES) {
        const fullPath = getSunbirdPluginFilePath(fileName);
        if (fullPath && fs.existsSync(fullPath)) available.push(fileName);
    }
    return available;
}

function getSunbirdPilotPluginPath() {
    return getSunbirdPluginFilePath('solari-manager.js');
}

function hasSunbirdRuntimeMarker(sunbirdHome) {
    if (!sunbirdHome || !fs.existsSync(sunbirdHome)) return false;
    const markers = ['plugins.json', 'locators.json', 'launcher.conf', 'ready-notice.shown'];
    return markers.some(marker => fs.existsSync(path.join(sunbirdHome, marker)));
}

function getSunbirdPluginsDir() {
    if (process.platform !== 'win32') return null;
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;

    const candidates = [];
    const seen = new Set();
    const pushCandidate = (dir) => {
        if (!dir) return;
        const normalized = path.normalize(dir);
        const key = normalized.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        candidates.push(normalized);
    };

    // 1. Authoritative target written by sunbird.exe (%LOCALAPPDATA%\Sunbird\discord.txt)
    //    - Isolated DiscordPhoenix install writes "...\DiscordPhoenix\app" -> home is "...\DiscordPhoenix\sunbird"
    //    - Standard Discord install writes "...\Discord" -> home is "...\Discord\phoenix\sunbird"
    const discordTxt = path.join(localAppData, 'Sunbird', 'discord.txt');
    if (fs.existsSync(discordTxt)) {
        try {
            const targetRoot = fs.readFileSync(discordTxt, 'utf8').trim().split(/[\r\n]+/)[0].trim();
            if (targetRoot && path.isAbsolute(targetRoot) && fs.existsSync(targetRoot)) {
                const isAppSubdir = path.basename(targetRoot).toLowerCase() === 'app';
                const parentRoot = isAppSubdir ? path.dirname(targetRoot) : targetRoot;
                if (isAppSubdir) {
                    pushCandidate(path.join(parentRoot, 'sunbird'));
                    pushCandidate(path.join(targetRoot, 'sunbird'));
                    pushCandidate(path.join(parentRoot, 'phoenix', 'sunbird'));
                } else {
                    pushCandidate(path.join(targetRoot, 'sunbird'));
                    pushCandidate(path.join(targetRoot, 'phoenix', 'sunbird'));
                }
            }
        } catch {
            // Fall through to standard Phoenix directories
        }
    }

    // 2. Fallback to known Phoenix installations on disk
    const phoenixRoot = path.join(localAppData, 'DiscordPhoenix');
    const discordRoot = path.join(localAppData, 'Discord');
    pushCandidate(path.join(phoenixRoot, 'sunbird'));
    pushCandidate(path.join(discordRoot, 'phoenix', 'sunbird'));
    pushCandidate(path.join(phoenixRoot, 'phoenix', 'sunbird'));
    pushCandidate(path.join(discordRoot, 'sunbird'));

    // First pass: prefer the genuine runtime home containing Sunbird marker files
    for (const sunbirdHome of candidates) {
        if (hasSunbirdRuntimeMarker(sunbirdHome)) {
            return path.join(sunbirdHome, 'plugins');
        }
    }

    // Second pass: before first run (no markers yet), use an existing Sunbird/Phoenix root
    if (fs.existsSync(phoenixRoot)) {
        return path.join(phoenixRoot, 'sunbird', 'plugins');
    }
    if (fs.existsSync(path.join(discordRoot, 'phoenix'))) {
        return path.join(discordRoot, 'phoenix', 'sunbird', 'plugins');
    }
    return candidates.length > 0 ? path.join(candidates[0], 'plugins') : null;
}

function readFileSha256Safe(filePath) {
    try {
        if (!filePath || !fs.existsSync(filePath)) return null;
        const hash = crypto.createHash('sha256');
        hash.update(fs.readFileSync(filePath));
        return hash.digest('hex');
    } catch {
        return null;
    }
}

function extractSunbirdPluginVersion(filePath) {
    try {
        if (!filePath || !fs.existsSync(filePath)) return null;
        const head = fs.readFileSync(filePath, 'utf8').slice(0, 2048);
        const match = head.match(/^\/\/\s*@version\s+([^\r\n]+)/m);
        return match ? match[1].trim() : null;
    } catch {
        return null;
    }
}

function isPluginDisabledInSunbird(pluginsDir, fileName) {
    if (!pluginsDir || !fileName) return false;
    try {
        const stem = path.basename(fileName, '.js');
        const choicesPath = path.join(path.dirname(pluginsDir), 'plugins.json');
        if (!fs.existsSync(choicesPath)) return false;
        const parsed = JSON.parse(fs.readFileSync(choicesPath, 'utf8'));
        return Array.isArray(parsed?.disabled) && parsed.disabled.includes(stem);
    } catch {
        return false;
    }
}

function getInstalledSunbirdPluginsStatus() {
    const pluginsDir = getSunbirdPluginsDir();
    const status = {};
    for (const fileName of SUNBIRD_PLUGIN_FILES) {
        const sourcePath = getSunbirdPluginFilePath(fileName);
        const sourceExists = !!(sourcePath && fs.existsSync(sourcePath));
        const targetPath = pluginsDir ? path.join(pluginsDir, fileName) : null;
        const installed = !!(targetPath && fs.existsSync(targetPath));
        let upToDate = false;
        let installedVersion = null;
        const sourceVersion = sourceExists ? extractSunbirdPluginVersion(sourcePath) : null;
        let disabledInSunbird = false;

        if (installed) {
            installedVersion = extractSunbirdPluginVersion(targetPath);
            disabledInSunbird = isPluginDisabledInSunbird(pluginsDir, fileName);
            if (sourceExists) {
                const srcHash = readFileSha256Safe(sourcePath);
                const dstHash = readFileSha256Safe(targetPath);
                upToDate = !!(srcHash && dstHash && srcHash === dstHash);
            }
        }

        status[fileName] = {
            installed,
            upToDate,
            installedVersion,
            sourceVersion,
            disabledInSunbird,
            targetPath: installed ? targetPath : null
        };
    }
    return status;
}

function getNotesFilePath() {
    return path.join(app.getPath('userData'), 'solari_notes.json');
}

function readNotesFileSafe() {
    const notesPath = getNotesFilePath();
    if (!fs.existsSync(notesPath)) {
        return { content: '', lastUpdated: null };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(notesPath, 'utf8'));
        return {
            content: typeof parsed?.content === 'string' ? parsed.content : '',
            lastUpdated: typeof parsed?.lastUpdated === 'string' ? parsed.lastUpdated : null
        };
    } catch {
        return { content: '', lastUpdated: null };
    }
}

function writeNotesFileSafe(content) {
    const notesPath = getNotesFilePath();
    const safeContent = String(content || '').slice(0, SUNBIRD_MAX_NOTES_LENGTH);
    const lastUpdated = new Date().toISOString();
    fs.writeFileSync(notesPath, JSON.stringify({ content: safeContent, lastUpdated }), 'utf8');
    return { content: safeContent, lastUpdated };
}

function netRequestJson(url, options = {}) {
    return new Promise((resolve, reject) => {
        const sanitizedHeaders = {};
        if (options.headers && typeof options.headers === 'object') {
            for (const [k, v] of Object.entries(options.headers)) {
                if (k.toLowerCase() === 'content-length') continue;
                sanitizedHeaders[k] = v;
            }
        }
        const req = net.request({
            url,
            method: options.method || 'GET',
            redirect: 'follow',
            headers: sanitizedHeaders
        });
        const timeoutMs = Number(options.timeoutMs) || 8000;
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { req.abort(); } catch { /* ignore */ }
            reject(new Error('Upstream request timeout'));
        }, timeoutMs);

        const done = (fn, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(val);
        };

        req.on('response', (res) => {
            const chunks = [];
            let total = 0;
            const maxBytes = Number(options.maxBytes) || (1024 * 1024);
            res.on('data', (chunk) => {
                total += chunk.length;
                if (total > maxBytes) {
                    try { req.abort(); } catch { /* ignore */ }
                    done(reject, new Error('Upstream response too large'));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                const rawText = Buffer.concat(chunks).toString('utf8');
                if (res.statusCode === 204 || !rawText.trim()) {
                    return done(resolve, { status: res.statusCode, data: null });
                }
                try {
                    done(resolve, { status: res.statusCode, data: JSON.parse(rawText) });
                } catch {
                    done(resolve, { status: res.statusCode, data: null, raw: rawText });
                }
            });
        });
        req.on('error', (err) => done(reject, err));
        if (options.body) req.write(options.body);
        req.end();
    });
}

async function refreshSpotifyAccessTokenIfNeeded(force = false) {
    const now = Date.now();
    if (!force && spotifyTokens.accessToken && (Number(spotifyTokens.tokenExpiry) || 0) > (now + 30000)) {
        return spotifyTokens.accessToken;
    }
    const activeClientId = spotifyClientId || clientId;
    if (!spotifyTokens.refreshToken || !activeClientId) {
        return spotifyTokens.accessToken || null;
    }
    if (spotifyRefreshPromise) {
        return spotifyRefreshPromise;
    }
    spotifyRefreshPromise = (async () => {
        try {
            const form = new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: spotifyTokens.refreshToken,
                client_id: activeClientId
            }).toString();
            const res = await netRequestJson('https://accounts.spotify.com/api/token', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: form,
                timeoutMs: 8000
            });
            if (res.status === 200 && res.data && typeof res.data.access_token === 'string') {
                spotifyTokens.accessToken = res.data.access_token;
                if (typeof res.data.refresh_token === 'string' && res.data.refresh_token) {
                    spotifyTokens.refreshToken = res.data.refresh_token;
                }
                const expiresIn = Number(res.data.expires_in) || 3600;
                spotifyTokens.tokenExpiry = Date.now() + expiresIn * 1000;
                saveData();
                return spotifyTokens.accessToken;
            }
            console.warn(`[Solari HTTP Bridge] Spotify token refresh failed with HTTP ${res.status}`);
            return null;
        } catch (err) {
            console.warn('[Solari HTTP Bridge] Spotify token refresh error:', err?.message || err);
            return null;
        } finally {
            spotifyRefreshPromise = null;
        }
    })();
    return spotifyRefreshPromise;
}

async function spotifyApiRequest(endpointPath, method = 'GET', body = null) {
    let token = await refreshSpotifyAccessTokenIfNeeded(false);
    if (!token) {
        return { status: 401, data: null, error: 'Spotify not authenticated in Solari App' };
    }
    const buildHeaders = (accessToken) => {
        const headers = { Authorization: `Bearer ${accessToken}` };
        if (body !== null && body !== undefined) {
            headers['Content-Type'] = 'application/json';
        }
        return headers;
    };
    const payload = (body !== null && body !== undefined)
        ? (typeof body === 'string' ? body : JSON.stringify(body))
        : undefined;

    let res = await netRequestJson(`https://api.spotify.com/v1${endpointPath}`, {
        method,
        headers: buildHeaders(token),
        body: payload,
        timeoutMs: 8000
    });
    if (res.status === 401 && spotifyTokens.refreshToken) {
        token = await refreshSpotifyAccessTokenIfNeeded(true);
        if (token) {
            res = await netRequestJson(`https://api.spotify.com/v1${endpointPath}`, {
                method,
                headers: buildHeaders(token),
                body: payload,
                timeoutMs: 8000
            });
        }
    }
    return res;
}

function normalizeSpotifyTrack(item) {
    if (!item || typeof item !== 'object') return null;
    const artistsArr = Array.isArray(item.artists) ? item.artists : [];
    const artist = artistsArr.map(a => a && a.name).filter(Boolean).join(', ');
    const artistIds = artistsArr.map(a => a && a.id).filter(Boolean);
    const images = Array.isArray(item.album?.images) ? item.album.images : [];
    const albumArt = images[0]?.url || null;
    const id = item.id || null;
    return {
        id,
        uri: item.uri || (id ? `spotify:track:${id}` : null),
        name: item.name || '',
        artist,
        artistIds,
        artistUrl: artistsArr[0]?.external_urls?.spotify || null,
        album: item.album?.name || '',
        albumId: item.album?.id || null,
        albumUrl: item.album?.external_urls?.spotify || null,
        albumArt,
        durationMs: Number(item.duration_ms) || 0,
        url: item.external_urls?.spotify || null
    };
}

function resolveSpotifyComputerDevice(devices, preferCurrentComputer = true, preferredDeviceId = null) {
    if (!Array.isArray(devices) || devices.length === 0) return null;
    const hostname = require('os').hostname() || '';
    const clean = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const cleanLocal = clean(hostname);

    if (preferCurrentComputer) {
        if (cleanLocal) {
            const nameMatch = devices.find(d =>
                String(d.type || '').toLowerCase() === 'computer' &&
                (clean(d.name).includes(cleanLocal) || cleanLocal.includes(clean(d.name)))
            );
            if (nameMatch) return nameMatch;
        }
        const anyComputer = devices.find(d => String(d.type || '').toLowerCase() === 'computer');
        if (anyComputer) return anyComputer;
    }

    if (preferredDeviceId) {
        const pref = devices.find(d => d.id === preferredDeviceId);
        if (pref) return pref;
    }

    const active = devices.find(d => d.is_active);
    if (active) return active;

    return devices[0];
}

function readHttpJsonBody(req, maxBytes = SUNBIRD_MAX_HTTP_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error('Request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch {
                reject(new Error('Invalid JSON body'));
            }
        });
        req.on('error', reject);
    });
}

function sendJson(res, statusCode, payload) {
    if (res.headersSent) return;
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store'
    });
    res.end(body);
}

function isAllowedLocalOrigin(originHeader) {
    if (!originHeader) return true; // QuickJS / native fetch sends no browser Origin header
    const lower = String(originHeader).toLowerCase();
    return lower === 'null' || lower.startsWith('http://127.0.0.1') || lower.startsWith('http://localhost');
}

function focusMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        return true;
    } catch {
        return false;
    }
}

function upsertSunbirdPlugin(body) {
    const pluginName = typeof body.plugin === 'string' && body.plugin.trim()
        ? body.plugin.trim().slice(0, 64)
        : 'SolariManager';
    const pluginId = normalizeSunbirdPluginId(body.pluginId || pluginName, 'solari-manager');
    const prev = sunbirdPluginsMap.get(pluginId);
    const entry = {
        id: pluginId,
        plugin: pluginName,
        version: typeof body.version === 'string' ? body.version.slice(0, 32) : (prev?.version || 'unknown'),
        platform: typeof body.platform === 'string' ? body.platform.slice(0, 32) : (prev?.platform || 'windows'),
        userId: typeof body.userId === 'string' ? body.userId.slice(0, 32) : (prev?.userId || null),
        connectedAt: prev?.connectedAt || Date.now(),
        lastHeartbeat: Date.now()
    };
    sunbirdPluginsMap.set(pluginId, entry);
    return entry;
}

async function handleSolariBridgeHttp(req, res) {
    if (!isPhoenixPreviewEnabled()) {
        res.writeHead(404);
        res.end();
        return;
    }
    try {
        if (!isAllowedLocalOrigin(req.headers.origin)) {
            return sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        }

        const parsedUrl = new URL(req.url || '/', `http://${CONSTANTS.WS_HOST}:${activeWsPort || CONSTANTS.WS_PORT}`);
        const pathname = parsedUrl.pathname;

        if (req.method === 'GET' && pathname === '/api/sunbird/health') {
            const connectedPlugins = getActiveSunbirdPlugins();
            return sendJson(res, 200, {
                ok: true,
                app: 'Solari',
                version: CONSTANTS.APP_VERSION,
                port: activeWsPort,
                bridge: 'http',
                language: appSettings.language || 'en',
                sunbirdConnected: connectedPlugins.length > 0,
                sunbirdClient: sunbirdClientInfo,
                connectedPlugins
            });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/handshake') {
            const body = await readHttpJsonBody(req);
            const prevKey = getSunbirdPluginsKey();
            const entry = upsertSunbirdPlugin(body);
            const activePlugins = getActiveSunbirdPlugins();
            console.log(`[Solari HTTP Bridge] Sunbird handshake: ${entry.plugin} (${entry.id}) v${entry.version} (${entry.platform})`);
            if (prevKey !== getSunbirdPluginsKey()) {
                try {
                    const env = await detectLoaderEnvironment(false);
                    broadcastLoaderEnvironment(env, true);
                } catch { /* ignore */ }
            }
            return sendJson(res, 200, {
                ok: true,
                app: 'Solari',
                appVersion: CONSTANTS.APP_VERSION,
                language: appSettings.language || 'en',
                port: activeWsPort,
                pollIntervalMs: 10000,
                connectedPlugins: activePlugins
            });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/heartbeat') {
            const body = await readHttpJsonBody(req);
            const prevKey = getSunbirdPluginsKey();
            upsertSunbirdPlugin(body);
            const activePlugins = getActiveSunbirdPlugins();
            const commands = sunbirdPendingCommands.splice(0, sunbirdPendingCommands.length);
            if (prevKey !== getSunbirdPluginsKey()) {
                try {
                    const env = await detectLoaderEnvironment(false);
                    broadcastLoaderEnvironment(env, true);
                } catch { /* ignore */ }
            }
            return sendJson(res, 200, {
                ok: true,
                appVersion: CONSTANTS.APP_VERSION,
                language: appSettings.language || 'en',
                commands,
                connectedPlugins: activePlugins
            });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/commands') {
            const commands = sunbirdPendingCommands.splice(0, sunbirdPendingCommands.length);
            return sendJson(res, 200, { ok: true, commands });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/disconnect') {
            const body = await readHttpJsonBody(req);
            const hasTarget = typeof body.pluginId === 'string' || typeof body.plugin === 'string';
            if (hasTarget) {
                const targetId = normalizeSunbirdPluginId(body.pluginId || body.plugin, '');
                if (targetId && targetId !== 'unknown') {
                    sunbirdPluginsMap.delete(targetId);
                    console.log(`[Solari HTTP Bridge] Sunbird plugin disconnected: ${targetId}`);
                }
            } else {
                sunbirdPluginsMap.clear();
                console.log('[Solari HTTP Bridge] Sunbird disconnected cleanly');
            }
            getActiveSunbirdPlugins(); // refreshes lastSunbirdHeartbeat & sunbirdClientInfo
            try {
                const env = await detectLoaderEnvironment(false);
                broadcastLoaderEnvironment(env, true);
            } catch { /* ignore */ }
            return sendJson(res, 200, { ok: true, connectedPlugins: getActiveSunbirdPlugins() });
        }

        // ===== AFK ENDPOINTS =====
        if (req.method === 'GET' && pathname === '/api/sunbird/afk/state') {
            const idleSeconds = Number(powerMonitor.getSystemIdleTime()) || 0;
            const idleMinutes = Number((idleSeconds / 60).toFixed(2));
            const timeoutMinutes = Number(systemAFKSettings.timeoutMinutes) || 5;
            const presetBlocked = !!(
                currentDetectedPresetName &&
                Array.isArray(systemAFKSettings.afkDisabledPresets) &&
                systemAFKSettings.afkDisabledPresets.includes(currentDetectedPresetName)
            );
            const enabled = !!systemAFKSettings.enabled;
            const isIdle = !presetBlocked && enabled && idleMinutes >= timeoutMinutes;
            return sendJson(res, 200, {
                ok: true,
                enabled,
                timeoutMinutes,
                idleSeconds,
                idleMinutes,
                isIdle,
                presetBlocked,
                activePreset: currentDetectedPresetName || null,
                tiers: Array.isArray(systemAFKSettings.afkTiers) ? systemAFKSettings.afkTiers : []
            });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/afk/event') {
            const body = await readHttpJsonBody(req);
            const evt = typeof body.event === 'string' ? body.event.slice(0, 64) : 'update';
            const status = typeof body.status === 'string' ? body.status.slice(0, 32) : null;
            const message = typeof body.message === 'string' ? body.message.slice(0, 240) : '';
            console.log(`[Solari HTTP Bridge] AFK event: ${evt}${status ? ` (${status})` : ''}${message ? ` - ${message}` : ''}`);
            if (mainWindow && !mainWindow.isDestroyed() && (evt === 'afk_on' || evt === 'afk_off' || evt === 'rate_limit')) {
                try {
                    mainWindow.webContents.send('system-afk-update', {
                        isIdle: evt === 'afk_on',
                        idleSeconds: Number.isFinite(body.idleSeconds) ? body.idleSeconds : 0,
                        idleMinutes: Number.isFinite(body.idleMinutes) ? body.idleMinutes : 0,
                        source: 'sunbird'
                    });
                } catch { /* ignore */ }
            }
            return sendJson(res, 200, { ok: true });
        }

        // ===== SPOTIFY ENDPOINTS (token-free proxy) =====
        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/state') {
            const hasCreds = !!(spotifyTokens.accessToken || spotifyTokens.refreshToken);
            if (!hasCreds) {
                return sendJson(res, 200, { ok: true, connected: false, playing: false, isPlaying: false, track: null });
            }
            const hostname = require('os').hostname() || '';
            const apiRes = await spotifyApiRequest('/me/player', 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 200, { ok: true, connected: false, playing: false, isPlaying: false, track: null });
            }
            if (apiRes.status === 204 || !apiRes.data || !apiRes.data.item) {
                return sendJson(res, 200, {
                    ok: true,
                    connected: true,
                    hostname,
                    playing: false,
                    isPlaying: false,
                    shuffle: !!apiRes.data?.shuffle_state,
                    repeat: apiRes.data?.repeat_state || 'off',
                    volume: Number.isFinite(apiRes.data?.device?.volume_percent) ? apiRes.data.device.volume_percent : null,
                    deviceId: apiRes.data?.device?.id || null,
                    deviceName: apiRes.data?.device?.name || null,
                    deviceType: apiRes.data?.device?.type || null,
                    contextUri: apiRes.data?.context?.uri || null,
                    progressMs: 0,
                    durationMs: 0,
                    track: null
                });
            }
            const item = apiRes.data.item;
            const normalized = normalizeSpotifyTrack(item);
            const isPlaying = !!apiRes.data.is_playing;
            const track = {
                id: normalized.id,
                uri: normalized.uri,
                name: normalized.name,
                artist: normalized.artist,
                artistIds: normalized.artistIds,
                artistUrl: normalized.artistUrl,
                album: normalized.album,
                albumId: normalized.albumId,
                albumUrl: normalized.albumUrl,
                albumArt: normalized.albumArt,
                url: normalized.url
            };
            if (mainWindow && !mainWindow.isDestroyed()) {
                try {
                    mainWindow.webContents.send('spotify-track-updated', { ...track, isPlaying });
                } catch { /* ignore */ }
            }
            return sendJson(res, 200, {
                ok: true,
                connected: true,
                hostname,
                playing: isPlaying,
                isPlaying,
                shuffle: !!apiRes.data.shuffle_state,
                repeat: apiRes.data.repeat_state || 'off',
                volume: Number.isFinite(apiRes.data.device?.volume_percent) ? apiRes.data.device.volume_percent : null,
                deviceId: apiRes.data.device?.id || null,
                deviceName: apiRes.data.device?.name || null,
                deviceType: apiRes.data.device?.type || null,
                contextUri: apiRes.data.context?.uri || null,
                progressMs: Number(apiRes.data.progress_ms) || 0,
                durationMs: Number(item.duration_ms) || 0,
                track
            });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/liked') {
            const trackId = String(parsedUrl.searchParams.get('id') || '').trim();
            if (!SUNBIRD_SPOTIFY_ID_RE.test(trackId)) {
                return sendJson(res, 400, { ok: false, error: 'Invalid track id' });
            }
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            const apiRes = await spotifyApiRequest(`/me/tracks/contains?ids=${encodeURIComponent(trackId)}`, 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            if (apiRes.status >= 200 && apiRes.status < 300) {
                return sendJson(res, 200, {
                    ok: true,
                    id: trackId,
                    liked: Array.isArray(apiRes.data) && apiRes.data[0] === true
                });
            }
            return sendJson(res, 502, { ok: false, error: `Spotify API HTTP ${apiRes.status}` });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/devices') {
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            const apiRes = await spotifyApiRequest('/me/player/devices', 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            if (apiRes.status >= 200 && apiRes.status < 300) {
                const rawDevices = Array.isArray(apiRes.data?.devices) ? apiRes.data.devices : [];
                return sendJson(res, 200, {
                    ok: true,
                    hostname: require('os').hostname() || '',
                    devices: rawDevices.map(d => ({
                        id: d.id || null,
                        name: d.name || 'Device',
                        type: d.type || 'Unknown',
                        isActive: !!d.is_active,
                        isRestricted: !!d.is_restricted,
                        volume: Number.isFinite(d.volume_percent) ? d.volume_percent : null
                    }))
                });
            }
            return sendJson(res, 502, { ok: false, error: `Spotify API HTTP ${apiRes.status}` });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/queue') {
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            const apiRes = await spotifyApiRequest('/me/player/queue', 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            if (apiRes.status >= 200 && apiRes.status < 300) {
                const currentlyPlaying = normalizeSpotifyTrack(apiRes.data?.currently_playing);
                const queueItems = Array.isArray(apiRes.data?.queue)
                    ? apiRes.data.queue.slice(0, 25).map(normalizeSpotifyTrack).filter(Boolean)
                    : [];
                return sendJson(res, 200, {
                    ok: true,
                    currentlyPlaying,
                    queue: queueItems
                });
            }
            return sendJson(res, 502, { ok: false, error: `Spotify API HTTP ${apiRes.status}` });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/playlists') {
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            const apiRes = await spotifyApiRequest('/me/playlists?limit=30', 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            if (apiRes.status >= 200 && apiRes.status < 300) {
                const rawItems = Array.isArray(apiRes.data?.items) ? apiRes.data.items : [];
                return sendJson(res, 200, {
                    ok: true,
                    playlists: rawItems.filter(Boolean).map(p => ({
                        id: p.id || null,
                        name: p.name || 'Playlist',
                        uri: p.uri || null,
                        tracksTotal: Number(p.tracks?.total) || 0,
                        owner: p.owner?.display_name || p.owner?.id || '',
                        image: Array.isArray(p.images) && p.images[0]?.url ? p.images[0].url : null,
                        url: p.external_urls?.spotify || null
                    }))
                });
            }
            return sendJson(res, 502, { ok: false, error: `Spotify API HTTP ${apiRes.status}` });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/recent') {
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            const apiRes = await spotifyApiRequest('/me/player/recently-played?limit=5', 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            if (apiRes.status >= 200 && apiRes.status < 300) {
                const rawItems = Array.isArray(apiRes.data?.items) ? apiRes.data.items : [];
                return sendJson(res, 200, {
                    ok: true,
                    items: rawItems
                        .map(entry => {
                            const t = normalizeSpotifyTrack(entry?.track);
                            if (!t) return null;
                            return { ...t, playedAt: entry?.played_at || null };
                        })
                        .filter(Boolean)
                });
            }
            return sendJson(res, 502, { ok: false, error: `Spotify API HTTP ${apiRes.status}` });
        }

        if (req.method === 'GET' && pathname === '/api/sunbird/spotify/profile') {
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            const apiRes = await spotifyApiRequest('/me', 'GET');
            if (apiRes.status === 401) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            if (apiRes.status >= 200 && apiRes.status < 300 && apiRes.data) {
                return sendJson(res, 200, {
                    ok: true,
                    displayName: apiRes.data.display_name || '',
                    product: apiRes.data.product || '',
                    id: apiRes.data.id || ''
                });
            }
            return sendJson(res, 502, { ok: false, error: `Spotify API HTTP ${apiRes.status}` });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/spotify/control') {
            const body = await readHttpJsonBody(req);
            const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
            if (!SUNBIRD_SPOTIFY_ACTIONS.has(action)) {
                return sendJson(res, 400, { ok: false, error: 'Invalid Spotify action' });
            }
            if (action === 'open_app') {
                focusMainWindow();
                return sendJson(res, 200, { ok: true, action });
            }
            if (!(spotifyTokens.accessToken || spotifyTokens.refreshToken)) {
                return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
            }
            let apiRes;
            if (action === 'play') {
                apiRes = await spotifyApiRequest('/me/player/play', 'PUT');
            } else if (action === 'pause') {
                apiRes = await spotifyApiRequest('/me/player/pause', 'PUT');
            } else if (action === 'next') {
                apiRes = await spotifyApiRequest('/me/player/next', 'POST');
            } else if (action === 'previous' || action === 'prev') {
                apiRes = await spotifyApiRequest('/me/player/previous', 'POST');
            } else if (action === 'toggle') {
                const current = await spotifyApiRequest('/me/player', 'GET');
                const currentlyPlaying = !!current.data?.is_playing;
                apiRes = await spotifyApiRequest(currentlyPlaying ? '/me/player/pause' : '/me/player/play', 'PUT');
            } else if (action === 'shuffle') {
                const state = Boolean(body.state);
                apiRes = await spotifyApiRequest(`/me/player/shuffle?state=${state ? 'true' : 'false'}`, 'PUT');
            } else if (action === 'repeat') {
                const repeatState = typeof body.state === 'string' && SUNBIRD_REPEAT_STATES.has(body.state) ? body.state : 'off';
                apiRes = await spotifyApiRequest(`/me/player/repeat?state=${repeatState}`, 'PUT');
            } else if (action === 'seek') {
                const rawPos = Number(body.positionMs);
                if (!Number.isFinite(rawPos) || rawPos < 0) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid positionMs' });
                }
                const pos = Math.max(0, Math.floor(rawPos));
                apiRes = await spotifyApiRequest(`/me/player/seek?position_ms=${pos}`, 'PUT');
            } else if (action === 'volume') {
                const rawVol = Number(body.volumePercent);
                if (!Number.isFinite(rawVol) || rawVol < 0 || rawVol > 100) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid volumePercent (0-100)' });
                }
                const vol = Math.floor(rawVol);
                apiRes = await spotifyApiRequest(`/me/player/volume?volume_percent=${vol}`, 'PUT');
            } else if (action === 'like') {
                const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : '';
                if (!SUNBIRD_SPOTIFY_ID_RE.test(trackId)) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid trackId' });
                }
                apiRes = await spotifyApiRequest(`/me/tracks?ids=${encodeURIComponent(trackId)}`, 'PUT');
            } else if (action === 'unlike') {
                const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : '';
                if (!SUNBIRD_SPOTIFY_ID_RE.test(trackId)) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid trackId' });
                }
                apiRes = await spotifyApiRequest(`/me/tracks?ids=${encodeURIComponent(trackId)}`, 'DELETE');
            } else if (action === 'play_uri') {
                const uri = typeof body.uri === 'string' ? body.uri.trim() : '';
                const contextUri = typeof body.contextUri === 'string' ? body.contextUri.trim() : '';
                const hasTrackUri = SUNBIRD_TRACK_URI_RE.test(uri);
                const hasContextUri = SUNBIRD_CONTEXT_URI_RE.test(contextUri);
                if (!hasTrackUri && !hasContextUri) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid uri or contextUri' });
                }
                const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
                if (deviceId && !SUNBIRD_DEVICE_ID_RE.test(deviceId)) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid deviceId' });
                }
                const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
                const payload = hasTrackUri ? { uris: [uri] } : { context_uri: contextUri };
                apiRes = await spotifyApiRequest(`/me/player/play${query}`, 'PUT', payload);
            } else if (action === 'transfer') {
                const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
                if (!SUNBIRD_DEVICE_ID_RE.test(deviceId)) {
                    return sendJson(res, 400, { ok: false, error: 'Invalid deviceId' });
                }
                const play = body.play !== false;
                apiRes = await spotifyApiRequest('/me/player', 'PUT', { device_ids: [deviceId], play });
            } else if (action === 'smart_play') {
                const devRes = await spotifyApiRequest('/me/player/devices', 'GET');
                if (devRes.status === 401) {
                    return sendJson(res, 401, { ok: false, error: 'Spotify not authenticated in Solari App' });
                }
                const devices = Array.isArray(devRes.data?.devices) ? devRes.data.devices : [];
                if (devices.length === 0) {
                    return sendJson(res, 200, { ok: false, code: 'no_devices', error: 'No Spotify Connect devices available' });
                }
                const preferredDeviceId = (typeof body.preferredDeviceId === 'string' && SUNBIRD_DEVICE_ID_RE.test(body.preferredDeviceId.trim()))
                    ? body.preferredDeviceId.trim()
                    : null;
                const target = resolveSpotifyComputerDevice(devices, body.preferCurrentComputer !== false, preferredDeviceId);
                if (!target || !target.id) {
                    return sendJson(res, 200, { ok: false, code: 'no_devices', error: 'No Spotify Connect devices available' });
                }
                apiRes = await spotifyApiRequest('/me/player', 'PUT', { device_ids: [target.id], play: true });
                const lastTrackUri = (typeof body.lastTrackUri === 'string' && SUNBIRD_TRACK_URI_RE.test(body.lastTrackUri.trim()))
                    ? body.lastTrackUri.trim()
                    : null;
                if (lastTrackUri) {
                    await new Promise(resolve => setTimeout(resolve, 650));
                    const checkRes = await spotifyApiRequest('/me/player', 'GET');
                    if (!checkRes.data || !checkRes.data.is_playing) {
                        await spotifyApiRequest(`/me/player/play?device_id=${encodeURIComponent(target.id)}`, 'PUT', { uris: [lastTrackUri] });
                    }
                }
                return sendJson(res, 200, {
                    ok: true,
                    action: 'smart_play',
                    device: {
                        id: target.id,
                        name: target.name || 'Device',
                        type: target.type || 'Unknown',
                        volume: Number.isFinite(target.volume_percent) ? target.volume_percent : null
                    }
                });
            }
            if (apiRes && (apiRes.status === 200 || apiRes.status === 202 || apiRes.status === 204)) {
                return sendJson(res, 200, { ok: true, action });
            }
            const status = apiRes?.status === 401 ? 401 : 502;
            return sendJson(res, status, { ok: false, error: apiRes?.error || `Spotify API HTTP ${apiRes?.status || 500}` });
        }

        // ===== NOTES ENDPOINTS (shared with BetterDiscord SolariNotes) =====
        if (req.method === 'GET' && pathname === '/api/sunbird/notes') {
            const notes = readNotesFileSafe();
            return sendJson(res, 200, { ok: true, content: notes.content, lastUpdated: notes.lastUpdated });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/notes') {
            const body = await readHttpJsonBody(req);
            const rawText = typeof body.text === 'string'
                ? body.text
                : (typeof body.content === 'string' ? body.content : null);
            if (rawText === null) {
                return sendJson(res, 400, { ok: false, error: 'Missing text/content string' });
            }
            if (rawText.length > SUNBIRD_MAX_NOTES_LENGTH) {
                return sendJson(res, 413, { ok: false, error: 'Notes content too large' });
            }
            const mode = body.mode === 'replace' ? 'replace' : (body.mode === 'append' ? 'append' : (typeof body.content === 'string' && typeof body.text !== 'string' ? 'replace' : 'append'));
            const existing = readNotesFileSafe().content;
            const nextContent = mode === 'replace'
                ? rawText
                : (existing ? `${existing.trimEnd()}\n${rawText}` : rawText);
            const saved = writeNotesFileSafe(nextContent);
            return sendJson(res, 200, { ok: true, length: saved.content.length, lastUpdated: saved.lastUpdated });
        }

        if (req.method === 'POST' && pathname === '/api/sunbird/notes/open') {
            focusMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
                try {
                    mainWindow.webContents.send('open-notes-panel');
                } catch { /* ignore */ }
            }
            return sendJson(res, 200, { ok: true });
        }

        // ===== TRANSLATE HELPER ENDPOINT =====
        if (req.method === 'POST' && pathname === '/api/sunbird/translate') {
            const body = await readHttpJsonBody(req);
            const text = typeof body.text === 'string' ? body.text.trim() : '';
            const targetLang = typeof body.targetLang === 'string' ? body.targetLang.trim() : 'pt';
            if (!text) {
                return sendJson(res, 400, { ok: false, error: 'Missing text' });
            }
            if (text.length > SUNBIRD_MAX_TRANSLATE_LENGTH) {
                return sendJson(res, 413, { ok: false, error: 'Text too long to translate' });
            }
            if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(targetLang)) {
                return sendJson(res, 400, { ok: false, error: 'Invalid targetLang' });
            }
            const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
            const trRes = await netRequestJson(url, { method: 'GET', timeoutMs: 8000 });
            if (trRes.status !== 200 || !Array.isArray(trRes.data) || !Array.isArray(trRes.data[0])) {
                return sendJson(res, 502, { ok: false, error: `Translation upstream HTTP ${trRes.status}` });
            }
            const translated = trRes.data[0].map(seg => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('');
            const sourceLang = typeof trRes.data[2] === 'string' ? trRes.data[2] : 'auto';
            return sendJson(res, 200, { ok: true, translated, sourceLang, targetLang });
        }

        return sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (e) {
        const msg = e && e.message ? e.message : 'Internal bridge error';
        const code = msg === 'Request body too large' ? 413 : msg === 'Invalid JSON body' ? 400 : 500;
        return sendJson(res, code, { ok: false, error: msg });
    }
}

function broadcastLoaderEnvironment(env, force = false) {
    if (!env) return;
    const connectedKey = Array.isArray(env.sunbird?.connectedPlugins)
        ? env.sunbird.connectedPlugins.map(p => `${p.id}:${p.version}`).sort().join(',')
        : '';
    const installedMap = env.sunbird?.installedPlugins || {};
    const installedKey = SUNBIRD_PLUGIN_FILES
        .map(f => {
            const st = installedMap[f];
            return st ? `${f}:${st.installed ? 1 : 0}:${st.upToDate ? 1 : 0}:${st.disabledInSunbird ? 1 : 0}` : `${f}:0:0:0`;
        })
        .join(',');
    const key = [
        env.activeType,
        env.supportedLoader,
        env.flavor || '',
        env.detectionSource,
        env.hasLegacyInstalled ? '1' : '0',
        env.hasPhoenixInstalled ? '1' : '0',
        env.runningProcess ? '1' : '0',
        env.sunbird?.installed ? '1' : '0',
        env.sunbird?.running ? '1' : '0',
        env.sunbird?.bridgeActive ? '1' : '0',
        env.sunbird?.bridgeConnected ? '1' : '0',
        connectedKey,
        installedKey,
        env.sunbird?.pluginsDir || '',
        env.sunbird?.bridgePort || '',
        env.betterdiscord?.smConnected ? '1' : '0'
    ].join('|');

    if (!force && cachedLoaderEnvKey === key) return;
    cachedLoaderEnvKey = key;

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('loader-environment-update', env);
    }
}

ipcMain.handle('loader:get-environment', async (event, forceRefresh = false) => {
    const env = await detectLoaderEnvironment(!!forceRefresh);
    broadcastLoaderEnvironment(env, true);
    return env;
});

const SUNBIRD_DEV_ONLY_ERROR = 'Sunbird/Phoenix preview is only available in development mode.';

ipcMain.handle('sunbird:get-status', async () => {
    if (!isPhoenixPreviewEnabled()) {
        return {
            installed: false,
            supported: false,
            activeType: 'legacy',
            phoenixPreviewEnabled: false
        };
    }
    const env = await detectLoaderEnvironment(false);
    return {
        ...env.sunbird,
        activeType: env.activeType,
        supported: env.supportedLoader === 'sunbird',
        phoenixPreviewEnabled: true
    };
});

ipcMain.handle('sunbird:open-folder', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const info = detectSunbirdInstallation();
        if (!info.installed || !info.path) {
            return { success: false, error: 'Sunbird folder not found.' };
        }
        const err = await shell.openPath(info.path);
        if (err) return { success: false, error: err };
        return { success: true, path: info.path };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:open-plugin-folder', async (event, fileName) => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const pluginPath = getSunbirdPluginFilePath(fileName);
        if (!pluginPath || !fs.existsSync(pluginPath)) {
            return { success: false, error: 'Plugin file not found.' };
        }
        shell.showItemInFolder(pluginPath);
        return { success: true, path: pluginPath };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:copy-plugin-path', async (event, fileName) => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const { clipboard } = require('electron');
        const pluginPath = getSunbirdPluginFilePath(fileName);
        if (!pluginPath || !fs.existsSync(pluginPath)) {
            return { success: false, error: 'Plugin file not found.' };
        }
        clipboard.writeText(pluginPath);
        return { success: true, path: pluginPath };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:install-plugin', async (event, fileName) => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        if (typeof fileName !== 'string' || !SUNBIRD_PLUGIN_FILES.includes(fileName)) {
            return { success: false, error: 'Invalid Sunbird plugin file.' };
        }
        const sourcePath = getSunbirdPluginFilePath(fileName);
        if (!sourcePath || !fs.existsSync(sourcePath)) {
            return { success: false, error: 'Source plugin file not found.' };
        }
        const pluginsDir = getSunbirdPluginsDir();
        if (!pluginsDir || path.basename(pluginsDir).toLowerCase() !== 'plugins') {
            return { success: false, error: 'Sunbird plugins folder not found. Install/launch Sunbird first.' };
        }

        fs.mkdirSync(pluginsDir, { recursive: true });
        const targetPath = path.join(pluginsDir, fileName);
        const tmpPath = path.join(pluginsDir, `.solari-${fileName}.pending`);
        const content = fs.readFileSync(sourcePath);
        fs.writeFileSync(tmpPath, content);
        fs.renameSync(tmpPath, targetPath);

        const env = await detectLoaderEnvironment(false);
        broadcastLoaderEnvironment(env, true);
        const disabledInSunbird = isPluginDisabledInSunbird(pluginsDir, fileName);
        return {
            success: true,
            fileName,
            targetPath,
            pluginsDir,
            disabledInSunbird,
            restartRequired: !!(env.runningProcess && env.activeType === 'phoenix'),
            env
        };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:uninstall-plugin', async (event, fileName) => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        if (typeof fileName !== 'string' || !SUNBIRD_PLUGIN_FILES.includes(fileName)) {
            return { success: false, error: 'Invalid Sunbird plugin file.' };
        }
        const pluginsDir = getSunbirdPluginsDir();
        if (!pluginsDir || path.basename(pluginsDir).toLowerCase() !== 'plugins') {
            return { success: false, error: 'Sunbird plugins folder not found.' };
        }
        const targetPath = path.join(pluginsDir, fileName);
        if (path.dirname(targetPath) !== pluginsDir) {
            return { success: false, error: 'Invalid destination path.' };
        }
        if (fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
        }
        const env = await detectLoaderEnvironment(false);
        broadcastLoaderEnvironment(env, true);
        return {
            success: true,
            fileName,
            targetPath,
            restartRequired: !!(env.runningProcess && env.activeType === 'phoenix'),
            env
        };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:open-sunbird-plugins-folder', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const pluginsDir = getSunbirdPluginsDir();
        if (!pluginsDir) {
            return { success: false, error: 'Sunbird plugins folder not found.' };
        }
        fs.mkdirSync(pluginsDir, { recursive: true });
        const err = await shell.openPath(pluginsDir);
        if (err) return { success: false, error: err };
        return { success: true, path: pluginsDir };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:open-pilot-folder', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const pluginPath = getSunbirdPilotPluginPath();
        if (!pluginPath || !fs.existsSync(pluginPath)) {
            return { success: false, error: 'Pilot plugin file not found.' };
        }
        shell.showItemInFolder(pluginPath);
        return { success: true, path: pluginPath };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:copy-pilot-path', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const { clipboard } = require('electron');
        const pluginPath = getSunbirdPilotPluginPath();
        if (!pluginPath || !fs.existsSync(pluginPath)) {
            return { success: false, error: 'Pilot plugin file not found.' };
        }
        clipboard.writeText(pluginPath);
        return { success: true, path: pluginPath };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

const SUNBIRD_RELEASE_API_URL = 'https://api.github.com/repos/sunbird-tools/sunbird/releases/latest';
const SUNBIRD_CACHE_MS = 15 * 60 * 1000;
const SUNBIRD_MAX_LAUNCHER_BYTES = 25 * 1024 * 1024; // 25 MB safety cap (real launcher is ~1 MB)
let cachedSunbirdRelease = null;
let cachedSunbirdReleaseAt = 0;

function getSunbirdAssetName() {
    return process.arch === 'arm64'
        ? 'sunbird-windows-aarch64.exe'
        : 'sunbird-windows-x86_64.exe';
}

async function fetchSunbirdLatestRelease(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedSunbirdRelease && (now - cachedSunbirdReleaseAt) < SUNBIRD_CACHE_MS) {
        return cachedSunbirdRelease;
    }

    const raw = await new Promise((resolve, reject) => {
        const req = net.request({
            url: SUNBIRD_RELEASE_API_URL,
            method: 'GET',
            redirect: 'follow',
            headers: {
                'User-Agent': CONSTANTS.APP_USER_AGENT || 'Solari-App',
                'Accept': 'application/vnd.github+json'
            }
        });
        req.on('response', (res) => {
            const chunks = [];
            let total = 0;
            res.on('data', (chunk) => {
                total += chunk.length;
                if (total > 2 * 1024 * 1024) {
                    req.abort();
                    reject(new Error('GitHub API response too large.'));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                if (res.statusCode !== 200) {
                    reject(new Error(`GitHub API HTTP ${res.statusCode}`));
                    return;
                }
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                } catch (e) {
                    reject(new Error(`Invalid GitHub API JSON: ${e.message}`));
                }
            });
        });
        req.on('error', reject);
        req.end();
    });

    const assetName = getSunbirdAssetName();
    const assets = Array.isArray(raw?.assets) ? raw.assets : [];
    const asset = assets.find(a => a && a.name === assetName);
    if (!asset || typeof asset.browser_download_url !== 'string' || !asset.browser_download_url.startsWith('https://')) {
        throw new Error(`Release asset not found for architecture: ${assetName}`);
    }

    let sha256 = null;
    if (typeof asset.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(asset.digest.trim())) {
        sha256 = asset.digest.trim().slice(7).toLowerCase();
    }

    const releaseInfo = {
        tagName: typeof raw.tag_name === 'string' ? raw.tag_name.trim() : null,
        version: typeof raw.tag_name === 'string' ? raw.tag_name.trim().replace(/^v/i, '') : null,
        publishedAt: raw.published_at || null,
        assetName,
        downloadUrl: asset.browser_download_url,
        size: Number.isFinite(asset.size) ? asset.size : null,
        sha256
    };

    cachedSunbirdRelease = releaseInfo;
    cachedSunbirdReleaseAt = now;
    return releaseInfo;
}

function downloadFileWithSha256(url, destPath, expectedSha256, maxBytes = SUNBIRD_MAX_LAUNCHER_BYTES) {
    return new Promise((resolve, reject) => {
        const tmpPath = `${destPath}.part`;
        const cleanupTmp = () => {
            try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        };

        const req = net.request({
            url,
            method: 'GET',
            redirect: 'follow',
            headers: {
                'User-Agent': CONSTANTS.APP_USER_AGENT || 'Solari-App'
            }
        });

        let settled = false;
        const fail = (err) => {
            if (settled) return;
            settled = true;
            cleanupTmp();
            reject(err);
        };

        req.on('response', (res) => {
            if (res.statusCode !== 200) {
                fail(new Error(`Download failed with HTTP ${res.statusCode}`));
                return;
            }

            const contentLengthHeader = res.headers && (res.headers['content-length'] || res.headers['Content-Length']);
            const declaredLength = contentLengthHeader ? Number(Array.isArray(contentLengthHeader) ? contentLengthHeader[0] : contentLengthHeader) : 0;
            if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
                req.abort();
                fail(new Error(`File exceeds max allowed size (${maxBytes} bytes).`));
                return;
            }

            const hash = crypto.createHash('sha256');
            const out = fs.createWriteStream(tmpPath);
            let received = 0;

            res.on('data', (chunk) => {
                if (settled) return;
                received += chunk.length;
                if (received > maxBytes) {
                    out.destroy();
                    req.abort();
                    fail(new Error(`Download exceeded max allowed size (${maxBytes} bytes).`));
                    return;
                }
                hash.update(chunk);
                if (!out.write(chunk)) {
                    res.pause();
                    out.once('drain', () => res.resume());
                }
            });

            res.on('error', (err) => {
                out.destroy();
                fail(err);
            });

            out.on('error', fail);

            res.on('end', () => {
                if (settled) return;
                out.end(() => {
                    try {
                        if (received === 0) {
                            fail(new Error('Downloaded file is empty.'));
                            return;
                        }
                        const actualSha256 = hash.digest('hex').toLowerCase();
                        if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
                            fail(new Error(`SHA-256 mismatch! Expected ${expectedSha256}, got ${actualSha256}`));
                            return;
                        }
                        fs.renameSync(tmpPath, destPath);
                        settled = true;
                        resolve({ path: destPath, bytes: received, sha256: actualSha256, verified: !!expectedSha256 });
                    } catch (err) {
                        fail(err);
                    }
                });
            });
        });

        req.on('error', fail);
        req.end();
    });
}

ipcMain.handle('sunbird:check-update', async (event, forceRefresh = false) => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const release = await fetchSunbirdLatestRelease(!!forceRefresh);
        const local = detectSunbirdInstallation();
        return {
            success: true,
            latestTag: release.tagName,
            latestVersion: release.version,
            assetName: release.assetName,
            size: release.size,
            hasDigest: !!release.sha256,
            localInstalled: local.installed,
            localVersion: local.version
        };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:install', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const env = await detectLoaderEnvironment(true);
        if (env.supportedLoader !== 'sunbird') {
            return { success: false, error: 'Sunbird can only be installed while Discord Phoenix is active.' };
        }

        const release = await fetchSunbirdLatestRelease(true);
        if (!release.sha256) {
            return { success: false, error: 'Official release is missing SHA-256 digest; refusing unverified install.' };
        }

        const stagingDir = path.join(require('os').tmpdir(), 'solari-sunbird-installer');
        if (!fs.existsSync(stagingDir)) {
            fs.mkdirSync(stagingDir, { recursive: true });
        }
        const stagingExe = path.join(stagingDir, release.assetName);

        const dlResult = await downloadFileWithSha256(release.downloadUrl, stagingExe, release.sha256);
        console.log(`[Sunbird] Downloaded ${release.assetName} (${dlResult.bytes} bytes, sha256 verified=${dlResult.verified})`);

        // Sunbird launcher self-installs into %LOCALAPPDATA%\Sunbird, creates shortcuts,
        // fetches/verifies the Phoenix DLL, and launches Discord Phoenix.
        const child = spawn(stagingExe, [], {
            cwd: stagingDir,
            detached: true,
            stdio: 'ignore',
            windowsHide: false
        });
        child.unref();

        // Schedule refreshed detection so the UI picks up %LOCALAPPDATA%\Sunbird
        setTimeout(async () => {
            try {
                cachedProcessInfoAt = 0;
                const updated = await detectLoaderEnvironment(true);
                broadcastLoaderEnvironment(updated, true);
            } catch {
                // Ignore transient refresh error
            }
        }, 3500);

        return {
            success: true,
            version: release.version,
            tagName: release.tagName,
            assetName: release.assetName,
            verified: dlResult.verified,
            bytes: dlResult.bytes
        };
    } catch (e) {
        console.error('[Sunbird] Install error:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:uninstall', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const env = await detectLoaderEnvironment(true);
        if (env.supportedLoader !== 'sunbird') {
            return { success: false, error: 'Sunbird uninstall is only available while Discord Phoenix is active.' };
        }
        const info = detectSunbirdInstallation();
        if (!info.installed || !info.exePath) {
            return { success: false, error: 'Sunbird installation not found.' };
        }

        // Stop Sunbird and Discord Phoenix so Windows releases the lock on phoenix.dll
        // (avoids "os error 5: Acesso negado" during --uninstall).
        await new Promise((resolve) => {
            exec(
                'taskkill /F /IM sunbird.exe /T >nul 2>&1 & taskkill /F /IM Discord.exe /T >nul 2>&1 & taskkill /F /IM DiscordCanary.exe /T >nul 2>&1 & taskkill /F /IM DiscordPTB.exe /T >nul 2>&1',
                () => setTimeout(resolve, 1500)
            );
        });

        // Copy sunbird.exe to %TEMP% before running --uninstall so it can delete
        // %LOCALAPPDATA%\Sunbird itself without hitting a Windows self-lock.
        // Do NOT set windowsHide: true — Sunbird displays a native MessageBoxW result dialog.
        const stagingDir = path.join(require('os').tmpdir(), 'solari-sunbird-installer');
        if (!fs.existsSync(stagingDir)) {
            fs.mkdirSync(stagingDir, { recursive: true });
        }
        const tempUninstaller = path.join(stagingDir, `sunbird-uninstall-${Date.now()}.exe`);
        fs.copyFileSync(info.exePath, tempUninstaller);

        const cleanupTempUninstaller = () => {
            try { if (fs.existsSync(tempUninstaller)) fs.unlinkSync(tempUninstaller); } catch { /* ignore */ }
        };

        const child = spawn(tempUninstaller, ['--uninstall'], {
            cwd: stagingDir,
            detached: false,
            stdio: 'ignore',
            windowsHide: false
        });

        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve();
            };
            child.once('exit', finish);
            child.once('error', finish);
            // Safety fallback in case the user leaves the native MessageBox open
            setTimeout(finish, 45000);
        });

        cleanupTempUninstaller();

        // Double-check cleanup strictly scoped to %LOCALAPPDATA%\Sunbird
        if (info.path && path.basename(info.path) === 'Sunbird' && fs.existsSync(info.path)) {
            try {
                fs.rmSync(info.path, { recursive: true, force: true });
            } catch {
                // Leave stillInstalled=true so UI informs the user cleanly
            }
        }

        cachedProcessInfoAt = 0;
        const updated = await detectLoaderEnvironment(true);
        broadcastLoaderEnvironment(updated, true);

        return {
            success: true,
            stillInstalled: updated.sunbird.installed
        };
    } catch (e) {
        console.error('[Sunbird] Uninstall error:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('sunbird:launch', async () => {
    if (!isPhoenixPreviewEnabled()) return { success: false, error: SUNBIRD_DEV_ONLY_ERROR };
    try {
        const env = await detectLoaderEnvironment(true);
        if (env.supportedLoader !== 'sunbird') {
            return { success: false, error: 'Sunbird is only available when Discord Phoenix is active.' };
        }
        if (!env.sunbird.installed || !env.sunbird.exePath) {
            return { success: false, error: 'Sunbird executable not found.' };
        }
        const child = spawn(env.sunbird.exePath, [], {
            cwd: path.dirname(env.sunbird.exePath),
            detached: true,
            stdio: 'ignore',
            windowsHide: false
        });
        child.unref();
        return { success: true };
    } catch (e) {
        return { success: false, error: e.message };
    }
});

// Reusable logic for BetterDiscord Check (v1.8.2 — with pending-update and Phoenix detection)

async function checkBDStatus() {
    if (isUninstalling) {
        return { status: 'uninstalling' };
    }
    const smConnected = (wss && wss.clients)
        ? Array.from(wss.clients).some(c => c.isSolariManager && c.readyState === 1)
        : false;
    try {
        const bdPath = path.join(app.getPath('appData'), 'BetterDiscord');
        const bdDataPath = path.join(bdPath, 'data');
        let bdAsarPath = path.join(bdDataPath, 'betterdiscord.asar');

        const prevNoAsar = process.noAsar;
        process.noAsar = true;

        // Robust check: try common variations if first one fails
        if (!fs.existsSync(bdAsarPath)) {
            const altPath = path.join(process.env.APPDATA || '', 'BetterDiscord', 'data', 'betterdiscord.asar');
            if (fs.existsSync(altPath)) bdAsarPath = altPath;
        }

        const asarExists = fs.existsSync(bdAsarPath);
        process.noAsar = prevNoAsar;

        const dist = detectDiscordDistribution();
        if (!smConnected && dist.isPhoenix) {
            bdIncompatibleCounter = 0;
            return {
                status: 'phoenix',
                discordFlavor: dist.flavor,
                bdVersion: asarExists ? getLocalBDVersion(bdAsarPath) : null
            };
        }

        let injectionFoundInLatest = false;
        let injectionFoundInOlder = false;
        let hasMultipleAppDirs = false;
        const localAppData = process.env.LOCALAPPDATA;

        if (localAppData) {
            const flavors = ['Discord', 'DiscordCanary', 'DiscordPTB'];
            for (const flavor of flavors) {
                const discordBase = path.join(localAppData, flavor);
                if (fs.existsSync(discordBase)) {
                    try {
                        const appDirs = fs.readdirSync(discordBase).filter(d => d.startsWith('app-')).sort().reverse();
                        if (appDirs.length > 0) hasMultipleAppDirs = hasMultipleAppDirs || appDirs.length > 1;

                        for (let i = 0; i < appDirs.length; i++) {
                            const modulesDir = path.join(discordBase, appDirs[i], 'modules');
                            if (!fs.existsSync(modulesDir)) continue;
                            const coreDirs = fs.readdirSync(modulesDir).filter(d => d.startsWith('discord_desktop_core'));
                            for (let cd of coreDirs) {
                                const indexJs = path.join(modulesDir, cd, 'discord_desktop_core', 'index.js');
                                if (fs.existsSync(indexJs)) {
                                    try {
                                        const content = fs.readFileSync(indexJs, 'utf8');
                                        if (content.toLowerCase().includes('betterdiscord')) {
                                            if (i === 0) injectionFoundInLatest = true;
                                            else injectionFoundInOlder = true;
                                        }
                                    } catch (readErr) {
                                        // If we can't read it but it exists, assume it might be injected if it's currently working
                                        if (smConnected) injectionFoundInLatest = true;
                                    }
                                }
                            }
                        }
                    } catch (e) { /* filesystem race */ }
                }
            }
        }

        const discordRunning = await isDiscordRunning();
        // smConnected is already resolved at top (Bug 14)

        // Heuristic: asar exists, BD is injected in an older app-* dir but NOT in the newest one,
        // AND there are multiple app-* dirs → Discord downloaded an update but hasn't applied it yet.
        // We must check this BEFORE the smConnected return, because if Discord is running
        // with the old version, smConnected will be true, hiding the pending update state.
        if (asarExists && !injectionFoundInLatest && injectionFoundInOlder && hasMultipleAppDirs) {
            return { status: 'pending_update', bdVersion: getLocalBDVersion(bdAsarPath) };
        }

        // If we have a live connection, BD is definitely working, regardless of file detection
        if (smConnected) {
            const localVersion = getLocalBDVersion(bdAsarPath);
            const remoteVersion = await fetchBDLatestVersion();
            return { status: 'ok', bdVersion: localVersion, latestVersion: remoteVersion };
        }

        if (asarExists && injectionFoundInLatest) {
            // Check for Incompatibility (Injected but not working while Discord is running)
            const smPluginPath = path.join(bdPath, 'plugins', 'SolariManager.plugin.js');
            const smFileExists = fs.existsSync(smPluginPath);
            const smIntendedActive = isSolariManagerEnabledInBD();

            if (discordRunning && smFileExists && smIntendedActive && !smConnected) {
                // v1.11.1: Skip incompatible detection during startup grace period
                // Prevents false positives when SolariManager WS hasn't connected yet
                if ((Date.now() - BD_STARTUP_TIME) < BD_STARTUP_GRACE_MS) {
                    return { status: 'ok', bdVersion: getLocalBDVersion(bdAsarPath) };
                }

                // Potential incompatibility found (Plugin exists and should be on, but no signal)
                bdIncompatibleCounter++;

                // Only trigger if it persists for at least 2 cycles (~6 seconds with default polling)
                if (bdIncompatibleCounter >= 2) {
                    const localVersion = getLocalBDVersion(bdAsarPath);
                    let latestVersion = null;
                    try {
                        latestVersion = await fetchBDLatestVersion();
                    } catch (e) { /* ignore network error here */ }

                    if (latestVersion && localVersion && semverGt(latestVersion, localVersion)) {
                        return { status: 'incompatible_update', bdVersion: localVersion, latestVersion };
                    }
                    return { status: 'incompatible', bdVersion: localVersion };
                }

                // Still in grace period, return 'ok' (presumptive)
                return { status: 'ok', bdVersion: getLocalBDVersion(bdAsarPath) };
            }

            // Reset counter if condition is not met
            bdIncompatibleCounter = 0;

            // Original logic for OK and Outdated
            const localVersion = getLocalBDVersion(bdAsarPath);
            let remoteVersion = null;
            try {
                remoteVersion = await fetchBDLatestVersion();
            } catch (err) {
                console.warn('[BD] Could not fetch remote version:', err.message);
            }

            if (remoteVersion && localVersion && semverGt(remoteVersion, localVersion)) {
                console.log(`[BD] Outdated: local=v${localVersion} remote=v${remoteVersion}`);
                return { status: 'outdated', bdVersion: localVersion, latestVersion: remoteVersion };
            }
            return { status: 'ok', bdVersion: localVersion, latestVersion: remoteVersion };
        }

        // The pending_update check has been moved above to take precedence over smConnected

        if (asarExists || injectionFoundInLatest || injectionFoundInOlder) return { status: 'broken' };
        return { status: 'not_installed' };
    } catch (e) {
        console.error('[BD] Error during status check:', e);
        // Fallback to what we know
        return { status: 'not_installed' };
    }
}

// Background poller for Auto-Repair (v1.8.2 — anti-loop, v1.10: constants centralized)
function startBDBackgroundPolling() {
    if (bdStatusPollInterval) clearInterval(bdStatusPollInterval);

    const interval = global.ecoMode ? CONSTANTS.BD_POLL_INTERVAL_ECO_MS : CONSTANTS.BD_POLL_INTERVAL_MS;

    bdStatusPollInterval = setInterval(async () => {
        if (isRepairing || isUninstalling) return;

        const result = await checkBDStatus();
        const { status, ...extra } = result;
        broadcastBDStatus(status, extra);

        if (isPhoenixPreviewEnabled()) {
            try {
                const loaderEnv = await detectLoaderEnvironment(false);
                broadcastLoaderEnvironment(loaderEnv);
            } catch {
                // Ignore transient loader detection errors
            }
        }

        // Update runtime status (including discordRunning) periodically
        if (mainWindow && !mainWindow.isDestroyed()) {
            const isManagerActive = !!solariManagerWsId;
            const discordRunning = isManagerActive ? true : await isDiscordRunning();
            mainWindow.webContents.send('bd-runtime-status', {
                active: isManagerActive,
                discordRunning: discordRunning
            });
        }

        // Skip repair for non-broken statuses or when auto-repair is off
        if (!appSettings.bdAutoRepair || (status !== 'broken')) {
            bdBrokenCount = 0;
            if (status === 'pending_update') {
                console.log('[BD] Discord update pending — auto-repair paused');
            }
            return;
        }

        // Cooldown check: don't repair if we recently completed one
        const now = Date.now();
        if (now < bdRepairCooldownUntil) {
            bdBrokenCount = 0;
            return;
        }

        // Circuit breaker: prune old entries and check
        bdRepairHistory = bdRepairHistory.filter(ts => (now - ts) < CONSTANTS.BD_REPAIR_WINDOW_MS);
        if (bdRepairHistory.length >= CONSTANTS.BD_MAX_REPAIRS_WINDOW) {
            console.warn(`[BD] Circuit breaker: ${bdRepairHistory.length} repairs in the last ${CONSTANTS.BD_REPAIR_WINDOW_MS / 60000}min — halting auto-repair`);
            bdBrokenCount = 0;
            return;
        }

        // Accumulate broken-count threshold
        bdBrokenCount++;
        console.log(`[BD] Broken detected (${bdBrokenCount}/${CONSTANTS.BD_BROKEN_THRESHOLD})`);
        if (bdBrokenCount >= CONSTANTS.BD_BROKEN_THRESHOLD) {
            bdBrokenCount = 0;
            performBDRepair();
        }
    }, interval);
    if (isPhoenixPreviewEnabled()) {
        // Run an immediate initial loader environment check (non-blocking)
        setTimeout(async () => {
            try {
                const loaderEnv = await detectLoaderEnvironment(false);
                broadcastLoaderEnvironment(loaderEnv, true);
            } catch {
                // Ignore transient startup detection error
            }
        }, 1500);
    }
    console.log(`[Solari] BD Auto-Repair Poller started (${interval}ms interval)`);
}

async function performBDRepair() {
    if (isRepairing) return;
    isRepairing = true;
    broadcastBDStatus('repairing');
    console.log('[BD] Starting background repair...');

    try {
        const result = await actualInstallBDLogic();

        if (result.success) {
            console.log('[BD] Background repair successful!');
        } else {
            console.error('[BD] Background repair failed:', result.error);
        }
    } catch (e) {
        console.error('[BD] Uncaught error:', e);
    } finally {
        isRepairing = false;
        const now = Date.now();
        bdRepairCooldownUntil = now + CONSTANTS.BD_REPAIR_COOLDOWN_MS;
        bdRepairHistory.push(now);
        console.log(`[BD] Cooldown active until ${new Date(bdRepairCooldownUntil).toLocaleTimeString()} | Repairs in window: ${bdRepairHistory.length}/${CONSTANTS.BD_MAX_REPAIRS_WINDOW}`);
    }
}

// Logic extracted from plugin:install-bd
async function actualInstallBDLogic() {
    console.log('========== [BD REPAIR LOGIC] START ==========');
    try {
        const dist = detectDiscordDistribution();
        if (dist.isPhoenix) {
            console.log(`[BD REPAIR] Aborted: Discord Phoenix (${dist.flavor}) is active and does not support BetterDiscord.`);
            return {
                success: false,
                error: t_main('pluginStore.bdPhoenixBlockedError', 'Discord Phoenix (Rust) detected. BetterDiscord is not supported on Discord Phoenix.')
            };
        }
        const appDataPath = app.getPath('appData');
        const bdBasePath = path.join(appDataPath, 'BetterDiscord');
        const bdDataPath = path.join(bdBasePath, 'data');
        const bdAsarPath = path.join(bdDataPath, 'betterdiscord.asar');
        const bdPluginsPath = path.join(bdBasePath, 'plugins');

        for (const p of [bdBasePath, bdDataPath, bdPluginsPath]) {
            if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
        }

        const followRedirectsNative = (url) => {
            return new Promise((resolve, reject) => {
                const request = net.request({
                    url: url,
                    method: 'GET',
                    redirect: 'follow', // Use native redirect following
                    headers: { 'User-Agent': CONSTANTS.APP_USER_AGENT }
                });
                request.on('response', (res) => {
                    if (res.statusCode === 200) resolve(res);
                    else reject(new Error('HTTP Status ' + res.statusCode));
                });
                request.on('error', reject);
                request.end();
            });
        };

        const dlUrl = 'https://github.com/BetterDiscord/BetterDiscord/releases/latest/download/betterdiscord.asar';
        const response = await followRedirectsNative(dlUrl);
        // v1.10 fix: Wrap in try/finally to prevent process.noAsar leak on error
        const prevNoAsar = process.noAsar;
        process.noAsar = true;
        try {
            await new Promise((resolve, reject) => {
                const file = fs.createWriteStream(bdAsarPath);
                response.pipe(file);
                file.on('finish', () => { file.close(); resolve(); });
                file.on('error', reject);
            });
        } finally {
            process.noAsar = prevNoAsar;
        }

        const localAppData = process.env.LOCALAPPDATA;
        if (!localAppData) return { success: false, error: 'LOCALAPPDATA environment variable not found' };
        const discordBase = path.join(localAppData, 'Discord');
        if (!fs.existsSync(discordBase)) return { success: false, error: 'Discord installation directory not found' };
        const appDirs = fs.readdirSync(discordBase).filter(d => d.startsWith('app-')).sort().reverse();
        if (appDirs.length === 0) return { success: false, error: 'Discord application directory not found' };
        const latestAppDir = path.join(discordBase, appDirs[0]);
        const modulesDir = path.join(latestAppDir, 'modules');
        if (!fs.existsSync(modulesDir)) return { success: false, error: 'Discord modules directory not found' };
        const coreFolderName = fs.readdirSync(modulesDir).find(d => d.startsWith('discord_desktop_core'));
        if (!coreFolderName) return { success: false, error: 'discord_desktop_core not found in Discord modules' };
        const coreSubDir = path.join(modulesDir, coreFolderName, 'discord_desktop_core');
        if (!fs.existsSync(coreSubDir)) return { success: false, error: 'discord_desktop_core subfolder not found' };
        const injectionTarget = path.join(coreSubDir, 'index.js');

        const { exec, execFile, spawn } = require('child_process');
        // Use more robust kill command
        await new Promise((resolve) => exec('taskkill /F /IM Discord.exe /T || powershell -Command "Get-Process Discord -ErrorAction SilentlyContinue | Stop-Process -Force"', () => setTimeout(resolve, 2500)));

        const asarRequirePath = bdAsarPath.replace(/\\/g, '/');
        const hookScript = `require("${asarRequirePath}");\nmodule.exports = require("./core.asar");`;
        fs.writeFileSync(injectionTarget, hookScript, 'utf8');

        const updateExe = path.join(discordBase, 'Update.exe');
        if (fs.existsSync(updateExe)) {
            try {
                const child = spawn(updateExe, ['--processStart', 'Discord.exe'], { detached: true, stdio: 'ignore' });
                child.unref();
                console.log('[BD Repair] Discord restart command spawned');
            } catch (e) {
                console.error('[BD Repair] Failed to spawn Discord restart:', e);
            }
        }
        return { success: true };
    } catch (e) {
        return { success: false, error: e.message };
    }
}

ipcMain.handle('plugin:install-bd', async () => {
    if (isPhoenixPreviewEnabled()) {
        const env = await detectLoaderEnvironment(true);
        if (env.activeType === 'phoenix') {
            return { success: false, error: 'BetterDiscord is not compatible with Discord Phoenix. Use the Sunbird tab instead.' };
        }
    }
    return await actualInstallBDLogic();
});

ipcMain.handle('plugin:dir-exists', async () => {
    try {
        const pluginsPath = getBDPluginsPath();
        return fs.existsSync(pluginsPath);
    } catch (e) {
        console.error('[Solari] Error checking plugins directory existence:', e);
        return false;
    }
});

ipcMain.handle('plugin:check-installed', async (event, fileName) => {
    try {
        const pluginsPath = getBDPluginsPath();
        const filePath = path.join(pluginsPath, fileName);
        return fs.existsSync(filePath);
    } catch (e) {
        console.error('[Solari] Error checking plugin:', e);
        return false;
    }
});

ipcMain.handle('plugin:download', async (event, { url, fileName }) => {
    setupPluginWatcher();
    scanAndRegisterDynamicIPCHandlers();
    const pluginsPath = getBDPluginsPath();
    const filePath = path.join(pluginsPath, fileName);

    console.log(`[Solari] Attempting to download plugin to: ${filePath}`);

    // Ensure directory exists
    if (!fs.existsSync(pluginsPath)) {
        console.log('[Solari] Plugins folder not found, creating:', pluginsPath);
        try {
            fs.mkdirSync(pluginsPath, { recursive: true });
        } catch (e) {
            console.error('[Solari] Failed to create plugins dir:', e);
            return { success: false, error: 'Could not create plugins directory' };
        }
    }

    // Modern native Electron downloader with automatic GitLab fallback for GitHub links
    const downloadNative = async (downloadUrl) => {
        console.log(`[Solari] Downloading: ${downloadUrl}`);
        return new Promise((resolve) => {
            const request = net.request({
                url: downloadUrl,
                method: 'GET',
                redirect: 'follow', // Handles redirects automatically
                headers: {
                    'User-Agent': `Mozilla/5.0 (${CONSTANTS.APP_USER_AGENT}; Windows 10)`,
                    'Accept': '*/*'
                }
            });

            request.on('response', (response) => {
                if (response.statusCode !== 200) {
                    console.error(`[Solari] Download failed with HTTP Status ${response.statusCode}`);
                    return resolve({ success: false, statusCode: response.statusCode });
                }

                const chunks = [];
                response.on('data', (chunk) => chunks.push(chunk));
                response.on('end', () => {
                    const buffer = Buffer.concat(chunks);
                    const content = buffer.toString('utf8');

                    // Validate BetterDiscord META block
                    const trimmed = content.trimStart();
                    if (!trimmed.startsWith('/**')) {
                        console.error('[Solari] Invalid content (no META block)');
                        return resolve({ success: false, error: 'Invalid file Header' });
                    }

                    try {
                        fs.writeFileSync(filePath, buffer);
                        console.log('[Solari] Plugin downloaded successfully');
                        resolve({ success: true });
                    } catch (err) {
                        resolve({ success: false, error: err.message });
                    }
                });
            });

            request.on('error', (err) => {
                console.error('[Solari] Network error:', err.message);
                resolve({ success: false, error: err.message });
            });

            request.end();
        });
    };

    // Primary download attempt
    let result = await downloadNative(url);

    // AUTOMATIC FALLBACK: If GitHub fails (suspended) or returns 404, try GitLab Mirror
    if (!result.success && (url.includes('github') || result.statusCode === 404)) {
        console.warn('[Solari] Primary download failed. Attempting GitLab Fallback...');

        // Transform the URL to a GitLab Raw URL (Assuming mirror structure matches)
        // From: https://raw.githubusercontent.com/TheDroidBR/Solari/main/plugins/SpotifySync.plugin.js
        // To: https://gitlab.com/TheDroidBR/solari/-/raw/main/plugins/SpotifySync.plugin.js
        const gitlabUrl = url.replace('raw.githubusercontent.com/TheDroidBR/Solari', 'gitlab.com/TheDroidBR/solari/-/raw');

        console.log(`[Solari] Fallback URL: ${gitlabUrl}`);
        result = await downloadNative(gitlabUrl);
    }

    return result;
});

// Get installed plugin version by reading META header
ipcMain.handle('plugin:get-version', async (event, fileName) => {
    try {
        const pluginsPath = getBDPluginsPath();
        const filePath = path.join(pluginsPath, fileName);
        if (!fs.existsSync(filePath)) return null;

        const content = fs.readFileSync(filePath, 'utf8');
        const match = content.match(/@version\s+(\S+)/);
        return match ? match[1] : null;
    } catch (e) {
        console.error('[Solari] Error reading plugin version:', e);
        return null;
    }
});

// Get remote plugin version by fetching first chunk of the file
ipcMain.handle('plugin:get-remote-version', async (event, url) => {
    if (!url) return null;

    const fetchVersionNative = async (fetchUrl) => {
        return new Promise((resolve) => {
            const request = net.request({
                url: fetchUrl,
                method: 'GET',
                redirect: 'follow',
                headers: {
                    'User-Agent': `Mozilla/5.0 (${CONSTANTS.APP_USER_AGENT}; Windows 10)`,
                    'Accept': '*/*',
                    'Range': 'bytes=0-4096' // Fetch first 4KB for version metadata
                }
            });

            request.on('response', (response) => {
                if (response.statusCode !== 200 && response.statusCode !== 206) {
                    return resolve(null);
                }

                let buffer = '';
                response.on('data', (chunk) => {
                    buffer += chunk.toString('utf8');
                    // Look for @version in the metadata block
                    const match = buffer.match(/@version\s+([^\s\n\r]+)/);
                    if (match) {
                        request.abort();
                        resolve(match[1]);
                    }
                });

                response.on('end', () => {
                    const match = buffer.match(/@version\s+([^\s\n\r]+)/);
                    resolve(match ? match[1] : null);
                });
            });

            request.on('error', () => resolve(null));
            request.end();
        });
    };

    let version = await fetchVersionNative(url);

    // AUTOMATIC FALLBACK: If GitHub fails/404s, try the GitLab Mirror
    if (!version && url.includes('github')) {
        console.log('[Solari] Version check on GitHub failed. Trying GitLab mirror...');
        const gitlabUrl = url.replace('raw.githubusercontent.com/TheDroidBR/Solari', 'gitlab.com/TheDroidBR/solari/-/raw');
        version = await fetchVersionNative(gitlabUrl);
    }

    return version;
});

// Delete a plugin file from BD plugins folder
ipcMain.handle('plugin:delete', async (event, fileName) => {
    try {
        const pluginsPath = getBDPluginsPath();
        const filePath = path.join(pluginsPath, fileName);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            console.log(`[Solari] Plugin deleted: ${fileName}`);
            return { success: true };
        }
        return { success: false, error: 'File not found' };
    } catch (e) {
        console.error('[Solari] Error deleting plugin:', e);
        return { success: false, error: e.message };
    }
});


// ===== HARDWARE SYSTEM MONITOR (delegated to managers/hwMonitor.js) =====
// HWMonitor is initialized in app.whenReady() after managers are set up.
// These thin wrappers keep backward-compat for any remaining call sites.
function startHWMonitor() { HWMonitor.startHWMonitor(); }
function stopHWMonitor() { HWMonitor.stopHWMonitor(); }
function formatHWStatsForRPC() { return HWMonitor.getFormattedForRPC(); }

function handleMainWindowVisibilityChange() {
    if (CONSTANTS.DEBUG_MODE) {
        console.log(`[Solari] Main window visibility changed. Visible: ${global.isMainWindowVisible}`);
    }
    // Re-evaluate Hardware Monitor polling frequency
    startHWMonitor();
}



// ===== SOUNDBOARD IPC HANDLERS =====

let _cachedSBDriverResult = null;
let _lastSBDriverCheck = 0;

// Check if VB-Cable driver is installed (detect CABLE Input/Output devices)
ipcMain.handle('soundboard:check-driver-installed', async (event, opts = {}) => {
    try {
        const now = Date.now();
        if (!opts?.force && _cachedSBDriverResult && (now - _lastSBDriverCheck) < 60000) {
            return _cachedSBDriverResult;
        }

        // Use PowerShell to list audio devices and check for VB-Cable
        return new Promise((resolve) => {
            exec('powershell -Command "Get-WmiObject Win32_SoundDevice | Select-Object Name | ConvertTo-Json"', (error, stdout) => {
                if (error) {
                    console.error('[Solari] Error checking audio devices:', error);
                    const res = { installed: false, error: error.message };
                    _cachedSBDriverResult = res;
                    _lastSBDriverCheck = now;
                    resolve(res);
                    return;
                }

                try {
                    const devices = JSON.parse(stdout || '[]');
                    const deviceList = Array.isArray(devices) ? devices : [devices];
                    const vbCableFound = deviceList.some(d =>
                        d && d.Name && (
                            // v1.10 fix: Require 'CABLE' specifically (not generic 'cable')
                            // to avoid false positives from 'HDMI Audio Cable' etc.
                            d.Name.includes('CABLE Input') ||
                            d.Name.includes('CABLE Output') ||
                            d.Name.toLowerCase().includes('vb-audio') ||
                            d.Name.toLowerCase().includes('voicemeeter')
                        )
                    );

                    console.log('[Solari] VB-Cable detection:', vbCableFound ? 'FOUND' : 'NOT FOUND');
                    const res = {
                        installed: vbCableFound,
                        devices: deviceList.map(d => d?.Name).filter(Boolean)
                    };
                    _cachedSBDriverResult = res;
                    _lastSBDriverCheck = now;
                    resolve(res);
                } catch (parseError) {
                    console.error('[Solari] Error parsing audio devices:', parseError);
                    resolve({ installed: false, error: parseError.message });
                }
            });
        });
    } catch (e) {
        console.error('[Solari] Error checking VB-Cable installation:', e);
        return { installed: false, error: e.message };
    }
});

// Get available audio output devices for SoundBoard
ipcMain.handle('soundboard:get-audio-devices', async () => {
    try {
        // This will be called from renderer with Web Audio API
        // Just return success, actual enumeration happens in renderer
        return { success: true };
    } catch (e) {
        console.error('[Solari] Error getting audio devices:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('soundboard:get-sounds', () => {
    ensureSoundSystemInitialized();
    if (!soundBoard) return [];
    return soundBoard.sounds.map(s => ({
        id: s.id,
        name: s.name,
        filename: s.filename,
        category: s.category,
        customCategory: s.customCategory,
        size: s.size,
        shortcut: s.shortcut,
        volume: s.volume,
        favorite: s.favorite,
        color: s.color,
        loop: s.loop
    }));
});

ipcMain.handle('soundboard:get-settings', () => {
    ensureSoundSystemInitialized();
    return soundBoard ? soundBoard.settings : null;
});

// File picker dialog for adding sounds
ipcMain.removeHandler('soundboard:pick-file');
ipcMain.handle('soundboard:pick-file', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Audio Files',
        properties: ['openFile', 'multiSelections'],
        filters: [
            { name: 'Audio Files', extensions: ['mp3', 'wav', 'ogg', 'm4a'] }
        ]
    });
    return result;
});

ipcMain.handle('soundboard:add-sound', async (event, sourcePath, name, category) => {
    try {
        ensureSoundSystemInitialized();
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const sound = soundBoard.addSound(sourcePath, name, category);
        saveData();
        return { success: true, sound };
    } catch (e) {
        console.error('[SoundBoard IPC] Error adding sound:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('soundboard:delete-sound', async (event, soundId) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const success = soundBoard.deleteSound(soundId);
        if (success) saveData();
        return { success };
    } catch (e) {
        console.error('[SoundBoard IPC] Error deleting sound:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('soundboard:duplicate-sound', async (event, soundId) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const newSound = soundBoard.duplicateSound(soundId);
        if (newSound) saveData();
        return { success: !!newSound, sound: newSound };
    } catch (e) {
        console.error('[SoundBoard IPC] Error duplicating sound:', e);
        return { success: false, error: e.message };
    }
});

function registerGlobalShortcuts() {
    if (soundBoard) {
        soundBoard.initializeShortcuts(handleShortcutPlay);
    }
}

ipcMain.handle('soundboard:update-sound', async (event, soundId, updates) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const sound = soundBoard.updateSound(soundId, updates);
        if (sound) {
            saveData();
            // Re-register shortcuts if shortcut was updated
            if (updates.shortcut !== undefined) {
                registerGlobalShortcuts();
            }
        }
        return { success: true, sound };
    } catch (e) {
        console.error('[SoundBoard IPC] Error updating sound:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('soundboard:update-settings', async (event, settings) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        soundBoard.updateSettings(settings);
        saveData();
        return { success: true, settings: soundBoard.settings };
    } catch (e) {
        console.error('[SoundBoard IPC] Error updating settings:', e);
        return { success: false, error: e.message };
    }
});

ipcMain.handle('soundboard:play', async (event, soundId) => {
    try {
        ensureSoundSystemInitialized();
        if (!soundBoard || !soundServer) {
            throw new Error('SoundBoard not initialized');
        }

        const sound = soundBoard.getSoundById(soundId);
        if (!sound) throw new Error('Sound not found');

        const url = `${soundServer.getBaseUrl()}/sounds/${soundId}?token=${soundboardToken}`;
        const volume = sound.volume * soundBoard.settings.globalVolume;
        const loop = sound.loop || false;

        // Add to play history
        soundBoard.addToHistory(soundId);
        saveData();

        // Send to all connected plugins via WebSocket
        broadcastToWebSocketClients({
            type: 'soundboard:play',
            payload: { soundId, url, volume, loop }
        });

        return { success: true };
    } catch (e) {
        console.error('[SoundBoard IPC] Error playing sound:', e);
        return { success: false, error: e.message };
    }
});

// Toggle favorite
ipcMain.handle('soundboard:toggle-favorite', async (event, soundId) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const sound = soundBoard.toggleFavorite(soundId);
        if (sound) saveData();
        return { success: true, sound };
    } catch (e) {
        console.error('[SoundBoard IPC] Error toggling favorite:', e);
        return { success: false, error: e.message };
    }
});

// Get favorites
ipcMain.handle('soundboard:get-favorites', () => {
    ensureSoundSystemInitialized();
    if (!soundBoard) return [];
    return soundBoard.getFavorites();
});

// Get play history
ipcMain.handle('soundboard:get-history', () => {
    ensureSoundSystemInitialized();
    if (!soundBoard) return [];
    return soundBoard.playHistory;
});

// Stop all sounds
ipcMain.handle('soundboard:stop-all', async () => {
    ensureSoundSystemInitialized();
    if (CONSTANTS.DEBUG_MODE) console.log('[SoundBoard IPC] stop-all invoked');
    try {
        broadcastToWebSocketClients({
            type: 'soundboard:stop-all'
        });
        return { success: true };
    } catch (e) {
        console.error('[SoundBoard IPC] Error stopping all sounds:', e);
        return { success: false, error: e.message };
    }
});

// Get categories
ipcMain.handle('soundboard:get-categories', () => {
    ensureSoundSystemInitialized();
    if (!soundBoard) return ['default', 'custom'];
    return soundBoard.categories;
});

// Add category
ipcMain.handle('soundboard:add-category', async (event, name) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const categories = soundBoard.addCategory(name);
        saveData();
        return { success: true, categories };
    } catch (e) {
        console.error('[SoundBoard IPC] Error adding category:', e);
        return { success: false, error: e.message };
    }
});

// Remove category
ipcMain.handle('soundboard:remove-category', async (event, name) => {
    try {
        if (!soundBoard) throw new Error('SoundBoard not initialized');
        const categories = soundBoard.removeCategory(name);
        saveData();
        return { success: true, categories };
    } catch (e) {
        console.error('[SoundBoard IPC] Error removing category:', e);
        return { success: false, error: e.message };
    }
});

// Export soundboard library
ipcMain.handle('soundboard:export', async () => {
    try {
        const result = await dialog.showSaveDialog(mainWindow, {
            title: 'Export SoundBoard Library',
            defaultPath: 'solari-soundboard-backup.json',
            filters: [{ name: 'JSON', extensions: ['json'] }]
        });

        if (!result.canceled && result.filePath && soundBoard) {
            const exportData = soundBoard.toJSON();
            fs.writeFileSync(result.filePath, JSON.stringify(exportData, null, 2));
            return { success: true, path: result.filePath };
        }
        return { success: false };
    } catch (e) {
        console.error('[SoundBoard IPC] Error exporting:', e);
        return { success: false, error: e.message };
    }
});

// Import soundboard library (metadata only, not files)
ipcMain.handle('soundboard:import', async () => {
    try {
        const result = await dialog.showOpenDialog(mainWindow, {
            title: 'Import SoundBoard Library',
            filters: [{ name: 'JSON', extensions: ['json'] }],
            properties: ['openFile']
        });

        if (!result.canceled && result.filePaths.length > 0 && soundBoard) {
            const content = fs.readFileSync(result.filePaths[0], 'utf-8');
            const importData = JSON.parse(content);

            // Merge settings and categories
            if (importData.settings) {
                soundBoard.settings = { ...soundBoard.settings, ...importData.settings };
            }
            if (importData.categories) {
                importData.categories.forEach(cat => {
                    if (!soundBoard.categories.includes(cat)) {
                        soundBoard.categories.push(cat);
                    }
                });
            }

            saveData();
            return { success: true };
        }
        return { success: false };
    } catch (e) {
        console.error('[SoundBoard IPC] Error importing:', e);
        return { success: false, error: e.message };
    }
});

// ===== END SOUNDBOARD HANDLERS =====

ipcMain.handle('get-ws-port', () => {
    return activeWsPort;
});

function initializeWebSocketServer() {
    if (!WebSocket || typeof WebSocket.Server === 'undefined') {
        WebSocket = require('ws');
    }

    // Track the browser extension's WebSocket for disconnect safety net
    extensionWsId = null;
    extensionVersion = '0.0.0';
    let extensionDisconnectTimeout = null;

    // Periodically ping the extension every 8 seconds (if connected) to keep its MV3 service worker alive without excessive timer wakeups
    if (extensionPingInterval) clearInterval(extensionPingInterval);
    const extPingDelay = CONSTANTS.EXTENSION_PING_INTERVAL_MS || 8000;
    extensionPingInterval = setInterval(() => {
        if (!extensionWsId) return; // Optimization: only ping if extension is actually connected
        connectedPlugins.forEach((plugin) => {
            if (plugin.name === 'Solari Extension') {
                if (plugin.ws && plugin.ws.readyState === 1) { // 1 = OPEN
                    try {
                        plugin.ws.send(JSON.stringify({
                            type: 'control_extension',
                            action: 'ping'
                        }));
                    } catch (e) {
                        // Fail silently
                    }
                }
            }
        });
    }, extPingDelay);

    const attachWssHandlers = (server) => {
        server.on('connection', (ws) => {
            const wsId = `ws_${Date.now()}_${++pluginIdCounter}`;
            ws.on('message', async (message) => {
            try {
                const data = JSON.parse(message);

                // P2-OPT-02: Guard verbose WSS log with DEBUG_MODE
                if (CONSTANTS.DEBUG_MODE) console.log('[Solari WSS] Received message type:', data.type, '| Content:', JSON.stringify(data).substring(0, 200));

                switch (data.type) {
                    case 'handshake':
                        const pluginName = data.source || 'UnknownPlugin';
                        // Remove any existing plugin with the same name to avoid duplicates
                        for (const [existingId, existingPlugin] of connectedPlugins.entries()) {
                            if (existingPlugin.name === pluginName) {
                                connectedPlugins.delete(existingId);
                            }
                        }
                        const pluginInfo = { id: pluginIdCounter++, name: pluginName, ws };
                        connectedPlugins.set(wsId, pluginInfo);

                        // Track browser extension connection for disconnect safety net
                        if (pluginName === 'Solari Extension') {
                            extensionWsId = wsId;
                            extensionVersion = data.version || '0.0.0';
                            console.log('[Solari WSS] Browser extension connected (wsId:', wsId, ', version:', extensionVersion, ')');

                            if (!appSettings.extensionEverUsed) {
                                appSettings.extensionEverUsed = true;
                                saveData();
                            }

                            // Notify renderer
                            if (mainWindow && !mainWindow.isDestroyed()) {
                                mainWindow.webContents.send('extension-connected-event');
                            }

                            // Cancel any pending disconnect clear (extension reconnected in time)
                            if (extensionDisconnectTimeout) {
                                clearTimeout(extensionDisconnectTimeout);
                                extensionDisconnectTimeout = null;
                                console.log('[Solari WSS] Extension reconnected — cancelled pending RPC clear');
                            }
                        }

                        // Track SolariManager for BD runtime confirmation
                        if (pluginName === 'SolariManager') {
                            solariManagerWsId = wsId;
                            lastBDHeartbeat = Date.now();
                            ws.isSolariManager = true;
                            console.log('[Solari WSS] SolariManager connected — BD runtime confirmed');
                            // Emit active status to renderer
                            if (mainWindow && !mainWindow.isDestroyed()) {
                                mainWindow.webContents.send('bd-runtime-status', {
                                    active: true,
                                    bdVersion: data.bdVersion,
                                    discordRunning: true
                                });
                            }
                        }

                        // Acknowledge handshake so extension/clients can distinguish Solari from Discord Phoenix RPC on shared ports
                        if (pluginName === 'Solari Extension' || data.requestAck) {
                            try {
                                ws.send(JSON.stringify({
                                    type: 'handshake_ack',
                                    source: 'Solari App',
                                    version: CONSTANTS.APP_VERSION,
                                    port: activeWsPort
                                }));
                            } catch (e) { /* ignore */ }
                        }

                        broadcastPluginList();
                        break;

                    case 'heartbeat':
                        if (data.source === 'SolariManager') {
                            lastBDHeartbeat = Date.now();
                            if (CONSTANTS.DEBUG_MODE) console.log('[Solari WSS] SolariManager heartbeat received');
                        }
                        break;

                    case 'plugins_list':
                        if (data.source === 'SolariManager' || ws.isSolariManager) {
                            cachedBDPlugins = data.plugins || [];
                            if (mainWindow && !mainWindow.isDestroyed()) {
                                mainWindow.webContents.send('bd-plugins-update', cachedBDPlugins);
                            }
                            console.log(`[Solari WSS] SolariManager reported ${cachedBDPlugins.length} BD plugins`);

                            // v1.11.1: Update Telemetry with all Solari plugins and their status
                            if (telemetry) {
                                const solariKeywords = ['solari', 'smartafk', 'spotifysync', 'messagetools'];
                                const pluginStates = cachedBDPlugins
                                    .filter(p => p.name && solariKeywords.some(kw => p.name.toLowerCase().includes(kw)))
                                    .map(p => {
                                        let name = p.name.replace(/\.plugin\.js$/i, '').replace(/detector$/i, '').trim();
                                        if (name.toLowerCase() === 'solarimanager') name = 'Manager';

                                        let ver = p.version || '';
                                        if (!ver) {
                                            try {
                                                const pluginsPath = getBDPluginsPath();
                                                const filePath = path.join(pluginsPath, p.name);
                                                if (fs.existsSync(filePath)) {
                                                    const content = fs.readFileSync(filePath, 'utf8');
                                                    const match = content.match(/@version\s+(\S+)/);
                                                    if (match) ver = match[1];
                                                }
                                            } catch (e) { }
                                        }
                                        if (!ver) ver = '0.0.0';

                                        return `${name}:${p.enabled ? '1' : '0'}:${ver}`;
                                    });
                                telemetry.setActivePlugins(pluginStates);
                            }
                        }
                        break;

                    case 'start_spotify_auth_server':
                        startSpotifyAuthCallbackServer();
                        break;

                    case 'spotify_config':
                    case 'spotify-config-updated': // Handle both types
                        // Forward config from plugin to renderer
                        sendToMainWindow('spotify-data-loaded', { settings: data.config, schema: data.schema });
                        sendToMainWindow('spotify-config-updated', data.config);
                        sendToMainWindow('spotify-status-update', {
                            loggedIn: !!(data.config.spotifyAccessToken && data.config.spotifyRefreshToken),
                            clientId: data.config.spotifyClientId
                        });

                        // Update Main Process State
                        if (data.config && data.config.spotifyClientId) spotifyClientId = data.config.spotifyClientId;
                        if (data.config && data.config.spotifyAccessToken) {
                            spotifyTokens.accessToken = data.config.spotifyAccessToken;
                            spotifyTokens.refreshToken = data.config.spotifyRefreshToken;
                            spotifyTokens.tokenExpiry = data.config.spotifyTokenExpiry;
                        }
                        break;

                    case 'spotify_status_update':
                        sendToMainWindow('spotify-status-update', {
                            loggedIn: !!data.connected,
                            clientId: data.clientId || spotifyClientId
                        });
                        if (data.accessToken) spotifyTokens.accessToken = data.accessToken;
                        if (data.refreshToken) spotifyTokens.refreshToken = data.refreshToken;
                        if (data.tokenExpiry) spotifyTokens.tokenExpiry = data.tokenExpiry;
                        break;

                    case 'notes_config_sync':
                        // Forward notes config and schema to renderer
                        sendToMainWindow('notes-data-loaded', { settings: data.config, schema: data.schema });
                        sendToMainWindow('notes-status-update', { connected: true });
                        break;

                    case 'setActivity':
                        const plugin = connectedPlugins.get(wsId);
                        if (plugin && blockedPlugins.has(plugin.name)) return;

                        // Treat plugin update as manual preset update
                        if (data.activity) {
                            // Smart Resolve: If no Client ID, try to find a mapping
                            if (!data.activity.clientId && websiteMappings.length > 0) {
                                const content = [
                                    data.activity.details,
                                    data.activity.state,
                                    data.activity.largeImageKey,
                                    data.activity.smallImageKey
                                ].filter(Boolean).join(' ').toLowerCase();

                                for (const mapping of websiteMappings) {
                                    if (content.includes(mapping.keyword.toLowerCase())) {
                                        const preset = presets.find(p => p.name === mapping.presetName);
                                        if (preset) {
                                            data.activity.clientId = preset.clientId;
                                            // Double check identity mapping
                                            if (!data.activity.clientId && preset.identityId) {
                                                const id = identities.find(i => i.id === preset.identityId);
                                                if (id) data.activity.clientId = id.clientId;
                                            }
                                            console.log(`[Solari] Extension Activity resolved to Preset: ${preset.name} (Client ID: ${data.activity.clientId})`);
                                            break;
                                        }
                                    }
                                }
                            }

                            presenceSources.manualPreset.active = true;
                            presenceSources.manualPreset.data = data.activity;
                            presenceSources.manualPreset.clientId = data.activity.clientId;
                            presenceSources.manualPreset.presetName = `PL: ${plugin ? plugin.name : 'External'}`;
                        }

                        if (isEnabled) {
                            updatePresence();
                            ws.send(JSON.stringify({ type: 'success', message: 'Activity updated' }));
                        }
                        break;
                    case 'clearActivity':
                        // Clear manual source
                        presenceSources.manualPreset.active = false;
                        presenceSources.manualPreset.data = null;
                        presenceSources.manualPreset.clientId = null;

                        updatePresence();
                        ws.send(JSON.stringify({ type: 'success', message: 'Activity reset' }));
                        break;
                    case 'user_info':
                        sendToMainWindow('user-info-updated', data.user);
                        break;
                    case 'afk_logs':
                        const pLogs = connectedPlugins.get(wsId);
                        if (pLogs && blockedPlugins.has(pLogs.name)) return;
                        sendToMainWindow('afk-logs-updated', data.logs);
                        break;
                    case 'afk_config':
                        // Plugin is sending its current config - sync with Solari's system AFK
                        if (data.config) {
                            cachedPluginAfkConfig = data.config; // Cache for Renderer init

                            if (data.config.timeoutMinutes) {
                                systemAFKSettings.timeoutMinutes = data.config.timeoutMinutes;
                                console.log(`[Solari] Synced AFK timeout from plugin: ${systemAFKSettings.timeoutMinutes} min`);
                            }
                            if (data.config.enabled !== undefined) {
                                systemAFKSettings.enabled = data.config.enabled;
                                console.log(`[Solari] Synced AFK enabled from plugin: ${systemAFKSettings.enabled}`);
                            }
                        }
                        // Forward to renderer
                        sendToMainWindow('afk-config-updated', data.config);
                        break;

                    case 'spotify_control_clicked':
                        // Log control clicks
                        console.log(`[Solari] Spotify control: ${data.action}`);
                        break;

                    case 'media_update':
                        // Handle browser extension media updates (Netflix, YouTube, Twitch)
                        handleBrowserMediaUpdate(data, ws);
                        break;

                    case 'extension_status':
                        if (!data.sessionStats) {
                            data.sessionStats = {};
                        }
                        data.sessionStats.platformTime = {
                            youtube: extensionStats.youtube || 0,
                            youtubemusic: extensionStats.youtubemusic || 0,
                            netflix: extensionStats.netflix || 0,
                            twitch: extensionStats.twitch || 0,
                            primevideo: extensionStats.primevideo || 0
                        };
                        data.sessionStats.currentPlatform = (presenceSources.browserExtension.active && presenceSources.browserExtension.platform)
                            ? presenceSources.browserExtension.platform
                            : null;

                        // Forward browser extension status to desktop UI
                        data.version = extensionVersion;
                        sendToMainWindow('extension-status-update', data);
                        break;

                    // ===== SOLARI NOTES BACKEND =====
                    case 'notes_request':
                        try {
                            const notesPath = path.join(app.getPath('userData'), 'solari_notes.json');
                            let content = "";
                            if (fs.existsSync(notesPath)) {
                                const fileData = JSON.parse(fs.readFileSync(notesPath, 'utf8'));
                                content = fileData.content || "";
                            }
                            ws.send(JSON.stringify({ type: 'notes_sync', content: content }));
                            if (CONSTANTS.DEBUG_MODE) console.log('[Solari WSS] Sent notes data to SolariNotes plugin');
                        } catch (err) {
                            console.error('[Solari WSS] Error reading notes:', err);
                        }
                        break;

                    case 'notes_update':
                        try {
                            const notesPath = path.join(app.getPath('userData'), 'solari_notes.json');
                            fs.writeFileSync(notesPath, JSON.stringify({
                                content: data.content,
                                lastUpdated: new Date().toISOString()
                            }), 'utf8');
                            if (CONSTANTS.DEBUG_MODE) console.log('[Solari WSS] Saved notes from SolariNotes plugin');
                        } catch (err) {
                            console.error('[Solari WSS] Error saving notes:', err);
                        }
                        break;
                    case 'experiment_data':
                        console.log('\n================ EXPERIMENTAL GAME TRACKER DATA ================');
                        console.log('Timestamp:', new Date().toLocaleTimeString());
                        console.log('Local Games:', JSON.stringify(data.data.localGames, null, 2));
                        console.log('My Activities:', JSON.stringify(data.data.myActivities, null, 2));
                        console.log('================================================================\n');
                        break;
                    // ================================
                }
            } catch (error) { console.error('Message parse error:', error); }
        });
        ws.on('close', () => {
            const disconnectedPlugin = connectedPlugins.get(wsId);
            console.log('[Solari WSS] WebSocket closed for:', disconnectedPlugin?.name || wsId);
            connectedPlugins.delete(wsId);

            // SAFETY NET: If the browser extension disconnected, clear its presence after timeout
            if (wsId === extensionWsId) {
                console.log(`[Solari WSS] Browser extension disconnected — will clear RPC in ${CONSTANTS.EXTENSION_DISCONNECT_TIMEOUT_MS}ms if no reconnection...`);
                extensionWsId = null;

                // Notify renderer immediately of extension disconnect
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('extension-disconnected-event');
                }

                extensionDisconnectTimeout = setTimeout(() => {
                    extensionDisconnectTimeout = null;
                    // Only clear if extension hasn't reconnected (extensionWsId would be set again)
                    if (extensionWsId === null && presenceSources.browserExtension.active) {
                        console.log('[Solari WSS] Extension did not reconnect — clearing browser extension presence');
                        presenceSources.browserExtension.active = false;
                        presenceSources.browserExtension.data = null;
                        presenceSources.browserExtension.platform = null;
                        if (presenceSources.browserExtension.clearTimeout) {
                            clearTimeout(presenceSources.browserExtension.clearTimeout);
                            presenceSources.browserExtension.clearTimeout = null;
                        }
                        presenceSources.browserExtension.clientId = null;
                        presenceSources.browserExtension.presetName = null;
                        presenceSources.browserExtension.timestamp = 0;
                        updatePresence();

                        // Notify renderer
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            mainWindow.webContents.send('ws-status', { type: 'extensionDisconnected' });
                        }
                    }
                }, CONSTANTS.EXTENSION_DISCONNECT_TIMEOUT_MS);
            }

            // SAFETY NET: If SolariManager disconnected, revert to 'inactive' after short grace period
            if (wsId === solariManagerWsId) {
                console.log('[Solari WSS] SolariManager disconnected — reverting status shortly');
                solariManagerWsId = null;
                setTimeout(async () => {
                    // Only revert if still not reconnected
                    if (solariManagerWsId === null) {
                        if (mainWindow && !mainWindow.isDestroyed()) {
                            const discordRunning = await isDiscordRunning();
                            mainWindow.webContents.send('bd-runtime-status', {
                                active: false,
                                discordRunning: discordRunning
                            });
                        }
                    }
                }, 3000); // 3 seconds grace period (same as browser extension)
            }

            broadcastPluginList();
        });
        ws.on('error', (err) => {
            console.error('[Solari WSS] WebSocket client connection error:', err.message); // Handle connection errors (Bug 15)
        });
        });
    };

    const candidatePorts = Array.isArray(CONSTANTS.WS_FALLBACK_PORTS) && CONSTANTS.WS_FALLBACK_PORTS.length > 0
        ? CONSTANTS.WS_FALLBACK_PORTS
        : [CONSTANTS.WS_PORT];

    const tryBindPort = (index = 0) => {
        if (index >= candidatePorts.length) {
            console.error('[Solari WSS] Failed to bind any WebSocket port from candidates:', candidatePorts.join(', '));
            wss = null;
            return;
        }

        const candidatePort = candidatePorts[index];
        const httpSrv = http.createServer((req, res) => {
            void handleSolariBridgeHttp(req, res);
        });
        const wsSrv = new WebSocket.Server({ server: httpSrv });

        const onStartupError = (err) => {
            if (err && err.code === 'EADDRINUSE') {
                console.warn(`[Solari WSS] Port ${candidatePort} is already in use (e.g. Discord Phoenix multi-account RPC). Trying fallback port...`);
                try { wsSrv.close(); } catch (_) { }
                try { httpSrv.close(); } catch (_) { }
                tryBindPort(index + 1);
            } else {
                console.error(`[Solari WSS] Failed to bind port ${candidatePort}:`, err ? err.message : 'unknown error');
            }
        };

        httpSrv.once('listening', () => {
            httpSrv.removeListener('error', onStartupError);
            activeWsPort = candidatePort;
            httpBridgeServer = httpSrv;
            wss = wsSrv;
            console.log(`[Solari Bridge] Listening on ws://${CONSTANTS.WS_HOST}:${activeWsPort} & http://${CONSTANTS.WS_HOST}:${activeWsPort}/api/sunbird/*`);
            attachWssHandlers(wsSrv);

            httpSrv.on('error', (err) => {
                console.error('[Solari HTTP Bridge] Server error:', err.message);
            });
            wsSrv.on('error', (err) => {
                console.error('[Solari WSS] Server error:', err.message);
            });
        });

        httpSrv.once('error', onStartupError);
        httpSrv.listen(candidatePort, CONSTANTS.WS_HOST);
    };

    tryBindPort(0);
}

// ===== SOLARIMANAGER IPC HANDLERS =====

ipcMain.handle('bd:get-runtime-status', async () => {
    const isConnected = !!solariManagerWsId;
    const discordRunning = isConnected ? true : await isDiscordRunning();
    return {
        active: isConnected,
        discordRunning: discordRunning
    };
});

ipcMain.handle('bd:toggle-plugin', async (event, { pluginName, enabled }) => {
    // Find the SolariManager client and forward the toggle command
    for (const [id, plugin] of connectedPlugins.entries()) {
        if (plugin.name === 'SolariManager' && plugin.ws && plugin.ws.readyState === 1 /* OPEN */) {
            try {
                plugin.ws.send(JSON.stringify({ type: 'plugin:toggle', pluginName, enabled }));
                console.log(`[BD Toggle] Sent toggle ${pluginName} = ${enabled}`);
                return { success: true };
            } catch (e) {
                console.error('[BD Toggle] Send error:', e);
                return { success: false, error: e.message };
            }
        }
    }
    return { success: false, error: 'SolariManager not connected' };
});

ipcMain.handle('bd:get-plugins', async () => {
    setupPluginWatcher();
    scanAndRegisterDynamicIPCHandlers();
    // Request fresh list from SolariManager if connected, else return cache
    for (const [id, plugin] of connectedPlugins.entries()) {
        if (plugin.name === 'SolariManager' && plugin.ws && plugin.ws.readyState === 1) {
            try {
                plugin.ws.send(JSON.stringify({ type: 'plugin:get_list' }));
            } catch (e) { /* ignore */ }
        }
    }
    return cachedBDPlugins;
});


function openAutoDetectSettings() {
    autoDetectWindow = WindowManager.createAutoDetectWindow(); // Delegate window creation (Bug 17)
}

function startAutoDetection() {
    if (autoDetectInterval) return;

    console.log('[Solari] Starting auto-detection...');
    const interval = global.ecoMode ? (CONSTANTS.PROCESS_CHECK_INTERVAL_ECO_MS || 10000) : CONSTANTS.PROCESS_CHECK_INTERVAL_MS;
    autoDetectInterval = setInterval(() => checkRunningProcesses(false), interval);
    checkRunningProcesses(true); // Run immediately with isFirstCheck=true
}

function stopAutoDetection() {
    if (autoDetectInterval) {
        clearInterval(autoDetectInterval);
        autoDetectInterval = null;
        currentDetectedProcess = null;
        currentDetectedWebsite = null;
        // v1.10 fix: Reset fail counter so it doesn't carry over on next toggle
        websiteCheckFailCount = 0;
        if (activeTasklistProcess) {
            try { activeTasklistProcess.kill(); } catch (e) { }
            activeTasklistProcess = null;
        }
        if (activeBrowserProcess) {
            try { activeBrowserProcess.kill(); } catch (e) { }
            activeBrowserProcess = null;
        }
        isProcessCheckRunning = false;
        isBrowserCheckRunning = false;
        // v1.12.0: Also clear the presence source state and notify renderer
        presenceSources.autoDetect.active = false;
        presenceSources.autoDetect.data = null;
        presenceSources.autoDetect.source = null;
        presenceSources.autoDetect.presetName = null;
        broadcastAutoDetectState();

        // CRITICAL FIX: Trigger updatePresence to clear the activity from Discord instantly
        updatePresence();

        console.log('[Solari] Auto-detection stopped');
    }
}

function checkRunningProcesses(isFirstCheck = false) {
    if (!autoDetectEnabled) return;
    if (autoDetectMappings.length === 0 && websiteMappings.length === 0) return;
    if (process.platform !== 'win32') return;

    // Check if we're in backoff mode due to repeated errors
    if (Date.now() < processCheckBackoffUntil) {
        return; // Skip this check, we're backing off
    }

    // Prevent concurrent tasklist calls (mutex)
    if (isProcessCheckRunning) {
        return; // Previous check still running
    }

    // First check browser window titles for website detection
    if (websiteMappings.length > 0) {
        checkBrowserWindowTitles(isFirstCheck);
    }

    // Then check running processes
    if (autoDetectMappings.length > 0) {
        isProcessCheckRunning = true; // Lock

        activeTasklistProcess = exec('tasklist /FO CSV /NH', { encoding: 'utf8', timeout: 5000, maxBuffer: CONSTANTS.EXEC_MAX_BUFFER }, (error, stdout, stderr) => {
            activeTasklistProcess = null;
            isProcessCheckRunning = false; // Unlock

            if (error) {
                processCheckErrorCount++;
                console.error('[Solari] Failed to get process list:', error);

                // If too many errors, enter backoff mode
                if (processCheckErrorCount >= CONSTANTS.MAX_PROCESS_CHECK_ERRORS) {
                    processCheckBackoffUntil = Date.now() + CONSTANTS.BACKOFF_DURATION_MS;
                    console.warn(`[Solari] Too many tasklist errors, backing off for ${CONSTANTS.BACKOFF_DURATION_MS / 1000}s`);
                    processCheckErrorCount = 0; // Reset for next cycle
                }
                return;
            }

            // Success! Reset error count
            processCheckErrorCount = 0;

            const lines = stdout.replace(/\r/g, '').split('\n');
            const runningProcesses = lines.map(line => {
                const parts = line.split('","');
                return parts[0] ? parts[0].replace(/"/g, '').toLowerCase().trim() : '';
            }).filter(Boolean); // Parse executable names correctly (Bug 16)

            let foundProcess = false;

            // Check each mapping
            for (const mapping of autoDetectMappings) {
                const processName = mapping.processName.toLowerCase().trim();
                if (runningProcesses.includes(processName)) {
                    foundProcess = true;
                    // Process found! Check if it's already the current one
                    if (currentDetectedProcess !== processName) {
                        currentDetectedProcess = processName;
                        currentDetectedPresetName = mapping.presetName; // Track for AFK disable
                        currentDetectedWebsite = null; // Process takes priority
                        console.log(`[Solari] Detected: ${processName} -> Preset: ${mapping.presetName}`);

                        // NEW LOGIC: Update consolidated state
                        const preset = presets.find(p => p.name === mapping.presetName);
                        if (preset) {
                            // Resolve Client ID from Identity
                            let finalClientId = preset.clientId;
                            // Check for linked identity by ID
                            if (!finalClientId && preset.identityId && identities) {
                                const identity = identities.find(i => i.id === preset.identityId);
                                if (identity) finalClientId = identity.clientId;
                            }
                            // Check for linked identity by Name (Fallback)
                            if (!finalClientId && identities) {
                                const idName = identities.find(i => i.name && i.name.toLowerCase() === preset.name.toLowerCase());
                                if (idName) finalClientId = idName.clientId;
                            }

                            // Build buttons array from preset fields (same as loadPresetActivity)
                            const buttons = [];
                            if (preset.button1Label && preset.button1Url) {
                                buttons.push({ label: preset.button1Label, url: preset.button1Url });
                            }
                            if (preset.button2Label && preset.button2Url) {
                                buttons.push({ label: preset.button2Label, url: preset.button2Url });
                            }

                            const activity = {
                                type: preset.type || 0,
                                details: preset.details || 'Playing',
                                detailsUrl: preset.detailsUrl || undefined,
                                state: preset.state || undefined, // Don't fallback to preset name
                                stateUrl: preset.stateUrl || undefined,
                                largeImageKey: preset.largeImageKey,
                                largeImageText: preset.largeImageText,
                                largeImageLink: preset.largeImageLink || undefined,
                                smallImageKey: preset.smallImageKey,
                                smallImageText: preset.smallImageText,
                                smallImageLink: preset.smallImageLink || undefined,
                                buttons: buttons.length > 0 ? buttons : undefined,
                                partyCurrent: preset.partyCurrent > 0 ? preset.partyCurrent : undefined,
                                partyMax: preset.partyMax > 0 ? preset.partyMax : undefined,
                                timestampMode: preset.timestampMode || 'normal',
                                customTimestamp: preset.customTimestamp || null,
                                useEndTimestamp: preset.useEndTimestamp || false,
                                clientId: finalClientId // Use resolved ID
                            };

                            // Update autoDetect source
                            presenceSources.autoDetect.active = true;
                            presenceSources.autoDetect.data = activity;
                            presenceSources.autoDetect.source = 'process';
                            presenceSources.autoDetect.clientId = finalClientId;
                            presenceSources.autoDetect.presetName = preset.name;
                            broadcastAutoDetectState();

                            updatePresence();
                        }
                    } else {
                        // Process is still same, check if we need to "renew" presence
                        // (e.g. if extension was cleared, process should take over again immediately)
                        if (presenceSources.autoDetect.source === 'process' && !presenceSources.autoDetect.active) {
                            presenceSources.autoDetect.active = true;
                            updatePresence();
                        }
                    }
                    return; // Found a match, stop checking
                }
            }

            // No mapped process found
            if (!foundProcess) {
                const wasProcessActive = currentDetectedProcess !== null;
                currentDetectedProcess = null;
                currentDetectedPresetName = null;

                // If we also don't have a website active, clear the autoDetect state
                if (currentDetectedWebsite === null) {
                    // Force clear if we were tracking a process OR if we think we are active but shouldn't be
                    if (presenceSources.autoDetect.source === 'process' || presenceSources.autoDetect.active) {
                        console.log('[Solari] Process closed. Clearing auto-detect state.');
                        presenceSources.autoDetect.active = false;
                        presenceSources.autoDetect.data = null;
                        presenceSources.autoDetect.source = null;
                        presenceSources.autoDetect.presetName = null;
                        broadcastAutoDetectState();

                        updatePresence();
                    }
                }

                // Note: If website IS active, checkBrowserWindowTitles will handle keeping it alive
                // or clearing it if that also closes. We don't need complex fallback logic here anymore
                // because updatePresence() automatically falls back to defaultFallback if autoDetect becomes inactive.
            }

            // Detect shutdown/startup edge case
            else if (isFirstCheck && currentDetectedProcess === null && currentDetectedWebsite === null) {
                // Just ensure we're clear
                updatePresence();
            }
        });
    } else if (isFirstCheck && websiteMappings.length === 0) {
        // No App mappings and no website mappings on startup
        updatePresence();
    }
}

// Website Monitor (Backwards compatibility mode for non-extension users)
// (Note: Extension data always overrides this via priority system)
function checkBrowserWindowTitles(isFirstCheck = false) {
    if (process.platform !== 'win32') return;

    // Skip website detection if user has chosen to use extension instead
    if (useExtensionForWeb) {
        // Clear any existing website detection state
        if (presenceSources.autoDetect.source === 'website') {
            presenceSources.autoDetect.active = false;
            presenceSources.autoDetect.data = null;
            presenceSources.autoDetect.source = null;
            presenceSources.autoDetect.presetName = null;
            broadcastAutoDetectState();
        }
        return;
    }

    if (isBrowserCheckRunning || Date.now() < processCheckBackoffUntil) return;

    // v1.11.1: Optimized - tasklist /V is much lighter than powershell
    const tasklistCommand = `tasklist /V /FI "STATUS eq running" /FO CSV /NH | findstr /I "brave chrome firefox msedge opera"`;
    isBrowserCheckRunning = true;

    activeBrowserProcess = exec(tasklistCommand, { encoding: 'utf8', timeout: 5000, maxBuffer: CONSTANTS.EXEC_MAX_BUFFER }, (error, stdout, stderr) => {
        activeBrowserProcess = null;
        isBrowserCheckRunning = false;
        let shouldClear = false;
        let foundWebsite = false;
        let matchedMapping = null;

        // 1. Check Execution Validity
        if (error || !stdout) {
            shouldClear = true;
        } else {
            // 2. Check Content Match
            const windowTitles = stdout.toLowerCase();
            for (const mapping of websiteMappings) {
                const keyword = mapping.keyword.toLowerCase();
                if (windowTitles.includes(keyword)) {
                    foundWebsite = true;
                    matchedMapping = mapping;
                    break; // Stop on first match
                }
            }
            if (!foundWebsite) shouldClear = true;
        }

        // 3. Handle Match Found (Success)
        if (foundWebsite && matchedMapping) {
            websiteCheckFailCount = 0; // Reset fail counter immediately on success

            // PRIORITY CHECK: If a process is already detected, it takes precedence.
            // Do NOT overwrite the App presence with the Website presence.
            if (currentDetectedProcess !== null) {
                // We reset the fail count (because site IS there), but we don't apply it.
                return;
            }

            // Apply Update
            if (presenceSources.autoDetect.presetName !== matchedMapping.presetName) {
                console.log(`[Solari-Monitor] Website detected: "${matchedMapping.keyword}" -> Preset: ${matchedMapping.presetName}`);

                const preset = presets.find(p => p.name === matchedMapping.presetName);
                if (preset) {
                    // Build buttons array from preset fields (same as loadPresetActivity)
                    const buttons = [];
                    if (preset.button1Label && preset.button1Url) {
                        buttons.push({ label: preset.button1Label, url: preset.button1Url });
                    }
                    if (preset.button2Label && preset.button2Url) {
                        buttons.push({ label: preset.button2Label, url: preset.button2Url });
                    }

                    // Build Basic Activity
                    const activity = {
                        type: preset.type || 0,
                        details: preset.details || 'Browsing',
                        detailsUrl: preset.detailsUrl || undefined,
                        state: preset.state || undefined, // Don't fallback to keyword
                        stateUrl: preset.stateUrl || undefined,
                        largeImageKey: preset.largeImageKey,
                        largeImageText: preset.largeImageText,
                        largeImageLink: preset.largeImageLink || undefined,
                        smallImageKey: preset.smallImageKey,
                        smallImageText: preset.smallImageText,
                        smallImageLink: preset.smallImageLink || undefined,
                        buttons: buttons.length > 0 ? buttons : undefined,
                        partyCurrent: preset.partyCurrent > 0 ? preset.partyCurrent : undefined,
                        partyMax: preset.partyMax > 0 ? preset.partyMax : undefined,
                        timestampMode: preset.timestampMode || 'normal',
                        customTimestamp: preset.customTimestamp || null,
                        useEndTimestamp: preset.useEndTimestamp || false,
                        clientId: preset.clientId
                    };

                    presenceSources.autoDetect.active = true;
                    presenceSources.autoDetect.data = activity;
                    presenceSources.autoDetect.source = 'website';
                    presenceSources.autoDetect.clientId = preset.clientId;
                    presenceSources.autoDetect.presetName = preset.name;
                    broadcastAutoDetectState();

                    // CRITICAL FIX: Update control variable so Process Monitor knows we are active
                    currentDetectedWebsite = matchedMapping.keyword;

                    updatePresence();
                }
            }
            return;
        }

        // 4. Handle Clear (Fail) with Debounce
        if (shouldClear) {
            websiteCheckFailCount++;
            // Wait for consecutive failures before clearing (v1.10: uses constant)
            if (websiteCheckFailCount < CONSTANTS.WEBSITE_FAIL_THRESHOLD) {
                return;
            }

            // Confirmed Failure - Proceed to Clear
            const wasWebsiteActive = currentDetectedWebsite !== null || presenceSources.autoDetect.source === 'website';

            if (wasWebsiteActive) {
                console.log('[Solari-Monitor] Website check failed (confirmed 3x). Clearing website state.');

                presenceSources.autoDetect.active = false;
                presenceSources.autoDetect.data = null;
                presenceSources.autoDetect.source = null;
                presenceSources.autoDetect.presetName = null;
                broadcastAutoDetectState();

                currentDetectedWebsite = null;
                if (currentDetectedProcess === null) {
                    currentAutoDetectPreset = null;
                }

                // Fallback Logic
                if (currentDetectedProcess === null) {
                    if (fallbackPresetIndex === -2) {
                        console.log('[Solari] Fallback: Disabling RPC');
                        currentActivity = {};
                        if (rpcClient && rpcConnected) rpcClient.clearActivity();
                        sendToMainWindow('preset-auto-loaded', '🚫 RPC Desativada');
                    } else if (fallbackPresetIndex >= 0 && presets[fallbackPresetIndex]) {
                        const fallbackPreset = presets[fallbackPresetIndex];
                        console.log(`[Solari] Fallback: Loading preset ${fallbackPreset.name}`);
                        loadPresetActivity(fallbackPreset);
                        sendToMainWindow('preset-auto-loaded', `Padrão: ${fallbackPreset.name}`);
                    } else {
                        currentActivity = {};
                        if (rpcClient && rpcConnected) rpcClient.clearActivity();
                    }
                }

                // Final update call to sync everything
                updatePresence();
            }
        }
    });
}

function parseTimeToSeconds(str) {
    if (!str) return 0;
    str = String(str).trim();
    if (!str) return 0;

    if (/^\d+$/.test(str)) {
        return parseInt(str, 10);
    }

    const parts = str.split(':');
    if (parts.length === 2) {
        const min = parseInt(parts[0], 10) || 0;
        const sec = parseInt(parts[1], 10) || 0;
        return (min * 60) + sec;
    } else if (parts.length === 3) {
        const hr = parseInt(parts[0], 10) || 0;
        const min = parseInt(parts[1], 10) || 0;
        const sec = parseInt(parts[2], 10) || 0;
        return (hr * 3600) + (min * 60) + sec;
    }
    return 0;
}

function buildActivityFromPreset(preset) {
    // Resolve Client ID from Identity (Bug 19)
    let finalClientId = preset.clientId;
    if (!finalClientId && preset.identityId && identities) {
        const identity = identities.find(i => i.id === preset.identityId);
        if (identity) finalClientId = identity.clientId;
    }
    if (!finalClientId && identities) {
        const idName = identities.find(i => i.name && i.name.toLowerCase() === preset.name.toLowerCase());
        if (idName) finalClientId = idName.clientId;
    }

    // Build buttons array
    const buttons = [];
    if (preset.button1Label && preset.button1Url) {
        buttons.push({ label: preset.button1Label, url: preset.button1Url });
    }
    if (preset.button2Label && preset.button2Url) {
        buttons.push({ label: preset.button2Label, url: preset.button2Url });
    }

    let startTimestamp = undefined;
    let endTimestamp = undefined;
    if (preset.useProgressBar) {
        const currentSecs = parseTimeToSeconds(preset.progressCurrent);
        const totalSecs = parseTimeToSeconds(preset.progressTotal);
        if (totalSecs > 0) {
            const now = Date.now();
            startTimestamp = now - (currentSecs * 1000);
            endTimestamp = startTimestamp + (totalSecs * 1000);
        }
    }

    return {
        type: preset.type !== undefined ? preset.type : (preset.activityType !== undefined ? preset.activityType : 0),
        details: preset.details || undefined,
        detailsUrl: preset.detailsUrl || undefined,
        state: preset.state || undefined,
        stateUrl: preset.stateUrl || undefined,
        largeImageKey: preset.largeImageKey || undefined,
        largeImageText: preset.largeImageText || undefined,
        largeImageLink: preset.largeImageLink || undefined,
        smallImageKey: preset.smallImageKey || undefined,
        smallImageText: preset.smallImageText || undefined,
        smallImageLink: preset.smallImageLink || undefined,
        buttons: buttons.length > 0 ? buttons : undefined,
        partyCurrent: preset.partyCurrent > 0 ? preset.partyCurrent : undefined,
        partyMax: preset.partyMax > 0 ? preset.partyMax : undefined,
        timestampMode: preset.timestampMode || 'normal',
        customTimestamp: preset.customTimestamp || null,
        useEndTimestamp: preset.useEndTimestamp || false,
        useProgressBar: preset.useProgressBar || false,
        progressCurrent: preset.progressCurrent || '',
        progressTotal: preset.progressTotal || '',
        startTimestamp: startTimestamp,
        endTimestamp: endTimestamp,
        instance: false,
        clientId: finalClientId
    };
}

function loadPresetActivity(preset, isManual = false) {
    // v1.10 fix: Guard against undefined/null preset
    if (!preset) {
        console.warn('[Solari] loadPresetActivity called with null/undefined preset — ignoring');
        return;
    }

    const activity = buildActivityFromPreset(preset);
    const finalClientId = activity.clientId;

    if (CONSTANTS.DEBUG_MODE) console.log(`[Solari] Loading preset "${preset.name}" with Client ID: ${finalClientId}`);

    // If Manual Mode (Tray), update state listeners
    if (isManual) {
        presenceSources.manualPreset.active = true;
        presenceSources.manualPreset.data = activity;
        presenceSources.manualPreset.clientId = finalClientId;
        presenceSources.manualPreset.presetName = preset.name;
        sendToMainWindow('manual-mode-changed', true);
    }

    setActivity(activity, finalClientId); // Pass clientId explicitly 2nd arg
}

function refreshActivePresetPresence(presetName, updatedPreset) {
    if (!updatedPreset) return;

    let presenceChanged = false;

    // 1. Resolve final Client ID
    let finalClientId = updatedPreset.clientId;
    if (!finalClientId && updatedPreset.identityId && identities) {
        const identity = identities.find(i => i.id === updatedPreset.identityId);
        if (identity) finalClientId = identity.clientId;
    }
    if (!finalClientId && identities) {
        const idName = identities.find(i => i.name && i.name.toLowerCase() === updatedPreset.name.toLowerCase());
        if (idName) finalClientId = idName.clientId;
    }

    // Build buttons
    const buttons = [];
    if (updatedPreset.button1Label && updatedPreset.button1Url) {
        buttons.push({ label: updatedPreset.button1Label, url: updatedPreset.button1Url });
    }
    if (updatedPreset.button2Label && updatedPreset.button2Url) {
        buttons.push({ label: updatedPreset.button2Label, url: updatedPreset.button2Url });
    }

    let startTimestamp = undefined;
    let endTimestamp = undefined;
    if (updatedPreset.useProgressBar) {
        const currentSecs = parseTimeToSeconds(updatedPreset.progressCurrent);
        const totalSecs = parseTimeToSeconds(updatedPreset.progressTotal);
        if (totalSecs > 0) {
            const now = Date.now();
            startTimestamp = now - (currentSecs * 1000);
            endTimestamp = startTimestamp + (totalSecs * 1000);
        }
    }

    const activity = {
        type: updatedPreset.type || 0,
        details: updatedPreset.details || undefined,
        detailsUrl: updatedPreset.detailsUrl || undefined,
        state: updatedPreset.state || undefined,
        stateUrl: updatedPreset.stateUrl || undefined,
        largeImageKey: updatedPreset.largeImageKey || undefined,
        largeImageText: updatedPreset.largeImageText || undefined,
        largeImageLink: updatedPreset.largeImageLink || undefined,
        smallImageKey: updatedPreset.smallImageKey || undefined,
        smallImageText: updatedPreset.smallImageText || undefined,
        smallImageLink: updatedPreset.smallImageLink || undefined,
        buttons: buttons.length > 0 ? buttons : undefined,
        partyCurrent: updatedPreset.partyCurrent > 0 ? updatedPreset.partyCurrent : undefined,
        partyMax: updatedPreset.partyMax > 0 ? updatedPreset.partyMax : undefined,
        timestampMode: updatedPreset.timestampMode || 'normal',
        customTimestamp: updatedPreset.customTimestamp || null,
        useEndTimestamp: updatedPreset.useEndTimestamp || false,
        useProgressBar: updatedPreset.useProgressBar || false,
        progressCurrent: updatedPreset.progressCurrent || '',
        progressTotal: updatedPreset.progressTotal || '',
        startTimestamp: startTimestamp,
        endTimestamp: endTimestamp,
        clientId: finalClientId
    };

    // 2. Check manualPreset
    if (presenceSources.manualPreset.active && presenceSources.manualPreset.presetName === presetName) {
        presenceSources.manualPreset.data = activity;
        presenceSources.manualPreset.clientId = finalClientId;
        presenceSources.manualPreset.presetName = updatedPreset.name;
        presenceChanged = true;
    }

    // 3. Check autoDetect
    if (presenceSources.autoDetect.active && presenceSources.autoDetect.presetName === presetName) {
        presenceSources.autoDetect.data = activity;
        presenceSources.autoDetect.clientId = finalClientId;
        presenceSources.autoDetect.presetName = updatedPreset.name;
        presenceChanged = true;
    }

    if (presenceChanged) {
        console.log(`[Solari] Active preset "${presetName}" was updated. Refreshing RPC presence silently.`);
        updatePresence();
    }
}

// Auto-detection IPC handlers
ipcMain.on('open-autodetect-settings', () => {
    openAutoDetectSettings();
});

ipcMain.on('toggle-autodetect', (event, enabled) => {
    autoDetectEnabled = enabled;
    saveData();

    if (enabled) {
        startAutoDetection();
    } else {
        stopAutoDetection();
    }
});

ipcMain.on('get-autodetect-data', (event) => {
    event.reply('autodetect-data-loaded', {
        presets: presets,
        mappings: autoDetectMappings,
        websiteMappings: websiteMappings,
        fallbackPresetIndex: fallbackPresetIndex,
        useExtensionForWeb: useExtensionForWeb
    });
});

ipcMain.on('save-website-mappings', (event, mappings) => {
    websiteMappings = mappings;
    saveData();
    console.log('[Solari] Website mappings saved:', mappings);
});

ipcMain.on('save-autodetect-mappings', (event, mappings) => {
    autoDetectMappings = mappings;
    saveData();
    console.log('[Solari] Auto-detect mappings saved:', mappings);
});

ipcMain.on('save-fallback-preset', (event, index) => {
    fallbackPresetIndex = index;
    saveData();
    console.log('[Solari] Fallback preset saved:', index >= 0 ? presets[index]?.name : 'None');
});

ipcMain.on('set-use-extension-for-web', (event, useExtension) => {
    useExtensionForWeb = useExtension;
    saveData();
    console.log('[Solari] Use extension for web set to:', useExtension);

    // If switching to extension mode, clear any existing autoDetect website state
    if (useExtension && presenceSources.autoDetect.source === 'website') {
        presenceSources.autoDetect.active = false;
        presenceSources.autoDetect.data = null;
        presenceSources.autoDetect.source = null;
        presenceSources.autoDetect.presetName = null;
        broadcastAutoDetectState();
    }
    // If switching to autoDetect mode, clear any existing extension state
    if (!useExtension && presenceSources.browserExtension.active) {
        presenceSources.browserExtension.active = false;
        presenceSources.browserExtension.data = null;
        presenceSources.browserExtension.platform = null;
    }
    updatePresence();
});

ipcMain.handle('get-client-id', () => clientId);

ipcMain.on('set-client-id', async (event, newClientId) => {
    const labels = getLabels();
    clientId = newClientId;
    saveData();
    console.log('[Solari] Client ID updated to:', newClientId);
    
    // Switch RPC connection immediately!
    switchRpcClient(newClientId).catch(err => {
        console.error('[Solari] Error switching RPC Client ID on set-client-id:', err.message);
    });

    const displayId = (newClientId && newClientId.length >= 5) 
        ? '*'.repeat(newClientId.length - 5) + newClientId.slice(-5) 
        : (newClientId || '');
    await showRendererDialog({
        type: 'info',
        title: labels.clientIdUpdated,
        message: `${labels.clientIdMessage}\n${displayId}`,
        detail: '' // Applied instantly, no restart required!
    });
});

// ===== END AUTO-DETECTION =====

// ===== GLOBAL SHORTCUTS HANDLER =====

// P2-BUG-01: Removed duplicate SoundBoard IPC handlers (get-sounds, get-settings, get-categories, get-history)
// These are already registered at lines ~4130-4290. The removeHandler+handle pattern here was causing unnecessary re-registration.

function getSoundServerPort() {
    if (!soundServer) return 6465; // default fallback
    return soundServer.port;
}

function getSoundServerToken() {
    return soundboardToken;
}

// IPC handler for sound server port
ipcMain.removeHandler('soundboard:get-server-port');
ipcMain.handle('soundboard:get-server-port', async () => {
    ensureSoundSystemInitialized();
    if (!soundServer) return 6465; // default fallback
    return soundServer.port;
});

// IPC handler for sound server token
ipcMain.handle('soundboard:get-server-token', async () => {
    return soundboardToken;
});

// IPC handler for direct sound data (bypasses HTTP server)
ipcMain.removeHandler('soundboard:get-sound-data');
ipcMain.handle('soundboard:get-sound-data', async (event, soundId) => {
    ensureSoundSystemInitialized();
    if (!soundBoard) {
        console.error('[SoundBoard IPC] get-sound-data: soundBoard is null');
        return null;
    }
    const sound = soundBoard.getSoundById(soundId);
    if (!sound) {
        console.error(`[SoundBoard IPC] get-sound-data: Sound not found by ID: ${soundId}`);
        console.error(`[SoundBoard IPC] Total sounds: ${soundBoard.sounds.length}, IDs: ${soundBoard.sounds.slice(0, 5).map(s => s.id).join(', ')}`);
        return null;
    }
    if (!fs.existsSync(sound.path)) {
        console.error(`[SoundBoard IPC] get-sound-data: File missing: ${sound.path}`);
        return null;
    }
    try {
        const data = fs.readFileSync(sound.path);
        if (CONSTANTS.DEBUG_MODE) console.log(`[SoundBoard IPC] get-sound-data: Serving ${sound.name} (${data.length} bytes)`);
        return data;
    } catch (e) {
        console.error(`[SoundBoard IPC] get-sound-data error:`, e);
        return null;
    }
});

// IPC handler for re-registering shortcuts after sound update
ipcMain.handle('soundboard:refresh-shortcuts', () => {
    if (soundBoard) {
        soundBoard.initializeShortcuts((soundId) => handleShortcutPlay(soundId));
    }
    return { success: true };
});

ipcMain.handle('soundboard:register-hotkey', (event, soundId, accelerator) => {
    if (!soundBoard) return { success: false, error: 'SoundBoard not initialized' };

    // Ensure playCallback is set before registering
    if (!soundBoard.playCallback) {
        soundBoard.playCallback = handleShortcutPlay;
    }

    const success = soundBoard.registerShortcut(soundId, accelerator);
    if (success) saveData(); // Persist shortcut change
    return { success };
});

ipcMain.handle('soundboard:unregister-hotkey', (event, soundId) => {
    if (!soundBoard) return { success: false, error: 'SoundBoard not initialized' };
    const success = soundBoard.unregisterShortcut(soundId);
    if (success) saveData(); // Persist change
    return { success };
});

// soundboard:pick-file handler is defined earlier in the file (see line ~1610)
// ===== END GLOBAL SHORTCUTS =====

// Show Administrator Mode warning ONLY when Solari is not elevated AND Discord is running elevated
function checkAdminStatus() {
    // Skip if user chose not to be reminded
    if (appSettings.dontRemindAdmin) {
        console.log('[Solari] Admin warning disabled by user preference');
        return;
    }

    if (process.platform !== 'win32') return;

    const psScript = [
        "$isSelfAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
        "if ($isSelfAdmin) { Write-Output 'SELF_ADMIN'; exit 0 }",
        "$procs = @(Get-Process -Name @('Discord','DiscordPTB','DiscordCanary','DiscordDevelopment') -ErrorAction SilentlyContinue)",
        "if ($procs.Count -eq 0) { Write-Output 'NO_DISCORD'; exit 0 }",
        "$accessible = $false",
        "$deniedAlive = 0",
        "foreach ($p in $procs) {",
        "  $h = $null",
        "  try { $h = $p.Handle } catch {}",
        "  if ($null -ne $h) { $accessible = $true; break }",
        "  if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { $deniedAlive++ }",
        "}",
        "if (-not $accessible -and $deniedAlive -gt 0) { Write-Output 'DISCORD_ADMIN' } else { Write-Output 'DISCORD_NOT_ADMIN' }"
    ].join('; ');

    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
        if (error) {
            console.log('[Solari] Admin elevation check skipped:', error.message);
            return;
        }

        const status = String(stdout || '').trim();
        if (status !== 'DISCORD_ADMIN') {
            console.log(`[Solari] Admin warning not needed (status=${status || 'UNKNOWN'})`);
            return;
        }

        console.log('[Solari] Discord is running as Administrator while Solari is not — showing elevation warning.');

        const adminWarning = {
            en: {
                title: '⚠️ Administrator Mode',
                message: 'Discord is running as Administrator',
                detail: 'Discord was detected running as Administrator while Solari is not. Rich Presence may not work properly without matching privileges.\n\nTo fix this, close Solari and run it as Administrator (right-click → Run as administrator), or disable Administrator mode on Discord.',
                dontRemind: "Don't remind again"
            },
            pt: {
                title: '⚠️ Modo Administrador',
                message: 'O Discord está executando como Administrador',
                detail: 'O Discord foi detectado em modo Administrador enquanto o Solari não está. O Rich Presence pode não funcionar corretamente sem o mesmo nível de permissão.\n\nPara corrigir, feche o Solari e execute-o como Administrador (clique direito → Executar como administrador), ou desative o modo Administrador no Discord.',
                dontRemind: 'Não lembrar novamente'
            },
            es: {
                title: '⚠️ Modo Administrador',
                message: 'Discord se está ejecutando como Administrador',
                detail: 'Se detectó que Discord se ejecuta como Administrador mientras Solari no lo está. El Rich Presence puede no funcionar correctamente sin los mismos permisos.\n\nPara corregirlo, cierra Solari y ejecútalo como Administrador (clic derecho → Ejecutar como administrador), o desactiva el modo Administrador en Discord.',
                dontRemind: 'No volver a recordar'
            },
            de: {
                title: '⚠️ Administratormodus',
                message: 'Discord läuft als Administrator',
                detail: 'Discord wurde im Administratormodus erkannt, während Solari nicht als Administrator läuft. Rich Presence funktioniert möglicherweise nicht korrekt ohne gleiche Rechte.\n\nBeende Solari und starte es als Administrator (Rechtsklick → Als Administrator ausführen), oder deaktiviere den Administratormodus in Discord.',
                dontRemind: 'Nicht mehr erinnern'
            }
        };

        const lang = appSettings.language === 'pt-BR' ? 'pt'
            : (appSettings.language === 'es' ? 'es'
                : (appSettings.language === 'de' ? 'de' : 'en'));
        const warning = adminWarning[lang];

        showRendererDialog({
            type: 'warning',
            title: warning.title,
            message: warning.message,
            detail: warning.detail,
            buttons: ['OK'],
            checkboxLabel: warning.dontRemind,
            checkboxChecked: false
        }).then((result) => {
            if (result && result.checkboxChecked) {
                appSettings.dontRemindAdmin = true;
                saveData();
                console.log('[Solari] User chose not to be reminded about admin mode');
            }
        });
    });
}

// App Ready
app.whenReady().then(async () => {
    const _startupBegin = Date.now(); // v1.10: Startup timing

    // Check if starting hidden (auto-start with --hidden flag)
    const launchedWithHidden = process.argv.includes('--hidden');

    // ── Initialize WindowManager ─────────────────────────────────────────────
    // WindowManager needs the icon path (resolved after app is ready)
    WindowManager.init(ICON_PATH);

    // Show Splash Screen IMMEDIATELY (Unless hidden)
    if (!launchedWithHidden) {
        createSplashWindow();
    } else {
        console.log('[Solari] Starting hidden (auto-launch detected), skipping initial splash render');
    }

    // DataManager needs references to the mutable global state so it can
    // read/write the same variables the rest of index.js uses.
    const _sharedStore = {
        get defaultActivity() { return defaultActivity; },
        set defaultActivity(v) { defaultActivity = v; },
        get presets() { return presets; },
        set presets(v) { presets = v; },
        get lastFormState() { return lastFormState; },
        set lastFormState(v) { lastFormState = v; },
        get blockedPlugins() { return blockedPlugins; },
        set blockedPlugins(v) { blockedPlugins = v; },
        get appSettings() { return appSettings; },
        set appSettings(v) { appSettings = v; },
        get autoDetectEnabled() { return autoDetectEnabled; },
        set autoDetectEnabled(v) { autoDetectEnabled = v; },
        get autoDetectMappings() { return autoDetectMappings; },
        set autoDetectMappings(v) { autoDetectMappings = v; },
        get websiteMappings() { return websiteMappings; },
        set websiteMappings(v) { websiteMappings = v; },
        get fallbackPresetIndex() { return fallbackPresetIndex; },
        set fallbackPresetIndex(v) { fallbackPresetIndex = v; },
        get useExtensionForWeb() { return useExtensionForWeb; },
        set useExtensionForWeb(v) { useExtensionForWeb = v; },
        get clientId() { return clientId; },
        set clientId(v) { clientId = v; },
        get identities() { return identities; },
        set identities(v) { identities = v; },
        get prioritySettings() { return prioritySettings; },
        set prioritySettings(v) { prioritySettings = v; },
        get multiRpcSettings() { return multiRpcSettings; },
        set multiRpcSettings(v) { multiRpcSettings = v; },
        get setupCompleted() { return setupCompleted; },
        set setupCompleted(v) { setupCompleted = v; },
        get lastSeenVersion() { return lastSeenVersion; },
        set lastSeenVersion(v) { lastSeenVersion = v; },
        get hwMonitorEnabled() { return hwMonitorEnabled; },
        set hwMonitorEnabled(v) { hwMonitorEnabled = v; },
        get hwMonitorSettings() { return hwMonitorSettings; },
        set hwMonitorSettings(v) { hwMonitorSettings = v; },
        get solariNotesSettings() { return solariNotesSettings; },
        set solariNotesSettings(v) { solariNotesSettings = v; },
        get systemAFKSettings() { return systemAFKSettings; },
        set systemAFKSettings(v) { systemAFKSettings = v; },
        get trackingUserId() { return trackingUserId; },
        set trackingUserId(v) { trackingUserId = v; },
        get soundBoard() { return soundBoard; },
        // HW Monitor
        get hwMonitorInterval() { return hwMonitorInterval; },
        set hwMonitorInterval(v) { hwMonitorInterval = v; },
        get latestHwStats() { return latestHwStats; },
        set latestHwStats(v) { latestHwStats = v; },
        get hwGpuAvailable() { return hwGpuAvailable; },
        set hwGpuAvailable(v) { hwGpuAvailable = v; },
        get identities() { return identities; },
        set identities(v) { identities = v; },
        get globalAppName() { return globalAppName; },
        set globalAppName(v) { globalAppName = v; },
        get rpcConnected() { return rpcConnected; },
        get isEnabled() { return isEnabled; },
        get spotifyClientId() { return spotifyClientId; },
        set spotifyClientId(v) { spotifyClientId = v; },
        get spotifyTokens() { return spotifyTokens; },
        set spotifyTokens(v) { spotifyTokens = v; },
        get extensionStats() { return extensionStats; },
        set extensionStats(v) { extensionStats = v; },
        get discordUserId() { return rpcClient && rpcClient.user ? rpcClient.user.id : null; },
    };

    DataManager.init(_sharedStore, { app, path, fs, CONSTANTS }, (data) => {
        // Side-effects that must run after data is loaded
        applyAppSettings();
        if (hwMonitorEnabled) setTimeout(() => startHWMonitor(), 3000);
    });

    HWMonitor.init(_sharedStore, {
        CONSTANTS,
        saveData,
        updatePresence,
        getMainWindow: () => mainWindow
    });
    // ── End Manager Init ─────────────────────────────────────────────────────

    // Phase 2: Load settings (blocking disk read, but splash is already visible now)
    const _loadStart = Date.now();
    loadData();
    if (!appSettings.firstRunAt || appSettings.firstRunAt <= 0) {
        appSettings.firstRunAt = Date.now();
        saveData();
    }
    console.log(`[Solari] Phase 2 (loadData): ${Date.now() - _loadStart}ms`);


    let updatedPlugins = [];
    const shouldStartHidden = appSettings.startMinimized && appSettings.startWithWindows && launchedWithHidden;

    if (!shouldStartHidden) {
        // Phase 3: Check for app updates (if enabled; fast delta check in packaged mode)
        if (appSettings.autoCheckAppUpdates) {
            const willRestart = await checkUpdateViaSplash();
            if (willRestart) return; // App will restart via delta relaunch or electron-updater
        }

        // Phase 4: Transition directly to loading (plugin updates run in background after window shows)
        sendSplashStatus('loading', 'Starting Solari...');
    } else {
        // If we found out AFTER loading settings that we actually SHOULD be hidden,
        // and a splash was somehow created, destroy it.
        if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.close();
        }
        // Hidden auto-start must still check & stage updates in background so long-time users never get stuck
        if (appSettings.autoCheckAppUpdates) {
            setTimeout(() => {
                UpdateManager.checkAndStageUpdateInBackground().catch((err) => {
                    console.warn('[Solari] Hidden startup background update check failed:', err.message);
                });
            }, 15000);
        }
    }

    // Periodic background update check every 4 hours for always-on instances
    if (appSettings.autoCheckAppUpdates && !backgroundUpdateInterval) {
        backgroundUpdateInterval = setInterval(() => {
            if (!appSettings.autoCheckAppUpdates) return;
            UpdateManager.checkAndStageUpdateInBackground().catch((err) => {
                console.warn('[Solari] Periodic background update check failed:', err.message);
            });
        }, 4 * 60 * 60 * 1000);
    }

    // Phase 5: Create main window FIRST so renderer parses index.html in parallel with RPC/WS startup
    createWindow();
    createTray();

    // Register Local App Shortcut for DevTools (Moved to renderer via IPC for more reliable capture)
    ipcMain.on('toggle-devtools', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.toggleDevTools();
        }
    });

    // Show main window when it finishes loading (and close splash)
    mainWindow.webContents.on('did-finish-load', () => {
        if (typeof global.__SOLARI_MARK_BOOT_HEALTHY__ === 'function') {
            global.__SOLARI_MARK_BOOT_HEALTHY__();
        }
        if (!shouldStartHidden) {
            mainWindow.show();
        } else {
            console.log('[Solari] Window loaded but staying hidden (auto-start)');
        }

        const totalMs = global.__SOLARI_PROCESS_START_MS__
            ? Date.now() - global.__SOLARI_PROCESS_START_MS__
            : Date.now() - _startupBegin;
        console.log(`[Solari Perf] process->show: ${totalMs}ms (index->show: ${Date.now() - _startupBegin}ms)`);

        // v1.12.0 FIX: Send last known app name immediately on window load
        // This prevents the "Discord App" placeholder from appearing while RPC connects
        if (globalAppName && globalAppName !== 'Discord App') {
            console.log('[Solari] Sending cached app name to renderer:', globalAppName);
            mainWindow.webContents.send('app-name-loaded', globalAppName);
        }

        // Close splash if it exists
        if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.close();
        }

        // Show changelog if this is a new version
        setTimeout(() => showChangelog(), 1500);

        // Show gentle GitHub Star modal once after 3 days of usage (never on hidden startup or during setup)
        const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
        if (
            !shouldStartHidden &&
            setupCompleted &&
            !appSettings.starModalDismissed &&
            Date.now() >= (appSettings.starModalRemindAt || 0) &&
            appSettings.firstRunAt > 0 &&
            (Date.now() - appSettings.firstRunAt) >= THREE_DAYS_MS
        ) {
            setTimeout(() => {
                if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
                    mainWindow.webContents.send('show-github-star-modal');
                }
            }, 25000);
        }

        // Re-send current RPC status to catch any missed events during page load
        setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('rpc-status', getRpcStatusPayload({
                    reconnecting: !rpcConnected
                }));
            }
        }, 500);

        // Non-blocking background plugin updates after main window is visible
        if (appSettings.autoCheckPluginUpdates) {
            setTimeout(() => {
                updatePluginsViaSplash({ silentSplash: true }).then((plugins) => {
                    if (plugins && plugins.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.webContents.send('plugins-updated', plugins);
                    }
                }).catch(() => { });
            }, 2500);
        }
    });

    initializeDiscordRPC();
    initializeWebSocketServer();

    // Fetch app name from Discord API early so preview shows real name even when RPC is disconnected
    if (clientId) {
        const https = require('https');
        const fetchUrl = `https://discord.com/api/v10/applications/${clientId}/rpc`;
        const req = https.get(fetchUrl, (resp) => {
            let data = '';
            resp.on('data', (chunk) => data += chunk);
            resp.on('end', () => {
                try {
                    const parsed = JSON.parse(data);
                    if (parsed.name && mainWindow) {
                        console.log('[Solari] Early app name fetch:', parsed.name);
                        globalAppName = parsed.name;
                        saveData();
                        mainWindow.webContents.send('app-name-loaded', parsed.name);
                    }
                } catch (e) {
                    console.log('[Solari] Early app name fetch failed to parse:', e.message);
                }
            });
        });
        req.on('error', (e) => console.log('[Solari] Early app name fetch error:', e.message));
        req.setTimeout(5000, () => { req.destroy(); });
    }

    // Load initial locale and extension stats immediately
    loadLocale(appSettings.language);
    startExtensionStatsTracking();

    // Defer non-critical disk/watcher/express/shell work off the cold-boot critical path
    setTimeout(() => {
        setupPluginWatcher();
        scanAndRegisterDynamicIPCHandlers();
    }, 400);

    setTimeout(() => {
        ensureSoundSystemInitialized();
    }, 1000);

    setTimeout(() => {
        startSystemAFKCheck();
    }, 1500);

    setTimeout(() => {
        checkAdminStatus();
    }, 3500);

    // Start auto-detection if enabled (with delay to ensure RPC is ready)
    if (autoDetectEnabled) {
        console.log('[Solari] Auto-detection enabled, waiting for RPC to be ready...');
        setTimeout(() => {
            console.log('[Solari] Starting auto-detection on startup');
            startAutoDetection();
        }, CONSTANTS.AUTO_DETECT_STARTUP_DELAY_MS);
    }

    // Start user tracking (analytics)
    startTracking();

    // Start background BetterDiscord Auto-Repair polling
    startBDBackgroundPolling();

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

    // v1.10: Startup timing
    console.log(`[Solari] Startup complete in ${Date.now() - _startupBegin}ms`);
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        stopTracking();
        // v1.10: Flush any pending save immediately
        saveDataSync();
        if (rpcClient) {
            try {
                rpcClient.destroy().catch(() => {});
            } catch (e) { /* ignore */ }
        }
        multiRpcPool.clearAll();
        // v1.10: Graceful WebSocket shutdown with proper close code
        if (wss) {
            wss.clients.forEach(client => {
                try { client.close(1000, 'Solari shutting down'); } catch (e) { /* ignore */ }
            });
            wss.close();
        }
        if (httpBridgeServer) {
            try { httpBridgeServer.close(); } catch (e) { /* ignore */ }
            httpBridgeServer = null;
        }
        if (tray) tray.destroy();
        // v1.10: Clean up all intervals
        if (bdStatusPollInterval) clearInterval(bdStatusPollInterval);
        if (hwMonitorInterval) clearInterval(hwMonitorInterval);
        if (systemAFKCheckInterval) clearInterval(systemAFKCheckInterval);
        if (autoDetectInterval) clearInterval(autoDetectInterval);
        if (extensionPingInterval) clearInterval(extensionPingInterval);
        if (extensionStatsInterval) clearInterval(extensionStatsInterval);
        if (rpcHealthCheckInterval) clearInterval(rpcHealthCheckInterval);
        if (profileCardUpdateTimer) clearTimeout(profileCardUpdateTimer);
        app.quit();
    }
});

// Also stop tracking on before-quit (catches more exit scenarios)
app.on('will-quit', () => {
    stopTracking();
    multiRpcPool.clearAll();
    if (extensionStatsInterval) clearInterval(extensionStatsInterval);
    if (rpcHealthCheckInterval) clearInterval(rpcHealthCheckInterval);
    if (profileCardUpdateTimer) clearTimeout(profileCardUpdateTimer);
    saveDataSync(); // Ensure data is flushed
});
