# DealScan X1 0033 · Candidat de développement privé

Le répertoire source contient la base reconstituée X1 0032 et les changements proposés. Les mentions de validation et empreintes X1 plus anciennes appartiennent à leur version respective. Le fichier MANIFEST.json à la racine décrit cette livraison. La transcription du ticket et l’extrait du diagnostic sont réservés à un banc de test privé. Ne pas publier cette archive.

## Reproduire hors ligne avec Node 24.24.0
Depuis la racine décompressée, contrôler les empreintes, puis lancer les commandes suivantes.

```sh
python3 verifier.py
cd source
node --test src/lib/ident/*.test.mjs scripts/convergence/*.test.mjs
node scripts/convergence/replay.mjs
node scripts/convergence/scale.mjs
```

## Pour l’intégration technique

- Comparer la révision actuelle de Remix DEV, ses fichiers et son schéma au manifeste. Conserver les changements en cours et les réglages de plateforme. Ne pas copier en bloc le projet ni son dossier .lovable. Les différences sont listées dans MANIFEST.json. Les empreintes de X1 0032 proviennent de la transition reconstituée, pas de la version active.
- Dans une branche isolée, porter la logique du pilote, ses types et la fonction SQL ensemble. Exécuter la compilation stricte, les tests existants et les tests de ce lot. Le script scripts/convergence/test-db.sql nécessite psql et une base PostgreSQL vide et jetable. Il teste la fonction isolément avec retour arrière. Tester ensuite sur une restauration distincte avec le schéma, les droits et les réservations réels. La migration proposée 0033 est manuelle et non inscrite au journal Drizzle. Revoir sa numérotation et la définition effective de ds_ident_exhaust avant application. Le retour arrière fourni ne restaure que la fonction de la base X1 et ne change aucun historique.
- Le module src/lib/ident/local-plan.ts attend des preuves normalisées par le serveur pour un seul ticket et un seul contexte. Ne jamais accepter les valeurs de confiance du navigateur. Fournir uniquement des preuves encore valides, avec les révocations appliquées en amont. Alimenter les possibilités de collecte avec les capacités démontrées des sources. Ne pas convertir un prix en ligne en prix de rayon. Chaque proposition doit passer par le contrôle de droits et de budget existant, puis être réservée en base. Aucun appel n’est autorisé par le module seul.
- Valider la reprise à partir d’une preuve enregistrée sans racheter la fiche. Vérifier la pagination et le traitement des dossiers historiques clos en évitant toute double facturation. Ne pas rouvrir les autorisations en masse. Garder la collecte et la publication fermées pendant ces essais.
- Les scripts historiques du projet contiennent des outils de laboratoire. Ne pas appliquer en bloc les scripts SQL ou les jeux de données sur un environnement actif.
