/**
 * Solari - UI: In-App Update Check
 *
 * Handles the silent update check badge and the update button click.
 * Extracted from the IIFE in renderer.js.
 *
 * Usage:
 *   const updater = require('./ui-updater');
 *   updater.init();
 *
 * @module ui-updater
 */

'use strict';

const { ipcRenderer } = require('electron');
const { t } = require('../i18n');
const toast = require('./ui-toast');

const INITIAL_CHECK_DELAY_MS = 8000;
const CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours (avoid hammering latest.yml)

function init() {
    const updateBtn = document.getElementById('updateAvailableBtn');
    const updateLabel = document.getElementById('updateVersionLabel');
    if (!updateBtn) return;

    let isUpdating = false;
    let isReadyToRestart = false;
    let lastKnownVersion = '';

    function showAvailable(version, ready = false) {
        lastKnownVersion = version || lastKnownVersion;
        isReadyToRestart = Boolean(ready);
        isUpdating = false;
        const iconEl = updateBtn.querySelector('.update-icon');
        if (iconEl) iconEl.textContent = isReadyToRestart ? '🔄' : '⬇️';
        if (updateLabel) {
            updateLabel.textContent = isReadyToRestart
                ? `${t('settings.restartToUpdateShort') || 'Restart'} v${lastKnownVersion}`
                : `v${lastKnownVersion}`;
        }
        updateBtn.disabled = false;
        updateBtn.title = isReadyToRestart
            ? `${t('tray.updateReadyBody') || 'Click to restart and apply the update.'} (v${lastKnownVersion})`
            : `${t('settings.updateAvailableTitle') || 'Update available!'} v${lastKnownVersion}`;
        updateBtn.style.display = 'inline-flex';
    }

    async function checkSilently() {
        if (isUpdating) return;
        try {
            const result = await ipcRenderer.invoke('check-update-silent');
            if (result?.deliveryMode === 'busy') return;
            if (result?.hasUpdate) {
                showAvailable(result.latestVersion, Boolean(result.ready));
            } else if (!isReadyToRestart) {
                updateBtn.style.display = 'none';
            }
        } catch (e) {
            console.error('[Solari] Silent update check failed:', e);
        }
    }

    // Initial check after 8 s, then every 2 hours
    setTimeout(checkSilently, INITIAL_CHECK_DELAY_MS);
    setInterval(checkSilently, CHECK_INTERVAL_MS);

    ipcRenderer.on('update-ready-notify', (_event, payload) => {
        if (payload?.version) {
            showAvailable(payload.version, true);
            toast.show(`Solari v${payload.version} ready — click Restart to apply.`, 'success', 7000);
        }
    });

    ipcRenderer.on('update-check-finished', (_event, success) => {
        isUpdating = false;
        if (!success) {
            if (lastKnownVersion) {
                showAvailable(lastKnownVersion, isReadyToRestart);
            } else {
                const iconEl = updateBtn.querySelector('.update-icon');
                if (iconEl) iconEl.textContent = '⬇️';
                updateBtn.disabled = false;
            }
            toast.show(t('settings.updateFailedToast') || 'Could not complete update download. Please try again later.', 'error', 6000);
        }
    });

    updateBtn.addEventListener('click', () => {
        const iconEl = updateBtn.querySelector('.update-icon');
        isUpdating = true;
        if (iconEl) iconEl.textContent = '⏳';
        updateBtn.disabled = true;
        ipcRenderer.send('trigger-update-via-splash');
    });
}

module.exports = { init };
