# Bannières de marque locales (non versionnées)

Déposez ici UNE image (PNG, JPG, JPEG, WEBP ou SVG) pour l'essai local du Price Protect simulé.
Le nom du fichier devient le nom affiché de la marque de démonstration (`Ma-Marque.jpg` → « Ma Marque »).
L'image est affichée en bannière à fond plein (son propre fond est conservé).

Ce dossier est ignoré par git : n'ajoutez aucun vrai logo ni vrai nom de marque au dépôt.
Sans fichier ici, l'app affiche la marque fictive « Marque Test ».

## Pastilles d'enseigne et photos de produit (phase 10)

- `stores/<slug>.png` ou `stores/<slug>.svg` : pastille d'une enseigne (ex. « Mon Magasin » → `stores/mon-magasin.png`).
- `products/<slug>.png` ou `products/<slug>.svg` : photo d'un produit, d'après sa description sur le ticket
  (ex. « CASQUE SANS FIL DEMO » → `products/casque-sans-fil-demo.png`).

Sans fichier, l'app affiche un rond lilas avec la première lettre (enseigne) ou une icône neutre (produit).
Le slug : minuscules, sans accents, espaces et signes remplacés par des tirets.
