/**
 * Security Utilities - Safe Workspace Boundaries & Secret Redaction
 * 
 * Protects embedded systems developers by automatically redacting sensitive credentials
 * (WiFi credentials, API keys, private tokens) from serial logs, UI feeds, crash dumps,
 * and cloud synchronization messages, and enforcing strict filesystem boundary sandboxing.
 */

/**
 * Normalizes a path lexically, collapsing '.' and '..' components and normalizing slashes.
 */
export function normalizePathLexical(p: string): string {
  if (!p) return '';
  let normalized = p.replace(/\\/g, '/');

  // Strip Windows namespace prefixes (//?/, //./, /??/, //?/unc/)
  normalized = normalized.replace(/^(\/\/|\/)\?\/unc\/|^(\/\/|\/)\.\/unc\//i, '//');
  normalized = normalized.replace(/^(\/\/|\/)\?\/|^(\/\/|\/)\.\/|^\/\?\?\//, '');

  const isUNC = normalized.startsWith('//');
  const isAbsolute = normalized.startsWith('/');
  const hasDrive = /^[a-zA-Z]:/.test(normalized);
  const drivePrefix = hasDrive ? normalized.slice(0, 2).toLowerCase() : '';
  const pathWithoutDrive = hasDrive ? normalized.slice(2) : normalized;

  const parts = pathWithoutDrive.split('/').filter(Boolean);
  const stack: string[] = [];

  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbsolute && !hasDrive && !isUNC) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }

  let result = stack.join('/');
  if (isUNC) result = '//' + result;
  else if (isAbsolute) result = '/' + result;
  if (drivePrefix) result = drivePrefix + (result.startsWith('/') ? result : '/' + result);
  return result;
}

/**
 * Detects whether a path targets a protected operating system system directory.
 */
export function isForbiddenSystemPath(p: string): boolean {
  if (!p) return false;
  const normalized = normalizePathLexical(p).toLowerCase();

  // Strip Windows extended UNC prefix: //?/unc/ or //./unc/ -> //
  let clean = normalized.replace(/^(\/\/|\/)\?\/unc\/|^(\/\/|\/)\.\/unc\//i, '//');

  // Strip Windows extended prefix if present
  clean = clean.replace(/^(\/\/|\/)\?\/|^(\/\/|\/)\.\/|^\/\?\?\//, '');

  // Strip Windows volume GUID prefix: volume{...}/
  clean = clean.replace(/^volume\{[0-9a-f\-]+\}\/?/, '/');

  // Parse UNC paths: e.g. //localhost/c$/windows/... or //127.0.0.1/admin$/...
  if (clean.startsWith('//')) {
    const uncStr = clean.replace(/^\/+/, '');
    const uncParts = uncStr.split('/');
    if (uncParts.length >= 2) {
      const share = uncParts[1];
      const rest = uncParts.slice(2).join('/');

      if (share === 'admin$') {
        return true;
      }

      if (/^[a-z]\$$/.test(share)) {
        clean = `${share[0]}:/${rest}`;
      } else if (['windows', 'winnt', 'program files', 'program files (x86)', 'programdata', 'system32', 'progra~1', 'progra~2'].includes(share)) {
        return true;
      }
    }
  }

  // Normalize drive-relative paths e.g. "c:windows/..." -> "c:/windows/..."
  if (/^[a-z]:[^/]/.test(clean)) {
    clean = `${clean.slice(0, 2)}/${clean.slice(2)}`;
  }

  // Strip NTFS alternate data streams (e.g. "c:/windows:stream" -> "c:/windows")
  clean = clean.replace(/:[^/]+(?=\/|$)/g, (match, offset) => {
    return offset > 1 ? '' : match;
  });

  // Check Windows DOS device names (handles normal filenames, \\.\CON, and trailing colon e.g. CON:)
  const lastPart = clean.split('/').pop() || '';
  const baseName = lastPart.split('.')[0].replace(/:$/, '').trim();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$)$/i.test(baseName)) {
    return true;
  }

  // Check Unix / macOS system paths
  const unixSystemPrefixes = [
    '/etc', '/bin', '/sbin', '/usr', '/boot', '/dev', '/proc',
    '/sys', '/root', '/var', '/lib', '/lib64', '/system', '/library',
    '/private/etc', '/private/var', '/opt', '/srv', '/run'
  ];
  for (const prefix of unixSystemPrefixes) {
    if (clean === prefix || clean.startsWith(prefix + '/')) {
      return true;
    }
    // Check drive-letter prefixed Unix paths on Windows e.g. "c:/etc/passwd"
    if (/^[a-z]:\//.test(clean)) {
      const afterDrive = clean.slice(2); // keeps leading slash e.g. "/etc/passwd"
      if (afterDrive === prefix || afterDrive.startsWith(prefix + '/')) {
        return true;
      }
    }
  }

  // Check Windows system directories across any drive letter
  const winSystemDirs = [
    'windows',
    'winnt',
    'program files',
    'program files (x86)',
    'programdata',
    'system volume information',
    '$recycle.bin',
    'recovery',
    'progra~1',
    'progra~2',
    'progra~3',
    'progra~4',
    'system~1',
    'recycl~1',
    'window~1',
    'boot',
    'efi'
  ];

  for (const dir of winSystemDirs) {
    // Check drive-prefixed: "c:/windows/..."
    if (/^[a-z]:\//.test(clean)) {
      const afterDrive = clean.slice(3);
      if (afterDrive === dir || afterDrive.startsWith(dir + '/')) {
        return true;
      }
    }
    // Check rooted direct: "/windows/..."
    if (clean.startsWith('/')) {
      const stripped = clean.replace(/^\/+/, '');
      if (stripped === dir || stripped.startsWith(dir + '/')) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Redact sensitive secrets from a string (logs, serial streams, UI feeds, crash dumps)
 */
export function redactSecrets(input: string): string {
  if (!input || typeof input !== 'string') return input;

  let sanitized = input;

  // 1. Redact API keys & tokens
  // OpenAI / OpenRouter / Anthropic (sk-...) & Stripe (sk_...)
  sanitized = sanitized.replace(/\b(sk[-_][a-zA-Z0-9_-]{8})[a-zA-Z0-9_-]+(\b)/g, '$1...[REDACTED]');
  // Google / Gemini API keys (AIzaSy...)
  sanitized = sanitized.replace(/\b(AIzaSy[a-zA-Z0-9_-]{6})[a-zA-Z0-9_-]+\b/g, '$1...[REDACTED]');
  // Groq API keys (gsk_...)
  sanitized = sanitized.replace(/\b(gsk_[a-zA-Z0-9_-]{6})[a-zA-Z0-9_-]{16,}\b/g, '$1...[REDACTED]');
  // GitHub Personal Access Tokens
  sanitized = sanitized.replace(/\b((?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{4})[a-zA-Z0-9]{25,}\b/g, '$1...[REDACTED]');
  sanitized = sanitized.replace(/\b(github_pat_[a-zA-Z0-9]{6})[a-zA-Z0-9_]{30,}\b/g, '$1...[REDACTED]');
  // GitLab PATs
  sanitized = sanitized.replace(/\b(glpat-[a-zA-Z0-9_-]{5})[a-zA-Z0-9_-]{15,}\b/g, '$1...[REDACTED]');
  // HuggingFace tokens
  sanitized = sanitized.replace(/\b(hf_[a-zA-Z0-9]{4})[a-zA-Z0-9]{20,}\b/g, '$1...[REDACTED]');
  // Slack tokens
  sanitized = sanitized.replace(/\b(xox[baprs]-[a-zA-Z0-9]{4,})-[a-zA-Z0-9-]+\b/g, '$1...[REDACTED]');
  // AWS Access Key IDs
  sanitized = sanitized.replace(/\b(AKIA[0-9A-Z]{4})[0-9A-Z]{12}\b/g, '$1...[REDACTED]');
  // Authorization Headers (Bearer / Token / Basic) with Base64 +, /, = characters
  sanitized = sanitized.replace(
    /(Authorization:\s*(?:Bearer|Token|Basic)\s+[a-zA-Z0-9_\-\.\+\/=]{6}|\bBearer\s+[a-zA-Z0-9_\-\.\+\/=]{6})[a-zA-Z0-9_\-\.\+\/=]+/gi,
    '$1...[REDACTED]'
  );
  // Embedded URL credentials (e.g. mqtt://user:pass@host)
  sanitized = sanitized.replace(
    /([a-z][a-z0-9+.-]*:\/\/[^:\s@/]+:)([^@\s/]+)(@)/gi,
    '$1***REDACTED***$3'
  );

  // 2. Redact Microcontroller WiFi & Embedded Credentials
  // Arduino/ESP/MicroPython/CircuitPython: WiFi.begin, WiFi.softAP, wifiMulti.addAP, wlan.connect, wifi.radio.connect
  sanitized = sanitized.replace(
    /((?:WiFi\.(?:begin|softAP)|wifiMulti\.addAP|wlan\.connect|sta_if\.connect|wifi\.radio\.connect)\s*\(\s*(?:"[^"]*"|'[^']*'|[^,]+)\s*,\s*["'])[^"']+(["'])/gi,
    '$1***REDACTED***$2'
  );

  // #define WIFI_PASS "password", #define ESP_WIFI_PASS, #define SECRET_PASS, etc.
  sanitized = sanitized.replace(
    /(^|[\r\n\s])(#\s*define\s+[A-Za-z0-9_]*(?:WIFI_PASS|WIFI_PASSWORD|WIFI_PWD|WPA_KEY|STAPSK|STA_PASS|AP_PASS|AP_PASSWORD|MQTT_PASS|MQTT_PASSWORD|SECRET_KEY|API_KEY|AUTH_TOKEN|ACCESS_TOKEN|WIFI_PSK|STA_PSK|AP_PSK|WIFI_SECRET|WIFI_KEY|PRIVATE_KEY|SECRET_PASS|SECRET_PWD)\s+["'])([^"']+)(["'])/gi,
    '$1$2***REDACTED***$4'
  );

  // Quoted key-value pairs (supports JSON quoted keys like "password": "...", wifi_pass='...', etc.)
  sanitized = sanitized.replace(
    /((?:["']?(?:wifi_password|wifi_pass|wifipass|wpa_key|password|pass|secret|stapsk|stassid_pass|api_key|apikey|auth_token|client_secret|private_key|token)["']?)\s*[:=]\s*["'])[^"']+(["'])/gi,
    (match) => {
      return match.replace(/([:=]\s*["'])[^"']+(["'])/, '$1***REDACTED***$2');
    }
  );

  // Unquoted key-value pairs (serial logs: "Connecting with pass: secret123", "password=admin123")
  sanitized = sanitized.replace(
    /((?:["']?(?:wifi_password|wifi_pass|wifipass|wpa_key|password|pass|secret|stapsk|token)["']?)\s*[:=]\s*)([^\s,;"']{4,})/gi,
    '$1***REDACTED***'
  );

  // Generic token / secret key-values (api_key: "...", auth_token: "...")
  sanitized = sanitized.replace(
    /((?:["']?(?:api_key|apikey|auth_token|client_secret|private_key|token)["']?)\s*[:=]\s*["']?)([a-zA-Z0-9_\-\.]{10,})(["']?)/gi,
    '$1***REDACTED***$3'
  );

  return sanitized;
}

/**
 * Recursively redacts sensitive secrets across all string properties in an object or array.
 * Essential for sanitizing chat steps, telemetry events, and cloud synchronization payloads.
 */
export function redactObjectSecrets<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;

  if (typeof obj === 'string') {
    return redactSecrets(obj) as unknown as T;
  }

  if (typeof obj !== 'object') {
    return obj;
  }

  if (obj instanceof Date) {
    return new Date(obj.getTime()) as unknown as T;
  }

  if (obj instanceof RegExp) {
    return obj;
  }

  if (ArrayBuffer.isView(obj) || (typeof ArrayBuffer !== 'undefined' && obj instanceof ArrayBuffer)) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(item => redactObjectSecrets(item)) as unknown as T;
  }

  if (obj instanceof Error) {
    const errClone = new (obj.constructor as any)(redactSecrets(obj.message));
    if (obj.stack) errClone.stack = redactSecrets(obj.stack);
    return errClone as unknown as T;
  }

  const clone: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    clone[key] = redactObjectSecrets(value);
  }
  return clone as T;
}

/**
 * Validate that a target path stays safely within an allowed base directory
 * (Prevents directory traversal attacks via `../../` and system path access)
 */
export function isPathSafe(baseDir: string, targetPath: string): boolean {
  if (!baseDir || !targetPath) return false;

  const normBase = normalizePathLexical(baseDir).toLowerCase().replace(/\/+$/, '');
  const isTargetAbsolute = targetPath.startsWith('/') || targetPath.startsWith('\\') || /^[a-zA-Z]:/.test(targetPath);
  const effectiveTarget = isTargetAbsolute ? targetPath : `${normBase}/${targetPath}`;

  const normTarget = normalizePathLexical(effectiveTarget).toLowerCase().replace(/\/+$/, '');

  // Deny system directories
  if (isForbiddenSystemPath(normTarget)) {
    return false;
  }

  // Target path must stay strictly within baseDir
  return normTarget === normBase || normTarget.startsWith(normBase + '/');
}
