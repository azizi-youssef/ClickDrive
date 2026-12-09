import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENCY_ROLE_CONTRACT_PERMISSIONS } from '@clickdrive/shared/roles';

/**
 * Garde-fous statiques du module de contrats (phase 8). Ils lisent le code source : une route ajoutée sans contrôle d'accès,
 * un composant client qui importerait un module serveur, ou un journal qui afficherait des données client font échouer le test.
 */

const SRC = path.resolve(__dirname, '../..');
const CONTRACT_API = path.join(SRC, 'app/api/agencies/[id]/contracts');

function walk(dir: string, filter: (file: string) => boolean): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? walk(full, filter) : filter(full) ? [full] : [];
  });
}
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, '/');
const read = (file: string) => readFileSync(file, 'utf8');

/** Droit attendu par couple « route + méthode » : toute nouvelle route doit être déclarée ici */
const EXPECTED: Record<string, string> = {
  'app/api/agencies/[id]/contracts/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/route.ts POST': 'contracts.generate',
  'app/api/agencies/[id]/contracts/[contractId]/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/[contractId]/actions/route.ts POST': 'contracts.generate',
  'app/api/agencies/[id]/contracts/[contractId]/customer-info/route.ts GET': 'contracts.generate',
  'app/api/agencies/[id]/contracts/[contractId]/customer-info/route.ts PUT': 'contracts.generate',
  'app/api/agencies/[id]/contracts/[contractId]/document/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/[contractId]/file/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/[contractId]/lifecycle/route.ts POST': 'contracts.archive',
  'app/api/agencies/[id]/contracts/[contractId]/signed/route.ts POST': 'contracts.sign',
  'app/api/agencies/[id]/contracts/templates/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/templates/route.ts POST': 'contracts.manage',
  'app/api/agencies/[id]/contracts/templates/sample/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/templates/[templateId]/actions/route.ts POST': 'contracts.manage',
  'app/api/agencies/[id]/contracts/templates/[templateId]/versions/route.ts POST': 'contracts.manage',
  'app/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/configuration/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/configuration/route.ts PUT': 'contracts.manage',
  'app/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/original/route.ts GET': 'contracts.read',
  'app/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/preview/route.ts POST': 'contracts.generate',
  'app/api/agencies/[id]/contracts/templates/[templateId]/versions/[versionId]/render-preview/route.ts POST': 'contracts.generate',
};

type Handler = { key: string; method: string; body: string; wrapped: boolean };

function handlers(): Handler[] {
  return walk(CONTRACT_API, (file) => file.endsWith('route.ts')).flatMap((file) => {
    const source = read(file);
    return source
      .split(/(?=^async function handle(?:Get|Post|Put|Patch|Delete)(?![A-Za-z]))/m)
      .filter((part) => part.startsWith('async function handle'))
      .map((part) => {
        const method = /async function handle(\w+)/.exec(part)![1].toUpperCase();
        return { key: `${rel(file)} ${method}`, method, body: part, wrapped: source.includes(`export const ${method} = withObservability(`) };
      });
  });
}

describe('routes de contrats : contrôle d’accès', () => {
  const all = handlers();

  it('chaque méthode de chaque route est déclarée avec son droit, et inversement', () => {
    expect(all.map((handler) => handler.key).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(all.map((handler) => [handler.key, handler] as const))('%s : garde commune, droit attendu, origine contrôlée sur les écritures', (_key, handler) => {
    expect(handler.body).toContain('authorizeContractRequest(');
    expect(handler.body).toContain(`'${EXPECTED[handler.key]}'`);
    const mutating = handler.method !== 'GET';
    expect(handler.body).toMatch(new RegExp(`mutating:\\s*${mutating}`));
    // L'agence vient de la garde (membre vérifié), jamais du corps de la requête
    expect(handler.body).not.toMatch(/body\.agencyId|parsed\.data\.agencyId|fields\.agencyId/);
    // Une erreur inattendue ne fuit pas : réponse neutre via le gestionnaire commun
    expect(handler.body).toContain('contractErrorResponse(');
    // Observabilité : la méthode exportée est enveloppée (journal, identifiant de requête)
    expect(handler.wrapped).toBe(true);
  });

  it('le Super Admin n’a aucun droit de contrat implicite, et les droits sensibles sont séparés par rôle', () => {
    for (const role of Object.keys(AGENCY_ROLE_CONTRACT_PERMISSIONS)) expect(role.toLowerCase()).not.toContain('super');
    const permissions = AGENCY_ROLE_CONTRACT_PERMISSIONS as Record<string, readonly string[]>;
    expect(permissions.viewer).not.toContain('contracts.sign');
    expect(permissions.viewer).not.toContain('contracts.generate');
    expect(permissions.agency_agent).not.toContain('contracts.archive');
    expect(permissions.agency_agent).not.toContain('contracts.manage');
  });
});

describe('page publique et lien client', () => {
  it('la route publique exige un lien signé, limite le débit et n’accepte pas d’identifiant d’agence', () => {
    const source = read(path.join(SRC, 'app/api/contracts/customer-info/[reference]/route.ts'));
    expect(source).toMatch(/verifyBookingAccessLink|verifyAccessLink|purpose:\s*'contract'|'contract'/);
    expect(source).toContain('checkDistributedRateLimit');
    expect(source).not.toMatch(/agencyId/);
  });
});

describe('séparation client / serveur', () => {
  const clientFiles = [...walk(path.join(SRC, 'components/contracts'), (f) => /\.(tsx?|ts)$/.test(f) && !f.includes('.spec.')), ...walk(path.join(SRC, 'app/(app)/contrat'), (f) => f.endsWith('.tsx'))].filter(
    (file) => read(file).includes("'use client'")
  );

  it('les composants client de contrats existent', () => {
    expect(clientFiles.length).toBeGreaterThan(5);
  });

  it.each(clientFiles.map((file) => [rel(file), file] as const))('%s : aucun module serveur, clé de service ni accès base', (_name, file) => {
    // Les imports de types seuls sont effacés à la compilation : ils n'embarquent aucun code serveur
    const source = read(file).replace(/^import type .*$/gm, '');
    expect(source).not.toMatch(/@\/lib\/supabase\/(privileged|server|admin)/);
    expect(source).not.toMatch(/\.service['"]|service-role|SERVICE_ROLE|process\.env/);
    expect(source).not.toMatch(/@\/lib\/contracts\/(?!fields|field-aliases|customer-info-copy|customer-info-fields)[a-z-]+['"]/);
  });
});

describe('journaux serveur sans données personnelles', () => {
  const files = [...walk(path.join(SRC, 'lib/contracts'), (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')), ...walk(path.join(SRC, 'app/api/agencies/[id]/contracts'), (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')), ...walk(path.join(SRC, 'app/api/contracts'), (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))];

  it('aucun console.* ne reçoit de valeurs de client, d’instantané, de corps de requête ou d’adresse e-mail', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const source = read(file);
      for (const match of source.matchAll(/console\.(?:log|info|warn|error|debug)\(([^;]*?)\);/g)) {
        // Les textes littéraux sont retirés : seuls les identifiants passés au journal comptent
        const identifiers = match[1].replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '');
        if (/\b(values|snapshot|payload|body|customer\w*|passport\w*|cin\w*|email\w*|phone\w*|birth\w*|address\w*|input\.file|bytes)\b/i.test(identifiers)) offenders.push(`${rel(file)} : ${match[0].slice(0, 90)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('aucun console.log de débogage dans le module', () => {
    const logs = files.filter((file) => /console\.log\(/.test(read(file))).map(rel);
    expect(logs).toEqual([]);
  });
});

describe('stockage privé', () => {
  it('aucune URL publique de stockage n’est jamais demandée pour les contrats', () => {
    const files = walk(path.join(SRC, 'lib/contracts'), (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));
    for (const file of files) expect(read(file), rel(file)).not.toMatch(/getPublicUrl|createSignedUploadUrl/);
  });

  it('les liens temporaires ont une durée courte', () => {
    const generation = read(path.join(SRC, 'lib/contracts/generation.service.ts'));
    const templates = read(path.join(SRC, 'lib/contracts/templates.service.ts'));
    for (const source of [generation, templates]) {
      for (const match of source.matchAll(/SIGNED_URL_SECONDS\s*=\s*(\d+)/g)) expect(Number(match[1])).toBeLessThanOrEqual(120);
    }
  });
});
