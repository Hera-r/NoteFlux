// The sites added by the user are the host permissions granted to the extension.
// The content script is only registered for those sites.
const SCRIPT_ID = "noteflux";
const JS_FILES = ["content.js"];
const CSS_FILES = ["styles.css"];

let pendingSync = Promise.resolve();

function syncContentScript() {
    // Run one sync at a time, otherwise two registrations could collide.
    pendingSync = pendingSync.then(registerForGrantedSites).catch(console.error);
    return pendingSync;
}

async function registerForGrantedSites() {
    const { origins = [] } = await chrome.permissions.getAll();
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });

    if (registered.length > 0) {
        await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    }
    if (origins.length > 0) {
        await chrome.scripting.registerContentScripts([
            { id: SCRIPT_ID, matches: origins, js: JS_FILES, css: CSS_FILES }
        ]);
    }
}

// Start on tabs that are already open, so no reload is needed.
async function injectIntoOpenTabs(origins) {
    const tabs = await chrome.tabs.query({ url: origins });

    await Promise.allSettled(tabs.map(async ({ id }) => {
        await chrome.scripting.insertCSS({ target: { tabId: id }, files: CSS_FILES });
        await chrome.scripting.executeScript({ target: { tabId: id }, files: JS_FILES });
    }));
}

chrome.runtime.onInstalled.addListener(syncContentScript);
chrome.runtime.onStartup.addListener(syncContentScript);
chrome.permissions.onRemoved.addListener(syncContentScript);
chrome.permissions.onAdded.addListener(async ({ origins = [] }) => {
    await syncContentScript();
    if (origins.length > 0) await injectIntoOpenTabs(origins);
});
