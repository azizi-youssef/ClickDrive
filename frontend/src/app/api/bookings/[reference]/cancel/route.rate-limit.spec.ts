import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkDistributedRateLimit: vi.fn(),
  checkRateLimit: vi.fn(),
  cancelByCustomer: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkDistributedRateLimit: mocks.checkDistributedRateLimit,
  checkRateLimit: mocks.checkRateLimit,
  clientIpFromRequest: () => '203.0.113.9',
}));
vi.mock('@/lib/auth/booking-access-link', () => ({ verifyBookingLink: () => true }));
vi.mock('@/lib/bookings/notifications', () => ({ notifyCustomerCancelled: vi.fn() }));
vi.mock('@/lib/services/bookings.service', () => ({ bookingsService: { cancelByCustomer: mocks.cancelByCustomer } }));
vi.mock('next/server', async () => ({ ...(await vi.importActual<object>('next/server')), after: vi.fn() }));

import { POST } from './route';

const call = () =>
  POST(
    new NextRequest('http://localhost/api/bookings/CD-1/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ exp: '1', sig: 'x' }),
    }),
    { params: Promise.resolve({ reference: 'CD-1' }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkDistributedRateLimit.mockResolvedValue({ ok: true });
  mocks.checkRateLimit.mockReturnValue({ ok: true });
  mocks.cancelByCustomer.mockResolvedValue({ success: true });
});

describe('POST /api/bookings/[reference]/cancel — limitation de débit', () => {
  it('utilise le limiteur partagé en base (10 par minute et par adresse IP)', async () => {
    expect((await call()).status).toBe(200);
    expect(mocks.checkDistributedRateLimit).toHaveBeenCalledWith('booking-cancel:203.0.113.9', 10, 60_000);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });

  it('limite atteinte : 429 avec Retry-After, sans annuler', async () => {
    mocks.checkDistributedRateLimit.mockResolvedValue({ ok: false, retryAfterSec: 42 });
    const response = await call();
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('42');
    expect(mocks.cancelByCustomer).not.toHaveBeenCalled();
  });

  it('limiteur partagé indisponible : repli sur la mémoire locale (jamais de blocage de l’annulation)', async () => {
    mocks.checkDistributedRateLimit.mockRejectedValue(new Error('base indisponible'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await call()).status).toBe(200);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith('booking-cancel:203.0.113.9', 10, 60_000);
  });
});
