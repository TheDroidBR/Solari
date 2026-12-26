/**
 * Solari - Priority Order & Multi-RPC Manager
 *
 * Pure planning helpers plus a parallel Discord IPC client pool for displaying
 * multiple Rich Presences simultaneously (one IPC client per unique clientId).
 *
 * Slot 0 (primarySlot) stays managed by the main rpcClient in index.js so user
 * avatar, profile card, health checks, and single-RPC behavior remain intact.
 *
 * @module multiRpcManager
 */

'use strict';

const DEFAULT_PRIORITY_ORDER = [
    'manualPreset',
    'autoDetectProcess',
    'browserExtension',
    'autoDetectWebsite',
    'defaultFallback'
];

const MAX_MULTI_RPC_SLOTS = 5;
const MAX_PINNED_PRESETS = 4;
const SECONDARY_RECONNECT_DELAY_MS = 15000;

/**
 * Normalizes a priority order array to contain every valid source key exactly once.
 * Missing keys are appended in DEFAULT_PRIORITY_ORDER.
 * @param {string[]|null|undefined} order
 * @returns {string[]}
 */
function normalizePriorityOrder(order) {
    const valid = new Set(DEFAULT_PRIORITY_ORDER);
    const result = [];
    const seen = new Set();

    if (Array.isArray(order)) {
        for (const key of order) {
            if (typeof key === 'string' && valid.has(key) && !seen.has(key)) {
                seen.add(key);
                result.push(key);
            }
        }
    }

    for (const key of DEFAULT_PRIORITY_ORDER) {
        if (!seen.has(key)) {
            result.push(key);
        }
    }

    return result;
}

/**
 * Computes which active candidates become primarySlot, secondarySlots, and conflict/standby reports.
 *
 * @param {object} opts
 * @param {Array<{sourceKey:string, label?:string, presetName?:string, clientId?:string, activity:object, isExtraPreset?:boolean}>} opts.candidates
 * @param {boolean} opts.multiRpcEnabled
 * @param {number} [opts.maxSlots]
 * @returns {{ primarySlot: object|null, secondarySlots: object[], slotReport: object[] }}
 */
function resolveMultiRpcPlan({ candidates = [], multiRpcEnabled = false, maxSlots = MAX_MULTI_RPC_SLOTS }) {
    const validCandidates = (Array.isArray(candidates) ? candidates : []).filter(c => c && c.activity);

    if (validCandidates.length === 0) {
        return { primarySlot: null, secondarySlots: [], slotReport: [] };
    }

    if (!multiRpcEnabled) {
        const primarySlot = validCandidates[0];
        const slotReport = validCandidates.map((c, idx) => ({
            sourceKey: c.sourceKey,
            label: c.label || c.presetName || c.sourceKey,
            presetName: c.presetName || '',
            clientId: c.clientId || '',
            activityType: Number(c.activity?.type ?? 0),
            isExtraPreset: !!c.isExtraPreset,
            isPrimary: idx === 0,
            status: idx === 0 ? 'active' : 'standby',
            conflictReason: null,
            conflictWith: null
        }));
        return { primarySlot, secondarySlots: [], slotReport };
    }

    const accepted = [];
    const seenClientIds = new Map();
    const seenActivityTypes = new Map();
    const slotReport = [];

    for (const c of validCandidates) {
        const cid = typeof c.clientId === 'string' ? c.clientId.trim() : '';
        const rawType = Number(c.activity?.type ?? 0);
        const activityType = Number.isFinite(rawType) ? rawType : 0;

        if (!cid) {
            slotReport.push({
                sourceKey: c.sourceKey,
                label: c.label || c.presetName || c.sourceKey,
                presetName: c.presetName || '',
                clientId: '',
                activityType,
                isExtraPreset: !!c.isExtraPreset,
                isPrimary: false,
                status: 'missing_client_id',
                conflictReason: null,
                conflictWith: null
            });
            continue;
        }

        if (seenClientIds.has(cid)) {
            const winner = seenClientIds.get(cid);
            slotReport.push({
                sourceKey: c.sourceKey,
                label: c.label || c.presetName || c.sourceKey,
                presetName: c.presetName || '',
                clientId: cid,
                activityType,
                isExtraPreset: !!c.isExtraPreset,
                isPrimary: false,
                status: 'conflict',
                conflictReason: 'client_id',
                conflictWith: winner.presetName || winner.label || winner.sourceKey
            });
            continue;
        }

        if (seenActivityTypes.has(activityType)) {
            const winner = seenActivityTypes.get(activityType);
            slotReport.push({
                sourceKey: c.sourceKey,
                label: c.label || c.presetName || c.sourceKey,
                presetName: c.presetName || '',
                clientId: cid,
                activityType,
                isExtraPreset: !!c.isExtraPreset,
                isPrimary: false,
                status: 'type_conflict',
                conflictReason: 'activity_type',
                conflictWith: winner.presetName || winner.label || winner.sourceKey
            });
            continue;
        }

        if (accepted.length >= maxSlots) {
            slotReport.push({
                sourceKey: c.sourceKey,
                label: c.label || c.presetName || c.sourceKey,
                presetName: c.presetName || '',
                clientId: cid,
                activityType,
                isExtraPreset: !!c.isExtraPreset,
                isPrimary: false,
                status: 'limit',
                conflictReason: null,
                conflictWith: null
            });
            continue;
        }

        const isPrimary = accepted.length === 0;
        seenClientIds.set(cid, c);
        seenActivityTypes.set(activityType, c);
        accepted.push({ ...c, clientId: cid, activityType });
        slotReport.push({
            sourceKey: c.sourceKey,
            label: c.label || c.presetName || c.sourceKey,
            presetName: c.presetName || '',
            clientId: cid,
            activityType,
            isExtraPreset: !!c.isExtraPreset,
            isPrimary,
            status: 'active',
            conflictReason: null,
            conflictWith: null
        });
    }

    return {
        primarySlot: accepted[0] || null,
        secondarySlots: accepted.slice(1),
        slotReport
    };
}

/**
 * Converts a Solari activity object into Discord's SET_ACTIVITY payload format.
 * Matches index.js setActivity() semantics.
 *
 * @param {object} activity
 * @param {object} [opts]
 * @param {number} [opts.startTimestampFallback]
 * @param {function} [opts.translateLabel]
 * @returns {object}
 */
function buildDiscordActivityPayload(activity, { startTimestampFallback = Date.now(), translateLabel } = {}) {
    const activityType = activity.type !== undefined ? activity.type : 0;

    // Assets
    const assets = {};
    if (activity.largeImageKey) {
        assets.large_image = activity.largeImageKey;
        if (activity.largeImageText) assets.large_text = activity.largeImageText;
        if (activity.largeImageLink) assets.large_url = activity.largeImageLink;
    } else {
        assets.large_image = 'logo';
    }

    if (activity.smallImageKey) {
        assets.small_image = activity.smallImageKey;
        if (activity.smallImageText) assets.small_text = activity.smallImageText;
        if (activity.smallImageLink) assets.small_url = activity.smallImageLink;
    }

    // Timestamps
    const timestamps = {};
    if (activity.useProgressBar && activity.startTimestamp && activity.endTimestamp) {
        timestamps.start = parseInt(activity.startTimestamp, 10);
        timestamps.end = parseInt(activity.endTimestamp, 10);
    } else {
        const timestampMode = activity.timestampMode || 'normal';
        const useEndTimestamp = !!activity.useEndTimestamp;
        let baseTimestamp;

        if (timestampMode === 'local') {
            const now = new Date();
            baseTimestamp = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        } else if (timestampMode === 'custom' && activity.customTimestamp) {
            baseTimestamp = parseInt(activity.customTimestamp, 10) || startTimestampFallback;
        } else {
            baseTimestamp = startTimestampFallback;
        }

        if (useEndTimestamp && timestampMode === 'custom') {
            timestamps.end = baseTimestamp;
        } else {
            timestamps.start = baseTimestamp;
        }
    }

    const payload = {
        type: activityType,
        url: activity.url,
        details: activity.details,
        details_url: activity.detailsUrl,
        state: activity.state,
        state_url: activity.stateUrl,
        timestamps,
        assets,
        instance: false
    };

    if (activity.partyCurrent && activity.partyMax && activity.partyMax > 0) {
        payload.party = {
            id: `solari_${activity.partyCurrent}_${activity.partyMax}`,
            size: [activity.partyCurrent, activity.partyMax]
        };
    }

    if (Array.isArray(activity.buttons) && activity.buttons.length > 0) {
        payload.buttons = activity.buttons.map(btn => {
            let label = btn.label;
            if (typeof translateLabel === 'function' && label && label.startsWith('general.button')) {
                label = translateLabel(label, label);
            }
            return { label, url: btn.url };
        });
    }

    return payload;
}

/**
 * Manages parallel secondary Discord IPC clients (one per unique clientId).
 */
class MultiRpcPool {
    constructor({ RPC, getRPC, translateLabel, onStatusChange, debugMode = false, reconnectDelayMs = SECONDARY_RECONNECT_DELAY_MS } = {}) {
        this.RPC = RPC || null;
        this.getRPC = typeof getRPC === 'function' ? getRPC : (() => this.RPC);
        this.translateLabel = translateLabel || ((k, d) => d || k);
        this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};
        this.debugMode = !!debugMode;
        this.reconnectDelayMs = reconnectDelayMs;
        this.clients = new Map();
    }

    /**
     * Synchronizes active secondary IPC clients to match the desired secondarySlots array.
     * @param {Array<{clientId:string, activity:object, presetName?:string, sourceKey?:string}>} secondarySlots
     */
    syncSlots(secondarySlots = []) {
        const desiredMap = new Map();
        for (const slot of secondarySlots) {
            if (slot && slot.clientId && slot.activity) {
                desiredMap.set(slot.clientId, slot);
            }
        }

        let changed = false;

        // Tear down clients no longer needed
        for (const [cid, entry] of Array.from(this.clients.entries())) {
            if (!desiredMap.has(cid)) {
                this._destroyEntry(cid, entry);
                this.clients.delete(cid);
                changed = true;
            }
        }

        // Create or update desired secondary clients
        for (const [cid, slot] of desiredMap.entries()) {
            const existing = this.clients.get(cid);
            if (existing) {
                existing.pendingSlot = slot;
                if (existing.connected) {
                    this._sendActivity(cid, existing, slot);
                }
            } else {
                const entry = {
                    client: null,
                    connected: false,
                    connecting: false,
                    destroyed: false,
                    lastPayloadJson: '',
                    startedAt: Date.now(),
                    pendingSlot: slot,
                    reconnectTimer: null,
                    error: null
                };
                this.clients.set(cid, entry);
                this._connectEntry(cid, entry);
                changed = true;
            }
        }

        if (changed) {
            this.onStatusChange();
        }
    }

    getConnectionState(clientId) {
        const entry = this.clients.get(clientId);
        if (!entry) return 'idle';
        if (entry.connected) return 'active';
        if (entry.connecting) return 'connecting';
        if (entry.error) return 'error';
        return 'connecting';
    }

    clearAll() {
        if (this.clients.size === 0) return;
        for (const [cid, entry] of Array.from(this.clients.entries())) {
            this._destroyEntry(cid, entry);
        }
        this.clients.clear();
        this.onStatusChange();
    }

    _connectEntry(cid, entry) {
        const RPCMod = this.getRPC();
        if (entry.destroyed || !RPCMod || !RPCMod.Client) return;
        if (entry.reconnectTimer) {
            clearTimeout(entry.reconnectTimer);
            entry.reconnectTimer = null;
        }

        entry.connecting = true;
        entry.connected = false;
        entry.error = null;

        let client;
        try {
            client = new RPCMod.Client({ transport: 'ipc' });
        } catch (err) {
            entry.connecting = false;
            entry.error = err && err.message ? err.message : 'Failed to create IPC client';
            this.onStatusChange();
            this._scheduleReconnect(cid, entry);
            return;
        }

        entry.client = client;

        client.on('ready', () => {
            if (entry.destroyed || entry.client !== client) return;
            entry.connecting = false;
            entry.connected = true;
            entry.error = null;
            entry.lastPayloadJson = '';
            if (this.debugMode) console.log(`[MultiRPC] Secondary client connected: ${cid}`);
            if (entry.pendingSlot) {
                this._sendActivity(cid, entry, entry.pendingSlot);
            }
            this.onStatusChange();
        });

        client.on('disconnected', () => {
            if (entry.destroyed || entry.client !== client) return;
            entry.connected = false;
            entry.connecting = false;
            entry.lastPayloadJson = '';
            this.onStatusChange();
            this._scheduleReconnect(cid, entry);
        });

        Promise.resolve(client.login({ clientId: cid })).catch(err => {
            if (entry.destroyed || entry.client !== client) return;
            entry.connecting = false;
            entry.connected = false;
            entry.error = err && err.message ? err.message : 'IPC login failed';
            if (this.debugMode) console.log(`[MultiRPC] Login failed for ${cid}: ${entry.error}`);
            this.onStatusChange();
            this._scheduleReconnect(cid, entry);
        });
    }

    _sendActivity(cid, entry, slot) {
        if (entry.destroyed || !entry.connected || !entry.client) return;

        const payload = buildDiscordActivityPayload(slot.activity, {
            startTimestampFallback: entry.startedAt,
            translateLabel: this.translateLabel
        });

        const payloadJson = JSON.stringify(payload);
        if (payloadJson === entry.lastPayloadJson) {
            return;
        }

        entry.lastPayloadJson = payloadJson;
        Promise.resolve(entry.client.request('SET_ACTIVITY', {
            pid: process.pid,
            activity: payload
        })).catch(err => {
            if (entry.destroyed) return;
            entry.lastPayloadJson = '';
            entry.error = err && err.message ? err.message : 'SET_ACTIVITY failed';
            if (this.debugMode) console.log(`[MultiRPC] SET_ACTIVITY failed for ${cid}: ${entry.error}`);
            if (err && err.message && (err.message.includes('connection') || err.message.includes('closed'))) {
                entry.connected = false;
                this.onStatusChange();
                this._scheduleReconnect(cid, entry);
            }
        });
    }

    _scheduleReconnect(cid, entry) {
        if (entry.destroyed || entry.reconnectTimer) return;
        entry.reconnectTimer = setTimeout(() => {
            entry.reconnectTimer = null;
            if (!entry.destroyed && this.clients.get(cid) === entry) {
                this._connectEntry(cid, entry);
            }
        }, this.reconnectDelayMs);
    }

    _destroyEntry(cid, entry) {
        entry.destroyed = true;
        if (entry.reconnectTimer) {
            clearTimeout(entry.reconnectTimer);
            entry.reconnectTimer = null;
        }
        const client = entry.client;
        entry.client = null;
        entry.connected = false;
        entry.connecting = false;
        entry.lastPayloadJson = '';
        if (client) {
            if (typeof client.clearActivity === 'function') {
                Promise.resolve(client.clearActivity()).catch(() => {});
            }
            if (typeof client.destroy === 'function') {
                Promise.resolve(client.destroy()).catch(() => {});
            }
        }
    }
}

module.exports = {
    DEFAULT_PRIORITY_ORDER,
    MAX_MULTI_RPC_SLOTS,
    MAX_PINNED_PRESETS,
    normalizePriorityOrder,
    resolveMultiRpcPlan,
    buildDiscordActivityPayload,
    MultiRpcPool
};
