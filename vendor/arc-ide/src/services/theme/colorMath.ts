export interface RgbColor {
    r: number;
    g: number;
    b: number;
    a: number;
}

export interface OklchColor {
    l: number;
    c: number;
    h: number;
    a: number;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

export function parseColor(input: string | undefined | null, fallback = '#38BDF8'): RgbColor {
    const raw = (input || '').trim();
    if (!raw) return parseColor(fallback, '#000000');

    if (raw.startsWith('#')) {
        const hex = raw.slice(1);
        if (hex.length === 3 || hex.length === 4) {
            const r = parseInt(hex[0] + hex[0], 16);
            const g = parseInt(hex[1] + hex[1], 16);
            const b = parseInt(hex[2] + hex[2], 16);
            const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
            if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
                return { r, g, b, a: clamp(a, 0, 1) };
            }
        } else if (hex.length === 6 || hex.length === 8) {
            const r = parseInt(hex.slice(0, 2), 16);
            const g = parseInt(hex.slice(2, 4), 16);
            const b = parseInt(hex.slice(4, 6), 16);
            const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
            if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
                return { r, g, b, a: clamp(a, 0, 1) };
            }
        }
    }

    const rgbMatch = raw.match(
        /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i
    );
    if (rgbMatch) {
        const r = clamp(Math.round(Number(rgbMatch[1])), 0, 255);
        const g = clamp(Math.round(Number(rgbMatch[2])), 0, 255);
        const b = clamp(Math.round(Number(rgbMatch[3])), 0, 255);
        let a = 1;
        if (rgbMatch[4] !== undefined) {
            a = rgbMatch[4].endsWith('%')
                ? parseFloat(rgbMatch[4]) / 100
                : parseFloat(rgbMatch[4]);
        }
        return { r, g, b, a: clamp(Number.isNaN(a) ? 1 : a, 0, 1) };
    }

    return raw === fallback ? { r: 56, g: 189, b: 248, a: 1 } : parseColor(fallback, '#000000');
}

export function toHex(color: RgbColor, includeAlpha = false): string {
    const hexByte = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0').toUpperCase();
    const base = `#${hexByte(color.r)}${hexByte(color.g)}${hexByte(color.b)}`;
    if (includeAlpha && color.a < 0.999) {
        return `${base}${hexByte(color.a * 255)}`;
    }
    return base;
}

export function toRgbTriplet(color: RgbColor): string {
    return `${clamp(Math.round(color.r), 0, 255)} ${clamp(Math.round(color.g), 0, 255)} ${clamp(Math.round(color.b), 0, 255)}`;
}

export function toRgba(color: RgbColor, alphaOverride?: number): string {
    const a = alphaOverride !== undefined ? clamp(alphaOverride, 0, 1) : clamp(color.a, 0, 1);
    return `rgba(${clamp(Math.round(color.r), 0, 255)}, ${clamp(Math.round(color.g), 0, 255)}, ${clamp(Math.round(color.b), 0, 255)}, ${Number(a.toFixed(3))})`;
}

const srgbToLinear = (channel: number): number => {
    const c = clamp(channel / 255, 0, 1);
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const linearToSrgb = (c: number): number => {
    const clamped = clamp(c, 0, 1);
    const v = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return Math.round(clamp(v * 255, 0, 255));
};

export function getRelativeLuminance(color: RgbColor): number {
    const r = srgbToLinear(color.r);
    const g = srgbToLinear(color.g);
    const b = srgbToLinear(color.b);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function getContrastRatio(fg: RgbColor, bg: RgbColor): number {
    const l1 = getRelativeLuminance(fg);
    const l2 = getRelativeLuminance(bg);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Converts sRGB to perceptual OKLCH (L in [0, 1], C >= 0, H in [0, 360)).
 */
export function rgbToOklch(color: RgbColor): OklchColor {
    const r = srgbToLinear(color.r);
    const g = srgbToLinear(color.g);
    const b = srgbToLinear(color.b);

    const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

    const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
    const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
    const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

    const C = Math.sqrt(A * A + B * B);
    let H = (Math.atan2(B, A) * 180) / Math.PI;
    if (H < 0) H += 360;

    return { l: clamp(L, 0, 1), c: Math.max(0, C), h: H, a: color.a };
}

export function oklchToRgb(oklch: OklchColor): RgbColor {
    const rad = (oklch.h * Math.PI) / 180;
    const A = oklch.c * Math.cos(rad);
    const B = oklch.c * Math.sin(rad);

    const l_ = oklch.l + 0.3963377774 * A + 0.2158037573 * B;
    const m_ = oklch.l - 0.1055613458 * A - 0.0638541728 * B;
    const s_ = oklch.l - 0.0894841775 * A - 1.291485548 * B;

    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;

    const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

    return {
        r: linearToSrgb(rLin),
        g: linearToSrgb(gLin),
        b: linearToSrgb(bLin),
        a: clamp(oklch.a, 0, 1),
    };
}

export function mixColors(a: RgbColor, b: RgbColor, weightB: number): RgbColor {
    const t = clamp(weightB, 0, 1);
    const inv = 1 - t;
    return {
        r: Math.round(a.r * inv + b.r * t),
        g: Math.round(a.g * inv + b.g * t),
        b: Math.round(a.b * inv + b.b * t),
        a: a.a * inv + b.a * t,
    };
}

export function shiftColorLightness(color: RgbColor, deltaL: number, chromaMultiplier = 1): RgbColor {
    const ok = rgbToOklch(color);
    return oklchToRgb({
        l: clamp(ok.l + deltaL, 0.02, 0.99),
        c: Math.max(0, ok.c * chromaMultiplier),
        h: ok.h,
        a: color.a,
    });
}

export function rotateHue(color: RgbColor, degOffset: number, chromaMultiplier = 0.92): RgbColor {
    const ok = rgbToOklch(color);
    const nextH = (((ok.h + degOffset) % 360) + 360) % 360;
    return oklchToRgb({
        l: clamp(ok.l, 0.22, 0.88),
        c: Math.max(0.05, ok.c * chromaMultiplier),
        h: nextH,
        a: color.a,
    });
}

export function pickContrastForeground(
    bgColor: RgbColor,
    darkCandidate = '#090D16',
    lightCandidate = '#FFFFFF'
): string {
    const darkRgb = parseColor(darkCandidate);
    const lightRgb = parseColor(lightCandidate);
    return getContrastRatio(lightRgb, bgColor) >= getContrastRatio(darkRgb, bgColor)
        ? lightCandidate
        : darkCandidate;
}

export function ensureTextContrast(
    fgColor: RgbColor,
    bgColor: RgbColor,
    isLight: boolean,
    minRatio = 4.5
): RgbColor {
    if (getContrastRatio(fgColor, bgColor) >= minRatio) {
        return fgColor;
    }
    const ok = rgbToOklch(fgColor);
    const step = isLight ? -0.04 : 0.04;
    let candidate = ok;
    for (let i = 0; i < 16; i++) {
        candidate = {
            ...candidate,
            l: clamp(candidate.l + step, 0.14, 0.96),
        };
        const rgb = oklchToRgb(candidate);
        if (getContrastRatio(rgb, bgColor) >= minRatio) {
            return rgb;
        }
    }
    return oklchToRgb(candidate);
}
