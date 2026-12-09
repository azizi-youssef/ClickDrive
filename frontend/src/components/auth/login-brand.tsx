'use client';

import React from 'react';
import Image from 'next/image';
import { brandLogo } from '@/lib/brand/logo';
import Link from '@/components/i18n/LocalizedLink';
import { Building2, Calendar, CarFront, MapPin, MessageSquare, UserRound, UsersRound } from 'lucide-react';
import { type LoginPortal } from '@/lib/auth/login-portals';
import { type LoginMessages } from '@/lib/i18n/messages/login.fr';

export type PortalCopy = LoginMessages['client'];

/** Portails agence et administration : en français, comme leurs tableaux de bord */
export const PRO_PORTAL_COPY: Record<Exclude<LoginPortal, 'client'>, PortalCopy> = {
  agency: {
    eyebrow: 'Portail partenaire',
    title: 'Votre flotte,',
    titleAccent: 'sous contrôle.',
    copy: 'Gérez véhicules, tarifs et réservations depuis un seul tableau de bord.',
    formSubtitle: 'E-mail professionnel pour accéder à votre flotte et vos réservations.',
    emailPlaceholder: 'contact@votre-agence.ma',
    emailLabel: 'E-mail professionnel',
    trust: 'Accès réservé aux agences partenaires autorisées.',
    help: 'Mot de passe oublié ou agence non activée ? Contactez le responsable ClickDrive.',
    submitLabel: 'Accéder à mon espace',
  },
  admin: {
    eyebrow: 'Administration plateforme',
    title: 'Votre parc,',
    titleAccent: 'sous contrôle.',
    copy: 'Validez les agences, les abonnements et la marketplace depuis l’administration.',
    formSubtitle: 'Connectez-vous pour gérer la plateforme ClickDrive.',
    emailPlaceholder: 'admin@clickdrive.ma',
    emailLabel: 'Adresse e-mail',
    trust: 'Accès réservé aux administrateurs autorisés.',
    help: 'Contactez le responsable ClickDrive pour vérifier votre compte ou réinitialiser votre mot de passe.',
    submitLabel: 'Se connecter',
  },
};

export function portalCopy(portal: LoginPortal, s: LoginMessages): PortalCopy {
  return portal === 'client' ? s.client : PRO_PORTAL_COPY[portal];
}

export const CLIENT_FEATURE_ICONS = [CarFront, UserRound, Calendar];

export const PRO_PORTAL_FEATURES: Record<
  Exclude<LoginPortal, 'client'>,
  { icon: React.ComponentType<{ className?: string }>; label: string }[]
> = {
  agency: [
    { icon: CarFront, label: 'Flotte' },
    { icon: Building2, label: 'Agence' },
    { icon: Calendar, label: 'Réservations' },
  ],
  admin: [
    { icon: CarFront, label: 'Annonces' },
    { icon: UsersRound, label: 'Agences' },
    { icon: MessageSquare, label: 'Demandes' },
  ],
};

export function BrandLogo({ s }: { s: LoginMessages }) {
  return (
    <Link href="/" className="cd-logo" aria-label={s.logoAria}>
      <Image src={brandLogo} alt="ClickDrive" sizes="168px" priority />
    </Link>
  );
}

export function BrandPanel({ portal, s }: { portal: LoginPortal; s: LoginMessages }) {
  const copy = portalCopy(portal, s);
  const features =
    portal === 'client'
      ? s.clientFeatures.map((label, index) => ({ icon: CLIENT_FEATURE_ICONS[index] ?? CarFront, label }))
      : PRO_PORTAL_FEATURES[portal];

  return (
    <aside className="cd-brand" aria-label="ClickDrive">
      <div className="cd-eyebrow">{copy.eyebrow}</div>
      <svg className="cd-road-art" aria-hidden="true" viewBox="0 0 720 720" fill="none">
        <path d="M805 60H492c-112 0-202 90-202 202v63c0 84-68 152-152 152H-92" stroke="#e63946" strokeOpacity=".06" strokeWidth="148" />
        <path d="M805 60H492c-112 0-202 90-202 202v63c0 84-68 152-152 152H-92" stroke="#e63946" strokeOpacity=".2" strokeWidth="2" strokeDasharray="10 16" />
      </svg>
      <div className="cd-hero">
        <p className="cd-hero-title">
          {copy.title}
          <br />
          {copy.titleAccent}
        </p>
        <p className="cd-hero-copy">{copy.copy}</p>
        <div className="cd-features">
          {features.map(({ icon: Icon, label }) => (
            <span key={label} className="cd-feature">
              <Icon aria-hidden="true" />
              {label}
            </span>
          ))}
        </div>
      </div>
      <div className="cd-brand-footer">
        <span className="cd-location">
          <MapPin aria-hidden="true" />
          {s.location}
        </span>
        <span>{s.tagline}</span>
      </div>
    </aside>
  );
}
