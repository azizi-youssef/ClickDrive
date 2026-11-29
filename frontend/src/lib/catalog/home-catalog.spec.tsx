// @vitest-environment jsdom
import '@/tests/setup/dom';
import { render } from '@/tests/setup/render';
import { describe, expect, it } from 'vitest';
import { VehicleCard } from '@/components/cars/VehicleCard';
import type { Agency, Vehicle } from '@/types';
import { toHomeVehicle, toHomeVehicles } from './home-catalog';

const agency: Agency = {
  id: 'ag-1',
  name: 'Atlas Location',
  slug: 'atlas-location',
  description: 'Agence familiale au centre de Nador, livraison à l’aéroport et au port.',
  phone: '+212600000000',
  whatsapp: '+212600000000',
  email: '',
  address: '12 boulevard Mohammed V, Nador',
  city: 'Nador',
  latitude: 35.17,
  longitude: -2.93,
  logo_url: 'https://example.supabase.co/storage/v1/object/public/logos/atlas.webp',
  banner_url: 'https://example.supabase.co/storage/v1/object/public/banners/atlas.webp',
  status: 'ACTIVE' as Agency['status'],
  verified: true,
  rating: 4.7,
  review_count: 23,
  created_at: '2026-01-10T08:00:00Z',
  opening_hours: 'Lun–Sam 8h–20h',
  languages: ['fr', 'ar'],
  cancellation_policy: 'Annulation gratuite jusqu’à 48 h avant la prise en charge.',
  delivery_fee_airport: 150,
  delivery_fee_port: 100,
  duration_discounts: [
    { min_days: 7, percent: 10 },
    { min_days: 30, percent: 20 },
  ],
  motorcycle_duration_discounts: [{ min_days: 5, percent: 8 }],
};

const car: Vehicle = {
  id: 'v-car',
  agency_id: agency.id,
  agency,
  unit_number: 'U-17',
  license_plate: '12345-A-6',
  brand: 'Dacia',
  model: 'Duster',
  slug: 'dacia-duster-2024',
  year: 2024,
  vehicle_type: 'CAR' as Vehicle['vehicle_type'],
  category: 'SUV' as Vehicle['category'],
  transmission: 'AUTOMATIC' as Vehicle['transmission'],
  fuel: 'DIESEL' as Vehicle['fuel'],
  seats: 5,
  doors: 5,
  air_conditioning: true,
  mileage: 42000,
  daily_price: 450,
  weekly_price: 2800,
  monthly_price: 10500,
  deposit: 5000,
  min_rental_days: 2,
  status: 'RENTED' as Vehicle['status'],
  published: true,
  featured: true,
  images: [
    'https://example.supabase.co/storage/v1/object/public/vehicles/duster-1.webp',
    'https://example.supabase.co/storage/v1/object/public/vehicles/duster-2.webp',
  ],
  features: ['GPS', 'Bluetooth', 'Caméra de recul', 'Régulateur de vitesse'],
  created_at: '2026-02-01T10:00:00Z',
  available_from: '2026-12-04',
  delivery_available: true,
  unlimited_mileage: true,
  min_driver_age: 23,
  insurance_coverage: 'COMPREHENSIVE',
  insurance_excess: 3000,
  description: 'SUV récent, entretenu en concession, idéal pour la côte et l’arrière-pays.',
};

const moto: Vehicle = {
  ...car,
  id: 'v-moto',
  brand: 'Yamaha',
  model: 'MT-07',
  slug: 'yamaha-mt-07-2023',
  year: 2023,
  vehicle_type: 'MOTORCYCLE' as Vehicle['vehicle_type'],
  category: 'ROADSTER' as Vehicle['category'],
  transmission: 'MANUAL' as Vehicle['transmission'],
  fuel: 'PETROL' as Vehicle['fuel'],
  seats: 2,
  daily_price: 380,
  weekly_price: undefined,
  monthly_price: undefined,
  status: 'AVAILABLE' as Vehicle['status'],
  available_from: undefined,
  engine_cc: 689,
  license_required: 'A' as Vehicle['license_required'],
  images: ['https://example.supabase.co/storage/v1/object/public/vehicles/mt07.webp'],
};

function cardMarkup(vehicle: Vehicle, selectedDays?: number) {
  const { container, unmount } = render(<VehicleCard vehicle={vehicle} selectedDays={selectedDays} />);
  const html = container.innerHTML;
  unmount();
  return html;
}

describe('toHomeVehicle', () => {
  it('ne transmet ni les champs internes ni les champs lourds non affichés', () => {
    const projected = toHomeVehicle(car);
    for (const field of ['license_plate', 'unit_number', 'features', 'description', 'created_at', 'mileage', 'published']) {
      expect(projected).not.toHaveProperty(field);
    }
    for (const field of ['description', 'address', 'banner_url', 'phone', 'whatsapp', 'cancellation_policy', 'latitude']) {
      expect(projected.agency).not.toHaveProperty(field);
    }
    expect(projected).toMatchObject({ id: car.id, slug: car.slug, daily_price: 450, images: car.images });
    expect(projected.agency).toMatchObject({ name: 'Atlas Location', duration_discounts: agency.duration_discounts });
  });

  it('accepte un véhicule sans agence et ignore les champs absents', () => {
    const { agency: _agency, ...withoutAgency } = car;
    void _agency;
    const projected = toHomeVehicles([{ ...withoutAgency, engine_cc: undefined } as Vehicle])[0];
    expect(projected).not.toHaveProperty('agency');
    expect(projected).not.toHaveProperty('engine_cc');
  });

  // Garde-fou : si une carte se met à lire un champ retiré, son rendu diffère et ce test échoue
  it.each([
    ['voiture louée, remises longue durée', car, 8],
    ['voiture sans dates', car, undefined],
    ['moto disponible', moto, 6],
  ])('la carte véhicule rend le même balisage avec les données réduites (%s)', (_label, vehicle, days) => {
    expect(cardMarkup(toHomeVehicle(vehicle), days)).toBe(cardMarkup(vehicle, days));
  });
});
