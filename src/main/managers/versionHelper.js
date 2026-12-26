/**
 * versionHelper.js - Single source of truth for active bundle version & packaged host version
 * Solari APP - Delta Update Engine
 */

'use strict';

const fs = require('fs');
const path = require('path');

let electronApp = null;
try {
    electronApp = require('electron').app || null;
} catch (_) {
    electronApp = null;
}

/**
 * Returns the active application bundle root directory.
 * @returns {string}
 */
function getActiveAppRoot() {
    if (global.__SOLARI_ACTIVE_ROOT__ && fs.existsSync(global.__SOLARI_ACTIVE_ROOT__)) {
        return path.resolve(global.__SOLARI_ACTIVE_ROOT__);
    }
    return path.resolve(__dirname, '..', '..', '..');
}

/**
 * Reads the real active bundle version from <activeAppRoot>/package.json.
 * Essential so delta updates (which don't replace the Electron host .exe) report the new version.
 * @returns {string}
 */
function getAppVersion() {
    try {
        const pkgPath = path.join(getActiveAppRoot(), 'package.json');
        if (fs.existsSync(pkgPath)) {
            const raw = fs.readFileSync(pkgPath, 'utf8');
            const pkg = JSON.parse(raw);
            if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
                return pkg.version.trim();
            }
        }
    } catch (_) { }

    try {
        if (electronApp && typeof electronApp.getVersion === 'function') {
            return electronApp.getVersion();
        }
    } catch (_) { }

    return '0.0.0';
}

/**
 * Returns the packaged Electron host binary version.
 * In development mode, matches getAppVersion().
 * @returns {string}
 */
function getHostVersion() {
    try {
        if (electronApp && electronApp.isPackaged && typeof electronApp.getVersion === 'function') {
            return electronApp.getVersion();
        }
    } catch (_) { }
    return getAppVersion();
}

/**
 * Parse a SemVer string into numeric core segments and prerelease identifiers.
 * @param {string} raw
 * @returns {{ core: number[], prerelease: string[] }}
 */
function parseSemVer(raw) {
    const withoutMeta = String(raw ?? '').trim().replace(/^v/i, '').split('+')[0];
    const strictMatch = withoutMeta.match(/^(\d+(?:\.\d+)*)(?:-(.*))?$/);
    if (strictMatch) {
        const core = strictMatch[1].split('.').map((seg) => parseInt(seg, 10));
        const preStr = String(strictMatch[2] || '').trim();
        const prerelease = preStr ? preStr.split('.').filter(Boolean) : [];
        return { core, prerelease };
    }

    const core = withoutMeta.split('.').map((seg) => {
        const cleanSeg = seg.trim();
        return /^\d+$/.test(cleanSeg) ? parseInt(cleanSeg, 10) : 0;
    });
    return { core, prerelease: [] };
}

function comparePrerelease(pre1, pre2) {
    const has1 = pre1.length > 0;
    const has2 = pre2.length > 0;
    if (!has1 && !has2) return 0;
    if (!has1) return 1;  // Release > prerelease
    if (!has2) return -1; // Prerelease < release

    const len = Math.max(pre1.length, pre2.length);
    for (let i = 0; i < len; i++) {
        if (i >= pre1.length) return -1;
        if (i >= pre2.length) return 1;
        const a = pre1[i];
        const b = pre2[i];
        if (a === b) continue;
        const aNum = /^\d+$/.test(a);
        const bNum = /^\d+$/.test(b);
        if (aNum && bNum) {
            const na = parseInt(a, 10);
            const nb = parseInt(b, 10);
            if (na !== nb) return na > nb ? 1 : -1;
        } else if (aNum !== bNum) {
            return aNum ? -1 : 1; // SemVer: numeric < alphanumeric
        } else {
            return a > b ? 1 : -1;
        }
    }
    return 0;
}

/**
 * Compare two semantic versions.
 * @param {string} v1
 * @param {string} v2
 * @returns {number} 1 if v1 > v2, -1 if v1 < v2, 0 if equal
 */
function compareVersions(v1, v2) {
    const parsed1 = parseSemVer(v1);
    const parsed2 = parseSemVer(v2);
    const maxLen = Math.max(parsed1.core.length, parsed2.core.length);
    for (let i = 0; i < maxLen; i++) {
        const a = parsed1.core[i] || 0;
        const b = parsed2.core[i] || 0;
        if (a > b) return 1;
        if (a < b) return -1;
    }
    return comparePrerelease(parsed1.prerelease, parsed2.prerelease);
}

module.exports = {
    getActiveAppRoot,
    getAppVersion,
    getHostVersion,
    parseSemVer,
    compareVersions
};
