/**
 * deltaPatchService.js - Versioned bundle staging, SHA-256 verification, atomic activation & rollback
 * Solari APP - Delta Update Engine
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zipUtils = require('./zipUtils');

const EXCLUDED_DIRS = new Set([
    'node_modules',
    'dist',
    'Solari - Programa',
    'electron-cache',
    'release-snapshots',
    'plugins',
    'build',
    '.git',
    '.vscode',
    '.github'
]);

const HASH_CHUNK_BYTES = 64 * 1024; // 64 KB chunks to avoid RAM spikes

/**
 * Resolve writable root directory for delta releases (%APPDATA%/Solari/app-updates).
 * @param {string} [overrideRoot]
 * @returns {string}
 */
function getUpdatesRootDir(overrideRoot) {
    if (overrideRoot && typeof overrideRoot === 'string') {
        return path.resolve(overrideRoot);
    }
    if (process.env.SOLARI_UPDATES_DIR) {
        return path.resolve(process.env.SOLARI_UPDATES_DIR);
    }
    try {
        const electronApp = require('electron').app;
        if (electronApp && typeof electronApp.getPath === 'function') {
            return path.join(electronApp.getPath('userData'), 'app-updates');
        }
    } catch (_) { }
    return path.join(os.tmpdir(), 'solari-app-updates');
}

function ensureUpdatesDirs(rootDir) {
    const dirs = [
        rootDir,
        path.join(rootDir, 'releases'),
        path.join(rootDir, 'staging'),
        path.join(rootDir, 'cache')
    ];
    for (const dir of dirs) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }
}

function sha256Buffer(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}

function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    const fd = fs.openSync(filePath, 'r');
    try {
        let bytesRead;
        while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
            hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
        }
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex').toLowerCase();
}

function getStatePath(rootDir) {
    return path.join(rootDir, 'state.json');
}

function getLastManifestPath(rootDir) {
    return path.join(rootDir, 'last-applied-manifest.json');
}

function readState(rootDir) {
    try {
        const statePath = getStatePath(rootDir);
        if (!fs.existsSync(statePath)) return null;
        const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
        return null;
    }
}

function assertSafeReleaseVersion(version) {
    const str = typeof version === 'string' ? version : String(version ?? '');
    const trimmed = str.trim();
    if (!trimmed || trimmed !== str) {
        throw new Error(`Invalid release version: ${str}`);
    }
    if (
        trimmed === '.'
        || trimmed === '..'
        || trimmed.includes('..')
        || trimmed.includes('/')
        || trimmed.includes('\\')
        || trimmed.includes('\0')
        || trimmed.includes(':')
    ) {
        throw new Error(`Unsafe release version blocked: ${str}`);
    }
    return trimmed;
}

function writeFileAtomic(filePath, data, encoding) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    let fd = null;
    try {
        fd = fs.openSync(tmpPath, 'w');
        if (encoding) {
            fs.writeFileSync(fd, data, encoding);
        } else {
            fs.writeFileSync(fd, data);
        }
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmpPath, filePath);
    } catch (err) {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch (_) { }
        }
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { }
        throw err;
    }
}

function writeJsonAtomic(filePath, data) {
    writeFileAtomic(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function writeStateAtomic(rootDir, state) {
    ensureUpdatesDirs(rootDir);
    writeJsonAtomic(getStatePath(rootDir), state);
    return state;
}

function readLastAppliedManifest(rootDir) {
    try {
        const manifestPath = getLastManifestPath(rootDir);
        if (!fs.existsSync(manifestPath)) return null;
        return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (_) {
        return null;
    }
}

function writeLastAppliedManifest(rootDir, manifest) {
    if (!manifest || typeof manifest !== 'object') return;
    ensureUpdatesDirs(rootDir);
    writeJsonAtomic(getLastManifestPath(rootDir), manifest);
}

function safeRemoveDir(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return;
    fs.rmSync(dirPath, { recursive: true, force: true });
}

function lstatSafe(targetPath) {
    try {
        return fs.lstatSync(targetPath);
    } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
    }
}

function hasSymlinkSegment(resolvedRoot, relPosixPath, { includeLeaf = true } = {}) {
    const segments = String(relPosixPath || '').split('/').filter(Boolean);
    const limit = includeLeaf ? segments.length : Math.max(0, segments.length - 1);
    let cursor = resolvedRoot;
    for (let i = 0; i < limit; i++) {
        cursor = path.join(cursor, segments[i]);
        const stat = lstatSafe(cursor);
        if (!stat) return false;
        if (stat.isSymbolicLink()) return true;
    }
    return false;
}

/**
 * Recursively copy a directory using readFileSync/writeFileSync (compatible with app.asar).
 * Skips symlinks in source and blocks writing over symlinks in destination.
 * @param {string} srcDir
 * @param {string} destDir
 * @param {{ excludeSystemDirs?: boolean }} [options]
 */
function copyDirRecursive(srcDir, destDir, options = {}) {
    const excludeSystemDirs = Boolean(options.excludeSystemDirs);
    const destStat = lstatSafe(destDir);
    if (destStat && destStat.isSymbolicLink()) {
        throw new Error(`Write blocked on symbolic link directory: ${destDir}`);
    }
    if (!destStat) {
        fs.mkdirSync(destDir, { recursive: true });
    }
    const entries = fs.readdirSync(srcDir);
    for (const name of entries) {
        if (excludeSystemDirs && EXCLUDED_DIRS.has(name)) continue;
        const srcPath = path.join(srcDir, name);
        const destPath = path.join(destDir, name);
        const stat = fs.lstatSync(srcPath);
        if (stat.isSymbolicLink()) continue;
        const destEntryStat = lstatSafe(destPath);
        if (destEntryStat && destEntryStat.isSymbolicLink()) {
            throw new Error(`Write blocked on symbolic link: ${destPath}`);
        }
        if (stat.isDirectory()) {
            copyDirRecursive(srcPath, destPath, options);
        } else if (stat.isFile()) {
            fs.writeFileSync(destPath, fs.readFileSync(srcPath));
        }
    }
}

/**
 * Verify that a directory contains the minimum files required to boot Solari APP.
 * @param {string} dir
 * @returns {boolean}
 */
function hasValidReleaseEntry(dir) {
    if (!dir) return false;
    return fs.existsSync(path.join(dir, 'package.json'))
        && fs.existsSync(path.join(dir, 'src', 'main', 'index.js'));
}

/**
 * Verify all files in dir match expected { relativePosixPath: sha256Hex }.
 * @param {string} dir
 * @param {Record<string, string>} filesSha256
 * @returns {{ valid: boolean, missing: string[], mismatched: string[] }}
 */
function verifyDirectoryHashes(dir, filesSha256 = {}) {
    const missing = [];
    const mismatched = [];
    const resolvedRoot = path.resolve(dir);

    for (const [relPath, expectedHash] of Object.entries(filesSha256 || {})) {
        const safeRel = zipUtils.assertSafeZipEntryPath(relPath);
        const fullPath = path.resolve(resolvedRoot, ...safeRel.split('/'));
        if (!fullPath.startsWith(resolvedRoot + path.sep)) {
            missing.push(relPath);
            continue;
        }
        if (hasSymlinkSegment(resolvedRoot, safeRel, { includeLeaf: true })) {
            missing.push(relPath);
            continue;
        }
        const stat = lstatSafe(fullPath);
        if (!stat || !stat.isFile()) {
            missing.push(relPath);
            continue;
        }
        const actual = sha256File(fullPath);
        if (actual !== String(expectedHash || '').toLowerCase()) {
            mismatched.push(relPath);
        }
    }

    return {
        valid: missing.length === 0 && mismatched.length === 0,
        missing,
        mismatched
    };
}

/**
 * Promote a verified staging directory into releases/<targetVersion>.
 */
function promoteStagingToRelease(rootDir, stagingDir, targetVersion) {
    const safeVersion = assertSafeReleaseVersion(targetVersion);
    const releasesRoot = path.resolve(rootDir, 'releases');
    const releaseDir = path.resolve(releasesRoot, safeVersion);
    if (!releaseDir.startsWith(releasesRoot + path.sep)) {
        throw new Error(`Release directory outside allowed root: ${safeVersion}`);
    }
    const backupOldDir = `${releaseDir}.old.${Date.now()}`;
    let movedOld = false;

    try {
        if (fs.existsSync(releaseDir)) {
            fs.renameSync(releaseDir, backupOldDir);
            movedOld = true;
        }
        fs.renameSync(stagingDir, releaseDir);
        safeRemoveDir(backupOldDir);
        return releaseDir;
    } catch (err) {
        // Fallback to copy on transient Windows file lock
        try {
            safeRemoveDir(releaseDir);
            copyDirRecursive(stagingDir, releaseDir);
            safeRemoveDir(stagingDir);
            safeRemoveDir(backupOldDir);
            return releaseDir;
        } catch (copyErr) {
            safeRemoveDir(releaseDir);
            if (movedOld && fs.existsSync(backupOldDir)) {
                try { fs.renameSync(backupOldDir, releaseDir); } catch (_) { }
            }
            safeRemoveDir(stagingDir);
            throw copyErr;
        }
    }
}

/**
 * Apply a delta patch (.zip containing only changed/added files) in staging and verify SHA-256.
 */
function stageDeltaPatch({
    rootDir,
    baseReleaseDir,
    targetVersion,
    zipPath,
    expectedZipSha256,
    removedFiles = [],
    filesSha256 = {}
}) {
    ensureUpdatesDirs(rootDir);
    if (!baseReleaseDir || !fs.existsSync(baseReleaseDir)) {
        throw new Error('Base release directory not found for delta patch.');
    }
    if (!zipPath || !fs.existsSync(zipPath)) {
        throw new Error('Delta patch .zip file not found.');
    }
    if (expectedZipSha256) {
        const actualZipHash = sha256File(zipPath);
        if (actualZipHash !== String(expectedZipSha256).toLowerCase()) {
            throw new Error(`Delta zip SHA-256 mismatch (expected ${expectedZipSha256}, got ${actualZipHash}).`);
        }
    }

    const safeTarget = assertSafeReleaseVersion(targetVersion);
    const stagingDir = path.join(rootDir, 'staging', safeTarget);
    safeRemoveDir(stagingDir);
    fs.mkdirSync(stagingDir, { recursive: true });

    try {
        // 1. Clone unchanged files from current release into staging
        copyDirRecursive(baseReleaseDir, stagingDir, { excludeSystemDirs: true });

        // 2. Delete files removed in this update
        const resolvedStaging = path.resolve(stagingDir);
        for (const rel of (Array.isArray(removedFiles) ? removedFiles : [])) {
            const safeRel = zipUtils.assertSafeZipEntryPath(rel);
            const targetFile = path.resolve(resolvedStaging, ...safeRel.split('/'));
            if (!targetFile.startsWith(resolvedStaging + path.sep)) continue;
            if (hasSymlinkSegment(resolvedStaging, safeRel, { includeLeaf: false })) {
                throw new Error(`File removal blocked through symbolic link: ${safeRel}`);
            }
            if (lstatSafe(targetFile)) {
                fs.unlinkSync(targetFile);
            }
        }

        // 3. Extract changed/added files from delta .zip
        zipUtils.extractZipToDir(zipPath, stagingDir);

        // 4. Verify full SHA-256 integrity of resulting tree
        if (filesSha256 && Object.keys(filesSha256).length > 0) {
            const check = verifyDirectoryHashes(stagingDir, filesSha256);
            if (!check.valid) {
                throw new Error(`Post-delta integrity failed (missing: ${check.missing.length}, mismatched: ${check.mismatched.length}).`);
            }
        }

        // 5. Confirm critical boot files exist
        if (!hasValidReleaseEntry(stagingDir)) {
            throw new Error('Resulting delta bundle is missing package.json or src/main/index.js.');
        }

        return promoteStagingToRelease(rootDir, stagingDir, safeTarget);
    } catch (err) {
        safeRemoveDir(stagingDir);
        throw err;
    }
}

/**
 * Apply a lightweight full app code bundle (.zip) in staging and verify SHA-256.
 */
function stageFullBundle({
    rootDir,
    targetVersion,
    zipPath,
    expectedZipSha256,
    filesSha256 = {}
}) {
    ensureUpdatesDirs(rootDir);
    if (!zipPath || !fs.existsSync(zipPath)) {
        throw new Error('Full bundle .zip file not found.');
    }
    if (expectedZipSha256) {
        const actualZipHash = sha256File(zipPath);
        if (actualZipHash !== String(expectedZipSha256).toLowerCase()) {
            throw new Error(`Full bundle SHA-256 mismatch (expected ${expectedZipSha256}, got ${actualZipHash}).`);
        }
    }

    const safeTarget = assertSafeReleaseVersion(targetVersion);
    const stagingDir = path.join(rootDir, 'staging', safeTarget);
    safeRemoveDir(stagingDir);
    fs.mkdirSync(stagingDir, { recursive: true });

    try {
        zipUtils.extractZipToDir(zipPath, stagingDir);

        if (filesSha256 && Object.keys(filesSha256).length > 0) {
            const check = verifyDirectoryHashes(stagingDir, filesSha256);
            if (!check.valid) {
                throw new Error(`Full bundle integrity failed (missing: ${check.missing.length}, mismatched: ${check.mismatched.length}).`);
            }
        }

        if (!hasValidReleaseEntry(stagingDir)) {
            throw new Error('Full bundle is missing package.json or src/main/index.js.');
        }

        return promoteStagingToRelease(rootDir, stagingDir, safeTarget);
    } catch (err) {
        safeRemoveDir(stagingDir);
        throw err;
    }
}

/**
 * Atomically activate a staged release inside releases/<targetVersion>.
 */
function activateVersion({ rootDir, targetVersion, currentVersion, hostVersion, manifest = null }) {
    const safeTarget = assertSafeReleaseVersion(targetVersion);
    const releaseDir = path.join(rootDir, 'releases', safeTarget);
    if (!hasValidReleaseEntry(releaseDir)) {
        throw new Error(`Release v${safeTarget} is not ready for activation.`);
    }

    const prevState = readState(rootDir) || {};
    const nextState = {
        activeVersion: safeTarget,
        previousVersion: currentVersion || prevState.activeVersion || null,
        lastKnownGoodVersion: prevState.lastKnownGoodVersion || currentVersion || prevState.activeVersion || null,
        hostVersion: hostVersion || prevState.hostVersion || safeTarget,
        pendingBootVersion: safeTarget,
        bootFailures: 0,
        updatedAt: new Date().toISOString()
    };

    writeStateAtomic(rootDir, nextState);
    if (manifest) {
        writeLastAppliedManifest(rootDir, {
            ...manifest,
            appliedAt: new Date().toISOString()
        });
    }

    // Clean up temporary downloaded archives after activation
    try {
        const cacheDir = path.join(rootDir, 'cache');
        if (fs.existsSync(cacheDir)) {
            for (const file of fs.readdirSync(cacheDir)) {
                try { fs.unlinkSync(path.join(cacheDir, file)); } catch (_) { }
            }
        }
    } catch (_) { }

    return nextState;
}

/**
 * Confirm the active release booted cleanly, clearing the anti-brick pending flag and pruning old releases.
 */
function markBootHealthy({ rootDir, activeVersion }) {
    const state = readState(rootDir);
    if (!state || state.activeVersion !== activeVersion) return state;

    const needsUpdate = state.pendingBootVersion === activeVersion
        || Number(state.bootFailures || 0) > 0
        || state.lastKnownGoodVersion !== activeVersion;

    let nextState = state;
    if (needsUpdate) {
        nextState = {
            ...state,
            pendingBootVersion: null,
            bootFailures: 0,
            lastKnownGoodVersion: activeVersion,
            updatedAt: new Date().toISOString()
        };
        writeStateAtomic(rootDir, nextState);
    }

    pruneOldReleases(rootDir, [
        activeVersion,
        nextState.previousVersion,
        nextState.lastKnownGoodVersion,
        nextState.hostVersion
    ]);

    return nextState;
}

/**
 * Remove old release directories keeping only protected versions.
 */
function pruneOldReleases(rootDir, keepVersions = []) {
    try {
        const keepSet = new Set((keepVersions || []).filter(Boolean).map(String));
        const releasesDir = path.join(rootDir, 'releases');
        if (!fs.existsSync(releasesDir)) return 0;

        let removed = 0;
        for (const entry of fs.readdirSync(releasesDir)) {
            if (!keepSet.has(entry)) {
                safeRemoveDir(path.join(releasesDir, entry));
                removed++;
            }
        }
        return removed;
    } catch (_) {
        return 0;
    }
}

module.exports = {
    EXCLUDED_DIRS,
    getUpdatesRootDir,
    ensureUpdatesDirs,
    assertSafeReleaseVersion,
    sha256Buffer,
    sha256File,
    readState,
    writeFileAtomic,
    writeJsonAtomic,
    writeStateAtomic,
    readLastAppliedManifest,
    writeLastAppliedManifest,
    copyDirRecursive,
    hasValidReleaseEntry,
    verifyDirectoryHashes,
    stageDeltaPatch,
    stageFullBundle,
    activateVersion,
    markBootHealthy,
    pruneOldReleases
};
