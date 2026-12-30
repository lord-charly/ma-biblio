# Ma Biblio

Application web (PWA) gratuite pour iPhone : livres, BD, mangas, films et séries TV.
En ligne : https://lord-charly.github.io/ma-biblio/ (GitHub Pages, branche `main`).

## Travailler avec le propriétaire

- Répondre en français, avec « vous », sans jargon.
- Tout ce qui arrive sur `main` est aussitôt en ligne : demander un accord explicite avant chaque publication.
- Demander aussi avant de supprimer des données ou de changer un réglage (Firebase, GitHub).
- Ce dépôt est public : jamais d'e-mail, d'identifiant de compte, de mot de passe ni de clé privée dedans.
- Les secrets sont collés par le propriétaire lui-même dans GitHub.

## Technique

- JavaScript sans framework ni étape de compilation. Pas de dépendance à installer pour l'app.
- À chaque version, augmenter **ensemble** `VERSION` dans `app.js` (ex. `'16'`) et dans `sw.js` (ex. `'app-v16'`), sinon les iPhone gardent l'ancienne version.
- Tout nouveau fichier de l'app doit être ajouté à la liste `FILES` de `sw.js`.
- Test local : servir le dossier (ex. `python3 -m http.server`). La clé Firebase est limitée au site en ligne : connexion et synchronisation ne marchent pas en local.

| Fichier | Rôle |
| --- | --- |
| `app.js` | Écrans, onglets, gestes, fiches, notifications côté iPhone |
| `store.js` | Stockage local (IndexedDB `ma-biblio`) |
| `cloud.js`, `sync.js` | Compte Firebase et synchronisation |
| `lookup.js`, `translate.js` | Recherche de livres, traduction des titres japonais |
| `scanner.js` | Scan des codes-barres |
| `media.js` | Films : Wikipédia FR, affiches de Wikipédia en anglais (iTunes en secours), dates de sortie Wikidata |
| `tv.js` | Séries et épisodes : TVmaze |
| `catalog.js` | Catalogues de collections : Funko Wiki et The Monsters Wiki (Labubu), par l'API de Fandom ; Monchhichi par l'API WordPress du site officiel monchhichi.eu ; `brands.js` : LEGO (`lego.json`, tiré des fichiers sets.csv et themes.csv de Rebrickable, à refaire de temps en temps), ReAction (products.json de super7.com), Kenner et Mattel (pages fixes de plusieurs wikis de Fandom) | Dans une collection de catalogue, on ajoute un objet en le cherchant dans la collection ; l'ajout à la main (photo) n'existe que pour les collections sans catalogue.
| `sw.js` | Hors ligne et réception des notifications |
| `firestore.rules` | Copie des règles Firestore |
| `robot/notify.mjs` | Robot des notifications |

Livres, films et séries sont dans le même stockage ; films, séries et objets ont `type: 'film'`, `'tv'` ou `'objet'`. Les rubriques sans `scope` sont celles des livres.

## Firebase

- Projet `ma-biblio-420ec`, offre gratuite Spark, connexion par e-mail et mot de passe.
- `users/{uid}/items/…` : bibliothèque. `users/{uid}/push/…` : appareils abonnés. `robot/{uid}` : notifications déjà envoyées.
- Modifier `firestore.rules` ici ne suffit pas : il faut aussi publier les règles dans la console Firebase.
- La clé d'API visible dans le code est normale (clé web, limitée au site). Ne pas la révoquer.

## Notifications

- `.github/workflows/notifications.yml` lance le robot chaque jour à 7 h UTC.
- Il prévient d'un nouvel épisode d'une série commencée, et d'un film « À voir » le jour de sa sortie au cinéma en France (à défaut : États-Unis, puis date la plus ancienne).
- Secrets GitHub : `FIREBASE_SERVICE_ACCOUNT` et `VAPID_PRIVATE_KEY`. La clé publique VAPID dans `app.js` va avec : en changer oblige à réactiver les notifications sur chaque appareil.
- Test : Actions > Notifications > Run workflow, en cochant « Envoyer aussi une notification de test ».
- GitHub met le robot en pause après 60 jours sans activité dans le dépôt.

## Choix déjà faits

- Onglets : Livres, Collections, scan, Films, Séries TV. Compte en haut à gauche. Pas d'onglet Prêts.
- Livres : une ligne par série (progression, tomes manquants, page de la série listant chaque tome : lu, pas encore lu, pas acheté ; nombre de tomes parus facultatif, champ `seriesTotal` copié sur chaque tome) et une ligne par livre seul. Une recherche affiche les livres un par un.
- Collections : objets (figurines, vinyles…) avec photo, rangés dans des rubriques créées par l'utilisateur, « Ma collection » / « Je le veux ». Ce sont des éléments `type: 'objet'` ; leur rubrique a `scope: 'objet'`. « Ajouter une collection » cherche dans les catalogues ; la rubrique garde alors `catalog` (source, pages, série) et chaque objet ajouté garde `ref`, ce qui permet de lister « Je ne l'ai pas ». Pas de base gratuite trouvée pour les autres personnages POP MART.
- Rubriques : chaque onglet a les siennes (livres sans `scope`, `'film'`, `'tv'`, `'objet'`), avec un bouton « + Rubrique » en haut ; toucher la pastille choisie la modifie. Toutes sont aussi gérées dans Compte.
- Tomes pas achetés : titre par Wikidata, couverture par la BnF, un tome à la fois (la BnF bloque les demandes trop rapprochées).
- Partout : glisser à droite revient à la page précédente (ferme la fiche, quitte la série, la collection ou le compte, sinon revient à l'onglet précédent) ; un formulaire modifié ne se ferme pas ainsi. Glisser une ligne à gauche marque lu ou non lu. On supprime depuis la fiche. Pas de pastille ni de coche dans la liste.
- Films et séries : suivi inspiré de l'app Bingers, épisode par épisode.
- Titres japonais affichés « traduction française (original) ».
- La caméra reste en veille entre deux scans pour limiter les demandes d'autorisation.
- Uniquement des services gratuits et sans clé pour les recherches.
