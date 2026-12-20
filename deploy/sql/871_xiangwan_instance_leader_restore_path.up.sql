-- Keep the leader CHECK validator's lookup independent of the caller search path.
-- pg_restore deliberately runs with an empty search path.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER FUNCTION public.xiangwan_valid_instance_leaders(jsonb)
    SET search_path TO pg_catalog, public;
