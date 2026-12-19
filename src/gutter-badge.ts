import { EditorView, ViewPlugin, ViewUpdate, gutter, GutterMarker, BlockInfo } from '@codemirror/view';
import { Prec, RangeSet, RangeSetBuilder, Extension } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { App, Editor, Menu, editorInfoField } from 'obsidian';
import {
    HeadingLevel,
    HeadingHelperSettings,
    BadgeStyle,
    isExcludedNodeName,
    isPathExcluded,
    normalizeSettings,
    readableTextColor
} from './types';
import { MarkdownParser } from './parser';

const MARKER_CSS_CLASS = 'cm-heading-helper-marker';
const GUTTER_CSS_CLASS = 'cm-heading-helper-gutter';
const EXCLUDED_CSS_CLASS = 'heading-helper-excluded';
const CANVAS_HOST_SELECTOR = '.canvas-node, .canvas-wrapper';

/** How long (ms) we let the parser work to reach the viewport before drawing what we have. */
const PARSE_BUDGET_MS = 30;
const BREADCRUMB_PARSE_BUDGET_MS = 60;
const MAX_BREADCRUMB_TITLE = 48;

type SyntaxTree = ReturnType<typeof syntaxTree>;

export type LevelChangeCallback = (lineNumber: number, newLevel: HeadingLevel, editor: Editor) => void;
/** `lineNumber` is 1-based. `delta` is the change in heading level number: -1 promotes (H3 → H2), 1 demotes (H3 → H4). */
export type SectionShiftCallback = (lineNumber: number, delta: 1 | -1, editor: Editor) => void;

interface GutterContext {
    settings: HeadingHelperSettings;
    onLevelChange: LevelChangeCallback;
    onSectionShift?: SectionShiftCallback;
    app?: App;
}

interface Appearance {
    style: BadgeStyle;
    /** CSS custom properties applied to the marker element. */
    vars: Array<[string, string]>;
    /** Stable identity so unchanged markers can reuse their DOM. */
    key: string;
}

// ---------------------------------------------------------------------------
// Marker
// ---------------------------------------------------------------------------

class HeadingMarker extends GutterMarker {
    constructor(
        private readonly headingLevel: HeadingLevel,
        private readonly appearance: Appearance
    ) {
        super();
    }

    toDOM(view: EditorView): HTMLElement {
        const doc = view.dom.ownerDocument;
        const el = doc.createElement('div');
        const style = this.appearance.style;
        el.className = `${MARKER_CSS_CLASS} hh-style-${style}`;
        el.dataset.level = String(this.headingLevel);
        el.textContent = style === 'compact' || style === 'minimal'
            ? String(this.headingLevel)
            : MarkdownParser.getHeadingDisplayText(this.headingLevel);

        // Keyboard / assistive-tech access (the click handler lives on the gutter).
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-haspopup', 'menu');
        el.setAttribute('aria-label', `Heading ${this.headingLevel}, change level`);
        el.title = MarkdownParser.getHeadingTooltip(this.headingLevel);

        for (const [name, value] of this.appearance.vars) {
            el.style.setProperty(name, value);
        }
        return el;
    }

    eq(other: GutterMarker): boolean {
        return other instanceof HeadingMarker &&
            other.headingLevel === this.headingLevel &&
            other.appearance.key === this.appearance.key;
    }
}

function buildAppearance(settings: HeadingHelperSettings, level: HeadingLevel): Appearance {
    const style = settings.badgeStyle;
    const custom = settings.levelColors[level - 1] || '';
    const vars: Array<[string, string]> = [
        ['--hh-font-size', `${settings.badgeFontSize}px`],
        ['--hh-opacity', String(settings.badgeOpacity)]
    ];

    if (style === 'standard' || style === 'compact') {
        vars.push(['--hh-bg', custom || settings.badgeBackgroundColor]);
        vars.push(['--hh-fg', custom ? readableTextColor(custom) : settings.badgeTextColor]);
    } else if (custom) {
        vars.push(['--hh-color', custom]);
    }

    return { style, vars, key: style + '|' + vars.map(v => v.join(':')).join(';') };
}

// ---------------------------------------------------------------------------
// Syntax-tree helpers
// ---------------------------------------------------------------------------

/** True when `pos` sits inside fenced/indented code or YAML front matter. */
function isInExcludedBlock(tree: SyntaxTree, pos: number): boolean {
    const start = tree.resolve(pos, 1);
    for (let node: typeof start | null = start; node; node = node.parent) {
        if (isExcludedNodeName(node.name)) return true;
    }
    return false;
}

/** Offset of the first non-blank character of a line. */
function contentStart(lineFrom: number, text: string): number {
    let i = 0;
    while (i < text.length && (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9)) i++;
    return lineFrom + i;
}

/** Cheap pre-filter so we only run the parser on lines that could possibly be headings. */
const HEADING_CANDIDATE = /^\s*(?:[-*+]\s+)?#{1,6}\s/;

function getTree(view: EditorView, upTo: number, budget: number): SyntaxTree {
    const state = view.state;
    const current = syntaxTree(state);
    if (current.length >= upTo) return current;
    return ensureSyntaxTree(state, upTo, budget) || current;
}

// ---------------------------------------------------------------------------
// Exclusion checks (Canvas, files, folders)
// ---------------------------------------------------------------------------

function getNotePath(view: EditorView, app?: App): string | null {
    const info = view.state.field(editorInfoField, false);
    if (info && info.file) return info.file.path;

    if (app) {
        let found: string | null = null;
        app.workspace.iterateAllLeaves(leaf => {
            const v = leaf.view as unknown as { editor?: { cm?: EditorView }; file?: { path: string } | null };
            if (!found && v.editor && v.editor.cm === view && v.file) found = v.file.path;
        });
        return found;
    }
    return null;
}

export function isHostedInCanvas(view: EditorView): boolean {
    // Recent Obsidian versions isolate the card editor in a same-origin iframe.
    const frame = view.dom.ownerDocument.defaultView?.frameElement;
    return !!(view.dom.closest(CANVAS_HOST_SELECTOR) || frame?.closest(CANVAS_HOST_SELECTOR));
}

// ---------------------------------------------------------------------------
// Plugin: builds markers for the visible part of the document only
// ---------------------------------------------------------------------------

class HeadingMarkersPlugin {
    markers: RangeSet<GutterMarker> = RangeSet.empty;
    private excluded: boolean;
    private readonly checkHost = () => {
        if (!this.excluded && isHostedInCanvas(this.view)) {
            this.excluded = true;
            this.markers = RangeSet.empty;
            this.syncExcludedClass();
        }
    };
    private readonly appearances: Appearance[] = [];

    constructor(private readonly view: EditorView, private readonly ctx: GutterContext) {
        const s = ctx.settings;
        for (let level = 1; level <= 6; level++) {
            this.appearances[level] = buildAppearance(s, level as HeadingLevel);
        }

        this.excluded = (s.excludeCanvas && isHostedInCanvas(view))
            || isPathExcluded(getNotePath(view, ctx.app), s.excludedFiles, s.excludedFolders);
        this.syncExcludedClass();
        this.markers = this.buildMarkers();

        // Canvas mounts an editor in the main document before moving it into a card iframe.
        if (s.excludeCanvas && !this.excluded) {
            view.dom.addEventListener('focusin', this.checkHost);
        }
    }

    private syncExcludedClass(): void {
        this.view.scrollDOM.classList.toggle(EXCLUDED_CSS_CLASS, this.excluded);
    }

    buildMarkers(): RangeSet<GutterMarker> {
        if (!this.ctx.settings.showGutterBadges || this.excluded) {
            return RangeSet.empty;
        }

        const view = this.view;
        const doc = view.state.doc;
        const ranges = view.visibleRanges;
        if (ranges.length === 0) return RangeSet.empty;

        const tree = getTree(view, ranges[ranges.length - 1].to, PARSE_BUDGET_MS);
        const builder = new RangeSetBuilder<GutterMarker>();
        let lastLine = 0;

        for (const range of ranges) {
            let pos = range.from;
            while (pos <= range.to) {
                const line = doc.lineAt(pos);
                pos = line.to + 1;
                if (line.number <= lastLine) continue;
                lastLine = line.number;

                if (line.length === 0 || line.text.indexOf('#') === -1) continue;
                if (!HEADING_CANDIDATE.test(line.text)) continue;

                const parsed = MarkdownParser.parseLine(line.text);
                if (parsed.level === HeadingLevel.Paragraph) continue;

                // Lines beyond what the parser has reached are skipped; a tree change redraws.
                if (tree.length < line.to) continue;
                if (isInExcludedBlock(tree, contentStart(line.from, line.text))) continue;

                builder.add(line.from, line.from, new HeadingMarker(parsed.level, this.appearances[parsed.level]));
            }
        }

        return builder.finish();
    }

    update(update: ViewUpdate): void {
        if (this.ctx.settings.excludeCanvas) this.checkHost();
        if (this.excluded) return;
        const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
        if (update.docChanged || update.viewportChanged || treeChanged) {
            this.markers = this.buildMarkers();
        }
    }

    destroy(): void {
        this.view.dom.removeEventListener('focusin', this.checkHost);
        this.view.scrollDOM.classList.remove(EXCLUDED_CSS_CLASS);
    }
}

// ---------------------------------------------------------------------------
// Click / keyboard handling and the level menu
// ---------------------------------------------------------------------------

function findMarker(target: EventTarget | null): HTMLElement | null {
    return target instanceof HTMLElement ? target.closest<HTMLElement>(`.${MARKER_CSS_CLASS}`) : null;
}

function lineNumberForMarker(view: EditorView, marker: HTMLElement): number {
    const rect = marker.getBoundingClientRect();
    const block = view.lineBlockAtHeight(rect.top + rect.height / 2 - view.documentTop);
    return view.state.doc.lineAt(block.from).number;
}

function createGutterEventHandlers(ctx: GutterContext) {
    return {
        click: (view: EditorView, block: BlockInfo, evt: Event): boolean => {
            const marker = findMarker(evt.target);
            if (!marker) return false;
            if (marker.classList.contains('has-active-menu')) return true;
            showLevelSelectionMenu(view, marker, view.state.doc.lineAt(block.from).number, ctx);
            return true;
        },
        keydown: (view: EditorView, _block: BlockInfo, evt: Event): boolean => {
            const key = (evt as KeyboardEvent).key;
            if (key !== 'Enter' && key !== ' ') return false;
            const marker = findMarker(evt.target);
            if (!marker) return false;
            evt.preventDefault();
            if (!marker.classList.contains('has-active-menu')) {
                showLevelSelectionMenu(view, marker, lineNumberForMarker(view, marker), ctx);
            }
            return true;
        },
        mousedown: (_view: EditorView, _block: BlockInfo, evt: Event): boolean => {
            return findMarker(evt.target) !== null;
        }
    };
}

interface Ancestor {
    lineNumber: number;
    level: HeadingLevel;
    title: string;
}

/** Walks up from a heading to collect the headings that contain it (nearest last). */
function findAncestors(view: EditorView, lineNumber: number, level: HeadingLevel): Ancestor[] {
    const doc = view.state.doc;
    const tree = getTree(view, doc.line(lineNumber).from, BREADCRUMB_PARSE_BUDGET_MS);
    const found: Ancestor[] = [];
    let wanted = level as number;

    for (let n = lineNumber - 1; n >= 1 && wanted > 1; n--) {
        const line = doc.line(n);
        if (line.text.indexOf('#') === -1 || !HEADING_CANDIDATE.test(line.text)) continue;

        const parsed = MarkdownParser.parseLine(line.text);
        if (parsed.level === HeadingLevel.Paragraph || parsed.level >= wanted) continue;
        if (tree.length < line.to || isInExcludedBlock(tree, contentStart(line.from, line.text))) continue;

        found.push({ lineNumber: n, level: parsed.level, title: parsed.content });
        wanted = parsed.level;
    }
    return found.reverse();
}

function truncate(text: string, max: number): string {
    return text.length > max ? text.substring(0, max - 1) + '…' : text;
}

function jumpToLine(view: EditorView, lineNumber: number): void {
    if (lineNumber < 1 || lineNumber > view.state.doc.lines) return;
    const line = view.state.doc.line(lineNumber);
    view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 })
    });
    view.focus();
}

function showLevelSelectionMenu(
    view: EditorView,
    target: HTMLElement,
    lineNumber: number,
    ctx: GutterContext
): void {
    const current = Number(target.dataset.level) as HeadingLevel;
    const editor = view.state.field(editorInfoField, false)?.editor;
    if (!current || !editor) return;

    const menu = new Menu();

    if (ctx.settings.showBreadcrumbs) {
        const ancestors = findAncestors(view, lineNumber, current);
        if (ancestors.length > 0) {
            for (const ancestor of ancestors) {
                menu.addItem(item =>
                    item
                        .setTitle(`H${ancestor.level} · ${truncate(ancestor.title || '(empty)', MAX_BREADCRUMB_TITLE)}`)
                        .setIcon(`heading-${ancestor.level}`)
                        .onClick(() => jumpToLine(view, ancestor.lineNumber))
                );
            }
            menu.addSeparator();
        }
    }

    menu.addItem(item =>
        item
            .setTitle('Paragraph')
            .setIcon('type')
            .onClick(() => ctx.onLevelChange(lineNumber, HeadingLevel.Paragraph, editor))
    );

    for (let level = 1; level <= 6; level++) {
        menu.addItem(item =>
            item
                .setTitle(`Heading ${level}`)
                .setIcon(`heading-${level}`)
                .setChecked(level === current)
                .onClick(() => ctx.onLevelChange(lineNumber, level as HeadingLevel, editor))
        );
    }

    const shift = ctx.onSectionShift;
    if (shift) {
        menu.addSeparator();
        menu.addItem(item =>
            item
                .setTitle('Promote section')
                .setIcon('arrow-up')
                .setDisabled(current <= HeadingLevel.H1)
                .onClick(() => shift(lineNumber, -1, editor))
        );
        menu.addItem(item =>
            item
                .setTitle('Demote section')
                .setIcon('arrow-down')
                .setDisabled(current >= HeadingLevel.H6)
                .onClick(() => shift(lineNumber, 1, editor))
        );
    }

    target.classList.add('has-active-menu');
    menu.onHide(() => target.classList.remove('has-active-menu'));

    const rect = target.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, view.dom.ownerDocument);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function createHeadingGutterPlugin(
    settings: HeadingHelperSettings,
    onLevelChange: LevelChangeCallback,
    onSectionShift?: SectionShiftCallback,
    app?: App
): Extension[] {
    const normalized = normalizeSettings(settings);
    if (!normalized.showGutterBadges) {
        return [];
    }

    const ctx: GutterContext = { settings: normalized, onLevelChange, onSectionShift, app };

    const markers = ViewPlugin.fromClass(
        class extends HeadingMarkersPlugin {
            constructor(view: EditorView) {
                super(view, ctx);
            }
        }
    );

    const gutterClasses = [GUTTER_CSS_CLASS];
    if (normalized.showBadgesOnHoverOnly) gutterClasses.push('hh-hover-only');

    return [
        markers,
        Prec.high(
            gutter({
                class: gutterClasses.join(' '),
                markers(view) {
                    return view.plugin(markers)?.markers || RangeSet.empty;
                },
                domEventHandlers: createGutterEventHandlers(ctx)
            })
        )
    ];
}

export class GutterBadgeManager {
    /**
     * Stable array handed to `registerEditorExtension`. Obsidian re-reads its contents on
     * `workspace.updateOptions()`, so settings changes mutate it in place rather than replacing it.
     */
    private readonly gutterExtension: Extension[] = [];

    constructor(
        private settings: HeadingHelperSettings,
        private onLevelChange: LevelChangeCallback,
        private onSectionShift?: SectionShiftCallback,
        private app?: App
    ) {
        this.rebuild();
    }

    getExtension(): Extension[] {
        return this.gutterExtension;
    }

    /** Rebuilds the extension in place; call `workspace.updateOptions()` afterwards to apply it. */
    updateSettings(newSettings: HeadingHelperSettings): void {
        this.settings = newSettings;
        this.rebuild();
    }

    private rebuild(): void {
        const next = createHeadingGutterPlugin(this.settings, this.onLevelChange, this.onSectionShift, this.app);
        this.gutterExtension.splice(0, this.gutterExtension.length, ...next);
    }
}
