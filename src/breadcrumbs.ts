import { EditorView, showPanel } from '@codemirror/view';
import { editorInfoField } from 'obsidian';
import { isHostedInCanvas } from './gutter-badge';
import { analyzeLevels, getOutline } from './outline';
import { HeadingHelperSettings, isPathExcluded } from './types';

export function breadcrumbs(settings: HeadingHelperSettings) {
    return showPanel.of(view => {
        const dom = view.dom.ownerDocument.createElement('nav');
        dom.className = 'heading-helper-path';
        dom.setAttribute('aria-label', 'Section path');
        let headings: ReturnType<typeof getOutline> = [];
        let parents: number[] = [];
        let previous = '';
        let refresh: number | undefined;
        const win = view.dom.ownerDocument.defaultView ?? window;

        function render() {
            const file = view.state.field(editorInfoField, false)?.file;
            const excluded = isPathExcluded(file?.path, settings.excludedFiles, settings.excludedFolders)
                || (settings.excludeCanvas && isHostedInCanvas(view));
            const offset = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
            const first = view.state.doc.lineAt(view.lineBlockAtHeight(Math.max(0, offset)).from).number - 1;
            const path: typeof headings = [];
            if (!excluded) {
                // Locate the last visible ancestor without walking the note on each scroll.
                let low = 0;
                let high = headings.length;
                while (low < high) {
                    const middle = Math.floor((low + high) / 2);
                    if (headings[middle].line <= first) low = middle + 1;
                    else high = middle;
                }
                for (let i = low - 1; i >= 0; i = parents[i]) path.unshift(headings[i]);
            }
            const signature = JSON.stringify(path);
            if (signature === previous) return;
            previous = signature;
            dom.replaceChildren();
            for (const heading of path) {
                if (dom.childElementCount) dom.append(' › ');
                const button = dom.ownerDocument.createElement('button');
                button.textContent = heading.title || 'H' + heading.level;
                button.addEventListener('click', () => {
                    if (heading.line >= view.state.doc.lines) return;
                    const anchor = view.state.doc.line(heading.line + 1).from;
                    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start' }) });
                    view.focus();
                });
                dom.append(button);
            }
        }
        function rebuild() {
            headings = getOutline(view.state.doc.toString());
            parents = analyzeLevels(headings.map(heading => heading.level)).parent;
            render();
        }
        return {
            dom, top: true,
            mount() {
                refresh = win.setTimeout(rebuild, 0);
                view.scrollDOM.addEventListener('scroll', render);
            },
            update(update) {
                if (!update.docChanged) return;
                win.clearTimeout(refresh);
                refresh = win.setTimeout(rebuild, 200);
            },
            destroy() {
                win.clearTimeout(refresh);
                view.scrollDOM.removeEventListener('scroll', render);
            }
        };
    });
}
