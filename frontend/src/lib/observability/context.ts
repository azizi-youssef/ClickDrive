import { AsyncLocalStorage } from 'node:async_hooks';

/** Contexte de la requête en cours : permet à tout journal d'indiquer l'identifiant sans le passer partout */
export type RequestContext = { requestId: string; route?: string; method?: string };

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}
