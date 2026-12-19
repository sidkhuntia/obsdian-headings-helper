'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSources } = require('./support.cjs');

const { src } = loadSources();
const { getOutline, sectionEnd, MarkdownParser, HeadingLevel, analyzeLevels, planRepair, findSkippedLevels } = src;

const lines = text => text.split('\n');
const kinds = text => MarkdownParser.scan(lines(text)).map(l => l.kind);

/* ---------------------------------------------------------------- */
/* getOutline                                                         */
/* ---------------------------------------------------------------- */

test('getOutline returns zero based lines, levels and titles', () => {
    const text = ['intro', '# One', 'text', '## Two ##', '### Three  ', '#tag', '####### seven'].join('\n');
    assert.deepEqual(getOutline(text), [
        { line: 1, level: 1, title: 'One' },
        { line: 3, level: 2, title: 'Two' },
        { line: 4, level: 3, title: 'Three' }
    ]);
});

test('getOutline entries have exactly line, level and title', () => {
    const [heading] = getOutline('# A');
    assert.deepEqual(Object.keys(heading).sort(), ['level', 'line', 'title']);
});

test('getOutline handles empty text and text without headings', () => {
    assert.deepEqual(getOutline(''), []);
    assert.deepEqual(getOutline('just text\nmore text'), []);
});

test('getOutline keeps C# and escaped hashes in titles but drops a closing sequence', () => {
    const outline = getOutline(['# C#', '# Issue \\#', '## Closed ###', '## Trailing # tag'].join('\n'));
    assert.deepEqual(outline.map(h => h.title), ['C#', 'Issue \\#', 'Closed', 'Trailing # tag']);
});

test('getOutline understands CRLF and lone CR line endings', () => {
    assert.deepEqual(getOutline('# A\r\n## B\r\ntext\r# C'), [
        { line: 0, level: 1, title: 'A' },
        { line: 1, level: 2, title: 'B' },
        { line: 3, level: 1, title: 'C' }
    ]);
});

test('getOutline includes headings inside list items', () => {
    assert.deepEqual(getOutline('- ## Item heading\n1. # Numbered'), [
        { line: 0, level: 2, title: 'Item heading' },
        { line: 1, level: 1, title: 'Numbered' }
    ]);
});

test('getOutline treats a bare # as an empty heading', () => {
    assert.deepEqual(getOutline('#\n## '), [
        { line: 0, level: 1, title: '' },
        { line: 1, level: 2, title: '' }
    ]);
});

/* ---------------------------------------------------------------- */
/* Block context                                                      */
/* ---------------------------------------------------------------- */

test('headings inside code fences are ignored (backtick and tilde, longer closing fence, info strings)', () => {
    const text = [
        '# Real',
        '```bash',
        '# comment',
        '```',
        '## Also real',
        '~~~',
        '# tilde comment',
        '~~~',
        '````md',
        '```',
        '# nested comment',
        '```',
        '# still inside',
        '````',
        '### After'
    ].join('\n');
    assert.deepEqual(getOutline(text).map(h => h.title), ['Real', 'Also real', 'After']);
});

test('a closing fence needs the same character, enough length and no info string', () => {
    const text = ['```', '~~~', '# in', '```js', '# still in', '```', '# out'].join('\n');
    assert.deepEqual(getOutline(text), [{ line: 6, level: 1, title: 'out' }]);
});

test('an unclosed fence runs to the end of the document', () => {
    assert.deepEqual(getOutline('# A\n```\n# B\n## C'), [{ line: 0, level: 1, title: 'A' }]);
});

test('an indented fence inside a list is recognised', () => {
    const text = ['- item', '  ```', '  # code', '  ```', '# Heading'].join('\n');
    assert.deepEqual(getOutline(text), [{ line: 4, level: 1, title: 'Heading' }]);
});

test('YAML front matter is skipped', () => {
    const text = ['---', 'title: x', '# yaml comment', '---', '# Heading'].join('\n');
    assert.deepEqual(getOutline(text), [{ line: 4, level: 1, title: 'Heading' }]);
});

test('front matter may end with ... and must be closed to count', () => {
    assert.deepEqual(getOutline('---\na: 1\n# c\n...\n# H'), [{ line: 4, level: 1, title: 'H' }]);
    // unclosed: the first --- is just a rule, so the heading below is a heading
    assert.deepEqual(getOutline('---\n# H'), [{ line: 1, level: 1, title: 'H' }]);
});

test('--- later in the document is not front matter', () => {
    assert.deepEqual(getOutline('# A\n\n---\n# B\n---\n'), [
        { line: 0, level: 1, title: 'A' },
        { line: 3, level: 1, title: 'B' }
    ]);
});

test('math blocks are skipped', () => {
    const text = ['$$', '# not a heading', '$$', '# Heading', '$$x = 1$$', '# Another'].join('\n');
    assert.deepEqual(getOutline(text).map(h => h.title), ['Heading', 'Another']);
});

test('HTML and Obsidian comments are skipped', () => {
    const text = [
        '<!--',
        '# hidden',
        '-->',
        '# One',
        '%% # hidden too',
        '# hidden three',
        '%%',
        '# Two',
        '# Three <!-- inline -->',
        '# Four <!-- opens here',
        '# swallowed',
        'closes -->',
        '# Five'
    ].join('\n');
    assert.deepEqual(getOutline(text).map(h => h.title), ['One', 'Two', 'Three <!-- inline -->', 'Four <!-- opens here', 'Five']);
});

test('comment markers inside inline code do not open a comment', () => {
    assert.deepEqual(getOutline('use `<!--` here\n# Heading').map(h => h.title), ['Heading']);
});

test('indented code blocks are skipped, list continuations are not', () => {
    const text = ['# A', '', '    # code', '', '- item', '', '    # in list', '', '# B'].join('\n');
    assert.deepEqual(getOutline(text).map(h => h.title), ['A', 'in list', 'B']);
});

test('an indented line right under a paragraph is a continuation, not code', () => {
    assert.deepEqual(kinds('paragraph\n    # not code'), ['text', 'text']);
});

test('up to three spaces of indent are still headings', () => {
    assert.deepEqual(getOutline('   # Three').map(h => h.title), ['Three']);
});

test('thematic breaks and star lists are not mistaken for headings or lists', () => {
    assert.deepEqual(kinds('***\n* * *\n___'), ['rule', 'rule', 'rule']);
});

/* ---------------------------------------------------------------- */
/* Setext                                                             */
/* ---------------------------------------------------------------- */

test('setext headings are listed at their title line', () => {
    const text = ['Title', '=====', '', 'Sub', '---', 'body'].join('\n');
    assert.deepEqual(getOutline(text), [
        { line: 0, level: 1, title: 'Title' },
        { line: 3, level: 2, title: 'Sub' }
    ]);
    assert.deepEqual(kinds(text), ['text', 'setext-underline', 'text', 'text', 'setext-underline', 'text']);
    assert.equal(MarkdownParser.scan(lines(text))[0].setextUnderline, 1);
});

test('a thematic break after a blank line is not a setext underline', () => {
    assert.deepEqual(getOutline('text\n\n---\nmore'), []);
});

test('multi-line paragraphs, lists and quotes are not turned into setext headings', () => {
    assert.deepEqual(getOutline('one\ntwo\n---'), []);
    assert.deepEqual(getOutline('- item\n---'), []);
    assert.deepEqual(getOutline('> quote\n---'), []);
});

test('front matter closing --- is not a setext underline', () => {
    assert.deepEqual(getOutline('---\ntitle: x\n---\nbody'), []);
});

/* ---------------------------------------------------------------- */
/* sectionEnd                                                         */
/* ---------------------------------------------------------------- */

test('sectionEnd is exclusive and stops at the next heading of the same or a higher level', () => {
    const text = ['# A', 'a', '## B', 'b', '### C', 'c', '## D', 'd', '# E', 'e'].join('\n');
    const outline = getOutline(text);
    const count = 10;
    assert.equal(sectionEnd(outline, 0, count), 8); // A ends at E
    assert.equal(sectionEnd(outline, 1, count), 6); // B ends at D (C is nested)
    assert.equal(sectionEnd(outline, 2, count), 6); // C ends at D
    assert.equal(sectionEnd(outline, 3, count), 8); // D ends at E
    assert.equal(sectionEnd(outline, 4, count), 10); // E runs to the end
});

test('sectionEnd handles skipped levels and out-of-range indexes', () => {
    const outline = getOutline('# A\n### B\n## C');
    assert.equal(sectionEnd(outline, 0, 3), 3);
    assert.equal(sectionEnd(outline, 1, 3), 2); // C is shallower than B
    assert.equal(sectionEnd(outline, -1, 3), 3);
    assert.equal(sectionEnd(outline, 9, 3), 3);
    assert.equal(sectionEnd([], 0, 5), 5);
});

test('sectionEnd never exceeds the line count', () => {
    const outline = [{ line: 0, level: 1, title: 'A' }, { line: 9, level: 1, title: 'B' }];
    assert.equal(sectionEnd(outline, 0, 4), 4);
});

/* ---------------------------------------------------------------- */
/* Parser compatibility                                               */
/* ---------------------------------------------------------------- */

test('parseLine keeps its historic results', () => {
    assert.deepEqual(MarkdownParser.parseLine('## Foo'), { indent: '', listMarker: '', headingMarker: '##', content: 'Foo', level: 2 });
    assert.deepEqual(MarkdownParser.parseLine('  - # Foo'), { indent: '  ', listMarker: '- ', headingMarker: '#', content: 'Foo', level: 1 });
    assert.equal(MarkdownParser.parseLine('#tag').level, HeadingLevel.Paragraph);
    assert.equal(MarkdownParser.parseLine('####### x').level, HeadingLevel.Paragraph);
    assert.equal(MarkdownParser.parseLine('####### x').content, '####### x');
    assert.equal(MarkdownParser.parseLine('plain').level, HeadingLevel.Paragraph);
    assert.equal(MarkdownParser.parseLine('').level, HeadingLevel.Paragraph);
});

test('lineToText and cycleHeading keep their historic behaviour', () => {
    const parsed = MarkdownParser.parseLine('  - ## Foo');
    assert.equal(MarkdownParser.lineToText(parsed, 4), '  - #### Foo');
    assert.equal(MarkdownParser.lineToText(parsed, 0), '  - Foo');
    assert.equal(MarkdownParser.cycleHeading(1, 'up'), 1);
    assert.equal(MarkdownParser.cycleHeading(2, 'up'), 1);
    assert.equal(MarkdownParser.cycleHeading(6, 'down', true), 0);
    assert.equal(MarkdownParser.cycleHeading(6, 'down', false), 6);
    assert.equal(MarkdownParser.cycleHeading(3, 'cycle'), 4);
    assert.equal(MarkdownParser.cycleHeading(0, 'cycle'), 0);
});

test('lineToTarget converts between headings, list items and text', () => {
    const p = text => MarkdownParser.parseLine(text);
    assert.equal(MarkdownParser.lineToTarget(p('### Foo'), 'List'), '- Foo');
    assert.equal(MarkdownParser.lineToTarget(p('- ### Foo'), 'List'), '- Foo');
    assert.equal(MarkdownParser.lineToTarget(p('- Foo'), 'Text'), 'Foo');
    assert.equal(MarkdownParser.lineToTarget(p('  - Foo'), 'Text'), 'Foo');
    assert.equal(MarkdownParser.lineToTarget(p('- ## Foo'), 'Text'), 'Foo');
    assert.equal(MarkdownParser.lineToTarget(p('Foo'), 1), '# Foo');
    assert.equal(MarkdownParser.lineToTarget(p('- Foo'), 1), '# Foo');
    assert.equal(MarkdownParser.lineToTarget(p('- # Foo'), 2), '- ## Foo');
    assert.equal(MarkdownParser.lineToTarget(p('- ## Foo'), 0), '- Foo');
    assert.equal(MarkdownParser.tokenOf(p('- Foo')), 'List');
    assert.equal(MarkdownParser.tokenOf(p('Foo')), 'Text');
    assert.equal(MarkdownParser.tokenOf(p('#### Foo')), 'H4');
    assert.equal(MarkdownParser.targetOf('H5'), 5);
    assert.equal(MarkdownParser.targetOf('List'), 'List');
});

/* ---------------------------------------------------------------- */
/* Level analysis                                                     */
/* ---------------------------------------------------------------- */

test('analyzeLevels closes level gaps while keeping the structure', () => {
    assert.deepEqual(analyzeLevels([1, 2, 3]).fixed, [1, 2, 3]);
    assert.deepEqual(analyzeLevels([1, 3]).fixed, [1, 2]);
    assert.deepEqual(analyzeLevels([1, 3, 2]).fixed, [1, 2, 2]);
    assert.deepEqual(analyzeLevels([1, 3, 5]).fixed, [1, 2, 3]);
    assert.deepEqual(analyzeLevels([1, 3, 4, 3, 1, 4]).fixed, [1, 2, 3, 2, 1, 2]);
    assert.deepEqual(analyzeLevels([3, 4, 1, 3]).fixed, [3, 4, 1, 2]);
    assert.deepEqual(analyzeLevels([2, 1]).fixed, [2, 1]);
    assert.deepEqual(analyzeLevels([]).fixed, []);
});

test('planRepair and findSkippedLevels report root causes with their subtree changes', () => {
    const outline = getOutline(['# A', '### B', '##### C', '### D', '## E'].join('\n'));
    assert.deepEqual(planRepair(outline).map(c => [c.line, c.from, c.to]), [[1, 3, 2], [2, 5, 3], [3, 3, 2]]);

    const skipped = findSkippedLevels(outline);
    assert.deepEqual(skipped.map(s => [s.line, s.parentLevel, s.level, s.fixedLevel]), [[1, 1, 3, 2], [3, 1, 3, 2]]);
    // B's fix also re-levels its sub-heading C
    assert.deepEqual(skipped[0].changes.map(c => [c.line, c.to]), [[1, 2], [2, 3]]);
});
