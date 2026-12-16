
import { canManageAgencyBookings, canManageAgencyFleet } from '@/lib/auth/portals';
import { AGENCY_SECTIONS, CONTRACTS_SECTION } from '@/components/agency/shell/Sidebar';
import { STATUS_FILTERS } from '@/components/agency/bookings/BookingsPanel';
import type { UserRole } from '@clickdrive/shared/roles';

export const PAGE_SIZE = 15;

export const SECTION_IDS = new Set<string>([...AGENCY_SECTIONS.map((entry) => entry.id), CONTRACTS_SECTION.id]);

export const STATUS_VALUES = new Set<string>(STATUS_FILTERS.map((entry) => entry.value));

export function bookingRefOf(booking: { booking_ref?: string | null; reference?: string | null; id: string }): string {
  return booking.booking_ref ?? booking.reference ?? booking.id;
}

export async function readJson(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => ({}));
  const record =
    typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    throw new Error(
      typeof record.error === 'string' ? record.error : `Erreur HTTP ${response.status}`
    );
  }
  return body;
}

export function canActOnBookings(role: string | undefined): boolean {
  return role ? canManageAgencyBookings(role as UserRole) : false;
}

export function canEditFleet(role: string | undefined): boolean {
  return role ? canManageAgencyFleet(role as UserRole) : false;
}

export { SECTION_PERMISSIONS, WORKSPACE_PERMISSIONS, isSectionAllowed } from '@/lib/agency/section-permissions';
