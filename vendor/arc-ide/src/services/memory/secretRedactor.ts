/**
 * Secret Redactor for Project Memory & Compaction Archives
 *
 * Strips API keys, OAuth/Bearer tokens, private keys, WiFi credentials,
 * and access-bearing URL query parameters before any conversation transcript,
 * rollout summary, or ad-hoc note is written to `<project>/.adk/memory/`.
 */

const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
    // PEM private key blocks
    {
        pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
        replacement: '[REDACTED_PRIVATE_KEY]',
    },
    // Provider & VCS tokens (OpenAI, OpenRouter, Anthropic, GitHub, Google, AWS, Stripe, Arc Bridge)
    {
        pattern: /\b(sk-or-v1-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,})\b/g,
        replacement: '[REDACTED_API_KEY]',
    },
    {
        pattern: /\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
        replacement: '[REDACTED_GITHUB_TOKEN]',
    },
    {
        pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
        replacement: '[REDACTED_GOOGLE_KEY]',
    },
    {
        pattern: /\bAKIA[0-9A-Z]{16}\b/g,
        replacement: '[REDACTED_AWS_KEY]',
    },
    {
        pattern: /\barc_a2a_[A-Za-z0-9_-]{16,}\b/g,
        replacement: '[REDACTED_BRIDGE_KEY]',
    },
    // Bearer / Authorization headers
    {
        pattern: /(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
        replacement: '$1[REDACTED_TOKEN]',
    },
    {
        pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/g,
        replacement: '$1[REDACTED_TOKEN]',
    },
    // URL query secrets (?key=..., &token=..., &api_key=..., &sig=...)
    {
        pattern: /([?&](?:key|api_key|apikey|token|access_token|auth|secret|signature|sig)=)[^&\s"'<>]+/gi,
        replacement: '$1[REDACTED]',
    },
    // Env-style assignments for secrets/passwords (preserve variable name, redact value)
    {
        pattern: /(\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|WIFI_PASS)\s*=\s*)(["']?)[^\s"'`]{6,}\2/g,
        replacement: '$1$2[REDACTED]$2',
    },
    // Base64 data URIs (avoid bloating archives with giant inline image blobs)
    {
        pattern: /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{128,}/g,
        replacement: '[INLINE_IMAGE_DATA_OMITTED]',
    },
];

export function redactSecrets(input: string): string {
    if (!input) return '';
    let out = input;
    for (const { pattern, replacement } of SECRET_PATTERNS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}

export function sanitizeSlug(raw: string, fallback = 'session'): string {
    const cleaned = (raw || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return cleaned || fallback;
}
