-- ClickDrive : index sur des clés étrangères lues ou supprimées en cascade sans index correspondant.
--
-- Constat (base reconstruite par toutes les migrations) : 55 clés étrangères sans index. Sans index, chaque suppression d'une
-- ligne parente (véhicule, agence, utilisateur) balaie la table enfant, et chaque lecture « par client / par véhicule » aussi.
-- On n'indexe PAS les 55 : les colonnes d'audit (created_by, decided_by…) ne sont jamais filtrées et chaque index ralentit les
-- écritures. Sont retenues les colonnes utilisées par une requête de l'application ou par une suppression en cascade courante.
--
-- `bookings.customer_email` : le code filtre en égalité stricte (.eq('customer_email', …)), pas en ILIKE : un index simple
-- suffit (un index lower(...) ne servirait pas). `bookings.booking_ref` et `contact_messages(status)` sont déjà indexés.
--
-- Verrouillage : CREATE INDEX bloque les écritures de la table pendant sa construction. Tables de petite taille aujourd'hui :
-- quelques millisecondes. Sur une grosse table, créer l'index à la main avec CREATE INDEX CONCURRENTLY (hors transaction)
-- avant d'appliquer cette migration : le IF NOT EXISTS la rend alors sans effet.
--
-- Retour arrière : DROP INDEX IF EXISTS <nom> pour chaque index ci-dessous.

-- Réservations : espace client et historique client côté agence
CREATE INDEX IF NOT EXISTS idx_bookings_customer_id
    ON public.bookings (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bookings_customer_email
    ON public.bookings (customer_email) WHERE customer_email IS NOT NULL;

-- Avis : par client et par agence
CREATE INDEX IF NOT EXISTS idx_reviews_customer_id ON public.reviews (customer_id);
CREATE INDEX IF NOT EXISTS idx_reviews_agency_id ON public.reviews (agency_id);

-- Fiches véhicule (suppression en cascade d'un véhicule, lecture des photos et caractéristiques)
CREATE INDEX IF NOT EXISTS idx_vehicle_images_vehicle_id ON public.vehicle_images (vehicle_id);
CREATE INDEX IF NOT EXISTS idx_vehicle_features_vehicle_id ON public.vehicle_features (vehicle_id);
CREATE INDEX IF NOT EXISTS idx_favorites_vehicle_id ON public.favorites (vehicle_id);

-- Indisponibilités et tarification
CREATE INDEX IF NOT EXISTS idx_blocked_periods_vehicle_id ON public.blocked_periods (vehicle_id);
CREATE INDEX IF NOT EXISTS idx_blocked_periods_agency_id ON public.blocked_periods (agency_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_periods_vehicle_id ON public.maintenance_periods (vehicle_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_periods_agency_id ON public.maintenance_periods (agency_id);
CREATE INDEX IF NOT EXISTS idx_pricing_rules_vehicle_id ON public.pricing_rules (vehicle_id);
CREATE INDEX IF NOT EXISTS idx_pricing_rules_agency_id ON public.pricing_rules (agency_id);

-- Notifications d'un utilisateur, journal d'audit par utilisateur, journal WhatsApp par agence
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON public.notifications (user_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON public.audit_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_agency_id ON public.whatsapp_messages (agency_id);
