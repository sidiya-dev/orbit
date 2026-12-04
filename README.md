# ORBIT

> Stéphane Lévin passe 121 jours seul dans le désert du Namib.
> Personne à côté de lui pour remarquer qu'il ralentit, qu'il n'a pas bu, qu'il est parti sans le bon câble.
> ORBIT, c'est ce quelqu'un.

Projet d'entraînement sur le sujet de la Nuit de l'Info 2018 : « L'assistance numérique d'un explorateur en conditions extrêmes ».

- Le téléphone de Stéphane : https://orbit.51-170-128-214.sslip.io
- La base (le QG) : https://orbit.51-170-128-214.sslip.io/hq/
- Les étiquettes QR du matériel : https://orbit.51-170-128-214.sslip.io/qr.html

## Accès pour le jury

| | Adresse | Accès |
|---|---|---|
| La base (le QG) | https://orbit.51-170-128-214.sslip.io/hq/ | code de la base : `a3addfc95103420229a709c9` |
| Le téléphone de Stéphane | https://orbit.51-170-128-214.sslip.io/?key=fdd6c69c2ae6c14041b87b4c | le lien suffit, le téléphone est appairé à l'ouverture |
| Les étiquettes QR du matériel | https://orbit.51-170-128-214.sslip.io/qr.html | libre |

Deux façons d'avoir le téléphone de Stéphane :

- **Le lien ci-dessus**, sur votre téléphone ou dans un onglet de l'ordinateur.
- **Depuis la base** : « Associer un téléphone » affiche un QR code ; scannez-le avec l'appareil photo, et votre téléphone devient celui de Stéphane.

Une seule page est publique sans code, `/api/public/briefing` : la situation de départ du jour (sortie prévue, météo, sac, batteries, réserves, rover, verdict GO / NO-GO), sans position, sans nom et sans santé : le score de vigilance et les incidents restent privés. Elle alimente « Le Départ » de La Maison, le casse-briques et la traversée sous la Manche.

Si la base affiche un incident en arrivant (« L'explorateur ne répond pas »), c'est normal : personne ne portait le téléphone. Dans la base, **Réinitialiser pour une démo** remet la journée à zéro.

## Pour tester en 5 minutes

1. Ouvrez **la base** sur l'ordinateur, et **le téléphone** sur votre téléphone (ou dans un deuxième onglet).
2. Sur le téléphone, **Commencer la journée** : autorisez le mouvement, la position et le micro. La base voit Stéphane apparaître.
3. Onglet **Sac** : lisez le GO / NO-GO et pourquoi. Scannez une étiquette de `/qr.html` pour mettre un objet dans le sac.
4. Posez le téléphone sans y toucher : le score baisse, puis le téléphone demande « Stéphane, ça va ? ». Ne répondez pas, et regardez la base s'alerter, puis QrX16 partir.
5. Dans la base, suivez le sauvetage, puis **Fermer l'incident**.

## En images

<p>
  <img src="docs/screenshots/01-start.webp" alt="L'écran d'accueil du téléphone" width="240">
  &nbsp;
  <img src="docs/screenshots/02-direct.webp" alt="L'onglet Direct" width="240">
  &nbsp;
  <img src="docs/screenshots/04-sac.webp" alt="Le GO / NO-GO et les réserves" width="240">
</p>

**Le téléphone.** L'accueil, puis l'onglet **Direct** : le score de vigilance, le jour de mission sur l'horloge accélérée, la distance au camp, le test de réaction, l'eau et la nourriture du jour, et le bouton SOS à maintenir. L'onglet **Sac** donne le GO / NO-GO de la sortie, chaque raison sur sa ligne (ici NO-GO : un incident est ouvert, la vigilance est à 25, il fait nuit), puis les réserves du camp jusqu'au prochain ravitaillement.

<p>
  <img src="docs/screenshots/03-carte.webp" alt="La carte et les robots" width="240">
  &nbsp;
  <img src="docs/screenshots/05-camp.webp" alt="Les routines du camp" width="240">
  &nbsp;
  <img src="docs/screenshots/06-moi.webp" alt="L'onglet Moi" width="240">
</p>

**La carte** montre Stéphane, le camp, la zone hélicoptère et les deux robots en direct : QrX16 garé au camp, CH2019 qui patrouille. **Camp** liste les routines du jour (bilan santé, panneaux solaires, éolienne, entretien de QrX16, réserves d'eau, point du soir avec la base). **Moi** explique le score (ce qui l'a fait baisser), montre les signaux du corps (pouls avec une ceinture cardio, pas, régularité de la marche, réflexes, mesures en attente hors ligne) et les réglages.

![La base pendant un incident](docs/screenshots/07-base.webp)

**La base**, ici pendant un incident : le téléphone de Stéphane se tait depuis 11 minutes. En haut, la barre d'incident et les étapes du sauvetage ; à gauche, la vigilance et l'escalade ; au centre, la carte du secteur ; à droite, les commandes (appeler Stéphane, envoyer QrX16, appeler l'hélicoptère, associer un téléphone) et les dernières mesures.

---

## Avant de lire le code, lisez le sujet avec nous

Quand on a ouvert le sujet, une phrase nous a arrêtés : l'assistance doit demander **le moins d'effort possible** à l'explorateur. Un homme épuisé à 47 °C ne remplit pas de formulaire. Il ne pense pas à cocher « j'ai bu ». Et surtout, il est le plus mal placé pour juger s'il va bien : la fatigue extrême abîme d'abord le jugement.

On a donc posé une règle pour tout le projet : **ORBIT regarde, Stéphane vit.** Le téléphone mesure tout seul ce qu'il peut mesurer (mouvement, démarche, pouls, silence), et ne demande quelque chose à Stéphane que quand c'est vraiment utile.

La deuxième idée est venue plus tard, en relisant la partie sur la base : Stéphane n'est pas seul face à une appli. Il y a une équipe, deux robots, un hélicoptère. ORBIT n'est pas un écran, c'est **le lien entre tout ce monde-là**.

## Ce que vous allez voir

**Sur le téléphone de Stéphane**

- **Un score de vigilance sur 100**, recalculé toutes les 5 secondes. Il part de 100 et perd des points pour chaque signe inquiétant : immobile depuis trop longtemps, démarche irrégulière, réflexes plus lents que *ses* réflexes habituels (pas ceux d'une moyenne), chaleur ressentie, pouls trop haut au repos (seulement avec une vraie ceinture cardio Bluetooth), routines oubliées. Chaque point perdu est expliqué : on ne voulait pas d'une boîte noire.
- **L'escalade.** Sous 70, un conseil (« mets-toi à l'ombre »). Sous 50, le téléphone parle : « Stéphane, ça va ? », et il peut répondre à voix haute. La question revient à voix haute après 30 secondes, et toucher l'écran n'importe où suffit pour répondre. Sans réponse en 2 minutes, la base est alertée. Sans réponse en 4 minutes, le rover QrX16 part tout seul vers sa dernière position et le ramène au camp. Mais si c'est le téléphone qui se tait (batterie vide, zone sans réseau), ORBIT ne devine pas : il prévient la base, qui essaie la radio ou le téléphone satellite, puis décide d'envoyer le rover.
- **L'eau et la nourriture, comme un corps.** Pas un minuteur « bois toutes les heures » : un besoin calculé à partir de la chaleur, des kilomètres marchés et de la fatigue. Et ORBIT prévient aussi quand il boit **trop** : au-delà d'un litre par heure, les reins ne suivent plus et le sel du sang chute. C'est le bug que nous a signalé notre premier testeur (« j'ai bu beaucoup, et l'appli me dit de boire et de prendre du sel en même temps ») qui nous a fait reprendre toute cette partie.
- **Le GO / NO-GO avant chaque sortie.** Neuf vérifications : le corps, la météo et les tempêtes, l'heure (on ne part pas en plein midi), les jours de mission restants, le sac, les batteries, les réserves, le rover. Chaque ligne dit pourquoi. Et le bouton « Départ » refuse vraiment de partir sur un NO-GO.
- **Le sac.** Chaque objet a une étiquette QR ; on la scanne en le mettant dans le sac. Un objet présent mais déchargé ne compte pas comme prêt : la radio à 20 % bloque le départ. Et dès qu'un appareil rechargeable part, les câbles deviennent obligatoires : c'est la « connectique adaptée » du sujet.
- **Les deux robots, en direct.** QrX16 (le 4x4 mule) se télécommande, livre, et vient chercher Stéphane. CH2019 tourne autour du camp et signale les serpents. On les voit bouger, pas seulement une ligne de texte.

**À la base**

- Le score de Stéphane, sa position, l'historique des 30 dernières minutes (la « boîte noire »).
- Une barre d'incident visible dès qu'il y a un problème, avec les étapes du sauvetage et un bouton clair pour le clore.
- Les tempêtes annoncées (rafales de 60 km/h et plus, orages, fortes pluies), avec un compte à rebours.
- Les réserves du camp jusqu'au prochain ravitaillement, sur toute la mission.

## Le temps de la démo

Une vraie journée de Stéphane dure 24 heures ; votre visite en dure peut-être vingt minutes. On a donc accéléré **une seule horloge pour tout le projet** : à 72×, **une journée de mission passe en 20 minutes**. Une heure de mission, c'est 50 secondes.

Pendant votre visite, vous verrez donc l'aube, les heures chaudes (le GO / NO-GO dit « attendre »), le coucher du soleil, puis la nuit, où ORBIT laisse Stéphane dormir et ne garde que les alertes dangereuses. Le corps, les batteries, les routines et le calendrier de mission tournent tous sur cette même horloge, pour que rien ne se contredise.

Les règles de sécurité, elles, restent en temps réel, volontairement : si Stéphane tombe, on ne veut pas attendre qu'une « heure de mission » passe.

| Règle | Horloge | Valeur |
|---|---|---|
| Immobilité | réelle | pénalité de 5 à 15 min sans mouvement |
| Silence du téléphone | réelle | score plafonné à 25 (ou moins) après 2 min sans données |
| « Ça va ? » sans réponse | réelle | base alertée après 2 min, rover après 4 min (si le téléphone parle encore) |
| Écran verrouillé (téléphone dans la poche) | réelle | silence attendu 10 min au camp, 5 min en sortie ; ensuite la base est prévenue directement (au camp, un incident s'ouvre 20 min plus tard si le silence continue) |
| Incident fermé, téléphone toujours muet | réelle | la base reçoit un rappel toutes les 30 min jusqu'au retour des données |
| Eau, nourriture, fatigue | mission (72×) | la journée du corps commence à 06:00 |
| Routines, batteries, réserves, calendrier | mission (72×) | une routine quotidienne revient toutes les 20 min |
| Météo | réelle | vraie météo du Namib, à l'heure réelle |

Deux cas où ORBIT accepte d'attendre un peu :

- **La nuit, au camp**, rester immobile, c'est dormir : l'immobilité ne compte plus. Loin du camp, elle compte toujours, car ce pourrait être une chute. Le silence, le pouls et la chaleur restent surveillés.
- **Téléphone dans la poche.** Quand l'écran se verrouille, le navigateur met l'appli en pause. Le téléphone prévient la base juste avant, et ORBIT attend 10 minutes au camp, 5 en sortie, avant de traiter le silence comme une alerte. À la fin de l'attente, ORBIT ne pose pas de « ça va ? » (un téléphone verrouillé ne peut pas l'afficher) : il prévient la base. En sortie, c'est une alerte tout de suite ; au camp, où le téléphone est sans doute posé sur une table, c'est un avertissement, puis un incident 20 minutes plus tard si rien ne revient.
- **Si la base ferme un incident alors que le téléphone reste muet**, ORBIT n'en rouvre pas un toutes les trois minutes, mais il ne l'oublie pas non plus : la base reçoit un rappel toutes les 30 minutes tant qu'aucune donnée ne revient. C'est un compromis assumé : sans lui, chaque mise en poche déclenchait un incident ; avec lui, un malaise téléphone en poche est vu avec quelques minutes de retard. En sortie, l'appli garde l'écran allumé quand le téléphone le permet.

## Un parcours de 15 minutes

1. **Ouvrez la base** (`/hq/`) avec le code qu'on vous a donné, puis le « Field simulator ». Choisissez le jour 1 et cliquez sur **Reset for a demo** : la mission repart à 06:00, tout est chargé, rien n'est ouvert.
2. **Appairez un téléphone** : « Associer un téléphone » dans la base, puis scannez le QR code. Un vrai téléphone, c'est mieux (les capteurs ont besoin du HTTPS, c'est déjà le cas). Marchez quelques pas : le score remonte.
3. **Préparez la sortie** dans l'onglet *Pack*. Regardez le GO / NO-GO changer à chaque objet coché, et à chaque batterie qui se charge.
4. **Logguez un verre d'eau, puis trois litres d'un coup.** Le premier rassure ORBIT, le second l'inquiète, pour une bonne raison.
5. **Dans le simulateur, lancez « Simulate a sandstorm »** : l'alerte arrive sur le téléphone et à la base, avec le bon conseil (rester au camp, s'abriter derrière QrX16).
6. **Cliquez sur « Collapse »** et ne répondez pas au « ça va ? ». Suivez l'escalade jusqu'au départ du rover, puis fermez l'incident depuis la barre rouge de la base.

## Pourquoi ces choix techniques

On a choisi chaque outil pour une raison qu'on peut dire en une phrase.

| Choix | Pourquoi |
|---|---|
| **Une PWA en JavaScript simple**, sans framework | Le téléphone de Stéphane est loin de tout. Une page légère, qui s'installe sur l'écran d'accueil et se charge sans réseau grâce au service worker, vaut mieux qu'une application lourde. |
| **Fastify + Socket.IO** (TypeScript) | Une alerte doit arriver tout de suite, dans les deux sens : la base voit le score bouger, le téléphone reçoit le « ça va ? » sans recharger. Socket.IO se reconnecte tout seul quand le réseau revient. |
| **PostgreSQL** | Tout ce qui arrive est gardé : mesures, alertes, incidents. C'est ce qui permet la boîte noire et le rapport d'incident à la fin d'un sauvetage. |
| **Le moteur de règles côté serveur** | Le téléphone peut se casser, tomber, s'éteindre. Le serveur, lui, continue de compter, et c'est justement quand le téléphone se tait qu'il doit agir (le silence plafonne le score à 25). |
| **Un simulateur de robots séparé** | QrX16 et CH2019 parlent à l'API comme le feraient de vrais robots, avec leur propre clé. Le jour où un vrai robot existe, rien ne change côté serveur. |
| **Open-Meteo** | Une vraie météo du Namib, gratuite, sans clé, avec les rafales heure par heure dont on a besoin pour les tempêtes. |
| **Caddy + Docker Compose** | Une commande pour tout lancer, et le HTTPS automatique, obligatoire pour lire les capteurs d'un téléphone. |
| **zod** | Tout ce qui entre dans l'API est vérifié. Une mesure absurde ne doit pas déclencher un sauvetage. |
| **Tout en français** | Stéphane est français, la base aussi : écrans, alertes, conseils et voix parlent sa langue. Dans un moment de fatigue, on ne doit pas avoir à traduire. La voix peut passer en anglais dans l'onglet Moi, pour les répétitions avec l'équipe. |

## Défis partenaires, à côté d'ORBIT

**Traversée sous la Manche (Getlink-Eurotunnel).** Son dépôt : https://github.com/sidiya-dev/traversee-manche (description complète et captures). `/traversee/` est une page à part, à côté d'ORBIT, ouverte depuis l'écran d'accueil du téléphone, l'onglet Moi et les outils de démo de la base.

- **Données.** Elle lit le briefing public d'ORBIT (`/api/public/briefing`, sans clé, rien n'est écrit), garde la dernière copie sur le téléphone et a son propre service worker (`traversee/sw.js`) : elle s'ouvre et reste utilisable sans réseau.
- **La liaison.** « Lancer la traversée » joue 4 minutes : signal faible à l'embarquement (requêtes lentes, souvent perdues, nouvel essai toutes les 6 s), puis liaison vraiment coupée dans le tunnel (plus aucune requête), puis resynchronisation à la sortie.
- **Les événements.** Embarquement, remous (l'écran tremble), tunnel (mode sombre), contrôle britannique (page en anglais, détails du briefing compris), pause en famille (un bouton « Le quiz est prêt », le quiz ne s'ouvre jamais tout seul), retour côté français, sortie du tunnel. « Événement suivant » fait avancer la démo ; après le dernier, le bouton devient « Arrivée » et termine la traversée.
- **Voix.** Interrupteur « Voix » à côté du chrono, coupé par défaut, réglage gardé sur le téléphone.
- **Pour la famille.** Un quiz bilingue (8 questions tirées parmi 16) et « Saute, Shuttle ! », un jeu à un bouton dessiné en canvas, sans réseau. Le carnet de bord garde les mots écrits sous la mer et les envoie au retour de la liaison : ils arrivent dans les messages satellite de Stéphane et à la base, marqués « La famille » (`POST /api/public/family-note`, limité et sans doublon).

**La Maison (CGI, « All in sur l'expérience utilisateur »).** Dépôt : https://github.com/sidiya-dev/la-maison. Le casino du savoir sur le sujet de Stéphane. Dans ORBIT, il est relié à trois endroits : sous le GO / NO-GO de l'onglet Sac (« Misez dessus à La Maison »), dans l'onglet Moi, et sur l'écran d'accueil ; la base l'ouvre depuis ses outils de démo. Le lien mène à sa table « Le Départ », qui lit la situation réelle d'ORBIT (`/api/public/briefing`) et fait miser GO, ATTENDRE ou NO-GO avant de révéler le verdict d'ORBIT.

**Casse-site (Capgemini).** Son dépôt : https://github.com/sidiya-dev/casse-site (description complète et captures). `/casse/` est un casse-briques dont le niveau est l'écran de la base ORBIT.

- **Données.** Les briques affichent le vrai briefing (jour de mission, eau, vivres, ressenti) lu sur `/api/public/briefing` ; sans réponse en 2,5 s, la copie figée prend le relais. Rien n'est envoyé au terrain.
- **Deux vagues.** La vague 1 casse l'écran de la base. La vague 2, « la tempête frappe », garde le score et les vies, et chaque brique encaisse un coup de plus. Le bilan s'affiche après la vague 2.
- **Briques spéciales.** L'alerte serpent déclenche la tempête (balle plus rapide), le SOS rétrécit la raquette, le score de vigilance encaisse 6 coups.
- **Lisible partout.** Score en haut au centre (22 px), barre du bas en 16 px ; sur téléphone, la carte de départ se range en bas de l'écran.
- **Code.** `explorer/dist/casse/` : `engine.js` (balle, raquette, HUD), `webpage.js` (la page devient des briques), `main.js` (partie, vagues, données), `orbit.css` (l'habillage ORBIT). Mode test : `/casse/?debug` expose `window.__game`.

Les deux pages sont servies par Caddy à côté de l'application (`/casse/` et `/traversee/` redirigés avec la barre finale) ; le service worker du téléphone les ignore.

## Ce qu'on n'a pas encore fait (et qu'on ferait ensuite)

On préfère vous le dire avant que vous le trouviez :

- **L'itinéraire de sortie** : tracer le chemin prévu sur la carte et alerter si Stéphane s'en écarte de plus de 500 m.
- **La preuve des routines** : une valeur de pouls ou de poids pour le bilan du matin, une photo pour les panneaux solaires, plutôt qu'une simple case à cocher.
- **Le pouls de démonstration est simulé.** Sans ceinture Bluetooth appairée, l'écran du cardio affiche un pouls simulé, marqué comme tel. Il reste sur le téléphone : il n'est ni envoyé à la base, ni compté dans le score.
- **La météo réelle suit l'heure réelle**, pas l'heure de mission accélérée : à midi de mission, il peut faire la température d'un soir de Namibie.

---

## Pour lancer le projet

```bash
cp .env.example .env      # puis choisissez HQ_TOKEN (le code de la base) : sans lui, rien ne démarre
docker compose up -d --build
```

- Le téléphone : `https://<DOMAIN>/`
- La base : `https://<DOMAIN>/hq/`
- L'API : `https://<DOMAIN>/api/health`

Sur un serveur : un enregistrement DNS A vers la machine, `DOMAIN` dans `.env`, les ports 80 et 443 ouverts. Caddy s'occupe du certificat.

| Service | Rôle |
|---|---|
| `caddy` | HTTPS, sert `explorer/dist` et `hq/dist`, relaie `/api` et `/socket.io` |
| `api` | Fastify, Socket.IO et le moteur de vigilance (TypeScript) |
| `db` | PostgreSQL 16 |
| `sim` | Fait rouler QrX16 quand on l'envoie, fait patrouiller CH2019 autour du camp |

### Où regarder dans le code

| Fichier | Ce qu'il fait |
|---|---|
| `api/src/vigilance.ts` | Le score sur 100, signe par signe |
| `api/src/engine.ts` | L'escalade, le sauvetage, les conseils eau et nourriture, les tempêtes |
| `api/src/fuel.ts` | Le besoin en eau et en nourriture, calculé comme un corps |
| `api/src/mission.ts` | L'horloge des 121 jours |
| `api/src/routes.ts` | L'API, dont le GO / NO-GO (`/api/trips/:id/verdict`) |
| `api/src/packlist.ts` | Ce qu'il faut emporter selon la durée de la sortie |
| `explorer/dist/` | Le téléphone de Stéphane |
| `hq/dist/` | La base |
| `sim/index.mjs` | Les robots |

### Les routes principales

| Méthode | Chemin | |
|---|---|---|
| POST | `/api/telemetry` | `{lat, lon, motion, cadence, cadenceVar, reactionMs, battery}` |
| GET | `/api/explorer/state` | score, niveau, phase, facteurs |
| POST | `/api/explorer/ok` · `/api/sos` | Stéphane répond, ou appelle à l'aide (la base peut jouer sa réponse dans le simulateur, et c'est noté comme venant de la base) |
| GET | `/api/public/briefing` | public : la situation de départ, pour La Maison |
| POST | `/api/public/family-note` | public : un mot de la famille depuis la traversée (140 caractères, limité, sans doublon) |
| GET | `/api/weather` · `/api/storm` | météo du Namib, tempête à venir |
| GET | `/api/mission` | jour de mission, heure, phase du jour |
| GET/POST | `/api/trips` · `/api/trips/:id/packlist` · `/verdict` · `/depart` | préparer une sortie |
| POST | `/api/packlist/scan` | `{tripId, code}` depuis un scan QR |
| GET/POST | `/api/tasks` · `/api/tasks/:id/done` | routines de mission |
| GET | `/api/alerts` · `/api/blackbox?minutes=30` | alertes, boîte noire |
| POST | `/api/hq/ping` · `/api/hq/dispatch` · `/api/rescue/close` · `/api/demo/reset` | actions de la base (`x-hq-token`) |
