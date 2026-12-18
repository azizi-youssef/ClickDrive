import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

// Mesure d'audience Plausible (sans cookie) : son origine n'est autorisée que si elle est configurée
const analyticsOrigin = (() => {
  if (!process.env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN?.trim()) return "";
  try {
    const url = new URL(process.env.NEXT_PUBLIC_PLAUSIBLE_SRC?.trim() || "https://plausible.io/js/script.js");
    return url.protocol === "https:" ? url.origin : "";
  } catch {
    return "";
  }
})();

/* Projet Supabase du site : seules ses images et son API sont autorisées (pas tout *.supabase.co). */
const DEFAULT_SUPABASE_HOST = "wviqbscbnrrpxpojhqql.supabase.co";
const supabaseHosts = new Set([DEFAULT_SUPABASE_HOST]);
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (supabaseUrl) {
  try {
    const supabaseOrigin = new URL(supabaseUrl);
    if (supabaseOrigin.protocol === "https:") supabaseHosts.add(supabaseOrigin.hostname);
  } catch {
    // Ignore invalid url
  }
}

const remotePatterns: NonNullable<
  NonNullable<NextConfig["images"]>["remotePatterns"]
> = [
  {
    protocol: "https",
    hostname: "images.unsplash.com",
    pathname: "/**",
  },
  // Fichiers publics du stockage uniquement (pas les URL signées ni l'API)
  ...[...supabaseHosts].map((hostname) => ({
    protocol: "https" as const,
    hostname,
    pathname: "/storage/v1/object/public/**",
  })),
];

/* Fond de carte MapLibre (suivi GPS) : seules les origines configurées sont autorisées, aucune par défaut en production.
   Développement sans configuration : tuiles OpenStreetMap (voir lib/tracking/map-config.ts). */
function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    // Les gabarits de tuiles contiennent {z}/{x}/{y} : on ne garde que l'origine
    const url = new URL(value.trim().replace(/\{[a-z]\}/gi, "0"));
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}
const mapOrigins = new Set<string>(
  [
    originOf(process.env.NEXT_PUBLIC_MAP_STYLE_URL),
    originOf(process.env.NEXT_PUBLIC_MAP_TILES_URL),
    ...(process.env.NEXT_PUBLIC_MAP_EXTRA_ORIGINS ?? "").split(",").map((entry) => originOf(entry)),
    !isProduction ? "https://tile.openstreetmap.org" : null,
  ].filter((origin): origin is string => Boolean(origin))
);
// Google One Tap (Google Identity Services) : ne s'ouvre à accounts.google.com que si l'identifiant client est défini
const googleOneTap = Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim());
const gsi = "https://accounts.google.com/gsi/";
const mapSources = mapOrigins.size > 0 ? ` ${[...mapOrigins].join(" ")}` : "";

const supabaseHttps = [...supabaseHosts].map((host) => `https://${host}`).join(" ");
const supabaseWss = [...supabaseHosts].map((host) => `wss://${host}`).join(" ");

/* -------------------------------------------------------------------------- */
/* Security Headers                                                           */
/* -------------------------------------------------------------------------- */

const securityHeaders = [
  // Prevent clickjacking
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  // Stop MIME-type sniffing
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Ancien filtre XSS désactivé : obsolète et lui-même source de fuites ; la CSP prend le relais
  { key: "X-XSS-Protection", value: "0" },
  // Control referrer information
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Restrict browser features
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(self), payment=()",
  },
  // HSTS – force HTTPS (enable only in production behind HTTPS)
  ...(isProduction
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
      ]
    : []),
  // Content-Security-Policy
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      // Scripts : 'unsafe-inline' requis par les scripts inline de Next.js ; 'unsafe-eval' seulement en dev (Fast Refresh)
      `script-src 'self' 'unsafe-inline'${isProduction ? "" : " 'unsafe-eval'"}${analyticsOrigin ? ` ${analyticsOrigin}` : ""}${googleOneTap ? ` ${gsi}client` : ""}`,
      // Styles: self + inline (Tailwind generates inline styles)
      `style-src 'self' 'unsafe-inline'${googleOneTap ? ` ${gsi}style` : ""}`,
      // Polices auto-hébergées (next/font/local)
      "font-src 'self'",
      // Images: self + stockage Supabase du projet + Unsplash + data URIs
      // + photos de profil des comptes Google (lh3.googleusercontent.com et variantes lhN)
      `img-src 'self' data: blob: ${supabaseHttps} https://images.unsplash.com https://*.googleusercontent.com${mapSources}`,
      // Connections: self + API & Realtime du projet Supabase
      `connect-src 'self' ${supabaseHttps} ${supabaseWss}${analyticsOrigin ? ` ${analyticsOrigin}` : ""}${mapSources}${googleOneTap ? ` ${gsi}` : ""}`,
      // Cadre de l'invite One Tap (Google Identity Services)
      ...(googleOneTap ? [`frame-src ${gsi}`] : []),
      // Workers: self
      "worker-src 'self' blob:",
      // Aucun plugin (Flash, applets…)
      "object-src 'none'",
      // Frame ancestors: deny by default (same as X-Frame-Options)
      "frame-ancestors 'self'",
      // Form submissions to self only
      "form-action 'self'",
      // Base URI
      "base-uri 'self'",
      ...(isProduction ? ["upgrade-insecure-requests"] : []),
    ].join("; "),
  },
];

/**
 * Le PDF d'un contrat s'affiche dans un cadre de la même origine : le lecteur PDF du navigateur est un objet intégré, que
 * « object-src none » bloquerait (cadre vide). Seule cette réponse reçoit donc une politique dédiée, sans ouvrir le
 * reste de l'application : aucun script, style ou connexion, et seule la même origine peut l'afficher.
 */
const CONTRACT_DOCUMENT_SOURCE = "/api/agencies/:id/contracts/:contractId/document";
const contractDocumentHeaders = securityHeaders.map((header) =>
  header.key === "Content-Security-Policy"
    ? { key: header.key, value: "default-src 'none'; object-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'" }
    : header
);

/**
 * Espace agence : l'aperçu d'un modèle de contrat est un PDF créé dans le navigateur (adresse blob:) et affiché dans un
 * cadre qui HÉRITE de la politique de la page ; « object-src none » y bloquerait le lecteur PDF (cadre « interdit »).
 * Seul l'espace agence l'autorise pour la même origine et blob: ; le reste du site garde « object-src none ».
 */
const agencyAreaHeaders = securityHeaders.map((header) =>
  header.key === "Content-Security-Policy"
    ? { key: header.key, value: header.value.replace("object-src 'none'", "object-src 'self' blob:") }
    : header
);

const nextConfig: NextConfig = {
  // Deux layouts racine (app/(app) et app/(site)/[lang]) : la page 404 du site est définie dans app/global-not-found.tsx
  experimental: { globalNotFound: true },
  transpilePackages: ["@clickdrive/shared"],
  outputFileTracingIncludes: {
    "/api/admin/agencies/sync-logos": [
      "./public/logo_marchicacar.jpeg",
      "./public/logo_Krinicar.jpeg",
    ],
  },
  images: {
    remotePatterns,
    // En développement, désactiver le proxy d'optimisation Next.js pour éviter les timeouts 504
    // sur les fichiers du stockage Supabase (les images sont chargées directement par le navigateur).
    unoptimized: process.env.NEXT_IMAGE_UNOPTIMIZED === "true" || !isProduction,
    // Enable size optimization
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 3600,
    // quality={70} is used on hero images; 75 is the Next.js default → list both
    qualities: [70, 75],
  },
  // Apply security headers to all routes
  async headers() {
    return [
      {
        source: "/((?!agency(?:/|$)|api/agencies/[^/]+/contracts/[^/]+/document$).*)",
        headers: securityHeaders,
      },
      { source: "/agency/:path*", headers: agencyAreaHeaders },
      { source: CONTRACT_DOCUMENT_SOURCE, headers: contractDocumentHeaders },
    ];
  },
  // Compress output
  compress: true,
  // Enable React strict mode for catching potential issues
  reactStrictMode: true,
  // Power header
  poweredByHeader: false,
};

export default nextConfig;
