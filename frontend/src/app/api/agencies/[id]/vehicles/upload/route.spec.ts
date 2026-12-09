import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Téléversement des photos de véhicules : limite de 4,5 Mo de la plateforme, validation du contenu réel des
 * fichiers (pas du type annoncé), permission vehicles.manage et appartenance du véhicule à l'agence.
 */

const mocks = vi.hoisted(() => ({
  denied: false,
  uploads: [] as { path: string; contentType: string; size: number }[],
  inserted: [] as unknown[],
  vehicleBelongsToAgency: true,
}));

vi.mock('@/lib/cache/public-catalog', () => ({ invalidatePublicCatalog: vi.fn() }));
vi.mock('@/lib/auth/access-api', () => ({
  requireAgencyPermissionApi: async () => ({
    auth: mocks.denied ? null : { userId: 'u1' },
    denied: mocks.denied ? NextResponse.json({ success: false }, { status: 403 }) : null,
  }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: async () => ({
    storage: {
      from: () => ({
        upload: async (path: string, body: Buffer, options: { contentType: string }) => {
          mocks.uploads.push({ path, contentType: options.contentType, size: body.length });
          return { error: null };
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
      }),
    },
    from: (table: string) => ({
      select: () => {
        const chain: Record<string, unknown> = {
          eq: () => chain,
          maybeSingle: async () => ({ data: mocks.vehicleBelongsToAgency ? { id: 'v1' } : null, error: null }),
          then: (resolve: (value: unknown) => void) => resolve({ count: 0 }),
        };
        return chain;
      },
      insert: async (rows: unknown) => {
        if (table === 'vehicle_images') mocks.inserted.push(rows);
        return { error: null };
      },
    }),
  }),
}));

import { POST } from './route';

const MB = 1024 * 1024;
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0];
const jpeg = (bytes: number, name = 'photo.jpg') => {
  const data = new Uint8Array(bytes);
  data.set(JPEG_HEAD);
  return new File([data], name, { type: 'image/jpeg' });
};

const post = (form: FormData, headers: Record<string, string> = {}) =>
  POST(new NextRequest('http://localhost/api/agencies/ag-1/vehicles/upload', { method: 'POST', body: form, headers }), {
    params: Promise.resolve({ id: 'ag-1' }),
  });

beforeEach(() => {
  mocks.denied = false;
  mocks.uploads = [];
  mocks.inserted = [];
  mocks.vehicleBelongsToAgency = true;
});

describe('POST /api/agencies/[id]/vehicles/upload', () => {
  it('refuse sans la permission vehicles.manage, sans rien téléverser', async () => {
    mocks.denied = true;
    const form = new FormData();
    form.append('files', jpeg(1000));
    expect((await post(form)).status).toBe(403);
    expect(mocks.uploads).toEqual([]);
  });

  it('refuse d’emblée une requête annoncée à plus de 4,5 Mo (413) avant de lire le corps', async () => {
    const form = new FormData();
    form.append('files', jpeg(1000));
    const response = await post(form, { 'content-length': String(6 * MB) });
    expect(response.status).toBe(413);
    expect(mocks.uploads).toEqual([]);
  });

  it.each([4.5, 6, 12])('refuse un fichier de %s Mo (plus que la limite de la plateforme)', async (size) => {
    const form = new FormData();
    form.append('files', jpeg(Math.round(size * MB)));
    const response = await post(form);
    expect([400, 413]).toContain(response.status);
    expect(mocks.uploads).toEqual([]);
  });

  it('accepte une photo de 3,9 Mo et la range dans le dossier de l’agence avec le type réel', async () => {
    const form = new FormData();
    form.append('files', jpeg(Math.round(3.9 * MB)));
    const response = await post(form);
    expect(response.status).toBe(200);
    expect(mocks.uploads).toHaveLength(1);
    expect(mocks.uploads[0]).toMatchObject({ contentType: 'image/jpeg' });
    expect(mocks.uploads[0]!.path).toMatch(/^agencies\/ag-1\/vehicles\/[0-9a-f-]{36}\.jpg$/);
  });

  it('refuse un fichier non image déclaré comme image/jpeg (415) et ne téléverse aucun des autres fichiers', async () => {
    const form = new FormData();
    form.append('files', jpeg(1000, 'ok.jpg'));
    form.append('files', new File(['<?php echo 1; ?>'], 'shell.jpg', { type: 'image/jpeg' }));
    const response = await post(form);
    expect(response.status).toBe(415);
    expect(mocks.uploads).toEqual([]);
  });

  it('refuse un PDF et un SVG', async () => {
    for (const file of [
      new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' }),
      new File(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], 'a.svg', { type: 'image/svg+xml' }),
    ]) {
      const form = new FormData();
      form.append('files', file);
      expect((await post(form)).status).toBe(415);
    }
    expect(mocks.uploads).toEqual([]);
  });

  it('refuse plus de 10 photos par envoi', async () => {
    const form = new FormData();
    for (let i = 0; i < 11; i += 1) form.append('files', jpeg(1000, `p${i}.jpg`));
    expect((await post(form)).status).toBe(400);
    expect(mocks.uploads).toEqual([]);
  });

  it('refuse un envoi sans fichier', async () => {
    expect((await post(new FormData())).status).toBe(400);
  });

  it('ne rattache pas les photos à un véhicule d’une autre agence', async () => {
    mocks.vehicleBelongsToAgency = false;
    const form = new FormData();
    form.append('files', jpeg(1000));
    form.append('vehicleId', 'vehicule-d-une-autre-agence');
    const response = await post(form);
    expect(response.status).toBe(200);
    expect((await response.json()).data.insertedCount).toBe(0);
    expect(mocks.inserted).toEqual([]);
  });

  it('rattache les photos à un véhicule de l’agence', async () => {
    const form = new FormData();
    form.append('files', jpeg(1000));
    form.append('vehicleId', 'v1');
    const response = await post(form);
    expect((await response.json()).data.insertedCount).toBe(1);
    expect(mocks.inserted).toHaveLength(1);
  });
});
