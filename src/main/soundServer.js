const express = require('express');
const path = require('path');
const fs = require('fs');

// UUID v4 format validator
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class SoundServer {
    constructor(soundBoard, port = null, token = null) {
        const CONSTANTS = require('./constants');
        this.soundBoard = soundBoard;
        this.port = port || CONSTANTS.SOUNDBOARD_DEFAULT_PORT;
        this.token = token; // v1.11.1: Security token
        this.app = express();
        this.server = null;
        this.maxPortRetries = CONSTANTS.SOUNDBOARD_MAX_PORT_RETRIES || 15;

        this.setupRoutes();
    }

    setupRoutes() {
        // v1.11.1: Security Middleware - Check for token
        this.app.use((req, res, next) => {
            if (this.token) {
                const clientToken = req.headers['authorization'] || req.query.token;
                if (clientToken !== this.token) {
                    return res.status(403).json({ error: 'Unauthorized - Invalid Security Token' });
                }
            }
            next();
        });

        // CORS for local access
        this.app.use((req, res, next) => {
            res.header('Access-Control-Allow-Origin', '*');
            res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
            next();
        });

        // Serve sound files
        this.app.get('/sounds/:soundId', (req, res) => {
            const { soundId } = req.params;

            // Validate soundId format before lookup
            if (!UUID_REGEX.test(soundId)) {
                return res.status(400).json({ error: 'Invalid sound ID format' });
            }

            const sound = this.soundBoard.getSoundById(soundId);

            if (!sound) {
                console.error(`[SoundServer] Sound not found: ${soundId}`);
                return res.status(404).json({ error: 'Sound not found' });
            }

            const resolvedPath = path.resolve(sound.path);
            const soundsDir = path.resolve(this.soundBoard.soundsDir);
            if (resolvedPath !== soundsDir && !resolvedPath.startsWith(soundsDir + path.sep)) {
                console.warn(`[SoundServer] Path traversal blocked: ${resolvedPath}`);
                return res.status(403).json({ error: 'Access denied to unauthorized sound path' });
            }

            if (!fs.existsSync(resolvedPath)) {
                console.error(`[SoundServer] File missing: ${resolvedPath}`);
                return res.status(404).json({ error: 'Sound file missing' });
            }

            res.sendFile(resolvedPath);
        });

        // Get sound list
        this.app.get('/sounds', (req, res) => {
            const sounds = this.soundBoard.sounds.map(s => ({
                id: s.id,
                name: s.name,
                filename: s.filename,
                category: s.category,
                size: s.size
            }));
            res.json(sounds);
        });

        // Health check
        this.app.get('/health', (req, res) => {
            res.json({ status: 'ok', port: this.port });
        });
    }

    start(retryCount = 0) {
        return new Promise((resolve, reject) => {
            if (retryCount >= this.maxPortRetries) {
                reject(new Error(`[SoundServer] Failed to find open port after ${this.maxPortRetries} attempts`));
                return;
            }

            try {
                this.server = this.app.listen(this.port, '127.0.0.1', () => {
                    console.log(`[SoundServer] Listening on http://127.0.0.1:${this.port}`);
                    resolve(this.port);
                });

                this.server.on('error', (err) => {
                    if (err.code === 'EADDRINUSE') {
                        console.log(`[SoundServer] Port ${this.port} in use, trying ${this.port + 1}`);
                        try { this.server.close(); } catch {}
                        this.server = null;
                        this.port += 1;
                        this.start(retryCount + 1).then(resolve).catch(reject);
                    } else {
                        reject(err);
                    }
                });
            } catch (err) {
                reject(err);
            }
        });
    }

    stop() {
        if (this.server) {
            try {
                this.server.close();
            } catch (e) {
                console.warn('[SoundServer] Error during stop:', e.message);
            }
            this.server = null;
            console.log('[SoundServer] Stopped');
        }
    }

    getBaseUrl() {
        return `http://127.0.0.1:${this.port}`;
    }
}

module.exports = SoundServer;
