/**
 * content.js — Content script Voicemail pour Gmail.
 *
 * Responsabilités (simplifiées après migration vers le side panel) :
 * 1. Injecter un bouton micro dans chaque compose Gmail
 * 2. Au clic → envoyer un message au background pour ouvrir le side panel
 * 3. Écouter le message INSERT_VOCAL_LINK du side panel → insérer le lien dans le compose
 *
 * L'enregistrement audio ne se fait plus ici — tout est dans le side panel (panel.js).
 */

const BUTTON_ATTR = "data-vocal-btn";
const DIALOG_ATTR = "data-vocal-dialog-id";
let dialogCounter = 0;

console.log("[Vocal] content script loaded on", location.href);

// ── Création du bouton micro ────────────────────────────────────────────

/**
 * Crée le bouton micro à injecter dans la toolbar du compose Gmail.
 * Au clic, envoie un message au background pour ouvrir le side panel.
 */
function createButton(dialog) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "vocal-icon-btn";
  btn.setAttribute(BUTTON_ATTR, "1");
  btn.setAttribute("aria-label", chrome.i18n.getMessage("micBtnAriaLabel"));

  btn.innerHTML = `
<svg
  viewBox="-3 0 19 19"
  width="20"
  height="20"
  aria-hidden="true"
>
  <path
    fill="currentColor"
    d="M11.665 7.915v1.31a5.257 5.257 0 0 1-1.514 3.694 5.174 5.174 0 0 1-1.641 1.126 5.04 5.04 0 0 1-1.456.384v1.899h2.312a.554.554 0 0 1 0 1.108H3.634a.554.554 0 0 1 0-1.108h2.312v-1.899a5.045 5.045 0 0 1-1.456-.384 5.174 5.174 0 0 1-1.641-1.126 5.257 5.257 0 0 1-1.514-3.695v-1.31a.554.554 0 1 1 1.109 0v1.31a4.131 4.131 0 0 0 1.195 2.917 3.989 3.989 0 0 0 5.722 0 4.133 4.133 0 0 0 1.195-2.917v-1.31a.554.554 0 1 1 1.109 0zM3.77 10.37a2.875 2.875 0 0 1-.233-1.146V4.738A2.905 2.905 0 0 1 3.77 3.58a3 3 0 0 1 1.59-1.59 2.902 2.902 0 0 1 1.158-.233 2.865 2.865 0 0 1 1.152.233 2.977 2.977 0 0 1 1.793 2.748l-.012 4.487a2.958 2.958 0 0 1-.856 2.09 3.025 2.025 0 0 1-.937.634 2.865 2.865 0 0 1-1.152.233 2.905 2.905 0 0 1-1.158-.233A2.957 2.957 0 0 1 3.77 10.37z"
  />
</svg>
  `;

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    // Récupérer l'ID unique de ce dialog compose
    const dialogId = dialog.getAttribute(DIALOG_ATTR);
    console.log("[Vocal Content] Clic micro — dialogId:", dialogId);

    // Demander au background d'ouvrir le side panel
    chrome.runtime.sendMessage({
      type: "OPEN_SIDEPANEL",
      dialogId: dialogId,
    });
  });

  return btn;
}

// ── Détection des compose Gmail ─────────────────────────────────────────

/** Retourne tous les dialogs compose Gmail */
function getComposeDialogs() {
  return Array.from(document.querySelectorAll('div[role="dialog"]'));
}

/** Vérifie si un dialog est bien un compose (contient un body éditable) */
function isComposeDialog(dialog) {
  const bodyEditable = dialog.querySelector(
    'div[contenteditable="true"][aria-label], div[contenteditable="true"][role="textbox"]'
  );
  return !!bodyEditable;
}

/** Trouve le bouton "Envoyer" dans un dialog compose */
function findSendButton(dialog) {
  const candidates = Array.from(
    dialog.querySelectorAll('[role="button"], div[role="button"], button')
  );
  return (
    candidates.find((el) => {
      const aria = (el.getAttribute("aria-label") || "").trim();
      const text = (el.textContent || "").trim();
      const isSendByAria = aria.startsWith("Envoyer") || aria.startsWith("Send");
      const isSendByText = text === "Envoyer" || text === "Send";
      return isSendByAria || isSendByText;
    }) || null
  );
}

/** Trouve le point d'injection (après le <td> du bouton Envoyer) */
function findInjectionPoint(dialog) {
  const sendBtn = findSendButton(dialog);
  if (!sendBtn) return null;

  const td = sendBtn.closest("td");
  if (!td) return null;

  const tr = td.parentElement;
  if (!tr || tr.tagName.toLowerCase() !== "tr") return null;

  return { type: "after-td", td };
}

// ── Injection du bouton ─────────────────────────────────────────────────

/** Injecte le bouton micro dans un dialog compose si pas déjà présent */
function inject(dialog) {
  if (!dialog || dialog.querySelector(`[${BUTTON_ATTR}]`)) return;

  // Attribuer un ID unique au dialog s'il n'en a pas encore
  if (!dialog.getAttribute(DIALOG_ATTR)) {
    dialog.setAttribute(DIALOG_ATTR, String(++dialogCounter));
  }

  const target = findInjectionPoint(dialog);
  if (!target) return;

  const btn = createButton(dialog);

  if (target.type === "after-td") {
    const newTd = document.createElement("td");
    newTd.style.paddingLeft = "8px";

    const wrap = document.createElement("div");
    wrap.style.display = "flex";
    wrap.style.alignItems = "center";

    wrap.appendChild(btn);
    newTd.appendChild(wrap);

    target.td.insertAdjacentElement("afterend", newTd);
    console.log("[Vocal] bouton injecté dans compose", dialog.getAttribute(DIALOG_ATTR));
  }
}

// ── Scan continu (Gmail est une SPA) ────────────────────────────────────

function scanAndInject() {
  const dialogs = getComposeDialogs().filter(isComposeDialog);
  dialogs.forEach(inject);
}

// Première passe après chargement
setTimeout(scanAndInject, 800);

// Observer les changements DOM
const observer = new MutationObserver(() => {
  scanAndInject();
});
observer.observe(document.body, { childList: true, subtree: true });

// ── Écoute des messages du side panel (via le background) ───────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "INSERT_VOCAL_LINK") {
    const { html, dialogId } = message;

    // Retrouver le bon dialog compose par son ID
    const dialog = document.querySelector(`[${DIALOG_ATTR}="${dialogId}"]`);
    if (!dialog) {
      console.warn("[Vocal] Dialog introuvable:", dialogId);
      sendResponse({ success: false });
      return;
    }

    // Trouver le body éditable du compose
    const body = dialog.querySelector(
      'div[contenteditable="true"][aria-label], div[contenteditable="true"][role="textbox"]'
    );
    if (!body) {
      console.warn("[Vocal] Body éditable introuvable dans dialog:", dialogId);
      sendResponse({ success: false });
      return;
    }

    // Insérer le lien vocal dans le mail
    body.focus();
    document.execCommand("insertHTML", false, html);
    console.log("[Vocal] Lien vocal inséré dans compose", dialogId);

    sendResponse({ success: true });
  }

  return true; // réponse asynchrone possible
});
