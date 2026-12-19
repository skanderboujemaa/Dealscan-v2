# Architecture
TanStack Start (React, TS strict) + Lovable Cloud (Postgres, Auth, Storage). Logique serveur : createServerFn dans src/lib/*.functions.ts. Voir AGENTS.md pour les règles.
Modules livrés : Auth, Receipt Ingestion (empreinte + doublons + job), Receipt Engine (OCR + extraction + normalisation + pipeline durable), Commercial Policy Library (lecture), Wallet (calcul). Le contrat des huit moteurs et des bibliothèques est dans docs/INTELLIGENCE_ENGINE.md.
