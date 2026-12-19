-- Only after stopping the worker, restoring old code and exporting queue history.
DROP TRIGGER ds_identity_on_read ON public.receipt_analyses;
DROP FUNCTION public.ds_identity_wake(),public.ds_identity_consume_wake(uuid),public.ds_identity_finish(uuid,uuid,boolean,text),public.ds_identity_claim(),public.ds_identity_enqueue_trigger(),public.ds_identity_enqueue(uuid);
DROP TABLE public.ds_identity_wakeups,public.ds_identity_jobs;
