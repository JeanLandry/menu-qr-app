-- ============================================================================
-- PETIT DAKAR - VRIDI — MISE À NIVEAU NOTIFICATIONS TEMPS RÉEL (REALTIME)
-- À exécuter 1 fois dans : Supabase → SQL Editor → New query → Run
-- Idempotent : sans risque pour les données existantes.
-- ============================================================================

-- 1. Retirer la mention "1 accompagnement offert" du sous-titre de la catégorie Grillades
UPDATE public.categories
SET groupe = 'Grillées au charbon'
WHERE restaurant_id = '11111111-1111-4111-8111-111111111111'
  AND slug_key = 'cat-grillades';

-- 2. Activer Supabase Realtime sur la table commandes (notifications instantanées /admin)
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.commandes;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
