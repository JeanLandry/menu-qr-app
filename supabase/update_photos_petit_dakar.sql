-- ============================================================================
-- PETIT DAKAR - VRIDI — MISE À JOUR DES PHOTOS DU MENU (58 images uniques)
-- À coller dans : Supabase → SQL Editor → New query → Run
-- Idempotent : met à jour uniquement photo_url sans toucher aux prix/commandes.
-- ============================================================================

BEGIN;

UPDATE public.plats SET photo_url = '/assets/images/sandwich-oeufs.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'sandwich-oeufs';
UPDATE public.plats SET photo_url = '/assets/images/sandwich-boeuf.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'sandwich-boeuf';
UPDATE public.plats SET photo_url = '/assets/images/sandwich-jambon.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'sandwich-jambon-fromage';
UPDATE public.plats SET photo_url = '/assets/images/oeufs-plat.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'oeufs-au-plat';
UPDATE public.plats SET photo_url = '/assets/images/omelette-fromage.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'omelette-jambon-fromage';
UPDATE public.plats SET photo_url = '/assets/images/salade-thon.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'salade-ordinaire';
UPDATE public.plats SET photo_url = '/assets/images/crudites-oeufs.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'crudites-oeufs';
UPDATE public.plats SET photo_url = '/assets/images/tchep-poisson.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'tchep-poisson';
UPDATE public.plats SET photo_url = '/assets/images/tchep-boukhonk.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'tchep-mouton';
UPDATE public.plats SET photo_url = '/assets/images/tchep-rouge2.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'tchep-boeuf';
UPDATE public.plats SET photo_url = '/assets/images/tchep-senegal.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'tchep-gesiers';
UPDATE public.plats SET photo_url = '/assets/images/yassa-poulet.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'yassa-poulet';
UPDATE public.plats SET photo_url = '/assets/images/yassa-poisson.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'yassa-poisson';
UPDATE public.plats SET photo_url = '/assets/images/yassa-mouton.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'yassa-mouton';
UPDATE public.plats SET photo_url = '/assets/images/poisson-braise.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'carpe-braisee';
UPDATE public.plats SET photo_url = '/assets/images/sole-braisee.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'sole-braisee';
UPDATE public.plats SET photo_url = '/assets/images/poisson-grille.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'poisson-grille';
UPDATE public.plats SET photo_url = '/assets/images/poulet-grille.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'poulet-grille';
UPDATE public.plats SET photo_url = '/assets/images/brochettes-poulet.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'brochettes-poulet';
UPDATE public.plats SET photo_url = '/assets/images/brochettes-bbq.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'brochettes-gesiers';
UPDATE public.plats SET photo_url = '/assets/images/brochettes-poisson.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'brochettes-poisson';
UPDATE public.plats SET photo_url = '/assets/images/brochettes-escargot.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'brochettes-escargot';
UPDATE public.plats SET photo_url = '/assets/images/queue-boeuf.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'queue-boeuf-saute';
UPDATE public.plats SET photo_url = '/assets/images/queue-boeuf-braise.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'queue-boeuf-braise';
UPDATE public.plats SET photo_url = '/assets/images/soupe-carpe.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'soupe-carpe';
UPDATE public.plats SET photo_url = '/assets/images/sole-meuniere.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'sole-meuniere';
UPDATE public.plats SET photo_url = '/assets/images/steak.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'steak';
UPDATE public.plats SET photo_url = '/assets/images/riz-blanc.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'supp-riz-blanc';
UPDATE public.plats SET photo_url = '/assets/images/frites.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'supp-frites';
UPDATE public.plats SET photo_url = '/assets/images/igname-bouillie.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'supp-igname-bouillie';
UPDATE public.plats SET photo_url = '/assets/images/puree.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'supp-puree';
UPDATE public.plats SET photo_url = '/assets/images/legumes-sautes.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'supp-legumes';
UPDATE public.plats SET photo_url = '/assets/images/jus-gingembre.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'jus-gingembre';
UPDATE public.plats SET photo_url = '/assets/images/jus-citron.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'jus-citron';
UPDATE public.plats SET photo_url = '/assets/images/eau-minerale.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'eau-minerale';
UPDATE public.plats SET photo_url = '/assets/images/soda-coca.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'soda-assortiment';
UPDATE public.plats SET photo_url = '/assets/images/orangina.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'orangina';
UPDATE public.plats SET photo_url = '/assets/images/cafe-espresso.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'cafe-espresso';
UPDATE public.plats SET photo_url = '/assets/images/cafe-lait.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'cafe-au-lait';
UPDATE public.plats SET photo_url = '/assets/images/cafe-noir.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'cafe-nescafe';
UPDATE public.plats SET photo_url = '/assets/images/the-chaud.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'the';
UPDATE public.plats SET photo_url = '/assets/images/biere-bock.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'biere-bock';
UPDATE public.plats SET photo_url = '/assets/images/biere-blonde.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'biere-ivoire';
UPDATE public.plats SET photo_url = '/assets/images/biere-blonde.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'biere-doppel';
UPDATE public.plats SET photo_url = '/assets/images/biere-heineken.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'biere-heineken';
UPDATE public.plats SET photo_url = '/assets/images/biere-guinness.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'biere-guinness';
UPDATE public.plats SET photo_url = '/assets/images/vin-rouge.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'nos-vins';
UPDATE public.plats SET photo_url = '/assets/images/vin-blanc.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'vin-blanc-maison';
UPDATE public.plats SET photo_url = '/assets/images/vin-rose.jpg' WHERE restaurant_id = '11111111-1111-4111-8111-111111111111' AND slug_key = 'vin-rose-maison';

COMMIT;

-- Vérification : nombre total de plats vs nombre de photos distinctes
SELECT count(*) AS total_plats, count(DISTINCT photo_url) AS photos_distinctes
FROM public.plats
WHERE restaurant_id = '11111111-1111-4111-8111-111111111111';
