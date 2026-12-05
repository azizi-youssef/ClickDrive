/** Image et équipement tels que les renvoie la jointure Supabase d'un véhicule */
export type VehicleImageRow = { url: string; is_primary?: boolean | null; display_order?: number | null };
export type VehicleFeatureRow = { name: string };

/** Images triées : principale d'abord, puis ordre d'affichage (sans modifier le tableau reçu) */
export function sortVehicleImages(images: readonly VehicleImageRow[] | null | undefined): VehicleImageRow[] {
  return [...(images ?? [])].sort((a, b) => {
    if (a.is_primary && !b.is_primary) return -1;
    if (!a.is_primary && b.is_primary) return 1;
    return (a.display_order ?? 0) - (b.display_order ?? 0);
  });
}

/** URL de l'image principale, sinon de la première, sinon null */
export function primaryImageUrl(images: readonly VehicleImageRow[] | null | undefined): string | null {
  const list = images ?? [];
  return (list.find((image) => image.is_primary) ?? list[0])?.url ?? null;
}
