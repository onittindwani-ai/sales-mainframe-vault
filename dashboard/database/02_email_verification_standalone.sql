-- =====================================================
-- Email Verification Setup SQL (standalone / re-run safe)
-- Run this AFTER 01_auth.sql if you need to re-apply policies.
-- Safe to run multiple times (uses IF NOT EXISTS / DROP IF EXISTS).
-- =====================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes 
        WHERE indexname = 'idx_email_verification_tokens_user_id'
    ) THEN
        CREATE INDEX idx_email_verification_tokens_user_id ON public.email_verification_tokens(user_id);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes 
        WHERE indexname = 'idx_email_verification_tokens_token'
    ) THEN
        CREATE INDEX idx_email_verification_tokens_token ON public.email_verification_tokens(token);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes 
        WHERE indexname = 'idx_email_verification_tokens_expires_at'
    ) THEN
        CREATE INDEX idx_email_verification_tokens_expires_at ON public.email_verification_tokens(expires_at);
    END IF;
END $$;

ALTER TABLE public.email_verification_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "allow all actions" ON public.email_verification_tokens;

CREATE POLICY "allow all actions" ON public.email_verification_tokens
    FOR ALL
    USING (true)
    WITH CHECK (true);

DROP FUNCTION IF EXISTS public.cleanup_expired_email_verification_tokens();

CREATE OR REPLACE FUNCTION public.cleanup_expired_email_verification_tokens()
RETURNS void AS $$
BEGIN
    DELETE FROM public.email_verification_tokens
    WHERE expires_at < NOW() OR used = true;
END;
$$ LANGUAGE plpgsql;
