import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithRequestContext } from './context';
import { logger } from './logger';

let lines: { level: string; json: Record<string, unknown> }[] = [];

beforeEach(() => {
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((text: string) => lines.push({ level: 'log', json: JSON.parse(text) }));
  vi.spyOn(console, 'warn').mockImplementation((text: string) => lines.push({ level: 'warn', json: JSON.parse(text) }));
  vi.spyOn(console, 'error').mockImplementation((text: string) => lines.push({ level: 'error', json: JSON.parse(text) }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('logger', () => {
  it('écrit une ligne JSON valide avec niveau, date, service et évènement', () => {
    logger.info('booking.created', { status: 'REQUESTED' });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.json).toMatchObject({ level: 'info', service: 'clickdrive', event: 'booking.created', status: 'REQUESTED' });
    expect(new Date(lines[0]!.json.time as string).getTime()).not.toBeNaN();
  });

  it('route chaque niveau vers la bonne sortie console', () => {
    logger.info('a');
    logger.warn('b');
    logger.error('c');
    expect(lines.map((l) => l.level)).toEqual(['log', 'warn', 'error']);
  });

  it('ajoute l’identifiant de requête, la route et la méthode du contexte courant', () => {
    runWithRequestContext({ requestId: 'req-12345678', route: '/api/bookings', method: 'POST' }, () => logger.info('x'));
    expect(lines[0]!.json).toMatchObject({ requestId: 'req-12345678', route: '/api/bookings', method: 'POST' });
  });

  it('masque les données personnelles et les secrets passés par erreur', () => {
    logger.error('payment.failed', {
      customer_email: 'sara@example.com',
      token: 'abc',
      note: 'Contact sara@example.com au 0612345678',
      error: new Error('Authorization: Bearer abc.def.ghi rejeté'),
    });
    const text = JSON.stringify(lines[0]!.json);
    expect(text).not.toMatch(/sara@example\.com|0612345678|abc\.def\.ghi|"abc"/);
  });

  it('respecte LOG_LEVEL', () => {
    vi.stubEnv('LOG_LEVEL', 'warn');
    logger.info('ignoré');
    logger.warn('gardé');
    expect(lines.map((l) => l.json.event)).toEqual(['gardé']);
  });

  it('ne lève jamais d’exception pour une valeur non sérialisable', () => {
    const bad = { toJSON: () => { throw new Error('boom'); } };
    expect(() => logger.info('x', { bad })).not.toThrow();
    expect(lines.length).toBe(1);
  });
});
