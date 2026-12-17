# Signer les pétitions contre la maltraitance animale

Extension Chrome non officielle : signe les pétitions en cours de L214 avec vos propres coordonnées, une seule fois chacune.

- La liste vient de https://www.l214.com/agir/petitions-protection-animale/
- Chaque signature est envoyée au formulaire de la pétition (`petition.l214.com/api/petitions/<id>/signatures`), comme si vous le remplissiez à la main.
- Une seule personne par navigateur. Les coordonnées restent dans `chrome.storage.local`.
- Option « Signer chaque jour les nouvelles pétitions » : une fois par jour, signe celles apparues depuis la dernière ouverture, sauf celles décochées.
- La case newsletter n'est cochée que si vous l'avez demandé.

## Installer (développement)

1. `chrome://extensions` → activer « Mode développeur »
2. « Charger l'extension non empaquetée » → choisir ce dossier

## Tester sans rien envoyer

```
npm run dry-run          # lit chaque formulaire et affiche ce qui serait envoyé
node test/harness.mjs    # popup sur http://127.0.0.1:8214/popup.html, envoi intercepté
```
