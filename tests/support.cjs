'use strict';
/**
 * Shared test harness (not a test file): bundles the TypeScript sources with esbuild, stubs the
 * `obsidian` module and provides a fake Editor with transaction/undo bookkeeping.
 */
const { buildSync } = require('esbuild');
const { createRequire } = require('node:module');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function loadSources() {
    const bundle = buildSync({
        stdin: {
            contents: [
                "export * from './src/types';",
                "export * from './src/parser';",
                "export * from './src/outline';",
                "export * from './src/hierarchy-checker';",
                "export * from './src/heading-operations';"
            ].join('\n'),
            resolveDir: root,
            sourcefile: 'entry.ts',
            loader: 'ts'
        },
        platform: 'node',
        format: 'cjs',
        bundle: true,
        packages: 'external',
        write: false
    });

    const notices = [];
    class Notice {
        constructor(message, duration) {
            this.message = message;
            this.duration = duration;
            this.hidden = false;
            notices.push(this);
        }
        hide() { this.hidden = true; }
    }
    const modals = [];
    function fakeEl(tag) {
        return {
            tag,
            texts: [],
            children: [],
            style: {},
            setText(text) { this.texts.push(text); },
            empty() { this.children.length = 0; this.texts.length = 0; },
            createEl(childTag, info) {
                const child = fakeEl(childTag);
                child.texts.push(typeof info === 'string' ? info : (info && info.text) || '');
                this.children.push(child);
                return child;
            },
            createDiv(info) { return this.createEl('div', info); },
            createSpan(info) { return this.createEl('span', info); }
        };
    }
    class Modal {
        constructor(app) {
            this.app = app;
            this.titleEl = fakeEl('title');
            this.contentEl = fakeEl('content');
            this.settings = [];
            this.closed = false;
            modals.push(this);
        }
        open() { this.onOpen(); }
        close() { this.closed = true; this.onClose(); }
    }
    class Setting {
        constructor(containerEl) {
            this.buttons = [];
            const modal = modals[modals.length - 1];
            if (modal && modal.contentEl === containerEl) modal.settings.push(this);
        }
        addButton(callback) {
            const button = {
                text: '',
                cta: false,
                setButtonText(text) { this.text = text; return this; },
                setCta() { this.cta = true; return this; },
                onClick(fn) { this.click = fn; return this; }
            };
            callback(button);
            this.buttons.push(button);
            return this;
        }
    }
    const obsidian = { Notice, Modal, Setting, Plugin: class {} };

    const entry = { exports: {} };
    const localRequire = createRequire(path.join(root, 'main.js'));
    const load = name => (name === 'obsidian' ? obsidian : localRequire(name));
    new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(entry, entry.exports, load);
    return { src: entry.exports, notices, modals };
}

/* ---- DOM-ish fragment stub so warning buttons can be clicked ---- */

function makeElement(tag, info) {
    const options = typeof info === 'string' ? { text: info } : (info || {});
    return {
        tag,
        text: options.text || '',
        children: [],
        listeners: {},
        addEventListener(type, fn) { this.listeners[type] = fn; },
        click() { this.listeners.click(); }
    };
}

function installFragments() {
    globalThis.createFragment = callback => {
        const fragment = {
            children: [],
            createDiv(info) { const el = makeElement('div', info); this.children.push(el); return el; },
            createEl(tag, info) { const el = makeElement(tag, info); this.children.push(el); return el; }
        };
        if (callback) callback(fragment);
        return fragment;
    };
}

function removeFragments() {
    delete globalThis.createFragment;
}

/** Text of a notice, whether it is a plain string or a fragment. */
function noticeText(notice) {
    const message = notice.message;
    if (typeof message === 'string') return message;
    return message.children.filter(c => c.tag === 'div').map(c => c.text).join(' ');
}

function noticeButton(notice) {
    const message = notice.message;
    if (typeof message === 'string') return null;
    return message.children.find(c => c.tag === 'button') || null;
}

/* ---- Fake editor ---- */

function pos(line, ch) { return { line, ch }; }

class FakeEditor {
    /**
     * @param {string} text
     * @param {Array<{anchor:{line:number,ch:number}, head:{line:number,ch:number}}>} [selections]
     */
    constructor(text, selections) {
        this.text = text;
        this.selections = (selections || [{ anchor: pos(0, 0), head: pos(0, 0) }])
            .map(s => ({ anchor: this.toOffset(s.anchor), head: this.toOffset(s.head) }));
        this.transactions = 0;
        this.replaces = 0;
        /** One entry per undoable step, holding the text before the step. */
        this.undoStack = [];
    }

    static caret(line, ch = 0) { return { anchor: pos(line, ch), head: pos(line, ch) }; }
    static range(a, b) { return { anchor: a, head: b }; }

    get lines() { return this.text.split('\n'); }
    lineCount() { return this.lines.length; }
    getLine(n) { return this.lines[n]; }
    getValue() { return this.text; }

    toOffset(p) {
        const lines = this.lines;
        let offset = 0;
        for (let i = 0; i < p.line; i++) offset += lines[i].length + 1;
        return offset + p.ch;
    }

    toPos(offset) {
        const lines = this.lines;
        let remaining = offset;
        for (let i = 0; i < lines.length; i++) {
            if (remaining <= lines[i].length) return pos(i, remaining);
            remaining -= lines[i].length + 1;
        }
        return pos(lines.length - 1, lines[lines.length - 1].length);
    }

    listSelections() {
        return this.selections.map(s => ({ anchor: this.toPos(s.anchor), head: this.toPos(s.head) }));
    }

    getCursor() { return this.toPos(this.selections[0].head); }

    replaceRange(text, from, to) {
        this.replaces++;
        this.apply([{ from, to: to || from, text }]);
    }

    transaction(tx) {
        this.transactions++;
        this.apply(tx.changes || []);
    }

    apply(changes) {
        this.undoStack.push(this.text);
        const edits = changes
            .map(c => ({ from: this.toOffset(c.from), to: this.toOffset(c.to || c.from), text: c.text }))
            .sort((a, b) => b.from - a.from);
        // Selection mapping in original coordinates: positions inside a replaced range move to its start.
        const mapped = this.selections.map(s => ({ anchor: this.mapThrough(s.anchor, edits), head: this.mapThrough(s.head, edits) }));
        let next = this.text;
        for (const e of edits) next = next.slice(0, e.from) + e.text + next.slice(e.to);
        this.text = next;
        this.selections = mapped;
    }

    mapThrough(offset, edits) {
        let shift = 0;
        for (const e of edits.slice().reverse()) {
            if (offset >= e.to) shift += e.text.length - (e.to - e.from);
            else if (offset > e.from) return e.from + shift;
        }
        return offset + shift;
    }

    undo() {
        const previous = this.undoStack.pop();
        if (previous !== undefined) this.text = previous;
    }
}

module.exports = {
    loadSources,
    installFragments,
    removeFragments,
    noticeText,
    noticeButton,
    FakeEditor,
    pos
};
