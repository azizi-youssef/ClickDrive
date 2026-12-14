import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  distributed: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: mocks.distributed,
  checkRateLimit: () => ({ ok: true }),
  clientIpFromRequest: () => '203.0.113.7',
}));

vi.mock('@/lib/services/contact.service', async () => {
  class ContactUnavailableError extends Error {}
  class DuplicateApplicationError extends Error {}
  return { submitContactMessage: mocks.submit, ContactUnavailableError, DuplicateApplicationError };
});

import { POST } from './route';
import { ContactUnavailableError, DuplicateApplicationError } from '@/lib/services/contact.service';

const valid = {
  name: 'Karim Benali',
  email: 'karim@example.com',
  phone: '',
  category: 'agency-partner',
  subject: 'Inscription de mon agence',
  message: 'Bonjour, je gère une agence à Selouane et je souhaite rejoindre ClickDrive.',
};

function post(body: unknown) {
  return POST(
    new NextRequest('http://localhost/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

beforeEach(() => {
  mocks.submit.mockReset();
  mocks.distributed.mockReset().mockResolvedValue({ ok: true });
});

describe('POST /api/contact', () => {
  it('message valide : enregistré, référence renvoyée (201)', async () => {
    mocks.submit.mockResolvedValue({ reference: 'MSG-20261108-ABC234', teamNotified: 'sent', acknowledged: 'sent' });
    const res = await post(valid);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, reference: 'MSG-20261108-ABC234', acknowledged: true });
    expect(mocks.submit).toHaveBeenCalledWith(expect.objectContaining({ name: 'Karim Benali', phone: null }));
  });

  it('champ piège rempli (robot) : refusé sans rien enregistrer', async () => {
    const res = await post({ ...valid, website: 'https://spam.example' });
    expect(res.status).toBe(400);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('formulaire invalide : 400 avec le message du champ fautif', async () => {
    const res = await post({ ...valid, email: 'karim@' });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.fields.email).toBe('Adresse e-mail invalide');
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('trop de messages depuis la même adresse : 429 avec Retry-After', async () => {
    mocks.distributed.mockResolvedValue({ ok: false, retryAfterSec: 120 });
    const res = await post(valid);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('120');
  });

  it('base indisponible : 503 honnête, jamais un faux « envoyé »', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.submit.mockRejectedValue(new ContactUnavailableError('Base de données indisponible'));
    const res = await post(valid);
    expect(res.status).toBe(503);
    expect((await res.json()).success).toBe(false);
  });

  describe('inscription d’agence (champs structurés)', () => {
    const agencyBody = {
      ...valid,
      phone: '0612345678',
      message: 'texte client ignoré, remplacé par le serveur pour les inscriptions',
      agency: { agencyName: '  Agence   Riviera ', address: 'Bd Mohammed V, Nador', fleetSize: '6 à 15 véhicules', consent: true },
    };

    it('valide : message reconstruit côté serveur, téléphone normalisé', async () => {
      mocks.submit.mockResolvedValue({ reference: 'MSG-20261108-ABC234', teamNotified: 'sent', acknowledged: 'sent' });
      const res = await post(agencyBody);
      expect(res.status).toBe(201);
      const sent = mocks.submit.mock.calls[0][0];
      expect(sent.phone).toBe('+212612345678');
      expect(sent.subject).toBe('Inscription agence : Agence Riviera');
      expect(sent.message).toContain('Agence : Agence Riviera');
      expect(sent.message).not.toContain('ignoré');
    });

    it('téléphone non marocain, flotte inventée, consentement absent : 400 par champ', async () => {
      const res = await post({ ...agencyBody, phone: '........', agency: { ...agencyBody.agency, fleetSize: '9999', consent: false } });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(Object.keys(json.fields).sort()).toEqual(['consent', 'fleetSize', 'phone']);
      expect(mocks.submit).not.toHaveBeenCalled();
    });

    it('nom d’agence vide ou fait de symboles : refusé', async () => {
      const res = await post({ ...agencyBody, agency: { ...agencyBody.agency, agencyName: '  ---  ' } });
      expect(res.status).toBe(400);
      expect((await res.json()).fields.agencyName).toMatch(/saisie invalide/);
    });

    it('demande déjà enregistrée pour cet e-mail : 409', async () => {
      mocks.submit.mockRejectedValue(new DuplicateApplicationError());
      const res = await post(agencyBody);
      expect(res.status).toBe(409);
      expect((await res.json()).success).toBe(false);
    });
  });
});
