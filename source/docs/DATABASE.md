# Base de données
Voir drizzle/migrations/. Fondations : profiles, user_roles, merchants, policies (data jsonb), policy_imports, receipts, jobs, audit_log. Receipt Engine : receipt_analyses, receipt_items, receipt_knowledge, job_events, engine_controls; verrous `claim_receipt_jobs` et `acquire_receipt_worker`.
