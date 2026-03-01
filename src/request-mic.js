// Demande la permission micro dans un onglet complet (où la popup Chrome est autorisée).
// Une fois accordée, la permission est partagée avec le side panel de l'extension.
(async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // Permission accordée — on coupe le micro immédiatement
    stream.getTracks().forEach((t) => t.stop());
  } catch (err) {
    console.error("[Vocal] Permission micro refusée:", err);
  }
  // Fermer l'onglet après un court délai
  setTimeout(() => window.close(), 600);
})();
