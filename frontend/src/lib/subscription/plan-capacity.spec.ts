import { describe, expect, it } from 'vitest';
import { VEHICLE_SCOPE, planMaxLabel, planRangeWithScope, withCapacityFeatures } from './plan-capacity';

describe('capacité d’une formule : voitures et motos confondues', () => {
  it('« De 5 à 15 véhicules » précise que le plafond couvre les deux types', () => {
    expect(planRangeWithScope({ min_vehicles: 5, max_vehicles: 15 })).toBe('De 5 à 15 véhicules (voitures et motos confondues)');
    expect(planMaxLabel({ max_vehicles: 15 })).toBe(`Maximum 15 véhicules, ${VEHICLE_SCOPE}`);
  });

  it('capacité illimitée', () => {
    expect(planRangeWithScope({ min_vehicles: 36, max_vehicles: null })).toContain('36 véhicules et plus');
    expect(planMaxLabel({ max_vehicles: null })).toBe('Véhicules illimités');
  });

  it('les lignes figées en base sont recalculées depuis la capacité réelle', () => {
    const stored = ['De 16 à 25 véhicules actifs au catalogue', 'Exports Excel', 'Au-delà de 45 véhicules : limite sur mesure sur devis'];
    expect(withCapacityFeatures(stored, { min_vehicles: 16, max_vehicles: 30 })).toEqual([
      'Maximum 30 véhicules actifs (voitures et motos confondues)',
      'Exports Excel',
      'Au-delà de 30 véhicules : limite sur mesure sur devis',
    ]);
  });
});
