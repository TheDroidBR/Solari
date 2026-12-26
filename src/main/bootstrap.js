/**
 * bootstrap.js - Delta-first host bootloader for Solari APP (Discord-style updates)
 * Manages writable releases in %APPDATA%/Solari/app-updates, baseline seeding from app.asar,
 * host node_modules resolution, and anti-brick automatic rollback.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const Module = require('module');
const deltaPatchService = require('./managers/deltaPatchService');
const versionHelper = require('./managers/versionHelper');

function isSafeReleaseVersion(version) {
    if (typeof version !== 'string') return false;
    try {
        deltaPatchService.assertSafeReleaseVersion(version);
        return true;
    } catch (_) {
        return false;
    }
}

/**
 * Copy packaged baseline files (package.json, root *.png/*.ico, and src/) into a writable release directory.
 */
function seedBaselineRelease(packagedRoot, releaseDir) {
    if (!fs.existsSync(releaseDir)) {
        fs.mkdirSync(releaseDir, { recursive: true });
    }

    const rootEntries = fs.readdirSync(packagedRoot);
    for (const name of rootEntries) {
        if (name === 'package.json' || /\.(png|ico)$/i.test(name)) {
            const srcFile = path.join(packagedRoot, name);
            try {
                const stat = fs.lstatSync(srcFile);
                if (!stat.isFile() || stat.isSymbolicLink()) continue;
                deltaPatchService.writeFileAtomic(path.join(releaseDir, name), fs.readFileSync(srcFile));
            } catch (_) { }
        }
    }

    const srcDir = path.join(packagedRoot, 'src');
    if (fs.existsSync(srcDir)) {
        deltaPatchService.copyDirRecursive(srcDir, path.join(releaseDir, 'src'), { excludeSystemDirs: true });
    }
}

/**
 * Ensure node_modules bundled inside the packaged host (app.asar / app.asar.unpacked)
 * remain resolvable when loading an external delta release from %APPDATA%.
 */
function registerPackagedNodeModules(packagedRoot) {
    const candidates = [path.join(packagedRoot, 'node_modules')];
    if (/app\.asar$/i.test(packagedRoot)) {
        candidates.unshift(path.join(packagedRoot.replace(/app\.asar$/i, 'app.asar.unpacked'), 'node_modules'));
    }

    const existingPaths = process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : [];
    let changed = false;

    for (const candidate of candidates) {
        if (!fs.existsSync(candidate)) continue;
        if (!existingPaths.includes(candidate)) {
            existingPaths.unshift(candidate);
            changed = true;
        }
        if (Array.isArray(Module.globalPaths) && !Module.globalPaths.includes(candidate)) {
            Module.globalPaths.unshift(candidate);
        }
    }

    if (changed) {
        process.env.NODE_PATH = existingPaths.filter(Boolean).join(path.delimiter);
        if (typeof Module._initPaths === 'function') {
            Module._initPaths();
        }
    }
}

/**
 * Resolve which release directory should boot and apply the anti-brick rollback watchdog.
 * Exported for isolated unit testing.
 */
function resolveBootTarget({
    isPackaged,
    packagedRoot,
    packagedVersion,
    updatesRootDir,
    maxBootFailures = 2
}) {
    if (!isPackaged) {
        return {
            mode: 'dev',
            version: packagedVersion,
            mainPath: path.join(packagedRoot, 'src', 'main', 'index.js'),
            activeRoot: packagedRoot,
            rolledBack: false
        };
    }

    if (!isSafeReleaseVersion(packagedVersion)) {
        return {
            mode: 'packaged_fallback',
            version: packagedVersion,
            mainPath: path.join(packagedRoot, 'src', 'main', 'index.js'),
            activeRoot: packagedRoot,
            rolledBack: false,
            error: `Unsafe or invalid packaged version: ${String(packagedVersion)}`
        };
    }

    deltaPatchService.ensureUpdatesDirs(updatesRootDir);
    let state = deltaPatchService.readState(updatesRootDir);
    const baselineReleaseDir = path.join(updatesRootDir, 'releases', packagedVersion);

    const safeActiveVersion = state && isSafeReleaseVersion(state.activeVersion) ? state.activeVersion : null;
    const activeVersionDir = safeActiveVersion
        ? path.join(updatesRootDir, 'releases', safeActiveVersion)
        : null;

    // 1. First launch or host NSIS upgrade (packaged .exe newer than active delta bundle)
    const needsSeed = !state
        || !safeActiveVersion
        || versionHelper.compareVersions(packagedVersion, safeActiveVersion) > 0
        || !deltaPatchService.hasValidReleaseEntry(activeVersionDir);

    if (needsSeed) {
        const seedNonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
        const tempStageDir = path.join(updatesRootDir, 'staging', `seed-${packagedVersion}-${seedNonce}`);
        const backupOldDir = path.join(updatesRootDir, 'staging', `seed-bak-${packagedVersion}-${seedNonce}`);
        let movedOld = false;
        try {
            seedBaselineRelease(packagedRoot, tempStageDir);
            if (fs.existsSync(baselineReleaseDir)) {
                fs.renameSync(baselineReleaseDir, backupOldDir);
                movedOld = true;
            }
            try {
                fs.renameSync(tempStageDir, baselineReleaseDir);
            } catch (renameErr) {
                if (movedOld && fs.existsSync(backupOldDir) && !fs.existsSync(baselineReleaseDir)) {
                    try {
                        fs.renameSync(backupOldDir, baselineReleaseDir);
                        movedOld = false;
                    } catch (_) { }
                }
                throw renameErr;
            }
            if (movedOld && fs.existsSync(backupOldDir)) {
                try { fs.rmSync(backupOldDir, { recursive: true, force: true }); } catch (_) { }
                movedOld = false;
            }

            const nowIso = new Date().toISOString();
            deltaPatchService.writeStateAtomic(updatesRootDir, {
                activeVersion: packagedVersion,
                previousVersion: safeActiveVersion || null,
                lastKnownGoodVersion: packagedVersion,
                hostVersion: packagedVersion,
                pendingBootVersion: null,
                bootFailures: 0,
                seededAt: nowIso,
                updatedAt: nowIso
            });

            return {
                mode: 'seeded',
                version: packagedVersion,
                mainPath: path.join(baselineReleaseDir, 'src', 'main', 'index.js'),
                activeRoot: baselineReleaseDir,
                rolledBack: false
            };
        } catch (err) {
            if (movedOld && fs.existsSync(backupOldDir) && !fs.existsSync(baselineReleaseDir)) {
                try { fs.renameSync(backupOldDir, baselineReleaseDir); } catch (_) { }
            }
            return {
                mode: 'packaged_fallback',
                version: packagedVersion,
                mainPath: path.join(packagedRoot, 'src', 'main', 'index.js'),
                activeRoot: packagedRoot,
                rolledBack: false,
                error: err.message
            };
        } finally {
            try { if (fs.existsSync(tempStageDir)) fs.rmSync(tempStageDir, { recursive: true, force: true }); } catch (_) { }
            try { if (fs.existsSync(backupOldDir)) fs.rmSync(backupOldDir, { recursive: true, force: true }); } catch (_) { }
        }
    }

    // 2. Anti-Brick Watchdog: rollback if a newly activated delta fails >= maxBootFailures before healthy signal
    let rolledBack = false;
    if (state.pendingBootVersion && state.pendingBootVersion === safeActiveVersion) {
        const failures = Number(state.bootFailures || 0);
        if (failures >= maxBootFailures) {
            const candidates = [state.lastKnownGoodVersion, state.previousVersion, packagedVersion].filter(isSafeReleaseVersion);
            let fallbackVersion = null;
            for (const ver of candidates) {
                const candDir = path.join(updatesRootDir, 'releases', ver);
                if (ver !== safeActiveVersion && deltaPatchService.hasValidReleaseEntry(candDir)) {
                    fallbackVersion = ver;
                    break;
                }
            }

            if (fallbackVersion) {
                rolledBack = true;
                const failedVer = state.activeVersion;
                state = deltaPatchService.writeStateAtomic(updatesRootDir, {
                    ...state,
                    activeVersion: fallbackVersion,
                    pendingBootVersion: null,
                    bootFailures: 0,
                    lastRollback: {
                        fromVersion: failedVer,
                        toVersion: fallbackVersion,
                        reason: `Auto-rollback after ${failures} failed boot attempt(s)`,
                        at: new Date().toISOString()
                    },
                    updatedAt: new Date().toISOString()
                });
            } else {
                return {
                    mode: 'packaged_rollback',
                    version: packagedVersion,
                    mainPath: path.join(packagedRoot, 'src', 'main', 'index.js'),
                    activeRoot: packagedRoot,
                    rolledBack: true
                };
            }
        } else {
            state = deltaPatchService.writeStateAtomic(updatesRootDir, {
                ...state,
                bootFailures: failures + 1,
                updatedAt: new Date().toISOString()
            });
        }
    }

    const activeDir = path.join(updatesRootDir, 'releases', isSafeReleaseVersion(state.activeVersion) ? state.activeVersion : packagedVersion);
    if (!isSafeReleaseVersion(state.activeVersion) || !deltaPatchService.hasValidReleaseEntry(activeDir)) {
        return {
            mode: 'packaged_fallback',
            version: packagedVersion,
            mainPath: path.join(packagedRoot, 'src', 'main', 'index.js'),
            activeRoot: packagedRoot,
            rolledBack: true
        };
    }

    return {
        mode: 'delta_release',
        version: state.activeVersion,
        mainPath: path.join(activeDir, 'src', 'main', 'index.js'),
        activeRoot: activeDir,
        rolledBack
    };
}

function startApplication() {
    global.__SOLARI_PROCESS_START_MS__ = Date.now();
    const { app, BrowserWindow } = require('electron');
    app.setName('Solari');
    app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'Solari'));

    const gotTheLock = app.requestSingleInstanceLock();
    if (!gotTheLock) {
        console.log('[Solari Bootstrap] Another instance is already running. Quitting this one.');
        app.quit();
        process.exit(0);
    }
    global.__SOLARI_HAS_SINGLE_INSTANCE_LOCK__ = true;

    const packagedRoot = path.resolve(__dirname, '..', '..');
    const packagedVersion = app.isPackaged
        ? app.getVersion()
        : JSON.parse(fs.readFileSync(path.join(packagedRoot, 'package.json'), 'utf8')).version;
    const updatesRootDir = deltaPatchService.getUpdatesRootDir();

    registerPackagedNodeModules(packagedRoot);

    const target = resolveBootTarget({
        isPackaged: app.isPackaged,
        packagedRoot,
        packagedVersion,
        updatesRootDir
    });

    let bootMarkedHealthy = false;
    global.__SOLARI_ACTIVE_ROOT__ = target.activeRoot;
    global.__SOLARI_PACKAGED_ROOT__ = packagedRoot;
    global.__SOLARI_ACTIVE_VERSION__ = target.version;
    global.__SOLARI_HOST_VERSION__ = packagedVersion;
    global.__SOLARI_BOOT_MODE__ = target.mode;
    global.__SOLARI_ROLLED_BACK__ = Boolean(target.rolledBack);
    global.__SOLARI_MARK_BOOT_HEALTHY__ = () => {
        if (!app.isPackaged || bootMarkedHealthy) return;
        bootMarkedHealthy = true;
        try {
            deltaPatchService.markBootHealthy({
                rootDir: updatesRootDir,
                activeVersion: target.version
            });
        } catch (err) {
            console.warn('[Solari Bootstrap] markBootHealthy failed:', err.message);
        }
    };

    if (target.rolledBack) {
        console.warn(`[Solari Bootstrap] Rolled back safely to v${target.version} (mode=${target.mode}).`);
    }

    function resolveEarlyIconPath() {
        const candidates = [];
        if (app.isPackaged && process.resourcesPath) {
            candidates.push(path.join(process.resourcesPath, 'icon.png'));
        }
        candidates.push(path.join(target.activeRoot, 'SolariPhotoTransparente.png'));
        candidates.push(path.join(packagedRoot, 'SolariPhotoTransparente.png'));
        return candidates.find((p) => {
            try { return fs.existsSync(p); } catch (_) { return false; }
        }) || undefined;
    }

    let mainBooted = false;
    function bootMainEntry() {
        if (mainBooted) return;
        mainBooted = true;
        try {
            require(target.mainPath);
        } catch (err) {
            console.error(`[Solari Bootstrap] Failed to boot ${target.mainPath}:`, err);
            if (target.activeRoot !== packagedRoot) {
                console.warn('[Solari Bootstrap] Falling back to packaged host app.asar...');
                global.__SOLARI_ACTIVE_ROOT__ = packagedRoot;
                global.__SOLARI_ACTIVE_VERSION__ = packagedVersion;
                global.__SOLARI_BOOT_MODE__ = 'packaged_crash_fallback';
                global.__SOLARI_ROLLED_BACK__ = true;
                require(path.join(packagedRoot, 'src', 'main', 'index.js'));
            } else {
                throw err;
            }
        }
    }

    // Show Splash Screen immediately BEFORE parsing the 380KB+ main app module
    app.whenReady().then(() => {
        const launchedWithHidden = process.argv.includes('--hidden');
        if (launchedWithHidden) {
            bootMainEntry();
            return;
        }

        const earlySplash = new BrowserWindow({
            width: 300,
            height: 400,
            frame: false,
            transparent: false,
            resizable: false,
            alwaysOnTop: true,
            skipTaskbar: false,
            center: true,
            show: false,
            icon: resolveEarlyIconPath(),
            backgroundColor: '#0c0c0e',
            webPreferences: {
                nodeIntegration: true,
                contextIsolation: false
            }
        });

        global.__SOLARI_EARLY_SPLASH_WINDOW__ = earlySplash;
        earlySplash.on('closed', () => {
            if (global.__SOLARI_EARLY_SPLASH_WINDOW__ === earlySplash) {
                global.__SOLARI_EARLY_SPLASH_WINDOW__ = null;
            }
        });

        const fallbackTimer = setTimeout(bootMainEntry, 250);
        earlySplash.once('ready-to-show', () => {
            clearTimeout(fallbackTimer);
            if (!earlySplash.isDestroyed()) earlySplash.show();
            setImmediate(bootMainEntry);
        });

        const splashFile = path.join(target.activeRoot, 'src', 'renderer', 'splash.html');
        earlySplash.loadFile(splashFile).catch((err) => {
            console.warn('[Solari Bootstrap] Early splash load failed:', err.message);
            clearTimeout(fallbackTimer);
            bootMainEntry();
        });
    });
}

const isElectronMainProcess = Boolean(
    process.versions && process.versions.electron && process.type === 'browser'
);
if ((require.main === module || isElectronMainProcess) && !global.__SOLARI_BOOTSTRAP_STARTED__) {
    global.__SOLARI_BOOTSTRAP_STARTED__ = true;
    startApplication();
}

module.exports = {
    seedBaselineRelease,
    registerPackagedNodeModules,
    resolveBootTarget,
    startApplication
};
