# 🎄 L'Estim'Noël — Quiz d'estimation Secret Santa

Jeu multijoueur sur cellulaire : le plus proche de la bonne réponse gagne son tour pour l'échange de cadeaux.

- 97 questions sur Noël et l’hiver (films, chansons, Père Noël, records, neige, froid, Québec en hiver), vérifiées en ligne
- Pointage cumulatif : à chaque manche, les joueurs en lice gagnent N…1 points selon leur précision ; le meneur au cumul gagne le tour de cadeau suivant et passe hors-concours
- Aucun compte, aucune base de données : synchronisation temps réel via un relais MQTT public (HiveMQ, repli EMQX / Mosquitto)
- L'appareil qui crée la salle est l'hôte : il doit rester ouvert pendant la partie
- Reprise automatique après rafraîchissement (hôte et joueurs)

Fichiers : `index.html` (interface), `app.js` (logique), `questions.js` (banque de questions), `app.css` (Tailwind compilé), `vendor/` (mqtt.js, qrcode.js).
