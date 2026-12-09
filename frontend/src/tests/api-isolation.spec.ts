import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Isolation au niveau des HANDLERS API (complète les tests de base de données, qui prouvent la RLS et les fonctions de droits).
 *
 * Toutes les routes `/api/agencies/[id]/**` et `/api/admin/**` sont appelées pour de vrai, avec le VRAI code d'authentification
 * (`getServerAuth`, `hasAccessPermission`, barrières d'accès). Seul le client Supabase est simulé, et il se comporte comme la base :
 *   - `has_agency_permission(agence)` est vrai seulement pour un membre ACTIF d'une agence ACTIVE ;
 *   - `has_platform_permission` est vrai seulement pour SUPER_ADMIN ;
 *   - toute autre lecture ou écriture, et tout client service-role, sont des « fils piégés » : si une route y touche avant d'avoir
 *     refusé, le test échoue (une donnée aurait pu fuiter ou être modifiée).
 * Ce que le test prouve : chaque route vérifie l'agence de l'URL (et non celle de la session) avant tout accès aux données.
 * Ce qu'il ne prouve pas : le contenu des réponses autorisées (couvert par les specs de chaque route) ni la RLS (tests base).
 */

const AGENCY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AGENCY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

type Scenario = {
  user: { id: string; role: string } | null;
  /** Appartenances ACTIVES telles que la base les renvoie (une appartenance révoquée n'y figure pas) */
  memberships: { agency_id: string; role: string }[];
  /** Agences ACTIVES (une agence suspendue n'y figure pas) */
  activeAgencies: string[];
};

const state = vi.hoisted(() => ({
  scenario: null as Scenario | null,
  dataAccess: [] as string[],
  serviceRoleUsed: 0,
}));

function chain(result: unknown) {
  const handler: ProxyHandler<object> = {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result);
      if (prop === 'maybeSingle' || prop === 'single') return async () => result;
      return () => new Proxy({}, handler);
    },
  };
  return new Proxy({}, handler);
}

/**
 * Enregistre l'accès puis le fait échouer comme le ferait un vrai client : par une promesse rejetée, jamais par une
 * exception synchrone. (Une levée synchrone au milieu d'un `Promise.all([...])` laisserait les promesses déjà créées
 * rejeter sans écouteur : « unhandled rejection », qui fait échouer Vitest en CI.)
 */
function trap(label: string): never {
  state.dataAccess.push(label);
  const failure = () => Promise.reject(new Error(`ACCÈS AUX DONNÉES AVANT REFUS : ${label}`));
  const handler: ProxyHandler<object> = {
    get(_t, prop) {
      if (prop === 'then') return (_resolve: unknown, reject: (e: unknown) => void) => failure().catch(reject);
      if (prop === 'maybeSingle' || prop === 'single') return failure;
      return () => new Proxy({}, handler);
    },
  };
  return new Proxy({}, handler) as never;
}

vi.mock('@/lib/supabase/server', () => {
  const userClient = () => {
    const s = state.scenario!;
    return {
      auth: {
        getUser: async () =>
          s.user
            ? { data: { user: { id: s.user.id, email: 'test@example.test', user_metadata: {} } }, error: null }
            : { data: { user: null }, error: { name: 'AuthSessionMissingError', message: 'no session' } },
      },
      from(table: string) {
        if (table === 'profiles') {
          return chain({ data: { id: s.user!.id, email: 'test@example.test', full_name: 'Test', avatar_url: null, role: s.user!.role }, error: null });
        }
        if (table === 'agency_members') return chain({ data: s.memberships, error: null });
        if (table === 'agencies') {
          const active = s.memberships.filter((m) => s.activeAgencies.includes(m.agency_id));
          return chain({ data: active.map((m) => ({ id: m.agency_id, name: 'Agence', logo_url: null, verified: true })), error: null });
        }
        return trap(`from(${table})`);
      },
      async rpc(name: string, args: Record<string, unknown>) {
        if (name === 'has_agency_permission') {
          const member = s.memberships.some((m) => m.agency_id === args.p_agency_id && s.activeAgencies.includes(m.agency_id));
          return { data: member, error: null };
        }
        if (name === 'has_platform_permission') return { data: s.user?.role === 'SUPER_ADMIN', error: null };
        return trap(`rpc(${name})`);
      },
    };
  };
  return {
    createClient: async () => userClient(),
    createAdminClient: async () => {
      state.serviceRoleUsed += 1;
      return { from: (t: string) => trap(`service-role from(${t})`), rpc: (n: string) => trap(`service-role rpc(${n})`), storage: { from: () => trap('service-role storage') } };
    },
  };
});
vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: async () => ({ ok: true }),
  checkRateLimit: () => ({ ok: true }),
  getClientIp: () => '127.0.0.1',
  rateLimitResponse: () => new Response('limited', { status: 429 }),
}));

const routeFiles = import.meta.glob(['../app/api/agencies/\\[id\\]/**/route.ts', '../app/api/admin/**/route.ts']);
const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const;

type Endpoint = { name: string; method: (typeof METHODS)[number]; url: string; params: Record<string, string>; load: () => Promise<Record<string, unknown>>; scope: 'agency' | 'admin' };

function buildUrl(file: string) {
  const path = file.replace('../app', '').replace('/route.ts', '');
  const params: Record<string, string> = {};
  const url = path.replace(/\[(\w+)\]/g, (_m, name: string) => {
    params[name] = name === 'id' ? AGENCY_B : name === 'reference' ? 'CD-2026-100001' : OTHER;
    return params[name];
  });
  return { path, url, params };
}

const endpoints: Endpoint[] = [];
for (const [file, load] of Object.entries(routeFiles)) {
  const { path, url, params } = buildUrl(file);
  const scope = path.startsWith('/api/admin') ? 'admin' : 'agency';
  for (const method of METHODS) endpoints.push({ name: `${method} ${path}`, method, url, params, load: load as Endpoint['load'], scope });
}

/**
 * Routes volontairement joignables par un non-membre de l'agence de l'URL, avec la raison.
 * Toute nouvelle entrée doit être justifiée ici, relue et couverte par une autre barrière.
 */
const INTENTIONAL_EXCEPTIONS: Record<string, string> = {
  'POST /api/agencies/[id]/members/accept': "acceptation d'une invitation : l'utilisateur n'est pas encore membre ; le jeton d'invitation est vérifié par la route",
};

async function call(endpoint: Endpoint) {
  const loaded = await endpoint.load();
  const handler = loaded[endpoint.method] as ((req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>) | undefined;
  if (!handler) return null;
  const hasBody = endpoint.method !== 'GET' && endpoint.method !== 'DELETE';
  const request = new NextRequest(`http://localhost${endpoint.url}`, {
    method: endpoint.method,
    headers: { origin: 'http://localhost', host: 'localhost', 'content-type': 'application/json' },
    body: hasBody ? '{}' : undefined,
  });
  return handler(request, { params: Promise.resolve(endpoint.params) });
}

const exceptionKey = (endpoint: Endpoint) => endpoint.name.replace(/\[(?!id\])\w+\]/g, (m) => m);

/** Une route d'exception peut atteindre la base (fil piégé) : l'erreur est attendue pour elle seule */
async function callOrNull(endpoint: Endpoint) {
  try {
    return await call(endpoint);
  } catch (error) {
    if (INTENTIONAL_EXCEPTIONS[exceptionKey(endpoint)]) return null;
    throw error;
  }
}

function expectDenied(endpoint: Endpoint, response: Response | null, allowed: number[]) {
  if (response === null) return; // méthode non exposée par la route
  if (INTENTIONAL_EXCEPTIONS[exceptionKey(endpoint)]) return;
  expect(allowed, `${endpoint.name} → ${response.status}`).toContain(response.status);
}

beforeEach(() => {
  state.dataAccess = [];
  state.serviceRoleUsed = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

const agencyEndpoints = endpoints.filter((e) => e.scope === 'agency');
const adminEndpoints = endpoints.filter((e) => e.scope === 'admin');

describe('isolation des handlers : découverte', () => {
  it('toutes les routes agence et admin sont couvertes', () => {
    expect(Object.keys(routeFiles).length).toBeGreaterThanOrEqual(50);
    expect(agencyEndpoints.length).toBeGreaterThan(100);
  });
});

describe.each([
  ['anonyme (sans session)', null, [], [], [401]],
  ['client (rôle CUSTOMER, aucune agence)', { id: 'u-customer', role: 'CUSTOMER' }, [], [], [401, 403]],
  ['membre d’une AUTRE agence (A) sur l’agence B', { id: 'u-a', role: 'AGENCY_OWNER' }, [{ agency_id: AGENCY_A, role: 'agency_admin' }], [AGENCY_A], [403]],
  ['membre révoqué de B (appartenance non active)', { id: 'u-revoked', role: 'AGENCY_OWNER' }, [], [AGENCY_B], [403]],
  ['membre de B dont l’agence est suspendue', { id: 'u-suspended', role: 'AGENCY_OWNER' }, [{ agency_id: AGENCY_B, role: 'agency_admin' }], [], [403]],
] as const)('agences — %s', (_label, user, memberships, activeAgencies, expected) => {
  it.each(agencyEndpoints.map((e) => [e.name, e] as const))('%s refusé sans accès aux données', async (_name, endpoint) => {
    state.scenario = { user: user as Scenario['user'], memberships: [...memberships] as Scenario['memberships'], activeAgencies: [...activeAgencies] };
    const response = await callOrNull(endpoint);
    expectDenied(endpoint, response, [...expected]);
    if (!INTENTIONAL_EXCEPTIONS[exceptionKey(endpoint)]) {
      expect(state.dataAccess, `${endpoint.name} a lu des données avant de refuser`).toEqual([]);
      expect(state.serviceRoleUsed, `${endpoint.name} a ouvert le client service-role avant de refuser`).toBe(0);
    }
  });
});

describe.each([
  ['anonyme', null, [401]],
  ['client', { id: 'u-customer', role: 'CUSTOMER' }, [401, 403]],
  ['administrateur d’agence', { id: 'u-a', role: 'AGENCY_OWNER' }, [403]],
  ['ancien rôle ADMIN', { id: 'u-legacy', role: 'ADMIN' }, [403]],
] as const)('administration plateforme — %s', (_label, user, expected) => {
  it.each(adminEndpoints.map((e) => [e.name, e] as const))('%s refusé sans accès aux données', async (_name, endpoint) => {
    state.scenario = { user: user as Scenario['user'], memberships: user && user.role === 'AGENCY_OWNER' ? [{ agency_id: AGENCY_A, role: 'agency_admin' }] : [], activeAgencies: [AGENCY_A] };
    const response = await call(endpoint);
    expectDenied(endpoint, response, [...expected]);
    expect(state.dataAccess, `${endpoint.name} a lu des données avant de refuser`).toEqual([]);
    expect(state.serviceRoleUsed, `${endpoint.name} a ouvert le client service-role avant de refuser`).toBe(0);
  });
});

describe('contrôle négatif : le banc ne refuse pas tout par construction', () => {
  it('un membre actif de A passe la barrière sur A (le refus n’est plus 401/403 sur au moins 20 routes)', async () => {
    state.scenario = { user: { id: 'u-a', role: 'AGENCY_OWNER' }, memberships: [{ agency_id: AGENCY_A, role: 'agency_admin' }], activeAgencies: [AGENCY_A] };
    let passed = 0;
    for (const endpoint of agencyEndpoints) {
      const own = { ...endpoint, url: endpoint.url.replace(AGENCY_B, AGENCY_A), params: { ...endpoint.params, ...(endpoint.params.id ? { id: AGENCY_A } : {}) } };
      state.dataAccess = [];
      let status: number | null = null;
      try {
        status = (await call(own))?.status ?? null;
      } catch {
        status = 500; // accès aux données piégé : la barrière a bien laissé passer
      }
      if (status !== null && status !== 401 && status !== 403) passed += 1;
    }
    expect(passed).toBeGreaterThanOrEqual(20);
  });

  it('un SUPER_ADMIN passe la barrière sur au moins 8 routes admin', async () => {
    state.scenario = { user: { id: 'u-root', role: 'SUPER_ADMIN' }, memberships: [], activeAgencies: [] };
    let passed = 0;
    for (const endpoint of adminEndpoints) {
      let status: number | null = null;
      try {
        status = (await call(endpoint))?.status ?? null;
      } catch {
        status = 500;
      }
      if (status !== null && status !== 401 && status !== 403) passed += 1;
    }
    expect(passed).toBeGreaterThanOrEqual(8);
  });
});
