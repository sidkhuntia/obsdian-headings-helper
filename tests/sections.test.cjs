'use strict';
// Run with: node --test tests/sections.test.cjs
// Bundles src/section-commands.ts with esbuild, replacing `obsidian` and `@codemirror/language`
// with small mocks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');

const OBSIDIAN_MOCK = `
const t = () => globalThis.__t;
exports.Notice = class { constructor(message) { t().notices.push(message); } };
exports.Plugin = class {};
exports.normalizePath = p => p.replace(/\\/+/g, '/').replace(/^\\//, '').replace(/\\/$/, '');
`;

const LANGUAGE_MOCK = `
const t = () => globalThis.__t;
exports.foldEffect = { of: v => ({ kind: 'fold', value: v }) };
exports.unfoldEffect = { of: v => ({ kind: 'unfold', value: v }) };
exports.foldedRanges = state => ({ between(from, to, cb) { state.folded.forEach(r => cb(r.from, r.to)); } });
exports.foldable = (state, from, to) => (t().foldable ? t().foldable(from, to) : null);
`;

let mod;
test.before(async () => {
    const virtual = (filter, contents) => ({
        name: 'virtual-' + filter.source,
        setup(b) {
            b.onResolve({ filter }, a => ({ path: a.path, namespace: 'virtual' }));
            b.onLoad({ filter: /.*/, namespace: 'virtual' }, a => (a.path === filter.source.replace(/[\\^$]/g, '') || filter.test(a.path)) ? { contents, loader: 'js' } : null);
        }
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sections-test-'));
    const outfile = path.join(dir, 'section-commands.cjs');
    await esbuild.build({
        entryPoints: [path.join(root, 'src', 'section-commands.ts')],
        bundle: true,
        platform: 'node',
        format: 'cjs',
        outfile,
        logLevel: 'silent',
        plugins: [
            virtual(/^obsidian$/, OBSIDIAN_MOCK),
            virtual(/^@codemirror\/language$/, LANGUAGE_MOCK),
        ]
    });
    mod = require(outfile);
    fs.rmSync(dir, { recursive: true, force: true });
});

/* ---------------- fakes ---------------- */

class FakeEditor {
    constructor(text, cursor = { line: 0, ch: 0 }) {
        this.text = text;
        this.cursor = cursor;
        this.folded = [];
        this.dispatched = [];
        this.selectionHead = 0;
    }
    getValue() { return this.text; }
    lineCount() { return this.text.split('\n').length; }
    getLine(n) { return this.text.split('\n')[n]; }
    getCursor() { return { ...this.cursor }; }
    setCursor(pos) { this.cursor = { line: pos.line, ch: pos.ch }; }
    offset(pos) {
        const lines = this.text.split('\n');
        let o = 0;
        for (let i = 0; i < pos.line; i++) o += lines[i].length + 1;
        return o + pos.ch;
    }
    replaceRange(replacement, from, to = from) {
        const a = this.offset(from);
        const b = this.offset(to);
        this.text = this.text.slice(0, a) + replacement + this.text.slice(b);
    }
    get cm() {
        const editor = this;
        const lines = this.text.split('\n');
        const starts = [];
        let o = 0;
        lines.forEach(l => { starts.push(o); o += l.length + 1; });
        return {
            state: {
                doc: {
                    lines: lines.length,
                    length: this.text.length,
                    line: n => ({ number: n, from: starts[n - 1], to: starts[n - 1] + lines[n - 1].length, text: lines[n - 1] })
                },
                selection: { main: { head: this.selectionHead } },
                folded: this.folded
            },
            dispatch(spec) {
                editor.dispatched.push(spec);
                for (const e of spec.effects || []) {
                    if (e.kind === 'fold') editor.folded.push(e.value);
                    else editor.folded = editor.folded.filter(r => !(r.from === e.value.from && r.to === e.value.to));
                }
                if (spec.selection) editor.selectionHead = spec.selection.anchor;
            }
        };
    }
}

function setup({ files = {}, createImpl } = {}) {
    globalThis.__t = { notices: [], foldable: null };
    const vaultFiles = new Map(Object.entries(files));
    const clipboard = [];
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async s => { clipboard.push(s); } } }, configurable: true });
    const commands = {};
    const plugin = {
        app: {
            workspace: { getActiveFile: () => ({ path: 'Notes/Source.md', basename: 'Source' }) },
            fileManager: {
                getNewFileParent: () => ({ path: 'Notes' }),
                generateMarkdownLink: (file, source, subpath = '') => `[[${file.basename}${subpath}]]`
            },
            vault: {
                getAbstractFileByPath: p => (vaultFiles.has(p) ? { path: p } : null),
                create: createImpl
                    ? async (p, d) => createImpl(p, d, vaultFiles)
                    : async (p, d) => {
                        if (vaultFiles.has(p)) throw new Error('File already exists.');
                        vaultFiles.set(p, d);
                        return { path: p, basename: path.basename(p, '.md') };
                    },
                read: async f => vaultFiles.get(f.path)
            }
        },
        addCommand(c) { commands[c.id] = c; }
    };
    mod.registerSectionCommands(plugin);
    const ctx = { file: { path: 'Notes/Source.md', basename: 'Source' } };
    return {
        commands, plugin, vaultFiles, clipboard, ctx,
        notices: () => globalThis.__t.notices,
        run: (id, editor) => commands[id].editorCallback(editor, ctx)
    };
}

const DOC = ['# Top', '', '## A', 'a body', '', '### A1', 'a1 body', '', '## B', 'b body', '', '## C', 'c body'].join('\n');
const lineOf = (text, needle) => text.split('\n').indexOf(needle);

/* ---------------- tests ---------------- */

test('registers every command with a unique id', () => {
    const { commands } = setup();
    for (const id of ['move-section-up', 'move-section-down', 'copy-heading-link', 'duplicate-section',
        'insert-sibling-heading', 'insert-child-heading', 'extract-section-to-note', 'expand-all-headings',
        'collapse-headings-level-1', 'collapse-headings-level-6']) {
        assert.ok(commands[id], id);
        assert.equal(typeof commands[id].editorCallback, 'function');
        assert.ok(commands[id].name);
    }
});

test('move down swaps a section (with its children) with the next sibling and keeps blank gaps', () => {
    const s = setup();
    const ed = new FakeEditor(DOC, { line: 3, ch: 2 });
    s.run('move-section-down', ed);
    assert.equal(ed.text, ['# Top', '', '## B', 'b body', '', '## A', 'a body', '', '### A1', 'a1 body', '', '## C', 'c body'].join('\n'));
    assert.deepEqual(ed.cursor, { line: 6, ch: 2 }); // still on "a body"
});

test('move up swaps with the previous sibling and the cursor follows the section', () => {
    const s = setup();
    const ed = new FakeEditor(DOC, { line: lineOf(DOC, '## C'), ch: 0 });
    s.run('move-section-up', ed);
    assert.equal(ed.text, ['# Top', '', '## A', 'a body', '', '### A1', 'a1 body', '', '## C', 'c body', '', '## B', 'b body'].join('\n'));
    assert.deepEqual(ed.cursor, { line: lineOf(ed.text, '## C'), ch: 0 });
});

test('move keeps the trailing newline of a document that ends with one', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n\n# B\ny\n', { line: 0, ch: 0 });
    s.run('move-section-down', ed);
    assert.equal(ed.text, '# B\ny\n\n# A\nx\n');
});

test('move does nothing without a sibling and never crosses the parent boundary', () => {
    const s = setup();
    const ed = new FakeEditor(DOC, { line: lineOf(DOC, '### A1'), ch: 0 });
    s.run('move-section-down', ed); // A1 is the last child of A; B is not its sibling
    s.run('move-section-up', ed);
    assert.equal(ed.text, DOC);
    assert.equal(s.notices().length, 2);

    const top = new FakeEditor(DOC, { line: 0, ch: 0 });
    s.run('move-section-up', top);
    assert.equal(top.text, DOC);
});

test('move reports when the cursor is before the first heading', () => {
    const s = setup();
    const ed = new FakeEditor('intro\n\n# A\nx\n\n# B\ny', { line: 0, ch: 0 });
    s.run('move-section-down', ed);
    assert.equal(ed.text, 'intro\n\n# A\nx\n\n# B\ny');
    assert.match(s.notices()[0], /cursor inside a section/);
});

test('headings inside code fences are not treated as sections', () => {
    const s = setup();
    const text = '# A\n```\n# not a heading\n```\n\n# B\nb';
    const ed = new FakeEditor(text, { line: 2, ch: 0 });
    s.run('move-section-down', ed);
    assert.equal(ed.text, '# B\nb\n\n# A\n```\n# not a heading\n```');
});

test('copy heading link uses the file, sanitises the subpath and writes to the clipboard', async () => {
    const s = setup();
    const ed = new FakeEditor('# Intro\n\n## Plan: [v2] #1 | **bold**\nbody', { line: 3, ch: 0 });
    s.run('copy-heading-link', ed);
    await new Promise(r => setImmediate(r));
    assert.deepEqual(s.clipboard, ['[[Source#Plan v2 1 bold]]']);
});

test('copy heading link without a current heading shows a notice', async () => {
    const s = setup();
    s.run('copy-heading-link', new FakeEditor('text\n# A', { line: 0, ch: 0 }));
    await new Promise(r => setImmediate(r));
    assert.deepEqual(s.clipboard, []);
    assert.equal(s.notices().length, 1);
});

test('duplicate section copies the whole subtree after it and renames the heading', () => {
    const s = setup();
    const ed = new FakeEditor(DOC, { line: lineOf(DOC, '## A'), ch: 0 });
    s.run('duplicate-section', ed);
    assert.equal(ed.text, ['# Top', '', '## A', 'a body', '', '### A1', 'a1 body', '', '## A copy', 'a body', '', '### A1', 'a1 body', '', '## B', 'b body', '', '## C', 'c body'].join('\n'));
    assert.deepEqual(ed.cursor, { line: lineOf(ed.text, '## A copy'), ch: 0 });
});

test('duplicate section at the end of a document without trailing newline keeps a blank separator', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx', { line: 1, ch: 0 });
    s.run('duplicate-section', ed);
    assert.equal(ed.text, '# A\nx\n\n# A copy\nx');
    assert.equal(ed.cursor.line, 3);
});

test('duplicate section at the end of a document with trailing newline', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n', { line: 0, ch: 0 });
    s.run('duplicate-section', ed);
    assert.equal(ed.text, '# A\nx\n\n# A copy\nx\n');
});

test('insert sibling goes after the whole subtree at the same level', () => {
    const s = setup();
    const ed = new FakeEditor(DOC, { line: lineOf(DOC, 'a body'), ch: 0 });
    s.run('insert-sibling-heading', ed);
    assert.equal(ed.text, ['# Top', '', '## A', 'a body', '', '### A1', 'a1 body', '', '## ', '', '## B', 'b body', '', '## C', 'c body'].join('\n'));
    assert.deepEqual(ed.cursor, { line: 8, ch: 3 });
});

test('insert child is one level deeper at the end of the section; level 6 is refused', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n\n## B\ny', { line: 0, ch: 0 });
    s.run('insert-child-heading', ed);
    assert.equal(ed.text, '# A\nx\n\n## B\ny\n\n## \n');
    assert.deepEqual(ed.cursor, { line: 6, ch: 3 });

    const deep = new FakeEditor('###### Deep\nz', { line: 0, ch: 0 });
    s.run('insert-child-heading', deep);
    assert.equal(deep.text, '###### Deep\nz');
    assert.match(s.notices().pop(), /level 6/);
});

test('insert sibling when the section is followed directly by another heading', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n# B', { line: 0, ch: 0 });
    s.run('insert-sibling-heading', ed);
    assert.equal(ed.text, '# A\nx\n\n# \n\n# B');
});

/* ---------------- extract ---------------- */

const EXTRACT_DOC = '# Top\n\n## Plan: Q1?\nline 1\n\n### Sub\nline 2\n\n## Next\nend';

test('extract writes a new note with the section and replaces it with a link', async () => {
    const s = setup();
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    await s.commands['extract-section-to-note'].editorCallback(ed, s.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(s.vaultFiles.get('Notes/Plan Q1.md'), '## Plan: Q1?\nline 1\n\n### Sub\nline 2\n');
    assert.equal(ed.text, '# Top\n\n[[Plan Q1]]\n\n## Next\nend');
});

test('extract never overwrites: an existing note name gets a numbered name', async () => {
    const s = setup({ files: { 'Notes/Plan Q1.md': 'precious' } });
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    s.run('extract-section-to-note', ed);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(s.vaultFiles.get('Notes/Plan Q1.md'), 'precious');
    assert.ok(s.vaultFiles.get('Notes/Plan Q1 2.md').startsWith('## Plan: Q1?'));
    assert.match(ed.text, /\[\[Plan Q1 2\]\]/);
});

test('extract survives losing a create race (create throws "already exists")', async () => {
    let first = true;
    const s = setup({
        createImpl: async (p, d, files) => {
            if (first) { first = false; throw new Error('File already exists.'); }
            files.set(p, d);
            return { path: p, basename: path.basename(p, '.md') };
        }
    });
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    s.run('extract-section-to-note', ed);
    await new Promise(r => setTimeout(r, 5));
    assert.ok(s.vaultFiles.has('Notes/Plan Q1 2.md'));
    assert.match(ed.text, /\[\[Plan Q1 2\]\]/);
});

test('extract leaves the source untouched when note creation fails', async () => {
    const s = setup({ createImpl: async () => { throw new Error('disk full'); } });
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    await s.commands['extract-section-to-note'].editorCallback(ed, s.ctx);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(ed.text, EXTRACT_DOC);
    assert.match(s.notices().pop(), /source was not changed/);
});

test('extract keeps the section when the source changed while the note was being created', async () => {
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    const s = setup({
        createImpl: async (p, d, files) => {
            ed.text = ed.text.replace('line 1', 'line 1 edited by user');
            files.set(p, d);
            return { path: p, basename: path.basename(p, '.md') };
        }
    });
    s.run('extract-section-to-note', ed);
    await new Promise(r => setTimeout(r, 5));
    assert.match(ed.text, /line 1 edited by user/);
    assert.ok(!ed.text.includes('[['));
    assert.ok(s.vaultFiles.has('Notes/Plan Q1.md')); // the copy is kept, nothing lost
    assert.match(s.notices().pop(), /changed while extracting/);
});

test('extract still removes the section when only text above it changed during the await', async () => {
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    const s = setup({
        createImpl: async (p, d, files) => {
            ed.text = '# Added line above\n' + ed.text;
            files.set(p, d);
            return { path: p, basename: path.basename(p, '.md') };
        }
    });
    s.run('extract-section-to-note', ed);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(ed.text, '# Added line above\n# Top\n\n[[Plan Q1]]\n\n## Next\nend');
});

test('extract keeps the section when the active file switched during the await', async () => {
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    const s = setup();
    s.ctx.file = { path: 'Notes/Source.md', basename: 'Source' };
    const original = s.plugin.app.vault.create;
    s.plugin.app.vault.create = async (p, d) => {
        s.ctx.file = { path: 'Notes/Other.md', basename: 'Other' };
        return original(p, d);
    };
    await s.commands['extract-section-to-note'].editorCallback(ed, s.ctx);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(ed.text, EXTRACT_DOC);
});

test('extract refuses (and keeps the source) if the written note does not match', async () => {
    const s = setup({
        createImpl: async (p, d, files) => { files.set(p, d + 'garbage'); return { path: p, basename: path.basename(p, '.md') }; }
    });
    const ed = new FakeEditor(EXTRACT_DOC, { line: 3, ch: 0 });
    s.run('extract-section-to-note', ed);
    await new Promise(r => setTimeout(r, 5));
    assert.equal(ed.text, EXTRACT_DOC);
});

/* ---------------- folding ---------------- */

test('collapse headings at a level folds exactly those sections (fallback range excludes trailing blanks)', () => {
    const s = setup();
    const ed = new FakeEditor(DOC, { line: 0, ch: 0 });
    s.run('collapse-headings-level-2', ed);
    const lines = DOC.split('\n');
    const off = n => lines.slice(0, n).join('\n').length + (n ? 1 : 0);
    const end = n => off(n) + lines[n].length;
    assert.deepEqual(ed.folded, [
        { from: end(2), to: end(6) }, // ## A .. "a1 body"
        { from: end(8), to: end(9) }, // ## B .. "b body"
        { from: end(11), to: end(12) } // ## C .. "c body"
    ]);
});

test('collapse prefers the editor fold service and skips already folded headings', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n\n# B\ny', { line: 0, ch: 0 });
    // The editor's fold service answers for "# A" (and only there); "# B" falls back to the section range.
    globalThis.__t.foldable = from => (from === 0 ? { from: 3, to: 5 } : null);
    ed.folded.push({ from: 3, to: 5 });
    s.run('collapse-headings-level-1', ed);
    assert.deepEqual(ed.folded.slice(1), [{ from: 10, to: 12 }]); // A skipped (already folded), B folded
});

test('collapse moves a cursor that would be hidden onto the folded heading', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n\n# B\ny', { line: 1, ch: 0 });
    ed.selectionHead = 4; // inside "x"
    s.run('collapse-headings-level-1', ed);
    assert.equal(ed.selectionHead, 3);
});

test('collapse reports when there is nothing to fold at that level', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx', { line: 0, ch: 0 });
    s.run('collapse-headings-level-3', ed);
    assert.deepEqual(ed.folded, []);
    assert.match(s.notices().pop(), /No headings to collapse at level 3/);
});

test('expand all unfolds only ranges that start at a heading line', () => {
    const s = setup();
    const ed = new FakeEditor('# A\nx\n\n- item\n  child\n\n# B\ny', { line: 0, ch: 0 });
    ed.folded.push({ from: 3, to: 5 }, { from: 11, to: 21 }); // heading fold, list fold
    s.run('expand-all-headings', ed);
    assert.deepEqual(ed.folded, [{ from: 11, to: 21 }]);
});
