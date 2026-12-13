// A module a plugin loads with require(...) or joplin.require(...), in any quoting.
const requireOf = (names) => new RegExp(String.raw `\brequire\s*\(\s*(['"\`])(?:${names})\1\s*\)`);
const blockedModules = [
    { module: 'child_process', pattern: requireOf('(?:node:)?child_process') },
    { module: 'electron', pattern: requireOf('electron|@electron/[\\w.-]+') },
    { module: 'sqlite3', pattern: requireOf('sqlite3') },
];
const warningFeatures = [
    { feature: 'fs', pattern: requireOf('(?:node:)?fs(?:/promises)?') },
    { feature: 'fs-extra', pattern: requireOf('fs-extra') },
    { feature: 'joplin.fs', pattern: /\bjoplin\s*\.\s*fs\b/ },
    { feature: 'joplin.imaging', pattern: /\bjoplin\s*\.\s*imaging\b/ },
    { feature: 'showOpenDialog', pattern: /\bshowOpenDialog\s*\(/ },
    { feature: 'views.noteList', pattern: /\bviews\s*\.\s*noteList\b/ },
];
const isJavaScript = (name) => /\.(?:[cm]?js)$/i.test(name);
export const NO_BLOCKER_VERDICT = 'no blocker found';
export const scanEntries = (entries) => {
    const blockers = [];
    const warnings = [];
    for (const entry of entries) {
        if (entry.isDirectory)
            continue;
        if (/\.node$/i.test(entry.name))
            blockers.push({ module: 'native addon', entry: entry.name });
        if (!isJavaScript(entry.name))
            continue;
        // One entry at a time: the decode never covers the archive.
        const text = new TextDecoder('utf-8').decode(entry.data);
        for (const { module, pattern } of blockedModules)
            if (pattern.test(text))
                blockers.push({ module, entry: entry.name });
        for (const { feature, pattern } of warningFeatures)
            if (pattern.test(text))
                warnings.push({ feature, entry: entry.name });
    }
    return { blockers, warnings };
};
export const blockedReason = (blockers) => `This plugin cannot work in a browser: it needs ${blockers.map(b => `${b.module} (${b.entry})`).join(', ')}.`;
