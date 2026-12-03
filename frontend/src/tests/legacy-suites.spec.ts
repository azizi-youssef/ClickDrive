import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

/**
 * Anciennes suites `src/tests/*.test.ts` (assertions `node:assert` / `node:test`).
 * Chacune s'exécute dans son propre processus `tsx` (leurs assertions s'exécutent à l'import
 * et `node:test` ne se laisse pas piloter depuis Vitest) ; un code de sortie non nul fait
 * échouer le test correspondant avec la sortie du script. Le rapport est ainsi unifié dans `vitest run`.
 * À mesure qu'une suite est réécrite en `*.spec.ts`, supprimer son fichier `.test.ts`.
 */
const run = promisify(execFile);
const dir = fileURLToPath(new URL('./', import.meta.url));
const suites = readdirSync(dir).filter((name) => name.endsWith('.test.ts')).sort();

describe('suites historiques (node:assert)', () => {
  it('trouve les suites à exécuter', () => {
    expect(suites.length).toBeGreaterThan(0);
  });

  it.concurrent.each(suites)('%s', async (suite) => {
    try {
      // Utilise le binaire local `tsx` (devDependency) sans téléchargement concurrent via _npx ; shell requis sous Windows
      await run('npx', ['--no-install', 'tsx', `"${dir}${suite}"`], { cwd: `${dir}../..`, timeout: 120_000, shell: true });
    } catch (error) {
      const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
      throw new Error(`${suite} a échoué\n${stderr || stdout}`);
    }
  }, 150_000);
});
