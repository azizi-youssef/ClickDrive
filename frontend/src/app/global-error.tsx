'use client';

/**
 * Dernier filet : l'erreur est survenue dans le layout racine lui-même (aucun fournisseur, aucune feuille de style).
 * Document autonome, bilingue (la langue de l'utilisateur n'est pas connue ici), styles en ligne.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <html lang="fr">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'system-ui, Segoe UI, Roboto, Arial, sans-serif',
          background: '#F7F8FA',
          color: '#0B1220',
          textAlign: 'center',
          padding: 24,
        }}
      >
        <main>
          <h1 role="alert" style={{ fontSize: 26, margin: '0 0 12px' }}>
            Une erreur est survenue / Something went wrong
          </h1>
          <p style={{ maxWidth: 420, margin: '0 auto 24px', color: '#475467', lineHeight: 1.5 }}>
            Ce service est momentanément indisponible. Réessayez dans un instant.
            <br />
            The service is temporarily unavailable. Please try again.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              minHeight: 44,
              padding: '0 24px',
              border: 0,
              borderRadius: 12,
              background: '#C92F3B',
              color: '#fff',
              fontSize: 15,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Réessayer / Try again
          </button>
          {digest ? <p style={{ marginTop: 20, fontSize: 12, color: '#667085' }}>Ref : {digest}</p> : null}
        </main>
      </body>
    </html>
  );
}
