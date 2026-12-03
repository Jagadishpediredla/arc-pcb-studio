import { buildControlPanelThemeBootstrap, resolveControlPanelThemeTokens } from './controlPanelTheme';

export const HOST_SCROLL_STYLE = `
<style>
html { height: 100%; overflow: hidden; }
body { 
    height: 100%; 
    overflow-y: auto !important; 
    overflow-x: hidden !important; 
    margin: 0; 
    padding: 12px;
    box-sizing: border-box;
    scroll-behavior: smooth;
    -webkit-overflow-scrolling: touch;
}
::-webkit-scrollbar { width: 5px; height: 5px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { 
    background: transparent; 
    border-radius: 10px; 
    transition: background 0.3s ease;
}
body.is-scrolling::-webkit-scrollbar-thumb {
    background: var(--arc-scrollbar, rgba(148,163,184,0.32));
}
::-webkit-scrollbar-thumb:hover { background: var(--arc-scrollbar-hover, var(--arc-primary)) !important; }
</style>`;

export const BRIDGE_SCRIPT = `
<script>
(function() {
    try {
        var internals = window.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__ || {};
        internals.plugins = internals.plugins || {};
        internals.invoke = internals.invoke || function() { return Promise.reject(new Error("Sandboxed")); };
        internals.convertFileSrc = internals.convertFileSrc || function(s) { return s; };
    } catch (_) {}
})();
(function() {
    var arc = window.ARC || window.arc || {};
    var _telemetryCbs = [];
    var _connectionCbs = [];
    var _themeCbs = [];
    var _THEME_ALIAS = {
        'surface-0':'--arc-surface-0','surface0':'--arc-surface-0','bg':'--arc-surface-0','background':'--arc-surface-0','canvas':'--arc-surface-0',
        'surface-1':'--arc-surface-1','surface1':'--arc-surface-1','panel':'--arc-surface-1',
        'surface-2':'--arc-surface-2','surface2':'--arc-surface-2','card':'--arc-surface-2',
        'surface-3':'--arc-surface-3','surface3':'--arc-surface-3','control':'--arc-surface-3','elevated':'--arc-surface-3',
        'input':'--arc-input','hover':'--arc-hover','active':'--arc-active',
        'primary':'--arc-primary','primary-1':'--arc-primary','primary1':'--arc-primary','accent':'--arc-primary','accent-1':'--arc-primary',
        'primary-hover':'--arc-primary-hover','primary-soft':'--arc-primary-soft','on-primary':'--arc-on-primary','on-accent':'--arc-on-primary',
        'secondary':'--arc-secondary','primary-2':'--arc-secondary','primary2':'--arc-secondary','accent-2':'--arc-secondary',
        'secondary-hover':'--arc-secondary-hover','secondary-soft':'--arc-secondary-soft','on-secondary':'--arc-on-secondary',
        'tertiary':'--arc-tertiary','third':'--arc-tertiary','primary-3':'--arc-tertiary','primary3':'--arc-tertiary','accent-3':'--arc-tertiary',
        'tertiary-hover':'--arc-tertiary-hover','tertiary-soft':'--arc-tertiary-soft','on-tertiary':'--arc-on-tertiary',
        'text':'--arc-text-1','text-1':'--arc-text-1','text1':'--arc-text-1','text-main':'--arc-text-1','text-primary':'--arc-text-1',
        'text-2':'--arc-text-2','text2':'--arc-text-2','text-secondary':'--arc-text-2',
        'text-3':'--arc-text-3','text3':'--arc-text-3','text-muted':'--arc-text-3','link':'--arc-link',
        'success':'--arc-success','success-soft':'--arc-success-soft',
        'warning':'--arc-warning','warning-soft':'--arc-warning-soft',
        'danger':'--arc-danger','error':'--arc-danger','danger-soft':'--arc-danger-soft',
        'info':'--arc-info','border':'--arc-border','border-dim':'--arc-border-dim','border-accent':'--arc-border-accent',
        'shadow-card':'--arc-card-shadow','card-shadow':'--arc-card-shadow','shadow-panel':'--arc-panel-shadow','shadow-glow':'--arc-glow-shadow'
    };
    function _readThemeFromCss() {
        var cs = null;
        try { cs = window.getComputedStyle(document.documentElement); } catch (_) {}
        function g(v) { return cs ? cs.getPropertyValue(v).trim() : ''; }
        var mode = document.documentElement.dataset.arcTheme === 'light' || document.documentElement.classList.contains('light') ? 'light' : 'dark';
        var colors = {
            surface0: g('--arc-surface-0') || g('--arc-bg'),
            surface1: g('--arc-surface-1') || g('--arc-panel'),
            surface2: g('--arc-surface-2') || g('--arc-card'),
            surface3: g('--arc-surface-3') || g('--arc-control'),
            bg: g('--arc-bg'), panel: g('--arc-panel'), card: g('--arc-card'), control: g('--arc-control'), input: g('--arc-input'),
            primary: g('--arc-primary') || g('--arc-accent'), primaryHover: g('--arc-primary-hover'), primarySoft: g('--arc-primary-soft'), onPrimary: g('--arc-on-primary'),
            secondary: g('--arc-secondary'), secondaryHover: g('--arc-secondary-hover'), secondarySoft: g('--arc-secondary-soft'), onSecondary: g('--arc-on-secondary'),
            tertiary: g('--arc-tertiary'), tertiaryHover: g('--arc-tertiary-hover'), tertiarySoft: g('--arc-tertiary-soft'), onTertiary: g('--arc-on-tertiary'),
            text1: g('--arc-text-1') || g('--arc-text'), text2: g('--arc-text-2') || g('--arc-text-secondary'), text3: g('--arc-text-3') || g('--arc-text-muted'), link: g('--arc-link'),
            success: g('--arc-success'), successSoft: g('--arc-success-soft'),
            warning: g('--arc-warning'), warningSoft: g('--arc-warning-soft'),
            danger: g('--arc-danger'), dangerSoft: g('--arc-danger-soft'),
            info: g('--arc-info'), border: g('--arc-border'), shadowCard: g('--arc-card-shadow')
        };
        return Object.assign({ mode: mode, themeId: document.documentElement.dataset.arcThemeId || '', colors: colors }, colors, {
            get: function(name) {
                if (!name) return '';
                var raw = String(name).trim();
                if (raw.indexOf('--') === 0) return g(raw);
                var norm = raw.toLowerCase().replace(/^arc[._-]/, '').replace(/[._s]+/g, '-');
                var cssVar = _THEME_ALIAS[norm] || ('--arc-' + norm);
                return g(cssVar);
            }
        });
    }
    var _themeState = _readThemeFromCss();
    function _applyThemeSnapshot(snap) {
        if (snap && snap.tokens && typeof snap.tokens === 'object') {
            var root = document.documentElement;
            Object.keys(snap.tokens).forEach(function(k) {
                if (snap.tokens[k]) root.style.setProperty(k, snap.tokens[k]);
            });
            if (snap.mode) {
                root.dataset.arcTheme = snap.mode;
                root.classList.remove('dark', 'light');
                root.classList.add(snap.mode);
            }
            if (snap.themeId) root.dataset.arcThemeId = snap.themeId;
        }
        _themeState = _readThemeFromCss();
        arc.theme = _themeState;
        _themeCbs.forEach(function(cb) { try { cb(_themeState); } catch (_) {} });
    }
    var _portResolvers = [];
    var _hasRestoredOnce = false;
    var _restoringState = false;
    var _connState = { connected: false, port: null, baud: 115200, streaming: false };
    var _panelState = window.__ARC_INITIAL_STATE__ || { inputs: {}, telemetry: {}, customState: {}, scrollY: 0 };
    _panelState.inputs = _panelState.inputs || {};
    _panelState.telemetry = _panelState.telemetry || {};
    _panelState.customState = _panelState.customState || {};

    var _syncTimer = null;
    function _scheduleStateSync() {
        if (_restoringState) return;
        if (_syncTimer) clearTimeout(_syncTimer);
        _syncTimer = setTimeout(function() {
            try {
                if (window.state && typeof window.state === 'object') {
                    var keys = Object.keys(window.state);
                    for (var i = 0; i < keys.length; i++) {
                        var k = keys[i];
                        var v = window.state[k];
                        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                            _panelState.customState[k] = v;
                        }
                    }
                }
                window.parent.postMessage({ type: 'arc-panel-state', state: _panelState }, '*');
            } catch (e) {}
        }, 40);
    }

    function _getElementKey(el, idx) {
        if (el.id) return 'id:' + el.id;
        if (el.name) return 'name:' + el.name;
        return 'idx:' + el.tagName.toLowerCase() + ':' + idx;
    }

    function _captureDomInputs() {
        try {
            var els = document.querySelectorAll('input, select, textarea');
            for (var i = 0; i < els.length; i++) {
                var el = els[i];
                var key = _getElementKey(el, i);
                if (el.type === 'checkbox' || el.type === 'radio') {
                    _panelState.inputs[key] = Boolean(el.checked);
                } else {
                    _panelState.inputs[key] = el.value;
                }
            }
        } catch (e) {}
    }

    function _restorePanelState(snapshot) {
        if (snapshot && typeof snapshot === 'object') {
            _panelState = {
                inputs: Object.assign({}, _panelState.inputs, snapshot.inputs || {}),
                telemetry: Object.assign({}, _panelState.telemetry, snapshot.telemetry || {}),
                customState: Object.assign({}, _panelState.customState, snapshot.customState || {}),
                scrollY: snapshot.scrollY !== undefined ? snapshot.scrollY : _panelState.scrollY
            };
        }
        _restoringState = true;
        try {
            if (window.state && typeof window.state === 'object' && _panelState.customState) {
                Object.assign(window.state, _panelState.customState);
            }
            var els = document.querySelectorAll('input, select, textarea');
            for (var i = 0; i < els.length; i++) {
                var el = els[i];
                var key = _getElementKey(el, i);
                if (Object.prototype.hasOwnProperty.call(_panelState.inputs, key)) {
                    var savedVal = _panelState.inputs[key];
                    if (el.type === 'checkbox' || el.type === 'radio') {
                        el.checked = Boolean(savedVal);
                    } else if (savedVal !== undefined && savedVal !== null) {
                        el.value = String(savedVal);
                    }
                }
            }
            var tKeys = Object.keys(_panelState.telemetry || {});
            for (var j = 0; j < tKeys.length; j++) {
                var tk = tKeys[j];
                var tv = _panelState.telemetry[tk];
                _telemetryCbs.forEach(function(cb) {
                    try { cb(tk, tv, Date.now()); } catch(e) {}
                });
            }
            if (window.state && typeof window.setLedVisual === 'function' && window.state.led !== undefined) {
                try { window.setLedVisual(Boolean(window.state.led)); } catch(e) {}
            }
            if (_panelState.scrollY && _panelState.scrollY > 0) {
                window.scrollTo(0, _panelState.scrollY);
            }
        } catch (e) {} finally {
            _restoringState = false;
        }
    }

    arc.state = _panelState.customState;
    arc.getState = function() { return _panelState; };
    arc.saveState = function(partial) {
        if (partial && typeof partial === 'object') {
            Object.assign(_panelState.customState, partial);
            _scheduleStateSync();
        }
    };
    arc.isConnected = false;
    arc.port = null;
    arc.baud = 115200;
    arc.streaming = false;
    arc.getConnectionState = function() {
        return Object.assign({}, _connState);
    };
    arc.onConnectionChange = function(cb) {
        if (typeof cb === 'function') {
            _connectionCbs.push(cb);
            try { cb(Object.assign({}, _connState)); } catch(e) {}
            return function() {
                var idx = _connectionCbs.indexOf(cb);
                if (idx >= 0) _connectionCbs.splice(idx, 1);
            };
        }
        return function() {};
    };
    arc.requestSync = function() {
        try { window.parent.postMessage({ type: 'usbp-sync-request' }, '*'); } catch(_) {}
    };
    arc.send = function(key, val) {
        if (!_restoringState) {
            _captureDomInputs();
            _scheduleStateSync();
            window.parent.postMessage({ type: 'usbp-cmd', key: key, val: val }, '*');
        }
    };
    arc.onTelemetry = function(cb) {
        if (typeof cb === 'function') {
            _telemetryCbs.push(cb);
            var tKeys = Object.keys(_panelState.telemetry || {});
            if (tKeys.length > 0) {
                var prev = _restoringState;
                _restoringState = true;
                try {
                    for (var i = 0; i < tKeys.length; i++) {
                        cb(tKeys[i], _panelState.telemetry[tKeys[i]], Date.now());
                    }
                } catch(e) {} finally {
                    _restoringState = prev;
                }
            }
            return function() {
                var idx = _telemetryCbs.indexOf(cb);
                if (idx >= 0) _telemetryCbs.splice(idx, 1);
            };
        }
        return function() {};
    };
    window.addEventListener('message', function(e) {
        if (!e.data) return;
        if (e.data.type === 'usbp-telemetry') {
            if (e.data.key) {
                _panelState.telemetry[String(e.data.key)] = e.data.value;
            }
            _telemetryCbs.forEach(function(cb) {
                try { cb(e.data.key, e.data.value, e.data.timestamp, e.data.meta); } catch(err) {}
            });
        } else if (e.data.type === 'arc-connection-state') {
            _connState = {
                connected: Boolean(e.data.connected),
                port: e.data.port || null,
                baud: e.data.baud || 115200,
                streaming: Boolean(e.data.streaming)
            };
            arc.isConnected = _connState.connected;
            arc.port = _connState.port;
            arc.baud = _connState.baud;
            arc.streaming = _connState.streaming;
            _connectionCbs.forEach(function(cb) {
                try { cb(Object.assign({}, _connState)); } catch(err) {}
            });
        } else if (e.data.type === 'ports-list') {
            var resolvers = _portResolvers.splice(0, _portResolvers.length);
            resolvers.forEach(function(fn) {
                try { fn(e.data.ports || []); } catch(_) {}
            });
        } else if (e.data.type === 'arc-theme-update' && e.data.theme) {
            _applyThemeSnapshot(e.data.theme);
        } else if (e.data.type === 'arc-restore-state' && e.data.state) {
            _restorePanelState(e.data.state);
        }
    });
    document.addEventListener('input', function() {
        if (_restoringState) return;
        _captureDomInputs();
        _scheduleStateSync();
    }, true);
    document.addEventListener('change', function() {
        if (_restoringState) return;
        _captureDomInputs();
        _scheduleStateSync();
    }, true);
    function _restoreOnce() {
        if (_hasRestoredOnce) return;
        _hasRestoredOnce = true;
        _restorePanelState();
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', _restoreOnce);
    } else {
        setTimeout(_restoreOnce, 0);
    }
    window.addEventListener('load', _restoreOnce);
    document.addEventListener('pointerdown', function() {
        try {
            window.parent.postMessage({ type: 'arc-window-click' }, '*');
        } catch (_) {}
    }, true);

    arc.log = function(msg) {
        window.parent.postMessage({ type: 'log', message: String(msg) }, '*');
    };
    arc.listPorts = function() {
        return new Promise(function(resolve) {
            var settled = false;
            var timer = setTimeout(function() {
                if (!settled) { settled = true; resolve([]); }
            }, 3000);
            _portResolvers.push(function(ports) {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(ports);
                }
            });
            window.parent.postMessage({ type: 'list-ports' }, '*');
        });
    };
    arc.theme = _themeState;
    arc.onThemeChange = function(cb) {
        if (typeof cb === 'function') {
            _themeCbs.push(cb);
            try { cb(_readThemeFromCss()); } catch (_) {}
            return function() {
                var idx = _themeCbs.indexOf(cb);
                if (idx >= 0) _themeCbs.splice(idx, 1);
            };
        }
        return function() {};
    };
    window.ARC = arc;
    window.arc = arc;
    window.USBP = arc;
    window.usbp = arc;
    try { globalThis.ARC = arc; globalThis.arc = arc; } catch(e) {}

    // ── 3D Canvas & WebGL Context Resilience ──
    window.addEventListener('webglcontextlost', function(e) {
        e.preventDefault();
        try { window.parent.postMessage({ type: 'arc-webgl-context-lost' }, '*'); } catch (_) {}
    }, false);

    window.addEventListener('error', function(e) {
        try {
            window.parent.postMessage({
                type: 'arc-panel-error',
                message: e.message || String(e),
                filename: e.filename,
                lineno: e.lineno
            }, '*');
        } catch (_) {}
    });

    window.addEventListener('message', function(e) {
        if (e.data && e.data.type === 'arc-tab-activated') {
            window.dispatchEvent(new Event('resize'));
            if (typeof window.fitCamera === 'function') {
                try { window.fitCamera(); } catch(_) {}
            }
        }
    });

    // Auto-observe container resize to dynamically fix 0x0 Three.js viewport races
    if (typeof ResizeObserver !== 'undefined') {
        var _ro = new ResizeObserver(function() {
            window.dispatchEvent(new Event('resize'));
            if (typeof window.fitCamera === 'function') {
                try { window.fitCamera(); } catch(_) {}
            }
        });
        if (document.body) {
            _ro.observe(document.body);
        } else {
            document.addEventListener('DOMContentLoaded', function() {
                if (document.body) _ro.observe(document.body);
            });
        }
    }

    // Cleanly release WebGL context on unload to prevent WebView2 context starvation
    window.addEventListener('beforeunload', function() {
        try {
            if (window.renderer && typeof window.renderer.dispose === 'function') {
                window.renderer.dispose();
                if (typeof window.renderer.forceContextLoss === 'function') {
                    window.renderer.forceContextLoss();
                }
            }
        } catch (_) {}
    });

    // Inspector System
    let inspectMode = false;
    let overlay = null;
    let currentEl = null;

    function createOverlay() {
        if (overlay) return;
        overlay = document.createElement('div');
        overlay.id = 'arc-inspector-overlay';
        overlay.style.cssText = 'position:fixed; pointer-events:none; z-index:2147483647; background:rgba(139,92,246,0.2); border:2px solid #8B5CF6; border-radius:4px; transition:transform 0.1s ease, width 0.1s ease, height 0.1s ease; display:none; box-shadow:0 0 15px rgba(139,92,246,0.3);';
        
        const label = document.createElement('div');
        label.id = 'arc-inspector-label';
        label.style.cssText = 'position:absolute; top:-25px; left:0; background:#8B5CF6; color:white; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; font-size:10px; padding:2px 6px; border-radius:4px; white-space:nowrap; font-weight:bold; pointer-events:none;';
        overlay.appendChild(label);
        
        document.body.appendChild(overlay);
    }

    function updateOverlay(el) {
        if (!el || !overlay) return;
        const rect = el.getBoundingClientRect();
        overlay.style.display = 'block';
        overlay.style.width = rect.width + 'px';
        overlay.style.height = rect.height + 'px';
        overlay.style.top = rect.top + 'px';
        overlay.style.left = rect.left + 'px';
        
        const label = document.querySelector('#arc-inspector-label');
        if (label) {
            const idStr = el.id ? '#' + el.id : '';
            const classStr = el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').join('.') : '';
            label.textContent = el.tagName.toLowerCase() + idStr + (classStr.length > 20 ? classStr.slice(0, 20) + '...' : classStr);
        }
    }

    window.addEventListener('message', function(e) {
        if (e.data.type === 'set-inspect-mode') {
            inspectMode = !!e.data.enabled;
            if (inspectMode) {
                createOverlay();
                document.body.style.cursor = 'crosshair';
            } else {
                document.body.style.cursor = 'default';
                currentEl = null;
                if (overlay) overlay.style.display = 'none';
            }
        }
    });

    document.addEventListener('mouseover', function(e) {
        if (!inspectMode || !overlay) return;
        const el = e.target;
        if (el === overlay || el.id === 'arc-inspector-overlay' || el.tagName === 'HTML' || el.tagName === 'BODY') return;
        currentEl = el;
        updateOverlay(el);
    });

    window.addEventListener('scroll', function() {
        if (inspectMode && currentEl) {
            updateOverlay(currentEl);
        }
    }, true);

    document.addEventListener('click', function(e) {
        if (!inspectMode) return;
        e.preventDefault();
        e.stopPropagation();
        
        const el = e.target;
        const selector = el.id ? '#' + el.id : (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''));
        const info = {
            tag: el.tagName.toLowerCase(),
            id: el.id,
            className: el.className,
            text: el.innerText ? el.innerText.slice(0, 50) : '',
            selector: selector
        };
        
        window.parent.postMessage({ type: 'inspect-select', element: info }, '*');
    }, true);

    let scrollTimeout;
    window.addEventListener('scroll', function() {
        document.body.classList.add('is-scrolling');
        clearTimeout(scrollTimeout);
        scrollTimeout = setTimeout(() => {
            document.body.classList.remove('is-scrolling');
        }, 1200);
    }, true);

    window.serial = { write: window.ARC.send };
})();
var ARC = window.ARC;
var arc = window.ARC;
</script>`;

export const EMPTY_CANVAS_HTML = `<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
        min-height: 100vh !important; overflow: hidden;
        background: radial-gradient(circle at 50% 45%, var(--arc-surface-2) 0%, var(--arc-surface-0) 100%);
        font-family: var(--arc-font-sans, 'Inter', system-ui, sans-serif);
        display: flex !important; flex-direction: column !important;
        align-items: center !important; justify-content: center !important;
        color: var(--arc-text-2); text-align: center;
    }
    .grid-overlay {
        position: fixed; inset: 0;
        background-image: radial-gradient(var(--arc-border-dim) 1px, transparent 1px);
        background-size: 28px 28px;
        pointer-events: none;
    }
    .content { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: center; }
    .icon {
        color: var(--arc-primary);
        margin-bottom: 20px;
        opacity: 0.9;
        filter: drop-shadow(var(--arc-glow-shadow));
    }
    .title {
        font-size: 14px; font-weight: 700;
        letter-spacing: 0.18em; text-transform: uppercase;
        color: var(--arc-text-1); margin-bottom: 10px;
    }
    .sub {
        font-size: 12px; line-height: 1.6; max-width: 300px;
        color: var(--arc-text-2); font-weight: 500;
    }
    .init-btn {
        margin-top: 22px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 10px 20px;
        border-radius: var(--arc-radius-control, 8px);
        background: var(--arc-primary);
        border: none;
        color: var(--arc-on-primary);
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.04em;
        cursor: pointer;
        box-shadow: var(--arc-card-shadow);
        transition: background-color 0.16s ease, transform 0.14s ease;
    }
    .init-btn:hover {
        background: var(--arc-primary-hover);
        transform: translateY(-1px);
    }
    .hint-chip {
        margin-top: 20px;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        border-radius: 999px;
        background: var(--arc-surface-2);
        box-shadow: var(--arc-card-shadow);
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.05em;
        color: var(--arc-text-2);
        text-transform: uppercase;
    }
    .status-dot {
        width: 6px; height: 6px; border-radius: 50%;
        background: var(--arc-success);
    }
</style>
<div class="grid-overlay"></div>
<div class="content">
    <div class="icon">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
        </svg>
    </div>
    <div class="title">Control Panel Ready</div>
    <div class="sub">Describe your hardware interface in chat to generate a live USBP panel.</div>
    <button class="init-btn" onclick="window.parent.postMessage({ type: 'designer-init' }, '*')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6"></polyline>
        </svg>
        Initialize Designer
    </button>
    <div class="hint-chip">
        <div class="status-dot"></div>
        USBP Bridge Active
    </div>
</div>`;

export function formatPanelDisplayName(fileName: string): string {
  if (!fileName) return 'Main';
  const base = fileName.split(/[\\/]/).pop() || fileName;
  const clean = base.replace(/\.html?$/i, '');

  if (/^control[-_]?panel$/i.test(clean) || /^panel$/i.test(clean)) {
    return 'Main';
  }

  const withoutSuffix = clean.replace(/[-_]?(control[-_]?panel|panel)$/i, '');
  const words = (withoutSuffix.trim() ? withoutSuffix : clean).replace(/[-_]+/g, ' ').trim();

  return words
    .split(' ')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

export function buildControlPanelSrcdoc(code: any): string {
  const html = resolveControlPanelThemeTokens(code?.html || '');
  const css = resolveControlPanelThemeTokens(code?.css || '');
  const js = resolveControlPanelThemeTokens(code?.js || '');
  const legacyCode = typeof code === 'string' ? resolveControlPanelThemeTokens(code) : '';
  const rawMarkup = String(html || legacyCode || '').trim();
  const isFullDocument = /<!doctype html|<html[s>]/i.test(rawMarkup);
  const themeBootstrap = buildControlPanelThemeBootstrap();

  if (!code || (!html && !css && !js && !legacyCode)) {
    return `<!DOCTYPE html><html data-arc-theme-aware><head><meta charset="UTF-8">${themeBootstrap}${HOST_SCROLL_STYLE}${BRIDGE_SCRIPT}</head><body>${EMPTY_CANVAS_HTML}</body></html>`;
  }

  const tauriPolyfill = `<script>try{var i=window.__TAURI_INTERNALS__=window.__TAURI_INTERNALS__||{};i.plugins=i.plugins||{};i.invoke=i.invoke||function(){return Promise.reject("Sandboxed");};}catch(_){}</script>`;

  if (isFullDocument) {
    const headPayload = `${tauriPolyfill}${themeBootstrap}${HOST_SCROLL_STYLE}${BRIDGE_SCRIPT}`;
    if (/<head[^>]*>/i.test(rawMarkup))
      return rawMarkup.replace(/(<head[^>]*>)/i, `${headPayload}`);
    if (/<body[^>]*>/i.test(rawMarkup))
      return rawMarkup.replace(/(<body[^>]*>)/i, `<head>${headPayload}</head>`);
    return `${headPayload}${rawMarkup}`;
  }

  return `<!DOCTYPE html><html lang="en" data-arc-theme-aware><head>
    ${tauriPolyfill}
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    ${themeBootstrap}
    <style>
        :root {
            --primary: var(--arc-primary);
            --secondary: var(--arc-secondary);
            --tertiary: var(--arc-tertiary);
            --bg: var(--arc-surface-0);
            --panel: var(--arc-surface-1);
            --card: var(--arc-surface-2);
            --border: var(--arc-border);
            --success: var(--arc-success);
            --warning: var(--arc-warning);
            --danger: var(--arc-danger);
        }
        * { box-sizing: border-box; }
        html { height: 100%; overflow: hidden; }
        body { margin:0; padding:0; background:var(--arc-surface-0); color:var(--arc-text-1);
            font-family:var(--arc-font-sans);
            overflow-x:hidden; overflow-y:auto; height:100%;
        }
        #ui-root { width:100%; margin:0; position:relative; z-index:1;
            animation: fadeIn 0.25s cubic-bezier(0.19,1,0.22,1);
        }
        @keyframes fadeIn { from{opacity:0;transform:translateY(6px)} to{opacity:1;transform:none} }
        .glass { background:var(--arc-surface-2); border-radius:var(--arc-radius-card); box-shadow:var(--arc-card-shadow); }
        input,button,select { font-family:inherit; border-radius:var(--arc-radius-control);
            border:none; background:var(--arc-surface-3);
            color:var(--arc-text-1); padding:8px 12px; transition:all 0.18s ease; }
        button { cursor:pointer; background:var(--arc-primary); color:var(--arc-on-primary); border:none; font-weight:600; }
        button:hover { background:var(--arc-primary-hover); transform:translateY(-1px); }
        ::-webkit-scrollbar { width:5px; } ::-webkit-scrollbar-track { background:transparent; }
        ::-webkit-scrollbar-thumb { background:transparent; border-radius:10px; }
        body.is-scrolling::-webkit-scrollbar-thumb { background:var(--arc-scrollbar); }
        ${css}
    </style>
    ${BRIDGE_SCRIPT}
</head><body>
    <div id="ui-root">${html || legacyCode}</div>
    <script>try{${js}}catch(e){console.error('[UI-BOOT-ERROR]',e);}</script>
</body></html>`;
}
