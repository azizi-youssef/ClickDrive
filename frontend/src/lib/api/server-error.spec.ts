import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivilegedAccessUnavailableError } from '@/lib/supabase/privileged';
import { serverError } from './server-error';

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((text: string) => logged.push(String(text)));
});
afterEach(() => vi.restoreAllMocks());

describe('serverError : réponse 500 neutre, détail dans les journaux seulement', () => {
  it('500 : message générique, aucun détail technique ni donnée personnelle dans le corps', async () => {
    const response = serverError(new Error('connexion refusée à db.secret.internal pour sara@example.com (SQLSTATE 28P01)'), '/api/test');
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toBe(JSON.stringify({ success: false, error: 'Une erreur est survenue. Réessayez dans un instant.' }));
    expect(body).not.toMatch(/db\.secret|sara@|SQLSTATE|stack/);
  });

  it('le détail va au journal, avec l’adresse e-mail masquée', () => {
    serverError(new Error('échec pour sara@example.com'), '/api/test');
    expect(logged.join('\n')).toContain('/api/test');
    expect(logged.join('\n')).not.toContain('sara@example.com');
  });

  it('service sécurisé non configuré : 503 neutre (jamais le nom de la variable)', async () => {
    const response = serverError(new PrivilegedAccessUnavailableError('test'), '/api/test');
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/SERVICE_ROLE|SUPABASE_/);
  });

  it('message et statut personnalisables', async () => {
    const response = serverError(new Error('x'), '/api/test', 'Impossible pour le moment.', 502);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ success: false, error: 'Impossible pour le moment.' });
  });
});
