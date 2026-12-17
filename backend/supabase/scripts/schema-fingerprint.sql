-- Empreinte du schéma (LECTURE SEULE) : une ligne, un objet JSON { "type:nom": "empreinte" }.
-- À exécuter dans l'éditeur SQL de Supabase (production ou staging) : copier le résultat dans un fichier .json, puis
--   node frontend/scripts/compare-fingerprint.mjs depot.json production.json
-- L'empreinte du dépôt se génère avec : FINGERPRINT_OUT=depot.json npx vitest run src/tests/db/schema-fingerprint.spec.ts (dossier frontend).
-- Compare le schéma RÉEL (colonnes, contraintes, index, fonctions, droits, politiques, déclencheurs), pas les numéros de migration.
-- Le texte de certains index/contraintes peut varier selon la version de PostgreSQL : toute différence est une PISTE à examiner, pas une preuve.
-- Aucune donnée n'est lue ; les droits sont ramenés à anon / authenticated / service_role / PUBLIC (les propriétaires diffèrent entre bases).
WITH items AS (
  SELECT 'column:' || c.table_name || '.' || c.column_name AS k,
         md5(c.data_type || '|' || c.is_nullable || '|' || coalesce(c.udt_name, '')) AS v
    FROM information_schema.columns c
   WHERE c.table_schema IN ('public', 'private')
  UNION ALL
  SELECT 'constraint:' || cl.relname || '.' || co.conname, md5(pg_get_constraintdef(co.oid))
    FROM pg_constraint co JOIN pg_class cl ON cl.oid = co.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
   WHERE n.nspname IN ('public', 'private')
  UNION ALL
  SELECT 'index:' || i.tablename || '.' || i.indexname, md5(regexp_replace(i.indexdef, '^CREATE (UNIQUE )?INDEX \S+ ON ', 'CREATE \1INDEX ON '))
    FROM pg_indexes i WHERE i.schemaname IN ('public', 'private')
  UNION ALL
  SELECT 'function:' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         md5(p.prosrc || '|' || p.prosecdef || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '') || '|' ||
             has_function_privilege('anon', p.oid, 'EXECUTE') || has_function_privilege('authenticated', p.oid, 'EXECUTE') ||
             has_function_privilege('service_role', p.oid, 'EXECUTE') || '|' ||
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private')
  UNION ALL
  SELECT 'policy:' || pol.tablename || '.' || pol.policyname,
         md5(pol.cmd || '|' || pol.permissive || '|' || array_to_string(pol.roles, ',') || '|' || coalesce(pol.qual, '') || '|' || coalesce(pol.with_check, ''))
    FROM pg_policies pol WHERE pol.schemaname IN ('public', 'private', 'storage')
  UNION ALL
  SELECT 'trigger:' || cl.relname || '.' || t.tgname, md5(pg_get_triggerdef(t.oid))
    FROM pg_trigger t JOIN pg_class cl ON cl.oid = t.tgrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
   WHERE NOT t.tgisinternal AND n.nspname IN ('public', 'private')
  UNION ALL
  SELECT 'rls:' || cl.relname, (cl.relrowsecurity)::text || (cl.relforcerowsecurity)::text
    FROM pg_class cl JOIN pg_namespace n ON n.oid = cl.relnamespace
   WHERE cl.relkind = 'r' AND n.nspname IN ('public', 'private')
  UNION ALL
  SELECT 'tablegrant:' || cl.relname,
         has_table_privilege('anon', cl.oid, 'SELECT,INSERT,UPDATE,DELETE')::text || has_table_privilege('authenticated', cl.oid, 'SELECT,INSERT,UPDATE,DELETE')::text ||
         has_table_privilege('authenticated', cl.oid, 'SELECT')::text || has_table_privilege('anon', cl.oid, 'SELECT')::text
    FROM pg_class cl JOIN pg_namespace n ON n.oid = cl.relnamespace
   WHERE cl.relkind = 'r' AND n.nspname IN ('public', 'private')
)
SELECT jsonb_object_agg(k, v ORDER BY k) AS fingerprint FROM items;
