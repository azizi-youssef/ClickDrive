import { describe, expect, it } from 'vitest';
import { filterCatalogVehicles } from './public-filters';
import { testVehicle } from '@/tests/fixtures/vehicle';

const AGENCY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AGENCY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// Ordre du catalogue : mis en avant puis récents (celui que renvoie la base)
const catalog = [
  testVehicle({ id: 'v1', agency_id: AGENCY_A, brand: 'Renault', model: 'Clio', category: 'Économique', transmission: 'MANUAL', fuel: 'DIESEL', daily_price: 350, featured: true }),
  testVehicle({ id: 'v2', agency_id: AGENCY_A, brand: 'Hyundai', model: 'Tucson', category: 'SUV', transmission: 'AUTOMATIC', fuel: 'GASOLINE', daily_price: 700 }),
  testVehicle({ id: 'v3', agency_id: AGENCY_B, brand: 'Dacia', model: 'Logan', category: 'Économique', transmission: 'MANUAL', fuel: 'GASOLINE', daily_price: 250 }),
  testVehicle({ id: 'v4', agency_id: AGENCY_B, brand: 'Renault', model: 'Captur', category: 'SUV', transmission: 'AUTOMATIC', fuel: 'DIESEL', daily_price: 500 }),
];
const ids = (list: { id: string }[]) => list.map((vehicle) => vehicle.id);

describe('filterCatalogVehicles', () => {
  it('sans filtre : toute la liste, dans l’ordre du catalogue', () => {
    expect(ids(filterCatalogVehicles(catalog))).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(ids(filterCatalogVehicles(catalog, { sortBy: 'newest' }))).toEqual(['v1', 'v2', 'v3', 'v4']);
  });

  it('filtre par agence, catégorie et marque sans tenir compte de la casse', () => {
    expect(ids(filterCatalogVehicles(catalog, { agencyId: AGENCY_B }))).toEqual(['v3', 'v4']);
    expect(ids(filterCatalogVehicles(catalog, { category: 'suv' }))).toEqual(['v2', 'v4']);
    expect(ids(filterCatalogVehicles(catalog, { brand: 'RENAULT' }))).toEqual(['v1', 'v4']);
  });

  it('« Tous les types » ne filtre pas ; un joker n’est pas un motif', () => {
    expect(ids(filterCatalogVehicles(catalog, { category: 'Tous les types' }))).toHaveLength(4);
    expect(filterCatalogVehicles(catalog, { category: '%' })).toEqual([]);
    expect(filterCatalogVehicles(catalog, { brand: 'Ren_ult' })).toEqual([]);
  });

  it('boîte et carburant exacts, filtres cumulés', () => {
    expect(ids(filterCatalogVehicles(catalog, { transmission: 'AUTOMATIC' }))).toEqual(['v2', 'v4']);
    expect(ids(filterCatalogVehicles(catalog, { fuel: 'DIESEL' }))).toEqual(['v1', 'v4']);
    expect(ids(filterCatalogVehicles(catalog, { transmission: 'AUTOMATIC', fuel: 'DIESEL', brand: 'Renault' }))).toEqual(['v4']);
  });

  it('bornes de prix incluses ; 0 vaut « sans borne » comme côté base', () => {
    expect(ids(filterCatalogVehicles(catalog, { minPrice: 350, maxPrice: 500 }))).toEqual(['v1', 'v4']);
    expect(ids(filterCatalogVehicles(catalog, { minPrice: 0, maxPrice: 0 }))).toHaveLength(4);
    expect(ids(filterCatalogVehicles(catalog, { minPrice: Number.NaN }))).toHaveLength(4);
  });

  it('tri par prix sans modifier la liste en cache', () => {
    const before = ids(catalog);
    expect(ids(filterCatalogVehicles(catalog, { sortBy: 'price_asc' }))).toEqual(['v3', 'v1', 'v4', 'v2']);
    expect(ids(filterCatalogVehicles(catalog, { sortBy: 'price_desc' }))).toEqual(['v2', 'v4', 'v1', 'v3']);
    expect(ids(catalog)).toEqual(before);
  });
});
