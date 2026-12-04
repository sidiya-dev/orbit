# Traversée sous la Manche

Défi Getlink-Eurotunnel « Mission sous la Manche », Nuit de l'Info 2026.

Site en ligne : https://orbit.51-170-128-214.sslip.io/traversee/

![La page avant la traversée](docs/01-accueil.webp)

## Sommaire

1. [Ce qu'on a fait](#ce-quon-a-fait)
2. [Pour tester en 4 minutes](#pour-tester-en-4-minutes)
3. [Visite guidée en images](#visite-guidée-en-images)
4. [Par rapport à la grille du défi](#par-rapport-à-la-grille-du-défi)
5. [Technique](#technique)
6. [Lancer le projet](#lancer-le-projet)

## Ce qu'on a fait

Notre projet principal, [ORBIT](https://orbit.51-170-128-214.sslip.io), veille sur Stéphane Lévin, 121 jours seul dans le désert du Namib. Sa famille, elle, suit son briefing depuis la France, et parfois depuis le Shuttle : 35 minutes sous la Manche, avec une connexion qui faiblit puis coupe.

Cette page est le mode « Traversée sous la Manche » d'ORBIT. Elle affiche le briefing de Stéphane (le verdict GO, ATTENDRE ou NO-GO, et les vérifications qui le justifient), le garde sur le téléphone, et reste utilisable quand le réseau disparaît. La traversée de démonstration dure 4 minutes et joue les cinq événements du défi, plus l'embarquement et la sortie du tunnel.

On y arrive depuis l'écran d'accueil du téléphone d'ORBIT, depuis l'onglet Moi, ou depuis les outils de démo de la base.

## Pour tester en 4 minutes

1. Ouvrez le lien ci-dessus : le briefing du jour s'affiche, lu en direct dans ORBIT.
2. Cliquez sur **Lancer la traversée**. Le signal devient faible, puis coupe dans le tunnel.
3. Laissez défiler, ou avancez avec **Événement suivant** : remous, tunnel, contrôle britannique, pause en famille, retour en France, sortie.
4. Pendant la coupure, notez un mot dans le **carnet de bord**, ouvrez le **quiz** ou jouez à **Saute, Shuttle !**.
5. Après le dernier événement, **Arrivée** termine la traversée et la page se resynchronise.

Vous pouvez aussi couper le wifi du téléphone : la page s'ouvre quand même, avec la dernière copie du briefing.

## Visite guidée en images

### Avant le départ

![La page avant la traversée](docs/01-accueil.webp)

La page dit en une phrase ce qu'elle fait, puis montre le briefing de Stéphane : le verdict, le jour de mission, le pic de chaleur, l'eau en réserve, le sac, et chaque vérification avec son détail. En haut à droite, l'état de la liaison (« En ligne », « Signal faible », « Hors ligne ») et, sous le briefing, l'heure de la dernière copie.

### L'embarquement et les remous

![Les remous](docs/02-remous.webp)

Le Shuttle part de Coquelles. Le schéma montre le train dans le tunnel, sous la mer, avec les étapes numérotées. Dès l'embarquement le signal est faible : les requêtes sont lentes et souvent perdues, la page réessaie toutes les 6 secondes et dit combien d'essais ont réussi. Aux remous, l'écran tremble légèrement.

### Le tunnel et le contrôle britannique

![Le contrôle britannique](docs/03-anglais.webp)

Dans le tunnel, la page passe en mode sombre et la liaison est vraiment coupée : plus aucune requête ne part. Au contrôle britannique, toute la page passe en anglais, y compris le verdict et le détail des vérifications (« peak 37.2 °C, wind up to 33.8 km/h over 4 days »), avec les nombres à l'anglaise.

### La pause en famille

![La pause en famille](docs/04-famille.webp)

Un bouton « Le quiz est prêt : jouer » apparaît. Le quiz ne s'ouvre jamais tout seul, pour ne pas couper la personne qui lit.

![Le quiz bilingue](docs/05-quiz.webp)

Seize questions bilingues sur le tunnel, l'anglais et la mission de Stéphane ; chaque partie en tire huit au hasard, pour qu'une famille ne retombe pas sur les mêmes au prochain voyage. Sans réseau. Le quiz se ferme de lui-même au retour côté français.

### Saute, Shuttle !

![Le jeu Saute, Shuttle !](docs/06-saute.webp)

Un jeu à un bouton pour les enfants : le Shuttle roule dans le tunnel, on touche l'écran (ou Espace) pour sauter les valises, les cônes et les seaux de sable. La vitesse monte doucement, le record de la famille est gardé sur le téléphone. Dessiné en canvas, sans image ni réseau.

### Le retour et l'arrivée

Au retour côté français, la page repasse en français. À la sortie du tunnel, la liaison revient et le briefing se met à jour. Après le dernier événement, le bouton devient **Arrivée** et termine la traversée.

### Sur téléphone

<p><img src="docs/07-mobile.webp" alt="La traversée sur téléphone" width="280"></p>

La page est faite d'abord pour le téléphone : une colonne, de grands boutons, le chrono et l'état de la liaison toujours visibles.

### Les petits détails

- **Voix** : un interrupteur à côté du chrono lit chaque événement à voix haute. Il est coupé par défaut, le réglage est gardé.
- **Carnet de bord** : un mot pour Stéphane, noté même sans réseau. Il attend sur le téléphone (« en attente du réseau ») et part dès que la liaison revient (« envoyé à Stéphane ») : Stéphane le reçoit dans ses messages satellite, la base aussi, marqué « La famille ».
- Les drapeaux, la mer, le ferry au-dessus du tunnel et les lumières du tunnel sont dessinés en SVG.

## Par rapport à la grille du défi

| Critère | Ce qu'on propose |
| --- | --- |
| Hors connexion ou dégradé | Service worker propre à la page, dernière copie du briefing gardée, signal faible simulé (lent et perdu), puis coupure réelle. |
| Fonctions essentielles maintenues | Le briefing de Stéphane (verdict et vérifications) reste lisible, le carnet de bord marche sans réseau et ses mots arrivent à Stéphane au retour de la liaison. |
| Réaction aux événements | Remous (l'écran tremble), tunnel (mode sombre), contrôle britannique (anglais), retour en France (français), pause en famille (quiz et jeu). |
| Clarté des messages | Une carte par événement avec son icône, l'état de la liaison toujours affiché, l'âge de la copie du briefing. |
| Compréhension rapide | Un schéma du tunnel avec le train et les étapes numérotées, une liste d'étapes cochées. |
| Activité pour les familles | Quiz bilingue (8 questions tirées parmi 16) et jeu « Saute, Shuttle ! », sans réseau. |
| Bilingue | Toute la page passe en anglais, y compris le détail du briefing et la voix. |
| Intégration au projet | Les données viennent d'ORBIT ; les mots de la famille arrivent sur le téléphone de Stéphane et à la base ; la page est reliée depuis le téléphone et la base. |

## Technique

- **Aucune dépendance**, aucun outil de build.
- `index.html` : la page, le schéma SVG de la traversée.
- `app.js` : les deux langues, la liaison (bonne, faible, coupée), le briefing, les événements, le quiz, le carnet de bord.
- `game.js` : « Saute, Shuttle ! » en canvas.
- `sw.js` : le service worker de la page (cache `orbit-traversee-v8`) ; il garde la page, ses scripts et les polices.
- Données : `GET /api/public/briefing` d'ORBIT (lecture seule, sans clé, sans donnée personnelle), copié dans le `localStorage`. Les mots du carnet partent par `POST /api/public/family-note` (140 caractères, nombre limité par adresse et par heure, chaque mot accepté une seule fois).
- Le service worker du téléphone d'ORBIT ignore `/traversee/`, pour que les deux ne se gênent pas.

## Lancer le projet

La page est servie par ORBIT, à côté de l'application : voir le [README d'ORBIT](../../../README.md). Pour la lancer seule :

```bash
cd explorer/dist
python3 -m http.server 8080   # puis http://localhost:8080/traversee/
```

Sans l'API d'ORBIT, la page affiche « Pas encore de copie : ouvrez cette page une fois avec du réseau. »
