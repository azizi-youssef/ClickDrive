import { useState } from 'react';

const UNSET = Symbol('unset');

/**
 * Exécute `reset` pendant le rendu quand une dépendance change (et au premier rendu), à la place d'un effet qui
 * appellerait setState juste après : le composant ne s'affiche jamais avec l'ancien état, et il n'y a pas de rendu en trop.
 * C'est le schéma « ajuster l'état pendant le rendu » de React : à réserver aux remises à zéro d'état dérivées de props
 * (formulaire rechargé quand l'élément édité change, champs vidés à la fermeture d'une fenêtre…).
 */
export function useResetOnChange(deps: readonly unknown[], reset: () => void): void {
  const [previous, setPrevious] = useState<readonly unknown[] | typeof UNSET>(UNSET);
  const changed = previous === UNSET || previous.length !== deps.length || deps.some((value, index) => !Object.is(value, previous[index]));
  if (changed) {
    setPrevious(deps);
    reset();
  }
}
