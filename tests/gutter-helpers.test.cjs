const assert = require('node:assert/strict');
const test = require('node:test');
const bundle = require('esbuild').buildSync({
    entryPoints: ['src/types.ts'], bundle: true, platform: 'node', write: false
});
const types = { exports: {} };
new Function('module', 'exports', bundle.outputFiles[0].text)(types, types.exports);
const {
    DEFAULT_SETTINGS,
    isExcludedNodeName,
    isPathExcluded,
    nextInCycle,
    normalizeSettings,
    parseCycleOrder,
    readableTextColor
} = types.exports;

test('canvas exclusion is on by default', () => {
    assert.strictEqual(DEFAULT_SETTINGS.excludeCanvas, true);
    assert.strictEqual(normalizeSettings({}).excludeCanvas, true);
    assert.strictEqual(normalizeSettings({ excludeCanvas: false }).excludeCanvas, false);
});

test('normalizeSettings repairs old / invalid data without mutating input', () => {
    const raw = { badgeStyle: 'nope', badgeFontSize: 500, badgeOpacity: -1, levelColors: ['#fff', 'red', 5], excludedFiles: 'a\n b ' };
    const copy = JSON.stringify(raw);
    const s = normalizeSettings(raw);
    assert.strictEqual(JSON.stringify(raw), copy);
    assert.strictEqual(s.badgeStyle, 'text-only');
    assert.strictEqual(s.badgeFontSize, 24);
    assert.strictEqual(s.badgeOpacity, 0.2);
    assert.deepStrictEqual(s.levelColors, ['#fff', '', '', '', '', '']);
    assert.deepStrictEqual(s.excludedFiles, ['a', 'b']);
    assert.strictEqual(s.cycleOrder, '');
});

test('folder exclusion', () => {
    assert.ok(isPathExcluded('Templates/Daily.md', [], ['Templates']));
    assert.ok(isPathExcluded('templates/sub/x.md', [], ['Templates/']));
    assert.ok(!isPathExcluded('Templates.md', [], ['Templates']));
    assert.ok(!isPathExcluded('Other/Templates/x.md', [], ['Templates']));
    assert.ok(isPathExcluded('Archive/2024/x.md', [], ['Archive/**']));
    assert.ok(isPathExcluded('Projects/a/Notes/x.md', [], ['Projects/*/Notes']));
    assert.ok(!isPathExcluded('x.md', [], ['Templates']));
});

test('file exclusion', () => {
    assert.ok(isPathExcluded('Projects/Inbox.md', ['Projects/Inbox'], []));
    assert.ok(isPathExcluded('Projects/Inbox.md', ['Projects/Inbox.md'], []));
    assert.ok(isPathExcluded('deep/er/Scratch.md', ['scratch'], []));
    assert.ok(isPathExcluded('Daily/2024-01-01.md', ['Daily/2024-*'], []));
    assert.ok(!isPathExcluded('Projects/Inbox2.md', ['Inbox'], []));
    assert.ok(!isPathExcluded(null, ['Inbox'], ['Projects']));
});

test('cycle order parsing', () => {
    assert.deepStrictEqual(parseCycleOrder('').order, []);
    assert.deepStrictEqual(parseCycleOrder('H1, H2, H3, List, Text').order, ['H1', 'H2', 'H3', 'List', 'Text']);
    assert.deepStrictEqual(parseCycleOrder('h1 -> paragraph → bullet').order, ['H1', 'Text', 'List']);
    assert.deepStrictEqual(parseCycleOrder('H1,H1,H2').order, ['H1', 'H2']);
    assert.deepStrictEqual(parseCycleOrder('H1, H7, nope').invalid, ['H7', 'nope']);
});

test('nextInCycle', () => {
    const order = parseCycleOrder('H1, H2, List, Text').order;
    assert.strictEqual(nextInCycle(order, 'H1', 'cycle'), 'H2');
    assert.strictEqual(nextInCycle(order, 'Text', 'down'), 'H1');
    assert.strictEqual(nextInCycle(order, 'H1', 'up'), 'Text');
    assert.strictEqual(nextInCycle(order, 'H5', 'cycle'), 'H1');
    assert.strictEqual(nextInCycle([], 'H3', 'cycle'), 'H3');
});

test('code / frontmatter node names are excluded, inline code is not', () => {
    for (const n of ['hmd-indented-code_inline-code', 'comment_formatting_header', 'comment', 'HyperMD-codeblock_HyperMD-codeblock-bg', 'hmd-codeblock', 'FencedCode', 'CodeBlock', 'CodeText', 'hmd-frontmatter', 'HyperMD-frontmatter', 'formatting-code-block_hmd-codeblock']) {
        assert.ok(isExcludedNodeName(n), n);
    }
    for (const n of ['Document', 'HyperMD-header_HyperMD-header-1', 'formatting-header_header-2', 'inline-code', 'formatting-code', 'HyperMD-list-line']) {
        assert.ok(!isExcludedNodeName(n), n);
    }
});

test('readableTextColor', () => {
    assert.strictEqual(readableTextColor('#ffffff'), '#000000');
    assert.strictEqual(readableTextColor('#000'), '#ffffff');
    assert.strictEqual(readableTextColor('#3b82f6'), '#000000');
});
