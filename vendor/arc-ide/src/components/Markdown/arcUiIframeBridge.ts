import {
  HOST_TOKENS,
  readActiveControlPanelThemeSnapshot,
  resolveControlPanelThemeTokens,
} from '../Editor/controlPanelTheme';

/**
 * arcUiIframeBridge.ts — Sandboxed <arc-ui> HTML Document Builder & `window.ARC` Bridge
 *
 * Injects:
 *   - Sandboxed Tauri shims & benign warning filters
 *   - `window.ARC` bridge:
 *       Chat messaging: `respond`, `sendToChat`, `select`, `submit`, `send`, `onTelemetry`
 *       UI Navigation & Automation: `uiAction`, `ui`, `navigate`, `exec`, `locate`,
 *       `openFile`, `openCommandPanel` + `[data-arc-nav]` / `[data-arc-action]` delegated clicks
 *   - Auto-height reporting, uncaught error containment, Three.js OrbitControls enhancer
 */

const ICON_MAP: Record<string, string> = {
  cpu: 'memory', mcu: 'memory', chip: 'memory', pin: 'settings_input_component', wire: 'cable',
  circuit: 'account_tree', schematic: 'schema', board: 'developer_board', check: 'check_circle',
  warning: 'warning', error: 'cancel', bolt: 'bolt', sensor: 'sensors', timer: 'timer',
  chart: 'bar_chart', table: 'table_chart', bug: 'bug_report', code: 'code', terminal: 'terminal',
};

const THEME_VAR_KEYS = [
  "--bg-app", "--bg-panel", "--bg-card", "--bg-card-hover",
  "--bg-elevated", "--bg-elevated-hover", "--bg-input",
  "--text-main", "--text-secondary", "--text-tertiary",
  "--primary", "--primary-hover", "--primary-bright", "--border-dim"
];

export function readHostThemeVars(): Record<string, string> {
  const snap = readActiveControlPanelThemeSnapshot();
  const vars: Record<string, string> = {
    '--arc-radius-card': '12px',
    '--arc-radius-control': '8px',
    ...snap.tokens,
  };
  for (const [panelToken, hostToken] of Object.entries(HOST_TOKENS)) {
    const val = snap.tokens[panelToken];
    if (val && !vars[hostToken]) {
      vars[hostToken] = val;
    }
  }
  return vars;
}

function normalizeThemeColorsInHtml(html: string): string {
  // Replace hardcoded dark-navy surface hex literals in style attributes / <style> blocks with CSS variables
  // while keeping JS 0x... numbers untouched.
  return html
    .replace(/#(?:08090c|090b0e|0a0d14|0b0e14|0d0f17|0f131a|0f172a)\b/gi, "var(--bg-panel)")
    .replace(/#(?:11151c|12151d|12161f|121621|141821|151922|161b24|181d26|1a202c)\b/gi, "var(--bg-card)")
    .replace(/#(?:1c222e|1e2430|1e293b|222834|252c3a|262e3d|2a3241|334155)\b/gi, "var(--bg-elevated)");
}

const POLY_HEAD = `<style>html,body{background-color:var(--bg-card)!important;color:var(--text-main);}canvas{background-color:var(--bg-panel)!important;}</style><script>try{window.__TAURI__=window.__TAURI__||{plugins:{},core:{invoke:function(){return Promise.reject("Sandboxed");}}};var ti=window.__TAURI_INTERNALS__=window.__TAURI_INTERNALS__||{plugins:{}};ti.plugins=ti.plugins||{};ti.invoke=ti.invoke||function(){return Promise.reject("Sandboxed");};}catch(_){}window.addEventListener('error',function(e){var msg=(e&&e.message)?String(e.message):(e&&e.error?String(e.error.message):String(e));var l=(msg||'').toLowerCase();if(l.indexOf('resizeobserver')!==-1||l.indexOf('undelivered')!==-1||l.indexOf('plugins')!==-1||l.indexOf('__tauri_internals__')!==-1||l.indexOf('mcp-bridge')!==-1){if(e.stopImmediatePropagation)e.stopImmediatePropagation();if(e.preventDefault)e.preventDefault();return true;}},true);(function(){var w=console.warn;console.warn=function(){if(arguments[0]&&typeof arguments[0]==='string'&&(arguments[0].indexOf('cdn.tailwindcss.com')!==-1||arguments[0].indexOf('ResizeObserver')!==-1))return;w.apply(console,arguments);};})();</script>`;

export const ARC_IFRAME_BRIDGE_SCRIPT = `
<script>
(function() {
    var _origRaf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
    var _origCaf = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;
    if (!_origRaf || !_origCaf) return;
    var _hostVisible = true;
    var _nextId = 1;
    var _pausedQueue = [];
    var _activeHandles = Object.create(null);
    function _isVisible() {
        return _hostVisible && !document.hidden && window.innerWidth > 2 && window.innerHeight > 2;
    }
    function _flushPaused() {
        if (!_isVisible() || _pausedQueue.length === 0) return;
        var batch = _pausedQueue.splice(0, _pausedQueue.length);
        for (var i = 0; i < batch.length; i++) {
            var item = batch[i];
            if (!item.cancelled) {
                (function(it) {
                    _activeHandles[it.id] = _origRaf(function(ts) {
                        delete _activeHandles[it.id];
                        if (!it.cancelled) it.cb(ts);
                    });
                })(item);
            }
        }
    }
    window.requestAnimationFrame = function(cb) {
        if (typeof cb !== 'function') return 0;
        var id = _nextId++;
        if (_isVisible()) {
            _activeHandles[id] = _origRaf(function(ts) {
                delete _activeHandles[id];
                cb(ts);
            });
        } else {
            _pausedQueue.push({ id: id, cb: cb, cancelled: false });
        }
        return id;
    };
    window.cancelAnimationFrame = function(id) {
        if (_activeHandles[id] !== undefined) {
            _origCaf(_activeHandles[id]);
            delete _activeHandles[id];
            return;
        }
        for (var i = 0; i < _pausedQueue.length; i++) {
            if (_pausedQueue[i].id === id) {
                _pausedQueue[i].cancelled = true;
                break;
            }
        }
    };
    window.addEventListener('message', function(e) {
        if (e && e.data && e.data.type === 'arc-host-visibility') {
            _hostVisible = Boolean(e.data.visible);
            if (_hostVisible) _flushPaused();
        }
    });
    document.addEventListener('visibilitychange', _flushPaused);
    window.addEventListener('resize', _flushPaused);
})();
  (function() {
    window.ARC = window.ARC || {};
    var _arcThemeCbs = [];
    var _ARC_THEME_ALIAS = {
      'surface-0':'--arc-surface-0','surface0':'--arc-surface-0','bg':'--arc-surface-0','canvas':'--arc-surface-0',
      'surface-1':'--arc-surface-1','surface1':'--arc-surface-1','panel':'--arc-surface-1',
      'surface-2':'--arc-surface-2','surface2':'--arc-surface-2','card':'--arc-surface-2',
      'surface-3':'--arc-surface-3','surface3':'--arc-surface-3','control':'--arc-surface-3','elevated':'--arc-surface-3',
      'input':'--arc-input','primary':'--arc-primary','primary-1':'--arc-primary','accent':'--arc-primary',
      'primary-hover':'--arc-primary-hover','primary-soft':'--arc-primary-soft','on-primary':'--arc-on-primary',
      'secondary':'--arc-secondary','primary-2':'--arc-secondary','secondary-hover':'--arc-secondary-hover','secondary-soft':'--arc-secondary-soft','on-secondary':'--arc-on-secondary',
      'tertiary':'--arc-tertiary','third':'--arc-tertiary','primary-3':'--arc-tertiary','tertiary-hover':'--arc-tertiary-hover','tertiary-soft':'--arc-tertiary-soft','on-tertiary':'--arc-on-tertiary',
      'text':'--arc-text-1','text-1':'--arc-text-1','text-2':'--arc-text-2','text-3':'--arc-text-3','link':'--arc-link',
      'success':'--arc-success','success-soft':'--arc-success-soft','warning':'--arc-warning','warning-soft':'--arc-warning-soft',
      'danger':'--arc-danger','error':'--arc-danger','danger-soft':'--arc-danger-soft','info':'--arc-info',
      'border':'--arc-border','shadow-card':'--arc-card-shadow'
    };
    function _readArcUiTheme() {
      var cs = null;
      try { cs = window.getComputedStyle(document.documentElement); } catch (_) {}
      function g(k) { return cs ? cs.getPropertyValue(k).trim() : ''; }
      var mode = document.documentElement.classList.contains('light') || document.documentElement.dataset.arcTheme === 'light' ? 'light' : 'dark';
      var colors = {
        surface0: g('--arc-surface-0') || g('--bg-app'), surface1: g('--arc-surface-1') || g('--bg-panel'),
        surface2: g('--arc-surface-2') || g('--bg-card'), surface3: g('--arc-surface-3') || g('--bg-elevated'),
        bg: g('--arc-bg') || g('--bg-app'), panel: g('--arc-panel') || g('--bg-panel'), card: g('--arc-card') || g('--bg-card'),
        control: g('--arc-control') || g('--bg-elevated'), input: g('--arc-input') || g('--bg-input'),
        primary: g('--arc-primary') || g('--primary'), primaryHover: g('--arc-primary-hover'), primarySoft: g('--arc-primary-soft'), onPrimary: g('--arc-on-primary'),
        secondary: g('--arc-secondary') || g('--secondary'), secondaryHover: g('--arc-secondary-hover'), secondarySoft: g('--arc-secondary-soft'), onSecondary: g('--arc-on-secondary'),
        tertiary: g('--arc-tertiary') || g('--tertiary'), tertiaryHover: g('--arc-tertiary-hover'), tertiarySoft: g('--arc-tertiary-soft'), onTertiary: g('--arc-on-tertiary'),
        text1: g('--arc-text-1') || g('--text-main'), text2: g('--arc-text-2') || g('--text-secondary'), text3: g('--arc-text-3') || g('--text-muted'),
        success: g('--arc-success'), warning: g('--arc-warning'), danger: g('--arc-danger'), info: g('--arc-info'),
        border: g('--arc-border'), shadowCard: g('--arc-card-shadow')
      };
      return Object.assign({ mode: mode, colors: colors }, colors, {
        get: function(name) {
          if (!name) return '';
          var raw = String(name).trim();
          if (raw.indexOf('--') === 0) return g(raw);
          var norm = raw.toLowerCase().replace(/^arc[._-]/, '').replace(/[._\s]+/g, '-');
          return g(_ARC_THEME_ALIAS[norm] || ('--arc-' + norm));
        }
      });
    }
    window.ARC.theme = _readArcUiTheme();
    window.ARC.onThemeChange = function(cb) {
      if (typeof cb === 'function') {
        _arcThemeCbs.push(cb);
        try { cb(_readArcUiTheme()); } catch (_) {}
        return function() { var i = _arcThemeCbs.indexOf(cb); if (i >= 0) _arcThemeCbs.splice(i, 1); };
      }
      return function() {};
    };
    window.addEventListener('message', function(e) {
      if (!e || !e.data || e.data.type !== 'arc-theme-sync') return;
      var root = document.documentElement;
      if (e.data.mode) {
        root.classList.remove('dark', 'light');
        root.classList.add(e.data.mode);
        root.dataset.arcTheme = e.data.mode;
        root.style.colorScheme = e.data.mode;
      }
      var incoming = e.data.vars || e.data.tokens || {};
      Object.keys(incoming).forEach(function(k) {
        if (k.indexOf('--') === 0 && incoming[k]) root.style.setProperty(k, incoming[k]);
      });
      window.ARC.theme = _readArcUiTheme();
      _arcThemeCbs.forEach(function(cb) { try { cb(window.ARC.theme); } catch (_) {} });
    });
    function postNav(payload) {
      window.parent.postMessage({ type: 'arc-ui-nav', payload: payload }, '*');
    }
    function normalizeNav(targetOrObj, extra) {
      var base = (typeof targetOrObj === 'string')
        ? { target: targetOrObj }
        : (targetOrObj && typeof targetOrObj === 'object' ? Object.assign({}, targetOrObj) : {});
      if (extra && typeof extra === 'object') Object.assign(base, extra);
      return base;
    }

    window.ARC.respond = function(text, autoSend) {
      window.parent.postMessage({
        type: 'arc-interactive-response',
        text: typeof text === 'object' ? JSON.stringify(text) : String(text),
        autoSend: Boolean(autoSend)
      }, '*');
    };
    window.ARC.sendToChat = window.ARC.respond;
    window.ARC.select = function(text) { window.ARC.respond(text, false); };
    window.ARC.submit = function(text) { window.ARC.respond(text, true); };
    window.ARC.send = function(key, val) { window.ARC.respond('#' + key + ':' + val); };
    window.ARC.onTelemetry = function(cb) {
      window.addEventListener('message', function(e) {
        if (e.data && e.data.type === 'telemetry') cb(e.data.key, e.data.val);
      });
    };

    // UI Navigation, Command Panel, File Jump, Control Highlight & Direct Tool Execution
    window.ARC.ui_action = function(params, extra) {
      var p = normalizeNav(params, extra);
      if (p.highlight === undefined) p.highlight = true;
      postNav(p);
    };
    window.ARC.uiAction = window.ARC.ui_action;
    window.ARC.ui = window.ARC.ui_action;
    window.ARC.navigate = window.ARC.ui_action;
    window.ARC.locate = function(params, extra) {
      var p = normalizeNav(params, extra);
      p.action = 'locate';
      p.highlight = true;
      postNav(p);
    };
    window.ARC.exec = function(params, extra) {
      var p = normalizeNav(params, extra);
      p.execute = true;
      postNav(p);
    };
    window.ARC.open_file = function(pathOrObj, opts) {
      var p = (typeof pathOrObj === 'string')
        ? Object.assign({ open_file: pathOrObj }, opts || {})
        : normalizeNav(pathOrObj, opts);
      postNav(p);
    };
    window.ARC.openFile = window.ARC.open_file;
    window.ARC.open_command_panel = function(opts) {
      var p = normalizeNav(opts || {}, {});
      if (!p.target && !p.tileId && !p.open_file) p.target = 'code';
      postNav(p);
    };
    window.ARC.openCommandPanel = window.ARC.open_command_panel;
    window.ARC.search_ui = function(params) {
      window.parent.postMessage({ type: 'arc-ui-tool', tool: 'search_ui', args: params || {} }, '*');
    };
    window.ARC.snip_ui = function(params) {
      window.parent.postMessage({ type: 'arc-ui-tool', tool: 'snip_ui', args: params || {} }, '*');
    };
    window.ARC.call = function(toolName, args) {
      if (toolName === 'ui_action' || toolName === 'uiAction') {
        window.ARC.ui_action(args || {});
        return;
      }
      window.parent.postMessage({ type: 'arc-ui-tool', tool: String(toolName || ''), args: args || {} }, '*');
    };

    // Delegated declarative HTML attributes: <button data-arc-nav='{"tileId":"circuit","open_file":"...","label":"Run DRC"}'>
    document.addEventListener('click', function(e) {
      var target = e.target;
      while (target && target !== document.body && target.getAttribute) {
        var raw = target.getAttribute('data-arc-nav') || target.getAttribute('data-arc-action');
        if (raw) {
          e.preventDefault();
          try {
            postNav(JSON.parse(raw));
          } catch (_) {
            postNav(raw);
          }
          return;
        }
        target = target.parentElement;
      }
    });

    var lastReportedH = 0;
    var resizeTimer = null;
    function reportHeight() {
      if (document.documentElement.classList.contains('fullscreen')) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function() {
        try {
          var body = document.body;
          if (!body) return;
          var children = body.children;
          var maxBottom = 0;
          for (var i = 0; i < children.length; i++) {
            var el = children[i];
            if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
            var r = el.getBoundingClientRect();
            if (r.bottom > maxBottom) maxBottom = r.bottom;
          }
          if (maxBottom === 0) maxBottom = Math.max(body.scrollHeight, body.offsetHeight, 0);
          var h = Math.ceil(maxBottom + 8);
          if (h > 0 && Math.abs(h - lastReportedH) >= 4) {
            lastReportedH = h;
            window.parent.postMessage({ type: 'arc-ui-resize', height: h }, '*');
          }
        } catch (_) {}
      }, 40);
    }
    window.addEventListener('load', function() {
      reportHeight();
      setTimeout(reportHeight, 120);
      setTimeout(reportHeight, 350);
      setTimeout(reportHeight, 800);
    });
    window.addEventListener('resize', reportHeight);
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      try { new ResizeObserver(reportHeight).observe(document.body); } catch (_) {}
    }
    if (typeof MutationObserver !== 'undefined' && document.body) {
      try { new MutationObserver(reportHeight).observe(document.body, { childList: true, subtree: true, attributes: true }); } catch (_) {}
    }

    window.addEventListener('error', function(e) {
      try {
        var msg = (e && e.message) ? e.message : (e && e.error ? e.error.message : String(e));
        var lower = (msg || '').toLowerCase();
        if (lower.indexOf('resizeobserver') !== -1 || lower.indexOf('plugins') !== -1 || lower.indexOf('__tauri_internals__') !== -1 || lower.indexOf('mcp-bridge') !== -1 || lower.indexOf('script error') !== -1) {
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          if (e.preventDefault) e.preventDefault();
          return;
        }
        var lineInfo = e.lineno ? ' (line ' + e.lineno + (e.colno ? ':' + e.colno : '') + ')' : '';
        window.parent.postMessage({ type: 'arc-ui-error', error: msg + lineInfo, lineno: e.lineno, colno: e.colno, source: 'runtime' }, '*');
      } catch (_) {}
    });

    window.addEventListener('unhandledrejection', function(e) {
      try {
        var reason = e.reason ? (e.reason.message || String(e.reason)) : 'Unhandled Promise Rejection';
        var lower = String(reason).toLowerCase();
        if (lower.indexOf('sandboxed') !== -1 || lower.indexOf('resizeobserver') !== -1 || lower.indexOf('plugins') !== -1) {
          if (e.preventDefault) e.preventDefault();
          return;
        }
        window.parent.postMessage({ type: 'arc-ui-error', error: reason, source: 'promise' }, '*');
      } catch (_) {}
    });

    window.addEventListener('message', function(e) {
      if (e && e.data && e.data.type === 'arc-theme-sync' && e.data.vars) {
        var v = e.data.vars;
        for (var k in v) {
          if (Object.prototype.hasOwnProperty.call(v, k)) {
            document.documentElement.style.setProperty(k, v[k]);
          }
        }
      }
    });
    window.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') {
        window.parent.postMessage({ type: 'arc-ui-escape' }, '*');
      }
    });
  })();
</script>`;

function buildThreeEnhancer(cleanContent: string, fullscreen: boolean): { extraHeader: string; enhancer: string } {
  const alreadyHasThree = /src=["'][^"']*three(?:\.min)?\.js/i.test(cleanContent);
  const alreadyHasControls = /src=["'][^"']*OrbitControls/i.test(cleanContent);
  const mentionsThree =
    /\bTHREE\b/i.test(cleanContent) || /\bthree(?:\.min)?\.js\b/i.test(cleanContent) ||
    /THREE\./i.test(cleanContent) || /new\s+THREE\b/i.test(cleanContent) ||
    /WebGLRenderer/i.test(cleanContent) || /scene\.add\b/i.test(cleanContent);
  const mentionsSpline = /spline-viewer/i.test(cleanContent);

  const threeScript = (!alreadyHasThree && mentionsThree) ? '<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>' : '';
  const controlsScript = (!alreadyHasControls && mentionsThree) ? '<script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js"></script>' : '';
  const splineScript = mentionsSpline ? '<script type="module" src="https://unpkg.com/@splinetool/viewer@1.9.5/build/spline-viewer.js"></script>' : '';

  const enhancer = mentionsThree ? `
<script>
  (function() {
    var isFS = ${fullscreen ? 'true' : 'false'};

    window.addEventListener('message', function(e) {
      if (e && e.data && e.data.type === 'arc-ui-set-fullscreen') {
        isFS = Boolean(e.data.isFullscreen);
        if (isFS) {
          document.documentElement.classList.add('fullscreen');
        } else {
          document.documentElement.classList.remove('fullscreen');
        }
        if (window.__arcControlsList && Array.isArray(window.__arcControlsList)) {
          window.__arcControlsList.forEach(function(c) {
            try {
              if (c) {
                c.enableZoom = isFS;
                c.enablePan = isFS;
              }
            } catch (_) {}
          });
        }
        window.dispatchEvent(new Event('resize'));
      }
    });

    // 1. Strict Wheel Event Guard: Block Ctrl+Wheel / Pinch from zooming the host application
    window.addEventListener('wheel', function(e) {
      if (e.ctrlKey || e.metaKey) {
        if (e.preventDefault) e.preventDefault();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        return;
      }

      // In normal chat mode, wheel zoom is strictly disabled.
      // Forward normal vertical wheel scrolling to parent chat container so user never gets stuck.
      if (!isFS) {
        try {
          window.parent.postMessage({
            type: 'arc-ui-scroll',
            deltaY: e.deltaY,
            deltaX: e.deltaX
          }, '*');
        } catch (_) {}
      }
    }, { passive: false });

    // 2. Auto-fit 3D scene to screen so models appear clean, large, and centered with small padding
    function fitCameraToScene(camera, scene, controls, offset) {
      if (!camera || !scene || !window.THREE) return;
      var THREE = window.THREE;
      offset = offset || 1.15; // Clean, big with small offset in all directions
      var box = new THREE.Box3();
      box.setFromObject(scene);
      if (box.isEmpty()) return;

      var center = box.getCenter(new THREE.Vector3());
      var size = box.getSize(new THREE.Vector3());
      var maxDim = Math.max(size.x, size.y, size.z);
      if (maxDim <= 0.001) return;

      if (camera.isPerspectiveCamera) {
        var fov = (camera.fov || 50) * (Math.PI / 180);
        var distance = Math.abs(maxDim / (2 * Math.tan(fov / 2))) * offset;

        camera.position.set(center.x + distance * 0.85, center.y + distance * 0.65, center.z + distance * 1.05);
        camera.near = Math.max(distance / 100, 0.1);
        camera.far = Math.max(distance * 100, 2000);
        camera.updateProjectionMatrix();
        camera.lookAt(center);
      } else if (camera.isOrthographicCamera) {
        camera.zoom = 1.0 / offset;
        camera.updateProjectionMatrix();
        camera.lookAt(center);
      }

      if (controls) {
        controls.target.copy(center);
        if (controls.update) controls.update();
      }
    }

    function setupOrbitAndResize() {
      if (!window.THREE || !window.THREE.WebGLRenderer) return;
      var THREE = window.THREE;
      if (THREE.OrbitControls && !THREE.OrbitControls.__arc_hooked) {
        var origOC = THREE.OrbitControls;
        THREE.OrbitControls = function(object, domElement) {
          if (domElement) domElement.__arc_has_controls = true;
          var inst = new origOC(object, domElement);
          inst.enableRotate = true;
          inst.enableDamping = true;
          inst.dampingFactor = 0.08;
          inst.zoomSpeed = 1.2;
          inst.rotateSpeed = 1.0;
          try {
            Object.defineProperty(inst, 'enableZoom', {
              get: function() { return isFS; },
              set: function(_) {},
              configurable: true
            });
            Object.defineProperty(inst, 'enablePan', {
              get: function() { return isFS; },
              set: function(_) {},
              configurable: true
            });
          } catch (_) {}
          window.__arcControlsList = window.__arcControlsList || [];
          window.__arcControlsList.push(inst);
          return inst;
        };
        THREE.OrbitControls.prototype = origOC.prototype;
        THREE.OrbitControls.__arc_hooked = true;
      }
      var origRender = THREE.WebGLRenderer.prototype.render;
      THREE.WebGLRenderer.prototype.render = function(scene, camera) {
        var renderer = this;
        if (!renderer.__arc_cleared) {
          renderer.__arc_cleared = true;
          try { renderer.setClearColor(0x090b0e, 1); } catch(_) {}
        }
        if (!renderer.__arc_orbit_attached && camera && renderer.domElement) {
          renderer.__arc_orbit_attached = true;
          var canvas = renderer.domElement;
          canvas.__arc_renderer = renderer; canvas.__arc_camera = camera; canvas.__arc_scene = scene;
          if (THREE.OrbitControls && !canvas.__arc_has_controls) {
            try {
              var controls = new THREE.OrbitControls(camera, canvas);
              controls.enableDamping = true; controls.dampingFactor = 0.08;
              controls.enableRotate = true;
              try {
                Object.defineProperty(controls, 'enableZoom', {
                  get: function() { return isFS; },
                  set: function(_) {},
                  configurable: true
                });
                Object.defineProperty(controls, 'enablePan', {
                  get: function() { return isFS; },
                  set: function(_) {},
                  configurable: true
                });
              } catch (_) {}
              window.__arcControlsList = window.__arcControlsList || [];
              window.__arcControlsList.push(controls);
              canvas.__arc_has_controls = true; renderer.__arc_controls = controls;
              canvas.style.cursor = 'grab';
              canvas.addEventListener('mousedown', function() { canvas.style.cursor = 'grabbing'; });
              window.addEventListener('mouseup', function() { canvas.style.cursor = 'grab'; });
              controls.addEventListener('change', function() { try { origRender.call(renderer, scene, camera); } catch(_) {} });
            } catch(e) {}
          }

          // Dedicated canvas wheel interceptor
          canvas.addEventListener('wheel', function(e) {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (!isFS) {
              e.preventDefault();
              try {
                window.parent.postMessage({
                  type: 'arc-ui-scroll',
                  deltaY: e.deltaY,
                  deltaX: e.deltaX
                }, '*');
              } catch (_) {}
            }
          }, { passive: false });

          if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
            new ResizeObserver(function(entries) {
              for (var i = 0; i < entries.length; i++) {
                var r = entries[i].contentRect;
                if (r.width > 20 && r.height > 20) {
                  renderer.setSize(r.width, r.height, false);
                  if (camera.isPerspectiveCamera) { camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); }
                  if (!isFS) {
                    fitCameraToScene(camera, scene, renderer.__arc_controls, 1.15);
                  }
                  try { origRender.call(renderer, scene, camera); } catch(_) {}
                }
              }
            }).observe(canvas.parentElement);
          }
        }

        // Auto-fit 3D scene on initial render once objects exist
        if (scene && camera && !renderer.__arc_auto_fitted) {
          var box = new THREE.Box3().setFromObject(scene);
          if (!box.isEmpty()) {
            renderer.__arc_fit_frames = (renderer.__arc_fit_frames || 0) + 1;
            if (renderer.__arc_fit_frames >= 2) {
              renderer.__arc_auto_fitted = true;
              fitCameraToScene(camera, scene, renderer.__arc_controls, 1.15);
            }
          }
        }

        if (renderer.__arc_controls && renderer.__arc_controls.update) {
          try { renderer.__arc_controls.update(); } catch(_) {}
        }
        return origRender.apply(this, arguments);
      };
    }
    if (window.THREE) setupOrbitAndResize();
    else {
      var pollTimer = setInterval(function() { if (window.THREE) { clearInterval(pollTimer); setupOrbitAndResize(); } }, 25);
      setTimeout(function() { clearInterval(pollTimer); }, 6000);
    }
  })();
</script>` : '';

  return { extraHeader: `${threeScript}${controlsScript}${splineScript}`, enhancer };
}

function resolveIcons(html: string): string {
  return html
    .replace(/<\s*icon\s+name=["']([a-zA-Z0-9_\-]+)["']\s*(?:\/>|>\s*<\/\s*icon\s*>)/gi, (_, n) => {
      const key = String(n).toLowerCase().replace(/[-\s]+/g, '_');
      return `<span class="material-symbols-outlined">${ICON_MAP[key] || key}</span>`;
    })
    .replace(/<\s*icon\s*>\s*([a-zA-Z0-9_\-]+)\s*<\/\s*icon\s*>/gi, (_, n) => {
      const key = String(n).toLowerCase().replace(/[-\s]+/g, '_');
      return `<span class="material-symbols-outlined">${ICON_MAP[key] || key}</span>`;
    });
}

function buildCustomStyle(_fullscreen?: boolean): string {
  const snapMode = readActiveControlPanelThemeSnapshot().mode;
  const vars = readHostThemeVars();
  const rootVarDecl = Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join(" ");
  return `<style id="arc-ui-styles">
  :root { color-scheme: ${snapMode}; ${rootVarDecl} }
  html { font-size: 13px; }
  script, style, noscript, template { display: none !important; }
  /* 1. Global Box Sizing & Complete Scrollbar Elimination */
  *, html, body {
    box-sizing: border-box !important;
    scrollbar-width: none !important;
    -ms-overflow-style: none !important;
  }
  *::-webkit-scrollbar, html::-webkit-scrollbar, body::-webkit-scrollbar {
    display: none !important;
    width: 0 !important;
    height: 0 !important;
    background: transparent !important;
  }
  /* 2. Compact Chat Embedded View */
  html, body {
    margin: 0;
    padding: 8px;
    width: 100% !important;
    max-width: 100% !important;
    height: auto;
    box-sizing: border-box;
    background-color: var(--bg-card) !important;
    color: var(--text-main);
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow-x: hidden !important;
    overflow-y: hidden !important;
  }
  body > :not(script):not(style):not(noscript):not(template) {
    width: 100% !important;
    max-width: 100% !important;
    box-sizing: border-box;
    overflow-x: hidden !important;
  }
  canvas {
    display: block;
    width: 100% !important;
    max-width: 100% !important;
    box-sizing: border-box;
    background-color: var(--bg-panel) !important;
    border-radius: 10px;
  }
  /* Theme-sync overrides for common Tailwind dark-navy utility classes inside <arc-ui> */
  .bg-slate-950, .bg-zinc-950, .bg-gray-950, .bg-neutral-950 { background-color: var(--bg-panel) !important; }
  .bg-slate-900, .bg-zinc-900, .bg-gray-900, .bg-neutral-900 { background-color: var(--bg-card) !important; }
  .bg-slate-800, .bg-zinc-800, .bg-gray-800, .bg-neutral-800 { background-color: var(--bg-elevated) !important; }
  .bg-slate-700, .bg-zinc-700, .bg-gray-700, .bg-neutral-700 { background-color: var(--bg-elevated-hover) !important; }
  [id*="canvas"], [id*="three"], [id*="3d"], [id*="viewport"], [id*="webgl"] {
    min-height: 240px;
    width: 100% !important;
    max-width: 100% !important;
    overflow: hidden !important;
  }
  /* 3. Fullscreen Fluid View (toggled dynamically via .fullscreen class) */
  html.fullscreen, html.fullscreen body {
    width: 100% !important;
    max-width: 100% !important;
    min-height: 100vh !important;
    height: 100% !important;
    margin: 0 !important;
    padding: 16px !important;
    box-sizing: border-box !important;
    display: flex !important;
    flex-direction: column !important;
    overflow-x: hidden !important;
    overflow-y: auto !important;
    background-color: var(--bg-app) !important;
  }
  html.fullscreen body > :not(script):not(style):not(noscript):not(template) {
    flex: 1 1 auto;
    width: 100% !important;
    max-width: 100% !important;
    min-height: 0;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    overflow-x: hidden !important;
  }
  html.fullscreen .max-w-xs, html.fullscreen .max-w-sm, html.fullscreen .max-w-md, html.fullscreen .max-w-lg, html.fullscreen .max-w-xl, html.fullscreen .max-w-2xl, html.fullscreen .max-w-3xl, html.fullscreen .max-w-4xl, html.fullscreen .max-w-5xl, html.fullscreen .max-w-6xl, html.fullscreen .max-w-7xl, html.fullscreen .max-w-prose {
    max-width: 100% !important;
  }
  html.fullscreen canvas {
    display: block !important;
    width: 100% !important;
    max-width: 100% !important;
    box-sizing: border-box !important;
    background-color: var(--bg-panel) !important;
  }
  html.fullscreen [id*="canvas"], html.fullscreen [id*="three"], html.fullscreen [id*="3d"], html.fullscreen [id*="viewport"], html.fullscreen [id*="webgl"], html.fullscreen .canvas-container, html.fullscreen .viewport {
    flex: 1 1 auto;
    width: 100% !important;
    max-width: 100% !important;
    min-height: 320px;
    position: relative;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    overflow: hidden !important;
  }
  html.fullscreen .slider-container, html.fullscreen .controls-panel, html.fullscreen .bottom-panel, html.fullscreen [class*="control"], html.fullscreen [class*="toolbar"], html.fullscreen form, html.fullscreen input, html.fullscreen button {
    flex-shrink: 0;
    max-width: 100% !important;
  }
  .material-symbols-outlined { font-family: "Material Symbols Outlined"; font-weight: normal; font-style: normal; font-size: 15px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; vertical-align: middle; color: var(--text-main); font-variation-settings: "FILL" 0, "wght" 300, "GRAD" 0, "opsz" 20; user-select: none; }
  :where(button) { cursor: pointer; font-family: inherit; font-size: 0.92rem; line-height: 1.25; padding: 0.45rem 0.85rem; border-radius: 8px; border: 0; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem; }
  :where([class*="flex"], div):not([class*="gap-"]):not([class*="space-"]):has(> button + button) { gap: 0.5rem; row-gap: 0.5rem; flex-wrap: wrap; }
  button { cursor: pointer; font-family: inherit; }
  input, select, textarea { font-family: inherit; color: inherit; }
</style>`;
}

export function buildArcUiSrcDoc(cleanContent: string, _fullscreen: boolean = false): string {
  if (!cleanContent) return '';
  const { extraHeader, enhancer } = buildThreeEnhancer(cleanContent, false);
  const resolvedHtml = resolveControlPanelThemeTokens(normalizeThemeColorsInHtml(resolveIcons(cleanContent)));
  const customStyle = buildCustomStyle(false);

  if (resolvedHtml.toLowerCase().includes('<!doctype html') || resolvedHtml.toLowerCase().includes('<html')) {
    if (/<head[^>]*>/i.test(resolvedHtml)) {
      return resolvedHtml.replace(
        /(<head[^>]*>)/i,
        (match) => `${match}${POLY_HEAD}${extraHeader}${ARC_IFRAME_BRIDGE_SCRIPT}${enhancer}${customStyle}`
      );
    }
    return `${POLY_HEAD}${extraHeader}${ARC_IFRAME_BRIDGE_SCRIPT}${enhancer}${customStyle}${resolvedHtml}`;
  }

  return `<!DOCTYPE html>
<html lang="en" class="${readActiveControlPanelThemeSnapshot().mode}" data-arc-theme="${readActiveControlPanelThemeSnapshot().mode}" data-arc-theme-aware>
<head>
  ${POLY_HEAD}
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://unpkg.com/lucide@latest"></script>
  ${extraHeader}
  ${ARC_IFRAME_BRIDGE_SCRIPT}
  ${enhancer}
  ${customStyle}
</head>
<body>
  ${resolvedHtml}
  <script>try { if (window.lucide) window.lucide.createIcons(); } catch(e) {}</script>
</body>
</html>`;
}
