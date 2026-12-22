import { Plugin, Editor } from 'obsidian';
import { HeadingLevel, HeadingHelperSettings, normalizeSettings } from './types';
import { breadcrumbs } from './breadcrumbs';
import type { Extension } from '@codemirror/state';
import { HeadingHelperSettingTab } from './settings';
import { HeadingOperations } from './heading-operations';
import { registerSectionCommands } from './section-commands';
import { GutterBadgeManager } from './gutter-badge';

export default class HeadingHelperPlugin extends Plugin {
    settings: HeadingHelperSettings;
    private headingOps: HeadingOperations;
    private extensions: Extension[] = [];
    private badgeManager: GutterBadgeManager;

    async onload(): Promise<void> {
        await this.loadSettings();
        this.initializeComponents();
        this.registerCommands();
        this.registerEditorExtensions();
        this.addSettingTab(new HeadingHelperSettingTab(this.app, this));
    }

    async loadSettings(): Promise<void> {
        this.settings = normalizeSettings(await this.loadData() as Partial<HeadingHelperSettings> | null);
    }

    async saveSettings(): Promise<void> {
        await this.saveData(this.settings);
        this.updateComponents();
        this.app.workspace.updateOptions();
    }

    private initializeComponents(): void {
        this.headingOps = new HeadingOperations(this.settings, this.app);
        this.badgeManager = new GutterBadgeManager(
            this.settings,
            (line, level, editor) => { void this.headingOps.setHeadingLevel(editor, level, line); },
            (line, delta, editor) => { void this.headingOps.shiftSection(editor, delta, line - 1); },
            this.app
        );
    }

    private updateComponents(): void {
        this.headingOps = new HeadingOperations(this.settings, this.app);
        this.badgeManager.updateSettings(this.settings);
        this.refreshExtensions();
    }

    private registerCommands(): void {
        registerSectionCommands(this);
        for (const delta of [-1, 1] as const) {
            this.addCommand({
                id: delta === -1 ? 'promote-section' : 'demote-section',
                name: delta === -1 ? 'Promote section' : 'Demote section',
                editorCallback: editor => this.headingOps.shiftSection(editor, delta)
            });
        }
        this.addCommand({
            id: 'repair-hierarchy',
            name: 'Preview and repair heading hierarchy',
            editorCallback: editor => this.headingOps.repairHierarchy(editor)
        });

        // Cycle heading command
        this.addCommand({
            id: 'cycle-heading',
            name: 'Cycle heading level',
            icon: 'heading',
            editorCallback: (editor: Editor) => this.headingOps.cycleHeading(editor, 'cycle')
        });

        // Heading promotion/demotion commands
        this.addCommand({
            id: 'heading-up',
            name: 'Decrease heading level',
            icon: 'chevron-up',
            editorCallback: (editor: Editor) => this.headingOps.cycleHeading(editor, 'up')
        });

        this.addCommand({
            id: 'heading-down',
            name: 'Increase heading level',
            icon: 'chevron-down',
            editorCallback: (editor: Editor) => this.headingOps.cycleHeading(editor, 'down')
        });

        // Individual heading level commands
        for (let level = 1; level <= 6; level++) {
            this.addCommand({
                id: `set-heading-${level}`,
                name: `Set as heading ${level}`,
                editorCallback: (editor: Editor) =>
                    this.headingOps.setHeadingLevel(editor, level)
            });
        }

        // Paragraph command
        this.addCommand({
            id: 'set-paragraph',
            name: 'Set as paragraph',
            editorCallback: (editor: Editor) =>
                this.headingOps.setHeadingLevel(editor, HeadingLevel.Paragraph)
        });
    }

    private registerEditorExtensions(): void {
        this.refreshExtensions();
        this.registerEditorExtension(this.extensions);
    }

    private refreshExtensions(): void {
        this.extensions.length = 0;
        this.extensions.push(this.badgeManager.getExtension());
        if (this.settings.showBreadcrumbs) this.extensions.push(breadcrumbs(this.settings));
    }

    // Public API for other plugins
    public getHeadingLevel(editor: Editor, lineNumber: number): HeadingLevel {
        return this.headingOps.getHeadingLevel(editor, lineNumber);
    }

    public async setHeadingLevel(editor: Editor, targetLevel: HeadingLevel, lineNumber?: number): Promise<void> {
        await this.headingOps.setHeadingLevel(editor, targetLevel, lineNumber);
    }

    public async cycleHeading(editor: Editor, direction: 'up' | 'down' | 'cycle' = 'cycle'): Promise<void> {
        await this.headingOps.cycleHeading(editor, direction);
    }
} 