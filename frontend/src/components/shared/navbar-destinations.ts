
import React from 'react';
import { Plane, Anchor, CarFront, Sparkles, MapPin } from 'lucide-react';
import type { NavbarMessages } from '@/lib/i18n/messages/navbar';

export interface DestinationDef {
  id: string;
  key: keyof NavbarMessages['destinationItems'];
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  section: 'arrival' | 'category';
}

/** Textes : t.navbar.destinationItems[key] */
export const DESTINATION_ITEMS: DestinationDef[] = [
  { id: 'airport', key: 'airport', href: '/location-voiture-nador-aeroport', icon: Plane, section: 'arrival' },
  { id: 'port', key: 'port', href: '/location-voiture-beni-ansar', icon: Anchor, section: 'arrival' },
  { id: 'nador-center', key: 'center', href: '/location-voiture-nador', icon: MapPin, section: 'arrival' },
  { id: 'suv', key: 'suv', href: '/location-voiture-nador-suv', icon: CarFront, section: 'category' },
  { id: 'auto', key: 'automatic', href: '/location-voiture-nador-automatique', icon: Sparkles, section: 'category' },
];
