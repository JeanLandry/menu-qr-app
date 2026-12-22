# Menu QR + WhatsApp — Petit Dakar - Vridi

Application web mobile-first ultra-rapide (HTML/CSS/JS pur, zéro étape de build) aux couleurs **noir & or** de l’affiche **Petit Dakar - Vridi — Saveurs d'ici et d'ailleurs**, déployable instantanément sur **Vercel**.

## Informations du restaurant
- **Nom** : Petit Dakar - Vridi
- **Slogan** : Saveurs d'ici et d'ailleurs (Vridi, Abidjan)
- **Horaires** : Petit-déjeuner de 7 h à 10 h · Déjeuner & Dîner à partir de 11 h
- **WhatsApp (commandes)** : `+225 0172134141`
- **Téléphone affiché sur l'affiche** : `07 00 99 18 38`
- **Menu complet intégré** : 11 catégories (Formules, Sandwichs, Assiettes du matin, Salades, Spécialités Sénégalaises Tchep & Yassa, Grillades, Plats à la demande, Suppléments, Jus maison/Eaux/Sodas, Boissons chaudes, Bières & Vins) avec **variantes de portions** et **choix de l’accompagnement offert** (alloco, attiéké, riz blanc ou frites).

## Fonctionnalités
- **Activation QR Codes** : lit automatiquement `?table=X`, `?t=X` ou `/m/:slug/:table` et affiche le badge **Table X** en haut.
- **Barre panier fixe en bas** avec compteur d’articles et total en direct en FCFA.
- **Commande WhatsApp + `/admin`** : au clic sur « Commander sur WhatsApp », la commande est enregistrée dans `/admin` et ouvre `https://wa.me/2250172134141?text=...` avec le récapitulatif complet, les formats/accompagnements choisis et le numéro de table.
- **Tableau de bord `/admin`** :
  - Suivi des commandes (`En attente` → `En préparation` → `Prête` → `Servie`) et KPIs en FCFA.
  - Activation/désactivation instantanée des plats (`Disponibilité plats`).
  - **Générateur de QR Codes imprimables A4 (Table 1 à Table 20)** avec alerte automatique si l’URL est locale (`localhost`), lien **Tester** par table, téléchargement **SVG** et impression **2×2** / **2×3**.
  - **Paramètres** (nom, slogan, horaires, WhatsApp, téléphone, couleur, nombre de tables).

## Déploiement sur Vercel
Importer `JeanLandry/menu-qr-app` sur Vercel (aucune variable requise). `vercel.json` route automatiquement `/admin`, `/m/:slug` et `/m/:slug/:table`.
Une fois l’URL Vercel en ligne, ouvre `/admin` → onglet **QR Codes** pour imprimer les cartes pointant directement vers ton domaine public.
