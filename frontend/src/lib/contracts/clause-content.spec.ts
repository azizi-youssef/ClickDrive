import { describe, expect, it } from 'vitest';
import { sanitizeClauseContent } from './customization';
import { extractPlaceholders } from './engine';

describe('sanitizeClauseContent', () => {
  it('conserve les variables bien formées (normalisées) et retire toute autre accolade', () => {
    expect(sanitizeClauseContent('Locataire : {{ customer.full_name }} — réf. {{booking.reference}} {pas une variable} }{', 500)).toBe(
      'Locataire : {{customer.full_name}} — réf. {{booking.reference}} pas une variable'
    );
  });

  it('une variable mal formée (espaces internes, caractères interdits) est neutralisée, jamais conservée', () => {
    const cleaned = sanitizeClauseContent('{{a b}} {{x;y}} {{ }} {{agency.name}}', 500);
    expect(extractPlaceholders(cleaned)).toEqual(['agency.name']);
    // Les accolades des jetons mal formés disparaissent : ils deviennent du texte inerte
    expect(cleaned).toBe('a b x;y {{agency.name}}');
  });

  it('retire contrôles et surcharges bidirectionnelles, garde les retours à la ligne utiles et borne la longueur', () => {
    expect(sanitizeClauseContent('Ligne 1\u0000\r\n\r\n\r\n‮Évil‬\nLigne 3', 500)).toBe('Ligne 1\n\nÉvil\nLigne 3');
    expect(sanitizeClauseContent('x'.repeat(100), 10)).toHaveLength(10);
    expect(sanitizeClauseContent('محمد {{customer.full_name}} العلوي', 500)).toBe('محمد {{customer.full_name}} العلوي');
  });
});
