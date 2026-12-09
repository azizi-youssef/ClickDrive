import { checkMigrations } from '../../scripts/check-migrations.mjs';
import { describe, expect, it } from 'vitest';

type M = { name: string; content: string };
const check = checkMigrations as (current: M[], base: M[] | null) => string[];
const m = (name: string, content = '-- Retour arrière : DROP FUNCTION x();\nSELECT 1;'): M => ({ name, content });
const base = [m('20261201000100_a.sql', 'SELECT 1;'), m('20261202000100_b.sql', 'SELECT 2;')];

describe('check-migrations', () => {
  it('accepte une série valide et une nouvelle migration documentée', () => {
    expect(check([...base, m('20261203000100_c.sql')], base)).toEqual([]);
  });
  it('tolère les anciens noms à 8 chiffres déjà présents', () => {
    const old = [m('20261005_booking_system_v2.sql', 'SELECT 1;')];
    expect(check(old, old)).toEqual([]);
  });
  it('refuse un nom invalide et une version en double', () => {
    const errors = check([m('Mauvais Nom.sql'), m('20261203000100_a.sql'), m('20261203000100_b.sql')], null);
    expect(errors.some((e) => e.includes('nom invalide'))).toBe(true);
    expect(errors.some((e) => e.includes('déjà utilisée'))).toBe(true);
  });
  it('refuse de modifier ou supprimer une migration de la référence', () => {
    expect(check([m('20261201000100_a.sql', 'SELECT 999;'), base[1]!], base).join()).toContain('modifiée');
    expect(check([base[0]!], base).join()).toContain('supprimée');
  });
  it('ignore les différences de fin de ligne', () => {
    expect(check([m('20261201000100_a.sql', 'SELECT 1;'.replace(/^/, '')), base[1]!], [m('20261201000100_a.sql', 'SELECT 1;'), base[1]!])).toEqual([]);
    expect(check([m('20261201000100_x.sql', 'a\r\nb')], [m('20261201000100_x.sql', 'a\nb')])).toEqual([]);
  });
  it('refuse une nouvelle migration plus ancienne que la dernière de la référence', () => {
    expect(check([...base, m('20261201500000_c.sql')], base).join()).toContain('plus ancienne');
  });
  it('refuse une nouvelle migration à 8 chiffres', () => {
    expect(check([...base, m('20261230_c.sql')], base).join()).toContain('14 chiffres');
  });
  it('exige le retour arrière sur une nouvelle migration', () => {
    expect(check([...base, m('20261203000100_c.sql', 'SELECT 1;')], base).join()).toContain('retour arrière');
  });
  it('exige destructive-ok pour une suppression, sauf dans un commentaire', () => {
    const rollback = '-- Retour arrière : voir sauvegarde\n';
    expect(check([...base, m('20261203000100_c.sql', `${rollback}DROP TABLE t;`)], base).join()).toContain('DROP TABLE');
    expect(check([...base, m('20261203000100_c.sql', `${rollback}DELETE FROM t;`)], base).join()).toContain('DELETE sans WHERE');
    expect(check([...base, m('20261203000100_c.sql', `${rollback}-- destructive-ok: table vide\nDROP TABLE t;`)], base)).toEqual([]);
    expect(check([...base, m('20261203000100_c.sql', `${rollback}-- jamais de DROP TABLE ici\nSELECT 1;`)], base)).toEqual([]);
    expect(check([...base, m('20261203000100_c.sql', `${rollback}DELETE FROM t WHERE id = 1;`)], base)).toEqual([]);
  });
});
