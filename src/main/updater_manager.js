/**
 * Solari Update Manager (Hybrid Delta-First + electron-updater NSIS Fallback)
 *
 * Update strategy:
 * 1. Fetch <feedUrl>/delta-manifest.json (primary GitHub Releases, optional fallback).
 * 2. If host meets minHostVersion and a delta patch matches currentVersion -> download tiny delta .zip,
 *    verify SHA-256, stage & activate atomically, then relaunch directly (Discord-style).
 * 3. If delta patch fails or doesn't exist for currentVersion -> try lightweight fullBundle .zip.
 * 4. If delta-manifest.json is unavailable, host is too old (minHostVersion), or bundle fails ->
 *    fall back seamlessly to electron-updater NSIS installer.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const CONSTANTS = require('./constants');
const versionHelper = require('./managers/versionHelper');
const deltaPatchService = require('./managers/deltaPatchService');

const MAX_REDIRECTS = 5;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024; // 16 MB
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024; // 128 MB

let electronApp = null;
try {
    electronApp = require('electron').app || null;
} catch (_) {
    electronApp = null;
}

let autoUpdater = null;
let autoUpdaterInitialized = false;

function getAutoUpdater() {
    if (autoUpdaterInitialized) return autoUpdater;
    autoUpdaterInitialized = true;
    if (!electronApp) return null;

    try {
        autoUpdater = require('electron-updater').autoUpdater;
        autoUpdater.autoDownload = false;
        autoUpdater.autoInstallOnAppQuit = true;
        autoUpdater.allowDowngrade = false;
        autoUpdater.logger = null;

        autoUpdater.on('checking-for-update', () => {
            if (!isSilentCheck) {
                sendStatus('checking', 'Checking for updates...');
            }
        });

        autoUpdater.on('update-available', (info) => {
            console.log(`[Solari Updater] Update available (NSIS): v${info.version}`);
            if (splashSafetyTimeout) {
                clearTimeout(splashSafetyTimeout);
                splashSafetyTimeout = null;
            }
            if (!isSilentCheck) {
                sendStatus('downloading', `Downloading v${info.version}...`);
                autoUpdater.downloadUpdate().catch((err) => {
                    console.error('[Solari Updater] downloadUpdate failed:', err.message);
                });
            } else if (backgroundDownloadAllowed) {
                console.log(`[Solari Updater] Background check: downloading NSIS v${info.version}...`);
                autoUpdater.downloadUpdate().catch((err) => {
                    console.error('[Solari Updater] Background NSIS download failed:', err.message);
                    finishBackgroundCheck({ status: 'error', reason: err.message });
                });
            } else {
                console.log('[Solari Updater] Silent check: Suppressing automatic download.');
            }
        });

        autoUpdater.on('update-not-available', (info) => {
            console.log(`[Solari Updater] No update available. Current: v${info.version}`);
            if (backgroundCheckInProgress) {
                finishBackgroundCheck({ status: 'up_to_date', version: info && info.version ? info.version : versionHelper.getAppVersion() });
            } else if (!isSilentCheck) {
                finishSplashCheck(false);
            }
        });

        autoUpdater.on('download-progress', (progress) => {
            if (!isSilentCheck) {
                sendProgress(
                    progress.percent,
                    progress.transferred,
                    progress.total
                );
            }
        });

        autoUpdater.on('update-downloaded', (info) => {
            console.log(`[Solari Updater] Update downloaded (NSIS): v${info.version}`);
            updateReady = true;
            pendingDeltaRestart = false;
            readyUpdateVersion = info && info.version ? String(info.version) : readyUpdateVersion;
            if (backgroundCheckInProgress) {
                notifyBackgroundReady({ version: readyUpdateVersion, mode: 'full_installer' });
                finishBackgroundCheck({ status: 'ready', version: readyUpdateVersion, mode: 'full_installer' });
            } else if (!isSilentCheck) {
                sendStatus('installing', 'Installing update...');
                finishSplashCheck(true);
            }
        });

        autoUpdater.on('error', (error) => {
            lastError = error;
            console.error('[Solari Updater] Update Error:', error);

            if (backgroundCheckInProgress) {
                finishBackgroundCheck({ status: 'error', reason: error && error.message ? error.message : 'Download failed' });
                return;
            }
            if (isSilentCheck) return;

            if (!isFallbackAttempt && CONSTANTS.UPDATE_URL_FALLBACK) {
                console.log('[Solari Updater] Primary source failed, trying fallback...');
                isFallbackAttempt = true;
                autoUpdater.setFeedURL({
                    provider: 'generic',
                    url: CONSTANTS.UPDATE_URL_FALLBACK,
                    useMultipleRangeRequest: false
                });
                autoUpdater.checkForUpdates().catch((fallbackErr) => {
                    console.error('[Solari Updater] Fallback also failed:', fallbackErr);
                    sendStatus('error', `Failed: ${fallbackErr.message || 'Unknown error'}`);
                    if (updateCheckResolve) {
                        setTimeout(() => {
                            finishSplashCheck(false);
                        }, 5000);
                    }
                });
                return;
            }

            sendStatus('error', `Error: ${error.message || 'Download failed'}`);
            if (updateCheckResolve) {
                setTimeout(() => {
                    finishSplashCheck(false);
                }, 5000);
            }
        });
    } catch (err) {
        console.warn('[Solari Updater] Failed to initialize electron-updater:', err.message);
        autoUpdater = null;
    }

    return autoUpdater;
}

// State
let splashSender = null;
let progressSender = null;
let updateReady = false;
let pendingDeltaRestart = false;
let readyUpdateVersion = null;
let lastError = null;
let lastUpdateInfo = null;
let isFallbackAttempt = false;
let updateCheckResolve = null;
let splashSafetyTimeout = null;
let isSilentCheck = false;
let isUpdateCheckRunning = false;
let backgroundCheckInProgress = false;
let backgroundDownloadAllowed = false;
let backgroundCheckResolve = null;
let onBackgroundUpdateReady = null;
let notifiedReadyVersion = null;

function setBackgroundUpdateReadyHandler(fn) {
    onBackgroundUpdateReady = typeof fn === 'function' ? fn : null;
}

function notifyBackgroundReady(info) {
    if (!info || !info.version) return;
    if (notifiedReadyVersion === info.version) return;
    notifiedReadyVersion = info.version;
    if (onBackgroundUpdateReady) {
        try {
            onBackgroundUpdateReady(info);
        } catch (err) {
            console.warn('[Solari Updater] Background ready callback failed:', err.message);
        }
    }
}

function finishBackgroundCheck(result) {
    backgroundDownloadAllowed = false;
    if (backgroundCheckResolve) {
        const resolve = backgroundCheckResolve;
        backgroundCheckResolve = null;
        resolve(result);
    }
}

function finishSplashCheck(result) {
    if (splashSafetyTimeout) {
        clearTimeout(splashSafetyTimeout);
        splashSafetyTimeout = null;
    }
    if (updateCheckResolve) {
        updateCheckResolve(result);
        updateCheckResolve = null;
    }
}

function setSplashSenders(statusFn, progressFn) {
    splashSender = statusFn;
    progressSender = progressFn;
}

function sendStatus(state, message) {
    console.log(`[Solari Updater] ${state}: ${message}`);
    if (splashSender) splashSender(state, message);
}

function sendProgress(percent, downloaded, total) {
    if (progressSender) progressSender(percent, downloaded, total);
}

function getHttpModule(parsedUrl) {
    return parsedUrl.protocol === 'https:' ? https : http;
}

function assertSafeHttpUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`Unsafe update URL protocol blocked: ${parsed.protocol}`);
    }
    return parsed;
}

function resolveArtifactUrl(baseUrl, artifactUrl) {
    if (!artifactUrl || typeof artifactUrl !== 'string') {
        throw new Error('Missing artifact URL in delta manifest.');
    }
    const trimmed = artifactUrl.trim();
    if (/^https?:\/\//i.test(trimmed)) {
        return assertSafeHttpUrl(trimmed).toString();
    }
    if (trimmed.includes('..') || trimmed.includes('\\') || trimmed.includes('\0')) {
        throw new Error(`Unsafe relative artifact URL blocked: ${trimmed}`);
    }
    const normalizedBase = String(baseUrl || '').replace(/\/+$/, '') + '/';
    const resolved = new URL(trimmed.replace(/^\/+/, ''), normalizedBase);
    return assertSafeHttpUrl(resolved.toString()).toString();
}

function getSafeCacheFilename(rawName, fallbackName) {
    const clean = path.basename(String(rawName || fallbackName || 'update.zip').split('?')[0]);
    if (!clean || clean === '.' || clean === '..' || clean.includes('\0')) {
        return fallbackName || 'update.zip';
    }
    return clean.replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Fetch and parse JSON over HTTP/HTTPS with redirect support (GitHub Releases CDN).
 */
function fetchJson(url, { timeoutMs = 10000, redirectsLeft = MAX_REDIRECTS } = {}) {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = assertSafeHttpUrl(url);
        } catch (err) {
            reject(err);
            return;
        }

        const mod = getHttpModule(parsed);
        const req = mod.request(parsed, {
            method: 'GET',
            headers: {
                'User-Agent': `Solari-DeltaUpdater/${versionHelper.getAppVersion()}`,
                'Accept': 'application/json'
            }
        }, (res) => {
            const status = res.statusCode || 0;
            if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                res.resume();
                if (redirectsLeft <= 0) {
                    reject(new Error('Too many redirects while fetching manifest.'));
                    return;
                }
                const nextUrl = new URL(res.headers.location, parsed).toString();
                fetchJson(nextUrl, { timeoutMs, redirectsLeft: redirectsLeft - 1 }).then(resolve, reject);
                return;
            }

            if (status < 200 || status >= 300) {
                res.resume();
                const err = new Error(`HTTP ${status} fetching ${parsed.toString()}`);
                err.statusCode = status;
                reject(err);
                return;
            }

            const chunks = [];
            let total = 0;
            res.on('data', (chunk) => {
                total += chunk.length;
                if (total > MAX_MANIFEST_BYTES) {
                    req.destroy(new Error('Delta manifest exceeds maximum allowed size.'));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                try {
                    const body = Buffer.concat(chunks).toString('utf8');
                    resolve(JSON.parse(body));
                } catch (parseErr) {
                    reject(new Error(`Invalid JSON manifest: ${parseErr.message}`));
                }
            });
            res.on('error', reject);
        });

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`Manifest request timed out after ${timeoutMs}ms`));
        });
        req.on('error', reject);
        req.end();
    });
}

/**
 * Download a file atomically over HTTP/HTTPS with redirects, size limits, and progress callback.
 */
function downloadFile(url, destPath, {
    timeoutMs = 60000,
    maxBytes = MAX_PACKAGE_BYTES,
    onProgress = null,
    redirectsLeft = MAX_REDIRECTS
} = {}) {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = assertSafeHttpUrl(url);
        } catch (err) {
            reject(err);
            return;
        }

        const dir = path.dirname(destPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const mod = getHttpModule(parsed);
        const req = mod.request(parsed, {
            method: 'GET',
            headers: {
                'User-Agent': `Solari-DeltaUpdater/${versionHelper.getAppVersion()}`,
                'Accept': '*/*'
            }
        }, (res) => {
            const status = res.statusCode || 0;
            if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
                res.resume();
                if (redirectsLeft <= 0) {
                    reject(new Error('Too many redirects while downloading package.'));
                    return;
                }
                const nextUrl = new URL(res.headers.location, parsed).toString();
                downloadFile(nextUrl, destPath, {
                    timeoutMs,
                    maxBytes,
                    onProgress,
                    redirectsLeft: redirectsLeft - 1
                }).then(resolve, reject);
                return;
            }

            if (status < 200 || status >= 300) {
                res.resume();
                const err = new Error(`HTTP ${status} downloading ${parsed.toString()}`);
                err.statusCode = status;
                reject(err);
                return;
            }

            const totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
            if (totalBytes > maxBytes) {
                res.resume();
                reject(new Error(`Update package exceeds size limit (${totalBytes} bytes).`));
                return;
            }

            const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
            const fileStream = fs.createWriteStream(tmpPath);
            let downloaded = 0;
            let finished = false;

            const cleanupFail = (err) => {
                if (finished) return;
                finished = true;
                try { fileStream.destroy(); } catch (_) { }
                try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { }
                reject(err);
            };

            res.on('data', (chunk) => {
                downloaded += chunk.length;
                if (downloaded > maxBytes) {
                    req.destroy(new Error(`Update package exceeded size limit (${maxBytes} bytes).`));
                    return;
                }
                if (typeof onProgress === 'function') {
                    const pct = totalBytes > 0 ? Math.min(100, (downloaded / totalBytes) * 100) : 0;
                    onProgress(pct, downloaded, totalBytes);
                }
            });

            res.on('error', cleanupFail);
            fileStream.on('error', cleanupFail);

            fileStream.on('finish', () => {
                if (finished) return;
                finished = true;
                try {
                    if (fs.existsSync(destPath)) {
                        try { fs.unlinkSync(destPath); } catch (_) { }
                    }
                    fs.renameSync(tmpPath, destPath);
                    resolve({ path: destPath, size: downloaded });
                } catch (renameErr) {
                    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { }
                    reject(renameErr);
                }
            });

            res.pipe(fileStream);
        });

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`Package download timed out after ${timeoutMs}ms`));
        });
        req.on('error', reject);
        req.end();
    });
}

/**
 * Decide optimal delivery strategy for a given delta manifest.
 */
function selectDeliveryMode(manifest, currentVersion, hostVersion, { baseReleaseDirExists = true } = {}) {
    if (!manifest || typeof manifest.version !== 'string' || !manifest.version.trim()) {
        return { hasUpdate: false, mode: 'up_to_date', latestVersion: currentVersion };
    }
    const latestVersion = manifest.version.trim();
    if (versionHelper.compareVersions(latestVersion, currentVersion) <= 0) {
        return { hasUpdate: false, mode: 'up_to_date', latestVersion };
    }

    if (manifest.minHostVersion && versionHelper.compareVersions(hostVersion, manifest.minHostVersion) < 0) {
        return { hasUpdate: true, mode: 'full_installer', latestVersion, reason: 'min_host_version' };
    }

    const deltaEntry = manifest.deltas && manifest.deltas[currentVersion];
    if (baseReleaseDirExists && deltaEntry && deltaEntry.url && deltaEntry.sha256) {
        return { hasUpdate: true, mode: 'delta_zip', latestVersion, artifact: deltaEntry };
    }

    if (manifest.fullBundle && manifest.fullBundle.url && manifest.fullBundle.sha256) {
        return { hasUpdate: true, mode: 'full_bundle', latestVersion, artifact: manifest.fullBundle };
    }

    return { hasUpdate: true, mode: 'full_installer', latestVersion, reason: 'no_bundle' };
}

async function fetchDeltaManifestFromFeeds(feedUrls, { timeoutMs = 3500 } = {}) {
    for (const rawFeed of feedUrls) {
        if (!rawFeed || typeof rawFeed !== 'string') continue;
        const feedUrl = rawFeed.replace(/\/+$/, '');
        try {
            const manifest = await fetchJson(`${feedUrl}/delta-manifest.json`, { timeoutMs });
            if (manifest && typeof manifest === 'object' && typeof manifest.version === 'string' && manifest.version.trim()) {
                return { manifest, feedUrl };
            }
        } catch (err) {
            console.log(`[Solari Updater] delta-manifest.json unavailable at ${feedUrl}: ${err.message}`);
        }
    }
    return null;
}

/**
 * Execute delta-first download, SHA-256 verification, staging, and activation.
 * Falls back automatically from delta_zip -> full_bundle -> fallback_installer.
 */
async function runDeltaUpdate({
    manifest,
    feedUrl,
    currentVersion,
    hostVersion,
    updatesRootDir,
    baseReleaseDir,
    onStatus = null,
    onProgress = null
}) {
    const baseExists = Boolean(baseReleaseDir && fs.existsSync(baseReleaseDir) && deltaPatchService.hasValidReleaseEntry(baseReleaseDir));
    const plan = selectDeliveryMode(manifest, currentVersion, hostVersion, { baseReleaseDirExists: baseExists });
    lastUpdateInfo = { ...plan, currentVersion, hostVersion };

    if (!plan.hasUpdate) {
        return { status: 'up_to_date', latestVersion: plan.latestVersion };
    }
    if (plan.mode === 'full_installer') {
        return { status: 'fallback_installer', reason: plan.reason, latestVersion: plan.latestVersion };
    }

    deltaPatchService.ensureUpdatesDirs(updatesRootDir);
    const cacheDir = path.join(updatesRootDir, 'cache');

    const tryApply = async (mode, artifact) => {
        const artifactUrl = resolveArtifactUrl(feedUrl, artifact.url);
        const cacheName = getSafeCacheFilename(artifact.url, `solari-${mode}-${manifest.version}.zip`);
        const zipPath = path.join(cacheDir, cacheName);

        if (onStatus) {
            const label = mode === 'delta_zip'
                ? `Downloading patch v${manifest.version}...`
                : `Downloading bundle v${manifest.version}...`;
            onStatus('downloading', label);
        }

        await downloadFile(artifactUrl, zipPath, {
            onProgress: (pct, downloaded, total) => {
                if (onProgress) onProgress(pct, downloaded, total || artifact.size || 0);
            }
        });

        if (mode === 'delta_zip') {
            deltaPatchService.stageDeltaPatch({
                rootDir: updatesRootDir,
                baseReleaseDir,
                targetVersion: manifest.version,
                zipPath,
                expectedZipSha256: artifact.sha256,
                removedFiles: Array.isArray(artifact.removedFiles) ? artifact.removedFiles : [],
                filesSha256: manifest.filesSha256 || {}
            });
        } else {
            deltaPatchService.stageFullBundle({
                rootDir: updatesRootDir,
                targetVersion: manifest.version,
                zipPath,
                expectedZipSha256: artifact.sha256,
                filesSha256: manifest.filesSha256 || {}
            });
        }

        deltaPatchService.activateVersion({
            rootDir: updatesRootDir,
            targetVersion: manifest.version,
            currentVersion,
            hostVersion,
            manifest
        });

        return { status: 'delta_ready', version: manifest.version, mode };
    };

    try {
        return await tryApply(plan.mode, plan.artifact);
    } catch (primaryErr) {
        console.warn(`[Solari Updater] ${plan.mode} failed (${primaryErr.message}).`);
        const canFallbackToFullBundle = plan.mode === 'delta_zip'
            && manifest.fullBundle
            && manifest.fullBundle.url
            && manifest.fullBundle.sha256;

        if (canFallbackToFullBundle) {
            try {
                console.log('[Solari Updater] Retrying with lightweight full_bundle...');
                return await tryApply('full_bundle', manifest.fullBundle);
            } catch (bundleErr) {
                console.warn(`[Solari Updater] full_bundle fallback also failed (${bundleErr.message}).`);
                return { status: 'fallback_installer', reason: bundleErr.message, latestVersion: manifest.version };
            }
        }

        return { status: 'fallback_installer', reason: primaryErr.message, latestVersion: manifest.version };
    }
}

function runNsisFallbackViaSplash() {
    const updater = getAutoUpdater();
    if (!updater) {
        return Promise.resolve(false);
    }

    updater.setFeedURL({
        provider: 'generic',
        url: CONSTANTS.UPDATE_URL_PRIMARY,
        useMultipleRangeRequest: false
    });

    return new Promise((resolve) => {
        updateCheckResolve = resolve;

        updater.checkForUpdates().catch((err) => {
            console.error('[Solari Updater] checkForUpdates exception:', err.message);
        });

        splashSafetyTimeout = setTimeout(() => {
            console.warn('[Solari Updater] Update check timed out after 10s');
            sendStatus('error', 'Update check timed out. Starting anyway...');
            finishSplashCheck(false);
        }, 10000);
    });
}

// ===== PUBLIC API =====

/**
 * Check for updates during splash screen (Delta-first with NSIS fallback).
 * Returns true if an update is ready and will restart the app.
 */
async function checkUpdateViaSplash() {
    if (!electronApp || !electronApp.isPackaged || process.env.NODE_ENV === 'development') {
        console.log('[Solari Updater] Dev mode: Skipping update check');
        return false;
    }

    if (updateReady) {
        console.log(`[Solari Updater] Update v${readyUpdateVersion || 'unknown'} already staged and ready.`);
        return true;
    }

    if (isUpdateCheckRunning) {
        console.log('[Solari Updater] Update check already running; skipping duplicate splash check.');
        return false;
    }

    isUpdateCheckRunning = true;
    isSilentCheck = false;
    backgroundDownloadAllowed = false;
    isFallbackAttempt = false;
    lastError = null;

    try {
        sendStatus('checking', 'Checking for updates...');

        // Step 1: Delta-first via delta-manifest.json
        const feedUrls = [CONSTANTS.UPDATE_URL_PRIMARY, CONSTANTS.UPDATE_URL_FALLBACK].filter(Boolean);
        const manifestHit = await fetchDeltaManifestFromFeeds(feedUrls);
        if (manifestHit) {
            const currentVersion = versionHelper.getAppVersion();
            const hostVersion = versionHelper.getHostVersion();
            const updatesRootDir = deltaPatchService.getUpdatesRootDir();
            const baseReleaseDir = path.join(updatesRootDir, 'releases', currentVersion);

            const deltaResult = await runDeltaUpdate({
                manifest: manifestHit.manifest,
                feedUrl: manifestHit.feedUrl,
                currentVersion,
                hostVersion,
                updatesRootDir,
                baseReleaseDir,
                onStatus: sendStatus,
                onProgress: sendProgress
            });

            if (deltaResult.status === 'up_to_date') {
                console.log(`[Solari Updater] Up to date (delta check): v${currentVersion}`);
                return false;
            }
            if (deltaResult.status === 'delta_ready') {
                console.log(`[Solari Updater] Ready to relaunch into v${deltaResult.version} (${deltaResult.mode})`);
                pendingDeltaRestart = true;
                updateReady = true;
                readyUpdateVersion = deltaResult.version;
                sendStatus('installing', `Applying update v${deltaResult.version}...`);
                return true;
            }

            console.log(`[Solari Updater] Falling back to NSIS installer (reason: ${deltaResult.reason})`);
        }

        // Step 2: Fallback to electron-updater NSIS
        return await runNsisFallbackViaSplash();
    } finally {
        isUpdateCheckRunning = false;
    }
}

/**
 * Check and download/stage updates silently in background (used when starting hidden or on periodic timer).
 * Never shows a splash screen; notifies onBackgroundUpdateReady when ready to restart/install.
 */
async function checkAndStageUpdateInBackground() {
    if (!electronApp || !electronApp.isPackaged || process.env.NODE_ENV === 'development') {
        return { status: 'skipped' };
    }

    if (updateReady) {
        return { status: 'already_ready', version: readyUpdateVersion, mode: pendingDeltaRestart ? 'delta_ready' : 'full_installer' };
    }

    if (isUpdateCheckRunning || backgroundCheckInProgress) {
        return { status: 'busy' };
    }

    backgroundCheckInProgress = true;
    isSilentCheck = true;
    backgroundDownloadAllowed = false;

    try {
        const currentVersion = versionHelper.getAppVersion();
        const hostVersion = versionHelper.getHostVersion();
        const feedUrls = [CONSTANTS.UPDATE_URL_PRIMARY, CONSTANTS.UPDATE_URL_FALLBACK].filter(Boolean);

        // Step 1: Try delta-first staging silently
        const manifestHit = await fetchDeltaManifestFromFeeds(feedUrls, { timeoutMs: 8000 });
        if (manifestHit) {
            const updatesRootDir = deltaPatchService.getUpdatesRootDir();
            const baseReleaseDir = path.join(updatesRootDir, 'releases', currentVersion);
            const deltaResult = await runDeltaUpdate({
                manifest: manifestHit.manifest,
                feedUrl: manifestHit.feedUrl,
                currentVersion,
                hostVersion,
                updatesRootDir,
                baseReleaseDir,
                onStatus: null,
                onProgress: null
            });

            if (deltaResult.status === 'up_to_date') {
                return { status: 'up_to_date', version: currentVersion };
            }
            if (deltaResult.status === 'delta_ready') {
                pendingDeltaRestart = true;
                updateReady = true;
                readyUpdateVersion = deltaResult.version;
                console.log(`[Solari Updater] Background delta staged: v${deltaResult.version} (${deltaResult.mode})`);
                notifyBackgroundReady({ version: deltaResult.version, mode: deltaResult.mode });
                return { status: 'ready', version: deltaResult.version, mode: deltaResult.mode };
            }
            console.log(`[Solari Updater] Background falling back to NSIS (reason: ${deltaResult.reason})`);
        }

        // Step 2: Background NSIS download via electron-updater (no splash timeout)
        const updater = getAutoUpdater();
        if (!updater) {
            return { status: 'unavailable' };
        }

        backgroundDownloadAllowed = true;
        updater.setFeedURL({
            provider: 'generic',
            url: CONSTANTS.UPDATE_URL_PRIMARY,
            useMultipleRangeRequest: false
        });

        return await new Promise((resolve) => {
            backgroundCheckResolve = resolve;
            updater.checkForUpdates().catch((err) => {
                console.warn('[Solari Updater] Background checkForUpdates failed:', err.message);
                finishBackgroundCheck({ status: 'error', reason: err.message });
            });
        });
    } catch (err) {
        console.warn('[Solari Updater] Background update error:', err.message);
        return { status: 'error', reason: err.message };
    } finally {
        backgroundDownloadAllowed = false;
        backgroundCheckInProgress = false;
        backgroundCheckResolve = null;
        if (!isUpdateCheckRunning) {
            isSilentCheck = false;
        }
    }
}

/**
 * Silent update check returning { hasUpdate, latestVersion, currentVersion, deliveryMode, ready }.
 * Does NOT download; prefers delta-manifest.json and falls back to electron-updater.
 */
async function checkUpdateSilent() {
    const currentVersion = versionHelper.getAppVersion();
    const hostVersion = versionHelper.getHostVersion();

    if (updateReady && readyUpdateVersion) {
        return {
            hasUpdate: true,
            latestVersion: readyUpdateVersion,
            currentVersion,
            deliveryMode: pendingDeltaRestart ? 'delta_ready' : 'nsis_ready',
            ready: true
        };
    }

    if (isUpdateCheckRunning || backgroundCheckInProgress) {
        return {
            hasUpdate: false,
            latestVersion: currentVersion,
            currentVersion,
            deliveryMode: 'busy',
            ready: false
        };
    }

    isSilentCheck = true;

    try {
        const feedUrls = [CONSTANTS.UPDATE_URL_PRIMARY, CONSTANTS.UPDATE_URL_FALLBACK].filter(Boolean);
        const manifestHit = await fetchDeltaManifestFromFeeds(feedUrls);
        if (manifestHit) {
            const updatesRootDir = deltaPatchService.getUpdatesRootDir();
            const baseReleaseDir = path.join(updatesRootDir, 'releases', currentVersion);
            const baseExists = fs.existsSync(baseReleaseDir) && deltaPatchService.hasValidReleaseEntry(baseReleaseDir);
            const plan = selectDeliveryMode(manifestHit.manifest, currentVersion, hostVersion, { baseReleaseDirExists: baseExists });
            lastUpdateInfo = { ...plan, currentVersion, hostVersion };
            return {
                hasUpdate: plan.hasUpdate,
                latestVersion: plan.latestVersion,
                currentVersion,
                deliveryMode: plan.mode,
                ready: false
            };
        }

        const updater = getAutoUpdater();
        if (!updater) {
            return { hasUpdate: false, latestVersion: currentVersion, currentVersion, deliveryMode: 'none', ready: false };
        }

        updater.setFeedURL({
            provider: 'generic',
            url: CONSTANTS.UPDATE_URL_PRIMARY,
            useMultipleRangeRequest: false
        });

        const result = await updater.checkForUpdates();
        if (result && result.updateInfo) {
            const latestVersion = result.updateInfo.version;
            const hasUpdate = versionHelper.compareVersions(latestVersion, currentVersion) > 0;
            return { hasUpdate, latestVersion, currentVersion, deliveryMode: 'full_installer', ready: false };
        }
        return { hasUpdate: false, latestVersion: currentVersion, currentVersion, deliveryMode: 'up_to_date', ready: false };
    } catch (err) {
        const updater = getAutoUpdater();
        if (updater && CONSTANTS.UPDATE_URL_FALLBACK && !isUpdateCheckRunning && !backgroundCheckInProgress) {
            console.warn('[Solari Updater] Silent check failed on primary, trying fallback...');
            try {
                updater.setFeedURL({
                    provider: 'generic',
                    url: CONSTANTS.UPDATE_URL_FALLBACK,
                    useMultipleRangeRequest: false
                });
                const result = await updater.checkForUpdates();
                if (result && result.updateInfo) {
                    const latestVersion = result.updateInfo.version;
                    const hasUpdate = versionHelper.compareVersions(latestVersion, currentVersion) > 0;
                    return { hasUpdate, latestVersion, currentVersion, deliveryMode: 'full_installer', ready: false };
                }
            } catch (fallbackErr) {
                console.error('[Solari Updater] Silent check fallback also failed:', fallbackErr.message);
            }
        }
        return { hasUpdate: false, latestVersion: currentVersion, currentVersion, deliveryMode: 'error', ready: false };
    } finally {
        if (!isUpdateCheckRunning && !backgroundCheckInProgress) {
            isSilentCheck = false;
        }
    }
}

/**
 * Relaunch directly into an activated delta release, or invoke NSIS quitAndInstall for host updates.
 */
function installUpdateAndRestart() {
    if (!updateReady) {
        console.warn('[Solari Updater] installUpdateAndRestart called but no update is ready');
        return;
    }

    if (pendingDeltaRestart) {
        console.log('[Solari Updater] Relaunching into activated delta release...');
        if (electronApp && typeof electronApp.releaseSingleInstanceLock === 'function') {
            try { electronApp.releaseSingleInstanceLock(); } catch (_) { }
        }
        if (electronApp && typeof electronApp.relaunch === 'function') {
            electronApp.relaunch();
            setTimeout(() => electronApp.exit(0), 150);
        }
        return;
    }

    const updater = getAutoUpdater();
    if (updater) {
        console.log('[Solari Updater] Installing NSIS update and restarting...');
        updater.quitAndInstall(true, true);
    }
}

function setPrimaryUpdateUrl(url) {
    console.log('[Solari Updater] Primary URL changed to:', url);
    CONSTANTS.UPDATE_URL_PRIMARY = url;
}

function isPendingDeltaRestart() {
    return pendingDeltaRestart;
}

function isUpdateReady() {
    return updateReady;
}

function getReadyUpdateVersion() {
    return readyUpdateVersion;
}

function getLastUpdateInfo() {
    return lastUpdateInfo;
}

module.exports = {
    setSplashSenders,
    setBackgroundUpdateReadyHandler,
    checkUpdateViaSplash,
    checkAndStageUpdateInBackground,
    checkUpdateSilent,
    installUpdateAndRestart,
    setPrimaryUpdateUrl,
    isPendingDeltaRestart,
    isUpdateReady,
    getReadyUpdateVersion,
    getLastUpdateInfo,
    // Exported for unit testing
    selectDeliveryMode,
    resolveArtifactUrl,
    fetchJson,
    downloadFile,
    runDeltaUpdate
};
