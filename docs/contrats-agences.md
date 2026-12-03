# Contrats de location multi-agences : architecture et état d'avancement

Module en cours de construction par phases (début : 02/12/2026). Principe : **chaque agence garde son propre contrat**
(texte, mise en page, clauses) ; ClickDrive fournit l'infrastructure : import, remplissage automatique des champs, PDF,
impression, suivi de la signature physique et archivage sécurisé. Aucune signature électronique obligatoire.

## État d'avancement

| Phase | Contenu | État |
|---|---|---|
| 0 | Audit du dépôt, plan, plan de migration | Fait |
| 1 | Schéma, droits, stockage privé, machine à états, tests d'isolation | **Fait** (migrations `20261202000100/200/300`, `src/tests/db/contracts.spec.ts`) |
| 2 | Téléversement, validation (extension, signature réelle, taille, structure), versions de modèles | **Fait** (migration `20261202000400`, `lib/contracts/`, routes `/api/agencies/[id]/contracts/templates`) |
| 3 | Moteur de champs (liste blanche de chemins) et personnalisation de base | **Fait** (migration `20261203000100`, `lib/contracts/{fields,engine,customization,contract-data,configuration.service}.ts`) |
| 4 | Adaptateurs DOCX, PDF AcroForm, PDF par surimpression | **Fait** (`lib/contracts/adapters/`, `renderer.ts`, `generated-validation.ts`) |
| 5 | Génération idempotente, aperçu, empreinte SHA-256, stockage | **Fait** (migration `20261204000100`, `lib/contracts/{generation,contracts}.service.ts`, routes `/api/agencies/[id]/contracts`) |
| 6 | Intégration réservation, complétion des informations client par lien signé | **Fait** (migration `20261205000100`, `lib/contracts/customer-info*.ts`, `automation.ts`, page `/contrat/[reference]`) |
| 7 | Écrans agence, impression, dépôt du contrat signé, annulation et archivage | **Fait** (`lib/contracts/{signature,render-preview}.service.ts`, `components/contracts/`, section « Documents et contrats ») |
| 8 | Tests de sécurité multi-agences, durcissement des chemins, build de production, rapport final | **Fait** (migration `20261206000100`, `tests/db/contracts-security.spec.ts`, `lib/contracts/{signature.service,security-static}.spec.ts`) |

## Phase 2 : dépôt et versions des modèles

**Validation** (`lib/contracts/file-validation.ts`, sur les octets du fichier, jamais sur le seul type annoncé) :
taille (4 Mo : limite de corps de requête de l'hébergeur), nom nettoyé, extension `.docx` / `.pdf` uniquement, signature binaire réelle,
cohérence extension / signature / type déclaré.
- **DOCX** : répertoire ZIP lu sans décompresser (nombre d'entrées, tailles, ratio de compression, chemins absolus ou `..`, chiffrement, doublons),
  macros, objets OLE / ActiveX, relations externes dangereuses (modèle attaché, image distante, objet), DTD / entités XML. Variables `{{...}}` repérées.
- **PDF** : chargement complet (intégrité), chiffrement, 50 pages maximum, JavaScript, lancement d'application, fichier joint, XFA, champs AcroForm
  (type `PDF_ACROFORM` s'il y a des champs à remplir, sinon `PDF_OVERLAY`), format non A4 et PDF numérisé probable signalés (aucun OCR).

**Routes** (contracts.read pour les lectures, contracts.manage pour les écritures ; origine contrôlée, limitation de débit par utilisateur) :

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/agencies/:id/contracts/templates` | Modèles et versions (lecture sous RLS) |
| POST | `/api/agencies/:id/contracts/templates` | Nouveau modèle + version 1 (multipart : `file`, `name`, `vehicleType`, `language`) |
| POST | `.../templates/:templateId/versions` | Nouvelle version en brouillon (multipart : `file`, `changeSummary?`) |
| POST | `.../templates/:templateId/actions` | `finalize`, `activate`, `deactivate`, `archive`, `discard_draft` |
| GET | `.../templates/:templateId/versions/:versionId/original` | Lien temporaire de 60 s vers le document d'origine |

Le fichier est déposé dans le bucket privé avant l'enregistrement (fonctions SQL `contract_template_create`, `contract_template_add_version`,
`contract_template_archive`, `contract_template_discard_draft`) et supprimé si l'enregistrement échoue. Le chemin du fichier est imposé par la base
(`templates/{agence}/{modèle}/{version}/original`). Un seul brouillon à la fois par modèle ; une version finalisée n'est jamais supprimée.

Dépendances ajoutées : `pdf-lib` (analyse PDF, puis remplissage aux phases 4 et 5) et `fflate` (déclaré directement ; il était déjà présent via jsPDF).

Limitations de la phase 2 : documents limités à 4 Mo (un envoi par lien signé vers le stockage serait nécessaire au-delà) ; aucune analyse antivirus ;
aucun écran (phase 7).

## Phase 3 : moteur de champs et personnalisation

**Registre** (`lib/contracts/fields.ts`) : 32 chemins sources en liste blanche (`agency.*`, `customer.*`, `vehicle.*`, `booking.*`). La résolution se fait par
recherche exacte dans une `Map` : `__proto__`, `constructor`, un chemin imbriqué ou une donnée interne (commission, documents) sont « inconnus ». Les champs
d'identité et de contact du client sont marqués `sensitive` (masqués dans les aperçus).

**Moteur** (`engine.ts`) : formats par type (texte / majuscules, date numérique / longue, montant en DH / nombre, durée en jours), dans la langue du modèle,
chiffres latins. Une donnée absente reste **vide et signalée** (obligatoire ou non) : aucune valeur par défaut, jamais d'IA. Valeurs assainies (contrôles,
surcharges bidirectionnelles, accolades) : une valeur saisie par un client ne peut pas injecter de variable. Une clé qui porte le nom d'un chemin ClickDrive
ne peut désigner que ce chemin. Une variable inconnue n'est jamais évaluée.

**Données du contrat** (`contract-data.ts`) : construites depuis des sources relues en base par le serveur (agence, réservation, véhicule, informations client
complémentaires), uniquement avec les champs du registre. Les coordonnées saisies dans la personnalisation priment sur le profil de l'agence ; les mentions
légales (RC, ICE, patente) viennent uniquement de la personnalisation.

**Personnalisation** (`customization.ts`, colonne `customization_config`) : niveau 1 (coordonnées, mentions légales, logo) et niveau 2 (visibilité et caractère
obligatoire des champs, sections facultatives, zones de signature, informations supplémentaires). Les clauses sont dans `contract_clauses` ; leurs variables
`{{…}}` sont validées contre la liste blanche. Modifier le texte d'une clause d'origine exige une confirmation explicite, inscrite par la base (acteur et date).
Le document d'origine n'est jamais modifié.

| Méthode | Route | Rôle |
|---|---|---|
| GET | `.../versions/:versionId/configuration` | Correspondances, clauses, personnalisation, registre des champs (contracts.read) |
| PUT | `.../versions/:versionId/configuration` | Remplace la configuration d'un **brouillon** (contracts.manage) ; fonction SQL `contract_version_save_configuration` |
| POST | `.../versions/:versionId/preview` | Résolution des champs pour une réservation réelle de l'agence : renseignés, manquants, obligatoires manquants (contracts.generate) ; données sensibles masquées |

**Finalisation** : avant de figer une version, le serveur relit le document d'origine (empreinte vérifiée) et refuse si une variable du DOCX est inconnue,
si un champ AcroForm cité n'existe pas, si une position dépasse le nombre de pages, si une clause cite une variable inconnue ou si un réglage de champ est orphelin.

Limitations : pas d'extraction automatique des clauses d'origine d'un document (les clauses `ORIGINAL` doivent être saisies) ; le remplissage effectif
des documents et le rendu PDF sont à la phase 4 et 5 ; aucun écran (phase 7).

## Phase 4 : adaptateurs de document

| Adaptateur | Fichier | Rôle |
|---|---|---|
| DocxTemplateAdapter | `adapters/docx.adapter.ts` | Remplit les variables `{{…}}` d'un DOCX (corps, en-têtes, variable coupée en plusieurs blocs) avec `docxtemplater` + `pizzip`. Résolveur écrit ici : `Object.hasOwn` sur les valeurs préparées, jamais de parcours de propriétés (`constructor`, `__proto__` : vide + rapporté). Texte échappé en XML, retours à la ligne conservés, sections facultatives `{{#section}}…{{/section}}`, liste `{{#clauses}}`. Le document d'origine n'est jamais modifié. |
| PdfAcroFormAdapter | `adapters/pdf-acroform.adapter.ts` | Remplit champs texte et listes (la valeur doit exister parmi les choix), puis **aplatit** le formulaire. Cases, radios, boutons et signatures ne sont pas remplis (rapportés). |
| PdfOverlayAdapter | `adapters/pdf-overlay.adapter.ts` | Écrit le texte dans une boîte (coin supérieur gauche, en points depuis le haut de la page) : alignement, plusieurs lignes, mot trop long coupé, débordement `error` / `shrink` (jusqu'à 6 pt) / `truncate`. Boîte hors page, page pivotée ou absente : rapporté. |
| Pages de clauses | `adapters/clause-pages.ts` | Clauses configurées ajoutées en pages A4 « Conditions complémentaires » à la fin d'un PDF (pages d'origine intactes). |
| Conversion DOCX → PDF | `adapters/pdf-renderer.ts` | Client du service Gotenberg / LibreOffice : adresse uniquement depuis l'environnement, https obligatoire en production, nom de fichier fixe, aucune redirection, délai de 45 s, réponse bornée et vérifiée (`%PDF-`). |
| ContractValidator | `generated-validation.ts` | Contrôle du PDF généré : en-tête, chargement complet, non chiffré, 1 à 80 pages, aucun contenu actif ; empreinte SHA-256. |
| Orchestrateur | `renderer.ts` | DOCX → DOCX rempli, puis PDF si le service est configuré, sinon `DOCX_ONLY` (jamais présenté comme un PDF). PDF → remplissage + clauses + contrôle. Les `issues` de remplissage sont rendues avec le résultat : l'appelant refuse la génération s'il y en a. |

**Variables d'environnement** : `CONTRACT_PDF_RENDERER_URL` (ex. `https://renderer.exemple.ma`), `CONTRACT_PDF_RENDERER_TOKEN` (facultatif, envoyé en
`Authorization: Bearer` : proxy d'authentification devant Gotenberg). Le service reçoit le DOCX rempli, donc des données personnelles : il doit être exploité
par la plateforme, joignable en https, sans journalisation des fichiers.

**Texte non latin dans un PDF.** Les PDF sont remplis avec la police standard Helvetica : latin usuel (français, accents, œ, €) accepté ; **arabe et lettres
latines étendues rares refusés** avec un message clair (jamais remplacés par des « ? »). Pour l'arabe, le modèle DOCX est la voie prise en charge : la mise en
forme (lettres liées, sens droite-à-gauche) est assurée par le moteur de conversion. Embarquer une police Unicode dans les PDF est une évolution possible
(`@pdf-lib/fontkit` + police sous licence libre), non réalisée : pdf-lib ne gère pas l'ordre bidirectionnel.

Limitations : aucune route ne génère encore de contrat (phase 5) ; le rendu réel DOCX → PDF n'a pas été testé contre un vrai Gotenberg (tests avec réponse simulée) ;
les zones de signature de la personnalisation sont validées mais laissées vides (la signature est physique).

## Phase 5 : génération, aperçu et téléchargement

**Chaîne de génération** (`generation.service.ts`, une seule résolution de données partagée avec l'aperçu : `prepareResolution`) :
1. contrat relu en base ; il doit appartenir à l'agence de l'URL (sinon « introuvable ») ;
2. résolution des champs sur les sources de confiance (réservation, véhicule, agence, informations client complémentaires) ;
3. champ obligatoire manquant : rien n'est généré, le contrat reste (ou repasse) en `PENDING_CUSTOMER_INFO` avec la liste des champs ;
4. transition atomique `READY_FOR_GENERATION → GENERATING` avec l'**instantané** des valeurs du document (une seule génération à la fois : la seconde reçoit 409) ;
5. rendu (adaptateurs de la phase 4) ; tout problème de remplissage bloque ; contrôle du document ;
6. dépôt privé sous `generated/{agence}/{réservation}/{contrat}/contract-{n}.pdf` (`n` = compteur de génération : **jamais d'écrasement**) ;
7. transition `GENERATING → GENERATED` avec chemin, taille et empreinte SHA-256 ; événement et audit dans la même transaction.

**Échec** à partir de l'étape 4 : fichier déposé supprimé, contrat ramené à `READY_FOR_GENERATION` avec un code d'erreur court
(`FILL_ISSUES`, `RENDERER_UNAVAILABLE`, `STORAGE_UNAVAILABLE`…), aucun détail interne ni donnée personnelle ; nouvelle tentative sans doublon.
Une génération restée bloquée (processus interrompu) est reprise après 10 minutes (`contract_reset_stale_generation`), jamais pendant une génération récente.

**Idempotence** : création (`contract_create_for_booking`, un contrat vivant par réservation, clé `Idempotency-Key` facultative) ; génération (un contrat
déjà généré n'est pas regénéré sans `regenerate` explicite ; jamais une fois signé, archivé ou annulé).

**Modèle Word sans service de conversion** : le DOCX rempli est enregistré comme tel (`contract-{n}.docx`, téléchargement seulement) ; il n'est jamais présenté comme un PDF.

| Méthode | Route | Droit | Rôle |
|---|---|---|---|
| GET | `/api/agencies/:id/contracts` | contracts.read | Liste (filtres `bookingId`, `status`, `limit`) ; lecture sous RLS, sans l'instantané |
| POST | `/api/agencies/:id/contracts` | contracts.generate | Crée / retrouve le contrat d'une réservation de l'agence (`{ bookingId, language? }`) |
| GET | `/api/agencies/:id/contracts/:contractId` | contracts.read | Détail + événements (sans donnée d'identité) |
| POST | `.../:contractId/actions` | contracts.generate | `evaluate`, `generate`, `regenerate`, `mark_review`, `mark_ready_for_signature` |
| GET | `.../:contractId/file?disposition=inline\|attachment` | contracts.read | Lien temporaire de 60 s vers le contrat généré (aperçu / impression / téléchargement) |

La signature, l'annulation et l'archivage (droits `contracts.sign` et `contracts.archive`) viennent avec la phase 7.

Limitations : pas d'écran (phase 7) ; la complétion des informations client par le client lui-même arrive à la phase 6 (aujourd'hui, `contract_customer_details`
n'est alimentée par aucune route) ; le rendu DOCX → PDF n'est testé qu'avec un service simulé.

## Phase 6 : intégration à la réservation et informations client

**Cycle** (adapté à la machine à états existante, sans la modifier : l'étape « informations requises » est un état du CONTRAT, pas de la réservation) :

```
réservation acceptée par l'agence
  → contrat créé (modèle actif choisi par la règle explicite) → données vérifiées
  → informations manquantes demandées au client par e-mail (lien signé)   [PENDING_CUSTOMER_INFO]
  → le client complète (ou l'agence à sa place)                            → [READY_FOR_GENERATION]
  → l'agence génère, relit, prépare la signature
```

**Automatisation à l'acceptation** (`automation.ts`, appelée après la réponse HTTP par `POST /api/bookings/[reference]/status`) : crée le contrat, vérifie
les données et, si besoin, envoie la demande au client. Elle **ne génère jamais** le document (l'agence relit et génère), et un échec n'affecte jamais
l'acceptation de la réservation. Sans modèle actif (agence qui n'utilise pas encore les contrats), elle ne fait rien, sans erreur.

**Champs collectés** (liste fermée, `customer-info-fields.ts`) : n° de passeport, adresse, date de délivrance et catégorie du permis (table
`contract_customer_details`) ; CIN, n° de permis, date de naissance, expiration du permis, pays (colonnes de la réservation, **renseignées seulement si vides,
jamais écrasées**). Seuls les champs **obligatoires du modèle qui manquent réellement** sont demandés ; nom, téléphone, e-mail, agence, véhicule et réservation ne se
saisissent jamais ici. Validations : formats (passeport, CIN, permis), dates réelles, délivrance du permis pas dans le futur, majeur (18 ans révolus) et
100 ans maximum, **permis valable jusqu'à la restitution du véhicule**. Aucune pièce d'identité en image.

**Accès du client** (sans compte) : lien signé HMAC « contract » (30 jours), vérifié à la lecture de la page et à chaque envoi ; un lien invalide, expiré,
d'un autre usage (suivi, avis) ou une référence inconnue donnent la **même réponse 403** (aucune fuite sur l'existence d'un dossier). Origine contrôlée,
limitation de débit par IP, corps borné. La page ne montre que les **libellés** des champs demandés, jamais une valeur déjà enregistrée.

| Méthode | Route | Accès | Rôle |
|---|---|---|---|
| GET | `/api/contracts/customer-info/:reference?exp&sig` | lien signé | Champs demandés (libellés) |
| POST | `/api/contracts/customer-info/:reference` | lien signé | Saisie `{ exp, sig, values }` ; seuls les champs demandés sont acceptés |
| GET | `/api/agencies/:id/contracts/:contractId/customer-info` | contracts.generate | Champs demandés vus par l'agence |
| PUT | `/api/agencies/:id/contracts/:contractId/customer-info` | contracts.generate | L'agence saisit à la place du client |
| POST | `.../:contractId/actions` `{ "action": "request_customer_info" }` | contracts.generate | (Re)envoie l'e-mail au client (10 minutes minimum entre deux envois) |

**Base** : `contract_submit_customer_info` (saisie client ou agence ; refus si le contrat n'est plus en attente ou prêt ; traçabilité `provided_by` / `provided_at` ;
événement et audit **sans aucune valeur d'identité**), `contract_log_event` (liste fermée), `contract_set_missing_fields` (acteur « système » accepté).
Après chaque saisie, le serveur réévalue : le contrat passe à « prêt pour la génération » quand plus rien d'obligatoire ne manque.

**Textes** : page et e-mail en français, anglais et arabe (lecture droite-à-gauche) selon la langue de la réservation ; espagnol, allemand et néerlandais reçoivent l'anglais.

Limitations : pas de relance WhatsApp (e-mail seulement : un client sans e-mail réel — adresse de substitution `…@clickdrive.ma` — n'est pas joignable par ce canal, l'agence saisit alors à sa place) ;
pas encore d'écran agence (phase 7) ; pas de contrôle automatique d'une pièce d'identité (les valeurs saisies ne sont pas vérifiées auprès d'une source officielle).

## Phase 7 : écrans agence, signature physique, annulation

**Endpoints ajoutés** (origine contrôlée sur les écritures, limitation de débit par utilisateur, réponses `no-store`) :

| Méthode | Route | Droit | Rôle |
|---|---|---|---|
| POST | `/api/agencies/:id/contracts/:contractId/signed` (multipart `file` + `confirmed=true`) | contracts.sign | Dépose le PDF signé et passe le contrat à SIGNÉ (une transaction SQL) |
| POST | `.../:contractId/lifecycle` `{ action: "void", reason }` ou `{ action: "archive" }` | contracts.archive | Annulation motivée / archivage d'un contrat signé |
| GET | `.../:contractId/document?kind=generated\|signed&download=0\|1` | contracts.read | Octets du document servis par l'application (même origine) pour l'aperçu et l'impression |
| POST | `.../templates/:templateId/versions/:versionId/render-preview` `{ bookingId }` | contracts.generate | Rendu d'essai complet sur une réservation réelle, **sans rien enregistrer** ; 422 + liste des champs non imprimables |

**Règles** : le contrat n'est « signé » qu'avec un PDF contrôlé (jamais exécutable ni chiffré) **et** la confirmation explicite ; un contrat signé ou archivé n'est jamais remplacé (409) ;
l'annulation exige un motif (3 caractères), conserve fichiers et historique ; un nouveau contrat peut ensuite être créé. Un fichier orphelin d'une tentative interrompue est nettoyé, jamais un fichier d'un contrat signé.
Le document est relu côté serveur après vérification du droit et du chemin (dossier de l'agence et du contrat) ; aucune URL permanente n'est émise.

**Écrans** : section « Documents et contrats » (visible avec contracts.read) : liste des modèles et versions, assistant d'import en 7 étapes (document, informations, analyse, champs, clauses et identité, aperçu, finalisation),
éditeur de correspondances en deux panneaux (variables Word, champs de formulaire PDF, positions avec carte des emplacements), aperçu avec navigation de page, zoom et impression, activation / désactivation / archivage / abandon d'un brouillon.
Dans le détail d'une réservation : carte « Contrat de location » (état, champs manquants, demande au client, génération, relecture, prêt pour la signature, dépôt du signé, annulation, archivage, historique).
Les boutons suivent les droits de la session (calculés côté serveur) ; l'API et la base revérifient chaque action.

Limitations : l'aperçu utilise le lecteur PDF du navigateur (la page et le zoom passent par le fragment d'adresse ; l'impression depuis le cadre peut être refusée par certains navigateurs : repli par ouverture dans un onglet) ;
le document signé doit être un PDF (pas de conversion d'image) ; la carte des emplacements montre des rectangles sur une page A4 et non le document d'origine ; l'éditeur ne gère pas encore la visibilité par champ, les sections facultatives, les zones de signature
ni les informations supplémentaires (ils restent conservés tels quels à l'enregistrement) ; interface en français seulement ; non vérifié dans un navigateur avec un compte réel (tests de composants uniquement).

## Modèle de données (phase 1)

| Table | Rôle |
|---|---|
| `agency_contract_templates` | Un modèle par agence, type de véhicule (`CAR`/`MOTORCYCLE`) et langue ; statut `DRAFT/ACTIVE/INACTIVE/ARCHIVED`. **Un seul actif** par agence + type + langue (index unique partiel). |
| `agency_contract_template_versions` | Versions numérotées. Brouillon modifiable (`finalized_at` NULL) puis **immuable** à la finalisation. Le fichier d'origine (chemin, SHA-256, taille, format) n'est jamais modifiable. |
| `agency_contract_field_mappings` | Champs mappés (`source_path` limité à `agency|customer|vehicle|booking.<champ>`), immuables avec la version finalisée. |
| `contract_clauses` | Clauses d'une version. Modifier le contenu d'une clause d'origine exige une confirmation tracée (`content_modified` + confirmateur + date). |
| `contract_customer_details` | Informations client absentes de la réservation (passeport, adresse, date et catégorie du permis). **Aucun accès par session**, serveur seulement. |
| `contracts` | Un contrat « vivant » par réservation (index unique partiel). Référence la **version exacte** du modèle ; conserve les instantanés (données, mappings, personnalisation), les empreintes SHA-256 et les fichiers généré / signé. Jamais supprimé. |
| `contract_events` | Journal en ajout seul (aucune donnée d'identité dans les métadonnées). |

Clés composites `(id, agency_id)` : une réservation, un modèle ou une version d'une autre agence ne peut pas être liée à un contrat,
même par une écriture directe.

## Droits

`contracts.read`, `contracts.manage`, `contracts.generate`, `contracts.sign`, `contracts.archive`.

| Rôle | read | manage | generate | sign | archive |
|---|:---:|:---:|:---:|:---:|:---:|
| agency_admin | ✓ | ✓ | ✓ | ✓ | ✓ |
| agency_manager | ✓ | — | ✓ | ✓ | — |
| agency_agent | ✓ | — | ✓ | ✓ | — |
| viewer | — | — | — | — | — |
| super_admin | — | — | — | — | — |

Le **Super Admin n'a aucun accès implicite** (comme le suivi GPS) : `has_agency_permission` l'exclut pour `contracts.*`.
Un accès de support autorisé et journalisé reste à concevoir si le besoin se confirme. Miroir TypeScript :
`CONTRACT_PERMISSIONS` et `AGENCY_ROLE_CONTRACT_PERMISSIONS` (`packages/shared/src/roles.ts`), vérifié par test contre la base.

Les sessions utilisateur n'ont que la lecture (RLS par permission) ; contrats : toutes les colonnes **sauf** `contract_data_snapshot`.
Toute écriture passe par des fonctions SQL réservées au serveur (`service_role`) qui **revérifient l'acteur** sur l'agence dérivée de
l'enregistrement (`user_has_agency_permission`) et écrivent événement ou audit dans la même transaction.

## Sélection du modèle

1. Modèle **actif** de l'agence pour le type de véhicule de la réservation et la langue du client (`customer_locale`, français par défaut) ;
2. à défaut, l'**unique** modèle actif du type de véhicule (repli signalé : `ONLY_ACTIVE`) ;
3. plusieurs candidats dans d'autres langues : `ambiguous_template`, l'agence doit trancher ; aucun : `no_template`.

Jamais de choix arbitraire, jamais le modèle d'une autre agence.

## Cycle de vie du contrat (distinct du statut de la réservation)

```
PENDING_CUSTOMER_INFO → READY_FOR_GENERATION → GENERATING → GENERATED → UNDER_REVIEW
  → READY_FOR_SIGNATURE → SIGNED → ARCHIVED          (VOIDED : avant génération ou après GENERATED)
```

- `GENERATING → READY_FOR_GENERATION` : échec de génération, code d'erreur court conservé, nouvelle tentative possible sans doublon.
- Régénération avant signature : depuis `GENERATED`, `UNDER_REVIEW` ou `READY_FOR_SIGNATURE` ; l'empreinte précédente est consignée.
- `SIGNED` exige le fichier signé (chemin sous `signed/{agence}/{réservation}/{contrat}/`, SHA-256) et `contracts.sign`. Générer ou télécharger ne signe rien.
- Après signature : aucune régénération, aucun remplacement de fichier, aucune réécriture des données (déclencheurs) ; seuls `ARCHIVED` et `VOIDED` (avec motif) restent possibles.
- Remplacement : annuler (`VOIDED`, motif, `contracts.archive`) puis créer un nouveau contrat ; l'ancien est conservé.
- La réservation n'est pas modifiée : le contrat est éligible pour les statuts `APPROVED`, `CONFIRMED`, `READY_FOR_PICKUP`, `ACTIVE`.

## Stockage

Bucket privé `clickdrive-contracts` (PDF et DOCX, 20 Mo). Chemins : `templates/{agence}/{modèle}/{version}/original`,
`generated/{agence}/{réservation}/{contrat}/contract-{n}.pdf`, `signed/{agence}/{réservation}/{contrat}/signed-contract.pdf`.
Une politique de lecture indépendante (`can_read_contract_object`) exige `contracts.read` sur l'agence du chemin ; aucune politique d'écriture
(le serveur dépose, ne remplace jamais un document signé). Accès navigateur : URL signées de courte durée uniquement.

## Décisions prises pour la suite

- Rendu DOCX → PDF : service Gotenberg / LibreOffice externe, configuré par `CONTRACT_PDF_RENDERER_URL` (Vercel ne peut pas l'exécuter).
  Sans lui, les DOCX sont remplis mais livrés en DOCX ; les PDF AcroForm et par surimpression n'en ont pas besoin.
- Dépendances finalement retenues : `pdf-lib`, `docxtemplater`, `pizzip`, `fflate`. `pdfjs-dist` et `@pdf-lib/fontkit` n'ont **pas** été ajoutés (aperçu par le lecteur du navigateur ; pas de police embarquée).
- Le module d'images de docxtemplater est payant : le logo dans un DOCX passe par le texte ou par le moteur de rendu, pas par ce module.
- Arabe : pdf-lib ne fait ni chaînage des lettres ni ordre droite-à-gauche ; traitement par police embarquée + mise en forme dédiée ou par le moteur de rendu.

## Phase 8 : sécurité multi-agences et durcissement

**Matrice par acteur** (`tests/db/contracts-security.spec.ts`, PostgreSQL réel) : pour les 7 acteurs (administrateur, responsable, agent, lecteur, membre révoqué, administrateur d'une autre agence, Super Admin)
et les trois décisions sensibles (générer, signer, annuler), le résultat doit coïncider exactement avec la matrice de droits partagée ; un refus ne change ni l'état, ni le fichier, ni la signature.
S'y ajoutent : fichier signé hors du dossier du contrat (autre agence, autre contrat, autre dossier, `..`, caractères inattendus) refusé, double signature et état périmé refusés avec conservation du premier fichier,
contrat annulé non signable, acteur « système » limité aux transitions automatiques.

**Durcissement** : migration `20261206000100` — contraintes `CHECK` sur `generated_file_path` et `signed_file_path` (alphabet restreint, ni `..`, ni `//`). Le test a montré qu'un chemin du type `…/{contrat}/../../autre` passait la vérification de dossier : désormais refusé par la table.

**Service** (`signature.service.spec.ts`, 16 tests) : agence étrangère = « introuvable » sans dépôt ni transition ; confirmation explicite ; DOCX et faux PDF refusés ; fichier déposé supprimé si la base refuse ; stockage en panne = 503 neutre sans détail interne ;
chemin enregistré hors du dossier jamais lu.

**Garde-fous statiques** (`security-static.spec.ts`, 34 tests) : chaque méthode de chaque route de contrats est déclarée avec son droit (une route ajoutée sans déclaration fait échouer le test), garde commune, origine contrôlée sur les écritures,
aucun `agencyId` lu dans un corps de requête ; composants client sans module serveur ni clé de service ; aucun `console.*` recevant des valeurs client ; aucune URL publique de stockage ; liens temporaires ≤ 120 s.

## Rapport d'ingénierie final

### Architecture
Next.js (BFF) + Supabase. Le navigateur ne parle jamais au stockage ni à la base pour écrire : routes `/api/agencies/[id]/contracts/**` → services (`lib/contracts/`) → fonctions SQL `SECURITY DEFINER` qui revérifient l'acteur sur l'agence de l'enregistrement.
Lectures sous RLS (session) ; écritures par `service_role` via ces fonctions. Documents : bucket privé, aucune URL permanente. Un modèle appartient à une agence, ses versions finalisées et les contrats générés sont immuables.

### Migrations (à appliquer dans l'ordre, staging puis production)
`20261201000100` (abonnements, hors contrats) · `20261202000100` cœur · `…000200` stockage · `…000300` fonctions · `…000400` dépôt de modèles · `20261203000100` configuration de version · `20261204000100` aides à la génération · `20261205000100` informations client · `20261206000100` durcissement des chemins.

### Endpoints
Voir les tableaux des phases 2, 5, 6 et 7 ; la liste exhaustive et le droit de chacun sont verrouillés par `security-static.spec.ts`. Public : `GET/POST /api/contracts/customer-info/[reference]` (lien signé, débit limité) et page `/contrat/[reference]`.

### Droits
`contracts.read` · `contracts.manage` (modèles) · `contracts.generate` (créer, générer, relire, saisir pour le client) · `contracts.sign` · `contracts.archive` (annuler, archiver). Matrice par rôle dans `packages/shared/src/roles.ts` (miroir contrôlé par un test en base). Le Super Admin n'a aucun droit de contrat implicite.

### Dépendances ajoutées
`pdf-lib` 1.17.1, `docxtemplater` 3.71.1, `pizzip` 3.3.0, `fflate` 0.8.3.

### Configuration et déploiement
1. Appliquer les migrations ci-dessus ; vérifier que le bucket `clickdrive-contracts` est **privé**.
2. Variables : `CONTRACT_PDF_RENDERER_URL` (service Gotenberg ; sans lui les modèles Word sont livrés en Word) et `CONTRACT_PDF_RENDERER_TOKEN` (facultatif). Les clés Supabase existantes suffisent.
3. Vérifier les paramètres d'e-mail existants (demande d'informations au client) : le lien signé envoyé au client reprend l'adresse du site depuis laquelle l'agence déclenche la demande.
4. Attribuer les droits de contrat aux rôles voulus via l'équipe de l'agence.

### Vérifications finales
Typecheck : 0 erreur · lint : 0 erreur · tests unitaires : 1692 · tests base (PostgreSQL réel) : 346 · build de production : réussi.

### Limitations et points manuels
- Conversion Word → PDF testée uniquement avec un convertisseur simulé : à valider avec un vrai Gotenberg.
- Arabe non pris en charge dans les PDF produits (police Helvetica) ; refusé explicitement plutôt que mal imprimé.
- Fichiers limités à 4 Mo (limite de corps de requête de l'hébergement) ; document signé en PDF uniquement.
- Page client en français, anglais et arabe (espagnol, allemand, néerlandais : anglais) ; pas de relance WhatsApp ; pas d'extraction automatique des clauses du document d'origine.
- L'éditeur n'expose pas la visibilité par champ, les sections facultatives, les zones de signature ni les informations supplémentaires (conservées telles quelles).
- Migrations non appliquées sur Supabase distant ; interface non vérifiée dans un navigateur avec un compte réel ; pas de test de bout en bout navigateur.
- Test existant `AgencyWorkspace` « 90d » instable entre minuit et ~1 h (passe avec `TZ=UTC`), sans lien avec les contrats.
- Pas d'accès de support Super Admin aux contrats (volontaire).

## Durcissement avant production (migration `20261207000100`)

| Risque | Mesure |
|---|---|
| **Incohérence DOCX / PDF** | La génération d'un modèle Word est **refusée** (409 `RENDERER_NOT_CONFIGURED`) sans `CONTRACT_PDF_RENDERER_URL`, avant tout verrouillage. `CONTRACT_ALLOW_DOCX_OUTPUT=true` (développement) rétablit l'ancien comportement. |
| **Génération lente écrasant la suivante** | Jeton de verrouillage = `generation_count`. `contract_complete_generation` et `contract_abort_generation` n'agissent que si le compteur est encore celui de l'appelant (sinon `stale_generation`, 409) et exigent un fichier `contract-{n}.pdf\|docx` de ce numéro. |
| **Fichiers sans ligne / lignes sans fichier** | `contract_storage_reconciliation()` (lecture seule) + tâche quotidienne `/api/cron/contracts-reconcile` : supprime les fichiers `generated/` orphelins de plus de 24 h si `CONTRACTS_RECONCILE_ENABLED=true` (simulation sinon) ; signale seulement les pièces `signed/`, les modèles orphelins et les fichiers manquants (le workflow échoue dans ce dernier cas). |
| **Données personnelles dans l'instantané** | `contract_data_snapshot` n'est lisible par aucune session (test SQL) et, depuis la version 2, les champs sensibles du client y sont remplacés par un marqueur. Les instantanés de version 1 déjà enregistrés restent à purger. |
| **Permissions des routes documentaires** | Droit déclaré par route dans `security-static.spec.ts` ; les liens vers le document généré et le modèle vérifient en plus que le chemin est dans le dossier de l'agence. |
| **Accès inter-agences** | Tests SQL (`contracts.spec.ts`, `contracts-security.spec.ts`) ; fonctions de fin, d'abandon et de réconciliation réservées à `service_role`. |

## Fiabilité (migration `20261208000100`)

| Besoin | État |
|---|---|
| **File de génération asynchrone** | Actions `generate_async` / `regenerate_async` (réponse 202) : la demande est mise en file (`contract_generation_jobs`), puis le travailleur `/api/cron/contracts-worker` (workflow `contracts-worker.yml`, toutes les 5 min, au mieux) la réserve avec un bail de 3 min (`FOR UPDATE SKIP LOCKED`) et appelle la génération existante. Panne transitoire (convertisseur, stockage, base) : jusqu'à 4 tentatives avec délai croissant, puis `DEAD` ; erreur de règle (modèle invalide, champs manquants) : `FAILED` sans reprise. Bail expiré : la demande repart en file. Les actions synchrones `generate` / `regenerate` restent disponibles ; l'interface n'utilise pas encore la file. |
| **Idempotence** | Au plus une demande active par contrat ; l'en-tête `Idempotency-Key` (8-120 caractères) rejoue la même demande, quel que soit son état ; un contrat déjà généré sans `regenerate` ne crée rien ; une fin de tentative rejouée est sans effet ; la création du contrat (`idempotency_key`) et le jeton de verrouillage de la génération complètent le dispositif. |
| **Versionnement des modèles et clauses** | Déjà en place avant cette migration, sans changement : chaque modèle a des versions immuables une fois finalisées (champs et clauses figés par déclencheurs), un contrat garde sa `template_version_id` et les instantanés des correspondances et de la personnalisation. |
| **Historique détaillé** | `contract_events` (append-only) reçoit `GENERATION_QUEUED`, `GENERATION_STARTED`, `GENERATION_RETRY_SCHEDULED`, `GENERATION_SUCCEEDED`, `GENERATION_FAILED`, `GENERATION_ABANDONED` avec demande, tentative, durée et code d'erreur (jamais de donnée d'identité). L'action `jobs` liste les demandes d'un contrat. |
| **Métriques et alertes** | `contract_reliability_metrics()` + `/api/cron/contracts-metrics` (workflow `contracts-metrics.yml`, toutes les 30 min) : la tâche échoue, donc GitHub alerte, si : demande en attente > 15 min (`QUEUE_STALLED`), demande abandonnée (`DEAD_JOBS`), contrat en `GENERATING` > 15 min (`STUCK_GENERATING`), > 50 % d'échecs sur 24 h avec au moins 5 demandes (`HIGH_FAILURE_RATE`), p95 > 45 s (`SLOW_GENERATION`). Pas d'envoi vers un outil externe (Sentry, e-mail) : à brancher selon l'outil choisi. |
