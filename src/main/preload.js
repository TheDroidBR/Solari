const { contextBridge, ipcRenderer, shell } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    // IPC Messages (Outgoing from Renderer)
    send: (channel, ...args) => {
        const validChannels = [
            'get-data', 
            'save-app-settings', 
            'save-eco-mode', 
            'complete-setup', 
            'set-client-id', 
            'trigger-update-check',
            'trigger-update-via-splash',
            'request-changelog',
            'spotify-login',
            'spotify-finish-auth',
            'spotify-logout',
            'set-spotify-client-id',
            'get-spotify-data',
            'open-external-url',
            'save-language',
            'save-theme',
            'get-theme',
            'update-priority-settings',
            'spotify-control',
            'update-activity',
            'exit-manual-mode',
            'toggle-activity',
            'uninstall-app',
            'window-minimize',
            'window-maximize',
            'window-close',
            'dialog-response',
            'profile-card-connect',
            'control-extension',
            'reset-extension-stats',
            'update-priority-order',
            'reset-priority-order',
            'update-multi-rpc-settings',
            'toggle-pinned-preset',
            'get-rpc-orchestrator-state'
        ];
        if (validChannels.includes(channel)) {
            ipcRenderer.send(channel, ...args);
        }
    },
    // IPC Listeners (Incoming to Renderer)
    on: (channel, func) => {
        const validChannels = [
            'data-loaded', 
            'app-data-synced', 
            'user-info-updated', 
            'afk-logs-updated', 
            'afk-config-updated',
            'spotify-status-update',
            'spotify-data-loaded',
            'spotify-config-updated',
            'notes-data-loaded',
            'notes-status-update',
            'update-status',
            'update-check-finished',
            'update-ready-notify',
            'download-progress',
            'show-changelog',
            'show-toast',
            'show-custom-dialog',
            'language-changed',
            'preset-auto-loaded',
            'autodetect-toggled',
            'system-afk-update',
            'plugin-list-updated',
            'blocked-list-updated',
            'presets-updated',
            'soundboard:play-from-hotkey',
            'soundboard:play-direct',
            'plugins:local-change',
            'bd-status-update',
            'hw-stats-update',
            'ws-status',
            'manual-mode-changed',
            'rpc-status',
            'plugins-updated',
            'app-name-loaded',
            'run-setup-wizard',
            'theme-loaded',
            'spotify-track-updated',
            'bd-runtime-status',
            'bd-plugins-update',
            'loader-environment-update',
            'open-notes-panel',
            'extension-status-update',
            'extension-connected-event',
            'extension-disconnected-event',
            'extension-stats-reset',
            'rpc-orchestrator-state',
            'show-github-star-modal'
        ];
        if (validChannels.includes(channel)) {
            // Use a specific wrapper to allow removal if needed
            const subscription = (event, ...args) => func(...args);
            ipcRenderer.on(channel, subscription);
            return subscription;
        }
    },
    // Remove specific listener
    off: (channel, subscription) => {
        ipcRenderer.removeListener(channel, subscription);
    },
    // Remove all listeners for a channel
    removeAllListeners: (channel) => {
        ipcRenderer.removeAllListeners(channel);
    },
    invoke: (channel, ...args) => {
        const validChannels = [
            'get-current-language',
            'get-spotify-status',
            'get-identities',
            'get-presets',
            'get-global-client-id',
            'set-global-client-id',
            'add-identity',
            'delete-identity',
            'check-update-silent',
            'soundboard:check-driver-installed',
            'get-client-id',
            'get-ws-port',
            'complete-setup-batch',
            'wizard:get-live-status',
            'net:fetch-resource',
            'plugins:fetch-bypass',
            // SoundBoard handlers
            'soundboard:get-sounds',
            'soundboard:get-settings',
            'soundboard:get-categories',
            'soundboard:get-history',
            'soundboard:get-server-port',
            'soundboard:get-sound-data',
            'soundboard:stop-all',
            'soundboard:refresh-shortcuts',
            'soundboard:update-sound',
            'soundboard:delete-sound',
            'soundboard:add-sound',
            'soundboard:update-settings',
            'soundboard:pick-file',
            'soundboard:duplicate-sound',
            'soundboard:export',
            'soundboard:import',
            'soundboard:register-hotkey',
            'soundboard:unregister-hotkey',
            'soundboard:toggle-favorite',
            'soundboard:play',
            // Hardware Monitor handlers
            'hw-monitor:toggle',
            'hw-monitor:get-stats',
            'hw-monitor:get-settings',
            'hw-monitor:save-settings',
            // Export/Import
            'export-logs',
            'export-presets',
            'import-presets',
            'share-preset',
            'fetch-shared-preset',
            'submit-catalog-preset',
            'community-list-presets',
            'community-engage-preset',
            'author-oauth-status',
            'author-oauth-start',
            'author-oauth-poll',
            'author-verify-token',
            'author-set-display-name',
            'author-unlink',
            // BD / Plugin Management
            'bd:get-status',
            'bd:check-update',
            'bd:toggle-plugin',
            'bd:get-plugins',
            'loader:get-environment',
            'sunbird:get-status',
            'sunbird:check-update',
            'sunbird:install',
            'sunbird:uninstall',
            'sunbird:open-folder',
            'sunbird:launch',
            'sunbird:open-pilot-folder',
            'sunbird:copy-pilot-path',
            'sunbird:open-plugin-folder',
            'sunbird:copy-plugin-path',
            'sunbird:install-plugin',
            'sunbird:uninstall-plugin',
            'sunbird:open-sunbird-plugins-folder',
            'plugin:check-bd',
            'plugin:install-bd',
            'plugin:uninstall-bd',
            'profile-card-status',
            'profile-card-unlink',
            'profile-card-update'
        ];
        if (validChannels.includes(channel)) {
            return ipcRenderer.invoke(channel, ...args);
        }
    },
    // Shell interactions (SEC-02: only allow http/https protocols)
    openExternal: (url) => {
        try {
            const parsed = new URL(url);
            if (['https:', 'http:'].includes(parsed.protocol)) {
                ipcRenderer.send('open-external-url', url);
            }
        } catch (e) {
            // Invalid URL, ignore
        }
    }
});
