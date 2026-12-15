# AGOA DTG — application Windows (version de test 0.1.8)

Agence Rémi Thollet Architecte. Application de bureau qui reprend l'interface de l'atelier DTG
publiée sur claude.ai, en local sur chaque poste.

## Installation
1. Lancer `AGOA-DTG-Setup-0.1.8.exe` (installation pour l'utilisateur courant, sans droits administrateur).
   Windows SmartScreen peut afficher « éditeur inconnu » : l'application n'est pas encore signée
   (« Informations complémentaires » › « Exécuter quand même »).
2. Au premier lancement, la fenêtre **Paramètres** s'ouvre :
   - **Dossier Dropbox** : le dossier racine synchronisé qui contient « Agence T&K »
     (par défaut `C:\Users\<nom>\T&K Dropbox`) ;
   - **Clé API Anthropic** (rédaction IA, baguette magique, étude thermique) et modèle ;
   - **Clé API Ragic** (import de la fiche immeuble). Serveur `eu2.ragic.com`, espace `agoa`. La recherche du « Nouveau DTG » interroge la feuille OPERATIONS (`/operations/10` : « Code travaux », « Immeuble »).
   Les clés sont chiffrées par Windows (stockage protégé de l'utilisateur).

## Fichiers .dtg
- Un double-clic sur un fichier `.dtg` ouvre l'application sur le dossier (association créée par l'installateur).
- **Fichier › Enregistrer le dossier (Ctrl+S)** ou le bouton « Enregistrer .dtg » : la première fois, l'application
  propose le dossier `02 - ETUDE` de l'opération dans la Dropbox ; ensuite elle réenregistre au même endroit.
  Chaque enregistrement est aussi copié dans l'historique (voir « Verrou, fermeture et sauvegardes »).
- Format : archive ZIP contenant
  - `dossier.json` : `{ format: "agoa-dtg", version: 1, savedAt, app, ref, dossier, chapitres[], images{}, corbeille[] }`
  - `images/` : photo de l'immeuble, plans et localisations des bâtiments (JPEG)
  - `miniature.jpg`, `LISEZMOI.txt`
- Les photos de visite ne sont pas copiées : elles sont relues dans `RV1` de la Dropbox locale (chemins relatifs).
- Le même format est lu et écrit par l'atelier en ligne (claude.ai) : on peut passer de l'un à l'autre.

## Ce que fait la version de bureau
- Dropbox : lecture directe du dossier synchronisé (pas de limite de 5 Mo, photos de RV1 affichées sans rechargement).
- PDF du BET et documents : lecture locale (pdf-parse, mammoth).
- IA : API Anthropic (`/v1/messages`) avec la clé saisie.
- Ragic : API REST (`https://<serveur>/<espace><feuille>?api&v=3`).
- Stockage de travail : `%APPDATA%\Atelier DTG\atelier-store.json` (menu Aide › Dossier des données).

## Limites connues de cette version de test
- Google Agenda n'est pas relié : saisir la date de visite.
- Le texte de l'IA s'affiche d'un bloc (pas en continu).
- Polices Montserrat chargées depuis Google Fonts (sinon police de remplacement).
- Application non signée numériquement.

## Construire l'installateur
Prérequis : Node.js 20+. Sous Windows : `npm install` puis `npm run dist` → `dist\Atelier-DTG-Setup-<version>.exe`.
Mettre à jour l'interface : `python scripts/prepare.py chemin\vers\dtg-redaction.html` (copie la page et remplace
les bibliothèques en ligne par les copies de `renderer/vendor`).
Lancer en développement : `npm start`.

## Démarrage, mise à jour et installation (0.1.5)
- Écran de démarrage AGOA DTG ; pendant ce temps l'application cherche une mise à jour dans les Releases GitHub
  `agence-rt/agoa-dtg`. Si une version plus récente existe, elle est téléchargée (progression affichée),
  installée silencieusement, puis l'application redémarre. Sans réseau, elle démarre normalement après quelques secondes.
- L'installateur propose le choix du dossier d'installation, puis une case « Créer un raccourci sur le Bureau ».
- Publier une version : monter `version` dans `app/package.json`, pousser, puis lancer la procédure « Installateur Windows »
  (onglet Actions) : elle crée la Release `v<version>` avec l'installateur et `latest.yml` (nécessaire à la mise à jour automatique).

## Identification (0.1.59, interface mise à jour en 0.1.60)
Plus de fenêtre « Se connecter avec Google » au démarrage. L'application lit le compte Google connecté dans **AGOA Launcher › CONNEXIONS**
et vérifie qu'il est autorisé (liste d'empreintes SHA-256 dans `package.json` › `agoa.google.allowed`, comme les autres applications AGOA).
Sans compte autorisé dans le launcher, un message s'affiche et l'application se ferme. Google Agenda (lecture seule) reste utilisable
si la connexion du launcher inclut l'autorisation Agenda.

## Écran d'accueil (0.1.7)
Sans dossier ouvert : **Créer un DTG** (saisie de la référence), **Ouvrir un DTG** (fichier `.dtg`) et **DTG récents**.

## Connexions partagées (0.1.52)
Au démarrage, l'application reprend les connexions saisies dans **AGOA Launcher > CONNEXIONS** : clé Ragic, clé Claude et compte Google
(à condition que la connexion Google du launcher inclue l'autorisation Google Agenda). Ces valeurs ne sont pas recopiées dans les paramètres du poste ;
sans launcher, les écrans de saisie habituels restent utilisables.

## Verrou, fermeture et sauvegardes (0.1.72)
- **Verrou** : à l'ouverture d'un `.dtg`, l'application crée `REF.dtg.lock` à côté du fichier (synchronisé par la Dropbox) avec le nom
  de l'utilisateur et du poste, mis à jour chaque minute. Un autre poste qui ouvre le même DTG reçoit le message « déjà ouvert par … ».
  Sans signe de vie depuis 15 min (application fermée brutalement), l'ouverture peut être forcée. Le verrou est retiré à la fermeture.
- **Enregistrement à la fermeture** : en changeant de dossier ou en fermant l'application, le `.dtg` est enregistré automatiquement
  (pop-up vert de confirmation). À l'ouverture, si seul le fichier `.dtg` a changé, c'est lui qui est repris.
- **Conflit entre deux postes** (0.1.84) : si le fichier et la copie de travail du poste ont changé chacun de leur côté, ou si le fichier a été
  modifié ailleurs pendant la rédaction, rien n'est remplacé. La version du poste est enregistrée dans un nouveau fichier `REF_2.dtg`
  (puis `REF_3`…) à côté du fichier d'origine, et un message l'indique.
- **Copies de sécurité** (0.1.84) : l'état de la copie de travail au début de chaque journée est gardé 10 jours dans
  `%APPDATA%\Atelier DTG\Copies de sécurité`.
- **Historique** : les 5 derniers enregistrements sont conservés dans `Sauvegardes DTG\REF\` à côté du `.dtg` (fichiers `.dtgsav`,
  une sauvegarde n'est ajoutée que si le contenu a changé). Ils sont listés dans l'onglet **Options**.
- **Ouvrir une sauvegarde** ne remplace pas le fichier actuel. À l'enregistrement (manuel ou à la fermeture), l'application demande
  « Enregistrer et remplacer le fichier actuel » ou « Annuler et quitter sans enregistrer » (retour à l'état d'avant l'ouverture de la sauvegarde).
