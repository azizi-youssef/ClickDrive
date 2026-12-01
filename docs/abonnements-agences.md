# Abonnements des agences : fonctionnement et exploitation

Mis en place le 01/12/2026 (migration `20261201000100_subscription_lifecycle_and_payments.sql`).
Modèle : aucune commission, l'agence paie un abonnement mensuel selon la taille de sa flotte et encaisse seule ses locations.

## Grille

| Formule | Véhicules | Prix / mois |
|---|---|---|
| Starter | 1 à 15 | 300 MAD |
| Pro | 16 à 25 | 400 MAD |
| Flotte Business | 26 à 35 | 500 MAD |
| Concession Premium (`unlimited`) | 36 à 45 | 600 MAD |

Source unique : la table `subscription_plans`. `DEFAULT_SUBSCRIPTION_PLANS` (service) ne sert que d'affichage de secours.
Au-delà de 45 véhicules : limite sur mesure (`custom_vehicle_limit`) fixée par l'administration sur devis.
Les textes des formules ne promettent que des fonctions existantes (retirés le 01/12 : accès API / ERP, multi-agences,
export comptable automatisé / proforma, badge « concessionnaire officiel », visibilité marketplace « garantie »).
Restent des engagements humains, à confirmer par l'équipe : assistance prioritaire 7j/7, interlocuteur dédié.
La « mise en avant prioritaire » du plan Pro n'existe pas : le classement du catalogue ne dépend pas de la formule.

## Cycle de vie (tâche quotidienne)

`process_subscription_lifecycle()` : échéance dépassée → `PAST_DUE` (délai de grâce 7 jours, la capacité de la formule est conservée)
→ `EXPIRED` (capacité = palier déduit de la flotte). `auto_renew = false` → `CANCELLED` à l'échéance. Un essai (`TRIAL`) terminé → `EXPIRED`.
Chaque changement est écrit dans `audit_logs` (`SUBSCRIPTION_*`).

Relances par e-mail (`subscription_reminder_candidates`) : J-7, J-1, retard, expiration, une seule fois par agence, type et échéance
(`subscription_reminders`). Récapitulatif quotidien à l'équipe (`CONTACT_INBOX_EMAIL`).

**Mise en service : la tâche ne fait que SIMULER tant que `SUBSCRIPTION_LIFECYCLE_ENABLED` n'est pas `true`.**
Les abonnements existants n'ont jamais été échus automatiquement : leur échéance est souvent dépassée.
1. Déployer la migration et la route `/api/cron/subscriptions` ; secrets GitHub `CLICKDRIVE_APP_URL` et `CRON_SECRET` (déjà utilisés par les relances de réservation).
2. Lancer le workflow « Échéances des abonnements » à la main : la réponse JSON donne le nombre d'abonnements qui basculeraient.
3. Page Admin > Finance > Abonnements, filtre « À surveiller » : enregistrer les paiements reçus (« Gérer » > « Enregistrer un paiement »).
4. Définir `SUBSCRIPTION_LIFECYCLE_ENABLED=true` côté hébergeur. Les relances partent dès le passage suivant.

## Opérations de l'administration

Toutes passent par `PATCH /api/admin/subscriptions` → `admin_manage_subscription()` (une transaction : contrôle de la flotte,
registre, audit) : `record_payment` (référence obligatoire, 1 à 12 mois), `change_plan` (motif obligatoire, flotte contrôlée),
`start_trial` (1 à 90 jours), `set_custom_limit` (jamais sous la flotte actuelle), `cancel` (motif), `set_auto_renew`.
Le changement direct sans trace (ancien `updateAgencyPlan`) a été supprimé.

Demande de l'agence : `subscription_change_requests` → validation par `admin_decide_plan_change()` ; la référence du paiement est
désormais exigée par la base, et chaque validation écrit une ligne dans `subscription_payments`.

## Registre des paiements

`subscription_payments` : une ligne par règlement (`RENEWAL`, `PLAN_CHANGE`) ou régularisation à 0 (`ADJUSTMENT`), avec période couverte,
référence, administrateur et note. Lecture : plateforme (`agencies.read`) et agence concernée ; écriture par le serveur uniquement.
Un montant > 0 sans référence est refusé par la base. Visible dans Admin > Finance et, pour l'agence, dans son espace Abonnement.

## Non couvert (décisions à prendre)

- Aucun effet sur la visibilité publique d'une agence en impayé (seule la capacité d'ajout est limitée).
- Pas de facture / reçu PDF ; pas de paiement en ligne (virement manuel).
- Relances WhatsApp : e-mail seulement (un modèle Meta approuvé serait nécessaire).
