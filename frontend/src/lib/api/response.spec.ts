import { describe, expect, it } from 'vitest';
import { apiFail, apiOk } from './response';

describe('enveloppe de réponse API', () => {
  it('apiOk : { success: true, data }, statut 200 par défaut, 201 si demandé', async () => {
    const res = apiOk({ id: 'a' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toBe('{"success":true,"data":{"id":"a"}}');
    expect(apiOk([], { status: 201 }).status).toBe(201);
  });

  it('apiFail : { success: false, error } avec le statut donné et des en-têtes optionnels', async () => {
    const res = apiFail('Refusé', 429, { headers: { 'Retry-After': '30' } });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('30');
    expect(JSON.stringify(await res.json())).toBe('{"success":false,"error":"Refusé"}');
  });

  it('apiFail : le statut ne peut pas être écrasé par l’initialisation', () => {
    expect(apiFail('x', 404, { status: 200 } as never).status).toBe(404);
  });
});
