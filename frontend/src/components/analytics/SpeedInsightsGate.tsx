import { SpeedInsights } from '@vercel/speed-insights/next';

/**
 * Mesures de performance réelles (Core Web Vitals) de Vercel Speed Insights : sans cookie, script servi par le site
 * lui-même (/_vercel/speed-insights). Désactivé tant que NEXT_PUBLIC_SPEED_INSIGHTS n'est pas « 1 » ; à activer aussi
 * dans le tableau de bord Vercel du projet (onglet Speed Insights). Hors Vercel le composant ne fait rien.
 */
export function SpeedInsightsGate() {
  if (process.env.NEXT_PUBLIC_SPEED_INSIGHTS !== '1') return null;
  return <SpeedInsights />;
}
