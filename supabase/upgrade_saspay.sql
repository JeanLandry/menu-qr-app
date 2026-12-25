-- ============================================================================
-- PETIT DAKAR - VRIDI — COLONNES DE PAIEMENT MOBILE (SASPAY)
-- À exécuter 1 fois dans : Supabase → SQL Editor → New query → Run
-- Idempotent : sans risque pour les commandes existantes.
-- ============================================================================

ALTER TABLE public.commandes
  ADD COLUMN IF NOT EXISTS paiement_statut     TEXT NOT NULL DEFAULT 'non_paye',
  ADD COLUMN IF NOT EXISTS paiement_mode       TEXT,
  ADD COLUMN IF NOT EXISTS paiement_session_id TEXT,
  ADD COLUMN IF NOT EXISTS paiement_ref        TEXT,
  ADD COLUMN IF NOT EXISTS paiement_date       TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE public.commandes
    ADD CONSTRAINT chk_commandes_paiement_statut
    CHECK (paiement_statut IN ('non_paye', 'en_attente', 'paye', 'echoue'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_commandes_paiement_session
  ON public.commandes(paiement_session_id)
  WHERE paiement_session_id IS NOT NULL;
