// --- Token estimator (simple heuristic) ---
function estimateTokens(text) {
    // common rough approximation used in practice:
    // ~4 chars per token in English (varies)
    return Math.max(1, Math.round((text || "").length / 4));
}

function nowIso() {
    return new Date().toISOString();
}

// --- DOM helpers (may need tweaks if site HTML changes) ---
function getLatestUserMessageText() {
    // Try to find the last "user" message block
    const userBlocks = document.querySelectorAll('[data-message-author-role="user"]');
    const last = userBlocks[userBlocks.length - 1];
    return last ? last.innerText.trim() : "";
}

function getLatestAssistantMessageText() {
    const asstBlocks = document.querySelectorAll('[data-message-author-role="assistant"]');
    const last = asstBlocks[asstBlocks.length - 1];
    return last ? last.innerText.trim() : "";
}

// Debounce to avoid spamming events as assistant types
let lastSentAssistantText = "";
let lastUserText = "";

function sendUsageEvent({ tokensIn, tokensOut }) {
    // v1: model is best-effort; you can wire this to a dropdown later.
    const payload = {
        site: "chatgpt_web",
        model: "unknown_chatgpt_web",
        tokensIn,
        tokensOut,
        timestamp: nowIso()
    };

    chrome.runtime.sendMessage({ type: "CARBONGPT_USAGE", payload }, (resp) => {
        // Optional: log
        // console.log("CarbonGPT resp:", resp);
    });
}

function observeConversation() {
    const root = document.body;
    const observer = new MutationObserver(() => {
        const userText = getLatestUserMessageText();
        const assistantText = getLatestAssistantMessageText();

        // Wait until there is a new assistant message (and it changed enough)
        if (!assistantText || assistantText === lastSentAssistantText) return;

        // Only send when user message changed since last send
        if (userText && userText !== lastUserText) {
            // If assistant is still streaming, this will fire multiple times;
            // we only send once when it "stabilizes" for ~1s.
            lastUserText = userText;
        }

        // Stabilize check
        const currentAssistant = assistantText;
        setTimeout(() => {
            const stableAssistant = getLatestAssistantMessageText();
            if (stableAssistant !== currentAssistant) return; // still changing

            // Send event once per completed assistant message
            if (stableAssistant && stableAssistant !== lastSentAssistantText) {
                lastSentAssistantText = stableAssistant;

                const tokensIn = estimateTokens(getLatestUserMessageText());
                const tokensOut = estimateTokens(stableAssistant);
                sendUsageEvent({ tokensIn, tokensOut });
            }
        }, 1000);
    });

    observer.observe(root, { childList: true, subtree: true });
}

observeConversation();