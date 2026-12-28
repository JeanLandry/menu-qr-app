-- ============================================================================
-- PETIT DAKAR - VRIDI — RENFORCEMENT SÉCURITÉ SUPABASE (ANTI-ATTAQUES / ANTI-SPAM)
-- À exécuter 1 fois dans : Supabase → SQL Editor → New query → Run
-- Idempotent : peut être relancé sans risque pour les données existantes.
-- ============================================================================

-- 1. Corriger le search_path sur handle_updated_at (évite le search_path hijacking)
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 2. Restreindre is_restaurant_admin() aux utilisateurs authentifiés uniquement
--    (empêche un visiteur anonyme de sonder des UUID de restaurants)
REVOKE ALL ON FUNCTION public.is_restaurant_admin(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_restaurant_admin(UUID) TO authenticated;

-- 3. Helper propriétaire (owner vs manager) pour préparer la séparation des rôles
CREATE OR REPLACE FUNCTION public.is_restaurant_owner(p_restaurant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.restaurants r
    WHERE r.id = p_restaurant_id AND r.owner_id = (SELECT auth.uid())
  ) OR EXISTS (
    SELECT 1 FROM public.restaurant_admins ra
    WHERE ra.restaurant_id = p_restaurant_id
      AND ra.user_id = (SELECT auth.uid())
      AND ra.role = 'owner'
  );
$$;

REVOKE ALL ON FUNCTION public.is_restaurant_owner(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_restaurant_owner(UUID) TO authenticated;

-- Permet au DELETE d'être bloqué pour un compte "manager" dès qu'un "owner" est désigné,
-- sans jamais bloquer accidentellement le propriétaire actuel si owner_id n'est pas encore renseigné.
CREATE OR REPLACE FUNCTION public.can_delete_restaurant_record(p_restaurant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_restaurant_owner(p_restaurant_id)
  OR (
    public.is_restaurant_admin(p_restaurant_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurants r
      WHERE r.id = p_restaurant_id AND r.owner_id IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.restaurant_admins ra
      WHERE ra.restaurant_id = p_restaurant_id AND ra.role = 'owner'
    )
  );
$$;

REVOKE ALL ON FUNCTION public.can_delete_restaurant_record(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_delete_restaurant_record(UUID) TO authenticated;

-- 4. Journal d'audit serveur immuable (les employés ne peuvent ni le modifier ni le supprimer)
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE SET NULL,
  actor_id      UUID,
  action        TEXT NOT NULL,
  target_table  TEXT NOT NULL,
  target_id     TEXT,
  details       JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_restaurant_date
  ON public.security_audit_logs(restaurant_id, created_at DESC);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_owner_select" ON public.security_audit_logs;
CREATE POLICY "audit_owner_select" ON public.security_audit_logs
  FOR SELECT TO authenticated
  USING (
    restaurant_id IS NOT NULL
    AND public.can_delete_restaurant_record(restaurant_id)
  );
-- Aucune policy INSERT/UPDATE/DELETE : écriture uniquement via trigger SECURITY DEFINER.

CREATE OR REPLACE FUNCTION public.log_sensitive_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.security_audit_logs (restaurant_id, actor_id, action, target_table, target_id, details)
    VALUES (
      OLD.restaurant_id,
      (SELECT auth.uid()),
      'DELETE',
      TG_TABLE_NAME,
      OLD.id::TEXT,
      to_jsonb(OLD)
    );
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'commandes' THEN
      IF NEW.statut = 'annulee' AND OLD.statut IS DISTINCT FROM 'annulee' THEN
        INSERT INTO public.security_audit_logs (restaurant_id, actor_id, action, target_table, target_id, details)
        VALUES (
          NEW.restaurant_id,
          (SELECT auth.uid()),
          'CANCEL_ORDER',
          TG_TABLE_NAME,
          NEW.id::TEXT,
          jsonb_build_object(
            'numero_commande', NEW.numero_commande,
            'table_num', NEW.table_num,
            'total_fcfa', NEW.total_fcfa,
            'previous_statut', OLD.statut
          )
        );
      END IF;
    ELSIF TG_TABLE_NAME = 'restaurants' THEN
      IF NEW.whatsapp IS DISTINCT FROM OLD.whatsapp OR NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
        INSERT INTO public.security_audit_logs (restaurant_id, actor_id, action, target_table, target_id, details)
        VALUES (
          NEW.id,
          (SELECT auth.uid()),
          'UPDATE_SENSITIVE_SETTINGS',
          TG_TABLE_NAME,
          NEW.id::TEXT,
          jsonb_build_object(
            'old_whatsapp', OLD.whatsapp,
            'new_whatsapp', NEW.whatsapp,
            'old_owner_id', OLD.owner_id,
            'new_owner_id', NEW.owner_id
          )
        );
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_commandes_delete ON public.commandes;
CREATE TRIGGER trg_audit_commandes_delete
  BEFORE DELETE ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.log_sensitive_change();

DROP TRIGGER IF EXISTS trg_audit_commandes_cancel ON public.commandes;
CREATE TRIGGER trg_audit_commandes_cancel
  AFTER UPDATE ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.log_sensitive_change();

DROP TRIGGER IF EXISTS trg_audit_restaurants_sensitive ON public.restaurants;
CREATE TRIGGER trg_audit_restaurants_sensitive
  AFTER UPDATE ON public.restaurants
  FOR EACH ROW EXECUTE FUNCTION public.log_sensitive_change();

-- Appliquer le contrôle strict de suppression sur commandes & plats
DROP POLICY IF EXISTS "commandes_admin_delete" ON public.commandes;
CREATE POLICY "commandes_admin_delete" ON public.commandes
  FOR DELETE TO authenticated
  USING (public.can_delete_restaurant_record(restaurant_id));

-- Empêcher un manager non-owner de modifier whatsapp/owner_id ou supprimer le restaurant
DROP POLICY IF EXISTS "restaurants_admin_write" ON public.restaurants;
DROP POLICY IF EXISTS "restaurants_owner_manage" ON public.restaurants;
CREATE POLICY "restaurants_owner_manage" ON public.restaurants
  FOR ALL TO authenticated
  USING (public.can_delete_restaurant_record(id))
  WITH CHECK (public.can_delete_restaurant_record(id));

-- 5. Renforcer Storage bucket `restaurant-assets` (bloque .svg/.html = anti-XSS stocké, max 5 Mo)
UPDATE storage.buckets
SET
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'restaurant-assets';

-- 6. Renforcer la RPC creer_commande (anti-DoS, anti-spam, limites strictes, validation UUID)
--    Supprime d'abord l'ancienne surcharge à 7 paramètres si présente (évite l'erreur PGRST203).
DROP FUNCTION IF EXISTS public.creer_commande(UUID, INTEGER, JSONB, TEXT, TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.creer_commande(
  p_restaurant_id UUID,
  p_table_num     INTEGER,
  p_items         JSONB,
  p_note_client   TEXT DEFAULT NULL
)
RETURNS public.commandes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_nb_tables        INTEGER;
  v_recent_table     INTEGER;
  v_recent_rest      INTEGER;
  v_item             JSONB;
  v_plat_id          UUID;
  v_plat             RECORD;
  v_qty              INTEGER;
  v_variant_id       TEXT;
  v_variant_label    TEXT;
  v_side             TEXT;
  v_unit_price       INTEGER;
  v_display_name     TEXT;
  v_total_fcfa       BIGINT := 0;
  v_note_clean       TEXT;
  v_normalized_items JSONB := '[]'::jsonb;
  v_commande         public.commandes;
BEGIN
  SELECT nb_tables INTO v_nb_tables
  FROM public.restaurants
  WHERE id = p_restaurant_id AND actif = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Restaurant introuvable ou inactif';
  END IF;

  IF p_table_num IS NULL OR p_table_num < 1 OR p_table_num > v_nb_tables THEN
    RAISE EXCEPTION 'Numéro de table invalide (1 à %)', v_nb_tables;
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Format du panier invalide';
  END IF;
  IF jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 40 THEN
    RAISE EXCEPTION 'Nombre de lignes invalide (1 à 40 maximum)';
  END IF;

  v_note_clean := NULLIF(trim(COALESCE(p_note_client, '')), '');
  IF v_note_clean IS NOT NULL AND char_length(v_note_clean) > 500 THEN
    RAISE EXCEPTION 'Note client trop longue (500 caractères max)';
  END IF;

  -- Anti-spam / Rate-limit côté serveur
  SELECT count(*) INTO v_recent_table
  FROM public.commandes
  WHERE restaurant_id = p_restaurant_id
    AND table_num = p_table_num
    AND created_at > now() - interval '60 seconds';
  IF v_recent_table >= 8 THEN
    RAISE EXCEPTION 'Trop de commandes rapprochées. Patientez une minute.';
  END IF;

  SELECT count(*) INTO v_recent_rest
  FROM public.commandes
  WHERE restaurant_id = p_restaurant_id
    AND created_at > now() - interval '60 seconds';
  IF v_recent_rest >= 40 THEN
    RAISE EXCEPTION 'Service très sollicité. Réessayez dans un instant.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_qty := (v_item->>'quantite')::INTEGER;
      v_plat_id := (v_item->>'plat_id')::UUID;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Article ou quantité invalide';
    END;

    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 50 THEN
      RAISE EXCEPTION 'Quantité invalide (1 à 50)';
    END IF;

    SELECT id, nom, prix_fcfa, variantes, accompagnement_offert, disponible
      INTO v_plat
    FROM public.plats
    WHERE id = v_plat_id
      AND restaurant_id = p_restaurant_id;

    IF NOT FOUND OR NOT v_plat.disponible THEN
      RAISE EXCEPTION 'Plat indisponible ou introuvable';
    END IF;

    v_unit_price := v_plat.prix_fcfa;
    v_variant_label := NULL;
    v_variant_id := NULLIF(trim(COALESCE(v_item->>'variant_id', '')), '');
    IF v_variant_id IS NOT NULL AND v_plat.variantes IS NOT NULL AND jsonb_typeof(v_plat.variantes) = 'array' THEN
      SELECT (el->>'prix_fcfa')::INTEGER, el->>'label'
        INTO v_unit_price, v_variant_label
      FROM jsonb_array_elements(v_plat.variantes) AS el
      WHERE el->>'id' = v_variant_id
      LIMIT 1;
      IF v_unit_price IS NULL OR v_unit_price < 0 THEN
        v_unit_price := v_plat.prix_fcfa;
      END IF;
    END IF;

    v_side := NULL;
    IF v_plat.accompagnement_offert THEN
      v_side := NULLIF(left(trim(COALESCE(v_item->>'side', '')), 60), '');
    END IF;

    v_display_name := v_plat.nom;
    IF v_variant_label IS NOT NULL AND v_side IS NOT NULL THEN
      v_display_name := v_plat.nom || ' (' || v_variant_label || ' · ' || v_side || ')';
    ELSIF v_variant_label IS NOT NULL THEN
      v_display_name := v_plat.nom || ' (' || v_variant_label || ')';
    ELSIF v_side IS NOT NULL THEN
      v_display_name := v_plat.nom || ' (' || v_side || ')';
    END IF;

    v_total_fcfa := v_total_fcfa + (v_unit_price::BIGINT * v_qty::BIGINT);
    IF v_total_fcfa > 50000000 THEN
      RAISE EXCEPTION 'Montant total anormalement élevé';
    END IF;

    v_normalized_items := v_normalized_items || jsonb_build_object(
      'plat_id', v_plat.id,
      'nom', v_display_name,
      'prix_fcfa', v_unit_price,
      'quantite', v_qty,
      'sous_total_fcfa', v_unit_price * v_qty
    );
  END LOOP;

  INSERT INTO public.commandes (restaurant_id, table_num, items_json, total_fcfa, statut, note_client)
  VALUES (p_restaurant_id, p_table_num, v_normalized_items, v_total_fcfa::INTEGER, 'en_attente', v_note_clean)
  RETURNING * INTO v_commande;

  RETURN v_commande;
END;
$$;

REVOKE ALL ON FUNCTION public.creer_commande(UUID, INTEGER, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.creer_commande(UUID, INTEGER, JSONB, TEXT) TO anon, authenticated;

-- 7. Renforcer reservations & creer_reservation si la table existe déjà
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'reservations'
  ) THEN
    DROP POLICY IF EXISTS "reservations_admin_delete" ON public.reservations;
    CREATE POLICY "reservations_admin_delete" ON public.reservations
      FOR DELETE TO authenticated
      USING (public.can_delete_restaurant_record(restaurant_id));

    DROP TRIGGER IF EXISTS trg_audit_reservations_delete ON public.reservations;
    CREATE TRIGGER trg_audit_reservations_delete
      BEFORE DELETE ON public.reservations
      FOR EACH ROW EXECUTE FUNCTION public.log_sensitive_change();

    CREATE OR REPLACE FUNCTION public.creer_reservation(
      p_restaurant_id     UUID,
      p_client_nom        TEXT,
      p_telephone         TEXT,
      p_date_reservation  DATE,
      p_heure_reservation TEXT,
      p_nb_personnes      INTEGER,
      p_note              TEXT DEFAULT NULL
    )
    RETURNS public.reservations
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $fn$
    DECLARE
      v_nom         TEXT;
      v_tel         TEXT;
      v_heure       TEXT;
      v_note        TEXT;
      v_recent_tel  INTEGER;
      v_recent_rest INTEGER;
      v_res         public.reservations;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.restaurants WHERE id = p_restaurant_id AND actif = true) THEN
        RAISE EXCEPTION 'Restaurant introuvable ou inactif';
      END IF;

      v_nom := trim(COALESCE(p_client_nom, ''));
      v_tel := trim(COALESCE(p_telephone, ''));
      v_heure := trim(COALESCE(p_heure_reservation, '19:00'));
      v_note := NULLIF(trim(COALESCE(p_note, '')), '');

      IF char_length(v_nom) < 2 OR char_length(v_nom) > 60 THEN
        RAISE EXCEPTION 'Nom du client invalide (2 à 60 caractères)';
      END IF;
      IF char_length(regexp_replace(v_tel, '[^0-9]', '', 'g')) < 6 OR char_length(v_tel) > 25 THEN
        RAISE EXCEPTION 'Numéro de téléphone invalide';
      END IF;
      IF p_date_reservation IS NULL OR p_date_reservation < (current_date - 1) OR p_date_reservation > (current_date + 365) THEN
        RAISE EXCEPTION 'Date de réservation invalide';
      END IF;
      IF v_heure !~ '^\d{2}:\d{2}$' THEN
        RAISE EXCEPTION 'Heure de réservation invalide (HH:MM)';
      END IF;
      IF p_nb_personnes IS NULL OR p_nb_personnes < 1 OR p_nb_personnes > 50 THEN
        RAISE EXCEPTION 'Nombre de personnes invalide (1 à 50)';
      END IF;
      IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN
        RAISE EXCEPTION 'Note trop longue (300 caractères max)';
      END IF;

      -- Anti-spam / Rate-limit côté serveur
      SELECT count(*) INTO v_recent_tel
      FROM public.reservations
      WHERE restaurant_id = p_restaurant_id
        AND telephone = v_tel
        AND created_at > now() - interval '10 minutes';
      IF v_recent_tel >= 5 THEN
        RAISE EXCEPTION 'Trop de réservations pour ce numéro. Patientez quelques minutes.';
      END IF;

      SELECT count(*) INTO v_recent_rest
      FROM public.reservations
      WHERE restaurant_id = p_restaurant_id
        AND created_at > now() - interval '10 minutes';
      IF v_recent_rest >= 30 THEN
        RAISE EXCEPTION 'Service très sollicité. Réessayez dans un instant.';
      END IF;

      INSERT INTO public.reservations (
        restaurant_id, client_nom, telephone, date_reservation, heure_reservation, nb_personnes, note, statut
      )
      VALUES (
        p_restaurant_id, v_nom, v_tel, p_date_reservation, v_heure, p_nb_personnes, v_note, 'en_attente'
      )
      RETURNING * INTO v_res;

      RETURN v_res;
    END;
    $fn$;

    REVOKE ALL ON FUNCTION public.creer_reservation(UUID, TEXT, TEXT, DATE, TEXT, INTEGER, TEXT) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.creer_reservation(UUID, TEXT, TEXT, DATE, TEXT, INTEGER, TEXT) TO anon, authenticated;
  END IF;
END $$;

-- ============================================================================
-- OPTIONNEL (RECOMMANDÉ) — VERROUILLER LE COMPTE PROPRIÉTAIRE (OWNER)
-- Remplacez par l'email exact de la patronne puis décommentez et exécutez :
--
-- UPDATE public.restaurants r
-- SET owner_id = u.id
-- FROM auth.users u
-- WHERE r.id = '11111111-1111-4111-8111-111111111111'
--   AND lower(u.email) = lower('EMAIL_DE_LA_PATRONNE@gmail.com');
--
-- Dès que owner_id est renseigné, les comptes employés ("manager") ne pourront
-- PLUS supprimer de commandes/réservations ni modifier le numéro WhatsApp via
-- l'API directe.
-- ============================================================================
