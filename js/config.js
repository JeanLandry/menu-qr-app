/* ============================================================================
   Configuration du restaurant & connexion Supabase optionnelle
   - En mode local (par défaut), les commandes, disponibilités et paramètres
     sont synchronisés en temps réel entre `/` et `/admin` via localStorage
     + BroadcastChannel (zéro configuration requise pour tester).
   - En production, passez `useSupabase: true` et renseignez vos clés pour
     brancher directement le schéma SQL (`restaurants`, `categories`, `plats`,
     `commandes` + RPC `creer_commande`).
   ============================================================================ */

window.APP_CONFIG = {
  useSupabase: false,
  supabaseUrl: '', // ex: 'https://xxxxx.supabase.co'
  supabaseAnonKey: '', // ex: 'eyJ...'
  restaurantId: 'demo-maquis-lagune',

  defaultRestaurant: {
    nom: 'Maquis de la Lagune',
    sousTitre: 'Cuisine ivoirienne braisée · Cocody, Abidjan',
    slug: 'maquis-de-la-lagune',
    whatsapp: '+2250700000000', // Numéro WhatsApp du restaurant (format international)
    couleur: '#C2591A',
    nb_tables: 20,
  },

  categories: [
    { id: 'cat-entrees', nom: 'Entrées & Partage', ordre: 1 },
    { id: 'cat-braises', nom: 'Braisés au Feu', ordre: 2 },
    { id: 'cat-plats', nom: 'Plats Signatures', ordre: 3 },
    { id: 'cat-boissons', nom: 'Boissons Fraîches', ordre: 4 },
  ],

  plats: [
    {
      id: 'plat-alloco',
      categorie_id: 'cat-entrees',
      nom: 'Alloco Doré & Œuf',
      description: 'Bananes plantains mûres frites, sauce tomate-piment maison et œuf mollet.',
      prix_fcfa: 1500,
      photo_url: '/assets/images/alloco.jpg',
      disponible: true,
      badge: 'Populaire',
    },
    {
      id: 'plat-brochettes',
      categorie_id: 'cat-entrees',
      nom: 'Brochettes de Bœuf Suya',
      description: 'Tendres dés de bœuf marinés aux épices grillées, oignons et poivrons.',
      prix_fcfa: 2500,
      photo_url: '/assets/images/brochettes.jpg',
      disponible: true,
      badge: null,
    },
    {
      id: 'plat-attieke-poisson',
      categorie_id: 'cat-braises',
      nom: 'Attiéké Poisson Braisé',
      description: 'Carpe braisée entière au charbon, attiéké frais, crudités, alloco et piment.',
      prix_fcfa: 4500,
      photo_url: '/assets/images/attieke.jpg',
      disponible: true,
      badge: 'Best-seller',
    },
    {
      id: 'plat-poulet-braise',
      categorie_id: 'cat-braises',
      nom: 'Poulet Braisé Demi',
      description: 'Poulet fermier mariné aux herbes, alloco croustillant et sauce verte piquante.',
      prix_fcfa: 4000,
      photo_url: '/assets/images/poulet.jpg',
      disponible: true,
      badge: null,
    },
    {
      id: 'plat-kedjenou',
      categorie_id: 'cat-plats',
      nom: 'Kedjenou de Poulet',
      description: 'Poulet mijoté à l’étouffée en canari avec tomates, aubergines et riz parfumé.',
      prix_fcfa: 3500,
      photo_url: '/assets/images/kedjenou.jpg',
      disponible: true,
      badge: 'Maison',
    },
    {
      id: 'plat-garba-royal',
      categorie_id: 'cat-plats',
      nom: 'Garba Royal Thon',
      description: 'Thon frit croustillant, attiéké chaud, piment frais et huile parfumée.',
      prix_fcfa: 2000,
      photo_url: '/assets/images/attieke.jpg',
      disponible: false,
      badge: null,
    },
    {
      id: 'plat-bissap',
      categorie_id: 'cat-boissons',
      nom: 'Jus de Bissap Maison',
      description: 'Infusion glacée de fleurs d’hibiscus, menthe fraîche et pointe de vanille.',
      prix_fcfa: 1000,
      photo_url: '/assets/images/bissap.jpg',
      disponible: true,
      badge: 'Frais',
    },
    {
      id: 'plat-gingembre',
      categorie_id: 'cat-boissons',
      nom: 'Gnamakoudji Citron',
      description: 'Jus de gingembre pressé à froid, citron vert local et glaçons.',
      prix_fcfa: 1000,
      photo_url: '/assets/images/bissap.jpg',
      disponible: true,
      badge: null,
    },
  ],
};
