-- ============================================================================
-- PETIT DAKAR - VRIDI — MISE À NIVEAU PAIEMENTS (WAVE / ORANGE MONEY) &
-- NOTIFICATIONS TEMPS RÉEL (SUPABASE REALTIME)
-- À exécuter 1 fois dans : Supabase → SQL Editor → New query → Run
-- Idempotent : sans risque pour les données existantes.
-- ============================================================================

-- 1. Colonnes de paiement Mobile Money sur public.restaurants
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS wave_actif         BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS wave_numero        TEXT DEFAULT '+225 07 00 99 18 38',
  ADD COLUMN IF NOT EXISTS wave_lien_marchand TEXT,
  ADD COLUMN IF NOT EXISTS om_actif           BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS om_numero          TEXT DEFAULT '+225 07 00 99 18 38',
  ADD COLUMN IF NOT EXISTS om_code_ussd       TEXT;

-- 2. Colonnes de suivi de paiement sur public.commandes
ALTER TABLE public.commandes
  ADD COLUMN IF NOT EXISTS mode_paiement      TEXT NOT NULL DEFAULT 'especes',
  ADD COLUMN IF NOT EXISTS statut_paiement    TEXT NOT NULL DEFAULT 'non_paye',
  ADD COLUMN IF NOT EXISTS reference_paiement TEXT,
  ADD COLUMN IF NOT EXISTS transaction_ref    TEXT;

DO $$ BEGIN
  ALTER TABLE public.commandes
    ADD CONSTRAINT commandes_mode_paiement_check
    CHECK (mode_paiement IN ('especes', 'wave', 'orange_money'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.commandes
    ADD CONSTRAINT commandes_statut_paiement_check
    CHECK (statut_paiement IN ('non_paye', 'en_attente', 'paye'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_commandes_restaurant_paiement
  ON public.commandes(restaurant_id, mode_paiement, statut_paiement);

-- 3. Mettre à jour la RPC creer_commande (compatible avec les anciens appels à 4 paramètres)
DROP FUNCTION IF EXISTS public.creer_commande(UUID, INTEGER, JSONB, TEXT);
CREATE OR REPLACE FUNCTION public.creer_commande(
  p_restaurant_id      UUID,
  p_table_num          INTEGER,
  p_items              JSONB,
  p_note_client        TEXT DEFAULT NULL,
  p_mode_paiement      TEXT DEFAULT 'especes',
  p_reference_paiement TEXT DEFAULT NULL,
  p_transaction_ref    TEXT DEFAULT NULL
)
RETURNS public.commandes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_nb_tables        INTEGER;
  v_item             JSONB;
  v_plat             RECORD;
  v_qty              INTEGER;
  v_variant_id       TEXT;
  v_variant_label    TEXT;
  v_side             TEXT;
  v_unit_price       INTEGER;
  v_display_name     TEXT;
  v_total_fcfa       INTEGER := 0;
  v_normalized_items JSONB := '[]'::jsonb;
  v_mode             TEXT;
  v_statut_paiement  TEXT;
  v_commande         public.commandes;
BEGIN
  SELECT nb_tables INTO v_nb_tables FROM public.restaurants WHERE id = p_restaurant_id AND actif = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Restaurant introuvable ou inactif'; END IF;
  IF p_table_num IS NULL OR p_table_num < 1 OR p_table_num > v_nb_tables THEN
    RAISE EXCEPTION 'Numéro de table invalide (1 à %)', v_nb_tables;
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Le panier ne peut pas être vide';
  END IF;

  v_mode := CASE
    WHEN p_mode_paiement IN ('especes', 'wave', 'orange_money') THEN p_mode_paiement
    ELSE 'especes'
  END;
  v_statut_paiement := CASE
    WHEN v_mode IN ('wave', 'orange_money') THEN 'en_attente'
    ELSE 'non_paye'
  END;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_qty := (v_item->>'quantite')::INTEGER;
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 50 THEN
      RAISE EXCEPTION 'Quantité invalide';
    END IF;

    SELECT id, nom, prix_fcfa, variantes, accompagnement_offert, disponible
      INTO v_plat
    FROM public.plats
    WHERE id = (v_item->>'plat_id')::UUID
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
      IF v_unit_price IS NULL THEN
        v_unit_price := v_plat.prix_fcfa;
      END IF;
    END IF;

    v_side := NULL;
    IF v_plat.accompagnement_offert THEN
      v_side := NULLIF(trim(COALESCE(v_item->>'side', '')), '');
    END IF;

    v_display_name := v_plat.nom;
    IF v_variant_label IS NOT NULL AND v_side IS NOT NULL THEN
      v_display_name := v_plat.nom || ' (' || v_variant_label || ' · ' || v_side || ')';
    ELSIF v_variant_label IS NOT NULL THEN
      v_display_name := v_plat.nom || ' (' || v_variant_label || ')';
    ELSIF v_side IS NOT NULL THEN
      v_display_name := v_plat.nom || ' (' || v_side || ')';
    END IF;

    v_total_fcfa := v_total_fcfa + (v_unit_price * v_qty);
    v_normalized_items := v_normalized_items || jsonb_build_object(
      'plat_id', v_plat.id,
      'nom', v_display_name,
      'prix_fcfa', v_unit_price,
      'quantite', v_qty,
      'sous_total_fcfa', v_unit_price * v_qty
    );
  END LOOP;

  INSERT INTO public.commandes (
    restaurant_id, table_num, items_json, total_fcfa, statut, note_client,
    mode_paiement, statut_paiement, reference_paiement, transaction_ref
  )
  VALUES (
    p_restaurant_id,
    p_table_num,
    v_normalized_items,
    v_total_fcfa,
    'en_attente',
    NULLIF(trim(COALESCE(p_note_client, '')), ''),
    v_mode,
    v_statut_paiement,
    NULLIF(trim(COALESCE(p_reference_paiement, '')), ''),
    NULLIF(trim(COALESCE(p_transaction_ref, '')), '')
  )
  RETURNING * INTO v_commande;

  RETURN v_commande;
END;
$$;

REVOKE ALL ON FUNCTION public.creer_commande(UUID, INTEGER, JSONB, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.creer_commande(UUID, INTEGER, JSONB, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

-- 4. RPC publique limitée pour permettre au client de renseigner sa référence de transaction Wave / OM
CREATE OR REPLACE FUNCTION public.declarer_paiement_commande(
  p_commande_id        UUID,
  p_reference_paiement TEXT,
  p_transaction_ref    TEXT DEFAULT NULL,
  p_mode_paiement      TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated INTEGER;
BEGIN
  UPDATE public.commandes
  SET
    transaction_ref = COALESCE(NULLIF(trim(COALESCE(p_transaction_ref, '')), ''), transaction_ref),
    mode_paiement = CASE
      WHEN p_mode_paiement IN ('especes', 'wave', 'orange_money') THEN p_mode_paiement
      ELSE mode_paiement
    END,
    statut_paiement = CASE
      WHEN p_mode_paiement = 'especes' THEN 'non_paye'
      WHEN statut_paiement = 'paye' THEN 'paye'
      ELSE 'en_attente'
    END
  WHERE id = p_commande_id
    AND reference_paiement IS NOT NULL
    AND reference_paiement = NULLIF(trim(COALESCE(p_reference_paiement, '')), '');

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.declarer_paiement_commande(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.declarer_paiement_commande(UUID, TEXT, TEXT, TEXT) TO anon, authenticated;

-- 5. Retirer la mention "1 accompagnement offert" du groupe de catégorie Grillades
UPDATE public.categories
SET groupe = 'Grillées au charbon'
WHERE restaurant_id = '11111111-1111-4111-8111-111111111111'
  AND slug_key = 'cat-grillades';

-- 6. Activer Supabase Realtime sur la table commandes (notifications instantanées /admin)
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.commandes;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
