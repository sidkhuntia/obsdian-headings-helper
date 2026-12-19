import { App, ButtonComponent, ColorComponent, PluginSettingTab, Setting, debounce } from 'obsidian';
import {
    BadgeStyle,
    DEFAULT_SETTINGS,
    HeadingLevel,
    HeadingHelperSettings,
    normalizeSettings,
    parseCycleOrder
} from './types';
import HeadingHelperPlugin from './main';

export { DEFAULT_SETTINGS, normalizeSettings, parseCycleOrder };

const BADGE_STYLE_LABELS: { [style in BadgeStyle]: string } = {
    'standard': 'Standard (filled, "H2")',
    'compact': 'Compact (filled, "2")',
    'minimal': 'Minimal (number only)',
    'text-only': 'Text only ("H2")'
};

const TEXT_SAVE_DELAY_MS = 600;

function toLines(value: string): string[] {
    return value
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0);
}

export class HeadingHelperSettingTab extends PluginSettingTab {
    plugin: HeadingHelperPlugin;

    constructor(app: App, plugin: HeadingHelperPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        // Fill in fields that older saved settings do not have yet.
        Object.assign(this.plugin.settings, normalizeSettings(this.plugin.settings));

        this.addHeadingSettings(containerEl);
        this.addGutterSettings(containerEl);
        this.addExclusionSettings(containerEl);
        this.addHierarchySettings(containerEl);
        this.addHelpSection(containerEl);
    }

    private get settings(): HeadingHelperSettings {
        return this.plugin.settings;
    }

    private async save(): Promise<void> {
        await this.plugin.saveSettings();
    }

    private addHeadingSettings(containerEl: HTMLElement): void {
        new Setting(containerEl)
            .setName('Enable heading cycling')
            .setDesc('Allow cycling through heading levels with commands')
            .addToggle(toggle => toggle
                .setValue(this.settings.enableCycling)
                .onChange(async (value) => {
                    this.settings.enableCycling = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Wrap after H6')
            .setDesc('Allow H6 to demote to paragraph. If disabled, H6 will remain H6 when demoted.')
            .addToggle(toggle => toggle
                .setValue(this.settings.wrapAfterH6)
                .onChange(async (value) => {
                    this.settings.wrapAfterH6 = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Minimum heading level')
            .setDesc('The minimum heading level for cycling operations')
            .addDropdown(dropdown => {
                for (let level = HeadingLevel.H1; level <= HeadingLevel.H6; level++) {
                    dropdown.addOption(level.toString(), `H${level}`);
                }
                return dropdown
                    .setValue(this.settings.minLevel.toString())
                    .onChange(async (value) => {
                        this.settings.minLevel = parseInt(value) as HeadingLevel;
                        await this.save();
                    });
            });

        new Setting(containerEl)
            .setName('Maximum heading level')
            .setDesc('The maximum heading level for cycling operations')
            .addDropdown(dropdown => {
                for (let level = HeadingLevel.H1; level <= HeadingLevel.H6; level++) {
                    dropdown.addOption(level.toString(), `H${level}`);
                }
                return dropdown
                    .setValue(this.settings.maxLevel.toString())
                    .onChange(async (value) => {
                        this.settings.maxLevel = parseInt(value) as HeadingLevel;
                        await this.save();
                    });
            });

        this.addCycleOrderSetting(containerEl);
    }

    private addCycleOrderSetting(containerEl: HTMLElement): void {
        const setting = new Setting(containerEl)
            .setName('Cycle order')
            .setDesc('Steps the cycle command goes through, for example "H1, H2, H3, List, Text". Names: H1–H6, List, Text. Leave empty for the default order.');

        const status = setting.descEl.createDiv({ cls: 'heading-helper-setting-status' });
        const refreshStatus = (): void => {
            const { order, invalid } = parseCycleOrder(this.settings.cycleOrder);
            status.empty();
            status.removeClass('is-error');
            if (invalid.length > 0) {
                status.addClass('is-error');
                status.setText(`Not recognised: ${invalid.join(', ')}`);
            } else if (order.length > 0) {
                status.setText(`Cycle: ${order.join(' → ')} → back to ${order[0]}`);
            }
        };
        refreshStatus();

        const saveLater = debounce(() => { void this.save(); }, TEXT_SAVE_DELAY_MS, true);
        setting.addText(text => text
            .setPlaceholder('H1, H2, H3, List, Text')
            .setValue(this.settings.cycleOrder)
            .onChange(value => {
                this.settings.cycleOrder = value;
                refreshStatus();
                saveLater();
            }));
    }

    private addGutterSettings(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('Gutter badges').setHeading();

        new Setting(containerEl)
            .setName('Show gutter badges')
            .setDesc('Display heading level indicators in the editor gutter')
            .addToggle(toggle => toggle
                .setValue(this.settings.showGutterBadges)
                .onChange(async (value) => {
                    this.settings.showGutterBadges = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Badge style')
            .setDesc('How badges are drawn in the gutter')
            .addDropdown(dropdown => {
                (Object.keys(BADGE_STYLE_LABELS) as BadgeStyle[]).forEach(style => {
                    dropdown.addOption(style, BADGE_STYLE_LABELS[style]);
                });
                return dropdown
                    .setValue(this.settings.badgeStyle)
                    .onChange(async (value) => {
                        this.settings.badgeStyle = value as BadgeStyle;
                        await this.save();
                    });
            });

        new Setting(containerEl)
            .setName('Show badges on hover only')
            .setDesc('Reveal badges when the pointer is over the gutter. Touch devices always show them.')
            .addToggle(toggle => toggle
                .setValue(this.settings.showBadgesOnHoverOnly)
                .onChange(async (value) => {
                    this.settings.showBadgesOnHoverOnly = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Badge font size')
            .setDesc('In pixels')
            .addSlider(slider => slider
                .setLimits(10, 20, 1)
                .setValue(this.settings.badgeFontSize)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.settings.badgeFontSize = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Badge opacity')
            .setDesc('Resting opacity of badges, in percent')
            .addSlider(slider => slider
                .setLimits(20, 100, 5)
                .setValue(Math.round(this.settings.badgeOpacity * 100))
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.settings.badgeOpacity = value / 100;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Badge background color')
            .setDesc('Background of standard and compact badges when no level color is set')
            .addColorPicker(colorPicker => colorPicker
                .setValue(this.settings.badgeBackgroundColor)
                .onChange(async (value) => {
                    this.settings.badgeBackgroundColor = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Badge text color')
            .setDesc('Text of standard and compact badges when no level color is set')
            .addColorPicker(colorPicker => colorPicker
                .setValue(this.settings.badgeTextColor)
                .onChange(async (value) => {
                    this.settings.badgeTextColor = value;
                    await this.save();
                }));

        this.addLevelColorSettings(containerEl);

        new Setting(containerEl)
            .setName('Show heading breadcrumbs')
            .setDesc('Jump to parent headings from the top of the editor or the badge menu.')
            .addToggle(toggle => toggle
                .setValue(this.settings.showBreadcrumbs)
                .onChange(async (value) => {
                    this.settings.showBreadcrumbs = value;
                    await this.save();
                }));
    }

    private addLevelColorSettings(containerEl: HTMLElement): void {
        new Setting(containerEl)
            .setName('Level colors')
            .setDesc('Override the color for each heading level. Standard and compact badges use it as the fill; other styles use it for the text. Reset returns a level to the theme default.');

        for (let level = 1; level <= 6; level++) {
            const index = level - 1;
            const refs: { picker?: ColorComponent; reset?: ButtonComponent } = {};

            const syncReset = (): void => {
                if (refs.reset) refs.reset.buttonEl.toggleClass('is-hidden', !this.settings.levelColors[index]);
            };

            new Setting(containerEl)
                .setName(`Heading ${level}`)
                .setClass('heading-helper-level-color')
                .addColorPicker(colorPicker => {
                    refs.picker = colorPicker;
                    colorPicker
                        .setValue(this.settings.levelColors[index] || this.settings.badgeBackgroundColor)
                        .onChange(async (value) => {
                            this.settings.levelColors[index] = value;
                            syncReset();
                            await this.save();
                        });
                })
                .addButton(button => {
                    refs.reset = button;
                    button
                        .setButtonText('Reset')
                        .setTooltip(`Use the theme color for heading ${level}`)
                        .onClick(async () => {
                            this.settings.levelColors[index] = '';
                            if (refs.picker) refs.picker.setValue(this.settings.badgeBackgroundColor);
                            syncReset();
                            await this.save();
                        });
                    syncReset();
                });
        }
    }

    private addExclusionSettings(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('Exclusions').setHeading();

        new Setting(containerEl)
            .setName('Hide gutter in canvas')
            .setDesc('Do not show badges inside canvas cards')
            .addToggle(toggle => toggle
                .setValue(this.settings.excludeCanvas)
                .onChange(async (value) => {
                    this.settings.excludeCanvas = value;
                    await this.save();
                }));

        this.addPathListSetting(
            containerEl,
            'Excluded folders',
            'One vault path per line. Notes inside these folders get no badges. Wildcards such as Daily/** are allowed.',
            'Templates\nArchive/**',
            () => this.settings.excludedFolders,
            (lines) => { this.settings.excludedFolders = lines; }
        );

        this.addPathListSetting(
            containerEl,
            'Excluded files',
            'One per line, as a vault path or just a file name. The .md extension is optional.',
            'Scratch\nProjects/Inbox.md',
            () => this.settings.excludedFiles,
            (lines) => { this.settings.excludedFiles = lines; }
        );
    }

    private addPathListSetting(
        containerEl: HTMLElement,
        name: string,
        desc: string,
        placeholder: string,
        get: () => string[],
        set: (lines: string[]) => void
    ): void {
        const saveLater = debounce(() => { void this.save(); }, TEXT_SAVE_DELAY_MS, true);
        new Setting(containerEl)
            .setName(name)
            .setDesc(desc)
            .setClass('heading-helper-path-list')
            .addTextArea(area => {
                area
                    .setPlaceholder(placeholder)
                    .setValue(get().join('\n'))
                    .onChange(value => {
                        set(toLines(value));
                        saveLater();
                    });
                area.inputEl.rows = 4;
            });
    }

    private addHierarchySettings(containerEl: HTMLElement): void {
        new Setting(containerEl).setName('Hierarchy').setHeading();

        new Setting(containerEl)
            .setName('Check heading hierarchy')
            .setDesc('Show warnings when heading structure might be problematic')
            .addToggle(toggle => toggle
                .setValue(this.settings.checkHierarchy)
                .onChange(async (value) => {
                    this.settings.checkHierarchy = value;
                    await this.save();
                }));

        new Setting(containerEl)
            .setName('Allow hierarchy override')
            .setDesc('Allow operations to proceed even when hierarchy issues are detected')
            .addToggle(toggle => toggle
                .setValue(this.settings.allowHierarchyOverride)
                .onChange(async (value) => {
                    this.settings.allowHierarchyOverride = value;
                    await this.save();
                }));
    }

    private addHelpSection(containerEl: HTMLElement): void {
        const helpEl = containerEl.createEl('div', { cls: 'setting-item-description' });
        helpEl.createEl('hr');
        const heading = helpEl.createEl('h4', { text: 'Usage tips' });
        heading.addClass('heading-helper-help-heading');

        const p1 = helpEl.createEl('p');
        p1.createEl('span', { text: "Configure hotkeys for all commands in Obsidian's main settings under " });
        p1.createEl('strong', { text: 'Hotkeys' });
        p1.createEl('span', { text: ' (search for "Heading helper").' });

        const p2 = helpEl.createEl('p');
        p2.createEl('span', { text: 'Click on gutter badges (if enabled) to change heading levels directly with your mouse, or focus one and press Enter.' });
    }
}
