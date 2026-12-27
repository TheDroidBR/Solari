/**
 * Solari - UI: Setup Wizard v2 (3-Step Fast Onboarding)
 *
 * Replaces the legacy 8-slide wizard with a concise 3-step flow:
 *   Step 1: Starter status (1-click) + live Discord preview + quick theme chips
 *   Step 2: Always-on & Auto-Detect toggles + live Solari Media card + adaptive BD strip
 *   Step 3: Summary pills + live Discord badge + atomic completion
 *
 * @module ui-setup-wizard
 */

'use strict';

const EXTENSION_STORE_URL = 'https://chromewebstore.google.com/detail/solari-media/ekhlmpampeikcibfdmokiibgdcfendgp';
const DISCORD_INVITE_URL = 'https://discord.gg/hR8nQZhDgf';
const DISCORD_DEV_PORTAL_URL = 'https://discord.com/developers/applications';

const LANG_OPTIONS = [
    { code: 'en', short: 'EN', flag: '🇺🇸', name: 'English' },
    { code: 'pt-BR', short: 'PT', flag: '🇧🇷', name: 'Português' },
    { code: 'es', short: 'ES', flag: '🇪🇸', name: 'Español' },
    { code: 'fr', short: 'FR', flag: '🇫🇷', name: 'Français' },
    { code: 'de', short: 'DE', flag: '🇩🇪', name: 'Deutsch' },
    { code: 'it', short: 'IT', flag: '🇮🇹', name: 'Italiano' },
    { code: 'ru', short: 'RU', flag: '🇷🇺', name: 'Русский' },
    { code: 'tr', short: 'TR', flag: '🇹🇷', name: 'Türkçe' },
    { code: 'hi', short: 'HI', flag: '🇮🇳', name: 'हिन्दी' },
    { code: 'zh-CN', short: 'ZH', flag: '🇨🇳', name: '简体中文' },
    { code: 'zh-HK', short: 'HK', flag: '🇭🇰', name: '粵語' },
    { code: 'ja', short: 'JA', flag: '🇯🇵', name: '日本語' },
    { code: 'ko', short: 'KO', flag: '🇰🇷', name: '한국어' },
    { code: 'id', short: 'ID', flag: '🇮🇩', name: 'Indonesia' },
    { code: 'bn', short: 'BN', flag: '🇧🇩', name: 'বাংলা' },
    { code: 'ur', short: 'UR', flag: '🇵🇰', name: 'اردو' },
    { code: 'mr', short: 'MR', flag: '🇮🇳', name: 'मराठी' },
    { code: 'te', short: 'TE', flag: '🇮🇳', name: 'తెలుగు' },
    { code: 'ta', short: 'TA', flag: '🇮🇳', name: 'தமிழ்' },
    { code: 'pcm', short: 'PC', flag: '🇳🇬', name: 'Naijá' }
];

const STARTER_PRESETS = {
    valorant: {
        key: 'valorant',
        name: 'Valorant',
        clientId: '1511612121727635496',
        activityType: 0,
        activityHeader: { en: 'PLAYING', pt: 'JOGANDO', es: 'JUGANDO', de: 'SPIELT' },
        largeImageKey: 'https://i.imgur.com/rh4d5lZ.gif',
        largeImageText: 'Valorant',
        details: { en: 'Competitive Match', pt: 'Partida Competitiva', es: 'Partida Competitiva', de: 'Ranglistenspiel' },
        state: { en: 'In Queue', pt: 'Na fila', es: 'En cola', de: 'In der Warteschlange' }
    },
    minecraft: {
        key: 'minecraft',
        name: 'Minecraft',
        clientId: '1511612772889264168',
        activityType: 0,
        activityHeader: { en: 'PLAYING', pt: 'JOGANDO', es: 'JUGANDO', de: 'SPIELT' },
        largeImageKey: 'https://i.imgur.com/mvmr77t.jpeg',
        largeImageText: 'Minecraft Java Edition',
        details: { en: 'Exploring deep caves', pt: 'Explorando cavernas profundas', es: 'Explorando cuevas profundas', de: 'Tiefste Höhlen erkunden' },
        state: { en: 'Searching for Diamonds 💎', pt: 'Em busca de Diamantes 💎', es: 'Buscando Diamantes 💎', de: 'Auf Diamantensuche 💎' }
    },
    vscode: {
        key: 'vscode',
        name: 'Visual Studio Code',
        clientId: '1461859764106428518',
        activityType: 0,
        activityHeader: { en: 'PLAYING', pt: 'JOGANDO', es: 'JUGANDO', de: 'SPIELT' },
        largeImageKey: 'https://i.imgur.com/xmf9Acq.png',
        largeImageText: 'Visual Studio Code',
        details: { en: 'Editing a project', pt: 'Editando um projeto', es: 'Editando un proyecto', de: 'Projekt bearbeiten' },
        state: { en: 'Workspace active', pt: 'Workspace ativo', es: 'Espacio de trabajo activo', de: 'Workspace aktiv' }
    },
    spotify: {
        key: 'spotify',
        name: 'Spotify',
        clientId: '1511611871533465790',
        activityType: 2,
        activityHeader: { en: 'LISTENING TO', pt: 'OUVINDO', es: 'ESCUCHANDO', de: 'HÖRT' },
        largeImageKey: 'https://i.imgur.com/ZkvTMWV.png',
        largeImageText: 'Spotify',
        details: { en: 'Favorite Playlist', pt: 'Playlist Favorita', es: 'Playlist Favorita', de: 'Lieblings-Playlist' },
        state: { en: 'Good vibes', pt: 'Curtindo um som', es: 'Buen ritmo', de: 'Gute Musik' }
    },
    youtube: {
        key: 'youtube',
        name: 'YouTube',
        clientId: '1461859944390332496',
        activityType: 3,
        activityHeader: { en: 'WATCHING', pt: 'ASSISTINDO', es: 'VIENDO', de: 'SCHAUT' },
        largeImageKey: 'https://i.imgur.com/CwT4UbN.jpeg',
        largeImageText: 'YouTube',
        details: { en: 'Watching videos', pt: 'Assistindo vídeos', es: 'Viendo videos', de: 'Schaut Videos' },
        state: { en: 'Connected with Solari', pt: 'Conectado via Solari', es: 'Conectado con Solari', de: 'Mit Solari verbunden' }
    }
};

const BD_PACK_PLUGINS = [
    {
        name: 'SolariManager',
        fileName: 'SolariManager.plugin.js',
        url: 'https://raw.githubusercontent.com/TheDroidBR/Solari/main/plugins/SolariManager.plugin.js'
    },
    {
        name: 'SpotifySync',
        fileName: 'SpotifySync.plugin.js',
        url: 'https://raw.githubusercontent.com/TheDroidBR/Solari/main/plugins/SpotifySync.plugin.js'
    }
];

const TOTAL_STEPS = 3;

let deps = {};
let initialized = false;
let currentStep = 1;
let selectedStarterKey = 'valorant';
let selectedLang = 'en';
let selectedTheme = 'default';
let rpcConnected = false;
let extensionConnected = false;
let bdStatus = 'unknown';
let isSubmitting = false;

function tr(key, fallback) {
    if (deps.t) {
        const val = deps.t(key);
        if (val && val !== key) return val;
    }
    return fallback;
}

function getLangBucket(lang) {
    const l = String(lang || 'en').toLowerCase();
    if (l.startsWith('pt')) return 'pt';
    if (l.startsWith('es')) return 'es';
    if (l.startsWith('de')) return 'de';
    return 'en';
}

function detectSystemLanguage() {
    const raw = String(navigator.language || 'en').toLowerCase();
    if (raw.startsWith('pt')) return 'pt-BR';
    if (raw.startsWith('zh-hk') || raw.startsWith('zh-tw')) return 'zh-HK';
    if (raw.startsWith('zh')) return 'zh-CN';
    const prefix = raw.split('-')[0];
    const match = LANG_OPTIONS.find(o => o.code.toLowerCase() === prefix);
    return match ? match.code : 'en';
}

function isVisible() {
    const overlay = document.getElementById('setupWizard');
    return !!(overlay && overlay.style.display !== 'none');
}

function confetti() {
    const container = document.getElementById('setupWizard');
    if (!container) return;

    const canvas = document.createElement('canvas');
    Object.assign(canvas.style, {
        position: 'absolute',
        top: '0',
        left: '0',
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: '10002'
    });
    container.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    canvas.width = container.offsetWidth || window.innerWidth;
    canvas.height = container.offsetHeight || window.innerHeight;

    const colors = ['#ff8a5b', '#ff2d92', '#00d4ff', '#39ff14', '#ffd700'];
    const particles = Array.from({ length: 70 }, () => ({
        x: canvas.width / 2,
        y: canvas.height / 2 + 20,
        vx: (Math.random() - 0.5) * 14,
        vy: (Math.random() - 1) * 13 - 4,
        color: colors[Math.floor(Math.random() * colors.length)],
        size: Math.random() * 6 + 3,
        life: 65
    }));

    function animate() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        let active = false;
        for (const p of particles) {
            if (p.life > 0) {
                p.x += p.vx;
                p.y += p.vy;
                p.vy += 0.45;
                p.life--;
                ctx.fillStyle = p.color;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                ctx.fill();
                active = true;
            }
        }
        if (active) requestAnimationFrame(animate);
        else canvas.remove();
    }
    animate();
}

function updateDiscordBadges() {
    const label = rpcConnected
        ? tr('wizardV2.discordConnected', 'Discord connected')
        : tr('wizardV2.discordNotDetected', 'Open Discord to display your status');
    const cls = `wizard-v2-live-badge ${rpcConnected ? 'is-online' : 'is-waiting'}`;
    const text = `${rpcConnected ? '🟢' : '🟡'} ${label}`;

    const badge1 = document.getElementById('wizardV2DiscordBadge');
    const badge3 = document.getElementById('wizardV2DiscordFinalBadge');
    if (badge1) { badge1.className = cls; badge1.textContent = text; }
    if (badge3) { badge3.className = cls; badge3.textContent = text; }
}

function updateExtensionBadge() {
    const extBtn = document.getElementById('wizardV2ExtBtn');
    const badge = document.getElementById('wizardV2ExtConnectedBadge');
    if (badge) {
        badge.style.display = extensionConnected ? 'inline-flex' : 'none';
        badge.textContent = tr('wizardV2.extConnected', '✅ Solari Media connected!');
    }
    if (extBtn) {
        extBtn.style.display = extensionConnected ? 'none' : 'inline-flex';
    }
}

function updateLangButtonUI() {
    const btn = document.getElementById('wizardV2LangBtn');
    if (!btn) return;
    const opt = LANG_OPTIONS.find(o => o.code === selectedLang) || LANG_OPTIONS[0];
    btn.textContent = `${opt.flag} ${opt.short}`;

    document.querySelectorAll('.wizard-v2-lang-item').forEach(item => {
        item.classList.toggle('active', item.dataset.lang === selectedLang);
    });
}

function updatePreviewCard() {
    const customInput = document.getElementById('wizardV2ClientId');
    const customId = (customInput ? customInput.value : '').trim().replace(/\D/g, '');
    const customOpen = !!document.getElementById('wizardV2CustomDetails')?.open;
    const bucket = getLangBucket(selectedLang);

    const headerEl = document.getElementById('wizardV2PreviewHeader');
    const imgEl = document.getElementById('wizardV2PreviewImg');
    const titleEl = document.getElementById('wizardV2PreviewTitle');
    const detailsEl = document.getElementById('wizardV2PreviewDetails');
    const stateEl = document.getElementById('wizardV2PreviewState');
    const timeEl = document.getElementById('wizardV2PreviewTime');
    const cardEl = document.getElementById('wizardV2PreviewCard');

    if (timeEl) {
        const timeMap = {
            pt: '00:01 decorridos',
            es: '00:01 transcurridos',
            de: '00:01 verstrichen',
            en: '00:01 elapsed'
        };
        timeEl.textContent = timeMap[bucket] || timeMap.en;
    }

    if (cardEl) {
        cardEl.className = `wizard-v2-preview-card theme-${selectedTheme || 'default'}`;
        if (document.body.classList.contains('neon-mode')) {
            cardEl.classList.add('neon-active');
        }
    }

    if (customOpen && customId.length >= 15) {
        if (headerEl) headerEl.textContent = bucket === 'pt' ? 'JOGANDO' : (bucket === 'es' ? 'JUGANDO' : 'PLAYING');
        if (imgEl) imgEl.src = '../../SolariPhotoTransparente.png';
        if (titleEl) titleEl.textContent = 'Custom Discord App';
        if (detailsEl) detailsEl.textContent = `Client ID: ${customId}`;
        if (stateEl) stateEl.textContent = 'Solari RPC';
        return;
    }

    const preset = STARTER_PRESETS[selectedStarterKey] || STARTER_PRESETS.valorant;
    if (headerEl) headerEl.textContent = preset.activityHeader[bucket] || preset.activityHeader.en;
    if (imgEl) imgEl.src = preset.largeImageKey;
    if (titleEl) titleEl.textContent = preset.name;
    if (detailsEl) detailsEl.textContent = preset.details[bucket] || preset.details.en;
    if (stateEl) stateEl.textContent = preset.state[bucket] || preset.state.en;
}

function updateSummaryPills() {
    const container = document.getElementById('wizardV2SummaryPills');
    if (!container) return;

    const customId = (document.getElementById('wizardV2ClientId')?.value || '').trim().replace(/\D/g, '');
    const customOpen = !!document.getElementById('wizardV2CustomDetails')?.open;
    const statusName = (customOpen && customId.length >= 15)
        ? 'Custom App'
        : (STARTER_PRESETS[selectedStarterKey]?.name || 'Valorant');

    const trayOn = !!document.getElementById('wizardV2ToggleTray')?.checked;
    const autoOn = !!document.getElementById('wizardV2ToggleAutoDetect')?.checked;
    const onTxt = tr('wizardV2.statusOn', 'On');
    const offTxt = tr('wizardV2.statusOff', 'Off');
    const extTxt = extensionConnected
        ? tr('wizardV2.extConnectedShort', 'Connected')
        : tr('wizardV2.extLaterShort', 'Optional');

    const pills = [
        { icon: '🎮', label: tr('wizardV2.summaryStatus', 'Status'), val: statusName, ok: true },
        { icon: '🔽', label: tr('wizardV2.summaryTray', 'Tray'), val: trayOn ? onTxt : offTxt, ok: trayOn },
        { icon: '🤖', label: tr('wizardV2.summaryAutoDetect', 'Auto-Detect'), val: autoOn ? onTxt : offTxt, ok: autoOn },
        { icon: '🧩', label: tr('wizardV2.summaryExt', 'Extension'), val: extTxt, ok: extensionConnected }
    ];

    container.innerHTML = '';
    for (const p of pills) {
        const span = document.createElement('div');
        span.className = `wizard-v2-summary-pill ${p.ok ? 'is-ok' : ''}`;
        span.textContent = `${p.icon} ${p.label}: ${p.val}`;
        container.appendChild(span);
    }
}

function updateStepUI() {
    const slides = document.querySelectorAll('#setupWizard .wizard-v2-slide');
    slides.forEach(s => {
        const num = parseInt(s.dataset.slide, 10);
        s.classList.toggle('active', num === currentStep);
    });

    document.querySelectorAll('#setupWizard .wizard-v2-step').forEach(btn => {
        const num = parseInt(btn.dataset.step, 10);
        btn.classList.toggle('active', num === currentStep);
        btn.classList.toggle('completed', num < currentStep);
    });

    const progress = document.getElementById('wizardV2Progress');
    if (progress) {
        progress.style.width = `${((currentStep - 1) / (TOTAL_STEPS - 1)) * 100}%`;
    }

    const backBtn = document.getElementById('wizardV2BackBtn');
    if (backBtn) backBtn.style.display = currentStep > 1 ? 'inline-flex' : 'none';

    const nextBtn = document.getElementById('wizardV2NextBtn');
    if (nextBtn) {
        nextBtn.textContent = currentStep === TOTAL_STEPS
            ? tr('wizardV2.finishBtn', '🚀 Activate Status & Start')
            : tr('wizardV2.next', 'Next →');
    }

    if (currentStep === 1) updatePreviewCard();
    if (currentStep === 2) updateExtensionBadge();
    if (currentStep === 3) {
        updateSummaryPills();
        updateDiscordBadges();
    }
}

function applyWizardLanguage(code, persist = true) {
    selectedLang = code || 'en';
    updateLangButtonUI();
    if (deps.initI18n) {
        deps.initI18n(selectedLang).then(() => {
            if (deps.updateUILanguage) deps.updateUILanguage();
            if (deps.applyTranslations) deps.applyTranslations();
            updatePreviewCard();
            updateDiscordBadges();
            updateExtensionBadge();
            updateSummaryPills();
            updateStepUI();
            if (persist && deps.handleGlobalLanguageChange) {
                deps.handleGlobalLanguageChange(selectedLang);
            }
            if (persist && deps.ipcRenderer) {
                deps.ipcRenderer.send('save-language', selectedLang);
            }
        });
    }
}

function close(delayMs = 200) {
    const overlay = document.getElementById('setupWizard');
    if (!overlay) return;
    overlay.style.transition = `opacity ${delayMs}ms ease`;
    overlay.style.opacity = '0';
    setTimeout(() => {
        overlay.style.display = 'none';
        overlay.style.opacity = '1';
        overlay.style.transition = '';
    }, delayMs);
}

async function skipWizard() {
    if (isSubmitting) return;
    isSubmitting = true;
    try {
        await deps.ipcRenderer.invoke('complete-setup-batch', { skipped: true });
        deps.ipcRenderer.send('get-data');
    } catch (err) {
        console.error('[WizardV2] Skip error:', err);
    } finally {
        isSubmitting = false;
        close(200);
    }
}

async function finishWizard() {
    if (isSubmitting) return;
    isSubmitting = true;

    const nextBtn = document.getElementById('wizardV2NextBtn');
    if (nextBtn) nextBtn.disabled = true;

    try {
        const startupOn = !!document.getElementById('wizardV2ToggleStartup')?.checked;
        const trayOn = !!document.getElementById('wizardV2ToggleTray')?.checked;
        const autoDetectOn = !!document.getElementById('wizardV2ToggleAutoDetect')?.checked;
        const customOpen = !!document.getElementById('wizardV2CustomDetails')?.open;
        const customId = (document.getElementById('wizardV2ClientId')?.value || '').trim().replace(/\D/g, '');
        const bucket = getLangBucket(selectedLang);

        const useCustom = customOpen && customId.length >= 15;
        const starterDef = STARTER_PRESETS[selectedStarterKey] || STARTER_PRESETS.valorant;
        const targetClientId = useCustom ? customId : starterDef.clientId;

        const payload = {
            skipped: false,
            startWithWindows: startupOn,
            startMinimized: startupOn,
            closeToTray: trayOn,
            autoCheckAppUpdates: true,
            autoDetectEnabled: autoDetectOn,
            language: selectedLang,
            theme: selectedTheme,
            clientId: targetClientId,
            activateStarterPreset: !useCustom,
            starterPreset: !useCustom ? {
                name: starterDef.name,
                clientId: starterDef.clientId,
                activityType: starterDef.activityType,
                details: starterDef.details[bucket] || starterDef.details.en,
                state: starterDef.state[bucket] || starterDef.state.en,
                largeImageKey: starterDef.largeImageKey,
                largeImageText: starterDef.largeImageText,
                useTimer: true
            } : null
        };

        // Optional adaptive BetterDiscord pack
        const bdStrip = document.getElementById('wizardV2BdStrip');
        const bdPackChecked = !!document.getElementById('wizardV2ToggleBdPack')?.checked;
        if (bdStrip && bdStrip.style.display !== 'none' && bdPackChecked) {
            for (const p of BD_PACK_PLUGINS) {
                try {
                    const installed = await deps.ipcRenderer.invoke('plugin:check-installed', p.fileName);
                    if (!installed) {
                        await deps.ipcRenderer.invoke('plugin:download', { url: p.url, fileName: p.fileName });
                    }
                    await deps.ipcRenderer.invoke('bd:toggle-plugin', { pluginName: p.name, enabled: true });
                } catch (_) {}
            }
        }

        await deps.ipcRenderer.invoke('complete-setup-batch', payload);
        confetti();
        setTimeout(() => {
            deps.ipcRenderer.send('get-data');
            close(350);
        }, 350);
    } catch (err) {
        console.error('[WizardV2] Finish error:', err);
        if (deps.showToast) deps.showToast('❌', 'Setup error: ' + err.message, 'error');
    } finally {
        isSubmitting = false;
        if (nextBtn) nextBtn.disabled = false;
    }
}

async function show() {
    const overlay = document.getElementById('setupWizard');
    if (!overlay) return;

    let live = {
        rpcConnected: false,
        extensionConnected: false,
        bdStatus: 'unknown',
        setupCompleted: false,
        autoDetectEnabled: true,
        clientId: '',
        language: 'en',
        theme: document.documentElement.getAttribute('data-theme') || 'default',
        appSettings: { startWithWindows: true, startMinimized: true, closeToTray: true, autoCheckAppUpdates: true }
    };

    try {
        const fetched = await deps.ipcRenderer.invoke('wizard:get-live-status');
        if (fetched && typeof fetched === 'object') live = { ...live, ...fetched };
    } catch (_) {}

    rpcConnected = !!live.rpcConnected;
    extensionConnected = !!live.extensionConnected;
    bdStatus = live.bdStatus || 'unknown';
    selectedTheme = live.theme || document.documentElement.getAttribute('data-theme') || 'default';

    // Respect saved language when reopened; only auto-detect on first-ever setup
    selectedLang = live.setupCompleted ? (live.language || 'en') : detectSystemLanguage();

    // Sync starter card selection
    const customDetails = document.getElementById('wizardV2CustomDetails');
    const customInput = document.getElementById('wizardV2ClientId');
    const matchedKey = Object.keys(STARTER_PRESETS).find(k => STARTER_PRESETS[k].clientId === live.clientId);
    if (matchedKey) {
        selectedStarterKey = matchedKey;
        if (customDetails) customDetails.open = false;
        if (customInput) customInput.value = '';
    } else if (live.clientId && live.clientId.length >= 15) {
        selectedStarterKey = 'valorant';
        if (customInput) customInput.value = live.clientId;
        if (customDetails) customDetails.open = true;
    } else {
        selectedStarterKey = 'valorant';
        if (customDetails) customDetails.open = false;
        if (customInput) customInput.value = '';
    }

    document.querySelectorAll('#setupWizard .wizard-v2-preset-card').forEach(card => {
        card.classList.toggle('active', card.dataset.starter === selectedStarterKey && !(customDetails && customDetails.open));
    });

    // Sync theme chips + neon
    document.querySelectorAll('#setupWizard .wizard-v2-theme-chip[data-theme-preview]').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.themePreview === selectedTheme);
    });
    const neonBtn = document.getElementById('wizardV2NeonBtn');
    if (neonBtn) neonBtn.classList.toggle('active', document.body.classList.contains('neon-mode'));

    // Sync Step 2 toggles (all ON by default on first run)
    const tStartup = document.getElementById('wizardV2ToggleStartup');
    const tTray = document.getElementById('wizardV2ToggleTray');
    const tAuto = document.getElementById('wizardV2ToggleAutoDetect');
    if (tStartup) tStartup.checked = live.setupCompleted ? !!live.appSettings.startWithWindows : true;
    if (tTray) tTray.checked = live.setupCompleted ? !!live.appSettings.closeToTray : true;
    if (tAuto) tAuto.checked = live.setupCompleted ? !!live.autoDetectEnabled : true;

    // Adaptive BD strip: ONLY show when BD is installed or outdated
    const bdStrip = document.getElementById('wizardV2BdStrip');
    if (bdStrip) {
        bdStrip.style.display = (bdStatus === 'ok' || bdStatus === 'outdated') ? 'flex' : 'none';
    }
    const bdToggle = document.getElementById('wizardV2ToggleBdPack');
    if (bdToggle) bdToggle.checked = false;

    currentStep = 1;
    overlay.style.display = 'flex';
    overlay.style.opacity = '1';

    updateDiscordBadges();
    updateExtensionBadge();
    applyWizardLanguage(selectedLang, !live.setupCompleted);
    updateStepUI();
}

function buildLangMenu() {
    const menu = document.getElementById('wizardV2LangMenu');
    if (!menu) return;
    menu.innerHTML = '';
    for (const opt of LANG_OPTIONS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wizard-v2-lang-item';
        btn.dataset.lang = opt.code;
        btn.textContent = `${opt.flag} ${opt.name}`;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            menu.classList.remove('open');
            applyWizardLanguage(opt.code, true);
        });
        menu.appendChild(btn);
    }
}

function init(options = {}) {
    deps = options;
    if (initialized) return;
    initialized = true;

    buildLangMenu();

    // Header: language dropdown toggle
    const langBtn = document.getElementById('wizardV2LangBtn');
    const langMenu = document.getElementById('wizardV2LangMenu');
    langBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        langMenu?.classList.toggle('open');
    });
    document.addEventListener('click', () => {
        langMenu?.classList.remove('open');
    });

    // Header: skip button & clickable step dots
    document.getElementById('wizardV2SkipBtn')?.addEventListener('click', skipWizard);
    document.querySelectorAll('#setupWizard .wizard-v2-step').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = parseInt(btn.dataset.step, 10);
            if (target >= 1 && target <= TOTAL_STEPS) {
                currentStep = target;
                updateStepUI();
            }
        });
    });

    // Step 1: starter preset cards
    document.querySelectorAll('#setupWizard .wizard-v2-preset-card').forEach(card => {
        card.addEventListener('click', () => {
            selectedStarterKey = card.dataset.starter || 'valorant';
            const customDetails = document.getElementById('wizardV2CustomDetails');
            if (customDetails) customDetails.open = false;
            document.querySelectorAll('#setupWizard .wizard-v2-preset-card').forEach(c => {
                c.classList.toggle('active', c === card);
            });
            updatePreviewCard();
        });
    });

    // Step 1: custom Client ID accordion & link
    document.getElementById('wizardV2CustomDetails')?.addEventListener('toggle', (e) => {
        if (e.target.open) {
            document.querySelectorAll('#setupWizard .wizard-v2-preset-card').forEach(c => c.classList.remove('active'));
        } else {
            document.querySelectorAll('#setupWizard .wizard-v2-preset-card').forEach(c => {
                c.classList.toggle('active', c.dataset.starter === selectedStarterKey);
            });
        }
        updatePreviewCard();
    });
    document.getElementById('wizardV2ClientId')?.addEventListener('input', updatePreviewCard);
    document.getElementById('wizardV2PortalLink')?.addEventListener('click', (e) => {
        e.preventDefault();
        deps.ipcRenderer.send('open-external-url', DISCORD_DEV_PORTAL_URL);
    });

    // Step 1: quick theme chips + neon toggle
    document.querySelectorAll('#setupWizard .wizard-v2-theme-chip[data-theme-preview]').forEach(chip => {
        chip.addEventListener('click', () => {
            selectedTheme = chip.dataset.themePreview || 'default';
            document.querySelectorAll('#setupWizard .wizard-v2-theme-chip[data-theme-preview]').forEach(c => {
                c.classList.toggle('active', c === chip);
            });
            if (deps.setTheme) deps.setTheme(selectedTheme);
            updatePreviewCard();
        });
    });
    document.getElementById('wizardV2NeonBtn')?.addEventListener('click', (e) => {
        const btn = e.currentTarget;
        btn.classList.toggle('active');
        const neonToggle = document.getElementById('neonToggle');
        if (neonToggle) {
            neonToggle.checked = btn.classList.contains('active');
            neonToggle.dispatchEvent(new Event('change'));
        }
        updatePreviewCard();
    });

    // Step 2: direct Chrome Web Store link
    document.getElementById('wizardV2ExtBtn')?.addEventListener('click', () => {
        deps.ipcRenderer.send('open-external-url', EXTENSION_STORE_URL);
    });

    // Step 3: community invite link
    document.getElementById('wizardV2DiscordInviteLink')?.addEventListener('click', (e) => {
        e.preventDefault();
        deps.ipcRenderer.send('open-external-url', DISCORD_INVITE_URL);
    });

    // Footer navigation
    document.getElementById('wizardV2BackBtn')?.addEventListener('click', () => {
        if (currentStep > 1) {
            currentStep--;
            updateStepUI();
        }
    });
    document.getElementById('wizardV2NextBtn')?.addEventListener('click', () => {
        if (currentStep < TOTAL_STEPS) {
            currentStep++;
            updateStepUI();
        } else {
            finishWizard();
        }
    });

    // Keyboard shortcuts (Escape = skip, Enter = next/finish)
    document.addEventListener('keydown', (e) => {
        if (!isVisible()) return;
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (e.key === 'Escape') {
            e.preventDefault();
            skipWizard();
        } else if (e.key === 'Enter' && tag !== 'button' && tag !== 'a' && tag !== 'summary') {
            e.preventDefault();
            if (currentStep < TOTAL_STEPS) {
                currentStep++;
                updateStepUI();
            } else {
                finishWizard();
            }
        }
    });

    // Live environment events
    deps.ipcRenderer.on('rpc-status', (event, statusPayload) => {
        rpcConnected = !!(statusPayload && statusPayload.connected);
        if (isVisible()) updateDiscordBadges();
    });
    deps.ipcRenderer.on('extension-connected-event', () => {
        extensionConnected = true;
        if (isVisible()) {
            updateExtensionBadge();
            if (currentStep === 3) updateSummaryPills();
        }
    });
    deps.ipcRenderer.on('extension-disconnected-event', () => {
        extensionConnected = false;
        if (isVisible()) {
            updateExtensionBadge();
            if (currentStep === 3) updateSummaryPills();
        }
    });
}

module.exports = { init, show, close, confetti };
