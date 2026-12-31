# Malin : source

`../index.html` est généré. Ne pas le modifier à la main.

- `plus.js`, `plus.css` : grand écran bilingue, pointage de la soirée, IA Gemini (code écrit à la main, commenté)
- `app.js` : moteur, réseau, 57 jeux et interface. Remis en forme à partir de la version compilée du 24 décembre 2026 : les noms de variables sont courts. Les sources d'origine sont dans Claude Duet (canal devils-plan-game).
- `style.css`, `head.html` : styles et en-tête

Construire : `npm i esbuild` puis `node build.mjs`.

Attention : une version refaite depuis Claude Duet écraserait les ajouts, sauf si `plus.js` et les raccords d'`app.js` y sont repris.

## Version Observatoire

Ouvrir le fichier autonome `malin/index.html` dans un navigateur récent pour le jeu local. Pour les salles en ligne, servir la même version en HTTPS à tous les joueurs. Terminer toute partie en cours avant de changer de version.

Pour reconstruire depuis `malin/src`, exécuter `npm ci` puis `node build.mjs`. Le script intègre la scène WebP et les fonctions de `observatoire.js` dans la page. Les parties échangent seulement les positions et les états des détails.

Pour les essais, ouvrir une copie locale sans partie en cours et exécuter le contenu de `verify.js` dans la console du navigateur. Les 57 suites et les simulations de robots peuvent prendre plusieurs minutes. Le test ne couvre pas le transport réseau entre deux appareils.

Dans le catalogue, chercher « différences », choisir « Avant, après », puis « Jouer en solo ». Le classique commence par une observation de mémoire. « Nuit à l’observatoire » affiche les deux scènes en même temps. Les croix reçues par l’hôte avant la fin du temps sont comptées même sans validation.
