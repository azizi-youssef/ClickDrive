# Procédure de déploiement ClickDrive (staging puis production)

Statut au 9 décembre 2026 : **procédure rédigée, jamais exécutée.** Aucune étape n'a été jouée sur un staging ni sur la production. À valider une première fois sur staging avant tout usage en production.

Règles : jamais de commit ni de fusion automatique sur `main` · jamais de migration appliquée sans vérification et autorisation explicite · jamais de modification directe de la base de production · aucune clé `service_role` hors du serveur.

## 0. Prérequis (bloquants)

1. `GO_NO_GO_CHECKLIST.md` : tous les critères « staging » à PASS.
2. Le staging de `STAGING_SETUP.md` existe et le préflight donne 0 FAIL.
3. Sauvegarde de production fraîche (§3).
4. Fenêtre de déploiement hors heures de pointe ; une personne disponible 24 h pour surveiller.

## 1. Du code à la fusion

1. Branche de travail → pull request vers `main` (jamais de poussée directe). La branche actuelle `hardening/phase2` contient la Phase 1 et la Phase 2 en un seul commit (`d103437`) : le découper en commits lisibles avant fusion est recommandé (routes/ISR ; migrations ; proxy/limiteur ; uploads ; pagination/SQL ; cache ; observabilité ; CI/CD ; tests et docs).
2. La CI (`ci.yml › quality`) doit passer : audit, règles de migrations, lint, types, tests unitaires, tests de base sur PostgreSQL neuf, legacy, couverture, build.
3. Relecture par une personne autre que l'auteur ; fusion **manuelle** par squash.

## 2. Staging

1. Fusion sur `main` → le job `staging` aperçoit puis applique les migrations sur le projet **staging**, puis lance les E2E (si les secrets existent).
2. `node frontend/scripts/staging-preflight.mjs` → 0 FAIL.
3. Parcours manuel (checklist §« Staging » de `GO_NO_GO_CHECKLIST.md`) ; relever les identifiants `x-request-id` des erreurs éventuelles.
4. Tester les 6 tâches planifiées à la main (protocole de `E2E_VALIDATION_REPORT.md` §3).
5. Mesurer : `node frontend/scripts/measure-ttfb.mjs --base https://staging.<domaine>` et les `EXPLAIN (ANALYZE, BUFFERS)` de `PERFORMANCE_BASELINE.md` §2.
6. Rester **au moins 24 h** sur staging avec trafic de test ; lire les journaux (`api.request` lents, `cron.run` en échec, 5xx).

## 3. Sauvegardes avant la production

| Quoi | Comment | Remarque |
|---|---|---|
| Base | sauvegarde du tableau de bord Supabase (Database › Backups) **et** export logique : `npx supabase db dump --db-url "<URL de connexion production>" -f backup-AAAAMMJJ.sql` | la fréquence et la restauration à un instant donné dépendent du **plan Supabase** : non vérifié ici |
| Storage (photos, contrats, logos) | **non inclus** dans la sauvegarde de base ; copie des buckets `clickdrive-contracts`, `vehicles`, `klickdrive-agency-logos`, `klickdrive-profile-avatars` | à organiser (script de copie ou politique de rétention) : **NOT TESTED** |
| Variables d'environnement | export de la liste des noms (sans valeurs) depuis Vercel | pour reconstituer l'environnement |
| Déploiement actuel | noter l'identifiant du déploiement Vercel en cours (cible du retour arrière) | |

Test de restauration : restaurer la sauvegarde **dans un projet de test** et vérifier qu'elle se charge. Une sauvegarde jamais restaurée n'est pas une sauvegarde : **NOT TESTED**.

## 4. Production — ordre des opérations

1. **Migrations d'abord** (elles sont additives et compatibles avec l'ancien code) : Actions › « Migrations de production (manuel) », branche `main`, `apply` **désactivé** → lire l'aperçu : liste attendue pour ce lot `20261210000100`, `20261210000200`, `20261210000300`, `20261211000100` (et toute migration antérieure non encore appliquée : l'état réel de l'hébergé est **inconnu**, à vérifier d'abord dans Database › Migrations).
2. Relancer avec `apply` activé et `confirm` = `APPLY-PRODUCTION` ; un relecteur de l'environnement `production` approuve. Hors heures de pointe : `CREATE INDEX` verrouille brièvement les écritures de la table (petites tables : sans conséquence ; sinon `CONCURRENTLY` à la main).
3. Recharger le schéma de l'API : `notify pgrst, 'reload schema';`.
4. Contrôles SQL de `STAGING_SETUP.md` §2 (politiques, index, buckets, droits de la fonction d'annuaire).
5. **Déploiement Vercel** de `main` vers la production.
6. Contrôles immédiats : `/api/health` (200, `databaseMs`), `/` et `/cgv` (6 langues), connexion des 3 rôles, une demande de réservation de test annulée ensuite, en-tête `x-request-id`, `robots.txt` normal (production indexable).
7. Surveillance 24 h : 5xx, `api.request` avec `slow:true`, `cron.run` en `failed`, Sentry si activé, Speed Insights si activé.

## 5. Retour arrière

### 5.1 Code (Vercel) — rapide, sans toucher à la base
Tableau de bord Vercel › Deployments › déploiement précédent › « Promote to Production » (ou `vercel rollback`). Instantané. Les migrations du lot sont **compatibles avec l'ancien code** : le retour arrière du code seul est sans danger pour les données.

### 5.2 SQL — seulement si nécessaire, jamais en urgence sans sauvegarde
| Migration | Retour arrière | Condition |
|---|---|---|
| `20261211000100_admin_customer_directory` | `DROP FUNCTION IF EXISTS public.admin_customer_directory(TEXT, TEXT, INTEGER, INTEGER);` | l'ancienne route fonctionnait sans elle (mais le code actuel l'appelle : revenir d'abord au code précédent) |
| `20261210000300_foreign_key_indexes` | `DROP INDEX IF EXISTS` pour chacun des 16 index (liste en tête du fichier) | sans effet fonctionnel |
| `20261210000200_rls_initplan_auth_uid` | rejouer la boucle de la migration avec le remplacement inverse (`(select auth.uid())` → `auth.uid()`) | équivalence logique ; retour rarement utile |
| `20261210000100_vehicles_storage_bucket` | `DELETE FROM storage.buckets WHERE id='vehicles';` | **uniquement si le bucket est vide** ; jamais s'il contient des photos |

Les retours arrière des migrations plus anciennes sont écrits en commentaire dans chaque fichier. Ne jamais lancer `supabase migration repair` ni `db pull` sans avoir comparé la liste du tableau de bord avec les noms de fichiers.

### 5.3 Restauration de données
Dernier recours : restauration depuis la sauvegarde (§3) **dans un projet distinct** d'abord, puis reprise ciblée des lignes. Une restauration complète de la production écrase les données écrites depuis la sauvegarde : décision de la direction, pas d'un développeur.

## 6. Critères de retour arrière immédiat
- `/api/health` en 503 plus de 5 minutes ; ou taux de 5xx > 2 % pendant 10 minutes ;
- connexion impossible pour un rôle ; ou une réservation créée dans la mauvaise agence ;
- `cron.run` en `failed` sur `contracts-worker` plus de 3 exécutions consécutives ;
- toute fuite de donnée personnelle constatée dans les journaux ou les réponses (retour arrière **et** incident de sécurité).

## 7. Après le déploiement
Consigner : date, déploiement Vercel, migrations appliquées, résultat des contrôles, anomalies. Mettre à jour `GO_NO_GO_CHECKLIST.md`.
