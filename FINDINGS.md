# Phase 0 : constats

Établi le 13 novembre 2026 sur Windows 11, Chrome 157.0.8103.51 (installé), Node 24.22, serveur du prototype
sur `127.0.0.1`. Versions testées : **PdfCraft 0.21.1** (`pdfcraft-web-0.21.1.zip`) et **WordCraft 0.18.1**
(`wordcraft-web-0.18.1.zip`), toutes deux liées à `storytold/craft-libs` au commit `fd5e2fe` (lu dans leur `Cargo.lock`).

Légende : **vérifié** = observé en exécutant ; **lu** = trouvé dans le code ou la doc, pas observé ;
**non vérifié** = ni l'un ni l'autre.

Moyens d'observation :

- navigateur intégré de l'app Claude (PdfCraft, à la souris et au clavier) ;
- Chrome piloté par Playwright (`playwright-core`, Chrome installé ; le Chromium du cache Playwright de cette
  machine ne démarre pas : « configuration côte-à-côte incorrecte »), sans écran et avec écran (`HEADED=1`) ;
- `window.<app>` (`?control`) pour piloter et lire l'état (`docInspect`, `uiInspect`) ;
- journal de la page hôte (`public/host.js`), qui affiche chaque message reçu et envoyé.

## Résumé : ce qui change par rapport au plan

1. **Aucune des deux applications n'envoie d'`id` dans `save`.** L'hôte ne peut donc jamais répondre `saved`,
   et l'application se déclare « enregistrée » (`dirty:false`) **avant** de savoir si l'hôte a stocké le fichier,
   y compris quand le stockage répond 500. L'hôte doit tenir son propre état « non enregistré ».
2. **Aucune n'envoie `failed` pour un fichier refusé** (fichier invalide, mauvais format, `Blob` non pris en
   charge). L'erreur n'apparaît que dans l'application (notification) et dans la console.
3. **`ready.file` vaut `false` pour les deux** : pas d'ouverture par `Blob`, il faut envoyer `bytes`.
4. **Les exports de PdfCraft (Word, texte…) partent en téléchargement du navigateur**, pas en `save` : ils
   contournent l'hôte et le stockage. Ceux de WordCraft (PDF, PNG) passent bien par `save`.
5. **`window.wordcraft` existe sans `?control`** : dans WordCraft, tout script de la même origine peut piloter
   l'application, toujours. PdfCraft respecte `?control`.
6. **Sauvegarde automatique par `execute("file.save")` : fonctionne** dans les deux, sans boîte de dialogue,
   sans perdre la sélection ni le focus. Mais un onglet masqué ne répond pas tant qu'il n'est pas visible.
7. **CSP** : la politique de départ casse les deux applications (script et style en ligne dans `index.html`).
   Une politique stricte avec empreintes SHA-256 fonctionne, OCR compris. Trusted Types casse l'OCR.
8. **Poids réel 4 fois supérieur à la doc** : wasm de 60,6 Mo (PdfCraft) et 61,0 Mo (WordCraft) ; 16,2 et
   15,6 Mo en Brotli 9 ; 13,7 et 13,1 Mo en Brotli 11. La doc annonce « 13 MB, 5 MB compressé ».
9. Aucun `handoff` observé.
10. Playwright + Chrome sans écran charge les deux applications, même sans GPU : un test de bout en bout existe
    (`npm run test:e2e`).

Le critère de fin « recevoir `saved` » est **impossible à remplir** avec ces versions (point 1). Le reste du
parcours (ouvrir, modifier, enregistrer, recharger la page hôte, retrouver le fichier via `GET /api/echo/:id`)
est vérifié pour les deux.

---

## 1. Messages réels

**Vérifié** (journal de la page hôte, les deux applications).

| | PdfCraft 0.21.1 | WordCraft 0.18.1 |
|---|---|---|
| `ready` | `{type:"pdfcraft:ready", version:"1", appVersion:"0.21.1", file:false}` | `{type:"wordcraft:ready", version:"1", appVersion:"0.18.1", file:false}` |
| Après `ready` | rien | `wordcraft:dirty` `{dirty:false}` spontané, avant tout `open` |
| `open` reçu | aucun message en retour | aucun message en retour |
| Modification | `pdfcraft:dirty {dirty:true}` | `wordcraft:dirty {dirty:true}` |
| Enregistrement | `pdfcraft:save {name, bytes, saveAs}` puis `dirty:false` | `wordcraft:save {name, bytes, saveAs}` puis `dirty:false` |
| `id` dans `save` | jamais | jamais |
| `failed`, `handoff` | jamais observés | jamais observés |

- Chaînes `type` exactes : `<slug>:ready`, `<slug>:dirty`, `<slug>:save`. Aucun type non documenté reçu.
- L'hôte a envoyé `host` `{version:"1"}` (et `{version:"1", handoff:true}` pour la question 8) : aucune réaction visible.
- **Lu** (`apps/pdfcraft-web/src/main.rs` au tag `v0.21.1`) : `post_ready(version, false)`,
  `post_save(name, bytes, None, save_as)`, `post_failed` seulement si l'application ne démarre pas, aucun
  `post_handoff`. La bibliothèque commune (`craft-web-host` au commit `fd5e2fe`) sait porter un `id` et un
  `handoff` : c'est l'application qui ne s'en sert pas. Le code de WordCraft n'a pas été lu.
- Les chaînes `handoff`, `handoff-done` et `saveAs` sont présentes dans les deux binaires wasm (lu, `grep`).

## 2. Ouvrir un document

| | PdfCraft | WordCraft |
|---|---|---|
| Contenu affiché | **vérifié** (PDF de 3 pages, captures) | **vérifié** (DOCX de 3 paragraphes, captures, `docInspect().blocks`) |
| Document au démarrage en mode hôte | écran d'accueil, aucun document | aucun document (`docInspect()` répond « no document is open ») |
| Fichier invalide (`invalid.pdf` / `invalid.docx`) | **pas de `failed`**. Notification transitoire « Impossible d'ouvrir invalid.pdf : the file is not a readable PDF… » (lisible par `docInspect().notice`). Le document précédent reste ouvert | **pas de `failed`**. Message dans la barre d'état « Impossible d'ouvrir invalid.docx… » et avertissement console `not a valid zip package` |
| Mauvais format | `.docx` : notification « Office documents open only in the desktop app, which converts them with LibreOffice ». Pas de `failed` | `.pdf` : avertissement console `unsupported format .pdf`. Pas de `failed` |

Conséquence : l'hôte ne sait pas si l'ouverture a réussi. Avec `?control` on peut lire `docInspect()`
(PdfCraft : `documents`, `notice` ; WordCraft : lève une erreur tant qu'aucun document n'est ouvert), sans
`?control` il faut valider le fichier côté serveur avant de l'envoyer.

## 3. Enregistrer

| Action | PdfCraft | WordCraft |
|---|---|---|
| Ctrl+S | **vérifié** (clavier, navigateur intégré et Playwright) : `save {name:"test.pdf", saveAs:false}`, sans `id` | **vérifié** (clavier, Playwright) : `save {name:"test.docx", saveAs:false}`, sans `id` |
| Enregistrer sous | **vérifié** (menu Fichier et `execute`) : `saveAs:true`, **même nom**, aucune boîte de dialogue de nom | **vérifié** (`execute("file.saveAs")`) : `saveAs:true`, même nom, aucune boîte de dialogue |
| Export | **vérifié** : `export.docx` et `export.text` produisent un **téléchargement du navigateur** (`test.docx`, `test.txt`), aucun message à l'hôte. `export.text`/`export.image` ouvrent d'abord une boîte de dialogue d'options | **vérifié** : `file.exportPdf` → `save {name:"test.pdf", saveAs:false}` ; `file.exportPng` → `save {name:"test.png", saveAs:false}` |
| `dirty:false` après `saved` | sans objet : jamais d'`id`, donc jamais de `saved` | idem |
| Sans `saved`, reste « modifié » ? | **non** : `dirty:false` arrive entre 10 ms et 1 s après le `save`, que le stockage réponde 201 ou 500 (essai « stockage en échec ») | **non**, idem ; le titre affiche « test — Enregistré » alors que le stockage a répondu 500 |

« Enregistrer sous » ne demande pas de nom dans le navigateur : si on veut un autre nom, c'est l'hôte qui le demande.

## 4. Même fichier réenregistré deux fois

**Vérifié** (`execute("file.save")` deux fois sans modification entre les deux).

- Les deux renvoient un second `save`, **sans `id`** dans les deux cas : la question « même `id` ou nouveau » n'a pas d'objet.
- PdfCraft : octets identiques (même SHA-256).
- WordCraft : octets différents (6 617 puis 6 620 octets) sans modification du contenu. Cause **non vérifiée**
  (probablement une date ou un numéro de révision dans le paquet DOCX).
- Un enregistrement sur un document non modifié produit quand même un `save` : la sauvegarde automatique ne doit
  déclencher `file.save` que si le document est modifié.

## 5. Gros fichiers

- `ready.file` vaut `false` pour les deux : **vérifié**. Envoyer `{name, file, size}` quand même :
  PdfCraft ignore le fichier avec l'avertissement console « host file test.pdf came as a File; PdfCraft reads bytes only; not opened » ;
  WordCraft ne l'ouvre pas, sans message. Aucun des deux n'envoie `failed`. **Vérifié.**
- Le mode `Blob` n'est donc pas mesurable ; mesures avec `bytes` uniquement (Chrome sans écran, mémoire privée Windows des processus Chrome) :

| | Fichier | Mémoire linéaire wasm avant → après | Processus de rendu (privé) avant → pic → +25 s | Ouvert en |
|---|---|---|---|---|
| PdfCraft | PDF de 100,0 Mo, 50 pages | 30 → 125 Mio | 149 → 356 → 257 Mio | moins de 3 s |
| WordCraft | DOCX de 40,0 Mo (une image PNG de 3 650 × 3 650) | 25 → 367 Mio | 318 → 513 Mio | moins de 3 s |

- La mémoire linéaire du wasm ne redescend pas (c'est le fonctionnement normal de WebAssembly).
- WordCraft occupe déjà environ 320 Mio sans document, PdfCraft environ 150 Mio.
- La limite de 512 Mio côté application n'a **pas** été testée.
- Pour WordCraft, le DOCX de 40 Mo est le plus gros fichier raisonnable fabriqué ici (image non compressible) ;
  un DOCX réel de cette taille serait surtout composé d'images, comme celui-ci.

## 6. `?control` et sauvegarde automatique

| | PdfCraft | WordCraft |
|---|---|---|
| `window.<slug>` sans `?control` | absent (c'est le `<canvas id="pdfcraft">`, sans fonctions) | **présent avec toutes les fonctions** (comme l'annonce son `HOSTING.md`) |
| Avec `?control` | `request`, `execute`, `commands`, `docInspect`, `uiInspect`, `screenshot` | idem |
| Forme de `commands()` | `{commands:[{id,label,menu,shortcut,enabled}]}`, 224 commandes | tableau `[{id,label,location,params,shortcut,enabled}]`, 675 commandes |
| Commande Enregistrer | `file.save` (Enregistrer sous : `file.save_as`) | `file.save` (Enregistrer sous : `file.saveAs`) |
| Retour de `execute("file.save")` | `{"ran":"file.save"}` | `{"bytes":6617,"downloaded":"test.docx"}` |
| Effet | `save` immédiat (≤ 10 ms), aucune boîte de dialogue | idem |

- **Vérifié** : après `execute("file.save")`, la sélection (WordCraft), la page, le zoom, l'outil, le mode
  (PdfCraft) et le focus clavier sont inchangés ; la frappe continue normalement juste après.
- **Vérifié** (navigateur intégré masqué) : un onglet caché ne répond pas : `commands()` a échoué au bout de 30 s
  avec « pdfcraft did not answer ui.commands within 30 s (a hidden tab answers when it is shown again) ».
  Une sauvegarde automatique pilotée par minuterie ne part donc pas quand l'onglet est en arrière-plan.
  Le README précise qu'une requête expirée peut quand même s'exécuter plus tard.
- **Vérifié** : la sauvegarde automatique native de WordCraft (`file.autosave`, interrupteur dans la barre)
  refuse de s'activer dans le navigateur : « L'enregistrement automatique n'est pas disponible dans le navigateur ».
- PdfCraft ne propose pas de commande d'enregistrement automatique (liste `commands()`).

## 7. CSP

**Vérifié** avec les deux applications : ouverture, modification, enregistrement ; pour PdfCraft, OCR
(`ocr.recognize`, option « Forcer l'OCR ») : chargeur de worker demandé deux fois, `models/*.onnx`, `*_loader.js`, `.js`,
`_bg.wasm` chargés sans violation. Le résultat de l'OCR lui-même n'a pas été contrôlé.

Politique de départ : les deux applications ne démarrent pas (pas de `ready` en 25 s) :

```
Executing inline script violates the following Content Security Policy directive 'script-src 'self' 'wasm-unsafe-eval''. Either the 'unsafe-inline' keyword, a hash ('sha256-DcIrCr8IZg9N1yHRr4c+Yz2tU8EO8pojr6RenAIhOCY='), or a nonce ('nonce-...') is required…
Applying inline style violates the following Content Security Policy directive 'default-src 'self''. … a hash ('sha256-LP5wW9+6blEd+MllZJTg1sH5bA+xZIiFY5q+vHTAJNA=') …
```

Cause : `index.html` (généré par trunk) contient un `<script type="module">` et un `<style>` en ligne.

Politique la plus stricte qui fonctionne (les empreintes changent à chaque version : le serveur les calcule
au démarrage depuis `index.html`, mode `CSP=auto` par défaut dans `server.js`) :

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-<script en ligne>';
style-src 'self' 'sha256-<style en ligne>'; worker-src 'self'; img-src 'self'; connect-src 'self';
font-src 'self'; frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none';
object-src 'none'; frame-ancestors 'self'
```

Empreintes pour ces versions : PdfCraft script `sha256-DcIrCr8IZg9N1yHRr4c+Yz2tU8EO8pojr6RenAIhOCY=`, style
`sha256-LP5wW9+6blEd+MllZJTg1sH5bA+xZIiFY5q+vHTAJNA=` ; WordCraft script
`sha256-uT4pEsEr7Qc9nu2h763DNoejMQ9XLCuSl2qptrt2dWg=`, style `sha256-IcBydvQ/LvIHu1Hnj80dBF1niTxNsRLzvcaMNRl+lBg=`.

- `blob:` et `data:` ne sont nécessaires ni pour `worker-src` ni pour `img-src` dans ces scénarios.
- `require-trusted-types-for 'script'` casse l'OCR de PdfCraft : « This document requires 'TrustedScriptURL'
  assignment. The action has been blocked. » (les workers ne démarrent plus, seuls les modèles sont chargés).
  Le reste fonctionne. À ne pas mettre.
- **Non vérifié** : insertion d'image, presse-papiers, impression, polices, glisser-déposer.

## 8. Aiguillage (`handoff`)

**Aucun `handoff` observé**, avec `host {handoff:true}` envoyé. Scénarios essayés :

- PdfCraft : ouvrir un `.docx` → refus local (« Office documents open only in the desktop app ») ;
  `export.docx` → téléchargement du navigateur, pas de `handoff`.
- WordCraft : ouvrir un `.pdf` → refus local (`unsupported format .pdf`).
- Non essayé : « Joindre un fichier » (`edit.attach`), « Insérer des pages depuis un fichier » (`page.insert`),
  « Images » (`insert.picture`) : ils ouvrent le sélecteur de fichiers du navigateur, que l'hôte ne peut pas alimenter.

**Lu** : PdfCraft 0.21.1 n'appelle jamais `post_handoff`. Pas de scénario simple trouvé : l'aiguillage
reste à prévoir mais pas à construire tant qu'une application ne l'émet pas.

## 9. Poids et temps

**Vérifié**, mesuré par le serveur (corps des réponses) avec un cache navigateur vide, sur `localhost` :

| | Zip | Décompressé | wasm brut | Transféré au chargement (Brotli 9 à la volée) | `ready` après `src` de l'iframe |
|---|---|---|---|---|---|
| PdfCraft | 34,4 Mo | 62 Mo | 60,6 Mo | 16,21 Mo (dont wasm 16,19) | 375 à 436 ms |
| WordCraft | 22,5 Mo | 59 Mo | 61,0 Mo | 15,64 Mo (dont wasm 15,61) | 516 à 576 ms |

Compression du wasm, mesurée (taille / temps CPU sur cette machine) :

| | gzip 9 | Brotli 5 | Brotli 9 | Brotli 11 |
|---|---|---|---|---|
| PdfCraft | 21,97 Mo / 1,5 s | 17,23 Mo / 1,2 s | 16,19 Mo / 7,8 s | 13,65 Mo / 149 s |
| WordCraft | 22,56 Mo / 1,4 s | 16,49 Mo / 1,0 s | 15,61 Mo / 5,5 s | 13,10 Mo / 121 s |

- Premier chargement après démarrage du serveur : 6,2 à 6,6 s jusqu'à `ready`, car le serveur compresse le wasm
  à la volée. Il faut **précompresser au build** (Brotli 11 + gzip) et servir les fichiers `.br`/`.gz`.
- OCR de PdfCraft, au premier usage : worker 3,4 Mo (0,82 Mo en Brotli), modèles 12,2 Mo **incompressibles**
  (`.onnx`, gain < 1 %).
- Les temps sur `localhost` ne disent rien du réseau : à 50 Mbit/s, 13 Mo prennent environ 2 s (calcul, non mesuré).

## 10. Différences PdfCraft / WordCraft

| Sujet | PdfCraft 0.21.1 | WordCraft 0.18.1 |
|---|---|---|
| `dirty` après `ready` | non | `dirty:false` spontané |
| `window.<slug>` | seulement avec `?control` | toujours |
| `commands()` | objet `{commands:[…]}`, ids `snake_case` (`file.save_as`) | tableau, ids `camelCase` (`file.saveAs`) |
| Exports | téléchargement du navigateur (contourne l'hôte) | `save` à l'hôte |
| Erreur d'ouverture | notification, lisible par `docInspect().notice` | barre d'état et console |
| Réenregistrement sans modification | octets identiques | octets différents |
| Drapeau `?cpu` | accepté | ignoré (documenté : seulement `?webgl`) |
| Journal console | silencieux | journalise le moteur de rendu, les avertissements egui |
| Mémoire sans document | environ 150 Mio | environ 320 Mio |

## 11. Tests automatiques

**Vérifié** : Chrome sans écran piloté par Playwright charge les deux applications.

- Moteur de rendu observé : WebGPU par défaut (WordCraft journalise `wgpu backend BrowserWebGpu`) ; `?webgl` →
  WebGL ; avec `--disable-gpu` (cas d'une CI sans GPU) les deux démarrent quand même en rendu logiciel
  (« Software rasterizer detected… ANGLE »). `?cpu` fonctionne pour PdfCraft, WordCraft l'ignore.
- Test écrit : `e2e/apps.e2e.mjs` (`npm run test:e2e`), passé en mode sans écran et avec écran (`HEADED=1`) :
  CSP stricte du serveur ; `ready` (`version:"1"`, `appVersion` = version de `apps.json`) ; `open` ; modification
  par `execute` ; **Ctrl+S au clavier** ; `save` stocké (201) ; `dirty:false` ; rechargement de la page hôte ;
  réouverture depuis `GET /api/echo/:id` ; la modification est là ; même SHA-256 ; aucune violation de CSP.
  Le test vérifie aussi l'absence d'`id` : il cassera si une prochaine version en envoie un.
- Un passage du test PdfCraft a échoué une fois (101 s, cause non établie : charge machine ou double compression
  du wasm, corrigée depuis) ; quatre passages suivants ont réussi.
- Le test ignore une application si `vendor/` ou le navigateur manquent (`PW_CHROMIUM` pour choisir le binaire).

## Autres constats

- **Releases** : chaque release publie `SHA256SUMS.txt`, sa signature `SHA256SUMS.txt.asc`, une clé
  `release-signing-key.asc`, et GitHub donne l'empreinte de chaque fichier. `fetch-app.mjs` vérifie
  `SHA256SUMS.txt` **et** l'empreinte GitHub ; la signature GPG n'est **pas** vérifiée.
- Le zip contient un dossier racine `<slug>-web-<version>/`, retiré à la décompression (`stripPrefix` dans `apps.json`).
- Le zip contient `_headers`, `.htaccess`, `README.md`, `HOSTING.md`, licences : servis ou non selon la règle
  « pas de fichier caché » (`.htaccess` → 404). `HOSTING.md` est la doc à jour, plus précise que le README du dépôt.
- PdfCraft accepte `?file=<URL>` pour ouvrir un document au démarrage, et les deux acceptent `?author=` (nom
  des commentaires et suivis de modifications) : utile pour passer le nom du compte.
- `integrity` sur les `<link rel=preload>` : avertissement Chrome sans conséquence.
- `vendor/` est **intact** après tous les essais : `scripts/verify-vendor.mjs` recalcule le SHA-256 de chaque
  fichier et le compare au manifeste écrit à la décompression (45 fichiers, 0 écart).

## Thème des applications (constat du 14/11/2026)

- **Vérifié** (Chrome, système en sombre, page en clair) : l'application dans l'iframe suit `prefers-color-scheme` du
  **système** ; la propriété CSS `color-scheme` posée sur l'iframe par la page hôte n'a aucun effet.
- Les deux applications ont une commande de thème : PdfCraft `view.theme.light` / `.dark` / `.system`, WordCraft
  `view.interfaceTheme {value: "light"|"dark"|"system"}`. **Vérifié** : WordCraft applique le thème du compte via
  `window.wordcraft` (toujours présent), mais refuse la commande tant qu'aucun document n'est ouvert (« Aucun document
  n'est ouvert ») ; la page hôte réessaie. PdfCraft l'applique aussi, mais seulement avec `?control` (non activé par défaut).
- **Décision du 14/11/2026** : la page hôte charge toujours les applications avec `?control`. **Vérifié** : thème du compte
  appliqué à PdfCraft et WordCraft ; sauvegarde automatique par `execute("file.save")` dans les deux (Chrome).
- **Vérifié** : un second `open` envoyé à PdfCraft ouvre le document dans un onglet en arrière-plan ; l'onglet actif
  reste le premier, et `file.save` enregistre l'onglet actif.

## Boîte « Ouvrir », formats et GPU (constats du 14/11/2026)

- **Vérifié** (Chrome, `?control`) : `file.open` (les deux), `page.insert` (PdfCraft), `insert.picture` (WordCraft)
  appellent `click()` sur un `<input type="file">` inséré par `rfd` (`#rfd-overlay`). `accept` relevé :
  PdfCraft `.pdf .png .jpg .jpeg .tif .tiff .gif .bmp .jp2 .j2k .jpx .pcx .txt .text` (multiple pour l'insertion) ;
  WordCraft `.docx .docm .dotx .dotm .doc .dot .odt .ott .fodt .rtf .txt .md .html .htm .mht .mhtml .tex .json .xml`.
- **Vérifié** : remettre des fichiers à cet élément (`DataTransfer` + `change`) les fait ouvrir par l'application ;
  après `cancel`, la boîte se rouvre normalement.
- **Vérifié** : `rfd` insère un `<style>` constant (`sha256-9tSqG2Th9gNn6sbn1ZYMSqakJLznxnsamRDeigez2Mo=`), bloqué par la
  CSP stricte jusqu'à son ajout.
- Pic GPU signalé dans Opera après l'ouverture d'un PDF dans WordCraft : **non reproduit** dans Chrome (0,1 % de GPU sur
  le même parcours, 2000×1040 à 150 %). **Mesuré** sur la machine : le processus GPU d'Opera restait à 59–66 % sur le
  moteur « video codec » (décodage vidéo), sans onglet connecté à Crafty ; Crafty et les applications ne décodent pas de
  vidéo. Cause côté Opera non identifiée. Corrigé par prudence : plus de boucle de 10 min pour appliquer le thème quand
  WordCraft n'a pas de document, et plus aucun envoi d'un format que l'application ne lit pas.

## Nouvelles applications (14/11/2026)

**Vérifié** dans Chrome avec la page hôte réelle (zips contrôlés par `SHA256SUMS.txt` et l'API GitHub, `vendor/` intact) :

| | GridCraft 0.19.1 | DeckCraft 0.18.1 | CadCraft 0.20.1 | FigCraft 0.18.1 |
|---|---|---|---|---|
| wasm brut / Brotli 9 / gzip 9 | 26,3 / 7,3 / 9,7 Mo | 33,2 / 8,7 / 11,9 Mo | 30,9 / 8,7 / 11,4 Mo | 25,5 / 8,4 / 10,5 Mo |
| `ready` (premier chargement, compression à la volée) | 3,6 s | 8,1 s | 4,8 s | 5,7 s |
| `ready` | `version:"1"`, `file:false` | idem | idem | idem |
| Au démarrage en mode hôte | classeur vide | présentation vide | onglet Départ (sans dessin) | accueil (sans document) |
| Boîte « Ouvrir » (`accept`) | xlsx xlsm xls xlsb ods csv tsv txt slk json | deckcraft pptx potx ppsx txt md | dxf dwg shx (multiple) | figcraft fig jam penpot sketch json svg png jpg jpeg webp gif tif tiff |
| Nouveau document, Ctrl+S | `Book1.xlsx`, `saveAs:false` | `Presentation1.deckcraft`, `saveAs:true` | `Drawing1.dxf`, `saveAs:false` | `<nom>.figcraft`, `saveAs:true` |
| Ctrl+S d'un document ouvert par la page | même nom, `saveAs:false` | idem | idem | idem |
| `id` dans `save` | jamais | jamais | jamais | jamais |
| Enregistrement piloté (sauvegarde auto) | `file.save` | `file.save` | `qsave {path: nom}` (sans path : « drawing has no file name yet ») | `ui.key {key:"S", ctrl:true}` (`file.save` : « no path yet », et « no file system » avec un path) |
| Thème | `view.theme {mode}` | `view.dark {on}` (pas de « système ») | `ui.theme.<light/dark/system>` | `view.theme<Light/Dark/System>` |
| Clés de réglages (`localStorage`) | `gridcraft.prefs`, `gridcraft.ui` | aucune (doc : rien n'est gardé) | `cadcraft.profile`, `cadcraft.prefs`, `cadcraft.panel-layout` | aucune relevée |
| Ouverture de la boîte par | `file.open` | `app.openDialog` (`file.open` piloté : « use file.openBytes ») | `ui.open` | bouton « Ouvrir un fichier » |
| CSP stricte | aucune violation | aucune | aucune | aucune |

- Le test `e2e` de chacune passe : nouveau document, Enregistrer sous, nouvelle version, réouverture (contenu vérifié par
  `docInspect`), sauvegarde automatique (une version « auto »), thème clair sur système sombre.
- Licences : dépôts en Apache-2.0 (API GitHub) ; zips livrés avec LICENSE-MIT et LICENSE-APACHE ; FigCraft embarque des polices OFL.
- **Non vérifié** : remise de fichiers par le sélecteur Crafty pour ces quatre (l'interception de la boîte, elle, est vérifiée) ;
  synchronisation des réglages de GridCraft et CadCraft (même mécanisme que PdfCraft, testé sur PdfCraft) ; mémoire ; ouverture de
  DWG, ODS, XLS, PPTX réels ; les formats d'`imports` (enregistrés ensuite sous quel nom ?).

## Applications restantes du catalogue (14/11/2026)

Zips de PhotoCraft, VectorCraft, LightCraft, EffectCraft, DesignCraft, TextureCraft, MaterialCraft, SoundCraft, Craft Anything et
FilmCraft récupérés et vérifiés (SHA-256) ; AniCraft n'a pas de zip web. **Aucune n'est activée** (`enabled: false` dans
`apps.json`). Test dans la page hôte réelle (Chrome) : le pont envoie-t-il `ready` en 40 s ?

| Application | Pont `?host=parent` | Constat (vérifié) |
|---|---|---|
| FilmCraft 0.20.1 | **oui** (`version:"1"`) | Nouveau projet → `Untitled.fcproj`, `saveAs:true`. Boîte Ouvrir par `showOpenFilePicker` (pas de champ fichier : non intercepté aujourd'hui). API différente (`inspect`, `files`, `importFiles`, pas de `docInspect`), pas de commande de thème. Projet enregistré : 1 500 octets, sans le média importé ; la réouverture du projet par la page n'a pas abouti en 2 min. |
| LightCraft 0.21.1 | **oui**, ancienne forme (`version:"0.21.1"`) | Bibliothèque photo gardée dans le stockage du navigateur, `dirty:true` dès le démarrage, pas d'API de pilotage. Une même origine pour tous les comptes = bibliothèque partagée entre comptes d'un même navigateur. Fichiers déjà compressés (`.br`, `.gz`) livrés. |
| VectorCraft 0.24.1 | non | Démarre ; `window.vectorcraft` présent ; Ctrl+O / Ctrl+S sans effet observé. |
| EffectCraft 0.24.1 | non | API présente ; Ouvrir = champ fichier (`.ecproj`) ; `effectcraft-config.json` absent (404) ; base IndexedDB `effectcraft-handles`. |
| DesignCraft 0.20.1 | non | Ouvrir = champ fichier (`.designcraft .idml .indd .indt`) ; Enregistrer = téléchargement `<a download>` (`Untitled-1.designcraft`). |
| TextureCraft 0.6.1 | non | Ouvrir = champ fichier (`.tcraft .glb .gltf .fbx…`) ; Enregistrer = téléchargement (`Material_Ball.tcraft`). |
| MaterialCraft 0.4.1 | non | Ouvrir = champ fichier (`.sbs .mcraft .zip`) ; Ctrl+S sans effet observé. |
| SoundCraft 0.20.1 | non | Ouvrir = champ fichier (`.scraftz .scraft`) ; Ctrl+S sans effet observé. |
| Craft Anything 0.6.1 | non | Démarre ; Ctrl+O / Ctrl+S sans effet observé. |
| PhotoCraft 0.23.1 | — | Ne démarre pas tel que servi : demande `app/snippets/…/inline0.js` (404). Emballage différent (wasm en morceaux, nginx.conf propre). |

- **Collision de réglages** : TextureCraft, MaterialCraft et SoundCraft (au moins) écrivent les clés génériques `ui`, `ui.json`,
  `export_presets` dans le `localStorage` de l'origine commune : elles écrasent leurs réglages entre elles.
- Les applications sans pont pourraient être hébergées par interception (boîte Ouvrir → sélecteur Crafty, téléchargement →
  enregistrement), sans état « modifié », sans sauvegarde automatique ni thème : décision d'architecture à prendre (CLAUDE.md).

## Mode interception (14/11/2026)

**Vérifié** (Chrome, page hôte réelle) :

| | Démarrage (signal `wasmBindings`) | Ouvrir (champ intercepté) | Enregistrer | Réouverture depuis Crafty |
|---|---|---|---|---|
| DesignCraft 0.20.1 | 12–14 s | `.designcraft .idml .indd .indt` | `<a download>` `Untitled-1.designcraft` | dépôt : **oui** (nom conservé) |
| SoundCraft 0.20.1 | 4–5 s | `.scraftz .scraft` | sa boîte « Save Session As » puis `<a download>` (session de 66 Mo, audio compris) | dépôt : **oui** |
| VectorCraft 0.24.1 | 13 s | `.vectorcraft` + ~90 formats | **Ctrl+S tenu par Crafty** : `document.serialize` par l'API (sa boîte « Enregistrer sous » n'apparaît plus) | API `document.open {name, dataBase64}` : **oui** |
| TextureCraft 0.6.1 | 5–25 s | `.tcraft` + modèles 3D | `<a download>` au nom du projet (`Material_Ball.tcraft`) | Ctrl+O simulé → fenêtre de repli de rfd remplie : **oui** (calque masqué retrouvé) ; sa boîte d'accueil reste ouverte |
| MaterialCraft 0.4.1 | 4 s | `.sbs .mcraft .zip` | 1er : sa boîte « Save package » (format `.mcraft`, Download) ; ensuite téléchargement direct au nom du fichier | Ctrl+O simulé : **oui** (« Opened Mat.mcraft ») |
| EffectCraft 0.24.1 | API avant l'interface (~15 s) | `.ecproj` | **Ctrl+S tenu par Crafty** : `file.saveAs {path}` dans son système de fichiers en mémoire puis `readFile` (son propre téléchargement est ignoré) | `addFile(url, nom)` + `file.open {path}` : **oui** |
| Craft Anything 0.6.1 | 3 s | tout fichier (`accept` vide) | rien (lecture seule) | dépôt : **oui** (type, taille, SHA-256 affichés) |
| SolidCraft 0.41.0 (tangency-labs ; 0.44.1 depuis le 17/11/2026, test e2e repassé : enregistrer, rouvrir, Ouvrir de l'application) | 25 s, 2–3 s ensuite (service worker) | `.sc` + STEP, 3MF, STL, OBJ, glTF, DXF, SVG… | `showSaveFilePicker` capté | Ctrl+O simulé → `showOpenFilePicker` : **oui** (cube retrouvé, 2ᵉ version au Ctrl+S) |

**Corrigé le 14/11/2026 (vérifié)** :

- `showSaveFilePicker` / `showOpenFilePicker` interceptés : wasm-bindgen vérifie `instanceof` dans le contexte de l'iframe. Une poignée
  ordinaire, ou une `Promise` créée par la page hôte (autre contexte), était refusée et l'application attendait une réponse qui ne
  venait jamais (SolidCraft : « no answer from the file dialog »). Les objets rendus héritent maintenant des prototypes de l'iframe
  (`FileSystemFileHandle`, `FileSystemWritableFileStream`) et les fonctions rendent des `Promise` de l'iframe.
- Sans geste de l'utilisateur, rfd n'appelle pas `click()` : il affiche sa fenêtre HTML de repli (`#rfd-overlay`). La page hôte y remet
  le fichier et clique « Ok ». Une application occupée (TextureCraft calcule ses textures) met les touches en attente puis les traite
  d'un coup (six fenêtres empilées) : chaque essai attend que ses images s'enchaînent (≥ 7 images/s).
- Fichier remis à un champ : 300 ms de délai (SolidCraft branche son écouteur juste après `click()`).

**MailCraft** (`UCS-Care-Group/mailcraft`, active ; **0.13.0 depuis le 17/11/2026**) :

- **0.13.0 démarre** (plus de panique) ; même interface, même clé `mailcraft.mailbox.v1` (écrite au premier changement, pas pour
  la boîte d'exemple intacte) ; import d'un `.eml` depuis le sélecteur Crafty et export des contacts capté : **vérifiés** (test e2e,
  qui échoue bien sur la 0.12.0). Nouveaux : import d'un `.pst` (déclaré dans `imports`, **non essayé** faute de fichier) et d'un
  dossier de boîtes mbox (sélection de dossier : le sélecteur Crafty ne le remplace pas, boîte du navigateur). « Enregistrer la
  boîte aux lettres sous » ne télécharge toujours rien. JMAP : `window.mailcraftJmap` permettrait à l'hôte de fournir les comptes.

- **0.12.0 panique au démarrage** (« time not implemented on this platform », `std::time` en WebAssembly), avec ou sans CSP,
  2 s après le lancement : défaut de l'application. **0.11.1 épinglée**, démarre (boîte d'exemple).
- Import `.eml .mbox .mbx .ics .ical .vcf .vcard` et ouverture `.mailcraft .json` : sélecteur Crafty, **vérifié**. Exports `.vcf`, `.ics`,
  `.mbox` : captés et rangés, **vérifié**. « Enregistrer la boîte aux lettres sous » (`.mailcraft`) : **aucun téléchargement**, même
  chargé directement hors de Crafty (vérifié) : la boîte ne peut donc pas être rangée dans Crafty.
- La boîte vit dans le stockage du navigateur (texte affiché par l'application) : **commune à tous les comptes** d'un même navigateur.
  JMAP (seul serveur possible dans le navigateur) demande `connect-src` vers le serveur de messagerie et du CORS chez lui.

**SolidCraft** (`tangency-labs/solidcraft`, wasm de 167 Mo, 37 Mo compressé à la volée) : un **service worker** (`sw.js`, portée
`/apps/solidcraft/`) garde la version et la relance hors ligne ; il vérifie `build.json` et suit un 404 (accès retiré). Ses
« Récents » (`/disk/…`, `/upload/…`) et sa base `solidcraft-disk-handles` sont **communs aux comptes** d'un navigateur (les poignées
interceptées ne s'y enregistrent pas : « could not be cloned »). API `window.solidcraft` (642 commandes, `document.inspect` donne un vrai
`dirty`, `file.save`) : sauvegarde automatique possible, pas encore branchée.

**Stockage du navigateur par application (relevé du 15/11/2026, profil neuf, action typique puis 40 s)** :

| Application | Données (suivent le compte : `data`) | Réglages seulement |
|---|---|---|
| MailCraft | `localStorage` `mailcraft.mailbox.v1` : **toute la boîte** (29 Ko pour l'exemple ; limitée par le quota `localStorage` de l'origine, ~5 Mo partagés) | `mailcraft.ui.v1` |
| EffectCraft | OPFS `effectcraft/config%2Fsession.ecproj` (~750 Ko), `session.json`, `shortcuts.json`, écrits ~10 s après une modification ; `session.lock` effacé, pas copié ; IndexedDB `effectcraft-handles` (poignées, non copiables) | — (cache d'images `effectcraft-cache/` et service worker de 76 Mo : non copiés) |
| SolidCraft | OPFS `recovery.sc`, `recovery.json` (récupération après plantage) ; IndexedDB `solidcraft-disk-handles` (poignées) | `solidcraft.prefs` (49 Ko, récents compris) |
| WordCraft | IndexedDB `wordcraft` (table `fonts`, vide au relevé) | `wordcraft.ui` |
| PdfCraft, GridCraft, CadCraft, TextureCraft, MaterialCraft | — | clés déjà relevées ; TextureCraft et MaterialCraft : `ui`, `ui.json`, `export_presets` génériques |
| VectorCraft, DesignCraft, SoundCraft, DeckCraft, FigCraft, Craft Anything | rien d'écrit | — |

`egui_memory_ron` (dispositions de fenêtres) est commun à toutes les applications egui.

**Vérifié** (Chrome, base temporaire) : session EffectCraft de A effacée du navigateur à la déconnexion (verrou compris), B ne la
voit pas sur ce navigateur, A la retrouve sur un autre (test e2e) ; boîte MailCraft : un e-mail importé par A depuis Crafty n'est pas
chez B et revient chez A sur un autre navigateur (essai scripté). **Non vérifié** : polices WordCraft, récupération SolidCraft.
Limites : jusqu'à 30 s de changements perdus si l'onglet est tué ; deux appareils du même compte en même temps : le dernier envoi gagne.

- Les téléchargements révoquent souvent l'URL `blob:` juste après le clic : `URL.createObjectURL` est suivi pour garder le Blob.
- Les octets venus de l'iframe sont d'un autre royaume JavaScript : `instanceof ArrayBuffer` échoue, copie nécessaire.
- Un Ctrl+O simulé n'est pris que si le canvas a le focus (attribut `tabindex` posé à l'exécution).
- **Vérifié** : en mode pont, l'export Word de PdfCraft est capté et rangé à côté du document (plus de téléchargement).
- **Batterie e2e du 14/11/2026 soir** (26 tests, 6 nouvelles applications comprises) : une passe entièrement verte, puis une passe à
  25/26 (DesignCraft non démarré, ci-dessous). Les tests d'interception se lancent aussi seuls (`--test-name-pattern`).
  Le 15/11 (27 tests, sélection multiple comprise) : 26/27, DesignCraft encore non démarré : il échoue désormais dans 3 batteries
  sur 4 (jamais seul). À creuser : il passe après SoundCraft et avant VectorCraft, tous lourds en CPU.
- **Instable, cause non établie** : DesignCraft n'a pas démarré (aucun signal en 60 puis 150 s) dans 2 batteries complètes
  sur 6 (les deux dernières, après relèvement des délais, sont entièrement vertes) ; il démarre à chaque essai isolé. Diagnostic automatique ajouté au test (capture + état).

## PhotoCraft, FilmCraft, LightCraft activées (17/11/2026)

Toutes vérifiées dans Chrome (page hôte réelle, CSP stricte, tests e2e dédiés qui passent).

**PhotoCraft 0.23.1** (interception, pas de pont ni d'API ; `window.wasmBindings` du module de démarrage) :
- **Pourquoi elle ne démarrait pas** : défaut de son zip. `app/photocraft-web.js` importe `./snippets/eframe-…/inline0.js`, donc
  `app/snippets/…`, alors que le zip ne livre `snippets/` qu'à la racine (404). Corrigé sans toucher à `vendor/` : `alias`
  `{"app/snippets/": "snippets/"}` dans `apps.json`. Seul autre 404 : `fonts/manifest.txt`, facultatif d'après sa doc.
- Démarre en 2 à 3 s. Ctrl+S enregistre en **PSD** (`Untitled-1.psd`, 209 Ko pour 1920 × 1080 vide) : `extensions: ["psd", "pcraft"]`.
  Sa boîte Ouvrir (`multiple`) accepte 69 formats (relevés dans `imports`). Réouverture par dépôt, Ouvrir → sélecteur Crafty,
  état « peut-être modifié » : **vérifiés** (test d'interception commun). Réglages : `photocraft.preferences`.

**FilmCraft 0.20.1** (pont `?host=parent`, API `window.filmcraft` : `execute`, `files`, `inspect`, `importFiles`…) :
- Prête en 14 s. Son Importer passe par `showOpenFilePicker` **sans filtre de format** → sélecteur Crafty (tous les fichiers).
- Un projet `.fcproj` ne contient **pas** ses médias : il les référence par `"path": "/files/<nom>"` (nom du fichier reçu).
  Réouvert seul : boîte « Lier les médias », médias « Introuvable ». **Médias envoyés par le pont avant le projet** (comme un dépôt) :
  FilmCraft les range à `/files/<nom>` et les trouve à l'ouverture (`media.findMissing` vide, séquence du projet active) :
  **vérifié**, y compris un média déplacé hors du dossier du projet. `control.projectMedia` + `GET /api/files?name=`.
- Sauvegarde automatique par `file.save` : **vérifiée**. Thème : aucune commande (`view.theme` absent) → non suivi.
- Commandes : `project.select {items}` puis `file.newSequenceFromClip` ; `request()` ne connaît pas les noms de commandes.
- **Export H.264 (MP4) impossible dans la version web 0.20.1** (vérifié le 21/11/2026, aussi dans sa propre page, sans Crafty
  ni CSP) : `export failed: encode: invalid configuration: cannot build the 1-thread pool: operation not supported on this
  platform`, quel que soit le réglage (profil, débit, intra, audio, MXF H.264). C'est le préréglage par défaut (« Match Source »).
  Défaut connu : storytold/filmcraft#4635 (ouvert, « in progress » ; 0.20.1 est la dernière version). HEVC et AV1 : indisponibles
  sur le web. **Marchent** dans sa propre page : ProRes et Motion JPEG (`.mov`), GIF, séquences PNG (un fichier par image), WAV
  (DNxHR et APV annoncés disponibles, non essayés). Dans Crafty : Motion JPEG essayé, arrivé par `filmcraft:save`
  (`saveAs:false`) et rangé à côté du document. À revérifier à la prochaine version.

**LightCraft 0.21.1** (interception ; son pont n'a pas de sens sans document : `dirty:true` permanent) :
- API `window.lightcraft.command(nom, json)` posée après l'init du wasm : la page hôte la reconnaît (prête en 7 à 10 s au lieu
  du repli de 90 s sur le canvas). Pas de `engine.commands` dans la version web.
- Import (Ctrl+Maj+I, champ fichier, 36 formats dont RAW) → sélecteur Crafty : **vérifié**.
- **Export** : la version web exige un « dossier » (un simple nom : « Choose an export folder first. » sinon), puis télécharge →
  capté et rangé dans Crafty : **vérifié** (`app.export {dir}` ; le bouton de sa boîte marche une fois « Dossier » rempli).
- Bibliothèque dans l'OPFS de l'origine : `library/` (catalogue), `originals/` (photos importées), `thumbs/` (aperçus).
  `data` : les deux premiers suivent le compte, `thumbs/` est effacé. **Vérifié** : envoyée au serveur, effacée à la déconnexion,
  invisible pour B, retrouvée par A sur un autre navigateur. Limite : instantané entier (512 Mio au plus), renvoyé à chaque
  changement ; les originaux importés depuis Crafty y sont comptés une seconde fois dans le quota.
- `<link rel="icon" href="data:,">` de son `index.html` : refusé par la CSP (`img-src 'self'`), sans effet.

## Mises à jour du 21/12/2026

Chaque nouvelle version stable a été téléchargée par `update-app.mjs <slug> <tag>`, avec le SHA-256 vérifié deux fois
(digest de l'API GitHub et `SHA256SUMS.txt`), puis soumise aux tests e2e de son application. On passe le tag explicitement :
`fetch-app.mjs` prend sinon la première release qui a un zip web, nightly comprise.

**Épinglées (tests e2e passés)** : GridCraft 0.20.0, DeckCraft 0.20.0, CadCraft 0.22.1, FigCraft 0.21.0, PhotoCraft 0.24.6,
LightCraft 0.23.0, DesignCraft 0.23.0, SoundCraft 0.21.0, Craft Anything 0.7.0, SolidCraft 0.68.0, VectorCraft 0.26.0
(toujours en interception), EffectCraft 0.27.0 (au second essai : le premier a échoué sur le même test, sans écart observé
ensuite avec 0.24.1), et trois versions qui demandaient d'adapter le test ou le registre :
- **FilmCraft 0.21.1** : l'API valide désormais les paramètres, si bien que `file.import` sans `paths` est refusé au lieu d'ouvrir la
  boîte d'import. Le test passe par Ctrl+I, ce que fait l'utilisateur.
- **MaterialCraft 0.5.0** : sa boîte « Home » s'ouvre à chaque chargement, même après un fichier déposé, et les touches
  **simulées** (Ctrl+O, Échap) n'ont plus d'effet. Les vraies touches marchent (Ctrl+S ouvre « Save package », maintenant centrée).
  La réouverture passe donc par le fichier déposé (`control.open: "drop"`, vérifié : « Opened … .mcraft ») au lieu de `"keys"`.
  Le test ferme « Home » à chaque chargement (`onReady`).
- **MailCraft 0.17.1** : le volet « Ouvrir et exporter » a de nouvelles entrées, et « Exporter les contacts » est passé à y = 817.
  La 0.18.0 publie sa version web en `.tar.gz` (`mailcraft-web-0.18.0.tar.gz`), que `fetch-app.mjs` ne lit pas : restée en 0.17.1.

**Non épinglées (restées à l'ancienne version)** :
- **PdfCraft 0.23.2** : `window.pdfcraft` ne répond qu'au rafraîchissement suivant de l'application. Sans geste de l'utilisateur,
  `commands()`, `docInspect()` et `execute()` dépassent 30 s (« did not answer … within 30 s »), avec ou sans fenêtre, onglet
  visible. Avec la souris qui bouge, la réponse arrive en moins de 250 ms. Un `pointermove`, `mousemove`, `wheel`, `resize`, `focus`
  ou `visibilitychange` simulé ne réveille rien ; seul un redimensionnement réel de l'iframe le fait. La sauvegarde automatique
  et le thème du compte, qui passent par cette API, attendraient donc un mouvement de souris. WordCraft 0.21.0 répond normalement :
  ce défaut est propre à PdfCraft.
- **WordCraft 0.21.0** : les commandes de l'API marchent (`file.save` envoie bien `save` et la version est stockée). Mais dans
  l'iframe, l'éditeur ne prend plus le clavier : après un vrai clic sur la page, `uiInspect().focused` reste `false`, la frappe
  et Ctrl+S sont sans effet, et son champ de saisie caché reste en (0, 0) au lieu de suivre le curseur. En 0.18.1, sur le même
  banc (Playwright, avec et sans fenêtre), le clic donne le focus à ce champ. Cause non trouvée, à revérifier à la main dans un
  vrai navigateur.
- **TextureCraft 0.7.4** : plus de boîte d'accueil ni de projet d'exemple chargé. « Open Sample Project » ouvre une boîte de
  choix de fichier, et « New Project » exige un maillage 3D. Le test n'a plus de document de départ sans maillage d'essai.

## Non vérifié

- Firefox et Safari.
- Limite de 512 Mio et coupure du nom à 255 caractères.
- Résultat réel de l'OCR (le traitement démarre, la sortie n'a pas été lue).
- Comportement dans un vrai déploiement HTTPS derrière Traefik et Cloudflare (tout s'est fait en `http://localhost`).
- Signature GPG des releases.
- Code source de WordCraft (seul celui de PdfCraft a été lu pour le pont).
