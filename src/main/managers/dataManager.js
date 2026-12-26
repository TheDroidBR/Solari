/**
 * Solari - Data Manager
 *
 * Encapsulates all persistence logic (load/save) that was previously
 * embedded in index.js. Operates on a shared `store` object passed
 * from index.js so the entire app state remains consistent.
 *
 * Usage:
 *   const DataManager = require('./managers/dataManager');
 *   DataManager.init(store, { app, path, fs, CONSTANTS });
 *   DataManager.loadData();
 *   DataManager.saveData();
 *
 * @module dataManager
 */

'use strict';

let _store = null;        // Reference to index.js shared state object
let _app = null;
let _path = null;
let _fs = null;
let _CONSTANTS = null;
let _DATA_PATH = null;
let _saveDataTimer = null;
let _dataLoadFailed = false;

// Callbacks that index.js provides so DataManager can trigger side-effects
// without having to import index.js (circular dep prevention)
let _onLoadComplete = null; // function(data) — called after successful load

/**
 * Must be called once at app startup before any other method.
 *
 * @param {object} store        Mutable state object shared with index.js.
 * @param {object} deps         External dependencies.
 * @param {object} deps.app     Electron app.
 * @param {object} deps.path    Node path module.
 * @param {object} deps.fs      Node fs module.
 * @param {object} deps.CONSTANTS  Solari constants.
 * @param {function} [onLoadComplete]  Optional callback after data is loaded.
 */
function init(store, { app, path, fs, CONSTANTS }, onLoadComplete) {
    _store = store;
    _app = app;
    _path = path;
    _fs = fs;
    _CONSTANTS = CONSTANTS;
    _DATA_PATH = path.join(app.getPath('userData'), 'customrp-data.json');
    _onLoadComplete = onLoadComplete || null;
}

/**
 * Returns the resolved data file path.
 * @returns {string}
 */
function getDataPath() {
    return _DATA_PATH;
}

// ───────────────────────────────────────────────────────────────────────────
// Load
// ───────────────────────────────────────────────────────────────────────────

/**
 * Loads persisted data from disk into the shared store.
 * Migrates orphan auto-detect mappings automatically.
 */
function loadData() {
    let raw;
    let data;
    let shouldRepair = false;
    try {
        if (!_fs.existsSync(_DATA_PATH)) {
            _autoDetectLanguage();
            _dataLoadFailed = false;
            return;
        }

        console.log(`[DataManager] Loading data from: ${_DATA_PATH}`);
        raw = _fs.readFileSync(_DATA_PATH);
        data = JSON.parse(raw);
    } catch (e) {
        console.error('[DataManager] Failed to load data, attempting backup fallback:', e);
        const bakPath = _DATA_PATH + '.bak';
        let recovered = false;
        if (_fs.existsSync(bakPath)) {
            try {
                console.log(`[DataManager] Loading data from backup: ${bakPath}`);
                raw = _fs.readFileSync(bakPath);
                data = JSON.parse(raw);
                recovered = true;
                shouldRepair = true;
            } catch (bakErr) {
                console.error('[DataManager] Failed to load data from backup as well:', bakErr);
            }
        }
        if (!recovered) {
            const rescuePath = _path.join(_app.getPath('userData'), 'customrp-data-rescue.json');
            if (_fs.existsSync(rescuePath)) {
                try {
                    console.log(`[DataManager] Loading data from rescue file: ${rescuePath}`);
                    raw = _fs.readFileSync(rescuePath);
                    data = JSON.parse(raw);
                    recovered = true;
                    shouldRepair = true;
                } catch (rescueErr) {
                    console.error('[DataManager] Failed to load data from rescue file as well:', rescueErr);
                    _dataLoadFailed = true;
                    return;
                }
            } else {
                _dataLoadFailed = true;
                return;
            }
        }
    }

    try {
        console.log(`[DataManager] Parsed. Presets: ${data.presets?.length || 0}, Mappings: ${data.autoDetectMappings?.length || 0}`);

        // Presence & Presets
        _store.defaultActivity = data.defaultActivity || {};
        _store.presets = Array.isArray(data.presets) ? data.presets : [];
        _store.lastFormState = data.lastFormState || {};

        // Blocked plugins
        if (data.blockedPlugins) _store.blockedPlugins = new Set(data.blockedPlugins);

        // App settings (merge over defaults)
        if (data.appSettings) {
            _store.appSettings = { ..._store.appSettings, ...data.appSettings };
        } else {
            _autoDetectLanguage();
        }

        // Auto-detection
        _store.autoDetectEnabled = data.autoDetectEnabled || false;
        _store.autoDetectMappings = data.autoDetectMappings || [];
        _store.websiteMappings = data.websiteMappings || [];
        _store.fallbackPresetIndex = data.fallbackPresetIndex !== undefined ? data.fallbackPresetIndex : -1;
        _store.useExtensionForWeb = data.useExtensionForWeb !== undefined ? data.useExtensionForWeb : true;

        // Client & Identities
        if (data.clientId) _store.clientId = data.clientId;
        if (data.identities) _store.identities = data.identities;
        if (data.globalAppName) _store.globalAppName = data.globalAppName;

        // Spotify settings (Bug 13)
        if (data.spotifyClientId !== undefined) _store.spotifyClientId = data.spotifyClientId;
        if (data.spotifyTokens) _store.spotifyTokens = data.spotifyTokens;

        // Migrate orphan mappings to stub presets
        _store.autoDetectMappings.forEach(mapping => {
            const exists = _store.presets.some(p => p.name === mapping.presetName);
            if (!exists && mapping.presetName) {
                console.log(`[DataManager] Migrating orphan mapping to preset: ${mapping.presetName}`);
                _store.presets.push({
                    name: mapping.presetName, type: 0, details: '', state: '',
                    largeImageKey: '', largeImageText: '', largeImageLink: '', smallImageKey: '', smallImageText: '', smallImageLink: '',
                    button1Label: '', button1Url: '', button2Label: '', button2Url: '', clientId: '',
                    useProgressBar: false, progressCurrent: '', progressTotal: ''
                });
            }
        });

        // Priority
        if (data.prioritySettings) _store.prioritySettings = { ..._store.prioritySettings, ...data.prioritySettings };

        // Multi-RPC
        if (data.multiRpcSettings && typeof data.multiRpcSettings === 'object') {
            _store.multiRpcSettings = {
                enabled: !!data.multiRpcSettings.enabled,
                pinnedPresets: Array.isArray(data.multiRpcSettings.pinnedPresets)
                    ? data.multiRpcSettings.pinnedPresets.filter(n => typeof n === 'string' && n.trim().length > 0)
                    : []
            };
        }

        // Misc
        if (data.setupCompleted !== undefined) _store.setupCompleted = data.setupCompleted;
        if (data.lastSeenVersion) _store.lastSeenVersion = data.lastSeenVersion;
        if (data.ecoMode !== undefined) global.ecoMode = data.ecoMode;

        // Hardware monitor
        if (data.hwMonitorEnabled !== undefined) _store.hwMonitorEnabled = data.hwMonitorEnabled;
        if (data.hwMonitorSettings) _store.hwMonitorSettings = { ..._store.hwMonitorSettings, ...data.hwMonitorSettings };

        // Notes
        if (data.solariNotesSettings) _store.solariNotesSettings = { ..._store.solariNotesSettings, ...data.solariNotesSettings };

        // AFK
        if (data.systemAFKSettings) _store.systemAFKSettings = { ..._store.systemAFKSettings, ...data.systemAFKSettings };

        // Extension stats
        if (data.extensionStats) _store.extensionStats = { ..._store.extensionStats, ...data.extensionStats };

        // Soundboard (defer to after initialization)
        if (data.soundBoardData) global.pendingSoundBoardData = data.soundBoardData;

        // Tracking ID
        if (data.trackingUserId) _store.trackingUserId = data.trackingUserId;

        _dataLoadFailed = false;

        if (typeof _onLoadComplete === 'function') _onLoadComplete(data);

        if (shouldRepair) {
            console.log('[DataManager] Successfully recovered data. Scheduling repair save.');
            saveData();
        }

    } catch (e) {
        console.error('[DataManager] Failed to load data:', e);
        _dataLoadFailed = true;
    }
}

// ───────────────────────────────────────────────────────────────────────────
// Save (debounced)
// ───────────────────────────────────────────────────────────────────────────

/**
 * Schedules a debounced save (async, with backup + atomic write).
 * Multiple rapid calls within SAVE_DEBOUNCE_MS are coalesced into one write.
 */
function saveData() {
    if (_saveDataTimer) clearTimeout(_saveDataTimer);
    _saveDataTimer = setTimeout(() => {
        _saveDataImmediate();
        _saveDataTimer = null;
    }, _CONSTANTS.SAVE_DEBOUNCE_MS);
}

/**
 * Forces an immediate synchronous save. Use only during app shutdown.
 */
function saveDataSync() {
    if (_saveDataTimer) {
        clearTimeout(_saveDataTimer);
        _saveDataTimer = null;
    }
    _saveDataImmediateSync();
}

// ───────────────────────────────────────────────────────────────────────────
// Private helpers
// ───────────────────────────────────────────────────────────────────────────

function _buildPayload() {
    return {
        defaultActivity: _store.defaultActivity,
        presets: _store.presets,
        lastFormState: _store.lastFormState,
        blockedPlugins: Array.from(_store.blockedPlugins),
        appSettings: _store.appSettings,
        autoDetectEnabled: _store.autoDetectEnabled,
        autoDetectMappings: _store.autoDetectMappings,
        websiteMappings: _store.websiteMappings,
        fallbackPresetIndex: _store.fallbackPresetIndex,
        useExtensionForWeb: _store.useExtensionForWeb,
        clientId: _store.clientId,
        identities: _store.identities,
        globalAppName: _store.globalAppName,
        prioritySettings: _store.prioritySettings,
        multiRpcSettings: _store.multiRpcSettings,
        soundBoardData: _store.soundBoard ? _store.soundBoard.toJSON() : null,
        trackingUserId: _store.trackingUserId,
        ecoMode: global.ecoMode || false,
        setupCompleted: _store.setupCompleted,
        lastSeenVersion: _store.lastSeenVersion,
        hwMonitorEnabled: _store.hwMonitorEnabled,
        hwMonitorSettings: _store.hwMonitorSettings,
        solariNotesSettings: _store.solariNotesSettings,
        systemAFKSettings: _store.systemAFKSettings,
        spotifyClientId: _store.spotifyClientId,
        spotifyTokens: _store.spotifyTokens,
        extensionStats: _store.extensionStats
    };
}

let _saveQueuePromise = Promise.resolve();

async function _writeAtomicFile(filePath, json) {
    const tmp = filePath + '.tmp';
    let handle = null;
    try {
        handle = await _fs.promises.open(tmp, 'w');
        await handle.writeFile(json, 'utf8');
        await handle.sync();
    } finally {
        if (handle) {
            try { await handle.close(); } catch { }
        }
    }
    await _fs.promises.rename(tmp, filePath);
    
    if (process.platform !== 'win32') {
        let dirHandle;
        try {
            dirHandle = await _fs.promises.open(_path.dirname(filePath), 'r');
            await dirHandle.sync();
        } catch (err) {
            console.error('[DataManager] Directory sync failed:', err);
        } finally {
            if (dirHandle) await dirHandle.close();
        }
    }
}

function _writeAtomicFileSync(filePath, json) {
    const tmp = filePath + '.tmp';
    _fs.writeFileSync(tmp, json, 'utf8');
    let fd;
    try {
        fd = _fs.openSync(tmp, 'r+');
        _fs.fsyncSync(fd);
    } finally {
        if (fd !== undefined) {
            try { _fs.closeSync(fd); } catch { }
        }
    }
    _fs.renameSync(tmp, filePath);
    
    if (process.platform !== 'win32') {
        let dirFd;
        try {
            dirFd = _fs.openSync(_path.dirname(filePath), 'r');
            _fs.fsyncSync(dirFd);
        } catch (err) {
            console.error('[DataManager] Directory sync failed (sync):', err);
        } finally {
            if (dirFd !== undefined) _fs.closeSync(dirFd);
        }
    }
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_WEEK_MS = 7 * ONE_DAY_MS;

async function _saveDataImmediate() {
    if (_dataLoadFailed) {
        return;
    }
    // Queue saves to ensure atomic serialization
    _saveQueuePromise = _saveQueuePromise.then(async () => {
        try {
        const json = JSON.stringify(_buildPayload(), null, 2);
        if (!json || json === '{}') {
            console.warn('[DataManager] Payload is empty, skipping save.');
            return;
        }

        // 1. Save Main File
        await _writeAtomicFile(_DATA_PATH, json);

        // 2. Daily Backup Copy
        const bakPath = _DATA_PATH + '.bak';
        let shouldWriteBak = true;
        if (_fs.existsSync(bakPath)) {
            try {
                const stats = await _fs.promises.stat(bakPath);
                const age = Date.now() - stats.mtimeMs;
                shouldWriteBak = age >= ONE_DAY_MS;
            } catch (e) {
                console.error('[DataManager] Failed to check backup mtime:', e);
            }
        }
        if (shouldWriteBak) {
            console.log('[DataManager] Writing daily backup...');
            await _writeAtomicFile(bakPath, json);
        }

        // 3. Weekly Rescue Copy
        const rescuePath = _path.join(_app.getPath('userData'), 'customrp-data-rescue.json');
        let shouldWriteRescue = true;
        if (_fs.existsSync(rescuePath)) {
            try {
                const stats = await _fs.promises.stat(rescuePath);
                const age = Date.now() - stats.mtimeMs;
                shouldWriteRescue = age >= ONE_WEEK_MS;
            } catch (e) {
                console.error('[DataManager] Failed to check rescue mtime:', e);
            }
        }
        if (shouldWriteRescue) {
            console.log('[DataManager] Writing weekly rescue...');
            await _writeAtomicFile(rescuePath, json);
        }
    } catch (e) {
        console.error('[DataManager] Save failed:', e);
    }
});
return _saveQueuePromise;
}

function _saveDataImmediateSync() {
    if (_dataLoadFailed) {
        return;
    }
    try {
        const json = JSON.stringify(_buildPayload(), null, 2);
        if (!json || json === '{}') return;

        // 1. Save Main File
        _writeAtomicFileSync(_DATA_PATH, json);

        // 2. Daily Backup Copy (Sync)
        const bakPath = _DATA_PATH + '.bak';
        let shouldWriteBak = true;
        if (_fs.existsSync(bakPath)) {
            try {
                const stats = _fs.statSync(bakPath);
                const age = Date.now() - stats.mtimeMs;
                shouldWriteBak = age >= ONE_DAY_MS;
            } catch (e) {
                console.error('[DataManager] Failed to check backup mtime (sync):', e);
            }
        }
        if (shouldWriteBak) {
            console.log('[DataManager] Writing daily backup (sync)...');
            _writeAtomicFileSync(bakPath, json);
        }

        // 3. Weekly Rescue Copy (Sync)
        const rescuePath = _path.join(_app.getPath('userData'), 'customrp-data-rescue.json');
        let shouldWriteRescue = true;
        if (_fs.existsSync(rescuePath)) {
            try {
                const stats = _fs.statSync(rescuePath);
                const age = Date.now() - stats.mtimeMs;
                shouldWriteRescue = age >= ONE_WEEK_MS;
            } catch (e) {
                console.error('[DataManager] Failed to check rescue mtime (sync):', e);
            }
        }
        if (shouldWriteRescue) {
            console.log('[DataManager] Writing weekly rescue (sync)...');
            _writeAtomicFileSync(rescuePath, json);
        }
    } catch (e) {
        console.error('[DataManager] Sync save failed:', e);
    }
}

/** Auto-detects system language and sets it in the store. Supports pt-BR, es, and en fallback. */
function _autoDetectLanguage() {
    if (!_app) return;
    const locale = (_app.getLocale() || '').toLowerCase();
    if (locale.startsWith('pt')) {
        _store.appSettings.language = 'pt-BR';
    } else if (locale.startsWith('es')) {
        _store.appSettings.language = 'es';
    } else {
        _store.appSettings.language = 'en';
    }
    console.log(`[DataManager] Auto-detected language: ${_store.appSettings.language}`);
}

module.exports = {
    init,
    getDataPath,
    loadData,
    saveData,
    saveDataSync
};
