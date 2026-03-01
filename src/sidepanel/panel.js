/**
 * panel.js — Logique du side panel Voicemail.
 *
 * Responsabilités :
 * 1. Auth Google via chrome.identity + API REST Firebase
 * 2. Enregistrement audio (MediaRecorder) avec pause/reprise
 * 3. Preview du vocal avec player audio
 * 4. Upload vers le backend + insertion du lien dans Gmail via message passing
 *
 * Machine à états : idle → recording → paused → preview → uploading → success
 *
 * Note : On n'utilise PAS le SDK Firebase JS (interdit par la CSP Manifest V3).
 * À la place, on utilise :
 * - chrome.identity.getAuthToken() pour le login Google
 * - L'API REST Firebase Auth (identitytoolkit) pour créer le user Firebase
 * - L'API Google userinfo pour récupérer le profil
 */

// ── Config ──────────────────────────────────────────────────────────────
const FIREBASE_API_KEY = "AIzaSyDLY7w2hbSELHR0X7R12R4vYkW3jGKlzpU";
const FIREBASE_AUTH_DOMAIN = "rapidvoc.firebaseapp.com";
const API_BASE = "http://localhost:3000";
const PLAYER_BASE = "http://localhost:3001";
const MIME_TYPE = "audio/webm;codecs=opus";
const MAX_DURATION_FREE = 90; // Durée max en secondes (plan free)
const CIRCLE_CIRCUMFERENCE = 2 * Math.PI * 54; // ≈ 339.29 (rayon 54 du SVG)

/** Retourne la durée max selon le plan de l'utilisateur (illimité en pro = 10min) */
function getMaxDuration() {
  return state.user?.plan === "pro" ? 600 : MAX_DURATION_FREE;
}

// ── i18n helper ─────────────────────────────────────────────────────────
const t = (key, ...subs) => chrome.i18n.getMessage(key, subs) || key;

/**
 * Applique les traductions sur tous les éléments du DOM ayant des attributs data-i18n.
 * - data-i18n="key"              → textContent
 * - data-i18n-html="key"         → innerHTML (pour le HTML avec <strong> etc.)
 * - data-i18n-placeholder="key"  → placeholder
 * - data-i18n-aria="key"         → aria-label
 * - data-i18n-alt="key"          → alt
 * - data-i18n-title="key"        → title
 */
function applyI18n() {
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-html]").forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  });
  document.querySelectorAll("[data-i18n-alt]").forEach((el) => {
    el.alt = t(el.dataset.i18nAlt);
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  // Titre de la page
  document.title = t("loginTitle");
}

// ── State ───────────────────────────────────────────────────────────────
const state = {
  // Auth
  user: null, // { uid, email, displayName, photoURL }

  // Recording
  status: "idle", // idle | recording | paused | preview | uploading | success
  stream: null,
  recorder: null,
  chunks: [],
  blob: null,
  timerInterval: null,
  seconds: 0,

  // Preview audio
  audio: null,
  playing: false,
  animFrame: null,

  // Contexte Gmail (quel onglet / quel compose dialog)
  activeTabId: null,
  activeDialogId: null,
};

// ── Sélecteurs DOM ──────────────────────────────────────────────────────
const $ = (sel) => document.querySelector(sel);

const els = {
  // Vues
  viewLogin: $("#view-login"),
  viewRecorder: $("#view-recorder"),

  // Login
  btnGoogleSignin: $("#btn-google-signin"),

  // Header utilisateur
  btnSignout: $("#btn-signout"),
  userAvatar: $("#user-avatar"),
  userName: $("#user-name"),

  // Input titre
  inputTitle: $("#input-title"),

  // États
  stateIdle: $("#state-idle"),
  stateRecording: $("#state-recording"),
  statePaused: $("#state-paused"),
  statePreview: $("#state-preview"),
  stateUploading: $("#state-uploading"),
  stateSuccess: $("#state-success"),

  // Boutons recording
  btnRecord: $("#btn-record"),
  btnPause: $("#btn-pause"),
  btnStop: $("#btn-stop"),
  btnCancel: $("#btn-cancel"),

  // Boutons paused
  btnResume: $("#btn-resume"),
  btnStopPaused: $("#btn-stop-paused"),
  btnCancelPaused: $("#btn-cancel-paused"),

  // Boutons preview
  btnPlay: $("#btn-play"),
  btnRedo: $("#btn-redo"),
  btnValidate: $("#btn-validate"),
  waveformContainer: $("#waveform-container"),
  waveformCanvas: $("#waveform-canvas"),
  waveformProgress: $("#waveform-progress"),
  previewDuration: $("#preview-duration"),

  // Preview card — avatar + nom
  previewAvatar: $("#preview-avatar"),
  previewUserName: $("#preview-user-name"),

  // Preview — titre éditable
  titleEditSection: $("#title-edit-section"),
  previewTitleDisplay: $("#preview-title-display"),
  btnEditTitle: $("#btn-edit-title"),
  titleEditInput: $("#title-edit-input"),

  // Autres
  btnNew: $("#btn-new"),
  recTimer: $("#rec-timer"),
  pausedTimer: $("#paused-timer"),
  countdownCircle: $("#countdown-circle"),
  countdownCirclePaused: $("#countdown-circle-paused"),

  // Card upgrade (en bas, free uniquement)
  upgradeCard: $("#upgrade-card"),
  btnUpgradeCard: $("#btn-upgrade-card"),

  // Erreur
  errorBanner: $("#error-banner"),
  errorText: $("#error-text"),
  btnDismissError: $("#btn-dismiss-error"),

  // Sélecteur de micro
  micSelect: $("#mic-select"),

  // Modal upgrade
  upgradeModal: $("#upgrade-modal"),
  btnCloseModal: $("#btn-close-modal"),
  btnModalCta: $("#btn-modal-cta"),
};

// ── SVG icons pour le player ────────────────────────────────────────────
const ICON_PLAY = `<svg viewBox="0 0 24 24" width="20" height="20" fill="#fff"><path d="M8 5v14l11-7z"/></svg>`;
const ICON_PAUSE = `<svg viewBox="0 0 24 24" width="20" height="20" fill="#fff"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;

// ── Fermeture du side panel quand on quitte Gmail ────────────────────────
// Le background envoie CLOSE_SIDEPANEL quand l'utilisateur change d'onglet
// vers un onglet non-Gmail. window.close() ferme le side panel.
// On ignore le message pendant l'auth Google (changement d'onglet temporaire).
let authInProgress = false;

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "CLOSE_SIDEPANEL") {
    if (authInProgress) {
      console.log("[Vocal Panel] CLOSE_SIDEPANEL ignoré (auth en cours)");
      return;
    }
    console.log("[Vocal Panel] Fermeture du side panel (onglet non-Gmail)");
    window.close();
  }
});

// ══════════════════════════════════════════════════════════════════════════
// TOKEN REFRESH
// ══════════════════════════════════════════════════════════════════════════

/**
 * Retourne un idToken Firebase valide.
 * Si le token actuel expire dans moins de 5 minutes, on le refresh
 * via l'API REST Firebase (securetoken.googleapis.com).
 */
async function getFreshIdToken() {
  const user = state.user;
  if (!user?.idToken) return null;

  try {
    // Décoder le JWT pour lire la date d'expiration (sans vérification de signature)
    const payload = JSON.parse(atob(user.idToken.split(".")[1]));
    const expiresAt = payload.exp * 1000;

    // Si le token expire dans plus de 5 minutes, il est encore bon
    if (Date.now() < expiresAt - 5 * 60 * 1000) {
      return user.idToken;
    }

    // Sinon, on refresh avec le refreshToken
    console.log("[Vocal Panel] Token expiré, refresh en cours...");
    const res = await fetch(
      `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=refresh_token&refresh_token=${user.refreshToken}`,
      }
    );

    if (!res.ok) throw new Error("Refresh token failed");

    const data = await res.json();
    if (data.id_token) {
      user.idToken = data.id_token;
      user.refreshToken = data.refresh_token;
      await chrome.storage.local.set({ vocalUser: user });
      console.log("[Vocal Panel] Token refreshed");
      return data.id_token;
    }

    return user.idToken;
  } catch (err) {
    console.warn("[Vocal Panel] Erreur refresh token:", err);
    return user.idToken; // Fallback : utiliser le token existant
  }
}

// ══════════════════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════════════════

/** Formate des secondes en "MM:SS" */
function formatTime(totalSeconds) {
  const m = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const s = String(totalSeconds % 60).padStart(2, "0");
  return `${m}:${s}`;
}

/** Bascule entre les vues login et recorder */
function showView(viewName) {
  els.viewLogin.classList.toggle("hidden", viewName !== "login");
  els.viewRecorder.classList.toggle("hidden", viewName !== "recorder");
}

/** Affiche un seul état de la machine à états recording */
function showState(stateName) {
  const states = ["idle", "recording", "paused", "preview", "uploading", "success"];
  states.forEach((s) => {
    const key = `state${s.charAt(0).toUpperCase() + s.slice(1)}`;
    const el = els[key];
    if (el) el.classList.toggle("hidden", s !== stateName);
  });
}

/** Affiche un message d'erreur temporaire */
function showError(message) {
  els.errorText.textContent = message;
  els.errorBanner.classList.remove("hidden");
  setTimeout(() => {
    els.errorBanner.classList.add("hidden");
  }, 5000);
}

/** Met à jour l'UI avec les infos utilisateur */
function updateUserUI(user) {
  state.user = user;
  if (user) {
    els.userAvatar.src = user.photoURL || "";
    els.userName.textContent = user.displayName || user.email || "";
    showView("recorder");
  } else {
    showView("login");
  }
}

// ══════════════════════════════════════════════════════════════════════════
// AUTHENTIFICATION (chrome.identity + API REST Firebase)
// ══════════════════════════════════════════════════════════════════════════

/**
 * Connexion Google :
 * 1. chrome.identity.getAuthToken() → token OAuth Google
 * 2. API REST Firebase Auth (signInWithIdp) → crée/connecte le user Firebase
 * 3. API Google userinfo → récupère nom + photo
 * 4. Stocke dans chrome.storage
 */
async function signInWithGoogle() {
  // Empêcher les appels multiples simultanés
  if (authInProgress) {
    console.log("[Vocal Panel] Auth déjà en cours, ignoré");
    return;
  }

  try {
    console.log("[Vocal Panel] signInWithGoogle() appelé");
    authInProgress = true;

    // 1. Obtenir un token OAuth Google via l'API Chrome
    //    En MV3, le callback reçoit un objet { token, grantedScopes } et non un string
    console.log("[Vocal Panel] Appel chrome.identity.getAuthToken...");
    const token = await new Promise((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive: true }, (result) => {
        console.log("[Vocal Panel] getAuthToken callback reçu:", result ? "résultat présent" : "vide", "lastError:", chrome.runtime.lastError?.message || "aucune");
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          // MV3 retourne { token: "...", grantedScopes: [...] }
          // Compatibilité : on gère aussi l'ancien format (string)
          const t = typeof result === "string" ? result : result?.token;
          console.log("[Vocal Panel] Token obtenu:", t ? "oui" : "non");
          if (!t) {
            reject(new Error("Pas de token reçu"));
          } else {
            resolve(t);
          }
        }
      });
    });

    // 2. Échanger le token Google contre un user Firebase via l'API REST
    //    Endpoint : signInWithIdp (connecte ou crée le compte Firebase)
    console.log("[Vocal Panel] Appel Firebase signInWithIdp...");
    const firebaseRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postBody: `access_token=${token}&providerId=google.com`,
          requestUri: `https://${FIREBASE_AUTH_DOMAIN}`,
          returnSecureToken: true,
        }),
      }
    );

    if (!firebaseRes.ok) {
      const errData = await firebaseRes.json();
      console.error("[Vocal Panel] Firebase erreur:", errData);
      throw new Error(errData.error?.message || "Firebase auth failed");
    }

    const firebaseData = await firebaseRes.json();
    console.log("[Vocal Panel] Firebase OK — uid:", firebaseData.localId);

    // 3. Construire l'objet utilisateur
    const user = {
      uid: firebaseData.localId,
      email: firebaseData.email,
      displayName: firebaseData.displayName || firebaseData.email,
      photoURL: firebaseData.photoUrl || "",
      idToken: firebaseData.idToken,
      refreshToken: firebaseData.refreshToken,
    };

    // 4. Sauvegarder dans chrome.storage
    await chrome.storage.local.set({ vocalUser: user });

    // 5. Mettre à jour l'UI
    updateUserUI(user);

    // 6. Charger le quota (et afficher la modal upgrade si free)
    fetchQuota();

    console.log("[Vocal Panel] Connecté:", user.displayName);
  } catch (err) {
    console.error("[Vocal Panel] Erreur auth:", err);
    showError(t("errorAuth"));
  } finally {
    authInProgress = false;
  }
}

/**
 * Déconnexion : révoque le token Chrome + efface le storage.
 */
async function handleSignOut() {
  try {
    // Révoquer le token Chrome pour forcer un re-login
    //    MV3 : getAuthToken retourne { token, grantedScopes }, pas un string
    const token = await new Promise((resolve) => {
      chrome.identity.getAuthToken({ interactive: false }, (result) => {
        const t = typeof result === "string" ? result : result?.token;
        resolve(t || null);
      });
    });
    if (token) {
      // Révoquer côté Google (invalide le token)
      await fetch(`https://accounts.google.com/o/oauth2/revoke?token=${token}`);
      // Supprimer du cache Chrome
      await new Promise((resolve) => {
        chrome.identity.removeCachedAuthToken({ token }, resolve);
      });
    }

    // Effacer le storage
    await chrome.storage.local.remove("vocalUser");

    // Mettre à jour l'UI
    updateUserUI(null);

    console.log("[Vocal Panel] Déconnecté");
  } catch (err) {
    console.error("[Vocal Panel] Erreur déconnexion:", err);
  }
}

/**
 * Restaure la session au chargement du side panel.
 * Vérifie si un utilisateur est stocké dans chrome.storage.
 */
async function restoreSession() {
  try {
    const result = await chrome.storage.local.get("vocalUser");
    if (result.vocalUser) {
      updateUserUI(result.vocalUser);
      console.log("[Vocal Panel] Session restaurée:", result.vocalUser.displayName);
    } else {
      showView("login");
    }
  } catch (err) {
    console.error("[Vocal Panel] Erreur restauration session:", err);
    showView("login");
  }
}

// ══════════════════════════════════════════════════════════════════════════
// SÉLECTEUR DE MICRO
// ══════════════════════════════════════════════════════════════════════════

/**
 * Liste les périphériques audio d'entrée (micros) et remplit le <select>.
 * Nécessite une permission micro accordée pour voir les labels.
 */
async function populateMicList() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter((d) => d.kind === "audioinput");

    els.micSelect.innerHTML = "";

    if (audioInputs.length === 0) {
      els.micSelect.innerHTML = `<option value="">${t("errorNoMic")}</option>`;
      return;
    }

    audioInputs.forEach((device, i) => {
      const option = document.createElement("option");
      option.value = device.deviceId;
      // Si le label est vide (permission pas encore accordée), afficher un nom générique
      option.textContent = device.label || t("errorMicGeneric", String(i + 1));
      els.micSelect.appendChild(option);
    });

    console.log("[Vocal Panel] Micros détectés:", audioInputs.length);
  } catch (err) {
    console.warn("[Vocal Panel] Erreur enumeration micros:", err);
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ENREGISTREMENT AUDIO
// ══════════════════════════════════════════════════════════════════════════

/**
 * Démarre l'enregistrement :
 * 1. Vérifie le support du codec
 * 2. Demande l'accès au micro (getUserMedia)
 * 3. Crée le MediaRecorder
 * 4. Lance le timer
 */
async function startRecording() {
  if (state.status !== "idle") return;

  // Vérifier le support du codec
  if (!MediaRecorder.isTypeSupported(MIME_TYPE)) {
    console.warn("[Vocal Panel] MIME non supporté:", MIME_TYPE);
    showError(t("errorMimeNotSupported"));
    return;
  }

  // Construire les contraintes audio avec le micro sélectionné (si choisi)
  const selectedDeviceId = els.micSelect?.value;
  const audioConstraints = selectedDeviceId
    ? { deviceId: { exact: selectedDeviceId } }
    : true;

  // Demander l'accès au micro
  //   Le side panel Chrome ne peut pas afficher la popup de permission micro.
  //   Si refusé ("Permission dismissed"), on ouvre un onglet temporaire qui demande
  //   la permission, puis on retente.
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
  } catch (err) {
    console.warn("[Vocal Panel] Micro refusé (1ère tentative):", err.message);

    if (err.name === "NotAllowedError") {
      // Ouvrir un onglet complet pour demander la permission micro
      console.log("[Vocal Panel] Ouverture onglet permission micro...");
      try {
        await new Promise((resolve) => {
          chrome.tabs.create(
            { url: chrome.runtime.getURL("src/request-mic.html") },
            (tab) => {
              // Attendre que l'onglet se ferme (= permission accordée ou refusée)
              const listener = (tabId) => {
                if (tabId === tab.id) {
                  chrome.tabs.onRemoved.removeListener(listener);
                  resolve();
                }
              };
              chrome.tabs.onRemoved.addListener(listener);
            }
          );
        });

        // Retenter l'accès micro après la permission
        state.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        // Permission accordée → rafraîchir la liste des micros (labels maintenant visibles)
        populateMicList();
      } catch (retryErr) {
        console.error("[Vocal Panel] Micro refusé après permission:", retryErr);
        showError(t("errorMicDenied"));
        return;
      }
    } else {
      console.error("[Vocal Panel] Erreur micro:", err);
      showError(t("errorMicAccess"));
      return;
    }
  }

  // Reset
  state.chunks = [];
  state.seconds = 0;
  state.blob = null;

  // Créer le MediaRecorder
  state.recorder = new MediaRecorder(state.stream, { mimeType: MIME_TYPE });

  // Accumuler les chunks audio (un par seconde)
  state.recorder.ondataavailable = (e) => {
    if (e.data.size > 0) state.chunks.push(e.data);
  };

  // Quand le recorder s'arrête → assembler le blob → passer en preview
  state.recorder.onstop = () => {
    state.blob = new Blob(state.chunks, { type: MIME_TYPE });
    console.log("[Vocal Panel] Blob prêt:", state.blob.size, "bytes");

    // Couper le micro
    if (state.stream) {
      state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
    }
    clearInterval(state.timerInterval);
    state.timerInterval = null;

    // Passer en preview
    state.status = "preview";
    showState("preview");
    els.previewDuration.textContent = formatTime(state.seconds);

    // Remplir l'avatar et le nom dans la card preview
    if (state.user) {
      els.previewAvatar.src = state.user.photoURL || "";
      els.previewUserName.textContent = state.user.displayName || state.user.email || "";
    }

    // Afficher le titre au-dessus du player (éditable)
    const title = els.inputTitle.value.trim();
    updatePreviewTitle(title);

    // Générer la waveform à partir du blob audio
    drawWaveform(state.blob);
  };

  // Démarrer l'enregistrement (un chunk par seconde)
  state.recorder.start(1000);
  state.status = "recording";
  showState("recording");

  // Décompte : affiche le temps restant (60 → 0) + cercle qui se vide
  const remaining = getMaxDuration() - state.seconds;
  els.recTimer.textContent = formatTime(remaining);
  els.countdownCircle.style.strokeDashoffset = (state.seconds / getMaxDuration()) * CIRCLE_CIRCUMFERENCE;
  els.recTimer.classList.toggle("warning", remaining <= 10);

  state.timerInterval = setInterval(() => {
    state.seconds++;
    const left = getMaxDuration() - state.seconds;
    els.recTimer.textContent = formatTime(Math.max(left, 0));
    els.countdownCircle.style.strokeDashoffset = (state.seconds / getMaxDuration()) * CIRCLE_CIRCUMFERENCE;
    // Alerte visuelle quand il reste < 10s
    els.recTimer.classList.toggle("warning", left <= 10);

    // Auto-stop à 60s
    if (state.seconds >= getMaxDuration()) {
      console.log("[Vocal Panel] Durée max atteinte, auto-stop");
      stopRecording();
    }
  }, 1000);

  console.log("[Vocal Panel] Enregistrement démarré");
}

/**
 * Met en pause l'enregistrement.
 * Le micro reste actif, mais les données ne sont plus collectées.
 */
function pauseRecording() {
  if (state.status !== "recording" || !state.recorder) return;

  state.recorder.pause();
  clearInterval(state.timerInterval);
  state.timerInterval = null;

  state.status = "paused";
  showState("paused");

  const remaining = getMaxDuration() - state.seconds;
  els.pausedTimer.textContent = formatTime(remaining);
  els.countdownCirclePaused.style.strokeDashoffset = (state.seconds / getMaxDuration()) * CIRCLE_CIRCUMFERENCE;

  console.log("[Vocal Panel] En pause à", formatTime(state.seconds), "— reste:", formatTime(remaining));
}

/**
 * Reprend l'enregistrement après une pause.
 */
function resumeRecording() {
  if (state.status !== "paused" || !state.recorder) return;

  state.recorder.resume();
  state.status = "recording";
  showState("recording");

  const remaining = getMaxDuration() - state.seconds;
  els.recTimer.textContent = formatTime(remaining);
  els.countdownCircle.style.strokeDashoffset = (state.seconds / getMaxDuration()) * CIRCLE_CIRCUMFERENCE;
  els.recTimer.classList.toggle("warning", remaining <= 10);

  // Reprendre le décompte
  state.timerInterval = setInterval(() => {
    state.seconds++;
    const left = getMaxDuration() - state.seconds;
    els.recTimer.textContent = formatTime(Math.max(left, 0));
    els.countdownCircle.style.strokeDashoffset = (state.seconds / getMaxDuration()) * CIRCLE_CIRCUMFERENCE;
    els.recTimer.classList.toggle("warning", left <= 10);

    if (state.seconds >= getMaxDuration()) {
      console.log("[Vocal Panel] Durée max atteinte, auto-stop");
      stopRecording();
    }
  }, 1000);

  console.log("[Vocal Panel] Reprise de l'enregistrement");
}

/**
 * Arrête l'enregistrement proprement (déclenche onstop → preview).
 */
function stopRecording() {
  if (!state.recorder || state.recorder.state === "inactive") return;
  state.recorder.stop();
}

/**
 * Annule tout : stop le recorder, coupe le micro, retour à idle.
 */
function cancelRecording() {
  if (state.status === "idle") return;

  // Détacher le onstop pour ne pas aller en preview
  if (state.recorder && state.recorder.state !== "inactive") {
    state.recorder.onstop = null;
    state.recorder.stop();
  }

  // Couper le micro
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }

  clearInterval(state.timerInterval);
  state.timerInterval = null;

  state.chunks = [];
  state.blob = null;
  state.recorder = null;
  state.seconds = 0;
  state.status = "idle";
  showState("idle");

  console.log("[Vocal Panel] Enregistrement annulé");
}

// ══════════════════════════════════════════════════════════════════════════
// PREVIEW AUDIO
// ══════════════════════════════════════════════════════════════════════════

/**
 * Joue ou met en pause la preview audio.
 */
function togglePlay() {
  if (!state.blob) return;

  // Initialiser l'audio si pas encore fait
  if (!state.audio) {
    state.audio = new Audio(URL.createObjectURL(state.blob));

    state.audio.addEventListener("ended", () => {
      state.playing = false;
      els.btnPlay.innerHTML = ICON_PLAY;
      els.waveformProgress.style.width = "0%";
      cancelAnimationFrame(state.animFrame);
    });
  }

  if (state.playing) {
    // Pause
    state.audio.pause();
    state.playing = false;
    els.btnPlay.innerHTML = ICON_PLAY;
    cancelAnimationFrame(state.animFrame);
  } else {
    // Play
    state.audio.play();
    state.playing = true;
    els.btnPlay.innerHTML = ICON_PAUSE;
    updateProgress();
  }
}

/**
 * Met à jour la progression de la waveform pendant la lecture.
 */
function updateProgress() {
  if (state.audio && state.playing) {
    const pct = (state.audio.currentTime / state.audio.duration) * 100;
    els.waveformProgress.style.width = `${pct}%`;
    state.animFrame = requestAnimationFrame(updateProgress);
  }
}

/**
 * Seek (clic sur la waveform) pour changer la position de lecture.
 */
function seekAudio(e) {
  if (!state.audio) return;
  const rect = els.waveformContainer.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  state.audio.currentTime = ratio * state.audio.duration;
  els.waveformProgress.style.width = `${ratio * 100}%`;
}

/**
 * Nettoie l'audio preview (libère la mémoire).
 */
function cleanupAudio() {
  if (state.audio) {
    state.audio.pause();
    URL.revokeObjectURL(state.audio.src);
    state.audio = null;
  }
  state.playing = false;
  cancelAnimationFrame(state.animFrame);
  els.waveformProgress.style.width = "0%";
  els.btnPlay.innerHTML = ICON_PLAY;
}

// ══════════════════════════════════════════════════════════════════════════
// WAVEFORM
// ══════════════════════════════════════════════════════════════════════════

/**
 * Dessine la waveform (forme d'onde) de l'audio sur le canvas.
 * Utilise l'API Web Audio pour décoder le blob et extraire les amplitudes.
 */
async function drawWaveform(blob) {
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    audioCtx.close();

    const rawData = audioBuffer.getChannelData(0);
    const canvas = els.waveformCanvas;
    const ctx = canvas.getContext("2d");

    // Adapter le canvas à la taille réelle (haute résolution)
    const dpr = window.devicePixelRatio || 2;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;
    const barWidth = 2.5;
    const gap = 1.5;
    const barCount = Math.floor(width / (barWidth + gap));
    const samplesPerBar = Math.floor(rawData.length / barCount);
    const centerY = height / 2;

    // 1. Calculer toutes les amplitudes moyennes
    const amplitudes = [];
    for (let i = 0; i < barCount; i++) {
      let sum = 0;
      const start = i * samplesPerBar;
      for (let j = start; j < start + samplesPerBar && j < rawData.length; j++) {
        sum += Math.abs(rawData[j]);
      }
      amplitudes.push(sum / samplesPerBar);
    }

    // 2. Normaliser : la barre la plus haute = 90% du canvas
    const maxAmp = Math.max(...amplitudes, 0.01);

    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < barCount; i++) {
      // Normalisation + amplification non-linéaire (sqrt) pour mieux voir les passages faibles
      const normalized = amplitudes[i] / maxAmp;
      const amplified = Math.sqrt(normalized);
      const barHeight = Math.max(2, amplified * height * 0.85);
      const x = i * (barWidth + gap);

      // Dégradé d'opacité selon l'intensité
      ctx.fillStyle = "#4285f4";
      ctx.globalAlpha = 0.4 + amplified * 0.5;
      ctx.beginPath();
      ctx.roundRect(x, centerY - barHeight / 2, barWidth, barHeight, 1);
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    console.log("[Vocal Panel] Waveform dessinée —", barCount, "barres");
  } catch (err) {
    console.warn("[Vocal Panel] Erreur waveform:", err);
  }
}

// ══════════════════════════════════════════════════════════════════════════
// TITRE ÉDITABLE (preview)
// ══════════════════════════════════════════════════════════════════════════

/**
 * Met à jour l'affichage du titre dans le state preview.
 */
function updatePreviewTitle(title) {
  if (title) {
    els.previewTitleDisplay.textContent = title;
    els.previewTitleDisplay.classList.add("has-title");
  } else {
    els.previewTitleDisplay.textContent = t("addTitle");
    els.previewTitleDisplay.classList.remove("has-title");
  }
  // S'assurer qu'on est en mode affichage (pas édition)
  els.titleEditSection.classList.remove("hidden");
  els.titleEditInput.classList.add("hidden");
}

/**
 * Active le mode édition du titre.
 */
function startEditTitle() {
  const currentTitle = els.inputTitle.value.trim();
  els.titleEditInput.value = currentTitle;
  els.titleEditSection.classList.add("hidden");
  els.titleEditInput.classList.remove("hidden");
  els.titleEditInput.focus();
}

/**
 * Confirme l'édition du titre (blur ou Enter).
 */
function confirmEditTitle() {
  const newTitle = els.titleEditInput.value.trim();
  els.inputTitle.value = newTitle; // synchronise avec le champ caché idle
  updatePreviewTitle(newTitle);
}

// ══════════════════════════════════════════════════════════════════════════
// QUOTA ET ABONNEMENT
// ══════════════════════════════════════════════════════════════════════════

/**
 * Récupère l'utilisation mensuelle et le plan depuis le backend.
 * Met à jour la barre de quota dans l'UI.
 */
async function fetchQuota() {
  const idToken = await getFreshIdToken();
  if (!idToken) return;

  try {
    const res = await fetch(`${API_BASE}/api/quota`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return;

    const quota = await res.json();
    updateQuotaUI(quota);
  } catch (err) {
    console.warn("[Vocal Panel] Erreur fetch quota:", err);
  }
}

/**
 * Met à jour l'UI selon le plan de l'utilisateur.
 * Pro : pas de card upgrade, pas de modal.
 * Free : card upgrade en bas + modal à l'ouverture.
 */
function updateQuotaUI(quota) {
  // Stocker le plan dans state.user pour que getMaxDuration() fonctionne
  if (state.user) state.user.plan = quota.plan;

  if (quota.plan === "pro") {
    // Pro : cacher la card upgrade et la modal
    if (els.upgradeCard) els.upgradeCard.classList.add("hidden");
    if (els.upgradeModal) els.upgradeModal.classList.add("hidden");
  } else {
    // Free : afficher la card upgrade en bas + la modal
    if (els.upgradeCard) els.upgradeCard.classList.remove("hidden");
    if (els.upgradeModal) els.upgradeModal.classList.remove("hidden");
  }
}

/**
 * Ouvre la page Stripe Checkout pour passer au plan Pro.
 */
async function handleUpgrade() {
  const idToken = await getFreshIdToken();
  if (!idToken) {
    showError(t("errorSessionExpired"));
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/billing/checkout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    if (!res.ok) throw new Error("Checkout failed");

    const { checkout_url } = await res.json();
    chrome.tabs.create({ url: checkout_url });
  } catch (err) {
    console.error("[Vocal Panel] Erreur checkout:", err);
    showError(t("errorCheckout"));
  }
}

/**
 * Ouvre le portail Stripe pour gérer l'abonnement (annuler, modifier carte...).
 */
async function handleManageSub() {
  const idToken = await getFreshIdToken();
  if (!idToken) return;

  try {
    const res = await fetch(`${API_BASE}/api/billing/portal`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${idToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    if (!res.ok) throw new Error("Portal failed");

    const { portal_url } = await res.json();
    chrome.tabs.create({ url: portal_url });
  } catch (err) {
    console.error("[Vocal Panel] Erreur portal:", err);
    showError(t("errorPortal"));
  }
}

// ══════════════════════════════════════════════════════════════════════════
// UPLOAD ET INSERTION DANS GMAIL
// ══════════════════════════════════════════════════════════════════════════

/**
 * Upload le blob audio vers le backend, puis envoie le lien HTML
 * au content script pour l'insérer dans le compose Gmail.
 */
async function uploadAndInsert() {
  if (!state.blob) return;

  // Obtenir un token frais pour l'authentification
  const idToken = await getFreshIdToken();
  if (!idToken) {
    showError(t("errorSessionExpired"));
    return;
  }

  // Nettoyer la preview audio
  cleanupAudio();

  state.status = "uploading";
  showState("uploading");

  try {
    const title = els.inputTitle.value.trim();

    // Construire le FormData
    // IMPORTANT : les champs texte doivent être AVANT le fichier,
    // sinon @fastify/multipart ne les voit pas dans data.fields
    const form = new FormData();
    form.append("duration_seconds", String(state.seconds));
    if (title) form.append("title", title);
    if (state.user?.email) form.append("sender_email", state.user.email);
    form.append("file", state.blob, "vocal.webm");

    // Upload vers le backend (avec authentification Firebase)
    const res = await fetch(`${API_BASE}/api/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${idToken}` },
      body: form,
    });

    // Gérer le dépassement de quota
    if (res.status === 403) {
      const err = await res.json();
      if (err.error === "quota_exceeded") {
        showError(err.message);
        state.status = "preview";
        showState("preview");
        return;
      }
    }

    if (!res.ok) throw new Error(`Upload failed: ${res.status}`);

    const { url } = await res.json();
    const fullUrl = `${PLAYER_BASE}${url}`;
    const duration = formatTime(state.seconds);

    // Construire le HTML de la card vocale (email-compatible, styles inline uniquement)
    const senderName = state.user?.displayName || state.user?.email || "";
    const avatarUrl = state.user?.photoURL || "";
    // Ligne titre (affichée seulement si un titre a été saisi)
    const titleRow = title
      ? `<tr><td style="padding:0 16px 8px 16px;font-family:Google Sans,Roboto,Arial,sans-serif;font-size:13px;font-weight:500;color:#3c4043;">${title}</td></tr>`
      : "";
    // Barres waveform statiques (hauteurs variées pour simuler une forme d'onde)
    const barHeights = [8, 14, 20, 12, 24, 16, 22, 10, 18, 26, 14, 20, 8, 16, 24, 12, 22, 18, 10, 14];
    const waveformBars = barHeights
      .map(h => `<span style="display:inline-block;width:3px;height:${h}px;background:#a8c7fa;border-radius:2px;margin:0 1.5px;vertical-align:middle;"></span>`)
      .join("");

    const htmlBlock = `<a href="${fullUrl}" target="_blank" rel="noopener" style="display:inline-block;text-decoration:none;margin:12px 0;" data-vocal="true"><table cellpadding="0" cellspacing="0" border="0" style="width:300px;max-width:100%;background:#ffffff;border:1px solid #e0e0e0;border-radius:16px;overflow:hidden;font-family:Google Sans,Roboto,Arial,sans-serif;"><tr><td style="padding:16px 16px 8px 16px;"><table cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr><td style="width:36px;vertical-align:middle;">${avatarUrl ? `<img src="${avatarUrl}" alt="" width="36" height="36" style="width:36px;height:36px;border-radius:50%;border:2px solid #e0e0e0;display:block;">` : `<div style="width:36px;height:36px;border-radius:50%;background:#e0e0e0;"></div>`}</td><td style="padding-left:10px;vertical-align:middle;font-size:14px;font-weight:600;color:#202124;">${senderName}</td></tr></table></td></tr>${titleRow}<tr><td style="padding:8px 16px 16px 16px;"><table cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr><td style="width:40px;vertical-align:middle;"><table cellpadding="0" cellspacing="0" border="0" width="40" height="40" style="width:40px;height:40px;border-radius:50%;background:#4285f4;"><tr><td align="center" valign="middle" style="text-align:center;vertical-align:middle;"><span style="display:inline-block;width:0;height:0;border-style:solid;border-width:7px 0 7px 12px;border-color:transparent transparent transparent #ffffff;"></span></td></tr></table></td><td style="padding:0 10px;vertical-align:middle;text-align:center;line-height:36px;height:36px;">${waveformBars}</td><td style="width:45px;vertical-align:middle;text-align:right;font-family:'Roboto Mono','SF Mono',monospace;font-size:13px;font-weight:500;color:#5f6368;">${duration}</td></tr></table></td></tr></table></a><br>`;

    // Envoyer au content script via le background
    await chrome.runtime.sendMessage({
      type: "INSERT_VOCAL_LINK",
      html: htmlBlock,
      tabId: state.activeTabId,
      dialogId: state.activeDialogId,
    });

    // Succès !
    state.status = "success";
    showState("success");

    // Reset
    state.blob = null;
    state.chunks = [];
    state.seconds = 0;
    els.inputTitle.value = "";

    // Rafraîchir le quota après l'envoi
    fetchQuota();

    console.log("[Vocal Panel] Vocal envoyé:", fullUrl);
  } catch (err) {
    console.error("[Vocal Panel] Upload échoué:", err);
    showError(t("errorUpload"));

    // Revenir en preview pour réessayer
    state.status = "preview";
    showState("preview");
  }
}

// ══════════════════════════════════════════════════════════════════════════
// COMMUNICATION AVEC LE BACKGROUND / CONTENT SCRIPT
// ══════════════════════════════════════════════════════════════════════════

/**
 * Récupère le contexte actif (quel onglet Gmail, quel dialog compose)
 * pour savoir où insérer le lien vocal.
 */
async function fetchActiveContext() {
  try {
    // Trouver l'onglet Gmail actif
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      state.activeTabId = tab.id;

      // Demander le dialogId au background
      const response = await chrome.runtime.sendMessage({
        type: "GET_ACTIVE_DIALOG",
        tabId: tab.id,
      });

      if (response?.dialogId) {
        state.activeDialogId = response.dialogId;
        console.log("[Vocal Panel] Contexte actif — tab:", tab.id, "dialog:", response.dialogId);
      }
    }
  } catch (err) {
    console.error("[Vocal Panel] Erreur récupération contexte:", err);
  }
}

// ══════════════════════════════════════════════════════════════════════════
// INITIALISATION
// ══════════════════════════════════════════════════════════════════════════

async function init() {
  console.log("[Vocal Panel] init() démarré");

  // ── i18n ──────────────────────────────────────────────
  applyI18n();

  console.log("[Vocal Panel] btnGoogleSignin:", els.btnGoogleSignin);

  // ── Auth ──────────────────────────────────────────────
  els.btnGoogleSignin.addEventListener("click", () => {
    console.log("[Vocal Panel] Clic sur Continuer avec Google");
    signInWithGoogle();
  });
  els.btnSignout.addEventListener("click", handleSignOut);

  // ── Recording ────────────────────────────────────────
  els.btnRecord.addEventListener("click", startRecording);
  els.btnPause.addEventListener("click", pauseRecording);
  els.btnStop.addEventListener("click", stopRecording);
  els.btnCancel.addEventListener("click", cancelRecording);

  // ── Paused ───────────────────────────────────────────
  els.btnResume.addEventListener("click", resumeRecording);
  els.btnStopPaused.addEventListener("click", stopRecording);
  els.btnCancelPaused.addEventListener("click", cancelRecording);

  // ── Preview ──────────────────────────────────────────
  els.btnPlay.addEventListener("click", togglePlay);
  els.waveformContainer.addEventListener("click", seekAudio);

  els.btnRedo.addEventListener("click", () => {
    cleanupAudio();
    cancelRecording();
    startRecording();
  });

  els.btnValidate.addEventListener("click", uploadAndInsert);

  // ── Titre éditable (preview) ────────────────────────
  els.btnEditTitle.addEventListener("click", startEditTitle);
  els.previewTitleDisplay.addEventListener("click", startEditTitle);
  els.titleEditInput.addEventListener("blur", confirmEditTitle);
  els.titleEditInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      els.titleEditInput.blur();
    }
  });

  // ── Success ──────────────────────────────────────────
  els.btnNew.addEventListener("click", () => {
    state.status = "idle";
    showState("idle");
  });

  // ── Card upgrade (en bas) + gestion abonnement ──────
  if (els.btnUpgradeCard) els.btnUpgradeCard.addEventListener("click", handleUpgrade);

  // ── Modal upgrade Pro ─────────────────────────────
  if (els.btnCloseModal) {
    els.btnCloseModal.addEventListener("click", () => {
      els.upgradeModal.classList.add("hidden");
    });
  }
  if (els.btnModalCta) {
    els.btnModalCta.addEventListener("click", handleUpgrade);
  }

  // ── Erreur ───────────────────────────────────────────
  els.btnDismissError.addEventListener("click", () => {
    els.errorBanner.classList.add("hidden");
  });

  // ── Restaurer la session + contexte Gmail + quota ───
  // await restoreSession() pour que state.user soit défini avant fetchQuota()
  await restoreSession();
  fetchActiveContext();
  fetchQuota();

  // ── Lister les micros disponibles ──────────────────
  populateMicList();

  console.log("[Vocal Panel] Initialisé");
}

init();
