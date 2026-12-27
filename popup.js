const form = document.getElementById("add-form");
const input = document.getElementById("site-input");
const message = document.getElementById("message");
const list = document.getElementById("site-list");
const empty = document.getElementById("empty");

// Accepts "example.com" or a full URL. Returns null if it is not a website.
function parseHostname(value) {
    const text = value.trim();
    if (!text) return null;

    try {
        const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
        const isWebsite = ["http:", "https:"].includes(url.protocol);
        return isWebsite && !/[*%]/.test(url.hostname) ? url.hostname : null;
    } catch {
        return null;
    }
}

async function renderSites() {
    const { origins = [] } = await chrome.permissions.getAll();

    list.replaceChildren(...origins.sort().map(createSiteItem));
    empty.hidden = origins.length > 0;
}

function createSiteItem(origin) {
    const site = origin.replace(/^\*:\/\//, "").replace(/\/\*$/, "");
    const item = document.createElement("li");
    const name = document.createElement("span");
    const removeButton = document.createElement("button");

    name.textContent = site;
    removeButton.type = "button";
    removeButton.textContent = "Retirer";
    removeButton.setAttribute("aria-label", `Retirer ${site}`);
    removeButton.addEventListener("click", () => removeSite(origin));

    item.append(name, removeButton);
    return item;
}

async function removeSite(origin) {
    // Tabs can only be found by URL while the permission is still granted.
    const tabs = await chrome.tabs.query({ url: origin });
    const removed = await chrome.permissions.remove({ origins: [origin] });
    if (!removed) return;

    await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, { type: "noteflux:stop" })));
}

form.addEventListener("submit", async event => {
    event.preventDefault();
    message.textContent = "";

    const hostname = parseHostname(input.value);
    if (!hostname) {
        message.textContent = "Adresse invalide.";
        return;
    }

    try {
        // Must be the first async call: Chrome requires a direct user action.
        // Chrome may close this popup here; background.js handles the rest.
        const granted = await chrome.permissions.request({ origins: [`*://${hostname}/*`] });
        if (granted) input.value = "";
        else message.textContent = "Accès refusé.";
    } catch {
        message.textContent = "Impossible d'ajouter ce site.";
    }
});

chrome.permissions.onAdded.addListener(renderSites);
chrome.permissions.onRemoved.addListener(renderSites);

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
    if (!input.value) input.value = parseHostname(tab?.url ?? "") ?? "";
});
renderSites();
