/**
 * zipUtils.js - Pure Node.js PKZIP utility (zlib + CRC-32 + Zip Slip & symlink protection)
 * Solari APP - Delta Update Engine
 */

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Precomputed CRC-32 lookup table (IEEE 802.3 polynomial)
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

const MAX_ENTRY_UNCOMPRESSED_BYTES = 128 * 1024 * 1024; // 128 MB per entry
const MAX_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB per archive

/**
 * Compute IEEE 802.3 CRC-32 of a Buffer.
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Validate and normalize a ZIP entry path against Zip Slip and unsafe characters.
 * @param {string} rawName
 * @returns {string} Safe POSIX relative path
 */
function assertSafeZipEntryPath(rawName) {
    if (typeof rawName !== 'string' || !rawName.trim()) {
        throw new Error('Invalid or empty ZIP entry path.');
    }
    if (rawName.includes('\0')) {
        throw new Error(`ZIP entry contains null byte: ${rawName}`);
    }
    const normalized = rawName.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
        throw new Error(`Absolute ZIP path blocked (Zip Slip): ${rawName}`);
    }
    const segments = normalized.split('/').filter(Boolean);
    if (segments.length === 0) {
        throw new Error(`Empty ZIP entry path: ${rawName}`);
    }
    for (const seg of segments) {
        if (seg === '.' || seg === '..') {
            throw new Error(`Path traversal segment blocked in ZIP (Zip Slip): ${rawName}`);
        }
    }
    return segments.join('/');
}

function assertUniqueZipEntryName(seenNames, safeName) {
    const foldKey = safeName.toLowerCase();
    if (seenNames.has(foldKey)) {
        const prevName = seenNames.get(foldKey);
        if (prevName === safeName) {
            throw new Error(`Duplicate ZIP entry blocked: ${safeName}`);
        }
        throw new Error(`Case-insensitive collision (Windows) blocked in ZIP: ${safeName} vs ${prevName}`);
    }
    seenNames.set(foldKey, safeName);
}

/**
 * Create a standard PKZIP Buffer from a list of { name, data } entries.
 * @param {Array<{ name: string, data: Buffer|string }>} entries
 * @returns {Buffer}
 */
function createZipBuffer(entries = []) {
    const localChunks = [];
    const centralChunks = [];
    const seenNames = new Map();
    let offset = 0;

    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    for (const entry of entries) {
        const safeName = assertSafeZipEntryPath(entry.name);
        assertUniqueZipEntryName(seenNames, safeName);
        const nameBuf = Buffer.from(safeName, 'utf8');
        const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
        const crc = crc32(rawData);

        const deflated = zlib.deflateRawSync(rawData, { level: 9 });
        const useDeflate = deflated.length < rawData.length;
        const method = useDeflate ? 8 : 0;
        const payload = useDeflate ? deflated : rawData;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
        localHeader.writeUInt16LE(20, 4);         // Version needed (2.0)
        localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
        localHeader.writeUInt16LE(method, 8);     // Compression method
        localHeader.writeUInt16LE(dosTime, 10);
        localHeader.writeUInt16LE(dosDate, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(payload.length, 18);
        localHeader.writeUInt32LE(rawData.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);         // Extra field length

        localChunks.push(localHeader, nameBuf, payload);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
        centralHeader.writeUInt16LE(20, 4);         // Version made by
        centralHeader.writeUInt16LE(20, 6);         // Version needed
        centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 flag
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(dosTime, 12);
        centralHeader.writeUInt16LE(dosDate, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(payload.length, 20);
        centralHeader.writeUInt32LE(rawData.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);         // Extra length
        centralHeader.writeUInt16LE(0, 32);         // Comment length
        centralHeader.writeUInt16LE(0, 34);         // Disk number
        centralHeader.writeUInt16LE(0, 36);         // Internal attrs
        centralHeader.writeUInt32LE(0, 38);         // External attrs
        centralHeader.writeUInt32LE(offset, 42);    // Local header offset

        centralChunks.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + payload.length;
    }

    const centralDirBuf = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDirBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralDirBuf, eocd]);
}

/**
 * Atomically write a PKZIP archive to disk (.tmp + fsync + rename).
 * @param {string} destPath
 * @param {Array<{ name: string, data: Buffer|string }>} entries
 * @returns {number} Archive byte size
 */
function writeZipFile(destPath, entries) {
    const dir = path.dirname(destPath);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const buf = createZipBuffer(entries);
    const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
    let fd = null;
    try {
        fd = fs.openSync(tmpPath, 'w');
        fs.writeFileSync(fd, buf);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmpPath, destPath);
        return buf.length;
    } catch (err) {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch (_) { }
        }
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) { }
        throw err;
    }
}

/**
 * Parse and verify all entries from a PKZIP Buffer (including CRC-32 checks).
 * @param {Buffer} zipBuffer
 * @returns {Array<{ name: string, isDirectory: boolean, data: Buffer, crc32: number }>}
 */
function readZipEntries(zipBuffer) {
    if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
        throw new Error('Invalid or truncated ZIP archive.');
    }

    const minOffset = Math.max(0, zipBuffer.length - 65557);
    let eocdOffset = -1;
    for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
        if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset === -1) {
        throw new Error('EOCD signature not found in ZIP archive.');
    }

    const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
    const centralSize = zipBuffer.readUInt32LE(eocdOffset + 12);
    const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

    if (centralOffset + centralSize > eocdOffset) {
        throw new Error('ZIP central directory exceeds archive bounds.');
    }

    const results = [];
    const seenNames = new Map();
    let cursor = centralOffset;
    let totalUncompressedBytes = 0;

    for (let i = 0; i < totalEntries; i++) {
        if (cursor + 46 > eocdOffset || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
            throw new Error('Corrupted ZIP central directory header.');
        }

        const method = zipBuffer.readUInt16LE(cursor + 10);
        const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
        const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
        const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
        const nameLen = zipBuffer.readUInt16LE(cursor + 28);
        const extraLen = zipBuffer.readUInt16LE(cursor + 30);
        const commentLen = zipBuffer.readUInt16LE(cursor + 32);
        const localOffset = zipBuffer.readUInt32LE(cursor + 42);

        const entryHeaderEnd = cursor + 46 + nameLen + extraLen + commentLen;
        if (entryHeaderEnd > eocdOffset) {
            throw new Error('ZIP central directory entry exceeds archive bounds.');
        }

        const rawName = zipBuffer.toString('utf8', cursor + 46, cursor + 46 + nameLen);
        cursor = entryHeaderEnd;

        const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\');
        const safeName = assertSafeZipEntryPath(rawName);
        assertUniqueZipEntryName(seenNames, safeName);
        if (isDirectory) {
            results.push({ name: safeName, isDirectory: true, data: Buffer.alloc(0), crc32: 0 });
            continue;
        }

        if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
            throw new Error(`ZIP entry exceeds maximum allowed size (${MAX_ENTRY_UNCOMPRESSED_BYTES} bytes): ${safeName}`);
        }
        if (totalUncompressedBytes + uncompressedSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
            throw new Error(`Total uncompressed ZIP size exceeds safety limit (${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes).`);
        }

        if (localOffset + 30 > centralOffset || zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
            throw new Error(`Invalid local ZIP header for entry: ${safeName}`);
        }

        const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
        const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
        const localNameStart = localOffset + 30;
        const localNameEnd = localNameStart + localNameLen;
        const dataStart = localNameEnd + localExtraLen;
        if (dataStart > centralOffset) {
            throw new Error(`Local ZIP header exceeds bounds for entry: ${safeName}`);
        }
        const localRawName = zipBuffer.toString('utf8', localNameStart, localNameEnd);
        if (localRawName !== rawName) {
            throw new Error(`Filename mismatch between central and local ZIP headers: ${safeName}`);
        }
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > centralOffset) {
            throw new Error(`Truncated ZIP entry data: ${safeName}`);
        }

        const compressedSlice = zipBuffer.subarray(dataStart, dataEnd);
        let data;
        if (method === 0) {
            data = Buffer.from(compressedSlice);
        } else if (method === 8) {
            data = zlib.inflateRawSync(compressedSlice, {
                maxOutputLength: Math.max(1, uncompressedSize)
            });
        } else {
            throw new Error(`Unsupported ZIP compression method (${method}) for ${safeName}`);
        }

        if (data.length !== uncompressedSize) {
            throw new Error(`Uncompressed size mismatch for ${safeName}: expected ${uncompressedSize}, got ${data.length}`);
        }
        totalUncompressedBytes += data.length;

        const actualCrc = crc32(data);
        if (actualCrc !== expectedCrc) {
            throw new Error(`CRC-32 mismatch for ${safeName}: expected ${expectedCrc.toString(16)}, got ${actualCrc.toString(16)}`);
        }

        results.push({ name: safeName, isDirectory: false, data, crc32: actualCrc });
    }

    return results;
}

function isPathSymlink(targetPath) {
    try {
        return fs.lstatSync(targetPath).isSymbolicLink();
    } catch (err) {
        if (err && err.code === 'ENOENT') return false;
        throw err;
    }
}

/**
 * Safely extract a PKZIP file into targetDir, blocking Zip Slip and symlinks.
 * @param {string} zipPath
 * @param {string} targetDir
 * @returns {string[]} Extracted relative POSIX paths
 */
function extractZipToDir(zipPath, targetDir) {
    const zipBuffer = fs.readFileSync(zipPath);
    const entries = readZipEntries(zipBuffer);
    const resolvedRoot = path.resolve(targetDir);
    if (isPathSymlink(resolvedRoot)) {
        throw new Error(`Extraction blocked on symbolic link directory: ${resolvedRoot}`);
    }
    if (!fs.existsSync(resolvedRoot)) {
        fs.mkdirSync(resolvedRoot, { recursive: true });
    }

    const extracted = [];
    for (const entry of entries) {
        if (entry.isDirectory) continue;
        const segments = entry.name.split('/');
        const targetFile = path.resolve(resolvedRoot, ...segments);
        if (!targetFile.startsWith(resolvedRoot + path.sep)) {
            throw new Error(`Write attempt outside target directory blocked: ${entry.name}`);
        }
        let cursor = resolvedRoot;
        for (let i = 0; i < segments.length; i++) {
            cursor = path.join(cursor, segments[i]);
            if (isPathSymlink(cursor)) {
                throw new Error(`Write blocked through symbolic link: ${entry.name}`);
            }
        }
        const parent = path.dirname(targetFile);
        if (!fs.existsSync(parent)) {
            fs.mkdirSync(parent, { recursive: true });
        }
        fs.writeFileSync(targetFile, entry.data);
        extracted.push(entry.name);
    }

    return extracted;
}

module.exports = {
    crc32,
    assertSafeZipEntryPath,
    createZipBuffer,
    writeZipFile,
    readZipEntries,
    extractZipToDir
};
