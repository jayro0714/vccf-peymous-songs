-- In-app messages for Manage > Messages (admin composer) and the member inbox.
-- Rows are written only through the SECURITY DEFINER RPC below; clients can
-- only SELECT rows the RLS policies expose. Existing table RLS policies
-- (profiles, site_note, setlists, songs, ...) are left untouched.

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL,
  recipient_id uuid,
  type text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT messages_sender_id_fkey
    FOREIGN KEY (sender_id) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT messages_recipient_id_fkey
    FOREIGN KEY (recipient_id) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT messages_type_check
    CHECK (type IN ('direct', 'announcement')),
  CONSTRAINT messages_recipient_by_type_check
    CHECK (
      (type = 'announcement' AND recipient_id IS NULL)
      OR (type = 'direct' AND recipient_id IS NOT NULL)
    ),
  CONSTRAINT messages_subject_check
    CHECK (btrim(subject) <> '' AND length(subject) <= 200),
  CONSTRAINT messages_body_check
    CHECK (btrim(body) <> '' AND length(body) <= 5000)
);

-- Inbox lookups are per recipient, newest first.
CREATE INDEX IF NOT EXISTS messages_recipient_id_idx
  ON public.messages (recipient_id);
CREATE INDEX IF NOT EXISTS messages_created_at_idx
  ON public.messages (created_at DESC);

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

-- Least-privilege table ACL: strip every default table privilege from the
-- public API roles (Supabase default privileges otherwise leave anon and
-- authenticated able to read and write), then hand back exactly one right.
-- service_role is deliberately absent so it keeps its service access.
REVOKE ALL
  ON TABLE public.messages
  FROM PUBLIC, anon, authenticated;

-- Read access is granted only to signed-in members; RLS (not the ACL)
-- decides which rows each authenticated caller may actually see.
GRANT SELECT
  ON TABLE public.messages
  TO authenticated;

CREATE POLICY messages_select_admin ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.profiles AS policy_profile
      WHERE policy_profile.id = auth.uid()
        AND lower(btrim(policy_profile.role)) = 'admin'
        AND lower(btrim(policy_profile.status)) = 'approved'
    )
  );

CREATE POLICY messages_select_recipient ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    recipient_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS policy_profile
      WHERE policy_profile.id = auth.uid()
        AND lower(btrim(policy_profile.status)) = 'approved'
    )
  );

CREATE POLICY messages_select_announcement ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    type = 'announcement'
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS policy_profile
      WHERE policy_profile.id = auth.uid()
        AND lower(btrim(policy_profile.status)) = 'approved'
    )
  );

-- Read-only, approved-admin-only recipient picker for Manage > Messages.
CREATE OR REPLACE FUNCTION public.admin_list_message_recipients()
RETURNS TABLE (
  id uuid,
  name text,
  email text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.profiles AS caller_profile
    WHERE caller_profile.id = caller_id
      AND lower(btrim(caller_profile.role)) = 'admin'
      AND lower(btrim(caller_profile.status)) = 'approved'
  ) THEN
    RAISE EXCEPTION 'Not authorized to view message recipients.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    member_profile.id,
    COALESCE(
      NULLIF(btrim(member_profile.name), ''),
      NULLIF(btrim(member_account.raw_user_meta_data ->> 'name'), ''),
      NULLIF(btrim(member_account.raw_user_meta_data ->> 'full_name'), '')
    )::text,
    NULLIF(btrim(member_account.email), '')::text
  FROM public.profiles AS member_profile
  JOIN auth.users AS member_account
    ON member_account.id = member_profile.id
  WHERE lower(btrim(member_profile.status)) = 'approved'
  ORDER BY 2 ASC, 3 ASC;
END;
$function$;

ALTER FUNCTION public.admin_list_message_recipients() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_list_message_recipients() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_message_recipients() TO authenticated;

-- Approved-admin-only send path. Stores an in-app row as the calling admin;
-- no email or external notification is triggered.
CREATE OR REPLACE FUNCTION public.admin_send_message(
  p_type text,
  p_recipient_id uuid,
  p_subject text,
  p_body text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  v_type text := lower(btrim(coalesce(p_type, '')));
  v_subject text := btrim(coalesce(p_subject, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_recipient_id uuid;
  v_message_id uuid;
BEGIN
  IF caller_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.profiles AS caller_profile
    WHERE caller_profile.id = caller_id
      AND lower(btrim(caller_profile.role)) = 'admin'
      AND lower(btrim(caller_profile.status)) = 'approved'
  ) THEN
    RAISE EXCEPTION 'Not authorized to send messages.'
      USING ERRCODE = '42501';
  END IF;

  IF v_type NOT IN ('direct', 'announcement') THEN
    RAISE EXCEPTION 'Message type must be direct or announcement.'
      USING ERRCODE = '22023';
  END IF;

  IF v_subject = '' OR length(v_subject) > 200 THEN
    RAISE EXCEPTION 'Subject must be between 1 and 200 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF v_body = '' OR length(v_body) > 5000 THEN
    RAISE EXCEPTION 'Message body must be between 1 and 5000 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF v_type = 'announcement' THEN
    IF p_recipient_id IS NOT NULL THEN
      RAISE EXCEPTION 'Announcements cannot target a single recipient.'
        USING ERRCODE = '22023';
    END IF;
    v_recipient_id := NULL;
  ELSE
    IF p_recipient_id IS NULL THEN
      RAISE EXCEPTION 'Direct messages require a recipient.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.profiles AS recipient_profile
      WHERE recipient_profile.id = p_recipient_id
        AND lower(btrim(recipient_profile.status)) = 'approved'
    ) THEN
      RAISE EXCEPTION 'Recipient must be an approved member.'
        USING ERRCODE = '42501';
    END IF;
    v_recipient_id := p_recipient_id;
  END IF;

  INSERT INTO public.messages (sender_id, recipient_id, type, subject, body)
  VALUES (auth.uid(), v_recipient_id, v_type, v_subject, v_body)
  RETURNING id INTO v_message_id;

  RETURN v_message_id;
END;
$function$;

-- Identity statements must name the declared overload
-- (p_type text, p_recipient_id uuid, p_subject text, p_body text): the
-- unqualified `admin_send_message()` names a zero-argument function that
-- does not exist, which aborts the migration here.
ALTER FUNCTION public.admin_send_message(text, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_send_message(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_send_message(text, uuid, text, text) TO authenticated;

-- Refresh PostgREST's cached RPC signature.
NOTIFY pgrst, 'reload schema';
