const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { createRequire } = require('node:module');
const path = require('node:path');

function loadPlugin(saved) {
    const commands = new Map();
    class Plugin {
        app = { workspace: { updateOptions() {} } };
        loadData() { return saved; }
        addCommand(command) {
            assert.ok(!commands.has(command.id), 'Duplicate command ' + command.id);
            commands.set(command.id, command);
        }
        registerEditorExtension(extension) { this.extension = extension; }
        addSettingTab(tab) { this.tab = tab; }
    }
    const obsidian = {
        Plugin,
        PluginSettingTab: class {},
        Modal: class {},
        SuggestModal: class {},
        FuzzySuggestModal: class {},
        Platform: { isMobile: false }
    };
    const bundle = buildSync({
        entryPoints: ['src/main.ts'], platform: 'node', format: 'cjs',
        packages: 'external', bundle: true, write: false
    });
    const entry = { exports: {} };
    const localRequire = createRequire(path.resolve('main.js'));
    const load = name => name === 'obsidian' ? obsidian : localRequire(name);
    new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(entry, entry.exports, load);
    return { plugin: new entry.exports.default(), commands };
}

test('upgrade from 1.0.3 keeps saved values and command IDs', async () => {
    const saved = { showGutterBadges: false, wrapAfterH6: false, minLevel: 2, badgeTextColor: '#abcdef' };
    const { plugin, commands } = loadPlugin(saved);
    await plugin.onload();
    for (const [key, value] of Object.entries(saved)) assert.equal(plugin.settings[key], value);
    assert.equal(plugin.settings.cycleOrder, '');
    for (const id of ['cycle-heading', 'heading-up', 'heading-down', 'set-paragraph',
        'promote-section', 'demote-section', 'repair-hierarchy']) {
        assert.ok(commands.has(id), id);
    }
    for (let level = 1; level <= 6; level++) assert.ok(commands.has('set-heading-' + level));
    assert.ok(plugin.extension);
    assert.ok(plugin.tab);
});

test('release metadata agrees across install and update paths', () => {
    const manifest = require('../manifest.json');
    assert.equal(manifest.id, 'heading-helper');
    assert.equal(manifest.version, require('../package.json').version);
    assert.equal(require('../versions.json')[manifest.version], manifest.minAppVersion);
    assert.equal(manifest.isDesktopOnly, false);
});
