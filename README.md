# Menu QR + WhatsApp — Maquis de la Lagune

Application web mobile-first ultra-rapide (HTML/CSS/JS pur, zéro étape de build) déployable instantanément sur **Vercel**.

## Fonctionnalités
- **Lecture automatique `?table=X`** dans l'URL avec badge **Table X** en haut (et sélecteur rapide pour tester les tables 1 à 20).
- **Filtres de catégories horizontaux** + recherche instantanée + cartes plats (photo optimisée, description courte, prix en FCFA, état `disponible` / `Épuisé`).
- **Barre panier fixe en bas** avec compteur d'articles et total en direct en FCFA.
- **Commande WhatsApp + `/admin`** : au clic sur « Commander sur WhatsApp », la commande est enregistrée dans `/admin` (synchronisation temps réel via `localStorage` + `BroadcastChannel`) et ouvre `https://wa.me/...` avec le récapitulatif complet et le numéro de table.
- **Tableau de bord `/admin`** : suivi des commandes par statut (`En attente` → `En préparation` → `Prête` → `Servie`), KPIs du jour, activation/désactivation instantanée des plats et paramètres (nom, WhatsApp, couleur, nombre de tables).

## Déploiement sur Vercel
1. Pousser le dossier `menu-qr-app/` sur GitHub ou importer directement avec `npx vercel`.
2. Le fichier `vercel.json` gère automatiquement les routes propres (`/admin` → `/admin.html`, `/m/:slug` → `/index.html`).

## Connexion à Supabase (production)
Dans `js/config.js`, passer `useSupabase: true` et renseigner :
- `supabaseUrl`
- `supabaseAnonKey`
- `restaurantId`

`js/store.js` appellera directement la RPC `creer_commande` définie dans le schéma SQL multi-restaurants.
