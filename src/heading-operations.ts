import { Editor, App, Notice } from 'obsidian';
import { HeadingLevel, HeadingHelperSettings, LineInfo, CycleToken, parseCycleOrder, nextInCycle } from './types';
import { DocLine, LevelTarget, MarkdownParser } from './parser';
import {
    HierarchyChecker,
    HierarchyWarning,
    RepairPreviewItem,
    confirmRepairPreview
} from './hierarchy-checker';
import {
    HeadingChange,
    LineEdit,
    OutlineEntry,
    applyHeadingChanges,
    applyLineEdits,
    buildChangeEdits,
    buildLineEdit,
    buildOutline,
    findSkippedLevels,
    headingIndexAt,
    planRepair,
    readLines,
    sectionEnd
} from './outline';

interface TransformationRequest {
    lineNum: number;
    currentLevel: HeadingLevel;
    /** Level the line gets; Paragraph (0) for the List and Text states. */
    targetLevel: HeadingLevel;
    /** What the line is converted to. */
    target: LevelTarget;
}

interface HierarchyIssue {
    type: HierarchyWarning['type'];
    message: string;
    currentLevel?: HeadingLevel;
    targetLevel?: HeadingLevel;
    lineNumber?: number;
}

type OperationType = 'up' | 'down' | 'cycle' | 'set';

interface Doc {
    lines: string[];
    scanned: DocLine[];
}

/** What a repair would do, computed without touching the document. */
export interface RepairPlan {
    changes: HeadingChange[];
    edits: LineEdit[];
    items: RepairPreviewItem[];
}

export interface HeadingOperationsOptions {
    /**
     * Shows the repair preview and resolves true to go ahead. Defaults to a modal when an `App` is
     * available; without an `App` there is nothing to show a preview in and the repair is applied directly.
     */
    confirmRepair?: (items: RepairPreviewItem[]) => Promise<boolean>;
}

const BLOCKING_TYPES: ReadonlyArray<HierarchyWarning['type']> = ['hierarchy_break', 'demotion_blocked', 'promotion_blocked'];
const STALE_MESSAGE = 'The note changed since this warning was shown. Nothing was applied.';

export class HeadingOperations {
    private hierarchyChecker: HierarchyChecker;

    constructor(
        private settings: HeadingHelperSettings,
        private app?: App,
        private options: HeadingOperationsOptions = {}
    ) {
        this.hierarchyChecker = new HierarchyChecker(settings);
    }

    /**
     * Cycle heading level for current line or selection.
     *
     * With an empty `cycleOrder` setting only headings are cycled (H1 -> ... -> H6 -> paragraph). With a custom
     * order (e.g. "H1,H2,H3,List,Text") headings, and list/plain lines whose state is part of the order, move to
     * the next state; the order wraps around in both directions. All selections are handled as one edit (one undo step).
     */
    async cycleHeading(editor: Editor, direction: 'up' | 'down' | 'cycle' = 'cycle'): Promise<void> {
        if (!this.settings.enableCycling) return;

        const doc = this.readDoc(editor);
        const selected = this.selectedLines(editor);
        const order = parseCycleOrder(this.settings.cycleOrder).order;
        const custom = order.length > 0;
        const transformations = custom
            ? this.planCustomCycle(doc, selected, order, direction)
            : this.planBuiltInCycle(doc, selected, direction);

        await this.executeBatchTransformation(editor, doc, transformations, direction, selected, custom);
    }

    /**
     * Set specific heading level for current line or selection - only works with headings.
     * `lineNumber` is one based.
     */
    async setHeadingLevel(editor: Editor, targetLevel: HeadingLevel, lineNumber?: number): Promise<void> {
        if (lineNumber !== undefined) {
            await this.setSpecificLine(editor, targetLevel, lineNumber);
        } else {
            await this.setSelectionLevel(editor, targetLevel);
        }
    }

    /**
     * Promote (`delta` -1) or demote (+1) a whole section: the heading and every sub-heading below it move
     * together, so the relative structure is kept. `line` is the zero-based heading line (any line inside a
     * section selects that section); without it the sections under all cursors/selections are shifted.
     * Nested selections shift once. Nothing changes if any heading would leave H1-H6.
     * One undo step. Returns whether anything was changed.
     */
    async shiftSection(editor: Editor, delta: 1 | -1, line?: number): Promise<boolean> {
        const doc = this.readDoc(editor);
        const outline = buildOutline(doc.lines, doc.scanned);
        if (outline.length === 0) {
            new Notice('There are no headings in this note.');
            return false;
        }

        const anchors = this.sectionAnchors(editor, outline, doc.lines.length, line);
        if (anchors.length === 0) {
            new Notice('Put the cursor in a section (below a heading) first.');
            return false;
        }

        const changes: HeadingChange[] = [];
        const newLevels = outline.map(h => h.level);
        for (const index of anchors) {
            const end = sectionEnd(outline, index, doc.lines.length);
            for (let j = index; j < outline.length && outline[j].line < end; j++) {
                const level = outline[j].level + delta;
                if (level < HeadingLevel.H1 || level > HeadingLevel.H6) {
                    new Notice(delta === -1
                        ? `Cannot promote "${outline[index].title}": its section contains an H1 heading.`
                        : `Cannot demote "${outline[index].title}": its section contains an H6 heading.`);
                    return false;
                }
                newLevels[j] = level;
                changes.push({ line: outline[j].line, from: outline[j].level as HeadingLevel, to: level as HeadingLevel });
            }
        }

        const edits = buildChangeEdits(doc.lines, doc.scanned, changes);
        if (!edits || !applyLineEdits(editor, edits)) return false;

        if (this.settings.checkHierarchy) {
            const before = new Set(findSkippedLevels(outline).map(issue => issue.index));
            const introduced = new Set<number>();
            findSkippedLevels(outline.map((h, i) => ({ line: h.line, level: newLevels[i], title: h.title })))
                .forEach(issue => { if (!before.has(issue.index)) introduced.add(issue.index); });
            if (introduced.size > 0) this.warnAboutIntroducedSkips(editor, introduced);
        }
        return true;
    }

    /**
     * What "repair hierarchy" would change, without changing anything: every heading that skips a level
     * (H1 -> H3) is pulled up to the next level, sub-headings follow. Top-level headings keep their level.
     */
    previewRepair(editor: Editor): RepairPlan {
        const doc = this.readDoc(editor);
        const changes = planRepair(buildOutline(doc.lines, doc.scanned));
        const edits = buildChangeEdits(doc.lines, doc.scanned, changes) || [];
        return {
            changes,
            edits,
            items: edits.map(edit => ({
                line: edit.fromLine,
                before: edit.before.split('\n')[0],
                after: edit.text
            }))
        };
    }

    /**
     * Repair every skipped heading level in the note after showing a preview of each change.
     * Applies all changes as one undo step. Resolves true when something was changed.
     */
    async repairHierarchy(editor: Editor): Promise<boolean> {
        const snapshot = editor.getValue();
        const plan = this.previewRepair(editor);
        if (plan.edits.length === 0) {
            new Notice('The heading hierarchy has no skipped levels. Nothing to repair.');
            return false;
        }

        const confirm = this.options.confirmRepair
            || (this.app ? (items: RepairPreviewItem[]) => confirmRepairPreview(this.app as App, items) : null);
        if (confirm && !(await confirm(plan.items))) return false;

        // The note may have been edited while the preview was open.
        if (editor.getValue() !== snapshot) {
            new Notice('The note changed while the preview was open. Run the repair again.');
            return false;
        }
        if (!applyLineEdits(editor, plan.edits)) return false;

        new Notice(`Repaired ${plan.edits.length} heading${plan.edits.length === 1 ? '' : 's'}.`);
        return true;
    }

    /* -------------------------------------------------------------- */
    /* Planning                                                         */
    /* -------------------------------------------------------------- */

    private readDoc(editor: Editor): Doc {
        const lines = readLines(editor);
        return { lines, scanned: MarkdownParser.scan(lines) };
    }

    /** Sorted, de-duplicated lines covered by all selections (so overlapping cursors never act twice). */
    private selectedLines(editor: Editor): number[] {
        const count = editor.lineCount();
        const set = new Set<number>();
        for (const selection of editor.listSelections()) {
            const start = Math.max(0, Math.min(selection.anchor.line, selection.head.line));
            const end = Math.min(count - 1, Math.max(selection.anchor.line, selection.head.line));
            for (let line = start; line <= end; line++) set.add(line);
        }
        return Array.from(set).sort((a, b) => a - b);
    }

    private planBuiltInCycle(doc: Doc, selected: number[], direction: 'up' | 'down' | 'cycle'): TransformationRequest[] {
        const transformations: TransformationRequest[] = [];
        for (const lineNum of selected) {
            const line = doc.scanned[lineNum];
            if (!MarkdownParser.isHeading(line)) continue;

            const current = line.parsed.level;
            const newLevel = MarkdownParser.cycleHeading(current, direction, this.settings.wrapAfterH6);
            const constrainedLevel = this.applyLevelConstraints(newLevel);

            if (constrainedLevel !== current) {
                transformations.push({ lineNum, currentLevel: current, targetLevel: constrainedLevel, target: constrainedLevel });
            }
        }
        return transformations;
    }

    private planCustomCycle(
        doc: Doc,
        selected: number[],
        order: CycleToken[],
        direction: 'up' | 'down' | 'cycle'
    ): TransformationRequest[] {
        const transformations: TransformationRequest[] = [];
        for (const lineNum of selected) {
            const line = doc.scanned[lineNum];
            if (!line || line.kind !== 'text') continue;

            const parsed = line.parsed;
            const isHeading = parsed.level !== HeadingLevel.Paragraph;
            // Blank lines never take part; plain/list lines only when their state is part of the order.
            if (!isHeading && parsed.content === '') continue;
            const current = MarkdownParser.tokenOf(parsed);
            if (!isHeading && order.indexOf(current) === -1) continue;

            let target = MarkdownParser.targetOf(nextInCycle(order, current, direction));
            if (typeof target === 'number' && target !== HeadingLevel.Paragraph) {
                target = this.applyLevelConstraints(target);
            }
            const unchanged = typeof target === 'number' ? target === parsed.level : target === current;
            if (unchanged) continue;

            transformations.push({
                lineNum,
                currentLevel: parsed.level,
                targetLevel: typeof target === 'number' ? target : HeadingLevel.Paragraph,
                target
            });
        }
        return transformations;
    }

    private async setSpecificLine(editor: Editor, targetLevel: HeadingLevel, lineNumber: number): Promise<void> {
        const doc = this.readDoc(editor);
        const line = lineNumber - 1;
        const scanned = doc.scanned[line];
        if (!MarkdownParser.isHeading(scanned)) return;

        const currentLevel = scanned.parsed.level;
        const operation = () => {
            // The operation can run later (from a warning button): make sure the line is still that heading.
            const fresh = this.readDoc(editor);
            const freshLine = fresh.scanned[line];
            if (!MarkdownParser.isHeading(freshLine) || freshLine.parsed.level !== currentLevel
                || fresh.lines[line] !== doc.lines[line]) {
                new Notice(STALE_MESSAGE);
                return;
            }
            const edit = buildLineEdit(fresh.lines, fresh.scanned, line, targetLevel);
            if (edit) applyLineEdits(editor, [edit]);
        };

        if (this.app) {
            await this.hierarchyChecker.checkAndWarnHierarchy(
                this.app,
                editor,
                currentLevel,
                targetLevel,
                lineNumber,
                operation
            );
        } else {
            operation();
        }
    }

    private async setSelectionLevel(editor: Editor, targetLevel: HeadingLevel): Promise<void> {
        const doc = this.readDoc(editor);
        const selected = this.selectedLines(editor);
        const transformations: TransformationRequest[] = [];

        for (const lineNum of selected) {
            const line = doc.scanned[lineNum];
            if (MarkdownParser.isHeading(line) && line.parsed.level !== targetLevel) {
                transformations.push({ lineNum, currentLevel: line.parsed.level, targetLevel, target: targetLevel });
            }
        }

        await this.executeBatchTransformation(editor, doc, transformations, 'set', selected, false);
    }

    /** Indices of the sections to shift: the ones under the cursors/selections (or at `line`), outermost only. */
    private sectionAnchors(editor: Editor, outline: OutlineEntry[], lineCount: number, line?: number): number[] {
        const found = new Set<number>();
        if (line !== undefined) {
            if (line >= 0 && line < lineCount) {
                const index = headingIndexAt(outline, line);
                if (index !== -1) found.add(index);
            }
        } else {
            for (const selection of editor.listSelections()) {
                const start = Math.min(selection.anchor.line, selection.head.line);
                const end = Math.max(selection.anchor.line, selection.head.line);
                const first = headingIndexAt(outline, start);
                if (first !== -1) found.add(first);
                outline.forEach((heading, index) => {
                    if (heading.line > start && heading.line <= end) found.add(index);
                });
            }
        }

        const kept: number[] = [];
        let coveredUntil = -1;
        for (const index of Array.from(found).sort((a, b) => a - b)) {
            if (outline[index].line < coveredUntil) continue;
            kept.push(index);
            coveredUntil = sectionEnd(outline, index, lineCount);
        }
        return kept;
    }

    private warnAboutIntroducedSkips(editor: Editor, introduced: Set<number>): void {
        const warnings = this.hierarchyChecker.analyzeDocument(editor)
            .filter(w => w.headingIndex !== undefined && introduced.has(w.headingIndex));
        if (warnings.length === 0) return;

        const first = warnings[0];
        const changes: HeadingChange[] = [];
        warnings.forEach(w => {
            if (w.fix && w.fix.changes) changes.push(...w.fix.changes);
        });
        const extra = warnings.length - 1;
        this.hierarchyChecker.notify({
            ...first,
            message: extra > 0
                ? `${first.message} (${extra} more heading${extra === 1 ? '' : 's'} skip levels too.)`
                : first.message,
            fix: {
                label: warnings.length > 1 || changes.length > 1 ? `Fix ${changes.length} headings` : (first.fix ? first.fix.label : 'Fix'),
                changes,
                run: () => {
                    if (!applyHeadingChanges(editor, changes)) new Notice(STALE_MESSAGE);
                }
            }
        });
    }

    /* -------------------------------------------------------------- */
    /* Executing and checking a batch                                   */
    /* -------------------------------------------------------------- */

    /**
     * Execute batch transformation: plan all changes, check the hierarchy of the result once, then apply
     * everything as a single editor transaction (a single undo step, nothing to revert when blocked).
     */
    private async executeBatchTransformation(
        editor: Editor,
        doc: Doc,
        transformations: TransformationRequest[],
        operationType: OperationType,
        selectedLines: number[],
        customOrder = false
    ): Promise<void> {
        if (transformations.length === 0) return;

        const edits: LineEdit[] = [];
        for (const t of transformations) {
            const edit = buildLineEdit(doc.lines, doc.scanned, t.lineNum, t.target);
            if (edit) edits.push(edit);
        }
        if (edits.length === 0) return;

        const apply = () => applyLineEdits(editor, edits);

        if (this.app && this.settings.checkHierarchy) {
            const shouldContinue = this.checkBatchHierarchy(
                doc,
                transformations,
                operationType,
                selectedLines,
                customOrder,
                () => {
                    if (editor.getValue() !== doc.lines.join('\n') || !apply()) new Notice(STALE_MESSAGE);
                }
            );
            if (!shouldContinue) return;
        }

        apply();
    }

    /**
     * Check hierarchy for batch operations - returns false if operation should be blocked
     */
    private checkBatchHierarchy(
        doc: Doc,
        transformations: TransformationRequest[],
        operationType: OperationType,
        selectedLines: number[],
        customOrder: boolean,
        applyAnyway: () => void
    ): boolean {
        const batchIssues = this.analyzeBatchTransformation(doc, transformations, selectedLines, customOrder);
        if (batchIssues.length === 0) return true;

        const primaryIssue = batchIssues[0];
        const representativeTransformation = this.findRepresentativeTransformation(transformations, primaryIssue);
        const details = this.buildWarningDetails(primaryIssue, representativeTransformation);

        const warning: HierarchyWarning = {
            type: details.type,
            currentLevel: details.currentLevel,
            targetLevel: details.targetLevel,
            lineNumber: details.lineNumber,
            message: details.message
        };

        // Allow 'set' operations after warning
        if (operationType === 'set') {
            this.hierarchyChecker.notify(warning);
            return true;
        }

        const isBlockingWarning = BLOCKING_TYPES.indexOf(warning.type) !== -1;
        const blocked = isBlockingWarning && !this.settings.allowHierarchyOverride;
        if (blocked) {
            warning.fix = {
                label: 'Apply anyway',
                changes: transformations
                    .filter(t => t.currentLevel !== HeadingLevel.Paragraph && t.targetLevel !== HeadingLevel.Paragraph)
                    .map(t => ({ line: t.lineNum, from: t.currentLevel, to: t.targetLevel })),
                run: applyAnyway
            };
        }
        this.hierarchyChecker.notify(warning);
        return !blocked;
    }

    private findRepresentativeTransformation(transformations: TransformationRequest[], issue: HierarchyIssue): TransformationRequest {
        return transformations.find(t => t.lineNum === (issue.lineNumber ? issue.lineNumber - 1 : -1)) ||
            transformations.find(t => t.currentLevel === issue.currentLevel && t.targetLevel === issue.targetLevel) ||
            transformations[0];
    }

    private buildWarningDetails(issue: HierarchyIssue, transformation: TransformationRequest) {
        return {
            type: issue.type,
            currentLevel: issue.currentLevel ?? transformation.currentLevel,
            targetLevel: issue.targetLevel ?? transformation.targetLevel,
            lineNumber: issue.lineNumber ?? (transformation ? transformation.lineNum + 1 : 0),
            message: issue.message
        };
    }

    /**
     * Analyze batch transformation for hierarchy issues. Works on the planned result: nothing has been
     * written to the editor yet.
     */
    private analyzeBatchTransformation(
        doc: Doc,
        transformations: TransformationRequest[],
        selectedLines: number[],
        customOrder: boolean
    ): HierarchyIssue[] {
        const issues: HierarchyIssue[] = [];
        if (transformations.length === 0) return issues;

        const targets = new Map<number, HeadingLevel>();
        transformations.forEach(t => targets.set(t.lineNum, t.targetLevel));
        const levelAfter = (line: number): HeadingLevel => {
            const planned = targets.get(line);
            if (planned !== undefined) return planned;
            const scanned = doc.scanned[line];
            return MarkdownParser.isHeading(scanned) ? scanned.parsed.level : HeadingLevel.Paragraph;
        };
        const levelBefore = (line: number): HeadingLevel => {
            const scanned = doc.scanned[line];
            return MarkdownParser.isHeading(scanned) ? scanned.parsed.level : HeadingLevel.Paragraph;
        };

        const minTransformedLineNum = Math.min(...transformations.map(t => t.lineNum));
        const maxTransformedLineNum = Math.max(...transformations.map(t => t.lineNum));
        const selectionLevelsAfterTransform = new Set<HeadingLevel>();
        for (const line of selectedLines) {
            if (line < minTransformedLineNum || line > maxTransformedLineNum) continue;
            const level = levelAfter(line);
            if (level !== HeadingLevel.Paragraph) selectionLevelsAfterTransform.add(level);
        }

        // Check critical blocks
        this.checkCriticalBlocks(transformations, levelBefore, selectedLines, customOrder, issues);

        // Check general warnings
        this.checkGeneralWarnings(transformations, selectionLevelsAfterTransform, customOrder, issues);

        return this.deduplicateIssues(issues);
    }

    private checkCriticalBlocks(
        transformations: TransformationRequest[],
        levelBefore: (line: number) => HeadingLevel,
        selectedLines: number[],
        customOrder: boolean,
        issues: HierarchyIssue[]
    ): void {
        // With a custom cycle order the user chose the transitions explicitly: "Wrap after H6" does not apply.
        const wrapRulesApply = !customOrder && !this.settings.wrapAfterH6;

        // H6 to Paragraph violation
        transformations.forEach(t => {
            if (t.currentLevel === HeadingLevel.H6 && t.targetLevel === HeadingLevel.Paragraph && wrapRulesApply) {
                issues.push({
                    type: 'demotion_blocked',
                    message: 'Cannot demote H6 to paragraph: "Wrap after H6" is disabled.',
                    currentLevel: t.currentLevel,
                    targetLevel: t.targetLevel,
                    lineNumber: t.lineNum + 1
                });
            }
        });

        // Promotion to H1 when H1 exists in original selection
        const promotionsToH1 = transformations.filter(t => t.targetLevel === HeadingLevel.H1 && t.currentLevel > HeadingLevel.H1);
        if (promotionsToH1.length > 0) {
            const preExistingH1 = selectedLines.some(line =>
                !promotionsToH1.some(p => p.lineNum === line) && levelBefore(line) === HeadingLevel.H1);
            if (preExistingH1) {
                promotionsToH1.forEach(t => {
                    issues.push({
                        type: 'promotion_blocked',
                        message: 'Cannot promote to H1: An H1 heading already existed within the original selection.',
                        currentLevel: t.currentLevel,
                        targetLevel: t.targetLevel,
                        lineNumber: t.lineNum + 1
                    });
                });
            }
        }

        // H5 to H6 demotion when H6 exists and wrap disabled
        if (wrapRulesApply) {
            const demotionsH5ToH6 = transformations.filter(t => t.currentLevel === HeadingLevel.H5 && t.targetLevel === HeadingLevel.H6);
            if (demotionsH5ToH6.length > 0) {
                const preExistingH6 = selectedLines.some(line =>
                    !demotionsH5ToH6.some(d => d.lineNum === line) && levelBefore(line) === HeadingLevel.H6);
                if (preExistingH6) {
                    demotionsH5ToH6.forEach(t => {
                        issues.push({
                            type: 'demotion_blocked',
                            message: 'Cannot demote H5 to H6: an H6 already existed in the original selection, and "Wrap after H6" is disabled.',
                            currentLevel: t.currentLevel,
                            targetLevel: t.targetLevel,
                            lineNumber: t.lineNum + 1
                        });
                    });
                }
            }
        }
    }

    private checkGeneralWarnings(
        transformations: TransformationRequest[],
        selectionLevelsAfterTransform: Set<HeadingLevel>,
        customOrder: boolean,
        issues: HierarchyIssue[]
    ): void {
        const hasBlockingH1Issue = issues.some(i => i.type === 'promotion_blocked' && i.targetLevel === HeadingLevel.H1);
        const hasBlockingH6Issue = issues.some(i => i.type === 'demotion_blocked' &&
            (i.targetLevel === HeadingLevel.H6 || i.currentLevel === HeadingLevel.H6));

        // General warning: Selection contains H1 and H2
        if (!hasBlockingH1Issue && selectionLevelsAfterTransform.has(HeadingLevel.H1) && selectionLevelsAfterTransform.has(HeadingLevel.H2)) {
            const firstH1OrH2Line = transformations.find(t => t.targetLevel === HeadingLevel.H1 || t.targetLevel === HeadingLevel.H2) || transformations[0];
            issues.push({
                type: 'general_warning',
                message: 'Warning: The selection now contains both H1 and H2 headings. This might affect document structure.',
                currentLevel: firstH1OrH2Line?.currentLevel,
                targetLevel: firstH1OrH2Line?.targetLevel,
                lineNumber: firstH1OrH2Line ? firstH1OrH2Line.lineNum + 1 : undefined
            });
        }

        // General warning: Selection contains H5 and H6 with wrap disabled
        if (!hasBlockingH6Issue && !customOrder && !this.settings.wrapAfterH6 &&
            selectionLevelsAfterTransform.has(HeadingLevel.H5) && selectionLevelsAfterTransform.has(HeadingLevel.H6)) {
            const firstH5OrH6Line = transformations.find(t => t.targetLevel === HeadingLevel.H5 || t.targetLevel === HeadingLevel.H6) || transformations[0];
            issues.push({
                type: 'general_warning',
                message: 'Warning: Selection now contains H5 and H6 headings, and "Wrap after H6" is disabled. This may lead to H6 dead-ends.',
                currentLevel: firstH5OrH6Line?.currentLevel,
                targetLevel: firstH5OrH6Line?.targetLevel,
                lineNumber: firstH5OrH6Line ? firstH5OrH6Line.lineNum + 1 : undefined
            });
        }
    }

    private deduplicateIssues(issues: HierarchyIssue[]): HierarchyIssue[] {
        const uniqueIssues: HierarchyIssue[] = [];
        const seenIssues = new Set<string>();

        for (const issue of issues) {
            const key = issue.lineNumber ? `${issue.lineNumber}-${issue.message}` : issue.message;
            if (!seenIssues.has(key)) {
                uniqueIssues.push(issue);
                seenIssues.add(key);
            }
        }

        return uniqueIssues;
    }

    /* -------------------------------------------------------------- */
    /* Queries and small helpers                                        */
    /* -------------------------------------------------------------- */

    /**
     * Get line info for all lines with headings or content. Lines in code fences, front matter and
     * the like are reported as plain lines.
     */
    getLineInfo(editor: Editor): LineInfo[] {
        const doc = this.readDoc(editor);
        const lineInfos: LineInfo[] = [];

        for (let lineNumber = 0; lineNumber < doc.lines.length; lineNumber++) {
            const text = doc.lines[lineNumber];
            const parsed = doc.scanned[lineNumber].parsed;

            // Include lines that have content or are headings
            if (text.trim() !== '' || parsed.level !== HeadingLevel.Paragraph) {
                lineInfos.push({
                    lineNumber: lineNumber + 1, // 1-based line numbers
                    text,
                    headingLevel: parsed.level,
                    indent: parsed.indent,
                    listMarker: parsed.listMarker,
                    headingMarker: parsed.headingMarker,
                    content: parsed.content
                });
            }
        }

        return lineInfos;
    }

    /**
     * Batch operation for multiple lines (one based). All lines change in one undo step; lines inside code
     * fences, front matter and similar blocks are left alone.
     */
    batchTransform(editor: Editor, lineNumbers: number[], targetLevel: HeadingLevel): void {
        const doc = this.readDoc(editor);
        const edits: LineEdit[] = [];
        const seen = new Set<number>();

        for (const lineNumber of lineNumbers) {
            const line = lineNumber - 1; // Convert to 0-based
            if (seen.has(line)) continue;
            seen.add(line);
            const edit = buildLineEdit(doc.lines, doc.scanned, line, targetLevel);
            if (edit) edits.push(edit);
        }

        applyLineEdits(editor, edits);
    }

    /**
     * Smart heading promotion that respects hierarchy
     * This will promote the heading to the next level
     * @param editor The editor instance
     * @returns void
     */
    smartPromote(editor: Editor): void {
        this.cycleHeading(editor, 'up');
    }

    /**
     * Smart heading demotion that respects hierarchy
     * This will demote the heading to the previous level
     * @param editor The editor instance
     * @returns void
     */
    smartDemote(editor: Editor): void {
        this.cycleHeading(editor, 'down');
    }

    /**
     * Apply min/max constraints to a heading level
     * @param level The heading level to constrain
     * @returns The constrained heading level
     */
    private applyLevelConstraints(level: HeadingLevel): HeadingLevel {
        if (level === HeadingLevel.Paragraph) {
            return level; // Paragraph is always allowed
        }

        // Apply min/max constraints
        if (level < this.settings.minLevel) {
            return this.settings.minLevel;
        }

        if (level > this.settings.maxLevel) {
            return this.settings.maxLevel;
        }

        return level;
    }

    /**
     * Get heading level for a specific line (zero based). Lines that are not real headings
     * (code, front matter, ...) are paragraphs.
     */
    getHeadingLevel(editor: Editor, lineNumber: number): HeadingLevel {
        const doc = this.readDoc(editor);
        const line = doc.scanned[lineNumber];
        return MarkdownParser.isHeading(line) ? line.parsed.level : HeadingLevel.Paragraph;
    }
}
