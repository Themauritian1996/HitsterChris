# Malin : source

`../index.html` est généré. Ne pas le modifier à la main.

- `plus.js`, `plus.css` : grand écran bilingue, pointage de la soirée, IA Gemini (code écrit à la main, commenté)
- `app.js` : moteur, réseau, 57 jeux et interface. Remis en forme à partir de la version compilée du 24 décembre 2026 : les noms de variables sont courts. Les sources d'origine sont dans Claude Duet (canal devils-plan-game).
- `style.css`, `head.html` : styles et en-tête

Construire : `npm i esbuild` puis `node build.mjs`.

Attention : une version refaite depuis Claude Duet écraserait les ajouts, sauf si `plus.js` et les raccords d'`app.js` y sont repris.
