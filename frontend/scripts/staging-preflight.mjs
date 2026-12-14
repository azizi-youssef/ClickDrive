#!/usr/bin/env node
/**
 * Pré-vérification d'un environnement de STAGING avant d'y lancer les E2E authentifiés. Lecture seule : uniquement des GET
 * anonymes et des lectures de variables ; aucune écriture, aucun secret affiché.
 *
 * Usage :
 *   STAGING_BASE_URL=https://staging.exemple.tld \
 *   SUPABASE_PRODUCTION_PROJECT_REF=<réf prod> SUPABASE_STAGING_PROJECT_REF=<réf staging> \
 *   node scripts/staging-preflight.mjs            (--allow-http pour tester un serveur local)
 *
 * Résultat par contrôle : PASS / FAIL / WARN. Code de sortie 1 s'il y a au moins un FAIL.
 * Un WARN est un contrôle impossible faute de variable (jamais un succès déguisé).
 */
const args = process.argv.slice(2);
const allowHttp = args.includes('--allow-http');
const base = (process.env.STAGING_BASE_URL ?? '').trim().replace(/\/+$/, '');
const PRODUCTION_HOSTS = new Set(['clickdrive.ca', 'www.clickdrive.ca', 'clickdrive.ma', 'klickdrive.ma', 'www.klickdrive.ma']);
const results = [];
const add = (status, name, detail = '') => results.push({ status, name, detail });

export function supabaseRefFromUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host.endsWith('.supabase.co') ? host.split('.')[0] : null;
  } catch {
    return null;
  }
}

async function get(path, init = {}) {
  const response = await fetch(`${base}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...init });
  return { response, text: init.method === 'HEAD' ? '' : await response.text() };
}

async function run() {
  if (!base) {
    console.error('STAGING_BASE_URL manquant.');
    process.exit(2);
  }
  const url = new URL(base);
  // 1. Cible
  if (PRODUCTION_HOSTS.has(url.hostname)) {
    add('FAIL', 'Cible différente de la production', `${url.hostname} est le site de production : arrêt, aucun appel`);
    return report();
  }
  add(url.protocol === 'https:' || allowHttp ? 'PASS' : 'FAIL', 'Cible en HTTPS, hors production', url.origin);

  // 2. Séparation des projets Supabase (variables seulement)
  const prodRef = process.env.SUPABASE_PRODUCTION_PROJECT_REF?.trim();
  const stagingRef = process.env.SUPABASE_STAGING_PROJECT_REF?.trim();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (prodRef && stagingRef) add(prodRef !== stagingRef ? 'PASS' : 'FAIL', 'Projets Supabase staging ≠ production');
  else add('WARN', 'Projets Supabase staging ≠ production', 'SUPABASE_PRODUCTION_PROJECT_REF et SUPABASE_STAGING_PROJECT_REF non fournis');
  if (supabaseUrl && stagingRef) {
    const ref = supabaseRefFromUrl(supabaseUrl);
    add(ref === stagingRef && ref !== prodRef ? 'PASS' : 'FAIL', 'NEXT_PUBLIC_SUPABASE_URL pointe vers le staging', ref ? `réf ${ref}` : 'URL non Supabase');
  } else add('WARN', 'NEXT_PUBLIC_SUPABASE_URL pointe vers le staging', 'variable ou référence staging absente');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (serviceKey) {
    const leaked = Object.entries(process.env).filter(([k, v]) => k.startsWith('NEXT_PUBLIC_') && v === serviceKey).map(([k]) => k);
    add(leaked.length === 0 ? 'PASS' : 'FAIL', 'Clé service-role absente des variables NEXT_PUBLIC_*', leaked.join(', '));
  } else add('WARN', 'Clé service-role absente des variables NEXT_PUBLIC_*', 'SUPABASE_SERVICE_ROLE_KEY non fournie à ce contrôle');

  // 3. Santé et corrélation
  try {
    const { response, text } = await get('/api/health', { headers: { 'x-request-id': 'preflight-0001-check' } });
    let body = {};
    try { body = JSON.parse(text); } catch { /* corps non JSON */ }
    add(response.status === 200 && body.success === true ? 'PASS' : 'FAIL', '/api/health : application et base joignables', `HTTP ${response.status}, base ${body.checks?.database ?? '?'}, ${body.databaseMs ?? '?'} ms`);
    add(response.headers.get('x-request-id') === 'preflight-0001-check' ? 'PASS' : 'FAIL', 'x-request-id repris et renvoyé');
  } catch (error) {
    add('FAIL', '/api/health : application et base joignables', String(error.message ?? error));
  }

  // 4. Non-indexation (le staging ne doit jamais être indexé ni se déclarer canonique)
  try {
    const robots = await get('/robots.txt');
    const blocksAll = /User-agent:\s*\*\s*[\r\n]+\s*Disallow:\s*\/\s*(?:[\r\n]|$)/i.test(robots.text);
    add(blocksAll && !/sitemap:/i.test(robots.text) ? 'PASS' : 'FAIL', 'robots.txt interdit tout et sans plan de site', blocksAll ? '' : 'indexation autorisée');
    const home = await get('/');
    const metaNoindex = /<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i.test(home.text) || /noindex/i.test(home.response.headers.get('x-robots-tag') ?? '');
    add(metaNoindex ? 'PASS' : 'FAIL', 'Accueil en noindex (balise ou en-tête)');
    const canonical = home.text.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i)?.[1];
    if (canonical) {
      let host = '';
      try { host = new URL(canonical).hostname; } catch { /* adresse relative */ }
      add(PRODUCTION_HOSTS.has(host) ? 'FAIL' : 'PASS', 'Adresse canonique ne désigne pas la production', canonical);
    } else add('WARN', 'Adresse canonique ne désigne pas la production', 'aucune balise canonical sur l’accueil');
    const headers = home.response.headers;
    for (const name of ['content-security-policy', 'x-content-type-options', 'referrer-policy']) {
      add(headers.get(name) ? 'PASS' : 'FAIL', `En-tête ${name}`);
    }
    add(headers.get('strict-transport-security') ? 'PASS' : url.protocol === 'https:' ? 'FAIL' : 'WARN', 'En-tête strict-transport-security', url.protocol === 'https:' ? '' : 'HTTP local');
  } catch (error) {
    add('FAIL', 'Contrôles d’indexation et d’en-têtes', String(error.message ?? error));
  }

  // 5. Zones protégées sans session
  for (const [path, expected] of [['/api/admin/overview', [401]], ['/api/agencies/11111111-1111-4111-8111-111111111111/settings', [401]], ['/api/cron/tracking', [401, 503]], ['/api/cron/contracts-worker', [401, 503]]]) {
    try {
      const { response } = await get(path);
      add(expected.includes(response.status) ? 'PASS' : 'FAIL', `${path} sans session`, `HTTP ${response.status} (attendu ${expected.join(' ou ')})`);
    } catch (error) {
      add('FAIL', `${path} sans session`, String(error.message ?? error));
    }
  }
  report();
}

function report() {
  for (const r of results) console.log(`${r.status.padEnd(4)}  ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  const count = (s) => results.filter((r) => r.status === s).length;
  console.log(`\n${count('PASS')} PASS · ${count('WARN')} WARN · ${count('FAIL')} FAIL`);
  process.exit(count('FAIL') > 0 ? 1 : 0);
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) run();
