// Thème clair ou sombre, choisi avec le bouton de la barre de menu et mémorisé sur cet appareil.
// Chargé avant la page (sans « defer ») pour éviter un éclair de la mauvaise couleur ; la toute première fois,
// on part du réglage de l'ordinateur.
(function () {
  let t = null;
  try { t = localStorage.getItem('hostrae-theme'); } catch (e) { /* stockage indisponible */ }
  if (t !== 'clair' && t !== 'sombre') t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'sombre' : 'clair';
  document.documentElement.dataset.theme = t;
})();
