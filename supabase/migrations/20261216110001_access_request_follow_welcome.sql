-- Automatic in-app welcome message after access approval, plus a member-facing
-- message API for users whose approval lives in access_requests rather than profiles.
-- Existing messages RLS policies and all email automation remain unchanged.

CREATE OR REPLACE FUNCTION public.member_list_access_request_messages()
RETURNS TABLE (
  id uuid,
  type text,
  subject text,
  body text,
  created_at timestamptz,
  read_at timestamptz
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
    FROM auth.users AS member_account
    CROSS JOIN LATERAL (
      SELECT access_request.status
      FROM public.access_requests AS access_request
      WHERE pg_catalog.lower(pg_catalog.btrim(access_request.email)) =
        pg_catalog.lower(pg_catalog.btrim(member_account.email))
      ORDER BY access_request.created_at DESC, access_request.id DESC
      LIMIT 1
    ) AS latest_access
    WHERE member_account.id = caller_id
      AND member_account.deleted_at IS NULL
      AND (member_account.banned_until IS NULL OR member_account.banned_until <= pg_catalog.now())
      AND latest_access.status = 'Approved'::public.access_request_status
  ) THEN
    RAISE EXCEPTION 'Not authorized to view member messages.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    inbox_message.id,
    inbox_message.type,
    inbox_message.subject,
    inbox_message.body,
    inbox_message.created_at,
    read_row.read_at
  FROM public.messages AS inbox_message
  LEFT JOIN public.message_reads AS read_row
    ON read_row.message_id = inbox_message.id
    AND read_row.user_id = caller_id
  WHERE inbox_message.recipient_id = caller_id
     OR inbox_message.type = 'announcement'
  ORDER BY inbox_message.created_at DESC
  LIMIT 100;
END;
$function$;

ALTER FUNCTION public.member_list_access_request_messages() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.member_list_access_request_messages() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_list_access_request_messages() TO authenticated;

CREATE OR REPLACE FUNCTION public.member_mark_access_request_message_read(p_message_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM auth.users AS member_account
    CROSS JOIN LATERAL (
      SELECT access_request.status
      FROM public.access_requests AS access_request
      WHERE pg_catalog.lower(pg_catalog.btrim(access_request.email)) =
        pg_catalog.lower(pg_catalog.btrim(member_account.email))
      ORDER BY access_request.created_at DESC, access_request.id DESC
      LIMIT 1
    ) AS latest_access
    WHERE member_account.id = caller_id
      AND member_account.deleted_at IS NULL
      AND (member_account.banned_until IS NULL OR member_account.banned_until <= pg_catalog.now())
      AND latest_access.status = 'Approved'::public.access_request_status
  ) THEN
    RAISE EXCEPTION 'Not authorized to mark member messages read.'
      USING ERRCODE = '42501';
  END IF;

  IF p_message_id IS NULL THEN
    RAISE EXCEPTION 'Message id is required.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.messages AS visible_message
    WHERE visible_message.id = p_message_id
      AND (
        visible_message.recipient_id = caller_id
        OR visible_message.type = 'announcement'
      )
  ) THEN
    RAISE EXCEPTION 'Message not available.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.message_reads (message_id, user_id)
  VALUES (p_message_id, caller_id)
  ON CONFLICT (message_id, user_id) DO NOTHING;

  RETURN true;
END;
$function$;

ALTER FUNCTION public.member_mark_access_request_message_read(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.member_mark_access_request_message_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_mark_access_request_message_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.member_unread_access_request_message_count()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  unread_count integer;
BEGIN
  IF caller_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM auth.users AS member_account
    CROSS JOIN LATERAL (
      SELECT access_request.status
      FROM public.access_requests AS access_request
      WHERE pg_catalog.lower(pg_catalog.btrim(access_request.email)) =
        pg_catalog.lower(pg_catalog.btrim(member_account.email))
      ORDER BY access_request.created_at DESC, access_request.id DESC
      LIMIT 1
    ) AS latest_access
    WHERE member_account.id = caller_id
      AND member_account.deleted_at IS NULL
      AND (member_account.banned_until IS NULL OR member_account.banned_until <= pg_catalog.now())
      AND latest_access.status = 'Approved'::public.access_request_status
  ) THEN
    RAISE EXCEPTION 'Not authorized to count member messages.'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.count(*)::integer
  INTO unread_count
  FROM public.messages AS unread_message
  WHERE (
    unread_message.recipient_id = caller_id
    OR unread_message.type = 'announcement'
  )
    AND NOT EXISTS (
      SELECT 1
      FROM public.message_reads AS read_row
      WHERE read_row.message_id = unread_message.id
        AND read_row.user_id = caller_id
    );

  RETURN unread_count;
END;
$function$;

ALTER FUNCTION public.member_unread_access_request_message_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.member_unread_access_request_message_count() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_unread_access_request_message_count() TO authenticated;

CREATE OR REPLACE FUNCTION public.send_access_request_welcome_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  member_id uuid;
  jayro_sender_id uuid;
BEGIN
  -- Do not issue duplicate welcomes for repeated updates to the same status,
  -- and do not message an older request after a newer request was submitted.
  IF EXISTS (
    SELECT 1
    FROM public.access_requests AS later_request
    WHERE pg_catalog.lower(pg_catalog.btrim(later_request.email)) =
      pg_catalog.lower(pg_catalog.btrim(NEW.email))
      AND (
        later_request.created_at > NEW.created_at
        OR (later_request.created_at = NEW.created_at AND later_request.id > NEW.id)
      )
  ) THEN
    RETURN NEW;
  END IF;

  SELECT member_account.id
  INTO member_id
  FROM auth.users AS member_account
  WHERE pg_catalog.lower(pg_catalog.btrim(member_account.email)) =
      pg_catalog.lower(pg_catalog.btrim(NEW.email))
    AND member_account.deleted_at IS NULL
    AND (member_account.banned_until IS NULL OR member_account.banned_until <= pg_catalog.now())
  LIMIT 1;

  IF member_id IS NULL THEN
    RAISE WARNING 'Welcome message skipped: no active auth account linked to the access request.';
    RETURN NEW;
  END IF;

  SELECT admin_profile.id
  INTO jayro_sender_id
  FROM public.profiles AS admin_profile
  WHERE pg_catalog.lower(pg_catalog.btrim(admin_profile.role)) = 'admin'
    AND pg_catalog.lower(pg_catalog.btrim(admin_profile.status)) = 'approved'
  ORDER BY admin_profile.id
  LIMIT 1;

  IF jayro_sender_id IS NULL THEN
    RAISE WARNING 'Welcome message skipped: no approved admin sender is available.';
    RETURN NEW;
  END IF;

  BEGIN
    INSERT INTO public.messages (sender_id, recipient_id, type, subject, body)
    VALUES (
      jayro_sender_id,
      member_id,
      'direct',
      'Welcome — unlock the full song library',
      'Your access request is approved. To unlock the full worship chord library, please follow Jayro Chords on Facebook: https://www.facebook.com/jayrochords'
        || E'\n\n'
        || 'After your follow is verified and your Followed status is updated, the full library will be available.'
    );
  EXCEPTION WHEN OTHERS THEN
    -- Keep access approval successful even if the welcome-message insert fails.
    RAISE WARNING 'Welcome message insert failed for the approved access request: %', SQLERRM;
  END;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.send_access_request_welcome_message() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.send_access_request_welcome_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS access_request_welcome_message_after_approval ON public.access_requests;
CREATE TRIGGER access_request_welcome_message_after_approval
AFTER UPDATE OF status ON public.access_requests
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'Approved')
EXECUTE FUNCTION public.send_access_request_welcome_message();

NOTIFY pgrst, 'reload schema';
