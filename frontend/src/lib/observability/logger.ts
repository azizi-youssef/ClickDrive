import { currentRequestContext } from './context';
import { redact } from './redact';

/**
 * Journal structuré : une ligne JSON par évènement (niveau, date, évènement, identifiant de requête, champs).
 * Les plateformes d'hébergement (Vercel, drains de logs) l'indexent telle quelle. Tout champ passe par `redact` :
 * aucun mot de passe, jeton, e-mail, téléphone, CIN ou permis n'est écrit, même par erreur d'un appelant.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const configured = process.env.LOG_LEVEL?.toLowerCase() as Level | undefined;
  return RANK[configured && configured in RANK ? configured : 'info'];
}

function write(level: Level, event: string, fields?: Record<string, unknown>): void {
  if (RANK[level] < threshold()) return;
  const context = currentRequestContext();
  const line = {
    level,
    time: new Date().toISOString(),
    service: 'clickdrive',
    env: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    event,
    ...(context ? { requestId: context.requestId, route: context.route, method: context.method } : {}),
    ...(fields ? (redact(fields) as Record<string, unknown>) : {}),
  };
  let text: string;
  try {
    text = JSON.stringify(line);
  } catch {
    text = JSON.stringify({ level, time: line.time, event, error: 'journal non sérialisable' });
  }
  // Le niveau console suit le niveau du journal : Vercel le reprend pour filtrer erreurs et avertissements
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}

export const logger = {
  debug: (event: string, fields?: Record<string, unknown>) => write('debug', event, fields),
  info: (event: string, fields?: Record<string, unknown>) => write('info', event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => write('warn', event, fields),
  error: (event: string, fields?: Record<string, unknown>) => write('error', event, fields),
};
