-- =============================================================================
-- TRAQ Media Sync, Storage Bucket, RLS & Account Deletion Migration
-- =============================================================================
-- Staged migration (DO NOT apply live before Midway Gate approval).
-- Audited against:
--   - .project/schemas/supabase-schema.sql
--   - .project/schemas/rls-policies.sql
--   - src/services/syncService.ts (syncMedia)
--   - supabase/functions/delete-account/index.ts (auth.admin.deleteUser)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Storage Bucket: 'assessments' (private, owner-scoped)
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('assessments', 'assessments', false, 52428800)
ON CONFLICT (id) DO NOTHING;

-- Storage RLS policies for path layout: <user_id>/<assessment_id>/<media_id>-<filename>
-- Note: syncMedia() uses upload(..., { upsert: true }), which requires SELECT + INSERT + UPDATE.
DROP POLICY IF EXISTS "TRAQ users can read own assessment media" ON storage.objects;
CREATE POLICY "TRAQ users can read own assessment media"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'assessments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "TRAQ users can upload own assessment media" ON storage.objects;
CREATE POLICY "TRAQ users can upload own assessment media"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'assessments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "TRAQ users can update own assessment media" ON storage.objects;
CREATE POLICY "TRAQ users can update own assessment media"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'assessments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'assessments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "TRAQ users can delete own assessment media" ON storage.objects;
CREATE POLICY "TRAQ users can delete own assessment media"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'assessments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- -----------------------------------------------------------------------------
-- 2. Ensure media_attachments columns match syncMedia() payload & enable RLS
-- -----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.media_attachments
  ADD COLUMN IF NOT EXISTS storage_path TEXT,
  ADD COLUMN IF NOT EXISTS caption TEXT,
  ADD COLUMN IF NOT EXISTS file_size_bytes INTEGER,
  ADD COLUMN IF NOT EXISTS gps_latitude DECIMAL(10, 8),
  ADD COLUMN IF NOT EXISTS gps_longitude DECIMAL(11, 8),
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS public.media_attachments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view media" ON public.media_attachments;
CREATE POLICY "Users can view media"
  ON public.media_attachments
  FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR assessment_id IN (
      SELECT a.id
      FROM public.assessments a
      JOIN public.team_members tm ON a.team_id = tm.team_id
      WHERE tm.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can insert own media" ON public.media_attachments;
CREATE POLICY "Users can insert own media"
  ON public.media_attachments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND assessment_id IN (
      SELECT id FROM public.assessments WHERE user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can update own media" ON public.media_attachments;
CREATE POLICY "Users can update own media"
  ON public.media_attachments
  FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND assessment_id IN (
      SELECT id FROM public.assessments WHERE user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can delete own media" ON public.media_attachments;
CREATE POLICY "Users can delete own media"
  ON public.media_attachments
  FOR DELETE
  TO authenticated
  USING (user_id = auth.uid());

-- -----------------------------------------------------------------------------
-- 3. Account deletion FK safety (prevent deleteUser() failures on non-cascading FKs)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'team_members' AND constraint_name = 'team_members_invited_by_fkey'
  ) THEN
    ALTER TABLE public.team_members DROP CONSTRAINT team_members_invited_by_fkey;
    ALTER TABLE public.team_members
      ADD CONSTRAINT team_members_invited_by_fkey
      FOREIGN KEY (invited_by) REFERENCES public.users(id) ON DELETE SET NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND constraint_name = 'audit_logs_user_id_fkey'
  ) THEN
    ALTER TABLE public.audit_logs DROP CONSTRAINT audit_logs_user_id_fkey;
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND constraint_name = 'audit_logs_team_id_fkey'
  ) THEN
    ALTER TABLE public.audit_logs DROP CONSTRAINT audit_logs_team_id_fkey;
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_team_id_fkey
      FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public' AND table_name = 'audit_logs' AND constraint_name = 'audit_logs_assessment_id_fkey'
  ) THEN
    ALTER TABLE public.audit_logs DROP CONSTRAINT audit_logs_assessment_id_fkey;
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_assessment_id_fkey
      FOREIGN KEY (assessment_id) REFERENCES public.assessments(id) ON DELETE SET NULL;
  END IF;
END $$;
