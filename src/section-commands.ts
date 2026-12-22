import { App, Editor, MarkdownFileInfo, MarkdownView, Notice, Plugin, TFile, normalizePath } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { foldable, foldedRanges, foldEffect, unfoldEffect } from '@codemirror/language';
import { getOutline, sectionEnd } from './outline';

type Heading = ReturnType<typeof getOutline>[number];
type CommandContext = MarkdownView | MarkdownFileInfo;

interface Doc {
    lines: string[];
    headings: Heading[];
}

interface Section {
    index: number;
    heading: Heading;
    /** First line (the heading line), zero based. */
    start: number;
    /** Exclusive end line, includes trailing blank lines. */
    end: number;
    /** Number of blank lines at the end of [start, end). Never counts the heading line. */
    trailing: number;
}

const MAX_LEVEL = 6;
const MAX_UNIQUE_NAME_ATTEMPTS = 200;

/* ------------------------------------------------------------------ */
/* Pure helpers                                                         */
/* ------------------------------------------------------------------ */

function readDoc(editor: Editor): Doc {
    const text = editor.getValue();
    return { lines: text.split('\n'), headings: getOutline(text) };
}

function currentIndex(doc: Doc, line: number): number {
    let found = -1;
    for (let i = 0; i < doc.headings.length; i++) {
        if (doc.headings[i].line <= line) found = i;
        else break;
    }
    return found;
}

function sectionAt(doc: Doc, index: number): Section {
    const heading = doc.headings[index];
    const total = doc.lines.length;
    let end = sectionEnd(doc.headings, index, total);
    end = Math.min(Math.max(end, heading.line + 1), total);
    let trailing = 0;
    while (end - trailing - 1 > heading.line && doc.lines[end - trailing - 1].trim() === '') trailing++;
    return { index, heading, start: heading.line, end, trailing };
}

function contentLines(doc: Doc, s: Section): string[] {
    return doc.lines.slice(s.start, s.end - s.trailing);
}

function trailingLines(doc: Doc, s: Section): string[] {
    return doc.lines.slice(s.end - s.trailing, s.end);
}

/** Nearest previous (-1) or next (+1) heading at the same level under the same parent, or -1. */
function findSibling(doc: Doc, index: number, dir: -1 | 1): number {
    const level = doc.headings[index].level;
    for (let i = index + dir; i >= 0 && i < doc.headings.length; i += dir) {
        const l = doc.headings[i].level;
        if (l < level) return -1;
        if (l === level) return i;
    }
    return -1;
}

/**
 * Replace the whole lines [start, end) with `newLines`. Positions are expressed as if the
 * document were `lines.join('\n')`, so start === end === lines.length appends at the end.
 */
function replaceLines(editor: Editor, lines: string[], start: number, end: number, newLines: string[]): void {
    const total = lines.length;
    const lastLine = total - 1;
    if (start >= total) {
        const at = { line: lastLine, ch: lines[lastLine].length };
        editor.replaceRange('\n' + newLines.join('\n'), at, at);
    } else if (end >= total) {
        editor.replaceRange(
            newLines.join('\n'),
            { line: start, ch: 0 },
            { line: lastLine, ch: lines[lastLine].length }
        );
    } else {
        editor.replaceRange(
            newLines.length ? newLines.join('\n') + '\n' : '',
            { line: start, ch: 0 },
            { line: end, ch: 0 }
        );
    }
}

function blanks(n: number): string[] {
    return new Array<string>(n).fill('');
}

/** Text Obsidian uses to match a heading inside a link subpath. */
function headingSubpath(title: string): string {
    return title
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/~~(.+?)~~/g, '$1')
        .replace(/==(.+?)==/g, '$1')
        .replace(/`(.+?)`/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        .replace(/\[\[|\]\]|%%|[[\]#|^:\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function sanitizeFileName(title: string): string {
    const name = title
        .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+|[.\s]+$/g, '')
        .slice(0, 100)
        .replace(/[.\s]+$/g, '');
    return name || 'Untitled section';
}

function withCopySuffix(line: string): string {
    const atx = /^(\s{0,3}#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/.exec(line);
    if (atx) return `${atx[1]}${atx[2]} copy${atx[3] ?? ''}`;
    return `${line} copy`;
}

/** Locate `block` in `lines`: at `hint` if it still matches, otherwise only if it occurs exactly once. */
function locateBlock(lines: string[], block: string[], hint: number): number {
    const matchesAt = (at: number): boolean => {
        if (at < 0 || at + block.length > lines.length) return false;
        for (let i = 0; i < block.length; i++) if (lines[at + i] !== block[i]) return false;
        return true;
    };
    if (matchesAt(hint)) return hint;
    let found = -1;
    for (let i = 0; i + block.length <= lines.length; i++) {
        if (matchesAt(i)) {
            if (found !== -1) return -1;
            found = i;
        }
    }
    return found;
}

/* ------------------------------------------------------------------ */
/* Editor commands                                                      */
/* ------------------------------------------------------------------ */

function withSection(editor: Editor, action: (doc: Doc, section: Section, cursorLine: number, cursorCh: number) => void): void {
    const doc = readDoc(editor);
    const cursor = editor.getCursor('head');
    const index = currentIndex(doc, cursor.line);
    if (index < 0) {
        new Notice('Place the cursor inside a section first.');
        return;
    }
    action(doc, sectionAt(doc, index), cursor.line, cursor.ch);
}

function moveSection(editor: Editor, dir: -1 | 1): void {
    withSection(editor, (doc, cur, cursorLine, cursorCh) => {
        const siblingIndex = findSibling(doc, cur.index, dir);
        if (siblingIndex < 0) {
            new Notice(dir < 0 ? 'No previous sibling section to swap with.' : 'No next sibling section to swap with.');
            return;
        }
        const sibling = sectionAt(doc, siblingIndex);
        const first = dir < 0 ? sibling : cur;
        const second = dir < 0 ? cur : sibling;
        if (first.end !== second.start) {
            new Notice('Sections are not adjacent; nothing moved.');
            return;
        }
        const firstBody = contentLines(doc, first);
        const secondBody = contentLines(doc, second);
        const firstGap = trailingLines(doc, first);
        const secondGap = trailingLines(doc, second);
        // Swap the bodies but keep the blank-line gaps where they were.
        const result = [...secondBody, ...firstGap, ...firstBody, ...secondGap];
        replaceLines(editor, doc.lines, first.start, second.end, result);

        const curBodyLength = (dir < 0 ? secondBody : firstBody).length;
        const newStart = dir < 0 ? first.start : first.start + secondBody.length + firstGap.length;
        const offset = Math.min(cursorLine - cur.start, curBodyLength - 1);
        editor.setCursor({ line: newStart + offset, ch: cursorCh });
    });
}

async function copyHeadingLink(plugin: Plugin, editor: Editor, ctx: CommandContext): Promise<void> {
    const file = ctx?.file ?? plugin.app.workspace.getActiveFile();
    if (!file) {
        new Notice('No file to link to.');
        return;
    }
    const doc = readDoc(editor);
    const index = currentIndex(doc, editor.getCursor('head').line);
    if (index < 0) {
        new Notice('Place the cursor inside a section first.');
        return;
    }
    const subpath = headingSubpath(doc.headings[index].title);
    if (!subpath) {
        new Notice('This heading has no text to link to.');
        return;
    }
    const link = plugin.app.fileManager.generateMarkdownLink(file, '', '#' + subpath);
    try {
        await navigator.clipboard.writeText(link);
        new Notice(`Copied ${link}`);
    } catch {
        new Notice('Could not copy to the clipboard.');
    }
}

function duplicateSection(editor: Editor): void {
    withSection(editor, (doc, section) => {
        const body = contentLines(doc, section);
        const copy = [withCopySuffix(body[0]), ...body.slice(1), ...blanks(section.trailing)];
        const atEndWithoutGap = section.end >= doc.lines.length && section.trailing === 0;
        const insert = atEndWithoutGap ? ['', ...copy] : copy;
        replaceLines(editor, doc.lines, section.end, section.end, insert);
        editor.setCursor({ line: section.end + (atEndWithoutGap ? 1 : 0), ch: 0 });
    });
}

function insertHeading(editor: Editor, relation: 'sibling' | 'child'): void {
    withSection(editor, (doc, section) => {
        const level = section.heading.level + (relation === 'child' ? 1 : 0);
        if (level > MAX_LEVEL) {
            new Notice('Headings cannot go deeper than level 6.');
            return;
        }
        const marker = '#'.repeat(level) + ' ';
        const lead = section.trailing === 0 ? [''] : [];
        replaceLines(editor, doc.lines, section.end, section.end, [...lead, marker, '']);
        editor.setCursor({ line: section.end + lead.length, ch: marker.length });
    });
}

/* ------------------------------------------------------------------ */
/* Extract to new note                                                  */
/* ------------------------------------------------------------------ */

async function createUniqueNote(app: App, folderPath: string, baseName: string, data: string): Promise<TFile> {
    const prefix = folderPath && folderPath !== '/' ? folderPath + '/' : '';
    for (let n = 1; n <= MAX_UNIQUE_NAME_ATTEMPTS; n++) {
        const name = n === 1 ? baseName : `${baseName} ${n}`;
        const path = normalizePath(`${prefix}${name}.md`);
        if (app.vault.getAbstractFileByPath(path)) continue;
        try {
            // vault.create never overwrites; if we lost a race it throws and we try the next name.
            return await app.vault.create(path, data);
        } catch (e) {
            if (/already exists/i.test(String(e && (e as Error).message ? (e as Error).message : e))) continue;
            throw e;
        }
    }
    throw new Error('Could not find an unused note name.');
}

async function extractSection(plugin: Plugin, editor: Editor, ctx: CommandContext): Promise<void> {
    const getFile = (): TFile | null => ctx?.file ?? plugin.app.workspace.getActiveFile();
    const file = getFile();
    if (!file) {
        new Notice('No file to extract from.');
        return;
    }
    const doc = readDoc(editor);
    const index = currentIndex(doc, editor.getCursor('head').line);
    if (index < 0) {
        new Notice('Place the cursor inside a section first.');
        return;
    }
    const section = sectionAt(doc, index);
    const block = contentLines(doc, section);
    const data = block.join('\n') + '\n';
    const sourcePath = file.path;

    // 1. Write the new note first. Nothing in the source changes until it exists with the right content.
    let note: TFile;
    try {
        const parent = plugin.app.fileManager.getNewFileParent(sourcePath);
        note = await createUniqueNote(plugin.app, parent.path, sanitizeFileName(section.heading.title), data);
        const written = await plugin.app.vault.read(note);
        if (written.replace(/\r\n/g, '\n') !== data) {
            new Notice(`Extract stopped: "${note.path}" does not match the section. The source was not changed.`);
            return;
        }
    } catch (e) {
        new Notice(`Could not create the note; the source was not changed. ${(e as Error)?.message ?? ''}`.trim());
        return;
    }

    // 2. The editor may have changed during the awaits. Re-find the exact block before removing it.
    const after = getFile();
    const current = editor.getValue().split('\n');
    const at = after && after.path === sourcePath ? locateBlock(current, block, section.start) : -1;
    if (at < 0) {
        new Notice(`The section changed while extracting, so it was kept. Its copy is in "${note.path}".`);
        return;
    }
    const link = plugin.app.fileManager.generateMarkdownLink(note, sourcePath);
    replaceLines(editor, current, at, at + block.length, [link]);
    new Notice(`Extracted to ${note.path}`);
}

/* ------------------------------------------------------------------ */
/* Folding (CM6)                                                        */
/* ------------------------------------------------------------------ */

function getView(editor: Editor): EditorView | null {
    const cm = (editor as unknown as { cm?: EditorView }).cm;
    return cm && cm.state && typeof cm.dispatch === 'function' ? cm : null;
}

function foldHeadingsAtLevel(editor: Editor, level: number): void {
    const view = getView(editor);
    if (!view) {
        new Notice('Folding is not available in this view.');
        return;
    }
    const doc = readDoc(editor);
    const cmDoc = view.state.doc;
    if (cmDoc.lines !== doc.lines.length) {
        new Notice('The editor is out of sync; try again.');
        return;
    }
    const alreadyFolded = new Set<number>();
    foldedRanges(view.state).between(0, cmDoc.length, (from: number) => {
        alreadyFolded.add(from);
    });

    const ranges: { from: number; to: number }[] = [];
    doc.headings.forEach((heading, index) => {
        if (heading.level !== level) return;
        const line = cmDoc.line(heading.line + 1);
        let range = foldable(view.state, line.from, line.to);
        if (!range || range.to <= range.from) {
            const section = sectionAt(doc, index);
            const lastBodyLine = section.end - section.trailing - 1;
            if (lastBodyLine <= heading.line) return;
            range = { from: line.to, to: cmDoc.line(lastBodyLine + 1).to };
        }
        if (range.to > range.from && !alreadyFolded.has(range.from)) ranges.push(range);
    });
    if (!ranges.length) {
        new Notice(`No headings to collapse at level ${level}.`);
        return;
    }
    const head = view.state.selection.main.head;
    const hiding = ranges.find(r => head > r.from && head <= r.to);
    view.dispatch({
        effects: ranges.map(r => foldEffect.of(r)),
        ...(hiding ? { selection: { anchor: hiding.from } } : {})
    });
}

function expandAllHeadings(editor: Editor): void {
    const view = getView(editor);
    if (!view) {
        new Notice('Folding is not available in this view.');
        return;
    }
    const doc = readDoc(editor);
    const cmDoc = view.state.doc;
    if (cmDoc.lines !== doc.lines.length) {
        new Notice('The editor is out of sync; try again.');
        return;
    }
    const headingEnds = new Set<number>();
    for (const heading of doc.headings) headingEnds.add(cmDoc.line(heading.line + 1).to);
    const ranges: { from: number; to: number }[] = [];
    foldedRanges(view.state).between(0, cmDoc.length, (from: number, to: number) => {
        if (headingEnds.has(from)) ranges.push({ from, to });
    });
    if (!ranges.length) return;
    view.dispatch({ effects: ranges.map(r => unfoldEffect.of(r)) });
}

/* ------------------------------------------------------------------ */
/* Registration                                                         */
/* ------------------------------------------------------------------ */

export function registerSectionCommands(plugin: Plugin): void {
    plugin.addCommand({
        id: 'move-section-up',
        name: 'Move section up',
        icon: 'arrow-up',
        editorCallback: (editor: Editor) => moveSection(editor, -1)
    });
    plugin.addCommand({
        id: 'move-section-down',
        name: 'Move section down',
        icon: 'arrow-down',
        editorCallback: (editor: Editor) => moveSection(editor, 1)
    });
    plugin.addCommand({
        id: 'copy-heading-link',
        name: 'Copy link to current heading',
        icon: 'link',
        editorCallback: (editor: Editor, ctx: CommandContext) => {
            void copyHeadingLink(plugin, editor, ctx);
        }
    });
    plugin.addCommand({
        id: 'duplicate-section',
        name: 'Duplicate section',
        icon: 'copy',
        editorCallback: (editor: Editor) => duplicateSection(editor)
    });
    plugin.addCommand({
        id: 'insert-sibling-heading',
        name: 'Insert sibling heading after section',
        icon: 'plus',
        editorCallback: (editor: Editor) => insertHeading(editor, 'sibling')
    });
    plugin.addCommand({
        id: 'insert-child-heading',
        name: 'Insert child heading at end of section',
        icon: 'corner-down-right',
        editorCallback: (editor: Editor) => insertHeading(editor, 'child')
    });
    plugin.addCommand({
        id: 'extract-section-to-note',
        name: 'Extract section to new note',
        icon: 'file-output',
        editorCallback: (editor: Editor, ctx: CommandContext) => {
            extractSection(plugin, editor, ctx).catch(e => {
                new Notice(`Extract failed: ${(e as Error)?.message ?? e}`);
            });
        }
    });
    for (let level = 1; level <= MAX_LEVEL; level++) {
        plugin.addCommand({
            id: `collapse-headings-level-${level}`,
            name: `Collapse headings at level ${level}`,
            icon: 'chevrons-down-up',
            editorCallback: (editor: Editor) => foldHeadingsAtLevel(editor, level)
        });
    }
    plugin.addCommand({
        id: 'expand-all-headings',
        name: 'Expand all collapsed headings',
        icon: 'chevrons-up-down',
        editorCallback: (editor: Editor) => expandAllHeadings(editor)
    });
}
