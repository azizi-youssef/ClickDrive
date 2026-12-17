#!/usr/bin/env node
/**
 * Compare deux empreintes de schéma (voir backend/supabase/scripts/schema-fingerprint.sql).
 * Usage : node scripts/compare-fingerprint.mjs depot.json production.json
 * Accepte le JSON brut, ou le résultat copié de l'éditeur Supabase (tableau [{ fingerprint: {...} }]).
 * Sortie : objets seulement dans le dépôt (manquants en base), seulement en base (hors dépôt), et différents. Code 1 s'il y a un écart.
 */
import { readFileSync } from 'node:fs';

function load(file) {
  let data = JSON.parse(readFileSync(file, 'utf8'));
  if (Array.isArray(data)) data = data[0];
  if (data && typeof data.fingerprint === 'object') data = data.fingerprint;
  if (typeof data === 'string') data = JSON.parse(data);
  return data;
}

const [repoFile, remoteFile] = process.argv.slice(2);
if (!repoFile || !remoteFile) {
  console.error('Usage : node scripts/compare-fingerprint.mjs depot.json production.json');
  process.exit(2);
}
const repo = load(repoFile);
const remote = load(remoteFile);
const missing = Object.keys(repo).filter((k) => !(k in remote));
const extra = Object.keys(remote).filter((k) => !(k in repo));
const changed = Object.keys(repo).filter((k) => k in remote && repo[k] !== remote[k]);

const group = (keys) => {
  const by = {};
  for (const k of keys) (by[k.split(':')[0]] ??= []).push(k.slice(k.indexOf(':') + 1));
  return by;
};
const print = (title, keys) => {
  console.log(`\n## ${title} (${keys.length})`);
  for (const [type, names] of Object.entries(group(keys))) {
    console.log(`- ${type} : ${names.length}`);
    for (const name of names.slice(0, 50)) console.log(`    ${name}`);
    if (names.length > 50) console.log(`    … ${names.length - 50} de plus`);
  }
};
console.log(`Dépôt : ${Object.keys(repo).length} objets · Base : ${Object.keys(remote).length} objets`);
print('Dans le dépôt, ABSENTS de la base (migration non appliquée ?)', missing);
print('Dans la base, ABSENTS du dépôt (changement manuel ?)', extra);
print('Présents des deux côtés mais DIFFÉRENTS', changed);
process.exit(missing.length + extra.length + changed.length ? 1 : 0);
