-- Read-only, approved-admin-only projection for Manage > Setlists song details.
-- Leaves existing table RLS policies and the existing list RPC unchanged.
CREATE OR REPLACE FUNCTION public.admin_list_setlist_songs()
RETURNS TABLE (
  setlist_id uuid,
  setlist_name text,
  creator_name text,
  song_name text,
  song_key text,
  song_position integer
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
    RAISE EXCEPTION 'Not authorized to view Setlist contents.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    setlist.id,
    setlist.name::text,
    COALESCE(
      NULLIF(btrim(creator_profile.name), ''),
      NULLIF(btrim(creator.raw_user_meta_data ->> 'name'), ''),
      NULLIF(btrim(creator.raw_user_meta_data ->> 'full_name'), '')
    )::text,
    song.name::text,
    setlist_song.song_key::text,
    setlist_song.position
  FROM public.setlists AS setlist
  JOIN auth.users AS creator
    ON creator.id = setlist.user_id
  LEFT JOIN public.profiles AS creator_profile
    ON creator_profile.id = creator.id
  LEFT JOIN public.setlist_songs AS setlist_song
    ON setlist_song.setlist_id = setlist.id
  LEFT JOIN public.songs AS song
    ON song.id = setlist_song.song_id
  ORDER BY setlist.created_at DESC, setlist_song.position ASC;
END;
$function$;

ALTER FUNCTION public.admin_list_setlist_songs() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_list_setlist_songs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_setlist_songs() TO authenticated;

-- Refresh PostgREST's cached RPC signature.
NOTIFY pgrst, 'reload schema';
