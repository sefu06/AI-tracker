const API_BASE = "https://5i2bskukj2.execute-api.us-west-2.amazonaws.com/prod";
// --- token estimator (v1) ---
function estimateTokens(text) {
    return Math.max(1, Math.round((text || "").length / 4));
}

// Identify which requests matter (ChatGPT endpoints can change)
function isChatGPTResponse(url) {
    // These patterns may evolve; you’ll refine by watching DevTools Network tab.
    return (
        url.includes("/backend-api/conversation") ||
        url.includes("/backend-api/") ||
        url.includes("/conversation") ||
        url.includes("/completions")
    );
}

async function getDeviceId() {
    return new Promise((resolve) => {
        chrome.storage.local.get(["deviceId"], (res) => {
            if (res.deviceId) return resolve(res.deviceId);
            const id = crypto.randomUUID();
            chrome.storage.local.set({ deviceId: id }, () => resolve(id));
        });
    });
}

async function sendUsage({ site, model, tokensIn, tokensOut }) {
    const deviceId = await getDeviceId();
    const payload = {
        deviceId,
        site,
        model,
        tokensIn,
        tokensOut,
        timestamp: new Date().toISOString()
    };

    const resp = await fetch(`${API_BASE}/usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
    });

    // store simple local totals for popup
    const result = await resp.json();
    chrome.storage.local.get(["totalsByDay"], (res) => {
        const totalsByDay = res.totalsByDay || {};
        const day = result.dayKey;
        totalsByDay[day] = totalsByDay[day] || { co2e_g: 0, energy_kwh: 0, events: 0 };
        totalsByDay[day].co2e_g += result.co2e_g;
        totalsByDay[day].energy_kwh += result.energy_kwh;
        totalsByDay[day].events += 1;
        chrome.storage.local.set({ totalsByDay });
    });
}

let attachedTabId = null;
const requestMap = new Map(); // requestId -> { url, requestBodyText? }

function attachToTab(tabId) {
    if (attachedTabId === tabId) return;

    if (attachedTabId != null) {
        chrome.debugger.detach({ tabId: attachedTabId });
    }

    chrome.debugger.attach({ tabId }, "1.3", () => {
        attachedTabId = tabId;

        chrome.debugger.sendCommand({ tabId }, "Network.enable");
        chrome.debugger.sendCommand({ tabId }, "Network.setCacheDisabled", { cacheDisabled: true });

        console.log("CarbonGPT debugger attached to tab", tabId);
    });
}

// optional: attach when user clicks the extension icon
chrome.action.onClicked.addListener(async (tab) => {
    if (!tab?.id) return;
    attachToTab(tab.id);
});

// capture CDP events
chrome.debugger.onEvent.addListener(async (source, method, params) => {
    const tabId = source.tabId;
    if (!tabId || tabId !== attachedTabId) return;

    if (method === "Network.requestWillBeSent") {
        const url = params.request?.url || "";
        if (!isChatGPTResponse(url)) return;

        // Save request info (sometimes prompt is in POST body)
        const requestId = params.requestId;
        requestMap.set(requestId, {
            url,
            // POST body isn't always in this event; we try to fetch it later if needed
        });
    }

    if (method === "Network.responseReceived") {
        const url = params.response?.url || "";
        if (!isChatGPTResponse(url)) return;

        const requestId = params.requestId;

        // Get the response body
        chrome.debugger.sendCommand(
            { tabId },
            "Network.getResponseBody",
            { requestId },
            async (bodyRes) => {
                if (!bodyRes) return;

                // bodyRes.body may be plain text or JSON, sometimes base64Encoded
                let bodyText = bodyRes.body;
                if (bodyRes.base64Encoded) {
                    bodyText = atob(bodyText);
                }

                // --- IMPORTANT: DO NOT store raw prompts/responses ---
                // Parse and extract only what you need, then discard.

                const extracted = extractChatGPTAssistantText(bodyText);
                if (!extracted) return;

                const { promptText, assistantText, modelGuess } = extracted;

                const tokensIn = estimateTokens(promptText);
                const tokensOut = estimateTokens(assistantText);

                await sendUsage({
                    site: "chatgpt_web",
                    model: modelGuess || "unknown_chatgpt_web",
                    tokensIn,
                    tokensOut
                });

                // cleanup
                requestMap.delete(requestId);
            }
        );
    }
});

// Heuristic parser: endpoints vary, so this is “best effort”
function extractChatGPTAssistantText(bodyText) {
    // Many ChatGPT responses are JSON; some are SSE-like streams.
    // We'll try JSON first.
    try {
        const obj = JSON.parse(bodyText);

        // Common pattern: conversation objects contain "messages"
        // You will refine this once you inspect the real payload in DevTools.
        const messages = obj.messages || obj.mapping || null;

        // If it's already a "messages" array:
        if (Array.isArray(messages)) {
            const lastAssistant = [...messages].reverse().find(m => m.author?.role === "assistant");
            const lastUser = [...messages].reverse().find(m => m.author?.role === "user");

            const assistantText = lastAssistant?.content?.parts?.join("\n") || "";
            const promptText = lastUser?.content?.parts?.join("\n") || "";
            const modelGuess = obj.model || obj?.metadata?.model_slug;

            if (assistantText) return { promptText, assistantText, modelGuess };
        }

        // If it's a mapping object:
        if (obj.mapping && typeof obj.mapping === "object") {
            const nodes = Object.values(obj.mapping);
            const lastAssistant = [...nodes].reverse().find(n => n?.message?.author?.role === "assistant");
            const lastUser = [...nodes].reverse().find(n => n?.message?.author?.role === "user");

            const assistantText = lastAssistant?.message?.content?.parts?.join("\n") || "";
            const promptText = lastUser?.message?.content?.parts?.join("\n") || "";
            const modelGuess = obj.model || obj?.metadata?.model_slug;

            if (assistantText) return { promptText, assistantText, modelGuess };
        }
    } catch {
        // Not JSON; could be SSE streaming. You can add SSE parsing later.
    }

    return null;
}