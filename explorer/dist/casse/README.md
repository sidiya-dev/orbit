# Tempête sur la base

Défi Capgemini « Casse-site », Nuit de l'Info 2026.

Site en ligne : https://orbit.51-170-128-214.sslip.io/casse/

![L'écran de départ](docs/01-depart.webp)

## Sommaire

1. [Ce qu'on a fait](#ce-quon-a-fait)
2. [Pour tester en 2 minutes](#pour-tester-en-2-minutes)
3. [Visite guidée en images](#visite-guidée-en-images)
4. [Par rapport au défi](#par-rapport-au-défi)
5. [Technique](#technique)
6. [Lancer le projet](#lancer-le-projet)

## Ce qu'on a fait

Le défi demande de transformer un site en casse-briques. On n'a pas pris un site au hasard : le niveau, c'est l'écran de la base de notre projet principal, [ORBIT](https://orbit.51-170-128-214.sslip.io), l'assistance numérique de Stéphane Lévin, 121 jours seul dans le désert du Namib.

Une tempête de sable frappe la base. Le joueur tient la raquette en bas de l'écran et casse tout ce qui est affiché : les mots du titre, les liens du menu, les cartes eau et vivres, l'alerte serpent, le bouton SOS, le score de vigilance. Chaque pièce touchée se fissure puis tombe, et à mesure que la page se vide, ses feuilles de style s'effondrent couche par couche.

Les chiffres des cartes ne sont pas inventés : ils viennent du briefing public d'ORBIT, lu au chargement. Rien n'est envoyé au terrain.

## Pour tester en 2 minutes

1. Ouvrez le lien ci-dessus et cliquez sur **Casser la base** (ou appuyez sur Espace).
2. Déplacez la raquette à la souris, au doigt ou avec les flèches (A et D marchent aussi).
3. Cassez la carte **Alerte serpent** : la tempête se lève, la balle accélère.
4. Cassez le bouton **SOS** : la raquette rétrécit.
5. Videz la page pour passer à la **vague 2**.

## Visite guidée en images

### Le départ

![L'écran de départ](docs/01-depart.webp)

C'est l'écran de la base, avec ses vrais chiffres du jour (jour de mission, eau, vivres, ressenti). La carte du bas explique la règle en trois phrases. Le meilleur score du joueur est gardé dans le navigateur.

### La partie

![Une partie en cours](docs/02-partie.webp)

Chaque élément de la page est une brique, avec sa résistance : un mot casse en un coup, l'alerte serpent et le SOS en deux, le grand score de vigilance en six. On voit les fissures apparaître avant que la pièce tombe. Le score est en haut au centre, en gros, lisible sur un projecteur ; le record et les bonus actifs sont dans la barre du bas, les vies à droite.

Les briques spéciales changent la partie :

- **Alerte serpent** : la tempête, la balle va 30 % plus vite pendant quelques secondes.
- **SOS** : la raquette rétrécit.
- **Bonus** qui tombent des briques : raquette large, multi-balle, perce-tout, ralenti, bouclier, vie +1.

Ce qui est sous la zone de la raquette ne peut pas être touché : c'est grisé, pour qu'aucune brique n'ait l'air incassable.

### Fin de la vague 1

![Fin de la vague 1](docs/03-vague1.webp)

Quand la page est vide, la vague 1 se termine. Le score et les vies sont gardés.

### La vague 2

![La vague 2](docs/04-vague2.webp)

« La tempête frappe. Le rover rentre. Tenez bon. » La page revient, mais chaque brique encaisse un coup de plus. Le bilan (score, note, temps, plus longue série, vies perdues) s'affiche à la fin de la vague 2.

### Sur téléphone

<p><img src="docs/05-mobile.webp" alt="Le jeu sur téléphone" width="280"></p>

Le jeu se joue au doigt. La carte de départ se range en bas de l'écran pour laisser voir le niveau, et le score passe sous le menu pour ne pas cacher les boutons Son et Effets.

### Les petites références

- Les couches de style qui tombent ont leur nom : quand une couche disparaît, un message affiche les règles CSS supprimées.
- Casser l'interrupteur **Son** coupe vraiment le son (« AudioContext a disparu. La base est muette. »), casser **Effets** coupe les particules.
- Les messages de la base restent en français et dans le ton d'ORBIT.

## Par rapport au défi

| Point | Ce qu'on propose |
| --- | --- |
| Un vrai site cassé | La page est du HTML normal (menu, titre, cartes, bouton) ; chaque élément devient une brique, mesurée à l'écran. |
| Aspect ludique | Briques spéciales, bonus, séries, deux vagues, la page qui s'effondre couche par couche. |
| Lien avec le projet | Le niveau est l'écran de la base ORBIT, avec les vrais chiffres du jour. |
| Jouable partout | Souris, clavier, toucher ; lisible sur projecteur et sur téléphone. |
| Accessibilité | Le réglage « réduire les animations » du système est respecté, les effets se coupent, tout se joue au clavier. |

## Technique

- **Aucune dépendance**, aucun outil de build : des modules JavaScript servis tels quels.
- `engine.js` : la balle, la raquette, les collisions, les bonus, l'affichage du score (canvas transparent posé sur la page).
- `webpage.js` : transforme la page en briques (positions réelles des éléments), les fissures, les chutes, l'effondrement des couches de style.
- `main.js` : la partie, les deux vagues, le briefing d'ORBIT, les messages.
- `audio.js` : les bruitages, générés avec la Web Audio API, sans fichiers.
- `styles.css` et `orbit.css` : le site et son habillage ORBIT.
- Données : `GET /api/public/briefing` d'ORBIT (lecture seule, sans clé, sans donnée personnelle). Sans réponse en 2,5 s, la copie figée de la page sert de niveau.
- Mode test : `/casse/?debug` expose `window.__game`.

## Lancer le projet

La page est servie par ORBIT, à côté de l'application : voir le [README d'ORBIT](../../../README.md). Pour la lancer seule, n'importe quel serveur de fichiers statiques suffit :

```bash
cd explorer/dist
python3 -m http.server 8080   # puis http://localhost:8080/casse/
```

Sans l'API d'ORBIT, le niveau garde ses chiffres figés.
