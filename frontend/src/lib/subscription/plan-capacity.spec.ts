import { describe, expect, it } from 'vitest';
import { planMaxLabel, planRangeWithScope, withCapacityFeatures } from './plan-capacity';

describe('capacité d’une formule : quota séparé voitures / motos', () => {
  it('Starter : 15 voitures ET 15 motos', () => {
    expect(planRangeWithScope({ min_vehicles: 5, max_vehicles: 15 })).toBe('De 5 à 15 véhicules par type');
    expect(planMaxLabel({ max_vehicles: 15 })).toBe('Maximum 15 voitures et 15 motos');
  });

  it('capacité illimitée', () => {
    expect(planRangeWithScope({ min_vehicles: 36, max_vehicles: null })).toContain('36 véhicules et plus');
    expect(planMaxLabel({ max_vehicles: null })).toBe('Véhicules illimités');
  });

  it('les lignes figées en base sont recalculées depuis la capacité réelle', () => {
    const stored = ['De 16 à 25 véhicules actifs au catalogue', 'Exports Excel', 'Au-delà de 45 véhicules : limite sur mesure sur devis'];
    expect(withCapacityFeatures(stored, { min_vehicles: 16, max_vehicles: 30 })).toEqual([
      'Jusqu’à 30 voitures et 30 motos actives',
      'Exports Excel',
      'Au-delà de 30 voitures ou motos : limite sur mesure sur devis',
    ]);
  });

  it('ligne déjà reformulée : laissée telle quelle', () => {
    expect(withCapacityFeatures(['Jusqu’à 15 voitures et 15 motos actives'], { min_vehicles: 1, max_vehicles: 15 })).toEqual([
      'Jusqu’à 15 voitures et 15 motos actives',
    ]);
  });
});
