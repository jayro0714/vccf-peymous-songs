-- Use the latest access decision per email for the direct-message recipient picker.
-- An older Approved request must not keep an account visible after a newer rejection.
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
  WITH latest_access AS (
    SELECT DISTINCT ON (lower(btrim(access_request.email)))
      access_request.id,
      access_request.name,
      access_request.email,
      access_request.status
    FROM public.access_requests AS access_request
    WHERE NULLIF(btrim(access_request.email), '') IS NOT NULL
    ORDER BY
      lower(btrim(access_request.email)),
      access_request.created_at DESC,
      access_request.id DESC
  )
  SELECT
    member_account.id,
    COALESCE(
      NULLIF(btrim(latest_access.name), ''),
      NULLIF(btrim(member_account.raw_user_meta_data ->> 'name'), ''),
      NULLIF(btrim(member_account.raw_user_meta_data ->> 'full_name'), '')
    )::text,
    NULLIF(btrim(member_account.email), '')::text
  FROM latest_access
  JOIN auth.users AS member_account
    ON lower(btrim(member_account.email)) = lower(btrim(latest_access.email))
  WHERE latest_access.status = 'Approved'::public.access_request_status
    AND member_account.deleted_at IS NULL
    AND (
      member_account.banned_until IS NULL
      OR member_account.banned_until <= now()
    )
  ORDER BY 2 ASC, 3 ASC;
END;
$function$;

ALTER FUNCTION public.admin_list_message_recipients() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_list_message_recipients() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_message_recipients() TO authenticated;
