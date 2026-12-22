import { App, ButtonComponent, ColorComponent, PluginSettingTab, Setting, debounce } from 'obsidian';
import type { SettingControl, SettingDefinition, SettingDefinitionItem } from 'obsidian';
import {
    BadgeStyle,
    DEFAULT_SETTINGS,
    HeadingHelperSettings,
    normalizeSettings,
    parseCycleOrder
} from './types';
import HeadingHelperPlugin from './main';

export { DEFAULT_SETTINGS, normalizeSettings, parseCycleOrder };

type SettingKey = keyof HeadingHelperSettings;
type Definition = SettingDefinition<SettingKey>;
type DefinitionItem = SettingDefinitionItem<SettingKey>;

const BADGE_STYLE_LABELS: { [style in BadgeStyle]: string } = {
    'standard': 'Standard (filled, "H2")',
    'compact': 'Compact (filled, "2")',
    'minimal': 'Minimal (number only)',
    'text-only': 'Text only ("H2")'
};

const LEVEL_OPTIONS: Record<string, string> = { 1: 'H1', 2: 'H2', 3: 'H3', 4: 'H4', 5: 'H5', 6: 'H6' };

const TEXT_SAVE_DELAY_MS = 600;

function toLines(value: string): string[] {
    return value
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0);
}

/**
 * The settings are described once, in `getSettingDefinitions()`. Obsidian 1.13+ renders and searches
 * them itself; on older versions `display()` draws the same definitions.
 */
export class HeadingHelperSettingTab extends PluginSettingTab {
    plugin: HeadingHelperPlugin;
    private readonly saveLater = debounce(() => { void this.plugin.saveSettings(); }, TEXT_SAVE_DELAY_MS, true);

    constructor(app: App, plugin: HeadingHelperPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    private get settings(): HeadingHelperSettings {
        return this.plugin.settings;
    }

    getSettingDefinitions(): DefinitionItem[] {
        return [
            {
                name: 'Enable heading cycling',
                desc: 'Allow cycling through heading levels with commands',
                control: { type: 'toggle', key: 'enableCycling' }
            },
            {
                name: 'Wrap after H6',
                desc: 'Allow H6 to demote to paragraph. If disabled, H6 will remain H6 when demoted.',
                control: { type: 'toggle', key: 'wrapAfterH6' }
            },
            {
                name: 'Minimum heading level',
                desc: 'The minimum heading level for cycling operations',
                control: { type: 'dropdown', key: 'minLevel', options: LEVEL_OPTIONS }
            },
            {
                name: 'Maximum heading level',
                desc: 'The maximum heading level for cycling operations',
                control: { type: 'dropdown', key: 'maxLevel', options: LEVEL_OPTIONS }
            },
            {
                name: 'Cycle order',
                desc: 'Steps the cycle command goes through, for example "H1, H2, H3, List, Text". Names: H1–H6, List, Text. Leave empty for the default order.',
                render: setting => this.renderCycleOrder(setting)
            },
            {
                type: 'group',
                heading: 'Gutter badges',
                items: [
                    {
                        name: 'Show gutter badges',
                        desc: 'Display heading level indicators in the editor gutter',
                        control: { type: 'toggle', key: 'showGutterBadges' }
                    },
                    {
                        name: 'Badge style',
                        desc: 'How badges are drawn in the gutter',
                        control: { type: 'dropdown', key: 'badgeStyle', options: BADGE_STYLE_LABELS }
                    },
                    {
                        name: 'Show badges on hover only',
                        desc: 'Reveal badges when the pointer is over the gutter. Touch devices always show them.',
                        control: { type: 'toggle', key: 'showBadgesOnHoverOnly' }
                    },
                    {
                        name: 'Badge font size',
                        desc: 'In pixels',
                        control: { type: 'slider', key: 'badgeFontSize', min: 10, max: 20, step: 1 }
                    },
                    {
                        name: 'Badge opacity',
                        desc: 'Resting opacity of badges, in percent',
                        control: { type: 'slider', key: 'badgeOpacity', min: 20, max: 100, step: 5 }
                    },
                    {
                        name: 'Badge background color',
                        desc: 'Background of standard and compact badges when no level color is set',
                        control: { type: 'color', key: 'badgeBackgroundColor' }
                    },
                    {
                        name: 'Badge text color',
                        desc: 'Text of standard and compact badges when no level color is set',
                        control: { type: 'color', key: 'badgeTextColor' }
                    },
                    {
                        name: 'Level colors',
                        desc: 'Override the color for each heading level. Standard and compact badges use it as the fill; other styles use it for the text. Reset returns a level to the theme default.'
                    },
                    ...[1, 2, 3, 4, 5, 6].map((level): Definition => ({
                        name: `Heading ${level}`,
                        aliases: ['level color'],
                        render: setting => this.renderLevelColor(setting, level)
                    })),
                    {
                        name: 'Show heading breadcrumbs',
                        desc: 'Jump to parent headings from the top of the editor or the badge menu.',
                        control: { type: 'toggle', key: 'showBreadcrumbs' }
                    }
                ]
            },
            {
                type: 'group',
                heading: 'Exclusions',
                cls: 'heading-helper-path-list',
                items: [
                    {
                        name: 'Hide gutter in canvas',
                        desc: 'Do not show badges inside canvas cards',
                        control: { type: 'toggle', key: 'excludeCanvas' }
                    },
                    {
                        name: 'Excluded folders',
                        desc: 'One vault path per line. Notes inside these folders get no badges. Wildcards such as Daily/** are allowed.',
                        control: { type: 'textarea', key: 'excludedFolders', placeholder: 'Templates\nArchive/**', rows: 4 }
                    },
                    {
                        name: 'Excluded files',
                        desc: 'One per line, as a vault path or just a file name. The .md extension is optional.',
                        control: { type: 'textarea', key: 'excludedFiles', placeholder: 'Scratch\nProjects/Inbox.md', rows: 4 }
                    }
                ]
            },
            {
                type: 'group',
                heading: 'Hierarchy',
                items: [
                    {
                        name: 'Check heading hierarchy',
                        desc: 'Show warnings when heading structure might be problematic',
                        control: { type: 'toggle', key: 'checkHierarchy' }
                    },
                    {
                        name: 'Allow hierarchy override',
                        desc: 'Allow operations to proceed even when hierarchy issues are detected',
                        control: { type: 'toggle', key: 'allowHierarchyOverride' }
                    }
                ]
            },
            {
                type: 'group',
                heading: 'Usage tips',
                items: [
                    {
                        name: 'Keyboard shortcuts',
                        desc: 'Assign hotkeys to every command under Hotkeys in the main settings. Search for "Heading Helper".',
                        searchable: false
                    },
                    {
                        name: 'Badge menu',
                        desc: 'Click a gutter badge to change its heading level, or focus one and press Enter.',
                        searchable: false
                    }
                ]
            }
        ];
    }

    /** Stored value → control value. */
    getControlValue(key: SettingKey): unknown {
        switch (key) {
            case 'minLevel':
            case 'maxLevel':
                return String(this.settings[key]);
            case 'badgeOpacity':
                return Math.round(this.settings.badgeOpacity * 100);
            case 'excludedFolders':
            case 'excludedFiles':
                return this.settings[key].join('\n');
            default:
                return this.settings[key];
        }
    }

    /** Control value → stored value. Goes through the plugin so open editors pick up the change. */
    async setControlValue(key: SettingKey, value: unknown): Promise<void> {
        switch (key) {
            case 'minLevel':
            case 'maxLevel':
                this.settings[key] = Number(value);
                break;
            case 'badgeOpacity':
                this.settings.badgeOpacity = Number(value) / 100;
                break;
            case 'excludedFolders':
            case 'excludedFiles':
                this.settings[key] = toLines(String(value));
                this.saveLater();
                return;
            default:
                Object.assign(this.settings, { [key]: value });
        }
        await this.plugin.saveSettings();
    }

    private renderCycleOrder(setting: Setting): void {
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

        setting.addText(text => text
            .setPlaceholder('H1, H2, H3, List, Text')
            .setValue(this.settings.cycleOrder)
            .onChange(value => {
                this.settings.cycleOrder = value;
                refreshStatus();
                this.saveLater();
            }));
    }

    private renderLevelColor(setting: Setting, level: number): void {
        const index = level - 1;
        const refs: { picker?: ColorComponent; reset?: ButtonComponent } = {};
        const syncReset = (): void => {
            refs.reset?.buttonEl.toggleClass('is-hidden', !this.settings.levelColors[index]);
        };

        setting
            .setClass('heading-helper-level-color')
            .addColorPicker(colorPicker => {
                refs.picker = colorPicker;
                colorPicker
                    .setValue(this.settings.levelColors[index] || this.settings.badgeBackgroundColor)
                    .onChange(async (value) => {
                        this.settings.levelColors[index] = value;
                        syncReset();
                        await this.plugin.saveSettings();
                    });
            })
            .addButton(button => {
                refs.reset = button;
                button
                    .setButtonText('Reset')
                    .setTooltip(`Use the theme color for heading ${level}`)
                    .onClick(async () => {
                        this.settings.levelColors[index] = '';
                        refs.picker?.setValue(this.settings.badgeBackgroundColor);
                        syncReset();
                        await this.plugin.saveSettings();
                    });
                syncReset();
            });
    }

    /* ---- Obsidian before 1.13 ---- */

    display(): void {
        this.containerEl.empty();
        for (const item of this.getSettingDefinitions()) {
            if (!('type' in item)) {
                this.drawSetting(item);
            } else if (item.type === 'group') {
                if (item.heading) new Setting(this.containerEl).setName(item.heading).setHeading();
                for (const child of item.items ?? []) {
                    if (!('type' in child)) this.drawSetting(child);
                }
            }
        }
    }

    private drawSetting(definition: Definition): void {
        const setting = new Setting(this.containerEl).setName(definition.name);
        if (definition.desc) setting.setDesc(definition.desc);
        if (definition.control) {
            this.drawControl(setting, definition.control);
        } else if (definition.render) {
            // Our render callbacks only use the row; SettingGroup does not exist on these versions.
            (definition.render as (setting: Setting) => void)(setting);
        }
    }

    private drawControl(setting: Setting, control: SettingControl<SettingKey>): void {
        const value = this.getControlValue(control.key);
        const save = (next: unknown): Promise<void> => this.setControlValue(control.key, next);

        switch (control.type) {
            case 'toggle':
                setting.addToggle(toggle => toggle.setValue(Boolean(value)).onChange(save));
                break;
            case 'dropdown':
                setting.addDropdown(dropdown => dropdown.addOptions(control.options).setValue(String(value)).onChange(save));
                break;
            case 'color':
                setting.addColorPicker(picker => picker.setValue(String(value)).onChange(save));
                break;
            case 'textarea':
                setting.setClass('heading-helper-path-list').addTextArea(area => {
                    area.setPlaceholder(control.placeholder ?? '').setValue(String(value)).onChange(save);
                    area.inputEl.rows = control.rows ?? 4;
                });
                break;
            case 'slider': {
                const readout = setting.controlEl.createSpan({ text: String(value) });
                setting.addSlider(slider => slider
                    .setLimits(control.min, control.max, control.step)
                    .setValue(Number(value))
                    .onChange(next => {
                        readout.setText(String(next));
                        return save(next);
                    }));
                break;
            }
        }
    }
}
