'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    loadSources, installFragments, removeFragments, noticeText, noticeButton, FakeEditor
} = require('./support.cjs');

const { src, notices, modals } = loadSources();
const { HierarchyChecker, HeadingOperations, HeadingLevel, DEFAULT_SETTINGS } = src;

const settings = overrides => Object.assign({}, DEFAULT_SETTINGS, overrides || {});

test.beforeEach(() => {
    notices.length = 0;
    modals.length = 0;
    installFragments();
});

test.afterEach(() => {
    removeFragments();
});

/* ---------------------------------------------------------------- */
/* Document analysis                                                  */
/* ---------------------------------------------------------------- */

test('analyzeLines reports each skipped level with a concrete fix', () => {
    const checker = new HierarchyChecker(settings());
    const warnings = checker.analyzeLines(['# Top', '### Deep', '#### Deeper', '## Fine', '#### Again'].map(String));

    assert.equal(warnings.length, 2);
    const [first, second] = warnings;

    assert.equal(first.type, 'level_skip');
    assert.equal(first.lineNumber, 2); // one based, like every other warning
    assert.equal(first.currentLevel, 3);
    assert.equal(first.targetLevel, 2);
    assert.match(first.message, /Line 2: "Deep" jumps from H1 to H3, skipping H2\. Change it to H2 \(and re-level 1 heading below it\)\./);
    assert.equal(first.fix.label, 'Fix 2 headings');
    assert.deepEqual(first.fix.changes, [{ line: 1, from: 3, to: 2 }, { line: 2, from: 4, to: 3 }]);
    assert.equal(first.fix.run, undefined, 'pure analysis has no editor to run against');

    assert.equal(second.lineNumber, 5);
    assert.equal(second.fix.label, 'Change to H3');
    assert.match(second.message, /jumps from H2 to H4/);
});

test('analyzeLines names every skipped level and ignores code, front matter and sound documents', () => {
    const checker = new HierarchyChecker(settings());
    assert.deepEqual(checker.analyzeLines(['# A', '## B', '### C']), []);
    assert.deepEqual(checker.analyzeLines(['## Starts low', '### fine']), []);
    assert.deepEqual(checker.analyzeLines(['---', '#### yaml', '---', '# A', '```', '##### code', '```', '## B']), []);

    const [warning] = checker.analyzeLines(['# A', '##### E']);
    assert.match(warning.message, /skipping H2-H4/);
    assert.equal(warning.targetLevel, 2);
});

test('analyzeDocument fixes run against the editor as one undo step', () => {
    const editor = new FakeEditor('# A\n### B\n#### C\n## D');
    const checker = new HierarchyChecker(settings());
    const [warning] = checker.analyzeDocument(editor);

    assert.equal(typeof warning.fix.run, 'function');
    warning.fix.run();
    assert.equal(editor.text, '# A\n## B\n### C\n## D');
    assert.equal(editor.transactions, 1);
    editor.undo();
    assert.equal(editor.text, '# A\n### B\n#### C\n## D');
});

test('a fix does not apply to a note that changed since the warning', () => {
    const editor = new FakeEditor('# A\n### B');
    const [warning] = new HierarchyChecker(settings()).analyzeDocument(editor);
    editor.text = '# A\n## B edited';
    warning.fix.run();
    assert.equal(editor.text, '# A\n## B edited');
    assert.match(noticeText(notices[0]), /changed since/);
});

/* ---------------------------------------------------------------- */
/* Notices                                                            */
/* ---------------------------------------------------------------- */

test('notify shows the message plus a button that runs the fix and dismisses the notice', () => {
    const checker = new HierarchyChecker(settings());
    let ran = 0;
    checker.notify({
        type: 'level_skip', currentLevel: 3, targetLevel: 2, lineNumber: 1, message: 'Skipped!',
        fix: { label: 'Change to H2', run: () => { ran++; } }
    });

    assert.equal(noticeText(notices[0]), 'Skipped!');
    const button = noticeButton(notices[0]);
    assert.equal(button.text, 'Change to H2');
    assert.ok(notices[0].duration >= 10000, 'long enough to click');
    button.click();
    assert.equal(ran, 1);
    assert.ok(notices[0].hidden);
});

test('notify falls back to a plain notice without DOM helpers or without a runnable fix', () => {
    const checker = new HierarchyChecker(settings());
    const warning = { type: 'general_warning', currentLevel: 1, targetLevel: 2, lineNumber: 1, message: 'Plain' };

    checker.notify(warning);
    assert.equal(notices[0].message, 'Plain');

    removeFragments();
    checker.notify({ ...warning, fix: { label: 'Fix', run() {} } });
    assert.equal(notices[1].message, 'Plain');
});

/* ---------------------------------------------------------------- */
/* Single-line checks (gutter badge path)                             */
/* ---------------------------------------------------------------- */

test('checkAndWarnHierarchy keeps running unblocked operations, with and without a warning', async () => {
    const editor = new FakeEditor('# A\n## B');
    const checker = new HierarchyChecker(settings());
    let ran = 0;

    await checker.checkAndWarnHierarchy({}, editor, 2, 3, 2, () => { ran++; });
    assert.equal(ran, 1);
    assert.equal(notices.length, 0);

    const disabled = new HierarchyChecker(settings({ checkHierarchy: false }));
    await disabled.checkAndWarnHierarchy({}, editor, 2, 1, 2, () => { ran++; });
    assert.equal(ran, 2);
});

test('checkAndWarnHierarchy blocks, explains and offers to apply anyway', async () => {
    const editor = new FakeEditor('# A\n## B', [FakeEditor.range({ line: 0, ch: 0 }, { line: 1, ch: 4 })]);
    const checker = new HierarchyChecker(settings());
    let ran = 0;

    await checker.checkAndWarnHierarchy({}, editor, 2, 1, 2, () => { ran++; });
    assert.equal(ran, 0);
    assert.equal(notices.length, 1);
    noticeButton(notices[0]).click();
    assert.equal(ran, 1);
});

test('a repeated blocked warning is debounced but still blocks', async () => {
    const editor = new FakeEditor('# A\n## B', [FakeEditor.range({ line: 0, ch: 0 }, { line: 1, ch: 4 })]);
    const checker = new HierarchyChecker(settings());
    let ran = 0;
    await checker.checkAndWarnHierarchy({}, editor, 2, 1, 2, () => { ran++; });
    await checker.checkAndWarnHierarchy({}, editor, 2, 1, 2, () => { ran++; });
    assert.equal(ran, 0);
    assert.equal(notices.length, 1);
});

test('selection checks ignore # lines inside code fences', async () => {
    const editor = new FakeEditor('```\n# code\n```\n## B', [FakeEditor.range({ line: 0, ch: 0 }, { line: 3, ch: 4 })]);
    const checker = new HierarchyChecker(settings());
    let ran = 0;
    await checker.checkAndWarnHierarchy({}, editor, 2, 1, 4, () => { ran++; });
    assert.equal(ran, 1, 'the "H1" inside the fence does not count');
    assert.equal(notices.length, 0);
});

/* ---------------------------------------------------------------- */
/* Repair preview modal                                               */
/* ---------------------------------------------------------------- */

const BROKEN = '# A\n### B\n#### C';

async function repairWithModal(clickLabel) {
    const editor = new FakeEditor(BROKEN);
    const operations = new HeadingOperations(settings(), {});
    const pending = operations.repairHierarchy(editor);
    const modal = modals[0];
    assert.ok(modal, 'the default confirmation is a modal');
    const [setting] = modal.settings;
    setting.buttons.find(b => b.text.startsWith(clickLabel)).click();
    return { editor, modal, result: await pending };
}

test('the default repair confirmation is a modal listing every change', async () => {
    const editor = new FakeEditor(BROKEN);
    const pending = new HeadingOperations(settings(), {}).repairHierarchy(editor);
    const modal = modals[0];
    assert.deepEqual(modal.titleEl.texts, ['Repair heading hierarchy']);
    const list = modal.contentEl.children.find(c => c.tag === 'ul');
    assert.equal(list.children.length, 2);
    assert.deepEqual(list.children[0].children.map(c => c.texts[0]), ['Line 2', '### B', '  →  ', '## B']);
    assert.equal(editor.text, BROKEN, 'nothing changes before the user confirms');
    modal.settings[0].buttons[1].click();
    await pending;
});

test('confirming the modal repairs the note', async () => {
    const { editor, modal, result } = await repairWithModal('Repair');
    assert.equal(result, true);
    assert.equal(editor.text, '# A\n## B\n### C');
    assert.ok(modal.closed);
});

test('cancelling or dismissing the modal repairs nothing', async () => {
    const cancelled = await repairWithModal('Cancel');
    assert.equal(cancelled.result, false);
    assert.equal(cancelled.editor.text, BROKEN);

    const editor = new FakeEditor(BROKEN);
    const pending = new HeadingOperations(settings(), {}).repairHierarchy(editor);
    modals[modals.length - 1].close(); // Esc / click outside
    assert.equal(await pending, false);
    assert.equal(editor.text, BROKEN);
});
