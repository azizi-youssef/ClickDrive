# 🚗 ClickDrive — Marketplace de Location de Voitures et de Motos à Nador

[![Next.js 16](https://img.shields.io/badge/Next.js-16-black?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![License](https://img.shields.io/badge/License-Proprietary-E63946?style=for-the-badge)]()

**ClickDrive** est une plateforme SaaS & Marketplace de location de véhicules (voitures et motos) conçue pour moderniser et sécuriser la location à Nador et dans la région de l'Oriental (Aéroport Nador Al-Aroui, Port Beni Ansar, Centre-Ville, Marchica).

Elle connecte les voyageurs et résidents aux agences locales vérifiées avec une disponibilité en temps réel, un moteur de réservation protégé contre le double-booking, des contrats PDF générés à partir des modèles de chaque agence, des notifications par e-mail et WhatsApp, un suivi GPS de la flotte et des espaces de gestion complets (Agences & Super-Admin). Le site est disponible en six langues.

---

<p align="center">
  <img src="frontend/public/UI.png" alt="Aperçu de l'interface ClickDrive" width="900" style="border-radius: 14px; box-shadow: 0 10px 30px rgba(0,0,0,0.12);" />
</p>

<p align="center"><em>Aperçu de la Marketplace ClickDrive — Expérience utilisateur moderne, rapide et responsive</em></p>

---

## 🌟 Fonctionnalités Clés

### 🚘 Pour les Voyageurs & Clients
- **Catalogue & Filtres Avancés** : voitures et motos présentées séparément ; recherche par dates, budget journalier, marque, catégorie, carburant, boîte de vitesses et agence. La page d'accueil et la page Voitures affichent jusqu'à 18 véhicules, avec pagination (retour en haut des résultats à chaque changement de page).
- **Disponibilité en Temps Réel** : badges *« Disponible »* / *« Non disponible »* synchronisés avec le calendrier des réservations actives et les périodes bloquées par l'agence.
- **Demande de Réservation Sécurisée** : choix du véhicule et des dates avec vérification anti-chevauchement, informations du conducteur, point de livraison (Aéroport, Port Beni Ansar, Centre-ville, agence) et récapitulatif tarifaire transparent (prix, caution, durée).
- **Suivi sans compte** : lien signé envoyé au client pour suivre sa demande, télécharger son bon de réservation PDF et laisser un avis après la location.
- **Notifications** : accusés et réponses de l'agence par e-mail (Resend) et WhatsApp (modèles approuvés par Meta), dans la langue de la demande.
- **Six langues** : français, anglais, espagnol, allemand, néerlandais et arabe (écriture de droite à gauche).

### 🏢 Pour les Agences Partenaires (Dashboard Agence)
- **Gestion de Flotte** : ajout, édition et suivi des voitures et des motos (`AVAILABLE`, `RENTED`, `MAINTENANCE`, `BLOCKED`), photos compressées automatiquement, équipements, tarifs dégressifs, assurance et caution. Le formulaire d'ajout guide l'agence en trois étapes, signale le champ en erreur, confirme avant d'abandonner une saisie et n'autorise la publication qu'avec au moins une photo.
- **Abonnements & capacité** : chaque forfait limite le nombre de véhicules ; le contrôle est fait dans l'interface, par l'API et par un déclencheur SQL atomique (voir `docs/abonnements-agences.md`).
- **Calendrier & Demandes** : approbation, rejet avec motif ou proposition d'un véhicule équivalent ; relance automatique de l'agence qui ne répond pas.
- **Remise des clés & Restitution (Handover)** : état des lieux digital (kilométrage, carburant, caution, notes).
- **Contrats** : modèles Word ou formulaires PDF propres à chaque agence, génération en file d'attente (voir `docs/contrats-agences.md`).
- **Suivi GPS** : carte (MapLibre), boîtiers, zones (geofences), alertes et historique des trajets (voir `docs/gps-tracking.md`).
- **Équipe & droits** : invitations, rôles et permissions par agence.
- **Badge « Agence Vérifiée »** pour inspirer confiance aux touristes et aux MRE.

### 🛡️ Pour les Administrateurs Plateforme (Super-Admin)
- **Supervision** : réservations, chiffre d'affaires, flotte, clients, santé du système et messages de contact (alerte en direct).
- **Modération des agences** : validation, suspension ou révocation.
- **Finances** : commission plateforme paramétrable, suivi des montants dus et historique.
- **Notifications** : journal des envois WhatsApp, statut de livraison et modèles actifs.
- **Audit & Permissions** : journal des actions et gestion fine des permissions.

---

## 🏗️ Architecture Technique (Monorepo)

Le projet est un monorepo `npm workspaces` (voir aussi `ARCHITECTURE.md` et `ACCESS_CONTROL.md`) :

```
ClickDrive/
├── frontend/                     # Application principale Next.js 16 (App Router)
│   ├── public/                   # Images, logos, visuels
│   ├── e2e/                      # Tests de bout en bout Playwright
│   ├── src/
│   │   ├── app/
│   │   │   ├── (app)/            # Pages dynamiques : accueil, search, motos, cars, agencies,
│   │   │   │                     #   account, agency, admin, suivi, avis, contrat, login, contact
│   │   │   ├── (site)/           # Pages statiques (ISR) : CGV, confidentialité, mentions, FAQ, à propos
│   │   │   └── api/              # Route Handlers (BFF) : bookings, agencies, admin, contracts,
│   │   │                         #   subscriptions, cron, webhooks (WhatsApp, GPS), health
│   │   ├── components/           # Composants UI (admin, agency, booking, cars, search, ui…)
│   │   ├── lib/                  # Logique métier : services, availability, bookings, contracts,
│   │   │                         #   email, i18n, notifications, rate-limit, supabase, tracking…
│   │   └── tests/                # Tests de scénarios (WhatsApp, i18n, sécurité, abonnements…)
│   └── package.json
│
├── packages/shared/              # @clickdrive/shared : statuts de réservation, machine d'états,
│                                 #   rôles et permissions, schémas Zod partagés
│
├── backend/                      # API Express historique + schéma et migrations Supabase
│   └── supabase/migrations/      # Source de vérité de la base de données (PostgreSQL)
│
├── docs/                         # Audits, runbooks et guides d'exploitation
├── .github/workflows/            # CI et tâches planifiées (relances, abonnements, GPS, contrats)
└── package.json                  # Racine des workspaces et scripts globaux
```

> Le frontend utilise ses propres Route Handlers (`/api/*`). Le backend Express est conservé pour l'historique et les scripts d'infrastructure ; il n'est pas nécessaire au fonctionnement du site.

---

## 🔄 Flux & Cycle de Vie des Réservations

```mermaid
stateDiagram-v2
    [*] --> REQUESTED: Demande émise par le client (Formulaire + CIN)
    REQUESTED --> SENT_TO_AGENCY: Notification agence & création dossier
    SENT_TO_AGENCY --> AGENCY_REVIEW: Consultation par l'agence partenaire

    AGENCY_REVIEW --> APPROVED: Agence accepte la réservation
    AGENCY_REVIEW --> REJECTED: Agence refuse (motif ou complet)
    AGENCY_REVIEW --> ALTERNATIVE_PROPOSED: Agence propose un véhicule équivalent

    APPROVED --> READY_FOR_PICKUP: Véhicule préparé & dates confirmées
    READY_FOR_PICKUP --> ACTIVE: Remise des clés (Handover kilométrage & carburant)
    ACTIVE --> COMPLETED: Restitution véhicule & restitution caution

    REJECTED --> [*]
    COMPLETED --> [*]
```

Les statuts canoniques sont définis dans `packages/shared/src/booking-status.ts` : `REQUESTED`, `UNDER_REVIEW`, `SENT_TO_AGENCY`, `AGENCY_REVIEW`, `APPROVED`, `REJECTED`, `ALTERNATIVE_PROPOSED`, `READY_FOR_PICKUP`, `ACTIVE`, `COMPLETED`, `CANCELLED`, `EXPIRED`, `NO_SHOW` (plus `PENDING` et `CONFIRMED`, anciens statuts normalisés vers `REQUESTED` et `APPROVED`).

### Protection Anti-Double-Booking
Une fonction PostgreSQL dédiée (`vehicle_availability`) et une validation Zod stricte :
- détectent les chevauchements de dates (`daterange &&`) ;
- tiennent compte des statuts bloquants : `APPROVED`, `CONFIRMED`, `READY_FOR_PICKUP`, `ACTIVE` ;
- excluent les véhicules indisponibles dès la sélection des dates.

### Relances automatiques
Des tâches planifiées (GitHub Actions → routes `/api/cron/*`, protégées par `CRON_SECRET`) relancent l'agence qui n'a pas répondu, proposent des alternatives au client en attente, demandent un avis après la location, appliquent les échéances d'abonnement, traitent la file des contrats et la maintenance GPS.

---

## 🛠️ Stack Technologique

| Domaine | Technologies |
|---|---|
| **Frontend** | [Next.js 16](https://nextjs.org/) (App Router, Turbopack), [React 19](https://react.dev/), [TypeScript 5](https://www.typescriptlang.org/) |
| **Styling & UI** | [Tailwind CSS](https://tailwindcss.com/), [Framer Motion](https://www.framer.com/motion/), [Lucide React](https://lucide.dev/) |
| **Cartographie** | [MapLibre GL](https://maplibre.org/) (fond OpenFreeMap) |
| **Base de Données** | [PostgreSQL](https://www.postgresql.org/) via [Supabase](https://supabase.com/) (RLS, déclencheurs, RPC, Storage) |
| **Authentification** | Supabase Auth (sessions JWT, rôles plateforme et rôles d'agence) |
| **Validation** | [Zod](https://zod.dev/) (schémas partagés) |
| **Documents** | [jsPDF](https://github.com/parallax/jsPDF), [pdf-lib](https://pdf-lib.js.org/), [docxtemplater](https://docxtemplater.com/) (contrats) |
| **Messagerie** | [Resend](https://resend.com/) (e-mails), WhatsApp Cloud API (modèles Meta) |
| **Sécurité & Performance** | Limiteur de débit Upstash Redis avec repli SQL, idempotence des requêtes, liens signés, protection anti-désintermédiation |
| **Tests** | [Vitest](https://vitest.dev/), Testing Library, [Playwright](https://playwright.dev/) |

---

## 🚀 Démarrage Rapide

### Prérequis
- [Node.js](https://nodejs.org/) **22.12 ou supérieur**
- [npm](https://www.npmjs.com/) 10 ou supérieur
- Un projet Supabase actif

### 1. Cloner le Répertoire
```bash
git clone https://github.com/azizi-youssef/ClickDrive.git
cd ClickDrive
```

### 2. Installer les Dépendances du Monorepo
```bash
npm install
```

### 3. Configurer les Variables d'Environnement
Copiez `frontend/.env.example` vers `frontend/.env.local`, puis renseignez au minimum :
```env
NEXT_PUBLIC_SUPABASE_URL=https://votre-projet.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=votre_anon_key
# Utilisée exclusivement côté serveur
SUPABASE_SERVICE_ROLE_KEY=votre_service_role_key
NEXT_PUBLIC_APP_URL=http://localhost:3000
# Signature des liens envoyés au client (PDF, suivi, avis)
BOOKING_LINK_SECRET=une_valeur_aleatoire_de_64_hex
```

Les autres variables sont facultatives en développement : e-mails (`RESEND_API_KEY`, `EMAIL_FROM`), WhatsApp (`WHATSAPP_*`), limiteur partagé (`UPSTASH_*`), contrats (`CONTRACT_*`), GPS (`TRACKING_WEBHOOK_SECRET_*`, `NEXT_PUBLIC_MAP_STYLE_URL`) et tâches planifiées (`CRON_SECRET`). Sans configuration, un envoi est « ignoré » et jamais présenté comme réussi. La liste complète et ses effets sont dans `docs/configuration-production.md`.

Générer un secret :
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 4. Appliquer les Migrations
`backend/supabase/migrations/` est la source de vérité de la base. Vérifiez la cible avant d'appliquer (`npx supabase db push --dry-run`) et suivez la procédure de `docs/configuration-production.md`.

### 5. Lancer le Projet
```bash
npm run dev
```

L'application est accessible sur **`http://localhost:3000`**.

---

## 📜 Scripts Disponibles

À la racine :

| Commande | Description |
|---|---|
| `npm run dev` | Démarre le frontend Next.js (`localhost:3000`) |
| `npm run dev:legacy` | Démarre le frontend et l'API Express historique en parallèle |
| `npm run build` | Compile le package partagé, le backend et l'application Next.js |
| `npm run build:frontend` | Compile le package partagé et le frontend seulement |
| `npm run lint` | Vérification ESLint du frontend et du package partagé |
| `npm run typecheck` | Vérification TypeScript du frontend |
| `npm run test` | Tests unitaires et de base de données du frontend |

Dans `frontend/` :

| Commande | Description |
|---|---|
| `npm run test:unit` | Tests Vitest (hors base de données) |
| `npm run test:db` | Tests de règles de base de données |
| `npm run test:coverage` | Tests avec rapport de couverture |
| `npm run test:e2e` | Tests Playwright de bout en bout (`test:e2e:public` : parcours publics) |
| `npm run test:legacy` | Anciens scénarios exécutés avec `tsx` |
| `npm run check:migrations` | Contrôle des règles de nommage et d'immutabilité des migrations |

L'intégration continue (`.github/workflows/ci.yml`) exécute l'audit des dépendances, les règles de migrations, le lint, TypeScript, les tests et le build.

---

## 🔒 Sécurité et Protection de la Plateforme

1. **Anti-Désintermédiation** : les coordonnées directes des agences sont masquées sur le catalogue public afin de protéger le modèle de la marketplace.
2. **Idempotence des Réservations** : une empreinte unique (`idempotency_fingerprint`) évite les doublons en cas de double-clic ou de coupure réseau.
3. **Limitation de Débit** : limiteur partagé Upstash Redis avec repli SQL (`consume_api_rate_limit`) sur les formulaires et routes sensibles.
4. **Row Level Security (RLS)** : chaque agence ne lit et ne modifie que ses propres véhicules et dossiers.
5. **Liens signés** : le PDF, le suivi et l'avis d'un dossier ne sont accessibles qu'avec un lien signé (`BOOKING_LINK_SECRET`).
6. **Webhooks authentifiés** : la signature `X-Hub-Signature-256` de WhatsApp et les secrets GPS sont vérifiés ; sans secret en production, la route refuse la requête.
7. **Tâches planifiées protégées** : chaque route `/api/cron/*` exige `Authorization: Bearer CRON_SECRET`.
8. **Capacité des forfaits** : contrôlée à la fois par l'API et par un déclencheur SQL, même en cas d'ajouts simultanés.

---

## 📚 Documentation

| Sujet | Fichier |
|---|---|
| Architecture générale | `ARCHITECTURE.md` |
| Contrôle d'accès et permissions | `ACCESS_CONTROL.md` |
| Configuration de production et migrations | `docs/configuration-production.md` |
| Abonnements et capacité des agences | `docs/abonnements-agences.md` |
| Contrats Word / PDF des agences | `docs/contrats-agences.md` |
| Suivi GPS | `docs/gps-tracking.md` |
| Modèles WhatsApp à soumettre à Meta | `docs/whatsapp-templates.md` |
| CI/CD et staging | `docs/ci-cd-staging.md` |
| Audits (technique, UI/UX, design system, infrastructure) | `docs/audit-*.md`, `docs/design-system-audit.md` |

---

## 👥 Auteur & Contribution

Développé par **[Youssef Azizi](https://github.com/azizi-youssef)** — ClickDrive.
Pour toute question, partenariat agence ou signalement de bug, n'hésitez pas à ouvrir une issue ou à contacter l'équipe support locale à Nador.
