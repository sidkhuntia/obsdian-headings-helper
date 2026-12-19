import type { Editor, EditorChange } from 'obsidian';
import { HeadingLevel } from './types';
import { DocLine, LevelTarget, MarkdownParser } from './parser';

/* ------------------------------------------------------------------ */
/* Outline                                                              */
/* ------------------------------------------------------------------ */

/** A heading of the document. `line` is zero based. */
export interface OutlineHeading {
    line: number;
    level: number;
    title: string;
}

/** Outline entry with the syntax details the editing code needs. */
export interface OutlineEntry extends OutlineHeading {
    /** Setext heading (`Title` + underline). */
    setext: boolean;
    /** Last line of the heading syntax: `line` for ATX, the underline line for setext. */
    endLine: number;
}

/** Split text into editor lines (`\n`, `\r\n` and lone `\r` all end a line). */
export function splitLines(text: string): string[] {
    return text.split(/\r\n|\r|\n/);
}

function headingTitle(dl: DocLine): string {
    const content = dl.parsed.content;
    if (dl.setextUnderline !== undefined) return content;
    // An optional closing sequence of #s (preceded by whitespace) is not part of the title.
    return content.replace(/(^|\s)#+\s*$/, '').trim();
}

/** Outline of already split (and optionally already scanned) lines. */
export function buildOutline(lines: readonly string[], scanned: DocLine[] = MarkdownParser.scan(lines)): OutlineEntry[] {
    const entries: OutlineEntry[] = [];
    for (let i = 0; i < scanned.length; i++) {
        const dl = scanned[i];
        if (!MarkdownParser.isHeading(dl)) continue;
        entries.push({
            line: i,
            level: dl.parsed.level,
            title: headingTitle(dl),
            setext: dl.setextUnderline !== undefined,
            endLine: dl.setextUnderline !== undefined ? dl.setextUnderline : i
        });
    }
    return entries;
}

/**
 * Headings of a Markdown document, zero based line numbers, in document order.
 * Headings inside code fences, front matter, math blocks, comments and indented code are ignored;
 * ATX (`## Title`, `- ## Title`) and single-line setext headings are included.
 */
export function getOutline(text: string): { line: number; level: number; title: string }[] {
    return buildOutline(splitLines(text)).map(h => ({ line: h.line, level: h.level, title: h.title }));
}

/**
 * Exclusive end line of the section started by `headings[index]`: the line of the next heading of the
 * same or a higher level, or `lineCount` when there is none (or `index` is out of range).
 */
export function sectionEnd(
    headings: ReturnType<typeof getOutline>,
    index: number,
    lineCount: number
): number {
    if (index < 0 || index >= headings.length) return lineCount;
    const level = headings[index].level;
    for (let j = index + 1; j < headings.length; j++) {
        if (headings[j].level <= level) return Math.min(headings[j].line, lineCount);
    }
    return lineCount;
}

/** Index of the heading whose section contains `line` (the last heading at or above it), or -1. */
export function headingIndexAt(headings: readonly OutlineHeading[], line: number): number {
    let found = -1;
    for (let i = 0; i < headings.length; i++) {
        if (headings[i].line <= line) found = i;
        else break;
    }
    return found;
}

/* ------------------------------------------------------------------ */
/* Hierarchy analysis                                                   */
/* ------------------------------------------------------------------ */

/** A heading level change. `line` is the zero-based heading line; levels are 1-6. */
export interface HeadingChange {
    line: number;
    from: HeadingLevel;
    to: HeadingLevel;
}

export interface LevelAnalysis {
    /** Level each heading should have so that no level is skipped. */
    fixed: number[];
    /** Index of the parent heading (nearest previous heading with a lower level), or -1. */
    parent: number[];
}

/**
 * Compute the levels that remove every skipped level (H1 -> H3 becomes H1 -> H2) while keeping the
 * relative structure: children stay children of the same parent, siblings stay siblings.
 * Headings at the top of the structure keep their level, so a note may still start at H2.
 * Levels only ever get smaller, so the result always stays within H1-H6.
 */
export function analyzeLevels(levels: readonly number[]): LevelAnalysis {
    const fixed: number[] = [];
    const parent: number[] = [];
    const stack: { index: number; orig: number }[] = [];
    for (let i = 0; i < levels.length; i++) {
        const level = levels[i];
        while (stack.length > 0 && stack[stack.length - 1].orig >= level) stack.pop();
        if (stack.length > 0) {
            const top = stack[stack.length - 1];
            parent.push(top.index);
            fixed.push(fixed[top.index] + 1);
        } else {
            parent.push(-1);
            fixed.push(level);
        }
        stack.push({ index: i, orig: level });
    }
    return { fixed, parent };
}

export function repairLevels(levels: readonly number[]): number[] {
    return analyzeLevels(levels).fixed;
}

/** All changes needed to repair the whole outline. */
export function planRepair(headings: readonly OutlineHeading[]): HeadingChange[] {
    const { fixed } = analyzeLevels(headings.map(h => h.level));
    const changes: HeadingChange[] = [];
    headings.forEach((h, i) => {
        if (fixed[i] !== h.level) changes.push({ line: h.line, from: h.level as HeadingLevel, to: fixed[i] as HeadingLevel });
    });
    return changes;
}

/** A heading that skips one or more levels below its (valid) parent. */
export interface SkippedLevel {
    index: number;
    line: number;
    title: string;
    level: number;
    /** Level of the parent heading, 0 when there is none. */
    parentLevel: number;
    fixedLevel: number;
    /** Changes for this heading and everything below it that restore a consistent structure. */
    changes: HeadingChange[];
}

/**
 * Headings that skip levels. Only the "root cause" of each broken chain is reported: a heading whose own
 * parent is fine. Repairing it also re-levels its sub-headings, so one fix per entry is enough.
 */
export function findSkippedLevels(headings: readonly OutlineHeading[]): SkippedLevel[] {
    const levels = headings.map(h => h.level);
    const { fixed, parent } = analyzeLevels(levels);
    const issues: SkippedLevel[] = [];
    for (let i = 0; i < headings.length; i++) {
        if (fixed[i] === levels[i]) continue;
        const p = parent[i];
        if (p !== -1 && fixed[p] !== levels[p]) continue;
        const changes: HeadingChange[] = [];
        for (let j = i; j < headings.length; j++) {
            if (j > i && levels[j] <= levels[i]) break;
            if (fixed[j] !== levels[j]) {
                changes.push({ line: headings[j].line, from: levels[j] as HeadingLevel, to: fixed[j] as HeadingLevel });
            }
        }
        issues.push({
            index: i,
            line: headings[i].line,
            title: headings[i].title,
            level: levels[i],
            parentLevel: p === -1 ? 0 : levels[p],
            fixedLevel: fixed[i],
            changes
        });
    }
    return issues;
}

/* ------------------------------------------------------------------ */
/* Line edits                                                           */
/* ------------------------------------------------------------------ */

/**
 * Replace whole lines `fromLine`..`toLine` (inclusive, zero based) by `text`.
 * `before` is the text the range had when the edit was planned; it guards against stale edits.
 */
export interface LineEdit {
    fromLine: number;
    toLine: number;
    before: string;
    text: string;
}

/** Edit that converts the heading/line at `line` to `target`, or null when nothing would change. */
export function buildLineEdit(
    lines: readonly string[],
    scanned: readonly DocLine[],
    line: number,
    target: LevelTarget
): LineEdit | null {
    const dl = scanned[line];
    if (!dl || dl.kind !== 'text') return null;
    const toLine = dl.setextUnderline !== undefined ? dl.setextUnderline : line;
    const before = lines.slice(line, toLine + 1).join('\n');
    const text = MarkdownParser.lineToTarget(dl.parsed, target);
    return text === before ? null : { fromLine: line, toLine, before, text };
}

/**
 * Edits for heading level changes. Returns null when a change no longer matches the document
 * (the line is not a heading of level `from` any more), so a stale fix is never applied.
 */
export function buildChangeEdits(
    lines: readonly string[],
    scanned: readonly DocLine[],
    changes: readonly HeadingChange[]
): LineEdit[] | null {
    const edits: LineEdit[] = [];
    for (const change of changes) {
        const dl = scanned[change.line];
        if (!MarkdownParser.isHeading(dl) || dl.parsed.level !== change.from) return null;
        const edit = buildLineEdit(lines, scanned, change.line, change.to);
        if (edit) edits.push(edit);
    }
    return edits;
}

export function readLines(editor: Editor): string[] {
    const lines: string[] = [];
    const count = editor.lineCount();
    for (let i = 0; i < count; i++) lines.push(editor.getLine(i));
    return lines;
}

function isHighSurrogate(code: number): boolean {
    return code >= 0xD800 && code <= 0xDBFF;
}

function toEditorChange(editor: Editor, edit: LineEdit): EditorChange {
    if (edit.fromLine === edit.toLine) {
        // Replace only the part that differs so the cursor inside the line text is not disturbed.
        const a = edit.before;
        const b = edit.text;
        const max = Math.min(a.length, b.length);
        let prefix = 0;
        while (prefix < max && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
        if (prefix > 0 && isHighSurrogate(a.charCodeAt(prefix - 1))) prefix--;
        let suffix = 0;
        while (suffix < max - prefix && a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)) suffix++;
        if (suffix > 0 && isHighSurrogate(a.charCodeAt(a.length - suffix - 1))) suffix--;
        return {
            from: { line: edit.fromLine, ch: prefix },
            to: { line: edit.fromLine, ch: a.length - suffix },
            text: b.slice(prefix, b.length - suffix)
        };
    }
    return {
        from: { line: edit.fromLine, ch: 0 },
        to: { line: edit.toLine, ch: editor.getLine(edit.toLine).length },
        text: edit.text
    };
}

/**
 * Apply edits as ONE editor transaction (one undo step, cursors and multiple selections preserved).
 * Returns false, changing nothing, when the document no longer matches what the edits were planned
 * against, or when there is nothing to do.
 */
export function applyLineEdits(editor: Editor, edits: readonly LineEdit[]): boolean {
    if (edits.length === 0) return false;
    const lineCount = editor.lineCount();
    for (const edit of edits) {
        if (edit.fromLine < 0 || edit.toLine >= lineCount) return false;
        const parts: string[] = [];
        for (let i = edit.fromLine; i <= edit.toLine; i++) parts.push(editor.getLine(i));
        if (parts.join('\n') !== edit.before) return false;
    }

    const changes = edits.map(edit => toEditorChange(editor, edit));
    if (typeof editor.transaction === 'function') {
        editor.transaction({ changes });
        return true;
    }
    // Editors without transactions: apply bottom-up so earlier changes do not shift later ones.
    const ordered = changes.slice().sort((x, y) => y.from.line - x.from.line || y.from.ch - x.from.ch);
    for (const change of ordered) editor.replaceRange(change.text, change.from, change.to);
    return true;
}

/**
 * Apply heading level changes to the editor as one transaction. Returns false, changing nothing, if the
 * document no longer has a heading of level `from` at every change line.
 */
export function applyHeadingChanges(editor: Editor, changes: readonly HeadingChange[]): boolean {
    const lines = readLines(editor);
    const edits = buildChangeEdits(lines, MarkdownParser.scan(lines), changes);
    return edits !== null && applyLineEdits(editor, edits);
}
