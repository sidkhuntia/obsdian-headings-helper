import { HeadingLevel, ParsedLine, CycleToken } from './types';

/**
 * What a line of the document is, once block-level context is known.
 * Only `text` lines can be headings (or plain text / list items).
 */
export type LineKind =
    | 'text'
    | 'frontmatter'
    | 'code'
    | 'math'
    | 'comment'
    | 'rule'
    | 'setext-underline';

export interface DocLine {
    kind: LineKind;
    /** For `text` lines this is the parsed line; for every other kind it is a plain, non-heading line. */
    parsed: ParsedLine;
    /**
     * Set on the title line of a setext heading (`Title` + `===`/`---`): zero-based index of the
     * underline line. `undefined` for ATX headings and every other line.
     */
    setextUnderline?: number;
}

/** Target of a line conversion: a heading level, or one of the two non-heading states of a custom cycle. */
export type LevelTarget = HeadingLevel | 'List' | 'Text';

const FENCE_OPEN = /^(\s*)(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FRONTMATTER_OPEN = /^---\s*$/;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)\s*$/;
const INLINE_CODE = /(`+).*?\1/g;

function plainLine(text: string): ParsedLine {
    return { indent: '', listMarker: '', headingMarker: '', content: text, level: HeadingLevel.Paragraph };
}

function indentColumns(text: string): number {
    let cols = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === ' ') cols++;
        else if (ch === '\t') cols += 4 - (cols % 4);
        else break;
    }
    return cols;
}

/** Scan `text` for comment delimiters, continuing from `state`. Returns the state at the end of the text. */
function advanceComment(text: string, state: '<!--' | '%%' | null): '<!--' | '%%' | null {
    const source = text.replace(INLINE_CODE, m => ' '.repeat(m.length));
    let pos = 0;
    let current = state;
    for (;;) {
        if (current === null) {
            const html = source.indexOf('<!--', pos);
            const obsidian = source.indexOf('%%', pos);
            if (html === -1 && obsidian === -1) return null;
            if (obsidian === -1 || (html !== -1 && html < obsidian)) {
                current = '<!--';
                pos = html + 4;
            } else {
                current = '%%';
                pos = obsidian + 2;
            }
        } else {
            const closer = current === '<!--' ? '-->' : '%%';
            const at = source.indexOf(closer, pos);
            if (at === -1) return current;
            pos = at + closer.length;
            current = null;
        }
    }
}

export class MarkdownParser {
    // optional indent, optional list marker (bullet or ordered), optional ATX marker, content.
    // The ATX marker must be followed by whitespace or the end of the line.
    private static readonly LINE_PATTERN = /^(\s*)((?:[-*+]|\d{1,9}[.)])\s+)?(?:(#+)(?=\s|$))?\s*(.*?)$/;

    /**
     * Parse a single line in isolation. Knows nothing about code fences, front matter and the like:
     * use {@link MarkdownParser.scan} when the surrounding document is available.
     */
    static parseLine(text: string): ParsedLine {
        const match = text.match(this.LINE_PATTERN);

        if (!match) {
            return plainLine(text);
        }

        if (match[3] && match[3].length > 6) {
            return plainLine(text);
        }
        const [, indent = '', listMarker = '', headingMarker = '', content = ''] = match;
        const level = headingMarker ? headingMarker.length as HeadingLevel : HeadingLevel.Paragraph;

        return {
            indent,
            listMarker,
            headingMarker,
            content: content.trim(),
            level
        };
    }

    /**
     * Classify every line of a document.
     *
     * Recognised block context (none of these lines can be headings):
     * - YAML front matter at the very top (`---` … `---`/`...`, must be closed)
     * - fenced code (``` and ~~~, closed by a fence of the same character and at least the same length;
     *   an unclosed fence runs to the end of the document)
     * - indented code blocks (4+ columns, outside lists, not interrupting a paragraph)
     * - `$$` math blocks, `<!-- -->` and `%% %%` comments (single- and multi-line)
     * - thematic breaks
     *
     * Recognised headings: ATX (`# Title`, also inside a list item: `- ## Title`) and single-line setext
     * (`Title` followed by `===` or `---`). Headings inside block quotes are not recognised.
     */
    static scan(lines: readonly string[]): DocLine[] {
        const n = lines.length;
        const out: DocLine[] = new Array(n);
        let i = 0;

        if (n > 1 && FRONTMATTER_OPEN.test(lines[0])) {
            for (let j = 1; j < n; j++) {
                if (FRONTMATTER_CLOSE.test(lines[j])) {
                    for (let k = 0; k <= j; k++) out[k] = { kind: 'frontmatter', parsed: plainLine(lines[k]) };
                    i = j + 1;
                    break;
                }
            }
        }

        let fence: { ch: string; len: number } | null = null;
        let inMath = false;
        let comment: '<!--' | '%%' | null = null;
        let listContext = false;
        let prevParagraph = false;

        for (; i < n; i++) {
            const text = lines[i];

            if (fence) {
                out[i] = { kind: 'code', parsed: plainLine(text) };
                const close = text.match(FENCE_CLOSE);
                if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
                prevParagraph = false;
                continue;
            }
            if (inMath) {
                out[i] = { kind: 'math', parsed: plainLine(text) };
                if (text.indexOf('$$') !== -1) inMath = false;
                prevParagraph = false;
                continue;
            }
            if (comment) {
                out[i] = { kind: 'comment', parsed: plainLine(text) };
                comment = advanceComment(text, comment);
                prevParagraph = false;
                continue;
            }

            if (text.trim() === '') {
                out[i] = { kind: 'text', parsed: this.parseLine(text) };
                prevParagraph = false;
                continue;
            }

            const parsed = this.parseLine(text);
            const indent = indentColumns(text);
            const hasMarker = parsed.listMarker !== '';

            if (indent >= 4 && !hasMarker && !listContext && !prevParagraph) {
                out[i] = { kind: 'code', parsed: plainLine(text) };
                prevParagraph = false;
                continue;
            }

            if (hasMarker) listContext = true;
            else if (indent < 2) listContext = false;

            const fenceOpen = text.match(FENCE_OPEN);
            if (fenceOpen && !(fenceOpen[2][0] === '`' && fenceOpen[3].indexOf('`') !== -1)) {
                fence = { ch: fenceOpen[2][0], len: fenceOpen[2].length };
                out[i] = { kind: 'code', parsed: plainLine(text) };
                prevParagraph = false;
                continue;
            }

            const trimmed = text.trim();
            if (trimmed.indexOf('$$') === 0) {
                const count = trimmed.split('$$').length - 1;
                if (count % 2 === 1) inMath = true;
                out[i] = { kind: 'math', parsed: plainLine(text) };
                prevParagraph = false;
                continue;
            }

            if (RULE.test(text)) {
                out[i] = { kind: 'rule', parsed: plainLine(text) };
                prevParagraph = false;
                continue;
            }

            out[i] = { kind: 'text', parsed };
            comment = advanceComment(text, null);
            prevParagraph = parsed.level === HeadingLevel.Paragraph;
        }

        this.markSetext(lines, out);
        return out;
    }

    private static isSetextTitleCandidate(lines: readonly string[], doc: DocLine[], i: number): boolean {
        if (i < 0) return false;
        const dl = doc[i];
        if (dl.kind !== 'text' || dl.parsed.level !== HeadingLevel.Paragraph) return false;
        const text = lines[i];
        if (text.trim() === '' || dl.parsed.listMarker !== '') return false;
        if (indentColumns(text) > 3) return false;
        return !/^\s*(?:>|<|\|)/.test(text);
    }

    private static markSetext(lines: readonly string[], doc: DocLine[]): void {
        for (let i = 1; i < doc.length; i++) {
            const dl = doc[i];
            if (dl.kind !== 'rule' && dl.kind !== 'text') continue;
            const underline = lines[i].match(SETEXT_UNDERLINE);
            if (!underline || underline[1].length < 2) continue;
            if (!this.isSetextTitleCandidate(lines, doc, i - 1)) continue;
            // A multi-line paragraph is not handled: only a single title line directly under a blank/other block.
            if (i >= 2) {
                const above = doc[i - 2];
                if (above.kind === 'text' && above.parsed.level === HeadingLevel.Paragraph && lines[i - 2].trim() !== '') continue;
            }

            const titleText = lines[i - 1];
            const level = (underline[1][0] === '=' ? HeadingLevel.H1 : HeadingLevel.H2);
            doc[i - 1] = {
                kind: 'text',
                parsed: {
                    indent: titleText.match(/^\s*/)?.[0] ?? '',
                    listMarker: '',
                    headingMarker: '',
                    content: titleText.trim(),
                    level
                },
                setextUnderline: i
            };
            doc[i] = { kind: 'setext-underline', parsed: plainLine(lines[i]) };
        }
    }

    /** True when the scanned line is a real heading (ATX or setext). */
    static isHeading(line: DocLine | undefined): boolean {
        return !!line && line.kind === 'text' && line.parsed.level !== HeadingLevel.Paragraph;
    }

    /**
     * Convert a parsed line back to text with new heading level
     */
    static lineToText(parsed: ParsedLine, newLevel: HeadingLevel): string {
        const headingMarker = newLevel === HeadingLevel.Paragraph ? '' : '#'.repeat(newLevel) + ' ';
        return `${parsed.indent}${parsed.listMarker}${headingMarker}${parsed.content}`;
    }

    /**
     * Convert a parsed line to one of the states of a (possibly custom) cycle.
     * A heading level behaves like {@link MarkdownParser.lineToText}, except that a plain list item becomes a
     * heading (the list marker is replaced). `Text` removes heading and list markers, `List` makes a list item.
     */
    static lineToTarget(parsed: ParsedLine, target: LevelTarget): string {
        if (typeof target === 'number') {
            const listItem = parsed.level === HeadingLevel.Paragraph && parsed.listMarker !== '';
            if (target !== HeadingLevel.Paragraph && listItem) {
                return `${'#'.repeat(target)} ${parsed.content}`;
            }
            return this.lineToText(parsed, target);
        }
        if (target === 'Text') {
            return parsed.listMarker ? parsed.content : `${parsed.indent}${parsed.content}`;
        }
        return `${parsed.indent}${parsed.listMarker || '- '}${parsed.content}`;
    }

    /** State of a parsed line in terms of cycle tokens: a heading level, a list item or plain text. */
    static tokenOf(parsed: ParsedLine): CycleToken {
        if (parsed.level !== HeadingLevel.Paragraph) return `H${parsed.level}` as CycleToken;
        return parsed.listMarker ? 'List' : 'Text';
    }

    static targetOf(token: CycleToken): LevelTarget {
        if (token === 'List' || token === 'Text') return token;
        return Number(token.charAt(1)) as HeadingLevel;
    }

    /**
     * Cycle heading level according to rules - only works with headings
     */
    static cycleHeading(currentLevel: HeadingLevel, direction: 'up' | 'down' | 'cycle', wrapAfterH6 = true): HeadingLevel {
        // Don't cycle paragraphs unless it's a demotion from H6
        if (currentLevel === HeadingLevel.Paragraph) {
            return HeadingLevel.Paragraph;
        }

        switch (direction) {
            case 'up': // Promote (decrease level number)
                if (currentLevel === HeadingLevel.H1) {
                    return HeadingLevel.H1; // Stay at H1, don't go to paragraph
                } else {
                    return (currentLevel - 1) as HeadingLevel;
                }

            case 'down': // Demote (increase level number)
                if (currentLevel === HeadingLevel.H6) {
                    return wrapAfterH6 ? HeadingLevel.Paragraph : HeadingLevel.H6;
                } else {
                    return (currentLevel + 1) as HeadingLevel;
                }

            case 'cycle':
                if (currentLevel === HeadingLevel.H6) {
                    return wrapAfterH6 ? HeadingLevel.Paragraph : HeadingLevel.H6;
                } else {
                    return (currentLevel + 1) as HeadingLevel;
                }

            default:
                return currentLevel;
        }
    }

    /**
     * Get display text for heading level
     */
    static getHeadingDisplayText(level: HeadingLevel): string {
        return level !== HeadingLevel.Paragraph ? `H${level}` : '';
    }

    /**
     * Get tooltip text for heading level
     */
    static getHeadingTooltip(level: HeadingLevel): string {
        return level === HeadingLevel.Paragraph ? 'Paragraph – click to change' : `Heading ${level} – click to change`;
    }
}
