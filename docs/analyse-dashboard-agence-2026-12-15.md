# Analyse du dashboard agence — 15 décembre 2026

Légende : **[L]** lu dans le code · **[N]** non vérifié (aucun parcours connecté exécuté, pas de staging).
Périmètre : `/agency` (espace de travail), `/agency/tracking/*`, routes `api/agencies/[id]/*`, `api/stats/agency/*`, `api/agency/tracking/*`. Aucune modification de code.

## 1. Architecture

Une page serveur (`app/(app)/agency/page.tsx`) valide la session, prend **la première agence** du compte (`auth.agencyIds[0]`) et calcule côté serveur `tracking.read` et les 5 droits de contrat. Elle rend `AgencyWorkspace` (977 lignes) : la section active vient de l'URL (`?section=`), donc rechargement, partage et « Précédent » fonctionnent. Le suivi GPS est un écran séparé (`/agency/tracking`).

## 2. Menus (13 sections + 2 conditionnelles) [L]

| Groupe | Section | Contenu |
|---|---|---|
| Pilotage | Vue d'ensemble | KPI (à traiter, disponibles, confirmées, revenus), agenda départs/retours, état de la flotte, activité récente, actions prioritaires et rapides |
| | Réservations | liste filtrée (statut dans l'URL), recherche, tri, pagination ; fiche : **accepter, refuser (motif obligatoire), proposer un véhicule alternatif** ; temps réel sur `bookings` |
| | Départs et retours | onglets, **procédure de remise du véhicule** (`handover`) |
| | Calendrier et disponibilités | calendrier par véhicule, blocage de dates |
| | Statistiques | calculées en base (`agency_analytics_report`), comparées à la période précédente, occupation et revenu par véhicule, **export Excel** |
| Flotte | Voitures / Motos | listes séparées avec compteurs, ajout/modification (formulaire de 1236 lignes), photos |
| | Suivi GPS *(si `tracking.read`)* | carte, boîtiers, trajets, historique, alertes, zones, paramètres, accès support |
| | Ajouter un véhicule | formulaire |
| | Forfait et capacité | formule, tarif, renouvellement, statut, paiements, demande de changement de palier, quotas voitures/motos indépendants |
| Agence | Clients | liste avec recherche |
| | Documents et contrats *(si `contracts.read`)* | modèles, génération, signature, archivage |
| | Revenus locatifs | transactions, **export Excel** (aucune commission : modèle par abonnement) |
| | Équipe et permissions | membres, invitations, rôles, révocation, historique des droits, onglet « Locataires » avec dossier |
| | Paramètres agence | identité, coordonnées, horaires, livraison aéroport/port, politique d'annulation, remises longue durée, logo, mon compte |

## 3. Droits et rôles

Matrice base de données (`role_permissions`) [L] :

| Permission | agency_admin | agency_manager | agency_agent | viewer |
|---|:-:|:-:|:-:|:-:|
| bookings.read / manage | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | ✓ / — |
| vehicles.read / manage | ✓ / ✓ | ✓ / ✓ | ✓ / — | ✓ / — |
| customers.read | ✓ | ✓ | ✓ | — |
| reports.read (Statistiques, Revenus, Forfait) | ✓ | ✓ | — | — |
| members.read / invite | ✓ / ✓ | ✓ / ✓ | — | — |
| members.update_role / revoke | ✓ | — | — | — |
| agencies.update (Paramètres) | ✓ | — | — | — |
| tracking.* / contracts.* | voir `roles.ts` : GPS réservé admin + manager ; contrats : agent et manager lisent/génèrent/signent, seul l'admin gère/archive | | | |

Côté API, chaque route d'agence passe par `requireAgencyPermissionApi` avec la bonne permission (35 routes relues) : **la sécurité est correcte**.

## 4. Constats

| # | Gravité | Constat | Pourquoi c'est un problème |
|---|---|---|---|
| 1 | Moyenne | **Menus non filtrés par permission** : les 13 sections s'affichent pour tous. Un `viewer` voit Statistiques, Revenus, Équipe, Paramètres ; un `agency_agent` voit Revenus et Statistiques ; un `agency_manager` voit le formulaire Paramètres alors qu'il n'a pas `agencies.update`. | L'API répond 403 : l'utilisateur voit des écrans d'erreur ou un formulaire qu'il ne peut pas enregistrer. Seuls GPS et Contrats sont masqués correctement. |
| 2 | Moyenne | **Deux systèmes de rôles en parallèle** : l'interface décide des boutons avec l'ancien `profile.role` (`AGENCY_OWNER / MANAGER / STAFF`, `canManageAgencyFleet`), alors que la base décide avec `agency_admin / manager / agent / viewer`. | Risque de dérive : un bouton visible alors que la base refuse, ou l'inverse (ex. un `agency_agent` n'a pas `vehicles.manage` en base ; l'interface dépend du rôle historique). À aligner sur les permissions réelles. |
| 3 | Moyenne | **Une seule agence par compte** : `auth.agencyIds[0]`. `agencyMemberships` existe côté profil mais aucun sélecteur d'agence. | Un gérant de deux agences n'accède qu'à la première. |
| 4 | Basse | **Doublon « Clients » / « Équipe › Locataires »** : deux listes de clients avec deux droits différents (`customers.read` des deux côtés) et deux écrans différents. | Confusion, double maintenance. Garder une seule entrée. |
| 5 | Basse | **Paiements d'abonnement** visibles dans « Forfait » ; « Revenus locatifs » (revenus de l'agence) et « Forfait » (ce que l'agence paie à ClickDrive) sont proches par le nom. | Libellés à clarifier (« Mes revenus » / « Mon abonnement »). |
| 6 | Basse | `AgencyAccessPanel.tsx` : styles Tailwind en ligne sur des lignes de plus de 500 caractères, et pas les composants partagés `shell/*` utilisés ailleurs. | Lisibilité et cohérence du design ; non fonctionnel. |
| 7 | Basse | `AgencyWorkspace` (977 lignes, ~40 états) et `VehicleFormModal` (1236) concentrent trop de logique. | Régressions plus probables à chaque ajout. |
| 8 | Info | Pas de **notifications persistantes**, pas de **journal d'activité de l'agence** hors historique des droits, pas d'**export des réservations/clients** (seuls Finances et Statistiques exportent). | Fonctionnalités absentes, pas des défauts. |
| 9 | Info | Suivi GPS complet côté plateforme mais **aucun boîtier réel validé** (doc `gps-tracking.md`) ; Flespi répond 501. | À afficher comme « bêta » ou à réserver aux agences équipées. |
| 10 | Info | Aucun parcours connecté (admin, manager, agent, viewer) n'a été exécuté dans un navigateur. | **[N]** : tout ce qui précède est une analyse de code. |

## 5. Ce qui est bien fait

- Isolation par agence et permissions fines vérifiées à trois niveaux (menu GPS/contrats, API, base).
- Section et filtre dans l'URL, temps réel sur les réservations, compteur « à traiter » calculé côté serveur sans limite de période.
- Accessibilité soignée (lien d'évitement, `role="tablist"`, libellés, états de chargement annoncés), fenêtres de confirmation pour les actions destructives, exports Excel chargés à la demande.
- Quotas de véhicules indépendants voitures/motos, visibles dans « Forfait et capacité ».

## 6. Recommandations (ordre conseillé)

1. Filtrer les menus par permission (un `viewer` : Vue d'ensemble, Réservations, Départs, Calendrier, Flotte en lecture ; sans Statistiques/Revenus/Équipe/Paramètres) en passant les droits calculés côté serveur, comme pour GPS et contrats.
2. Remplacer `canEditFleet` / `canActOnBookings` par les permissions réelles (`vehicles.manage`, `bookings.manage`) fournies par le serveur.
3. Masquer le bouton « Enregistrer » des Paramètres sans `agencies.update` (lecture seule).
4. Ajouter un sélecteur d'agence pour les comptes multi-agences.
5. Fusionner « Clients » et « Locataires » ; renommer « Revenus locatifs » et « Forfait et capacité ».
6. Découper `AgencyWorkspace` (un hook par section) et aligner `AgencyAccessPanel` sur les composants `shell/*`.
7. Exécuter les parcours des 4 rôles sur un staging (prérequis déjà noté dans l'audit complet).
