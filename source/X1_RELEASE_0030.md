# DealScan X1 0030 — consolidated LAB candidate

Status: NOT production-ready. No deployment authorization. Baseline validated in GitHub at 0029.1 (commit 75728e4, historical schema clone + synthetic receipts). The full source here is the prior verified archive chain, overlaid in order, then the X30 changes. No new business database migration.

- 14 server-function calls renamed from deprecated inputValidator to validator, preserving argument expressions; full compiler and build required.
- Modern publication test uses a synthetic settled dispatch, operator fixtures and the actual SQL functions, then rolls back the entire transaction. It is NOT a provider integration or a real dispatch test. The old five integration tests remain and the test must leave pilot, dispatch and opportunities untouched.
- ACL inventory and seven selected sensitive function guards, plus sandbox role checks. Inventory must be reviewed; not an exhaustive security certification.
- Static key scan detects only selected high-confidence patterns and key filenames; dependency audit requires registry access.
- Six original engine tests still blocked on the exact receipt snapshot and corresponding schema. No OCR or real external provider calls. Nitro warning left unchanged pending configuration review.

Installation/rollback gate: do not apply this lab package directly to Remix DEV or Original. Before any later deployment, obtain a fresh read-only DEV schema/ACL/cron snapshot and verify compatibility with the historical schema, capture a consistent backup, test forward migration and restore in an isolated clone, preserve disabled collection/pilot/budget, check dependencies and user isolation, and obtain explicit approval. For code rollback use the untouched original archive chain up to 0029.1, not an untested reverse migration. For a database failure use a tested restoration of the pre-install DEV backup; never drop production objects or blindly replay historical SQL. No production rollback has been tested.
