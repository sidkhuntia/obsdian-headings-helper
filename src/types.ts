export enum HeadingLevel {
    Paragraph = 0,
    H1 = 1,
    H2 = 2,
    H3 = 3,
    H4 = 4,
    H5 = 5,
    H6 = 6
}

/** Visual style of a gutter badge. */
export type BadgeStyle = 'standard' | 'compact' | 'minimal' | 'text-only';

export const BADGE_STYLES: readonly BadgeStyle[] = ['standard', 'compact', 'minimal', 'text-only'];

/** A step in a user-defined cycle order (see `cycleOrder`). */
export type CycleToken = 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'List' | 'Text';

export interface HeadingHelperSettings {
    enableCycling: boolean;
    showGutterBadges: boolean;
    wrapAfterH6: boolean;
    minLevel: HeadingLevel;
    maxLevel: HeadingLevel;
    badgeBackgroundColor: string;
    badgeTextColor: string;
    checkHierarchy: boolean;
    allowHierarchyOverride: boolean;

    /** Hide the gutter inside Canvas text/file cards. On by default. */
    excludeCanvas: boolean;
    /** Folders (vault paths, `*`/`**` globs allowed) whose notes get no gutter badges. */
    excludedFolders: string[];
    /** Files (vault path or bare file name, `*`/`**` globs allowed) that get no gutter badges. */
    excludedFiles: string[];
    /** Per-level badge colours, index 0 = H1 … index 5 = H6. Empty string = use the theme default. */
    levelColors: string[];
    badgeStyle: BadgeStyle;
    /** Only reveal badges while the pointer is over the gutter (always visible on touch devices). */
    showBadgesOnHoverOnly: boolean;
    /** Badge font size in px. */
    badgeFontSize: number;
    /** Resting badge opacity, 0.2 – 1. */
    badgeOpacity: number;
    /** Offer clickable ancestor headings in the badge menu. */
    showBreadcrumbs: boolean;
    /**
     * Custom cycle order, e.g. "H1, H2, H3, List, Text". Empty = built-in behaviour.
     * Parse with {@link parseCycleOrder}.
     */
    cycleOrder: string;
}

export interface LineInfo {
    lineNumber: number;
    text: string;
    headingLevel: HeadingLevel;
    indent: string;
    listMarker: string;
    headingMarker: string;
    content: string;
}

export interface ParsedLine {
    indent: string;
    listMarker: string;
    headingMarker: string;
    content: string;
    level: HeadingLevel;
}

export const DEFAULT_SETTINGS: HeadingHelperSettings = {
    enableCycling: true,
    showGutterBadges: true,
    wrapAfterH6: true,
    minLevel: HeadingLevel.H1,
    maxLevel: HeadingLevel.H6,
    badgeBackgroundColor: '#3b82f6',
    badgeTextColor: '#ffffff',
    checkHierarchy: true,
    allowHierarchyOverride: false,

    excludeCanvas: true,
    excludedFolders: [],
    excludedFiles: [],
    levelColors: ['', '', '', '', '', ''],
    badgeStyle: 'text-only',
    showBadgesOnHoverOnly: false,
    badgeFontSize: 12,
    badgeOpacity: 1,
    showBreadcrumbs: false,
    cycleOrder: ''
};

// ---------------------------------------------------------------------------
// Settings normalisation
// ---------------------------------------------------------------------------

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isHexColor(value: unknown): value is string {
    return typeof value === 'string' && HEX_COLOR.test(value);
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
    const n = typeof value === 'number' ? value : Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function stringList(value: unknown): string[] {
    if (typeof value === 'string') value = value.split(/\r?\n/);
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (trimmed && out.indexOf(trimmed) === -1) out.push(trimmed);
    }
    return out;
}

/**
 * Fill missing/invalid fields of loaded (possibly older or hand-edited) settings
 * with defaults. Returns a new object; never mutates the input.
 */
export function normalizeSettings(raw?: Partial<HeadingHelperSettings> | null): HeadingHelperSettings {
    const src: Partial<HeadingHelperSettings> = raw || {};
    const merged: HeadingHelperSettings = Object.assign({}, DEFAULT_SETTINGS, src);

    const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

    merged.excludeCanvas = bool(src.excludeCanvas, DEFAULT_SETTINGS.excludeCanvas);
    merged.showBadgesOnHoverOnly = bool(src.showBadgesOnHoverOnly, DEFAULT_SETTINGS.showBadgesOnHoverOnly);
    merged.showBreadcrumbs = bool(src.showBreadcrumbs, DEFAULT_SETTINGS.showBreadcrumbs);
    merged.showGutterBadges = bool(src.showGutterBadges, DEFAULT_SETTINGS.showGutterBadges);

    merged.excludedFolders = stringList(src.excludedFolders);
    merged.excludedFiles = stringList(src.excludedFiles);

    const colors: string[] = [];
    const given = Array.isArray(src.levelColors) ? src.levelColors : [];
    for (let i = 0; i < 6; i++) {
        colors.push(isHexColor(given[i]) ? given[i] : '');
    }
    merged.levelColors = colors;

    if (!isHexColor(merged.badgeBackgroundColor)) merged.badgeBackgroundColor = DEFAULT_SETTINGS.badgeBackgroundColor;
    if (!isHexColor(merged.badgeTextColor)) merged.badgeTextColor = DEFAULT_SETTINGS.badgeTextColor;

    merged.badgeStyle = BADGE_STYLES.indexOf(src.badgeStyle as BadgeStyle) !== -1
        ? (src.badgeStyle as BadgeStyle)
        : DEFAULT_SETTINGS.badgeStyle;
    merged.badgeFontSize = clamp(src.badgeFontSize, 9, 24, DEFAULT_SETTINGS.badgeFontSize);
    merged.badgeOpacity = clamp(src.badgeOpacity, 0.2, 1, DEFAULT_SETTINGS.badgeOpacity);
    merged.cycleOrder = typeof src.cycleOrder === 'string' ? src.cycleOrder : '';

    return merged;
}

// ---------------------------------------------------------------------------
// File / folder exclusion
// ---------------------------------------------------------------------------

function normalizePathEntry(entry: string): string {
    return entry.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '').toLowerCase();
}

function globToSource(glob: string): string {
    let out = '';
    for (let i = 0; i < glob.length; i++) {
        const ch = glob[i];
        if (ch === '*') {
            if (glob[i + 1] === '*') {
                out += '.*';
                i++;
            } else {
                out += '[^/]*';
            }
        } else if (ch === '?') {
            out += '[^/]';
        } else {
            out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    return out;
}

function stripMd(path: string): string {
    return path.replace(/\.md$/i, '');
}

/**
 * Whether a note at `path` (vault-relative) is excluded by the user's lists.
 *
 * - Folder entries match the folder and everything below it (`Templates`, `Daily/**`).
 * - File entries match the full path, or, when they contain no `/`, the bare file name.
 *   A trailing `.md` is optional on both sides.
 * Matching is case-insensitive.
 */
export function isPathExcluded(
    path: string | null | undefined,
    files: readonly string[],
    folders: readonly string[]
): boolean {
    if (!path) return false;
    const target = normalizePathEntry(path);
    const targetNoExt = stripMd(target);
    const base = target.substring(target.lastIndexOf('/') + 1);
    const baseNoExt = stripMd(base);

    for (const rawEntry of files) {
        const entry = normalizePathEntry(rawEntry);
        if (!entry) continue;
        const entryNoExt = stripMd(entry);
        const hasSlash = entry.indexOf('/') !== -1;
        const candidates = hasSlash ? [target, targetNoExt] : [base, baseNoExt];
        if (entry.indexOf('*') !== -1 || entry.indexOf('?') !== -1) {
            const re = new RegExp('^' + globToSource(entryNoExt) + '$');
            if (candidates.some(c => re.test(stripMd(c)))) return true;
        } else if (candidates.some(c => c === entry || c === entryNoExt || stripMd(c) === entryNoExt)) {
            return true;
        }
    }

    for (const rawEntry of folders) {
        const entry = normalizePathEntry(rawEntry);
        if (!entry) continue;
        const re = new RegExp('^' + globToSource(entry) + '(?:/.*)?$');
        // A note is inside a folder only if the folder part of its path matches.
        const dir = target.indexOf('/') === -1 ? '' : target.substring(0, target.lastIndexOf('/'));
        if (dir && re.test(dir)) return true;
    }

    return false;
}

// ---------------------------------------------------------------------------
// Cycle order
// ---------------------------------------------------------------------------

const CYCLE_ALIASES: { [key: string]: CycleToken } = {
    h1: 'H1', h2: 'H2', h3: 'H3', h4: 'H4', h5: 'H5', h6: 'H6',
    list: 'List', bullet: 'List', li: 'List', '-': 'List',
    text: 'Text', paragraph: 'Text', para: 'Text', p: 'Text', plain: 'Text'
};

/**
 * Parse a cycle-order string such as `"H1, H2, H3, List, Text"`.
 * Separators: commas, semicolons, whitespace, `>`, `->`, `→`. Names are case-insensitive;
 * `Bullet`→List and `Paragraph`→Text are accepted. Duplicates are dropped.
 * An empty string yields an empty `order`, meaning "use the built-in behaviour".
 */
export function parseCycleOrder(raw: string | null | undefined): { order: CycleToken[]; invalid: string[] } {
    const order: CycleToken[] = [];
    const invalid: string[] = [];
    if (!raw) return { order, invalid };

    const parts = raw.replace(/->|→/g, ',').split(/[\s,;>]+/);
    for (const part of parts) {
        if (!part) continue;
        const token = CYCLE_ALIASES[part.toLowerCase()];
        if (!token) {
            if (invalid.indexOf(part) === -1) invalid.push(part);
        } else if (order.indexOf(token) === -1) {
            order.push(token);
        }
    }
    return { order, invalid };
}

/**
 * Next token in a custom cycle. `down`/`cycle` move forward, `up` moves back; both wrap.
 * A `current` token that is not part of `order` moves to the first entry.
 */
export function nextInCycle(
    order: readonly CycleToken[],
    current: CycleToken,
    direction: 'up' | 'down' | 'cycle'
): CycleToken {
    if (order.length === 0) return current;
    const index = order.indexOf(current);
    if (index === -1) return order[0];
    const step = direction === 'up' ? -1 : 1;
    return order[(index + step + order.length) % order.length];
}

// ---------------------------------------------------------------------------
// Syntax-tree / colour helpers
// ---------------------------------------------------------------------------

const EXCLUDED_NODE = /codeblock|code-block|fencedcode|codetext|indented-code|(?:^|_)comment(?:_|$)|frontmatter|front-matter|math-block/i;

/**
 * Whether a CodeMirror/Lezer node name belongs to a block that can contain `#` lines
 * which are not headings (fenced/indented code, YAML front matter, math blocks).
 * Inline code is deliberately not matched.
 */
export function isExcludedNodeName(name: string): boolean {
    return EXCLUDED_NODE.test(name);
}

/** Black or white, whichever reads better on the given `#rgb`/`#rrggbb` background. */
export function readableTextColor(hex: string): string {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.substring(0, 2), 16);
    const g = parseInt(h.substring(2, 4), 16);
    const b = parseInt(h.substring(4, 6), 16);
    const lin = (c: number): number => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    return luminance > 0.179 ? '#000000' : '#ffffff';
}
