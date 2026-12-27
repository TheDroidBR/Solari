/**
 * Solari - UI: Public & Community Presets (Renderer Side)
 *
 * Hardened against Stored XSS, non-HTTPS/executable links, and username spoofing.
 * Combines the Official Catalog (GitHub/GitLab public-presets.json + approved DB entries)
 * with opt-in Unverified Community Presets (hidden by default behind a written warning modal).
 *
 * @module ui-public-presets
 */

'use strict';

const { t, getCurrentLang } = require('../i18n');

const PRIMARY_URL = 'https://raw.githubusercontent.com/TheDroidBR/Solari/main/public-presets.json';
const MIRROR_URL = 'https://gitlab.com/TheDroidBR/solari/-/raw/main/public-presets.json';
const FALLBACK_BANNER = 'https://raw.githubusercontent.com/TheDroidBR/Solari/main/SolariPhotoTransparente.png';

// Module state
let cachedOfficial = null;
let cachedCommunity = [];
let searchQuery = '';
let sourceFilter = 'all';
let clientIdFilter = 'all';
let sortMode = 'trending';
let isFetching = false;
let showUnverified = false;
let pendingUnverifiedAction = null;
let dependencies = {};

// ============================================================================
// ========================= SECURITY SANITIZERS ==============================
// ============================================================================

function escapeHtml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function cleanText(val, maxLen = 128) {
    if (typeof val !== 'string') return '';
    return val
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
        .trim()
        .slice(0, maxLen);
}

function safeHttpsUrl(val, maxLen = 256) {
    const s = cleanText(val, maxLen);
    if (!s) return '';
    try {
        const parsed = new URL(s);
        if (parsed.protocol !== 'https:') return '';
        if (parsed.username || parsed.password) return '';
        const h = parsed.hostname.toLowerCase();
        if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1') return '';
        return parsed.toString();
    } catch (_) {
        return '';
    }
}

function safeImageKeyOrUrl(val, maxLen = 256) {
    const s = cleanText(val, maxLen);
    if (!s) return '';
    if (s.includes('://') || /^[a-z][a-z0-9+.-]*:/i.test(s)) {
        return safeHttpsUrl(s, maxLen);
    }
    return /^[a-zA-Z0-9_\-.]{1,128}$/.test(s) ? s : '';
}

function safeBannerUrl(val) {
    return safeHttpsUrl(val, 256) || FALLBACK_BANNER;
}

// ============================================================================
// ============================ INITIALIZATION ================================
// ============================================================================

function init(options = {}) {
    dependencies = {
        ipcRenderer: options.ipcRenderer || require('electron').ipcRenderer,
        showToast: options.showToast || (() => {}),
        loadIdentities: options.loadIdentities || (async () => {}),
        updatePreview: options.updatePreview || (() => {}),
        updatePreviewAppNameFromDropdown: options.updatePreviewAppNameFromDropdown || (() => {}),
        getIdentities: options.getIdentities || (() => []),
        getDiscordAppName: options.getDiscordAppName || (() => ''),
        setDiscordAppName: options.setDiscordAppName || (() => {}),
        getAppSettings: options.getAppSettings || (() => ({})),
        saveAppSettings: options.saveAppSettings || ((patch) => {
            try { dependencies.ipcRenderer.send('save-app-settings', patch); } catch (_) {}
        })
    };

    // Sync initial opt-in state (strictly false by default)
    const settings = dependencies.getAppSettings() || {};
    showUnverified = Boolean(settings.showUnverifiedPresets);
    syncUnverifiedUI();

    setupSubTabNavigation();
    setupCatalogSearch();
    setupUnverifiedWarningModal();
    setupRetryButton();
    setupMainTabActiveListener();
    setupLanguageChangeListener();
    setupSettingsSyncListener();
}

function syncUnverifiedUI() {
    const toggle = document.getElementById('toggleUnverifiedPresets');
    const banner = document.getElementById('unverifiedActiveBanner');
    if (toggle) toggle.checked = showUnverified;
    if (banner) banner.style.display = showUnverified ? 'flex' : 'none';
}

function setupSettingsSyncListener() {
    document.addEventListener('solari-settings-updated', (e) => {
        if (e.detail && typeof e.detail.showUnverifiedPresets === 'boolean') {
            showUnverified = e.detail.showUnverifiedPresets;
            syncUnverifiedUI();
        }
    });
}

function setupLanguageChangeListener() {
    document.addEventListener('languageChanged', () => {
        const publicContent = document.getElementById('rpc-public-presets-content');
        if (publicContent && publicContent.style.display === 'block') {
            renderPresetsGrid();
        }
    });
}

function setupSubTabNavigation() {
    const tabButtons = document.querySelectorAll('.rpc-sub-tab-btn');
    const customContent = document.getElementById('rpc-custom-presence-content');
    const publicContent = document.getElementById('rpc-public-presets-content');
    const multiPriorityContent = document.getElementById('rpc-multi-priority-content');

    if (!tabButtons.length || !customContent || !publicContent) return;

    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetTab = btn.getAttribute('data-rpc-sub-tab');

            tabButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            if (targetTab === 'rpc-custom-presence') {
                customContent.style.display = 'block';
                publicContent.style.display = 'none';
                if (multiPriorityContent) multiPriorityContent.style.display = 'none';
            } else if (targetTab === 'rpc-public-presets') {
                customContent.style.display = 'none';
                publicContent.style.display = 'block';
                if (multiPriorityContent) multiPriorityContent.style.display = 'none';
                loadCatalogCatalogHybrid();
            } else if (targetTab === 'rpc-multi-priority') {
                customContent.style.display = 'none';
                publicContent.style.display = 'none';
                if (multiPriorityContent) multiPriorityContent.style.display = 'block';
                if (window.RpcOrchestratorUI && typeof window.RpcOrchestratorUI.queryState === 'function') {
                    window.RpcOrchestratorUI.queryState();
                }
            }
        });
    });
}

// ============================================================================
// ==================== UNVERIFIED WARNING MODAL ==============================
// ============================================================================

function openUnverifiedWarningModal(onAccept) {
    const modal = document.getElementById('unverifiedWarningModal');
    const ack = document.getElementById('unverifiedWarningAck');
    const confirmBtn = document.getElementById('confirmUnverifiedWarningBtn');
    if (!modal || !ack || !confirmBtn) return;

    pendingUnverifiedAction = onAccept || null;
    ack.checked = false;
    confirmBtn.disabled = true;
    modal.classList.add('active');
}

function setupUnverifiedWarningModal() {
    const modal = document.getElementById('unverifiedWarningModal');
    const ack = document.getElementById('unverifiedWarningAck');
    const confirmBtn = document.getElementById('confirmUnverifiedWarningBtn');
    const cancelBtn = document.getElementById('cancelUnverifiedWarningBtn');
    const toggle = document.getElementById('toggleUnverifiedPresets');

    if (ack && confirmBtn) {
        ack.addEventListener('change', () => {
            confirmBtn.disabled = !ack.checked;
        });
    }

    const closeModal = (accepted) => {
        if (modal) modal.classList.remove('active');
        if (!accepted) {
            pendingUnverifiedAction = null;
            syncUnverifiedUI();
            const sourceSel = document.getElementById('public-presets-source');
            if (sourceSel && sourceSel.value === 'unverified' && !showUnverified) {
                sourceFilter = 'all';
                sourceSel.value = 'all';
            }
        }
    };

    cancelBtn?.addEventListener('click', () => closeModal(false));
    modal?.addEventListener('click', (e) => {
        if (e.target === modal) closeModal(false);
    });

    confirmBtn?.addEventListener('click', () => {
        if (!ack?.checked) return;
        showUnverified = true;
        dependencies.saveAppSettings({ showUnverifiedPresets: true });
        syncUnverifiedUI();
        const cb = pendingUnverifiedAction;
        pendingUnverifiedAction = null;
        closeModal(true);
        if (typeof cb === 'function') cb();
        fetchCommunityPresets(true);
    });

    if (toggle) {
        toggle.addEventListener('change', () => {
            if (toggle.checked && !showUnverified) {
                // Force written warning acknowledgment before enabling!
                toggle.checked = false;
                openUnverifiedWarningModal(() => {
                    syncUnverifiedUI();
                    renderPresetsGrid();
                });
            } else {
                showUnverified = false;
                dependencies.saveAppSettings({ showUnverifiedPresets: false });
                const sourceSel = document.getElementById('public-presets-source');
                if (sourceSel && sourceSel.value === 'unverified') {
                    sourceFilter = 'all';
                    sourceSel.value = 'all';
                }
                syncUnverifiedUI();
                fetchCommunityPresets(true);
            }
        });
    }
}

// ============================================================================
// =========================== DATA FETCHING ==================================
// ============================================================================

function loadCatalogCatalogHybrid() {
    if (cachedOfficial) {
        renderPresetsGrid();
        fetchPresetsCatalog(true);
    } else {
        fetchPresetsCatalog(false);
    }
}

async function fetchCommunityPresets(shouldRender = false) {
    try {
        const res = await dependencies.ipcRenderer.invoke('community-list-presets', {
            includeUnverified: showUnverified,
            source: showUnverified ? 'all' : 'official',
            sort: sortMode,
            type: 'all'
        });
        if (res && res.success && Array.isArray(res.presets)) {
            cachedCommunity = res.presets;
            if (shouldRender) renderPresetsGrid();
        }
    } catch (err) {
        console.warn('[Public Presets] Community fetch failed:', err);
    }
}

async function fetchPresetsCatalog(isSilent = false) {
    if (isFetching) return;
    isFetching = true;

    const loadingEl = document.getElementById('public-presets-loading');
    const errorEl = document.getElementById('public-presets-error');
    const gridEl = document.getElementById('public-presets-grid');

    if (!isSilent) {
        if (loadingEl) loadingEl.style.display = 'block';
        if (errorEl) errorEl.style.display = 'none';
        if (gridEl) gridEl.style.display = 'none';
    }

    try {
        let data = null;

        try {
            const response = await fetch(`${PRIMARY_URL}?v=${Date.now()}`, { cache: 'no-store' });
            if (response.ok) data = await response.json();
        } catch (e) {
            console.warn('[Public Presets] GitHub primary fetch failed, trying mirror...', e);
        }

        if (!data) {
            const response = await fetch(`${MIRROR_URL}?v=${Date.now()}`, { cache: 'no-store' });
            if (response.ok) data = await response.json();
        }

        if (!data || !Array.isArray(data)) {
            throw new Error('Invalid community presets payload fetched.');
        }

        cachedOfficial = data.map(p => ({
            ...p,
            isOfficial: true,
            verificationStatus: 'official',
            author: p.author && typeof p.author === 'object' ? p.author : {
                displayName: 'TheDroid',
                isVerified: true,
                isDeveloper: true
            }
        }));

        await fetchCommunityPresets(false);

        document.dispatchEvent(new CustomEvent('public-presets-updated', { detail: cachedOfficial }));

        renderPresetsGrid();

        if (loadingEl) loadingEl.style.display = 'none';
        if (errorEl) errorEl.style.display = 'none';
        if (gridEl) gridEl.style.display = 'grid';
    } catch (err) {
        console.error('[Public Presets] Failed to retrieve cloud catalogue:', err);
        await fetchCommunityPresets(false);
        if (cachedOfficial || cachedCommunity.length > 0) {
            renderPresetsGrid();
            if (loadingEl) loadingEl.style.display = 'none';
            if (errorEl) errorEl.style.display = 'none';
            if (gridEl) gridEl.style.display = 'grid';
        } else {
            if (loadingEl) loadingEl.style.display = 'none';
            if (gridEl) gridEl.style.display = 'none';
            if (errorEl) errorEl.style.display = 'block';
        }
    } finally {
        isFetching = false;
    }
}

// ============================================================================
// ============================ RENDERING =====================================
// ============================================================================

function getActivityVerb(type) {
    const activityType = String(type);
    switch (activityType) {
        case '1':
        case '3':
            return t('preview.watching') || 'Assistindo';
        case '2':
            return t('preview.listening') || 'Ouvindo';
        case '5':
            return t('preview.competing') || 'Competindo em';
        default:
            return t('preview.playing') || 'Jogando';
    }
}

function resolvePresetStrings(preset) {
    const rawLang = (getCurrentLang() || 'en').toLowerCase();
    let lang = 'en';
    if (rawLang.startsWith('pt')) lang = 'pt';
    else if (rawLang.startsWith('es')) lang = 'es';
    const localized = preset[lang] || preset['en'] || preset['pt'] || {};

    return {
        ...preset,
        name: cleanText(preset.name || '', 80),
        details: cleanText(localized.details !== undefined ? localized.details : (preset.details || ''), 128),
        state: cleanText(localized.state !== undefined ? localized.state : (preset.state || ''), 128),
        largeImage: safeImageKeyOrUrl(preset.largeImage || preset.largeImageKey || '', 256),
        largeImageText: cleanText(localized.largeImageText !== undefined ? localized.largeImageText : (preset.largeImageText || ''), 128),
        largeImageLink: safeHttpsUrl(preset.largeImageLink || '', 256),
        smallImage: safeImageKeyOrUrl(preset.smallImage || preset.smallImageKey || '', 256),
        smallImageText: cleanText(localized.smallImageText !== undefined ? localized.smallImageText : (preset.smallImageText || ''), 128),
        smallImageLink: safeHttpsUrl(preset.smallImageLink || '', 256),
        detailsUrl: safeHttpsUrl(preset.detailsUrl || '', 256),
        stateUrl: safeHttpsUrl(preset.stateUrl || '', 256),
        button1Label: cleanText(localized.button1Label !== undefined ? localized.button1Label : (preset.button1Label || ''), 32),
        button1Url: safeHttpsUrl(preset.button1Url || '', 512),
        button2Label: cleanText(localized.button2Label !== undefined ? localized.button2Label : (preset.button2Label || ''), 32),
        button2Url: safeHttpsUrl(preset.button2Url || '', 512),
        clientId: String(preset.clientId || '').replace(/\D/g, '').slice(0, 24)
    };
}

function buildAuthorBadgeHtml(author) {
    if (!author || !author.displayName) return '';
    // SECURITY: Strictly display name ONLY — strip any leading '@' so usernames can never appear.
    const rawDisplay = cleanText(author.displayName, 40).replace(/^@+/, '');
    if (!rawDisplay) return '';

    const safeName = escapeHtml(rawDisplay);
    if (author.isDeveloper) {
        const title = escapeHtml(t('publicPresets.devBadgeTooltip') || 'Desenvolvedor Oficial do Solari');
        return `<span class="preset-author-row" title="${title}">
            <span class="preset-author-name preset-author-dev">${safeName}</span>
            <span class="preset-badge-gold">★ DEV</span>
        </span>`;
    }
    if (author.isVerified) {
        const title = escapeHtml(t('publicPresets.verifiedAuthorTooltip') || 'Identidade Discord verificada');
        return `<span class="preset-author-row" title="${title}">
            <span class="preset-author-name">${safeName}</span>
            <span class="preset-badge-verified">✓</span>
        </span>`;
    }
    return `<span class="preset-author-row">
        <span class="preset-author-name preset-author-unverified">${safeName}</span>
    </span>`;
}

function getMergedCatalog() {
    const official = Array.isArray(cachedOfficial) ? cachedOfficial : [];
    const community = Array.isArray(cachedCommunity) ? cachedCommunity : [];

    // Filter out unverified items if opt-in is OFF (defense-in-depth on client too!)
    const allowedCommunity = showUnverified
        ? community
        : community.filter(p => p.isOfficial === true);

    // Avoid duplicating ONLY truly identical presets (allow multiple distinct presets sharing the same Client ID + game name!)
    const makeContentKey = (p) => [
        String(p.clientId || ''),
        String(p.name || '').trim().toLowerCase(),
        String(p.details || '').trim().toLowerCase(),
        String(p.state || '').trim().toLowerCase(),
        String(p.largeImage || p.largeImageKey || '').trim().toLowerCase(),
        String(p.button1Url || '').trim().toLowerCase(),
        String(p.button2Url || '').trim().toLowerCase()
    ].join('|');
    const seenKeys = new Set(official.map(makeContentKey));
    const extraCommunity = allowedCommunity.filter(p => !seenKeys.has(makeContentKey(p)));

    return [...official, ...extraCommunity];
}

function renderPresetsGrid() {
    const gridEl = document.getElementById('public-presets-grid');
    if (!gridEl) return;

    gridEl.innerHTML = '';

    const merged = getMergedCatalog().map(resolvePresetStrings);
    const query = searchQuery.trim().toLowerCase();
    const filterEl = document.getElementById('public-presets-filter');
    const filterValue = filterEl ? filterEl.value : 'all';

    const filtered = merged.filter(p => {
        if (sourceFilter === 'official' && !p.isOfficial) return false;
        if (sourceFilter === 'unverified' && p.isOfficial) return false;

        const hasClientId = Boolean(p.clientId && /^\d{15,24}$/.test(p.clientId));
        if (clientIdFilter === 'with' && !hasClientId) return false;
        if (clientIdFilter === 'without' && hasClientId) return false;

        const matchesQuery = !query || (
            (p.name && p.name.toLowerCase().includes(query)) ||
            (p.details && p.details.toLowerCase().includes(query)) ||
            (p.state && p.state.toLowerCase().includes(query)) ||
            (p.author?.displayName && p.author.displayName.toLowerCase().includes(query)) ||
            (hasClientId && p.clientId.includes(query))
        );
        if (!matchesQuery) return false;

        const actType = String(p.activityType || '0');
        if (filterValue === 'all') return true;
        if (filterValue === 'playing') return actType === '0' || !['1', '2', '3', '5'].includes(actType);
        if (filterValue === 'watching') return actType === '3' || actType === '1';
        if (filterValue === 'listening') return actType === '2';
        if (filterValue === 'competing') return actType === '5';
        return true;
    });

    // Apply sort mode
    if (sortMode === 'recent') {
        filtered.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } else if (sortMode === 'name') {
        filtered.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    } else {
        // Trending: official curated items keep top visibility mixed with high-engagement community presets
        filtered.sort((a, b) => {
            const scoreA = (a.isOfficial ? 1000 : 0) + (a.installs || 0) * 3 + (a.likes || 0) * 2;
            const scoreB = (b.isOfficial ? 1000 : 0) + (b.installs || 0) * 3 + (b.likes || 0) * 2;
            if (scoreB !== scoreA) return scoreB - scoreA;
            return (b.createdAt || 0) - (a.createdAt || 0);
        });
    }

    if (filtered.length === 0) {
        const emptyMsg = escapeHtml(t('publicPresets.noPresetsFound') || 'Nenhum preset encontrado.');
        gridEl.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: var(--text-muted);"><span>🔍</span> ${emptyMsg}</div>`;
        return;
    }

    const rawLang = (getCurrentLang() || 'en').toLowerCase();
    const labelLine1 = rawLang.startsWith('pt') ? 'Linha 1' : rawLang.startsWith('es') ? 'Línea 1' : 'Line 1';
    const labelLine2 = rawLang.startsWith('pt') ? 'Linha 2' : rawLang.startsWith('es') ? 'Línea 2' : 'Line 2';
    const officialLabel = escapeHtml(t('publicPresets.officialBadge') || 'Oficial');
    const unverifiedLabel = escapeHtml(t('publicPresets.unverifiedBadge') || 'Não homologado');
    const shortenerLabel = escapeHtml(t('publicPresets.shortenerFlag') || 'Link encurtado');

    filtered.forEach((preset) => {
        const card = document.createElement('div');
        card.className = `public-preset-card ${preset.isOfficial ? 'is-official' : 'is-unverified'}`;

        const bannerImg = safeBannerUrl(preset.largeImage);
        const activityVerb = escapeHtml(getActivityVerb(preset.activityType || '0'));
        const safeName = escapeHtml(preset.name || 'Preset');
        const safeDetails = escapeHtml(preset.details || '—');
        const safeState = escapeHtml(preset.state || '—');
        const statusPill = preset.isOfficial
            ? `<span class="preset-status-pill official">✓ ${officialLabel}</span>`
            : `<span class="preset-status-pill unverified">⚠ ${unverifiedLabel}</span>`;
        const riskHtml = Array.isArray(preset.riskFlags) && preset.riskFlags.includes('shortener')
            ? `<span class="preset-risk-pill" title="${shortenerLabel}">⚠ ${shortenerLabel}</span>`
            : '';
        const authorHtml = buildAuthorBadgeHtml(preset.author);
        const hasClientId = Boolean(preset.clientId && /^\d{15,24}$/.test(preset.clientId));
        const clientIdChipHtml = hasClientId
            ? `<span class="preset-clientid-chip" title="Client ID: ${escapeHtml(preset.clientId)}">🆔 ${escapeHtml(t('publicPresets.hasClientIdBadge') || 'Com Client ID')}</span>`
            : `<span class="preset-clientid-chip missing" title="${escapeHtml(t('publicPresets.noClientIdTooltip') || 'Usa seu Client ID padrão ao aplicar')}">🌐 ${escapeHtml(t('publicPresets.noClientIdBadge') || 'Sem Client ID')}</span>`;
        const hasCommunityId = Boolean(preset.communityId);
        const likesCount = Number(preset.likes || 0);
        const installsCount = Number(preset.installs || 0);

        const communityMetaHtml = hasCommunityId
            ? `<div class="preset-community-meta">
                <span>⬇ ${installsCount}</span>
                <button type="button" class="preset-mini-btn preset-like-btn" title="${escapeHtml(t('publicPresets.likeBtn') || 'Curtir')}">👍 <span>${likesCount}</span></button>
                <button type="button" class="preset-mini-btn preset-report-btn" title="${escapeHtml(t('publicPresets.reportBtn') || 'Denunciar')}">🚩</button>
            </div>`
            : '';

        card.innerHTML = `
            <div class="preset-card-banner">
                <img src="${escapeHtml(bannerImg)}" alt="${safeName}" referrerpolicy="no-referrer">
                <span class="preset-activity-badge">${activityVerb}</span>
                ${statusPill}
            </div>
            <div class="preset-card-body">
                <h3 class="preset-card-title">${safeName}</h3>
                ${authorHtml}
                ${clientIdChipHtml}
                ${riskHtml}
                <p class="preset-card-details" title="${safeDetails}">
                    <strong>${labelLine1}:</strong> ${safeDetails}
                </p>
                <p class="preset-card-state" title="${safeState}">
                    <strong>${labelLine2}:</strong> ${safeState}
                </p>
                ${communityMetaHtml}
            </div>
            <div class="preset-card-actions">
                <button type="button" class="preset-btn-apply">${escapeHtml(t('publicPresets.applyBtn') || '⚡ Ativar Status')}</button>
                <button type="button" class="preset-btn-customize">${escapeHtml(t('publicPresets.customizeBtn') || '✏️ Customizar')}</button>
                <button type="button" class="preset-btn-save">${escapeHtml(t('publicPresets.saveLocalBtn') || '💾 Salvar')}</button>
            </div>
        `;

        const imgEl = card.querySelector('.preset-card-banner img');
        if (imgEl) {
            imgEl.addEventListener('error', () => {
                if (imgEl.src !== FALLBACK_BANNER) imgEl.src = FALLBACK_BANNER;
            }, { once: true });
        }

        card.querySelector('.preset-btn-apply')?.addEventListener('click', () => handleApplyPreset(preset));
        card.querySelector('.preset-btn-customize')?.addEventListener('click', () => handleCustomizePreset(preset));
        card.querySelector('.preset-btn-save')?.addEventListener('click', () => handleSaveLocalPreset(preset));

        if (hasCommunityId) {
            const likeBtn = card.querySelector('.preset-like-btn');
            likeBtn?.addEventListener('click', async (e) => {
                e.stopPropagation();
                likeBtn.disabled = true;
                const res = await dependencies.ipcRenderer.invoke('community-engage-preset', {
                    id: preset.communityId,
                    type: 'like'
                });
                if (res && res.success && res.recorded) {
                    preset.likes = (preset.likes || 0) + 1;
                    const countSpan = likeBtn.querySelector('span');
                    if (countSpan) countSpan.textContent = String(preset.likes);
                    dependencies.showToast('👍', t('publicPresets.likedToast') || 'Curtida registrada!', 'success');
                }
            });

            const reportBtn = card.querySelector('.preset-report-btn');
            reportBtn?.addEventListener('click', async (e) => {
                e.stopPropagation();
                const confirmed = window.confirm(t('publicPresets.reportConfirm') || 'Denunciar este preset por conteúdo inadequado, spam ou link suspeito?');
                if (!confirmed) return;
                reportBtn.disabled = true;
                const res = await dependencies.ipcRenderer.invoke('community-engage-preset', {
                    id: preset.communityId,
                    type: 'report',
                    reason: 'user_flag'
                });
                if (res && res.success) {
                    dependencies.showToast('🚩', t('publicPresets.reportedToast') || 'Denúncia enviada para moderação. Obrigado!', 'success');
                }
            });
        }

        gridEl.appendChild(card);
    });
}

// ============================================================================
// ========================= PRESET ACTIONS ===================================
// ============================================================================

async function recordInstallIfCommunity(preset) {
    if (!preset || !preset.communityId) return;
    try {
        await dependencies.ipcRenderer.invoke('community-engage-preset', {
            id: preset.communityId,
            type: 'install'
        });
    } catch (_) {}
}

async function ensurePresetIdentity(name, clientId) {
    const localIdentities = dependencies.getIdentities();
    const matching = localIdentities.find(i => i.clientId === clientId);
    if (!matching) {
        const newId = 'identity_' + Date.now() + Math.random().toString(36).substr(2, 5);
        await dependencies.ipcRenderer.invoke('add-identity', { id: newId, name: cleanText(name, 80), clientId });
        await dependencies.loadIdentities();
        return newId;
    }
    return matching.id;
}

async function resolveEffectiveClientId(rawClientId) {
    const clean = String(rawClientId || '').replace(/\D/g, '');
    if (clean.length >= 15 && clean.length <= 24) return clean;
    try {
        const globalId = await dependencies.ipcRenderer.invoke('get-global-client-id');
        return String(globalId || '').replace(/\D/g, '');
    } catch (_) {
        return '';
    }
}

async function handleApplyPreset(preset) {
    try {
        const hasOwnClientId = Boolean(preset.clientId && /^\d{15,24}$/.test(preset.clientId));
        const effectiveClientId = await resolveEffectiveClientId(preset.clientId);
        if (!effectiveClientId) {
            dependencies.showToast('⚠️', t('publicPresets.missingGlobalClientId') || 'Configure um Client ID padrão antes de ativar este preset.', 'warning');
            return;
        }
        const presetDropdown = document.getElementById('presetClientId');
        if (hasOwnClientId) {
            const identityId = await ensurePresetIdentity(preset.name, effectiveClientId);
            if (presetDropdown) presetDropdown.value = identityId;
        } else if (presetDropdown) {
            presetDropdown.value = '';
        }

        dependencies.setDiscordAppName(preset.name);
        fillFormFields(preset);

        let actType = parseInt(preset.activityType || '0', 10);
        if (actType === 1) actType = 3;
        const safeActType = [0, 2, 3, 5].includes(actType) ? actType : 0;

        const btn1Url = safeHttpsUrl(preset.button1Url || '', 512);
        const btn1Label = btn1Url ? cleanText(preset.button1Label || '', 32) : '';
        const btn2Url = safeHttpsUrl(preset.button2Url || '', 512);
        const btn2Label = btn2Url ? cleanText(preset.button2Label || '', 32) : '';
        const buttons = [];
        if (btn1Label && btn1Url) buttons.push({ label: btn1Label, url: btn1Url });
        if (btn2Label && btn2Url) buttons.push({ label: btn2Label, url: btn2Url });

        const partyCurrentNum = preset.partyCurrent ? parseInt(preset.partyCurrent, 10) : 0;
        const partyMaxNum = preset.partyMax ? parseInt(preset.partyMax, 10) : 0;

        const payload = {
            type: safeActType,
            details: cleanText(preset.details || '', 128) || undefined,
            detailsUrl: safeHttpsUrl(preset.detailsUrl || '', 256) || undefined,
            state: cleanText(preset.state || '', 128) || undefined,
            stateUrl: safeHttpsUrl(preset.stateUrl || '', 256) || undefined,
            largeImageKey: safeImageKeyOrUrl(preset.largeImage || '', 256) || undefined,
            largeImageText: cleanText(preset.largeImageText || '', 128) || undefined,
            largeImageLink: safeHttpsUrl(preset.largeImageLink || '', 256) || undefined,
            smallImageKey: safeImageKeyOrUrl(preset.smallImage || '', 256) || undefined,
            smallImageText: cleanText(preset.smallImageText || '', 128) || undefined,
            smallImageLink: safeHttpsUrl(preset.smallImageLink || '', 256) || undefined,
            partyCurrent: partyCurrentNum > 0 ? partyCurrentNum : undefined,
            partyMax: partyMaxNum > 0 ? partyMaxNum : undefined,
            buttons: buttons.length > 0 ? buttons : undefined,
            clientId: effectiveClientId,
            presetName: cleanText(preset.name || '', 80) || undefined,
            timestampMode: 'normal',
            instance: false
        };

        // Ensure master toggle is ON before sending update-activity so the status activates immediately
        const toggle = document.getElementById('statusToggle');
        if (toggle && !toggle.checked) {
            toggle.checked = true;
            dependencies.ipcRenderer.send('toggle-activity', true);
        }

        dependencies.ipcRenderer.send('update-activity', payload);
        recordInstallIfCommunity(preset);

        const STREAMING_CLIENT_IDS = ['1461859944390332496', '1520432295255871498', '1461860225765347472', '1461881250498482409', '1511842632240730112'];
        if (STREAMING_CLIENT_IDS.includes(effectiveClientId)) {
            localStorage.removeItem('solari_extension_ad_dismissed');
        }

        dependencies.updatePreviewAppNameFromDropdown();
        dependencies.updatePreview();

        const successText = (t('publicPresets.appliedToast') || "Preset '{name}' ativado com sucesso!").replace('{name}', preset.name);
        dependencies.showToast('⚡', successText, 'success');
    } catch (e) {
        console.error('[Public Presets] Activation failed:', e);
    }
}

async function handleCustomizePreset(preset) {
    try {
        const hasOwnClientId = Boolean(preset.clientId && /^\d{15,24}$/.test(preset.clientId));
        const presetDropdown = document.getElementById('presetClientId');
        if (hasOwnClientId) {
            const identityId = await ensurePresetIdentity(preset.name, preset.clientId);
            if (presetDropdown) presetDropdown.value = identityId;
        } else if (presetDropdown) {
            presetDropdown.value = '';
        }

        dependencies.setDiscordAppName(preset.name);
        fillFormFields(preset);
        recordInstallIfCommunity(preset);

        const STREAMING_CLIENT_IDS = ['1461859944390332496', '1520432295255871498', '1461860225765347472', '1461881250498482409', '1511842632240730112'];
        if (hasOwnClientId && STREAMING_CLIENT_IDS.includes(preset.clientId)) {
            localStorage.removeItem('solari_extension_ad_dismissed');
        }

        dependencies.updatePreviewAppNameFromDropdown();
        dependencies.updatePreview();

        const customTabBtn = document.querySelector('[data-rpc-sub-tab="rpc-custom-presence"]');
        if (customTabBtn) customTabBtn.click();
        document.getElementById('details')?.focus();
    } catch (e) {
        console.error('[Public Presets] Customization prefill failed:', e);
    }
}

function showConflictModal(preset) {
    return new Promise((resolve) => {
        const modalDiv = document.createElement('div');
        modalDiv.className = 'modal-overlay active';
        modalDiv.id = 'presetConflictModal';
        modalDiv.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);backdrop-filter:blur(5px);display:flex;justify-content:center;align-items:center;z-index:1100;opacity:0;transition:opacity 0.2s;pointer-events:all;';

        const desc = (t('publicPresets.conflictDesc') || 'Já existe um preset local salvo com este mesmo Client ID ({clientId}). O que você gostaria de fazer?')
            .replace('{clientId}', escapeHtml(preset.clientId));

        modalDiv.innerHTML = `
            <div class="modal-content" style="max-width:420px;text-align:center;border-color:rgba(249,115,22,0.3)!important;transform:translateY(20px);transition:transform 0.2s;">
                <div style="font-size:2.8rem;margin-bottom:12px;line-height:1;">⚠️</div>
                <h3 style="color:#fff;font-size:1.3rem;margin:0 0 10px 0;font-weight:700;">${escapeHtml(t('publicPresets.conflictTitle') || 'Preset Duplicado')}</h3>
                <p style="color:rgba(255,255,255,0.75);line-height:1.5;margin-bottom:20px;font-size:0.88rem;">${desc}</p>
                <div style="display:flex;flex-direction:column;gap:10px;">
                    <button id="conflictOverwriteBtn" class="btn" style="background:linear-gradient(135deg,#fb923c 0%,#f97316 100%)!important;color:#fff!important;font-weight:600;padding:10px;border:none;border-radius:8px;cursor:pointer;font-size:0.85rem;">
                        ${escapeHtml(t('publicPresets.conflictOverwrite') || '🔄 Sobrescrever o existente')}
                    </button>
                    <button id="conflictCopyBtn" class="btn" style="background:rgba(255,255,255,0.08)!important;color:#fff!important;font-weight:600;padding:10px;border:1px solid rgba(255,255,255,0.15)!important;border-radius:8px;cursor:pointer;font-size:0.85rem;">
                        ${escapeHtml(t('publicPresets.conflictCopy') || '➕ Criar uma nova cópia mesmo assim')}
                    </button>
                    <button id="conflictCancelBtn" class="btn btn-secondary" style="margin-top:5px;padding:8px;border-radius:8px;font-weight:600;font-size:0.85rem;">
                        ${escapeHtml(t('publicPresets.conflictCancel') || 'Cancelar')}
                    </button>
                </div>
            </div>
        `;

        document.body.appendChild(modalDiv);
        setTimeout(() => {
            modalDiv.style.opacity = '1';
            modalDiv.querySelector('.modal-content').style.transform = 'translateY(0)';
        }, 10);

        const cleanup = () => {
            modalDiv.style.opacity = '0';
            modalDiv.querySelector('.modal-content').style.transform = 'translateY(20px)';
            setTimeout(() => modalDiv.remove(), 200);
        };

        modalDiv.querySelector('#conflictOverwriteBtn').onclick = () => { cleanup(); resolve(1); };
        modalDiv.querySelector('#conflictCopyBtn').onclick = () => { cleanup(); resolve(2); };
        modalDiv.querySelector('#conflictCancelBtn').onclick = () => { cleanup(); resolve(0); };
    });
}

async function handleSaveLocalPreset(preset) {
    try {
        const hasOwnClientId = Boolean(preset.clientId && /^\d{15,24}$/.test(preset.clientId));
        const localPresets = await dependencies.ipcRenderer.invoke('get-presets');
        const localIdentities = dependencies.getIdentities();

        const existingPresetIndex = hasOwnClientId
            ? localPresets.findIndex(p => {
                const identity = localIdentities.find(i => i.id === p.clientId);
                return identity && identity.clientId === preset.clientId;
            })
            : -1;

        let choice = -1;
        let identityId = '';

        if (existingPresetIndex !== -1) {
            choice = await showConflictModal(preset);
            if (choice === 0) return;
        }

        if (hasOwnClientId) {
            if (choice === 1) {
                identityId = localPresets[existingPresetIndex].clientId;
            } else {
                identityId = await ensurePresetIdentity(preset.name, preset.clientId);
            }
        }

        const localPreset = {
            name: cleanText(preset.name, 80),
            type: [0, 2, 3, 5].includes(parseInt(preset.activityType || '0', 10)) ? parseInt(preset.activityType || '0', 10) : 0,
            details: cleanText(preset.details || '', 128),
            detailsUrl: safeHttpsUrl(preset.detailsUrl || '', 256),
            state: cleanText(preset.state || '', 128),
            stateUrl: safeHttpsUrl(preset.stateUrl || '', 256),
            largeImageKey: safeImageKeyOrUrl(preset.largeImage || '', 256),
            largeImageText: cleanText(preset.largeImageText || '', 128),
            largeImageLink: safeHttpsUrl(preset.largeImageLink || '', 256),
            smallImageKey: safeImageKeyOrUrl(preset.smallImage || '', 256),
            smallImageText: cleanText(preset.smallImageText || '', 128),
            smallImageLink: safeHttpsUrl(preset.smallImageLink || '', 256),
            button1Label: preset.button1Url ? cleanText(preset.button1Label || '', 32) : '',
            button1Url: safeHttpsUrl(preset.button1Url || '', 512),
            button2Label: preset.button2Url ? cleanText(preset.button2Label || '', 32) : '',
            button2Url: safeHttpsUrl(preset.button2Url || '', 512),
            partyCurrent: preset.partyCurrent ? parseInt(preset.partyCurrent, 10) : 0,
            partyMax: preset.partyMax ? parseInt(preset.partyMax, 10) : 0,
            timestampMode: 'normal',
            customTimestamp: null,
            useEndTimestamp: false,
            clientId: identityId
        };

        if (choice === 1) {
            await dependencies.ipcRenderer.send('update-preset', { index: existingPresetIndex, preset: localPreset });
        } else {
            await dependencies.ipcRenderer.send('save-preset', localPreset);
        }

        recordInstallIfCommunity(preset);

        const toastText = (t('publicPresets.savedLocalToast') || "Preset '{name}' salvo localmente!").replace('{name}', preset.name);
        dependencies.showToast('💾', toastText, 'success');
    } catch (e) {
        console.error('[Public Presets] Save local preset failed:', e);
        dependencies.showToast('❌', 'Erro ao salvar o preset localmente.', 'error');
    }
}

function fillFormFields(preset) {
    window.currentLoadedPresetName = preset.name;
    window.currentLoadedPresetIndex = -1;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };

    let actType = String(preset.activityType || '0');
    if (actType === '1') actType = '3';
    setVal('activityType', actType);
    setVal('details', cleanText(preset.details || '', 128));
    setVal('detailsUrl', safeHttpsUrl(preset.detailsUrl || '', 256));
    setVal('state', cleanText(preset.state || '', 128));
    setVal('stateUrl', safeHttpsUrl(preset.stateUrl || '', 256));
    setVal('largeImage', safeImageKeyOrUrl(preset.largeImage || '', 256));
    setVal('largeImageText', cleanText(preset.largeImageText || '', 128));
    setVal('largeImageLink', safeHttpsUrl(preset.largeImageLink || '', 256));
    setVal('smallImage', safeImageKeyOrUrl(preset.smallImage || '', 256));
    setVal('smallImageText', cleanText(preset.smallImageText || '', 128));
    setVal('smallImageLink', safeHttpsUrl(preset.smallImageLink || '', 256));
    setVal('partyCurrent', preset.partyCurrent !== undefined ? preset.partyCurrent : '');
    setVal('partyMax', preset.partyMax !== undefined ? preset.partyMax : '');
    setVal('button1Label', cleanText(preset.button1Label || '', 32));
    setVal('button1Url', safeHttpsUrl(preset.button1Url || '', 512));
    setVal('button2Label', cleanText(preset.button2Label || '', 32));
    setVal('button2Url', safeHttpsUrl(preset.button2Url || '', 512));

    if (typeof window.syncPresetEditingUI === 'function') {
        window.syncPresetEditingUI();
    }
}

function setupCatalogSearch() {
    const searchInput = document.getElementById('public-presets-search');
    const filterSelect = document.getElementById('public-presets-filter');
    const sourceSelect = document.getElementById('public-presets-source');
    const sortSelect = document.getElementById('public-presets-sort');
    const clientIdSelect = document.getElementById('public-presets-clientid-filter');

    let searchDebounceTimer = null;
    searchInput?.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => renderPresetsGrid(), 180);
    });

    filterSelect?.addEventListener('change', () => {
        const val = filterSelect.value || 'all';
        document.querySelectorAll('.pp-cat-pill').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-cat-value') === val);
        });
        renderPresetsGrid();
    });

    document.querySelectorAll('.pp-cat-pill').forEach(btn => {
        btn.addEventListener('click', () => {
            const val = btn.getAttribute('data-cat-value') || 'all';
            document.querySelectorAll('.pp-cat-pill').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            if (filterSelect) {
                filterSelect.value = val;
            }
            renderPresetsGrid();
        });
    });
    clientIdSelect?.addEventListener('change', () => {
        clientIdFilter = clientIdSelect.value || 'all';
        renderPresetsGrid();
    });

    sourceSelect?.addEventListener('change', () => {
        const val = sourceSelect.value;
        if (val === 'unverified' && !showUnverified) {
            sourceSelect.value = sourceFilter;
            openUnverifiedWarningModal(() => {
                sourceFilter = 'unverified';
                sourceSelect.value = 'unverified';
                renderPresetsGrid();
            });
            return;
        }
        sourceFilter = val;
        renderPresetsGrid();
    });

    sortSelect?.addEventListener('change', () => {
        sortMode = sortSelect.value || 'trending';
        renderPresetsGrid();
    });
}

function setupRetryButton() {
    document.getElementById('retryPublicPresetsBtn')?.addEventListener('click', () => {
        fetchPresetsCatalog(false);
    });
}

function setupMainTabActiveListener() {
    document.addEventListener('rpc-tab-active', () => {
        const publicContent = document.getElementById('rpc-public-presets-content');
        if (publicContent && publicContent.style.display === 'block') {
            loadCatalogCatalogHybrid();
        }
    });
}

module.exports = {
    init,
    getCachedPresets: () => cachedOfficial,
    fetchPresetsCatalog,
    refreshCommunity: () => fetchCommunityPresets(true)
};
