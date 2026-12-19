-- Execute ONLY after deployment, private endpoint verification and explicit operator approval.
SELECT cron.schedule('dealscan-free-identity-minute','* * * * *','SELECT public.ds_identity_wake()');
