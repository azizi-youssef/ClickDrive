import { NextResponse } from 'next/server';

/**
 * Enveloppe commune des réponses JSON des routes API : `{ success: true, data }` ou `{ success: false, error }`.
 * Un seul endroit définit la forme (ordre des clés compris) ; les routes qui renvoient d'autres champs
 * (`meta`, `pagination`, `code`…) continuent d'utiliser `NextResponse.json` directement.
 */

type Init = Omit<ResponseInit, 'status'>;

/** Succès : `{ success: true, data }`, statut 200 par défaut (201 à la création…) */
export function apiOk<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ success: true, data }, init);
}

/** Échec : `{ success: false, error }` avec le statut HTTP donné. `error` est un message destiné à l'utilisateur. */
export function apiFail(error: string, status: number, init?: Init) {
  return NextResponse.json({ success: false, error }, { ...init, status });
}
