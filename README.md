# Navette

Navette fait tourner vos boutiques Vinted : republication, messages aux favoris, négociation, bordereaux, chiffres.
Extension Chrome (Manifest V3), avec un serveur optionnel pour faire tourner les comptes 24 h/24.

## Identité

- **Le nom** : la navette du métier à tisser, qui va et vient sans relâche. C'est ce que fait l'extension pour vos boutiques.
- **Principe** : un outil de travail sobre. Interface neutre et monochrome ; la couleur est réservée au fil de chaque
  boutique (un échantillon à côté de son nom, la série « bénéfice » des graphiques) et au logo.
- **Couleurs** : garance `#B5401F` (logo), texte `#1C1C1A`, fond `#F4F4F1`, feuille `#FFFFFF`.
  Fils des boutiques : garance, indigo, safran, vert-de-gris, prune, pastel, olive.
- **Typographie** : Atkinson Hyperlegible Next (licence SIL OFL), embarquée dans `static/fonts/`. Chaque caractère se
  distingue (0 et O, 1 et l), utile pour les prix et les identifiants.
- **Icônes** : Lucide (licence ISC), intégrées au build. Logo : `static/logo.svg` ; icônes d'extension : `static/icons/`.

## Installation

```bash
npm install
npm run build
```

Puis dans Chrome : `chrome://extensions` → activer le **mode développeur** → **Charger l'extension non empaquetée** → choisir le dossier `dist/`.

Ouvrez le tableau de bord (icône de l'extension, puis « Ouvrir ») et cliquez sur « Ajouter mon premier compte ».

## Plusieurs comptes

Chaque compte ajouté devient une étiquette sur le portant en haut du tableau de bord. Pour en ajouter un : « Ajouter un compte »,
puis connexion à ce compte dans l'onglet Vinted qui s'ouvre. **N'utilisez pas « Se déconnecter » sur Vinted** : cela ferme aussi la
session gardée par l'extension. Si une session expire, l'étiquette passe en « Session expirée » ; « Reconnecter » relance la connexion.

Fonctionnement (`src/lib/session.js`) : l'extension copie les cookies Vinted de chaque compte. Ses requêtes partent du service
worker sans les cookies du navigateur, avec un marqueur `__vx=<id>_` dans l'URL ; une règle `declarativeNetRequest` propre au
compte y injecte ses cookies. Les cookies renouvelés par Vinted sont relus via `webRequest`. Vos onglets ne sont jamais touchés.

## Serveur cloud (comptes 24 h/24, un proxy par compte)

Le dossier `server/` contient un serveur qui fait tourner les comptes qu'on lui confie, ordinateur éteint.
Il exécute exactement le même code que l'extension (`src/core/`, `src/features/`). Chaque compte peut
avoir son propre proxy : toutes ses requêtes vers Vinted sortent alors par celui-ci.

**Installation sur un VPS (Docker)** :

1. Faites pointer un nom de domaine vers le serveur.
2. Copiez `server/.env.example` en `server/.env`, indiquez le domaine et un jeton (`openssl rand -hex 32`).
3. Depuis la racine du projet : `docker compose -f server/docker-compose.yml up -d --build`.
   Caddy obtient le certificat HTTPS automatiquement.

**Sans Docker** : `npm run build:server`, puis `CLOUD_TOKEN=… DATA_DIR=./data node server/dist/server.mjs`
(port 8787, à placer derrière un proxy HTTPS).

**Sur Plesk (extension Node.js)** :

1. `npm run build:server`, puis envoyez `server/dist/server.mjs` et `server/dist/app.cjs` dans un dossier `navette/`
   à la racine de l'abonnement (pas dans `httpdocs`), avec un sous-dossier vide `navette/public/`.
2. Créez un sous-domaine (ex. `navette.mondomaine.fr`) dont la racine de documents est `navette/public`,
   et activez un certificat Let's Encrypt.
3. Node.js du sous-domaine : version 22.13 ou plus (base SQLite intégrée ; avec une version plus ancienne,
   le serveur garde un simple fichier JSON), racine de l'application `navette`, fichier de démarrage `app.cjs`,
   variables `CLOUD_TOKEN` (24 caractères minimum) et `DATA_DIR` (chemin absolu de `navette/data`). Activez Node.js.
4. Apache et nginx, directives nginx supplémentaires : `passenger_min_instances 1;` pour que Passenger n'arrête pas
   le serveur quand personne ne l'appelle, et une tâche planifiée « Récupérer une URL » toutes les 5 minutes sur
   `https://navette.mondomaine.fr/health` pour le relancer après un redémarrage.
5. Vérifiez que `https://navette.mondomaine.fr/health` répond `{"ok":true,…}`.

**Déploiement automatique** : chaque envoi sur la branche `main` du dépôt GitHub lance `.github/workflows/deploy.yml`.
GitHub vérifie et compile le code, dépose `server.mjs` et `app.cjs` sur Plesk par SSH, redémarre l'application
(`tmp/restart.txt`) puis vérifie que `/health` renvoie le commit déployé (`build`). Secrets du dépôt : `DEPLOY_HOST`,
`DEPLOY_USER` (utilisateur de l'abonnement, shell `/bin/bash`), `DEPLOY_PATH`, `DEPLOY_SSH_KEY` (clé privée dédiée,
dont la clé publique est dans `~/.ssh/authorized_keys` de l'abonnement) et `DEPLOY_KNOWN_HOSTS` ; variable `NAVETTE_URL`.
L'extension compilée est jointe à chaque exécution (`navette-extension.zip`), à recharger à la main.

**Dans l'extension** : Réglages, Serveur cloud, adresse et jeton, puis « Connecter le serveur ».
Ensuite, pour chaque compte : « Envoyer dans le cloud », avec son proxy au format `http://utilisateur:motdepasse@hôte:port`.
« Vérifier l'IP » montre l'adresse que Vinted voit. « Ramener sur cet ordinateur » rapatrie le compte et ses données.

**Version web** : le serveur sert aussi le tableau de bord sur `https://navette.mondomaine.fr/app/`, utilisable depuis
n'importe quel navigateur, téléphone compris. Connexion avec le jeton `CLOUD_TOKEN` (gardé dans le navigateur, bouton
« Déconnexion » en haut). On y voit et règle les comptes qui tournent sur le serveur, on crée des annonces (l'IA tourne
sur le serveur) et on télécharge les bordereaux. Ajouter ou reconnecter un compte Vinted, l'envoyer dans le cloud ou le
ramener restent dans l'extension : elle seule peut lire la session Vinted du navigateur. Les réglages sont ceux du serveur,
partagés entre la version web et l'extension.

**Données** : `DATA_DIR/navette.db` (SQLite). Au premier démarrage, un ancien `store.json` y est importé puis renommé
`store.json.importe-…`. Plusieurs copies du serveur (redémarrage sous Plesk) partagent la même base, et un verrou
(`scheduler.lock`) garantit qu'une seule exécute les automatisations.

**Dépôt de photos depuis le téléphone** : le serveur sert la page `/depot`. Dans « Créer des annonces », l'extension
affiche un QR code qui ouvre cette page avec une clé de dépôt (dérivée du jeton, elle ne permet que d'envoyer des photos).
Sur le téléphone, on photographie article par article (SKU facultatif) ou en vrac, puis on envoie ; le dépôt apparaît
dans l'extension, qui l'importe en gardant les articles. Les dépôts non importés sont effacés après 30 jours.

**À savoir** :
- Un compte envoyé dans le cloud est déconnecté du navigateur : deux copies actives de la même session finissent
  par se déconnecter l'une l'autre. Pour l'utiliser à la main, ramenez-le sur l'ordinateur.
- Le proxy donne à chaque compte une IP distincte et stable. Il ne rend pas l'automatisation invisible : ce qui
  expose surtout un compte, c'est le volume et la régularité des actions. Gardez des plafonds raisonnables.
- Les requêtes du serveur ne viennent pas d'un navigateur. Si Vinted les bloque (403 répétés dans le journal),
  le compte doit revenir sur l'ordinateur.
- Le serveur stocke les sessions Vinted et la clé API : protégez le jeton, et n'exposez le serveur qu'en HTTPS.

Pendant le développement, `npm run watch` recompile à chaque modification (recharger l'extension dans `chrome://extensions`).
`npm run lint` vérifie le code (variables non définies, code mort).

En cas de problème, la page **Diagnostic** liste les erreurs techniques, avec un bouton pour les copier.

## Fonctionnalités

| Bleam | Ici | Où |
|---|---|---|
| Republication automatique | ✅ recrée l'annonce puis supprime l'ancienne | `features/repost.js` |
| Messages aux favoris (+ prénom, conditions, offre) | ✅ | `features/favourites.js` |
| Tests de messages A/B + statistiques | ✅ envois / réponses / ventes par variante | `features/favourites.js` |
| Assistant IA de négociation (paliers) | ✅ via l'API Claude, plancher garanti par le code | `features/inbox.js`, `lib/ai.js` |
| Réponses automatiques | ✅ règles par mots-clés (+ IA) | `features/inbox.js` |
| Messages post-vente (remerciement, expédition, évaluation) | ✅ | `features/sales.js` |
| Publications programmées | ✅ | `features/scheduled.js` |
| Baisse de prix automatique | ✅ | `features/pricing.js` |
| Modification des prix en lot | ✅ | `features/pricing.js` |
| Templates d'annonces | ✅ pré-remplissage sur la page « Vendre » | `ui/form-filler.js` |
| Sauvegarde d'annonces | ✅ + export/import JSON + remise en ligne | `features/backup.js` |
| Stock auto | ✅ remise en ligne après vente tant qu'il reste du stock | `features/sales.js` |
| Messagerie centralisée | ✅ | `ui/views.js` |
| Bordereaux groupés, imprimante thermique | ✅ PDF fusionné A4 ou 10×15 | `ui/views.js` |
| Commande automatique des bordereaux | ✅ | `features/sales.js` |
| Aide à l'emballage | ✅ liste de préparation imprimable | `ui/views.js` |
| CA, bénéfices, statistiques, achats/ventes | ✅ + export CSV | `ui/views.js` |
| Facture | ✅ facture imprimable numérotée (pas Factur-X) | `ui/views.js` |
| Multi-comptes | ✅ comptes illimités qui tournent en parallèle, sessions gardées par l'extension | `lib/session.js` |
| Bleam Cloud (24 h/24, proxy par compte) | ✅ serveur à héberger soi-même | `server/` |
| Application mobile, abonnements | ❌ hors périmètre | — |

## Architecture

- `src/background.js` — service worker : coffre de comptes, planification des comptes locaux, transmission au cloud.
- `src/core/` — opérations et planification d'un compte, partagées par l'extension et le serveur.
- `src/lib/tab-bridge.js` — le compte connecté dans le navigateur passe par un onglet Vinted, avec la session du navigateur.
- `server/` — serveur cloud (Node, sans dépendance au navigateur).
- `src/lib/session.js` + `src/vinted/api.js` — coffre de sessions et client de l'API interne de Vinted, un client par compte.
- `src/content.js` — sur vinted.fr, uniquement le bouton de pré-remplissage des templates.
- `src/ui/` — tableau de bord (`dashboard.html`) et popup.

## À savoir

- **L'API de Vinted n'est pas publique.** Toutes les routes sont regroupées dans `ROUTES` (`src/vinted/api.js`). Certaines ont été écrites sans pouvoir être testées sur un vrai compte (notamment les favoris dans les notifications, les offres, les bordereaux) : utilisez l'onglet **Diagnostic** et l'onglet Réseau des DevTools sur vinted.fr pour vérifier et corriger.
- **Conditions d'utilisation** : Vinted interdit l'automatisation. Un usage intensif peut entraîner une limitation ou une suspension du compte. Gardez des plafonds raisonnables (pauses aléatoires, maximum par jour).
- L'IA de négociation utilise votre propre clé API Anthropic (Réglages), stockée uniquement dans le navigateur.
