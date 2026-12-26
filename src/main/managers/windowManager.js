/**
 * Solari - Window Manager
 *
 * Centralizes all BrowserWindow creation logic that was previously
 * embedded inside index.js. Manages main window, splash, and
 * the auto-detect settings window.
 *
 * @module windowManager
 */

const { BrowserWindow, shell } = require('electron');
const path = require('path');
const CONSTANTS = require('../constants');
const { exec, spawn } = require('child_process');

/** @type {BrowserWindow|null} */
let mainWindow = null;
/** @type {BrowserWindow|null} */
let splashWindow = null;
/** @type {BrowserWindow|null} */
let autoDetectWindow = null;

/** Resolved path to the app icon (dev vs packaged). Set via init(). */
let ICON_PATH = '';

/**
 * Must be called once at startup before creating any windows.
 * @param {string} iconPath Absolute path to the app icon.
 */
function init(iconPath) {
    ICON_PATH = iconPath;
}

/**
 * Opens a URL externally in the default browser.
 * Bypasses Windows UIPI restrictions under administrator by running explorer.exe.
 * @param {string} url 
 */
function openExternalSafe(url) {
    if (!url || typeof url !== 'string') return;
    try {
        const parsed = new URL(url);
        if (!CONSTANTS.SAFE_PROTOCOLS.includes(parsed.protocol)) {
            console.warn('[WindowManager] openExternalSafe blocked unsafe protocol:', parsed.protocol);
            return;
        }
    } catch {
        console.warn('[WindowManager] openExternalSafe received invalid URL:', url);
        return;
    }

    if (process.platform === 'win32') {
        try {
            const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
            child.unref();
            child.on('error', (err) => {
                console.error('[WindowManager] explorer open failed, falling back to shell:', err);
                shell.openExternal(url);
            });
        } catch (e) {
            console.error('[WindowManager] explorer spawn threw, falling back to shell:', e);
            shell.openExternal(url);
        }
    } else {
        shell.openExternal(url);
    }
}

// ───────────────────────────────────────────────────────────────────────────
// Main Window
// ───────────────────────────────────────────────────────────────────────────

/**
 * Creates the main application window. Starts hidden; caller is responsible
 * for showing it at the right moment (after splash / data load).
 *
 * @param {object} callbacks
 * @param {function} callbacks.onClose  Called when the window is about to close.
 * @returns {BrowserWindow}
 */
function createMainWindow({ onClose } = {}) {
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 950,
        minWidth: 1100,
        title: 'Solari',
        icon: ICON_PATH,
        backgroundColor: '#0c0c0e',
        show: false,
        frame: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: true,
            spellcheck: false,
            autoplayPolicy: 'no-user-gesture-required'
        }
    });

    // Navigation security guard — block unsafe protocols
    mainWindow.webContents.on('will-navigate', (event, url) => {
        try {
            const protocol = new URL(url).protocol;
            if (!CONSTANTS.SAFE_PROTOCOLS.includes(protocol)) {
                console.warn('[Solari Security] Blocked navigation to unsafe protocol:', protocol);
                event.preventDefault();
            }
        } catch {
            event.preventDefault();
        }
    });

    // Intercept new-window events — open externally only for safe protocols
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        try {
            const protocol = new URL(url).protocol;
            if (CONSTANTS.SAFE_PROTOCOLS.includes(protocol)) {
                openExternalSafe(url);
            } else {
                console.warn('[Solari Security] Blocked external link with unsafe protocol:', protocol);
            }
        } catch { /* invalid URL */ }
        return { action: 'deny' };
    });

    mainWindow.loadFile(path.join(__dirname, '../../renderer/index.html'));

    mainWindow.on('close', (event) => {
        if (typeof onClose === 'function') onClose(event);
    });

    mainWindow.on('closed', () => { mainWindow = null; });

    return mainWindow;
}

// ───────────────────────────────────────────────────────────────────────────
// Splash Window
// ───────────────────────────────────────────────────────────────────────────

/**
 * Creates the splash/loading screen window.
 * @returns {BrowserWindow}
 */
function createSplashWindow() {
    if (global.__SOLARI_EARLY_SPLASH_WINDOW__ && !global.__SOLARI_EARLY_SPLASH_WINDOW__.isDestroyed()) {
        splashWindow = global.__SOLARI_EARLY_SPLASH_WINDOW__;
        global.__SOLARI_EARLY_SPLASH_WINDOW__ = null;
        splashWindow.on('closed', () => { splashWindow = null; });
        if (!splashWindow.isVisible()) {
            splashWindow.show();
        }
        return splashWindow;
    }

    splashWindow = new BrowserWindow({
        width: 300,
        height: 400,
        frame: false,
        transparent: false,
        resizable: false,
        alwaysOnTop: true,
        skipTaskbar: false,
        center: true,
        show: false,
        icon: ICON_PATH,
        backgroundColor: '#0c0c0e',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });

    splashWindow.once('ready-to-show', () => {
        if (splashWindow && !splashWindow.isDestroyed()) {
            splashWindow.show();
        }
    });
    splashWindow.loadFile(path.join(__dirname, '../../renderer/splash.html'));
    splashWindow.on('closed', () => { splashWindow = null; });
    return splashWindow;
}

/**
 * Sends a status update to the splash window.
 * @param {string} state  State identifier (e.g. 'checking', 'downloading').
 * @param {string} message Human-readable message.
 */
function sendSplashStatus(state, message) {
    if (splashWindow && !splashWindow.isDestroyed()) {
        try {
            splashWindow.webContents.send('update-status', { state, message });
        } catch (e) {
            console.warn('[WindowManager] Failed to send splash status:', e.message);
        }
    }
}

/**
 * Sends download progress to the splash window.
 * @param {number} percent
 * @param {number} downloaded Bytes downloaded.
 * @param {number} total      Total bytes.
 */
function sendSplashProgress(percent, downloaded, total) {
    if (splashWindow && !splashWindow.isDestroyed()) {
        try {
            splashWindow.webContents.send('download-progress', { percent, downloaded, total });
        } catch (e) {
            console.warn('[WindowManager] Failed to send splash progress:', e.message);
        }
    }
}

/** Closes the splash window if it is still open. */
function closeSplashWindow() {
    if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.close();
    }
}

// ───────────────────────────────────────────────────────────────────────────
// Auto-Detect Window
// ───────────────────────────────────────────────────────────────────────────

/**
 * Creates (or focuses) the auto-detect settings window.
 * @returns {BrowserWindow}
 */
function createAutoDetectWindow() {
    if (autoDetectWindow && !autoDetectWindow.isDestroyed()) {
        autoDetectWindow.focus();
        return autoDetectWindow;
    }

    autoDetectWindow = new BrowserWindow({
        width: 850,
        height: 700,
        minWidth: 700,
        icon: ICON_PATH,
        title: 'Auto-Detect Settings',
        backgroundColor: '#0c0c0e',
        frame: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            autoplayPolicy: 'no-user-gesture-required'
        }
    });

    // Navigation security guard — block unsafe protocols
    autoDetectWindow.webContents.on('will-navigate', (event, url) => {
        try {
            const protocol = new URL(url).protocol;
            if (!CONSTANTS.SAFE_PROTOCOLS.includes(protocol)) {
                console.warn('[Solari Security] Blocked navigation to unsafe protocol:', protocol);
                event.preventDefault();
            }
        } catch {
            event.preventDefault();
        }
    });

    // Intercept new-window events — open externally only for safe protocols
    autoDetectWindow.webContents.setWindowOpenHandler(({ url }) => {
        try {
            const protocol = new URL(url).protocol;
            if (CONSTANTS.SAFE_PROTOCOLS.includes(protocol)) {
                openExternalSafe(url);
            } else {
                console.warn('[Solari Security] Blocked external link with unsafe protocol:', protocol);
            }
        } catch { /* invalid URL */ }
        return { action: 'deny' };
    });

    autoDetectWindow.loadFile(path.join(__dirname, '../../renderer/autodetect.html'));
    autoDetectWindow.on('closed', () => { autoDetectWindow = null; });
    return autoDetectWindow;
}

// ───────────────────────────────────────────────────────────────────────────
// Accessors
// ───────────────────────────────────────────────────────────────────────────

const getMainWindow = () => mainWindow;
const getSplashWindow = () => splashWindow;
const getAutoDetectWindow = () => autoDetectWindow;

module.exports = {
    init,
    createMainWindow,
    createSplashWindow,
    sendSplashStatus,
    sendSplashProgress,
    closeSplashWindow,
    createAutoDetectWindow,
    getMainWindow,
    getSplashWindow,
    getAutoDetectWindow
};
