'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    loadSources, installFragments, removeFragments, noticeText, noticeButton, FakeEditor, pos
} = require('./support.cjs');

const { src, notices } = loadSources();
const { HeadingOperations, HeadingLevel, DEFAULT_SETTINGS } = src;

const APP = {};

function settings(overrides) {
    return Object.assign({}, DEFAULT_SETTINGS, overrides || {});
}

function ops(overrides, options) {
    return new HeadingOperations(settings(overrides), APP, options);
}

function caret(line, ch) { return FakeEditor.caret(line, ch); }

test.beforeEach(() => {
    notices.length = 0;
    installFragments();
});

test.afterEach(() => {
    removeFragments();
});

/* ---------------------------------------------------------------- */
/* Built-in cycling                                                   */
/* ---------------------------------------------------------------- */

test('cycle demotes a heading and leaves paragraphs alone', async () => {
    const editor = new FakeEditor('# One\nplain\n## Two', [FakeEditor.range(pos(0, 0), pos(2, 0))]);
    await ops().cycleHeading(editor, 'cycle');
    assert.equal(editor.text, '## One\nplain\n### Two');
});

test('H6 becomes a paragraph when wrapping, and stays H6 otherwise', async () => {
    const wrapped = new FakeEditor('###### Six');
    await ops({ wrapAfterH6: true }).cycleHeading(wrapped, 'down');
    assert.equal(wrapped.text, 'Six');

    const stuck = new FakeEditor('###### Six');
    await ops({ wrapAfterH6: false }).cycleHeading(stuck, 'down');
    assert.equal(stuck.text, '###### Six');
});

test('up promotes and stops at H1', async () => {
    const editor = new FakeEditor('## Two', [caret(0)]);
    const operations = ops();
    await operations.cycleHeading(editor, 'up');
    assert.equal(editor.text, '# Two');
    await operations.cycleHeading(editor, 'up');
    assert.equal(editor.text, '# Two');
});

test('cycling is disabled by the setting', async () => {
    const editor = new FakeEditor('# One');
    await ops({ enableCycling: false }).cycleHeading(editor, 'cycle');
    assert.equal(editor.text, '# One');
});

test('min and max level constrain cycling', async () => {
    const editor = new FakeEditor('### Three');
    await ops({ maxLevel: 3, wrapAfterH6: false }).cycleHeading(editor, 'down');
    assert.equal(editor.text, '### Three');
});

test('list item headings keep their list marker', async () => {
    const editor = new FakeEditor('  - ## Item');
    await ops().cycleHeading(editor, 'down');
    assert.equal(editor.text, '  - ### Item');
});

test('# lines inside code fences and front matter are never cycled', async () => {
    const text = ['---', '# yaml', '---', '# Real', '```sh', '# shell comment', '```'].join('\n');
    const editor = new FakeEditor(text, [FakeEditor.range(pos(0, 0), pos(6, 3))]);
    await ops().cycleHeading(editor, 'cycle');
    assert.equal(editor.text, ['---', '# yaml', '---', '## Real', '```sh', '# shell comment', '```'].join('\n'));
});

test('a setext heading is converted to an ATX heading in one edit', async () => {
    const editor = new FakeEditor('Title\n=====\nbody', [caret(0)]);
    await ops().cycleHeading(editor, 'down');
    assert.equal(editor.text, '## Title\nbody');
    assert.equal(editor.transactions, 1);
});

/* ---------------------------------------------------------------- */
/* One undo step, multiple cursors                                    */
/* ---------------------------------------------------------------- */

test('a bulk edit is a single transaction and a single undo step', async () => {
    const text = ['# A', '## B', '### C', '#### D'].join('\n');
    const editor = new FakeEditor(text, [FakeEditor.range(pos(0, 0), pos(3, 6))]);
    await ops({ checkHierarchy: false }).cycleHeading(editor, 'down');
    assert.equal(editor.text, ['## A', '### B', '#### C', '##### D'].join('\n'));
    assert.equal(editor.transactions, 1);
    assert.equal(editor.replaces, 0);
    assert.equal(editor.undoStack.length, 1);
    editor.undo();
    assert.equal(editor.text, text);
});

test('multiple cursors change every line in one transaction', async () => {
    const editor = new FakeEditor('# A\ntext\n## B\ntext\n### C', [caret(0, 1), caret(2, 2), caret(4, 4)]);
    await ops({ checkHierarchy: false }).cycleHeading(editor, 'down');
    assert.equal(editor.text, '## A\ntext\n### B\ntext\n#### C');
    assert.equal(editor.transactions, 1);
});

test('several cursors on one line, or overlapping selections, cycle that line once', async () => {
    const editor = new FakeEditor('# A\n# B', [
        caret(0, 0), caret(0, 2),
        FakeEditor.range(pos(0, 0), pos(1, 1)),
        FakeEditor.range(pos(1, 0), pos(1, 3))
    ]);
    await ops({ checkHierarchy: false }).cycleHeading(editor, 'down');
    assert.equal(editor.text, '## A\n## B');
    assert.equal(editor.transactions, 1);
});

test('the cursor stays where it was relative to the heading text', async () => {
    const editor = new FakeEditor('# Title', [caret(0, 7)]);
    await ops().cycleHeading(editor, 'down');
    assert.equal(editor.text, '## Title');
    assert.deepEqual(editor.getCursor(), pos(0, 8));
});

test('setHeadingLevel on a selection is one transaction', async () => {
    const editor = new FakeEditor('# A\n## B\ntext\n### C', [FakeEditor.range(pos(0, 0), pos(3, 5))]);
    await ops({ checkHierarchy: false }).setHeadingLevel(editor, HeadingLevel.H4);
    assert.equal(editor.text, '#### A\n#### B\ntext\n#### C');
    assert.equal(editor.transactions, 1);
});

test('batchTransform is one transaction, converts any line and skips code', () => {
    const editor = new FakeEditor('a\nb\n```\nc\n```\nd');
    ops().batchTransform(editor, [1, 2, 4, 6, 6], HeadingLevel.H2);
    assert.equal(editor.text, '## a\n## b\n```\nc\n```\n## d');
    assert.equal(editor.transactions, 1);
});

/* ---------------------------------------------------------------- */
/* setHeadingLevel                                                    */
/* ---------------------------------------------------------------- */

test('setHeadingLevel with a one based line number only touches real headings', async () => {
    const editor = new FakeEditor('# A\nplain\n```\n# code\n```');
    const operations = ops();
    await operations.setHeadingLevel(editor, HeadingLevel.H3, 1);
    await operations.setHeadingLevel(editor, HeadingLevel.H3, 2);
    await operations.setHeadingLevel(editor, HeadingLevel.H3, 4);
    assert.equal(editor.text, '### A\nplain\n```\n# code\n```');
});

test('setHeadingLevel works without an App', async () => {
    const editor = new FakeEditor('# A');
    await new HeadingOperations(settings()).setHeadingLevel(editor, HeadingLevel.Paragraph, 1);
    assert.equal(editor.text, 'A');
});

/* ---------------------------------------------------------------- */
/* Custom cycle order                                                 */
/* ---------------------------------------------------------------- */

test('an empty cycleOrder keeps the built-in behaviour', async () => {
    for (const cycleOrder of ['', '   ', 'nonsense, words']) {
        const editor = new FakeEditor('# A\nplain\n- item');
        editor.selections = [{ anchor: 0, head: editor.text.length }];
        await ops({ cycleOrder }).cycleHeading(editor, 'cycle');
        assert.equal(editor.text, '## A\nplain\n- item', JSON.stringify(cycleOrder));
    }
});

test('a custom order cycles headings, list items and text', async () => {
    const order = 'H1,H2,H3,List,Text';
    const operations = ops({ cycleOrder: order });
    const editor = new FakeEditor('# A', [caret(0)]);
    const seen = [];
    for (let i = 0; i < 6; i++) {
        await operations.cycleHeading(editor, 'cycle');
        seen.push(editor.text);
    }
    assert.deepEqual(seen, ['## A', '### A', '- A', 'A', '# A', '## A']);
});

test('a custom order moves backwards with "up" and wraps', async () => {
    const operations = ops({ cycleOrder: 'H1, H2, List, Text' });
    const editor = new FakeEditor('# A', [caret(0)]);
    await operations.cycleHeading(editor, 'up');
    assert.equal(editor.text, 'A');
    await operations.cycleHeading(editor, 'up');
    assert.equal(editor.text, '- A');
    await operations.cycleHeading(editor, 'down');
    assert.equal(editor.text, 'A');
});

test('custom order only touches plain and list lines that are part of the order', async () => {
    const text = '- item\nplain\n\n# H';
    const withText = new FakeEditor(text, [FakeEditor.range(pos(0, 0), pos(3, 3))]);
    await ops({ cycleOrder: 'H1,List,Text', checkHierarchy: false }).cycleHeading(withText, 'cycle');
    // list -> text, plain -> H1, blank untouched, H1 -> List
    assert.equal(withText.text, 'item\n# plain\n\n- H');

    const headingsOnly = new FakeEditor(text, [FakeEditor.range(pos(0, 0), pos(3, 3))]);
    await ops({ cycleOrder: 'H1,H2', checkHierarchy: false }).cycleHeading(headingsOnly, 'cycle');
    assert.equal(headingsOnly.text, '- item\nplain\n\n## H');
});

test('a heading outside the custom order moves to its first entry', async () => {
    const editor = new FakeEditor('##### Five');
    await ops({ cycleOrder: 'H2,H3' }).cycleHeading(editor, 'cycle');
    assert.equal(editor.text, '## Five');
});

test('custom order ignores Wrap after H6 and works inside list items', async () => {
    const editor = new FakeEditor('###### Six\n  - ## Item', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    await ops({ cycleOrder: 'H2,H6,Text', wrapAfterH6: false }).cycleHeading(editor, 'cycle');
    assert.equal(editor.text, 'Six\n  - ###### Item');
});

test('custom order does not cycle code fences and removes the list marker for text', async () => {
    const editor = new FakeEditor('```\n- not a list\n```\n- real', [FakeEditor.range(pos(0, 0), pos(3, 6))]);
    await ops({ cycleOrder: 'List,Text' }).cycleHeading(editor, 'cycle');
    assert.equal(editor.text, '```\n- not a list\n```\nreal');
});

/* ---------------------------------------------------------------- */
/* Hierarchy checks and actionable warnings                           */
/* ---------------------------------------------------------------- */

test('a blocked bulk edit changes nothing and offers "Apply anyway"', async () => {
    const editor = new FakeEditor('# One\n## Two', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    await ops().setHeadingLevel(editor, HeadingLevel.H1); // set: warns but proceeds
    assert.equal(editor.text, '# One\n# Two');

    const blocked = new FakeEditor('# One\n## Two', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    notices.length = 0;
    // promote ("up") H2 -> H1 while an H1 is part of the selection: blocked
    await ops().cycleHeading(blocked, 'up');
    assert.equal(blocked.text, '# One\n## Two');
    assert.equal(blocked.transactions, 0, 'nothing was applied, so nothing to revert');
    assert.equal(notices.length, 1);
    assert.match(noticeText(notices[0]), /Cannot promote to H1/);

    const button = noticeButton(notices[0]);
    assert.ok(button, 'warning offers a fix button');
    button.click();
    assert.equal(blocked.text, '# One\n# Two');
    assert.equal(blocked.transactions, 1);
    assert.ok(notices[0].hidden, 'notice is dismissed once the fix ran');
});

test('"Apply anyway" refuses to run on a note that changed in the meantime', async () => {
    const editor = new FakeEditor('# One\n## Two', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    await ops().cycleHeading(editor, 'up');
    editor.text = '# One changed\n## Two';
    noticeButton(notices[0]).click();
    assert.equal(editor.text, '# One changed\n## Two');
    assert.match(noticeText(notices[notices.length - 1]), /changed/);
});

test('allowHierarchyOverride applies the change after warning', async () => {
    const editor = new FakeEditor('# One\n## Two', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    await ops({ allowHierarchyOverride: true }).cycleHeading(editor, 'up');
    assert.equal(editor.text, '# One\n# Two');
    assert.equal(notices.length, 1);
    assert.equal(noticeButton(notices[0]), null);
});

test('the H6 -> paragraph block is reported for built-in cycling only', async () => {
    const blocked = new FakeEditor('###### Six');
    await ops({ wrapAfterH6: false }).setHeadingLevel(blocked, HeadingLevel.Paragraph);
    // set operations warn but proceed
    assert.equal(blocked.text, 'Six');
    assert.match(noticeText(notices[0]), /Cannot demote H6 to paragraph/);
});

test('without checkHierarchy no warning is shown', async () => {
    const editor = new FakeEditor('# One\n## Two', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    await ops({ checkHierarchy: false }).cycleHeading(editor, 'up');
    assert.equal(editor.text, '# One\n# Two');
    assert.equal(notices.length, 0);
});

test('single-line badge change shows a fix when blocked', async () => {
    // Promoting H2 to H1 with another H1 inside the selection is blocked for the badge path.
    const editor = new FakeEditor('# One\n## Two', [FakeEditor.range(pos(0, 0), pos(1, 5))]);
    await ops().setHeadingLevel(editor, HeadingLevel.H1, 2);
    assert.equal(editor.text, '# One\n## Two');
    assert.equal(notices.length, 1);
    noticeButton(notices[0]).click();
    assert.equal(editor.text, '# One\n# Two');
});

/* ---------------------------------------------------------------- */
/* Section promote / demote                                           */
/* ---------------------------------------------------------------- */

const DOC = [
    '# Title',     // 0
    'intro',       // 1
    '## A',        // 2
    'a text',      // 3
    '### A1',      // 4
    '```',         // 5
    '# not heading', // 6
    '```',         // 7
    '## B',        // 8
    '### B1'       // 9
].join('\n');

test('demoting a section moves its heading and all sub-headings together', async () => {
    const editor = new FakeEditor(DOC, [caret(3)]);
    assert.equal(await ops().shiftSection(editor, 1), true);
    assert.equal(editor.text, DOC.replace('## A\n', '### A\n').replace('### A1', '#### A1'));
    assert.equal(editor.transactions, 1);
});

test('promoting by line number (zero based) shifts that section only, and not code', async () => {
    const editor = new FakeEditor(DOC, [caret(0)]);
    assert.equal(await ops().shiftSection(editor, -1, 8), true);
    assert.equal(editor.text, DOC.replace('## B\n### B1', '# B\n## B1'));
    assert.match(editor.text, /\n# not heading\n/);
});

test('a line inside a section selects that section', async () => {
    const editor = new FakeEditor(DOC, [caret(0)]);
    await ops().shiftSection(editor, 1, 3); // "a text" is in section A
    assert.match(editor.text, /\n### A\na text\n#### A1\n/);
});

test('shiftSection is blocked at H1 and H6 and changes nothing', async () => {
    const editor = new FakeEditor(DOC, [caret(0)]);
    assert.equal(await ops().shiftSection(editor, -1, 0), false); // the H1 section
    assert.match(noticeText(notices[0]), /Cannot promote "Title"/);
    assert.equal(editor.text, DOC);
    assert.equal(editor.transactions, 0);

    const deep = new FakeEditor('##### A\n###### B', [caret(0)]);
    notices.length = 0;
    assert.equal(await ops().shiftSection(deep, 1), false);
    assert.match(noticeText(notices[0]), /Cannot demote "A"/);
    assert.equal(deep.text, '##### A\n###### B');
});

test('cursors in nested sections shift the outer section once; sibling sections shift together', async () => {
    const nested = new FakeEditor(DOC, [caret(3), caret(4)]); // A and A1
    await ops().shiftSection(nested, 1);
    assert.match(nested.text, /\n### A\na text\n#### A1\n/);
    assert.equal(nested.transactions, 1);

    const siblings = new FakeEditor(DOC, [caret(3), caret(8)]); // A and B
    await ops({ checkHierarchy: false }).shiftSection(siblings, 1);
    assert.match(siblings.text, /\n### A\n/);
    assert.match(siblings.text, /\n### B\n#### B1$/);
    assert.equal(siblings.transactions, 1);
});

test('a range selection shifts every section it touches', async () => {
    const editor = new FakeEditor(DOC, [FakeEditor.range(pos(3, 0), pos(8, 2))]);
    await ops({ checkHierarchy: false }).shiftSection(editor, 1);
    assert.match(editor.text, /\n### A\na text\n#### A1\n/);
    assert.match(editor.text, /\n### B\n#### B1$/);
});

test('shiftSection reports when there is no heading to act on', async () => {
    const none = new FakeEditor('plain text');
    assert.equal(await ops().shiftSection(none, 1), false);
    assert.match(noticeText(notices[0]), /no headings/i);

    const above = new FakeEditor('intro\n# A');
    notices.length = 0;
    assert.equal(await ops().shiftSection(above, 1, 0), false);
    assert.equal(above.text, 'intro\n# A');
    assert.equal(await ops().shiftSection(above, 1, 99), false);
});

test('shifting a setext section converts it to ATX', async () => {
    const editor = new FakeEditor('Title\n=====\ntext\n## Sub', [caret(0)]);
    await ops({ checkHierarchy: false }).shiftSection(editor, 1);
    assert.equal(editor.text, '## Title\ntext\n### Sub');
    assert.equal(editor.transactions, 1);
});

test('demoting a section that creates a skipped level warns and offers a fix', async () => {
    const editor = new FakeEditor('# A\n## B\n### C\n## D', [caret(1)]);
    await ops().shiftSection(editor, 1, 1);
    assert.equal(editor.text, '# A\n### B\n#### C\n## D');
    assert.equal(notices.length, 1);
    assert.match(noticeText(notices[0]), /"B" jumps from H1 to H3/);

    noticeButton(notices[0]).click();
    assert.equal(editor.text, '# A\n## B\n### C\n## D');
    assert.equal(editor.undoStack.length, 2, 'shift and fix are one undo step each');
});

test('pre-existing hierarchy problems are not reported again by a shift', async () => {
    const editor = new FakeEditor('# A\n### Skips\n## D', [caret(2)]);
    await ops().shiftSection(editor, -1, 2);
    assert.equal(editor.text, '# A\n### Skips\n# D');
    assert.deepEqual(notices.map(noticeText), []);
});

/* ---------------------------------------------------------------- */
/* Repair                                                             */
/* ---------------------------------------------------------------- */

const BROKEN = ['# A', '### B', '##### C', '```', '#### code', '```', '## D', '#### E'].join('\n');
const REPAIRED = ['# A', '## B', '### C', '```', '#### code', '```', '## D', '### E'].join('\n');

test('previewRepair lists the changes without touching the note', () => {
    const editor = new FakeEditor(BROKEN);
    const plan = ops().previewRepair(editor);
    assert.deepEqual(plan.items, [
        { line: 1, before: '### B', after: '## B' },
        { line: 2, before: '##### C', after: '### C' },
        { line: 7, before: '#### E', after: '### E' }
    ]);
    assert.equal(editor.text, BROKEN);
    assert.equal(editor.undoStack.length, 0);
});

test('repairHierarchy shows the preview, then repairs everything in one undo step', async () => {
    const editor = new FakeEditor(BROKEN);
    let previewed = null;
    const operations = ops({}, { confirmRepair: async items => { previewed = items; return true; } });

    assert.equal(await operations.repairHierarchy(editor), true);
    assert.equal(previewed.length, 3);
    assert.equal(editor.text, REPAIRED);
    assert.equal(editor.transactions, 1);
    editor.undo();
    assert.equal(editor.text, BROKEN);
});

test('cancelling the preview changes nothing', async () => {
    const editor = new FakeEditor(BROKEN);
    const operations = ops({}, { confirmRepair: async () => false });
    assert.equal(await operations.repairHierarchy(editor), false);
    assert.equal(editor.text, BROKEN);
    assert.equal(editor.undoStack.length, 0);
});

test('repair refuses to apply a preview that went stale while it was open', async () => {
    const editor = new FakeEditor(BROKEN);
    const operations = ops({}, {
        confirmRepair: async () => {
            editor.text = editor.text.replace('### B', '### B edited');
            return true;
        }
    });
    assert.equal(await operations.repairHierarchy(editor), false);
    assert.equal(editor.text, BROKEN.replace('### B', '### B edited'));
    assert.match(noticeText(notices[notices.length - 1]), /changed while the preview/);
});

test('repair with nothing to do says so', async () => {
    const editor = new FakeEditor('# A\n## B\n### C');
    assert.equal(await ops({}, { confirmRepair: async () => { throw new Error('no preview expected'); } }).repairHierarchy(editor), false);
    assert.match(noticeText(notices[0]), /Nothing to repair/);
});

test('repair without an App applies directly', async () => {
    const editor = new FakeEditor(BROKEN);
    assert.equal(await new HeadingOperations(settings()).repairHierarchy(editor), true);
    assert.equal(editor.text, REPAIRED);
});

test('top-level headings keep their level when repairing', async () => {
    const editor = new FakeEditor('## Starts at two\n#### Child\n# Later top');
    await ops({}, { confirmRepair: async () => true }).repairHierarchy(editor);
    assert.equal(editor.text, '## Starts at two\n### Child\n# Later top');
});

/* ---------------------------------------------------------------- */
/* Queries                                                            */
/* ---------------------------------------------------------------- */

test('getLineInfo and getHeadingLevel know about code blocks', () => {
    const editor = new FakeEditor('# H\n```\n# no\n```\n- ## in list');
    const operations = ops();
    const info = operations.getLineInfo(editor);
    assert.deepEqual(info.map(i => [i.lineNumber, i.headingLevel]), [[1, 1], [2, 0], [3, 0], [4, 0], [5, 2]]);
    assert.equal(info[4].listMarker, '- ');
    assert.equal(info[2].content, '# no');
    assert.equal(operations.getHeadingLevel(editor, 0), 1);
    assert.equal(operations.getHeadingLevel(editor, 2), 0);
    assert.equal(operations.getHeadingLevel(editor, 4), 2);
    assert.equal(operations.getHeadingLevel(editor, 99), 0);
});
