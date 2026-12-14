// SPDX-License-Identifier: AGPL-3.0-or-later
// The page at /tools/plugin-repack/ (ADR-0011 decision 1, phase 1a). The user picks a .jpl; the page shows what it found and what it
// would change, and offers the repacked file as a download once the user has acknowledged the risk for that plugin.
// Everything happens in this page: no fetch, no storage, no network (the CSP forbids it). The plugin's text is only ever shown
// through textContent, and the plugin's code is never evaluated. The file's size is compared with the cap before it is read.
import { NO_BLOCKER_VERDICT, checkInputSize, repackPlugin } from './index.js';
const processingFailed = 'This file could not be processed in this browser';
const byId = (id) => {
    const found = document.getElementById(id);
    if (!found)
        throw new Error(`the page has no element #${id}`);
    return found;
};
const fileInput = byId('plugin-file');
const region = byId('plugin');
const details = byId('plugin-details');
const verdict = byId('verdict');
const warningsBox = byId('warnings');
const changesBox = byId('changes-box');
const changesList = byId('changes');
const actions = byId('actions');
let generation = 0;
let blobUrl;
// Where the acknowledgement and the download button of the current result live (after the menu option, if there is one).
let ackArea;
const add = (parent, tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined)
        node.textContent = text;
    parent.append(node);
    return node;
};
const clear = () => {
    if (blobUrl !== undefined)
        URL.revokeObjectURL(blobUrl);
    blobUrl = undefined;
    region.hidden = true;
    for (const box of [details, warningsBox, changesBox])
        box.hidden = true;
    for (const node of [details, changesList, actions])
        node.replaceChildren();
    ackArea = undefined;
    warningsBox.querySelector('ul')?.replaceChildren();
    verdict.textContent = '';
};
const showPlugin = (plugin) => {
    if (!plugin)
        return;
    for (const [label, value] of [['Id', plugin.id], ['Name', plugin.name], ['Version', plugin.version], ['Description', plugin.description]]) {
        if (value === '')
            continue;
        add(details, 'dt', label);
        add(details, 'dd', value);
    }
    details.hidden = false;
};
const fileName = (plugin) => `${plugin.id}-${plugin.version}-web-repack.jpl`.replace(/[^A-Za-z0-9._-]/g, '_');
const offerDownload = (result, area) => {
    const label = add(area, 'label');
    const tick = add(label, 'input');
    tick.type = 'checkbox';
    label.append(`I understand the risk for ${result.plugin.id}`);
    const button = add(area, 'button', 'Download repacked plugin');
    button.type = 'button';
    button.disabled = true;
    tick.addEventListener('change', () => {
        button.disabled = !tick.checked;
    });
    button.addEventListener('click', () => {
        if (!tick.checked)
            return;
        // The blob: URL and the anchor exist only from this click until the download has been started.
        if (blobUrl !== undefined)
            URL.revokeObjectURL(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([result.output], { type: 'application/octet-stream' }));
        const link = add(document.body, 'a');
        link.href = blobUrl;
        link.download = fileName(result.plugin);
        link.click();
        link.remove();
    });
};
// The Changes list, the acknowledgement and the download button of an output. Anything shown for an earlier state of the page's
// options is removed first, so an acknowledgement never carries over to a different list of changes.
const showOutput = (result) => {
    if (blobUrl !== undefined)
        URL.revokeObjectURL(blobUrl);
    blobUrl = undefined;
    changesList.replaceChildren();
    for (const change of result.changes) {
        const item = add(changesList, 'li');
        add(item, 'code', change.key);
        item.append(`: ${change.description}`);
    }
    changesBox.hidden = false;
    const area = ackArea ?? actions;
    area.replaceChildren();
    offerDownload(result, area);
};
const offerMenuOption = (bytes, mine) => {
    const box = add(actions, 'div');
    const label = add(box, 'label');
    const tick = add(label, 'input');
    tick.type = 'checkbox';
    tick.checked = true;
    label.append('Add the menu script');
    add(box, 'p', 'This plugin adds items to menus, which the web app does not show. The menu script is a short script put in front of the plugin\'s index.js. It lists each menu command in the note action menu and gives the plugin a stand-in for require("os"). Untick it to repack without the script.');
    ackArea = add(actions, 'div');
    tick.addEventListener('change', () => {
        // The acknowledgement was for the other list of changes: it goes away at once, then the new output is shown.
        ackArea?.replaceChildren();
        void (async () => {
            try {
                const next = await repackPlugin(bytes, { menus: tick.checked });
                if (mine === generation && next.status === 'ok')
                    showOutput(next);
            }
            catch {
                if (mine !== generation)
                    return;
                clear();
                region.hidden = false;
                verdict.textContent = processingFailed;
            }
        })();
    });
};
const show = (result, bytes, mine = generation) => {
    region.hidden = false;
    showPlugin(result.plugin);
    if (result.status === 'refused') {
        verdict.textContent = `Refused: ${result.reason}`;
        return;
    }
    verdict.textContent = `Scan result: ${NO_BLOCKER_VERDICT}`;
    if (result.warnings.length > 0) {
        const list = warningsBox.querySelector('ul');
        if (list)
            for (const w of result.warnings)
                add(list, 'li', `${w.feature} in ${w.entry}`);
        warningsBox.hidden = false;
    }
    if (result.menusOffered && bytes)
        offerMenuOption(bytes, mine);
    showOutput(result);
};
const choose = async () => {
    const mine = ++generation;
    clear();
    const file = fileInput.files?.[0];
    if (!file)
        return;
    try {
        // The size is compared with the cap before the file is read in any way.
        const tooLarge = checkInputSize(file.size);
        const bytes = tooLarge ? undefined : new Uint8Array(await file.arrayBuffer());
        // The menu script is on by default; it is only added when the plugin uses menus (menusOffered).
        const result = tooLarge ?? await repackPlugin(bytes, { menus: true });
        if (mine === generation)
            show(result, bytes, mine);
    }
    catch {
        // Anything that goes wrong (for example out of memory) ends here: a fixed text, no output, no download control.
        if (mine !== generation)
            return;
        clear();
        region.hidden = false;
        verdict.textContent = processingFailed;
    }
};
fileInput.addEventListener('change', () => {
    void choose();
});
document.documentElement.setAttribute('data-tool-ready', '1');
