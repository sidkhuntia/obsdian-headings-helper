import { Editor, Notice, App, Modal, Setting } from 'obsidian';
import { HeadingLevel, HeadingHelperSettings } from './types';
import { MarkdownParser } from './parser';
import {
    HeadingChange,
    applyHeadingChanges,
    buildOutline,
    findSkippedLevels,
    readLines
} from './outline';

/** A concrete way to resolve a warning. */
export interface HierarchyFix {
    /** Button text, e.g. "Change to H2". */
    label: string;
    /** Heading edits the fix makes, when it is a set of level changes (zero-based lines). */
    changes?: HeadingChange[];
    /** Performs the fix. Warnings built without an editor have no `run`. */
    run?: () => void;
}

export interface HierarchyWarning {
    type: 'promotion_blocked' | 'demotion_blocked' | 'hierarchy_break' | 'general_warning' | 'level_skip';
    currentLevel: HeadingLevel;
    targetLevel: HeadingLevel;
    message: string;
    /** One based, like the editor's line numbers shown to users. */
    lineNumber: number;
    /** Position of the offending heading in the document outline (document-wide checks only). */
    headingIndex?: number;
    /** What to do about it. Shown as a button on the notice. */
    fix?: HierarchyFix;
}

/** One line of a repair preview. */
export interface RepairPreviewItem {
    /** Zero-based line of the heading. */
    line: number;
    before: string;
    after: string;
}

const BLOCKING_TYPES = ['hierarchy_break', 'demotion_blocked', 'promotion_blocked'];

export class HierarchyChecker {
    private lastWarningTime = 0;
    private lastWarningType = '';
    private readonly DEBOUNCE_TIME = 1500;

    constructor(private settings: HeadingHelperSettings) { }

    async checkAndWarnHierarchy(
        app: App,
        editor: Editor,
        currentLevel: HeadingLevel,
        targetLevel: HeadingLevel,
        lineNumber: number,
        operation: () => void
    ): Promise<void> {
        if (!this.settings.checkHierarchy) {
            operation();
            return;
        }

        const warning = this.checkHierarchy(editor, currentLevel, targetLevel, lineNumber);
        if (!warning) {
            operation();
            return;
        }

        const blocking = this.shouldBlockOperation(warning.type);

        if (this.isRecentDuplicate(warning, lineNumber)) {
            if (blocking) {
                return;
            }
            operation();
            return;
        }

        this.updateLastWarning(warning, lineNumber);

        if (blocking) {
            warning.fix = { label: 'Apply anyway', run: operation };
            this.notify(warning);
            return;
        }

        this.notify(warning);
        operation();
    }

    /**
     * Show a warning. When it carries a fix, the notice gets a button that runs it.
     */
    notify(warning: HierarchyWarning, duration = 5000): Notice {
        const fix = warning.fix;
        if (fix && fix.run && typeof createFragment === 'function') {
            const run = fix.run;
            const fragment = createFragment(frag => {
                frag.createDiv({ text: warning.message });
                const button = frag.createEl('button', { text: fix.label });
                button.addEventListener('click', () => {
                    if (notice) notice.hide();
                    run();
                });
            });
            const notice = new Notice(fragment, Math.max(duration, 10000));
            return notice;
        }
        return new Notice(warning.message, duration);
    }

    /**
     * Document-wide check: headings that skip levels, each with a fix that changes that heading
     * (and re-levels the sub-headings below it) so the structure is consistent again.
     * Pure: the fixes carry their changes but no `run`.
     */
    analyzeLines(lines: readonly string[]): HierarchyWarning[] {
        const outline = buildOutline(lines);
        return findSkippedLevels(outline).map(issue => {
            const skipped = issue.level - issue.parentLevel > 2
                ? `H${issue.parentLevel + 1}-H${issue.level - 1}`
                : `H${issue.parentLevel + 1}`;
            const below = issue.changes.length - 1;
            const message = `Line ${issue.line + 1}: "${issue.title}" jumps from H${issue.parentLevel} to H${issue.level}, ` +
                `skipping ${skipped}. Change it to H${issue.fixedLevel}` +
                (below > 0 ? ` (and re-level ${below} heading${below === 1 ? '' : 's'} below it).` : '.');
            const warning: HierarchyWarning = {
                type: 'level_skip',
                currentLevel: issue.level as HeadingLevel,
                targetLevel: issue.fixedLevel as HeadingLevel,
                lineNumber: issue.line + 1,
                headingIndex: issue.index,
                message,
                fix: {
                    label: below > 0 ? `Fix ${issue.changes.length} headings` : `Change to H${issue.fixedLevel}`,
                    changes: issue.changes
                }
            };
            return warning;
        });
    }

    /** {@link HierarchyChecker.analyzeLines} for an editor; the fixes edit the editor in one undo step. */
    analyzeDocument(editor: Editor): HierarchyWarning[] {
        const warnings = this.analyzeLines(readLines(editor));
        for (const warning of warnings) {
            const fix = warning.fix;
            if (!fix || !fix.changes) continue;
            const changes = fix.changes;
            fix.run = () => {
                if (!applyHeadingChanges(editor, changes)) {
                    new Notice('The note changed since this warning was shown. Run the hierarchy check again.');
                }
            };
        }
        return warnings;
    }

    private isRecentDuplicate(warning: HierarchyWarning, lineNumber: number): boolean {
        const now = Date.now();
        const warningKey = `${warning.type}-${warning.currentLevel}-${warning.targetLevel}-${lineNumber}`;
        return now - this.lastWarningTime < this.DEBOUNCE_TIME && this.lastWarningType === warningKey;
    }

    private updateLastWarning(warning: HierarchyWarning, lineNumber: number): void {
        this.lastWarningTime = Date.now();
        this.lastWarningType = `${warning.type}-${warning.currentLevel}-${warning.targetLevel}-${lineNumber}`;
    }

    private shouldBlockOperation(warningType: string): boolean {
        return BLOCKING_TYPES.indexOf(warningType) !== -1 && !this.settings.allowHierarchyOverride;
    }

    private getHeadingLinesFromSelection(editor: Editor, excludeLineNumber?: number): { level: HeadingLevel; lineNumber: number }[] {
        const selections = editor.listSelections();
        const selectedLines: { level: HeadingLevel; lineNumber: number }[] = [];

        if (selections.length === 0) return selectedLines;

        const selection = selections[0];
        const startLine = Math.min(selection.anchor.line, selection.head.line);
        const endLine = Math.max(selection.anchor.line, selection.head.line);
        const scanned = MarkdownParser.scan(readLines(editor));

        for (let i = startLine; i <= endLine; i++) {
            if (excludeLineNumber !== undefined && i === excludeLineNumber - 1) {
                continue;
            }

            const line = scanned[i];
            if (MarkdownParser.isHeading(line)) {
                selectedLines.push({ level: line.parsed.level, lineNumber: i + 1 });
            }
        }

        return selectedLines;
    }

    private checkHierarchy(
        editor: Editor,
        currentLevel: HeadingLevel,
        targetLevel: HeadingLevel,
        lineNumber: number
    ): HierarchyWarning | null {
        if (currentLevel === targetLevel) return null;

        const isPromotion = targetLevel < currentLevel;
        const isDemotion = targetLevel > currentLevel;
        const allOriginalLevels = this.getHeadingLinesFromSelection(editor);
        const otherExistingLevels = this.getHeadingLinesFromSelection(editor, lineNumber);
        const allOriginalLevelsSet = this.getLevelsSet(allOriginalLevels);
        const otherExistingLevelsSet = this.getLevelsSet(otherExistingLevels);

        if (isPromotion) {
            return this.checkPromotionRules(currentLevel, targetLevel, lineNumber, otherExistingLevelsSet);
        }

        if (isDemotion) {
            return this.checkDemotionRules(currentLevel, targetLevel, lineNumber, allOriginalLevelsSet);
        }

        return null;
    }

    private checkPromotionRules(
        currentLevel: HeadingLevel,
        targetLevel: HeadingLevel,
        lineNumber: number,
        otherExistingLevelsSet: Set<HeadingLevel>
    ): HierarchyWarning | null {
        // Prevent promoting to H1 if H1 already exists elsewhere
        if (targetLevel === HeadingLevel.H1 && currentLevel !== HeadingLevel.H1 && otherExistingLevelsSet.has(HeadingLevel.H1)) {
            return {
                type: 'hierarchy_break',
                currentLevel,
                targetLevel,
                lineNumber,
                message: 'Warning: The current selection contains both H1 and H2 headings. Promoting headings within this selection might affect overall document structure. Please review.'
            };
        }

        return null;
    }

    private checkDemotionRules(
        currentLevel: HeadingLevel,
        targetLevel: HeadingLevel,
        lineNumber: number,
        allOriginalLevelsSet: Set<HeadingLevel>
    ): HierarchyWarning | null {
        // H5 to H6 demotion rule
        if (currentLevel === HeadingLevel.H5 && targetLevel === HeadingLevel.H6 && !this.settings.wrapAfterH6 && allOriginalLevelsSet.has(HeadingLevel.H6)) {
            return {
                type: 'demotion_blocked',
                currentLevel,
                targetLevel,
                lineNumber,
                message: 'Demoting H5 to H6: "Wrap after H6" is disabled, and both H5 and H6 levels exist globally. This can create a dead-end. Consider enabling "Wrap after H6".'
            };
        }

        // H6 demotion reminder when wrap is enabled
        if (this.settings.wrapAfterH6 && currentLevel === HeadingLevel.H6) {
            return {
                type: 'general_warning',
                currentLevel,
                targetLevel,
                lineNumber,
                message: 'Reminder: "Wrap after H6" is enabled. Repeatedly demoting H6 will eventually convert them to Paragraphs. The document contains both H5 and H6 levels.'
            };
        }

        // Prevent H6 to Paragraph when wrap is disabled
        if (currentLevel === HeadingLevel.H6 && targetLevel === HeadingLevel.Paragraph && !this.settings.wrapAfterH6) {
            return {
                type: 'demotion_blocked',
                currentLevel,
                targetLevel: HeadingLevel.H6,
                lineNumber,
                message: 'Cannot demote H6 to paragraph: "Wrap after H6" is disabled. enable this setting to allow conversion to paragraph.'
            };
        }

        // Paragraph cascade rule
        if (this.settings.wrapAfterH6 &&
            targetLevel === HeadingLevel.Paragraph &&
            currentLevel >= HeadingLevel.H1 &&
            currentLevel <= HeadingLevel.H5 &&
            allOriginalLevelsSet.has(HeadingLevel.H6)) {
            return {
                type: 'hierarchy_break',
                currentLevel,
                targetLevel,
                lineNumber,
                message: `Converting ${this.levelToString(currentLevel)} to Paragraph might orphan existing lower-level headings (e.g., ${this.levelToString((currentLevel + 1) as HeadingLevel)}). Review structure.`
            };
        }

        return null;
    }

    private getLevelsSet(headingLines: { level: HeadingLevel; lineNumber: number }[]): Set<HeadingLevel> {
        return new Set(headingLines.map(line => line.level));
    }

    private levelToString(level: HeadingLevel): string {
        return level === HeadingLevel.Paragraph ? 'Paragraph' : `H${level}`;
    }
}

/* ------------------------------------------------------------------ */
/* Repair preview                                                       */
/* ------------------------------------------------------------------ */

/** Modal listing the line changes of a repair. Resolves true on "Repair", false on cancel/close. */
export class RepairPreviewModal extends Modal {
    private settled = false;

    constructor(app: App, private items: RepairPreviewItem[], private onResult: (apply: boolean) => void) {
        super(app);
    }

    onOpen(): void {
        const { contentEl } = this;
        const count = this.items.length;
        this.titleEl.setText('Repair heading hierarchy');
        contentEl.createEl('p', {
            text: `${count} heading${count === 1 ? '' : 's'} will change so that no level is skipped. ` +
                'Nothing is changed until you confirm, and the whole repair is one undo step.'
        });

        const list = contentEl.createEl('ul', { cls: 'heading-helper-repair-list' });
        for (const item of this.items) {
            const row = list.createEl('li');
            row.createEl('div', { text: `Line ${item.line + 1}` });
            row.createEl('code', { text: item.before.trim() });
            row.createSpan({ text: '  →  ' });
            row.createEl('code', { text: item.after.trim() });
        }

        new Setting(contentEl)
            .addButton(button => button
                .setButtonText(`Repair ${count} heading${count === 1 ? '' : 's'}`)
                .setCta()
                .onClick(() => this.finish(true)))
            .addButton(button => button
                .setButtonText('Cancel')
                .onClick(() => this.finish(false)));
    }

    onClose(): void {
        this.contentEl.empty();
        this.finish(false);
    }

    private finish(apply: boolean): void {
        if (this.settled) return;
        this.settled = true;
        this.onResult(apply);
        this.close();
    }
}

export function confirmRepairPreview(app: App, items: RepairPreviewItem[]): Promise<boolean> {
    return new Promise(resolve => new RepairPreviewModal(app, items, resolve).open());
}
