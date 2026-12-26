/**
 * buildDeltaRelease.js - Automated Delta Patch (.zip), Full Bundle & Manifest generator for Solari APP
 *
 * Usage:
 *   npm run build:delta
 *   npm run build:delta -- --version 2.1.1 --min-host-version 2.1.0 --max-deltas 5
 */

'use strict';

const fs = require('fs');
const path = require('path');
const zipUtils = require('../src/main/managers/zipUtils');
const versionHelper = require('../src/main/managers/versionHelper');
const deltaPatchService = require('../src/main/managers/deltaPatchService');

const IGNORED_FILE_PATTERNS = [
    /^\.DS_Store$/i,
    /^Thumbs\.db$/i,
    /\.log$/i,
    /\.bak$/i,
    /\.diff$/i,
    /^mock_.*\.html$/i
];

function shouldIgnoreFile(fileName) {
    return IGNORED_FILE_PATTERNS.some((re) => re.test(fileName));
}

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
 * Collect app payload matching package.json -> build.files:
 * package.json, root *.png / *.ico, and src/**\/*
 */
function collectAppFiles(projectDir) {
    const entries = [];
    const filesSha256 = {};

    const rootItems = fs.readdirSync(projectDir).sort();
    for (const item of rootItems) {
        if (shouldIgnoreFile(item)) continue;
        if (item !== 'package.json' && !/\.(png|ico)$/i.test(item)) continue;
        const fullPath = path.join(projectDir, item);
        const stat = fs.lstatSync(fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        const data = fs.readFileSync(fullPath);
        entries.push({ name: item, data });
        filesSha256[item] = deltaPatchService.sha256Buffer(data);
    }

    const walk = (absDir, relPosixPrefix) => {
        if (!fs.existsSync(absDir)) return;
        const items = fs.readdirSync(absDir).sort();
        for (const item of items) {
            if (deltaPatchService.EXCLUDED_DIRS.has(item) || shouldIgnoreFile(item)) continue;
            const fullPath = path.join(absDir, item);
            const relPath = relPosixPrefix ? `${relPosixPrefix}/${item}` : item;
            const stat = fs.lstatSync(fullPath);
            if (stat.isSymbolicLink()) continue;
            if (stat.isDirectory()) {
                walk(fullPath, relPath);
            } else if (stat.isFile()) {
                const data = fs.readFileSync(fullPath);
                entries.push({ name: relPath, data });
                filesSha256[relPath] = deltaPatchService.sha256Buffer(data);
            }
        }
    };

    walk(path.join(projectDir, 'src'), 'src');
    entries.sort((a, b) => a.name.localeCompare(b.name));

    return { entries, filesSha256 };
}

function loadPreviousSnapshots(snapshotsDir, currentVersion, maxCount = 5) {
    if (!Number.isFinite(maxCount) || maxCount <= 0) return [];
    if (!fs.existsSync(snapshotsDir)) return [];

    const dirs = fs.readdirSync(snapshotsDir)
        .filter((d) => {
            if (!isSafeReleaseVersion(d) || d === currentVersion) return false;
            return fs.existsSync(path.join(snapshotsDir, d, 'snapshot.json'));
        })
        .sort((a, b) => versionHelper.compareVersions(b, a));

    const snapshots = [];
    for (const dirName of dirs) {
        try {
            const snap = JSON.parse(fs.readFileSync(path.join(snapshotsDir, dirName, 'snapshot.json'), 'utf8'));
            if (snap && snap.filesSha256 && snap.version === dirName && snap.version !== currentVersion) {
                snapshots.push(snap);
                if (snapshots.length >= maxCount) break;
            }
        } catch (_) { }
    }
    return snapshots;
}

/**
 * Generate full bundle zip, per-version delta zips, delta-manifest.json, and release snapshot.
 */
function buildDeltaRelease(options = {}) {
    const projectDir = path.resolve(options.projectDir || path.join(__dirname, '..'));
    const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
    const version = deltaPatchService.assertSafeReleaseVersion(String(options.version || pkg.version || '0.0.0').trim());
    const minHostVersion = deltaPatchService.assertSafeReleaseVersion(
        String(options.minHostVersion || version).trim()
    );
    const outDir = path.resolve(options.outDir || path.join(projectDir, 'Solari - Programa', 'delta'));
    const snapshotsDir = path.resolve(options.snapshotsDir || path.join(projectDir, 'release-snapshots'));
    const maxDeltas = Number.isFinite(options.maxDeltas) ? options.maxDeltas : 5;

    fs.mkdirSync(outDir, { recursive: true });
    fs.mkdirSync(snapshotsDir, { recursive: true });

    const { entries, filesSha256 } = collectAppFiles(projectDir);
    const entryMap = new Map(entries.map((e) => [e.name, e.data]));

    // 1. Write lightweight full app bundle (solari-bundle-<version>.zip)
    const fullBundleName = `solari-bundle-${version}.zip`;
    const fullBundlePath = path.join(outDir, fullBundleName);
    const fullBundleSize = zipUtils.writeZipFile(fullBundlePath, entries);
    const fullBundleSha256 = deltaPatchService.sha256File(fullBundlePath);

    // 2. Generate delta patches against previous snapshots
    const previousSnapshots = loadPreviousSnapshots(snapshotsDir, version, maxDeltas);
    const deltas = {};
    const artifacts = [
        { name: fullBundleName, size: fullBundleSize, kind: 'full_bundle', sha256: fullBundleSha256 }
    ];

    for (const prev of previousSnapshots) {
        const prevHashes = prev.filesSha256 || {};
        const changedEntries = [];
        const removedFiles = [];

        for (const [relPath, currentHash] of Object.entries(filesSha256)) {
            if (prevHashes[relPath] !== currentHash) {
                changedEntries.push({ name: relPath, data: entryMap.get(relPath) });
            }
        }
        for (const relPath of Object.keys(prevHashes)) {
            if (!(relPath in filesSha256)) {
                removedFiles.push(relPath);
            }
        }

        const deltaName = `solari-delta-${prev.version}-to-${version}.zip`;
        const deltaPath = path.join(outDir, deltaName);
        const deltaSize = zipUtils.writeZipFile(deltaPath, changedEntries);
        const deltaSha256 = deltaPatchService.sha256File(deltaPath);

        deltas[prev.version] = {
            url: deltaName,
            sha256: deltaSha256,
            size: deltaSize,
            changedCount: changedEntries.length,
            removedFiles
        };
        artifacts.push({
            name: deltaName,
            size: deltaSize,
            kind: `delta (${prev.version} -> ${version}, ${changedEntries.length} changed, ${removedFiles.length} removed)`,
            sha256: deltaSha256
        });
    }

    // 3. Write delta-manifest.json
    const manifest = {
        version,
        minHostVersion,
        releaseDate: new Date().toISOString(),
        fullBundle: {
            url: fullBundleName,
            sha256: fullBundleSha256,
            size: fullBundleSize
        },
        deltas,
        filesSha256
    };
    const manifestPath = path.join(outDir, 'delta-manifest.json');
    deltaPatchService.writeJsonAtomic(manifestPath, manifest);

    // 4. Save snapshot for future delta diffs
    const snapDir = path.join(snapshotsDir, version);
    fs.mkdirSync(snapDir, { recursive: true });
    deltaPatchService.writeJsonAtomic(path.join(snapDir, 'snapshot.json'), {
        version,
        createdAt: manifest.releaseDate,
        fileCount: entries.length,
        filesSha256
    });

    return {
        version,
        minHostVersion,
        outDir,
        manifestPath,
        manifest,
        artifacts,
        fileCount: entries.length
    };
}

function parseCliArgs(argv) {
    const opts = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--version' && argv[i + 1]) opts.version = argv[++i];
        else if (arg === '--min-host-version' && argv[i + 1]) opts.minHostVersion = argv[++i];
        else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
        else if (arg === '--snapshots-dir' && argv[i + 1]) opts.snapshotsDir = argv[++i];
        else if (arg === '--max-deltas' && argv[i + 1]) opts.maxDeltas = parseInt(argv[++i], 10);
    }
    return opts;
}

if (require.main === module) {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = buildDeltaRelease(opts);
    console.log(`\n[buildDeltaRelease] Built Solari delta release v${result.version} (${result.fileCount} files)`);
    console.log(`[buildDeltaRelease] Output: ${result.outDir}\n`);
    for (const art of result.artifacts) {
        const kb = (art.size / 1024).toFixed(1);
        console.log(`  - ${art.name} (${kb} KB)  [${art.kind}]`);
    }
    console.log(`  - delta-manifest.json\n`);
}

module.exports = {
    collectAppFiles,
    loadPreviousSnapshots,
    buildDeltaRelease
};
