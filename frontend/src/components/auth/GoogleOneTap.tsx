'use client';

import { useEffect } from 'react';
import { createClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { isSafeRedirect } from '@/lib/auth/login-portals';

/**
 * Google One Tap (Google Identity Services) : propose la connexion en un geste avec le compte Google
 * déjà ouvert dans le navigateur. Le jeton d'identité est échangé contre une session Supabase
 * (`signInWithIdToken`) ; aucun aller-retour par /auth/callback.
 *
 * Inactif tant que NEXT_PUBLIC_GOOGLE_CLIENT_ID n'est pas défini. Le même identifiant client Web doit
 * être renseigné dans Supabase (Authentication > Providers > Google) et l'origine du site autorisée
 * dans la console Google Cloud.
 */

const GIS_SRC = 'https://accounts.google.com/gsi/client';

interface CredentialResponse {
  credential?: string;
}

interface GoogleIdApi {
  initialize: (config: Record<string, unknown>) => void;
  prompt: () => void;
  cancel: () => void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleIdApi } };
  }
}

let scriptPromise: Promise<void> | null = null;

function loadGis(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = GIS_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null;
        script.remove();
        reject(new Error('gis_load_failed'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

export function GoogleOneTap({ next = '/account' }: { next?: string }) {
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim();

  useEffect(() => {
    if (!clientId || !isSupabaseConfigured()) return;
    const supabase = createClient();
    if (!supabase) return;

    let cancelled = false;
    const destination = isSafeRedirect(next) ? next : '/account';

    (async () => {
      const { data } = await supabase.auth.getSession();
      if (cancelled || data.session) return; // déjà connecté : aucune invite

      try {
        await loadGis();
      } catch {
        return; // script bloqué (extension, réseau) : le bouton Google reste disponible
      }
      const gis = window.google?.accounts?.id;
      if (cancelled || !gis) return;

      const nonce = randomNonce();
      const hashedNonce = await sha256Hex(nonce);
      if (cancelled) return;

      gis.initialize({
        client_id: clientId,
        nonce: hashedNonce,
        use_fedcm_for_prompt: true,
        itp_support: true,
        auto_select: false,
        cancel_on_tap_outside: true,
        callback: async ({ credential }: CredentialResponse) => {
          if (!credential) return;
          const { error } = await supabase.auth.signInWithIdToken({
            provider: 'google',
            token: credential,
            nonce,
          });
          if (error) {
            console.error('Erreur Google One Tap:', error.message);
            return;
          }
          window.location.assign(destination);
        },
      });
      gis.prompt();
    })();

    return () => {
      cancelled = true;
      window.google?.accounts?.id?.cancel();
    };
  }, [clientId, next]);

  return null;
}
