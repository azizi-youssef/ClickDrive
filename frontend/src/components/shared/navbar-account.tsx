'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { type ClientAuthProfile } from '@/lib/auth/client';
import type { NavbarMessages } from '@/lib/i18n/messages/navbar';

export function accountHref(profile: ClientAuthProfile): string {
  if (profile.canAccessAdmin) return '/admin';
  if (profile.canAccessAgency) return '/agency';
  if (profile.role !== 'CUSTOMER') return '/';
  return '/account';
}

export function accountMenuItems(profile: ClientAuthProfile, strings: NavbarMessages): { label: string; href: string }[] {
  const menu = strings.menu;
  if (profile.canAccessAdmin) {
    return [
      { label: menu.dashboard, href: '/admin' },
      { label: menu.agencies, href: '/admin/agencies' },
      { label: menu.bookings, href: '/admin/bookings' },
      { label: menu.settings, href: '/admin/settings' },
    ];
  }
  if (profile.canAccessAgency) {
    return [
      { label: menu.dashboard, href: '/agency' },
      { label: menu.myFleet, href: '/agency?tab=fleet' },
      { label: menu.bookings, href: '/agency?tab=bookings' },
    ];
  }
  if (profile.role !== 'CUSTOMER') {
    return [{ label: menu.home, href: '/' }];
  }
  return [
    { label: menu.myAccount, href: '/account' },
    { label: menu.myBookings, href: '/account?tab=bookings' },
    { label: menu.myProfile, href: '/account?tab=profile' },
  ];
}

export function accountIdentity(profile: ClientAuthProfile, strings: NavbarMessages): { name: string; badge: string } {
  if (profile.canAccessAdmin) {
    return { name: profile.displayName, badge: strings.adminBadge };
  }
  if (profile.canAccessAgency) {
    return { name: profile.agencyName || profile.displayName, badge: strings.agencyBadge };
  }
  if (profile.role !== 'CUSTOMER') {
    return { name: profile.displayName, badge: profile.roleLabel };
  }
  return { name: profile.displayName, badge: strings.customerBadge };
}

export function AccountAvatar({
  profile,
  className = 'h-8 w-8',
}: {
  profile: ClientAuthProfile;
  className?: string;
}) {
  const identity = { name: profile.canAccessAgency ? profile.agencyName || profile.displayName : profile.displayName };
  const avatarUrl = profile.canAccessAgency
    ? profile.agencyLogoUrl?.trim() || profile.avatarUrl?.trim()
    : profile.avatarUrl?.trim();
  // Adresse en échec (et non un simple booléen) : une nouvelle photo enregistrée est de nouveau tentée
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (avatarUrl && avatarUrl !== failedUrl) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={avatarUrl}
        alt={identity.name}
        // Sans référent : Google refuse parfois les photos de profil demandées depuis un autre site
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(avatarUrl)}
        className={cn('shrink-0 rounded-full object-cover ring-1 ring-slate-200/80', className)}
      />
    );
  }

  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-linear-to-br from-ink to-slate-800 font-bold text-white shadow-xs',
        className
      )}
      aria-hidden="true"
    >
      {identity.name ? identity.name.slice(0, 1).toLocaleUpperCase('fr-FR') : 'U'}
    </span>
  );
}
