/**
 * background.js — Service Worker de l'extension Voicemail.
 *
 * Rôles :
 * 1. Ouvrir le side panel quand le content script le demande (clic bouton micro)
 * 2. Stocker quel dialog compose Gmail est actif (par tabId)
 * 3. Router les messages entre le side panel et le content script
 *
 * Important : chrome.sidePanel.open() doit être appelé de manière SYNCHRONE
 * dans le onMessage handler pour que le user gesture soit propagé.
 * Pas de await/then avant l'appel !
 */

// Stocke le dialogId actif par onglet : Map<tabId, dialogId>
const activeDialogs = new Map();

// ── Fallback : ouvrir aussi le side panel au clic sur l'icône ───────────
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// ── Activer le side panel uniquement sur les onglets Gmail ─────────────
//    onActivated : se déclenche quand l'utilisateur CHANGE d'onglet
//    onUpdated   : se déclenche quand un onglet charge une nouvelle URL
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId);
  const isGmail = tab.url?.startsWith("https://mail.google.com");
  console.log("[Vocal BG] onActivated — tab:", tabId, "url:", tab.url?.substring(0, 40), "isGmail:", isGmail);

  if (!isGmail) {
    // Envoyer un message au side panel pour qu'il se ferme via window.close()
    // On utilise runtime.sendMessage car le side panel écoute les messages du background
    chrome.runtime.sendMessage({ type: "CLOSE_SIDEPANEL" }).catch(() => {
      // Pas de side panel ouvert — on ignore l'erreur silencieusement
    });
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    const isGmail = tab.url?.startsWith("https://mail.google.com");
    console.log("[Vocal BG] onUpdated — tab:", tabId, "url:", tab.url?.substring(0, 40), "isGmail:", isGmail);

    // Si l'utilisateur navigue hors de Gmail dans le même onglet → fermer le side panel
    if (!isGmail) {
      chrome.runtime.sendMessage({ type: "CLOSE_SIDEPANEL" }).catch(() => {});
    }
  }
});

console.log("[Vocal BG] Service worker démarré");

// ── Écoute des messages ─────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log("[Vocal BG] Message reçu:", message.type, "de:", sender.tab?.id || "side panel");

  // 1. Le content script demande l'ouverture du side panel (clic bouton micro)
  if (message.type === "OPEN_SIDEPANEL") {
    const tabId = sender.tab?.id;
    const windowId = sender.tab?.windowId;

    if (message.dialogId && tabId) {
      activeDialogs.set(tabId, message.dialogId);
    }

    // IMPORTANT : appel synchrone, pas de await/then avant !
    // Utilise windowId (plus fiable que tabId pour sidePanel.open)
    chrome.sidePanel.open({ windowId });
    console.log("[Vocal BG] sidePanel.open() appelé — windowId:", windowId, "dialogId:", message.dialogId);

    sendResponse({ success: true });
    return false;
  }

  // 2. Le side panel demande quel dialog est actif
  if (message.type === "GET_ACTIVE_DIALOG") {
    const tabId = message.tabId;
    const dialogId = activeDialogs.get(tabId) || null;
    console.log("[Vocal BG] GET_ACTIVE_DIALOG — tab:", tabId, "dialog:", dialogId);
    sendResponse({ dialogId, tabId });
    return false;
  }

  // 3. Le side panel veut insérer un lien vocal dans Gmail
  if (message.type === "INSERT_VOCAL_LINK") {
    const { html, tabId, dialogId } = message;
    console.log("[Vocal BG] INSERT_VOCAL_LINK — tab:", tabId, "dialog:", dialogId);

    chrome.tabs.sendMessage(tabId, {
      type: "INSERT_VOCAL_LINK",
      html,
      dialogId,
    }, (response) => {
      sendResponse(response || { success: false });
    });

    return true; // réponse asynchrone
  }
});
