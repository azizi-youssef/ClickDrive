#!/usr/bin/env node
/**
 * Mesure du TTFB (délai jusqu'aux en-têtes de réponse) et du temps total, par page, en p50 / p95 / max.
 * GET anonymes uniquement. Refuse la production sans --allow-production (lecture seule, mais charge réelle).
 *
 * Usage : node scripts/measure-ttfb.mjs --base http://localhost:3003 [--n 30] [--warmup 3] [--paths /,/search,/cgv]
 * Les chiffres décrivent la machine, le réseau et l'environnement appelés : ils ne se transposent pas à un autre environnement.
 */
const args = process.argv.slice(2);
const opt = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
const base = (opt('--base', '') || '').replace(/\/+$/, '');
const n = Number(opt('--n', '30'));
const warmup = Number(opt('--warmup', '3'));
const paths = opt('--paths', '/,/search,/motos,/agencies,/cgv,/api/vehicles,/api/health').split(',');
const PRODUCTION = new Set(['clickdrive.ca', 'www.clickdrive.ca', 'clickdrive.ma']);

export function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function once(url) {
  const start = performance.now();
  const response = await fetch(url, { redirect: 'manual' });
  const ttfb = performance.now() - start;
  await response.arrayBuffer();
  return { ttfb, total: performance.now() - start, status: response.status };
}

async function main() {
  if (!base) { console.error('--base requis'); process.exit(2); }
  if (PRODUCTION.has(new URL(base).hostname) && !args.includes('--allow-production')) {
    console.error('Cible = production : ajouter --allow-production pour confirmer (GET seulement).');
    process.exit(2);
  }
  console.log(`Cible ${base} · ${n} mesures par page après ${warmup} de chauffe · ${new Date().toISOString()}`);
  console.log('| Page | HTTP | TTFB p50 | TTFB p95 | TTFB max | Total p50 |\n|---|---|---|---|---|---|');
  for (const path of paths) {
    const url = `${base}${path}`;
    for (let i = 0; i < warmup; i += 1) await once(url);
    const samples = [];
    for (let i = 0; i < n; i += 1) samples.push(await once(url));
    const ttfb = samples.map((s) => s.ttfb).sort((a, b) => a - b);
    const total = samples.map((s) => s.total).sort((a, b) => a - b);
    const statuses = [...new Set(samples.map((s) => s.status))].join('/');
    const ms = (v) => `${Math.round(v)} ms`;
    console.log(`| ${path} | ${statuses} | ${ms(percentile(ttfb, 50))} | ${ms(percentile(ttfb, 95))} | ${ms(ttfb.at(-1))} | ${ms(percentile(total, 50))} |`);
  }
}
import { fileURLToPath } from 'node:url';
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
