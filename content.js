(() => {
    // The script can be injected twice in the same tab.
    if (globalThis.noteFluxActive) return;
    globalThis.noteFluxActive = true;

    const STORAGE_KEY = "highlightsData";
    const HIGHLIGHT_CLASS = "noteflux-highlight";
    const POPUP_ID = "noteflux-popup";
    const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
    const IGNORED = `script, style, noscript, button, svg, math, ${EDITABLE}, .${HIGHLIGHT_CLASS}, #${POPUP_ID}`;

    const controller = new AbortController();
    const { signal } = controller;
    const popup = createPopup();
    const observer = new MutationObserver(queueAddedNodes);
    const addedNodes = new Set();

    let highlights = {};
    let pattern = null;
    let keysByText = new Map();
    let currentKey = null;
    let refreshTimer = null;

    start();

    async function start() {
        document.body.append(popup.container);
        document.addEventListener("mouseup", handleSelection, { signal });
        document.addEventListener("mousedown", handleOutsideClick, { signal });
        document.addEventListener("click", handleHighlightClick, { signal, capture: true });
        chrome.storage.onChanged.addListener(handleStorageChange);
        chrome.runtime.onMessage.addListener(handleMessage);

        const stored = await chrome.storage.local.get(STORAGE_KEY);
        if (signal.aborted) return;

        setHighlights(stored[STORAGE_KEY] ?? {});
        observer.observe(document.body, { childList: true, subtree: true });
    }

    function stop() {
        controller.abort();
        observer.disconnect();
        clearTimeout(refreshTimer);
        chrome.storage.onChanged.removeListener(handleStorageChange);
        chrome.runtime.onMessage.removeListener(handleMessage);
        clearHighlights();
        popup.container.remove();
        globalThis.noteFluxActive = false;
    }

    // --- Data ---

    function normalize(text) {
        return text.trim().replace(/\s+/g, " ").toLowerCase();
    }

    function save() {
        return chrome.storage.local.set({ [STORAGE_KEY]: highlights });
    }

    function setHighlights(data) {
        highlights = data;
        keysByText = new Map(Object.keys(data).map(key => [normalize(key), key]));
        pattern = buildPattern([...keysByText.keys()]);
        clearHighlights();
        highlightIn(document.body);
        observer.takeRecords();
    }

    // One pattern for all entries, longest first. Unicode-aware so that
    // accented words are matched as whole words.
    function buildPattern(texts) {
        const alternatives = texts
            .filter(Boolean)
            .sort((a, b) => b.length - a.length)
            .map(text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"));

        if (alternatives.length === 0) return null;
        return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
    }

    function handleStorageChange(changes, area) {
        if (area !== "local" || !changes[STORAGE_KEY]) return;

        const data = changes[STORAGE_KEY].newValue ?? {};
        const keys = Object.keys(data);
        const sameKeys = keys.length === Object.keys(highlights).length
            && keys.every(key => Object.hasOwn(highlights, key));

        // Editing a note does not change what is highlighted.
        if (sameKeys && keysByText.size === keys.length) highlights = data;
        else setHighlights(data);
    }

    function handleMessage(request) {
        if (request?.type === "noteflux:stop") stop();
    }

    // --- Highlighting ---

    function highlightIn(root) {
        if (!pattern) return;

        const textNodes = [];
        if (root.nodeType === Node.TEXT_NODE) {
            textNodes.push(root);
        } else {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) textNodes.push(walker.currentNode);
        }

        textNodes.forEach(highlightTextNode);
    }

    function highlightTextNode(node) {
        const text = node.nodeValue;
        if (!text.trim() || !node.parentElement || node.parentElement.closest(IGNORED)) return;

        const parts = [];
        let end = 0;

        for (const match of text.matchAll(pattern)) {
            const key = keysByText.get(normalize(match[0]));
            if (key === undefined) continue;

            const span = document.createElement("span");
            span.className = HIGHLIGHT_CLASS;
            span.dataset.key = key;
            span.textContent = match[0];

            parts.push(text.slice(end, match.index), span);
            end = match.index + match[0].length;
        }

        if (parts.length > 0) node.replaceWith(...parts, text.slice(end));
    }

    function clearHighlights() {
        for (const span of document.querySelectorAll(`.${HIGHLIGHT_CLASS}`)) {
            const parent = span.parentNode;
            span.replaceWith(...span.childNodes);
            parent.normalize();
        }
    }

    // Highlight content that the page loads later.
    function queueAddedNodes(mutations) {
        for (const { addedNodes: nodes } of mutations) {
            for (const node of nodes) {
                if ([Node.ELEMENT_NODE, Node.TEXT_NODE].includes(node.nodeType)) addedNodes.add(node);
            }
        }
        if (addedNodes.size === 0 || refreshTimer !== null) return;

        refreshTimer = setTimeout(() => {
            refreshTimer = null;
            for (const node of addedNodes) {
                if (node.isConnected) highlightIn(node);
            }
            addedNodes.clear();
            observer.takeRecords();
        }, 300);
    }

    // --- Page events ---

    function handleSelection(event) {
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        if (event.target.closest(`#${POPUP_ID}, ${EDITABLE}`)) return;
        if (document.activeElement?.closest(EDITABLE)) return;

        const selection = window.getSelection();
        const key = normalize(selection.toString());
        if (!key || keysByText.has(key)) return;

        selection.removeAllRanges();
        setHighlights({ ...highlights, [key]: "" });
        save();
    }

    function handleOutsideClick(event) {
        if (!popup.container.contains(event.target)) closePopup();
    }

    function handleHighlightClick(event) {
        const span = event.target instanceof Element && event.target.closest(`.${HIGHLIGHT_CLASS}`);
        // Links keep working normally.
        if (!span || span.closest("a[href]")) return;

        event.stopPropagation();
        openPopup(span);
    }

    // --- Note popup ---

    function createPopup() {
        const container = document.createElement("div");
        const header = document.createElement("div");
        const title = document.createElement("div");
        const deleteButton = document.createElement("button");
        const textarea = document.createElement("textarea");

        container.id = POPUP_ID;
        header.className = "noteflux-header";
        title.className = "noteflux-title";
        deleteButton.className = "noteflux-delete";
        deleteButton.type = "button";
        deleteButton.textContent = "🗑️";
        deleteButton.title = "Supprimer ce surlignage";
        textarea.className = "noteflux-note";
        textarea.placeholder = "Ajouter une note...";

        deleteButton.addEventListener("click", deleteCurrent);
        textarea.addEventListener("input", () => {
            if (currentKey === null) return;
            highlights[currentKey] = textarea.value;
            save();
        });

        header.append(title, deleteButton);
        container.append(header, textarea);
        return { container, title, textarea };
    }

    function openPopup(span) {
        const { container, title, textarea } = popup;
        currentKey = span.dataset.key;
        title.textContent = currentKey;
        textarea.value = highlights[currentKey] ?? "";
        container.style.display = "block";

        // Keep the popup inside the window.
        const rect = span.getBoundingClientRect();
        const maxLeft = document.documentElement.clientWidth - container.offsetWidth - 8;
        container.style.top = `${window.scrollY + rect.bottom + 5}px`;
        container.style.left = `${window.scrollX + Math.max(8, Math.min(rect.left, maxLeft))}px`;
        textarea.focus({ preventScroll: true });
    }

    function closePopup() {
        popup.container.style.display = "none";
        currentKey = null;
    }

    function deleteCurrent() {
        const key = currentKey;
        if (key === null || !confirm(`Supprimer le surlignage pour "${key}" ?`)) return;

        const { [key]: _removed, ...remaining } = highlights;
        closePopup();
        setHighlights(remaining);
        save();
    }
})();
