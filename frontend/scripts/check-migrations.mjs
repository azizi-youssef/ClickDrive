#!/usr/bin/env node
/**
 * Contrôle des migrations Supabase (backend/supabase/migrations), exécuté en CI avant tout test de base.
 *
 * Règles :
 *  1. Nom `AAAAMMJJHHMMSS_description_en_minuscules.sql` (deux anciens fichiers à 8 chiffres sont tolérés) ; versions uniques.
 *  2. Par rapport à une référence Git (--base <ref>, ex. origin/main) :
 *     - une migration déjà dans la référence ne doit être NI modifiée NI supprimée (elle a peut-être déjà été appliquée) ;
 *     - une nouvelle migration doit être plus récente que la dernière de la référence (ordre d'application) et porter 14 chiffres.
 *  3. Une nouvelle migration doit documenter son retour arrière (« Retour arrière » ou « Rollback » en commentaire).
 *  4. Une nouvelle migration qui supprime des données ou des objets (DROP TABLE/SCHEMA/COLUMN, TRUNCATE, DELETE sans WHERE)
 *     doit porter un commentaire `-- destructive-ok: <raison>`.
 *
 * Usage : node scripts/check-migrations.mjs [--base origin/main] [--dir ../backend/supabase/migrations]
 * Code de sortie 1 si une règle est violée. Aucune connexion réseau ni base distante.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = /^(\d{14}|\d{8})_[a-z0-9_]+\.sql$/;
const DESTRUCTIVE = [
  [/\bDROP\s+TABLE\b/i, 'DROP TABLE'],
  [/\bDROP\s+SCHEMA\b/i, 'DROP SCHEMA'],
  [/\bDROP\s+COLUMN\b/i, 'DROP COLUMN'],
  [/\bTRUNCATE\b/i, 'TRUNCATE'],
  [/\bDELETE\s+FROM\s+[\w."]+\s*;/i, 'DELETE sans WHERE'],
];

const normalize = (text) => text.replace(/\r\n/g, '\n');

/** Code SQL sans commentaires (les mots des commentaires ne comptent pas) */
function stripComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

/**
 * @param {{ name: string; content: string }[]} current migrations du dossier
 * @param {{ name: string; content: string }[] | null} base migrations de la référence (null = pas de comparaison)
 * @returns {string[]} erreurs
 */
export function checkMigrations(current, base) {
  const errors = [];
  const versions = new Map();

  for (const { name } of current) {
    if (!NAME.test(name)) errors.push(`${name} : nom invalide (attendu AAAAMMJJHHMMSS_description_minuscules.sql)`);
    const version = name.split('_')[0];
    if (versions.has(version)) errors.push(`${name} : version ${version} déjà utilisée par ${versions.get(version)}`);
    versions.set(version, name);
  }

  if (!base) return errors;

  const baseByName = new Map(base.map((m) => [m.name, m.content]));
  const currentByName = new Map(current.map((m) => [m.name, m.content]));

  for (const [name, content] of baseByName) {
    if (!currentByName.has(name)) errors.push(`${name} : migration de la référence supprimée (interdit : elle a pu être appliquée)`);
    else if (normalize(currentByName.get(name)) !== normalize(content)) errors.push(`${name} : migration de la référence modifiée (interdit : écrire une nouvelle migration)`);
  }

  const latestBase = [...baseByName.keys()].map((n) => n.split('_')[0].padEnd(14, '0')).sort().at(-1) ?? '';
  for (const { name, content } of current) {
    if (baseByName.has(name)) continue;
    const version = name.split('_')[0];
    if (version.length !== 14) errors.push(`${name} : une nouvelle migration doit commencer par 14 chiffres`);
    if (version.padEnd(14, '0') <= latestBase) errors.push(`${name} : plus ancienne que la dernière migration de la référence (${latestBase}) ; elle ne serait pas appliquée dans l'ordre`);
    if (!/retour arri[èe]re|rollback/i.test(content)) errors.push(`${name} : retour arrière non documenté (commentaire « Retour arrière : … »)`);
    const code = stripComments(content);
    for (const [pattern, label] of DESTRUCTIVE) {
      if (pattern.test(code) && !/--\s*destructive-ok\s*:/i.test(content)) {
        errors.push(`${name} : ${label} sans commentaire « -- destructive-ok: <raison> »`);
      }
    }
  }
  return errors;
}

function readDir(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, content: readFileSync(path.join(dir, name), 'utf8') }));
}

function readBase(ref, dir) {
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const relative = path.relative(repoRoot, path.resolve(dir)).split(path.sep).join('/');
  const listing = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, '--', relative], { encoding: 'utf8', cwd: repoRoot }).split('\n').filter(Boolean);
  return listing.map((file) => ({
    name: path.posix.basename(file),
    content: execFileSync('git', ['show', `${ref}:${file}`], { encoding: 'utf8', cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 }),
  }));
}

function main() {
  const args = process.argv.slice(2);
  const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.resolve(option('--dir') ?? path.join(here, '../../backend/supabase/migrations'));
  const baseRef = option('--base');
  if (!existsSync(dir)) {
    console.error(`Dossier introuvable : ${dir}`);
    process.exit(1);
  }
  const current = readDir(dir);
  let base = null;
  if (baseRef) {
    try {
      base = readBase(baseRef, dir);
    } catch (error) {
      console.error(`Référence Git illisible (${baseRef}) : ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    }
  }
  const errors = checkMigrations(current, base);
  console.log(`${current.length} migrations contrôlées${base ? ` (référence ${baseRef} : ${base.length})` : ' (sans référence Git : règles de nom seulement)'}.`);
  if (errors.length > 0) {
    for (const error of errors) console.error(`✗ ${error}`);
    process.exit(1);
  }
  console.log('✓ Migrations conformes.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
