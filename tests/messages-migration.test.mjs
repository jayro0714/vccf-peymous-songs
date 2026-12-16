import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "supabase", "migrations");

const migrationFiles = fs
  .readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort();

const messageMigrations = migrationFiles.filter((name) => /messages/i.test(name));
const messageMigrationPath = messageMigrations.find((name) => /20261216093000_messages_inbox/i.test(name));
const sql = messageMigrationPath ? fs.readFileSync(path.join(migrationsDir, messageMigrationPath), "utf8") : "";
const recipientMigrationPath = messageMigrations.find((name) => /messages_recipients_from_access_requests/i.test(name));
const recipientSql = recipientMigrationPath
  ? fs.readFileSync(path.join(migrationsDir, recipientMigrationPath), "utf8")
  : "";

const referenceSql = fs.readFileSync(
  path.join(migrationsDir, "20261213072740_admin_list_setlist_songs.sql"),
  "utf8"
);

// Split on statement terminators while leaving $function$ bodies and quoted
// strings (which may contain semicolons) intact.
function splitStatements(input) {
  const out = [];
  let current = "";
  let i = 0;

  while (i < input.length) {
    const two = input.slice(i, i + 2);

    if (two === "--") {
      const end = input.indexOf("\n", i);
      const stop = end === -1 ? input.length : end;
      current += input.slice(i, stop);
      i = stop;
      continue;
    }

    if (input[i] === "'") {
      current += input[i++];
      while (i < input.length) {
        current += input[i];
        if (input[i] === "'") {
          if (input[i + 1] === "'") {
            current += input[i + 1];
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (input[i] === "$") {
      const tag = input.slice(i).match(/^\$[A-Za-z_0-9]*\$/);
      if (tag) {
        const end = input.indexOf(tag[0], i + tag[0].length);
        if (end !== -1) {
          current += input.slice(i, end + tag[0].length);
          i = end + tag[0].length;
          continue;
        }
      }
    }

    if (input[i] === ";") {
      out.push(current);
      current = "";
      i++;
      continue;
    }

    current += input[i++];
  }

  if (current.trim()) out.push(current);
  return out.map((statement) => statement.trim()).filter(Boolean);
}

const statements = splitStatements(sql);

const normalize = (value) => String(value).replace(/\s+/g, " ").trim();

// splitStatements() keeps leading `--` comments attached to a statement.
// Comments are not executable SQL, so exact-match assertions compare this
// comment-stripped view instead.
const stripSqlComments = (text) => text.replace(/--[^\n]*/g, " ");
const executableStatements = statements
  .map((statement) => stripSqlComments(statement).trim())
  .filter(Boolean);

const statementsMatching = (pattern) =>
  statements.filter((statement) => pattern.test(statement));

// Argument types declared on a CREATE OR REPLACE FUNCTION statement, in order.
function declaredArgTypes(fnStatement) {
  const match = fnStatement.match(
    /CREATE OR REPLACE FUNCTION public\.\w+\s*\(([\s\S]*?)\)\s*RETURNS/i
  );
  assert.ok(match, "expected a CREATE OR REPLACE FUNCTION public.<name>(...) RETURNS signature");

  const params = normalize(match[1]);
  if (!params) return [];

  return params.split(",").map((param) => {
    const tokens = param.trim().split(/\s+/);
    const type = tokens[tokens.length - 1];
    assert.match(
      type,
      /^[a-z_][a-z0-9_]*(\[\])?$/,
      `could not read an argument type from "${param}"`
    );
    return type;
  });
}

const signatureOf = (argTypes) => `(${argTypes.join(", ")})`;

// Every identity statement (owner/grant/revoke) must name these exact
// argument lists; PostgreSQL resolves `ALTER FUNCTION ... f()` by a literal
// zero-argument signature, not "the one function called f".
const expectedFunctionSignatures = {
  admin_list_message_recipients: "()",
  admin_send_message: "(text, uuid, text, text)",
  mark_message_read: "(uuid)",
  unread_message_count: "()"
};

const identityStatementsFor = (name) =>
  executableStatements.filter((statement) =>
    new RegExp(`\\b(?:ALTER FUNCTION|REVOKE|GRANT)\\b[^;]*public\\.${name}\\(`).test(statement)
  );

const escapeForRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("messages migration exists", () => {
  assert.ok(
    messageMigrationPath,
    "expected a migration file under supabase/migrations whose name mentions messages"
  );
});

test("creates a public.messages table with the required columns", () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.messages\s*\(/);
  assert.match(sql, /id\s+uuid\s+PRIMARY KEY/i);
  assert.match(sql, /sender_id\s+uuid\s+NOT NULL/i);
  assert.match(sql, /recipient_id\s+uuid/i);
  assert.match(sql, /type\s+text\s+NOT NULL/i);
  assert.match(sql, /subject\s+text\s+NOT NULL/i);
  assert.match(sql, /body\s+text\s+NOT NULL/i);
  assert.match(sql, /created_at\s+timestamptz\s+NOT NULL\s+DEFAULT now\(\)/i);
});

test("sender and recipient reference auth.users", () => {
  assert.match(sql, /FOREIGN KEY \(sender_id\)\s+REFERENCES auth\.users\s*\(id\)/);
  assert.match(sql, /FOREIGN KEY \(recipient_id\)\s+REFERENCES auth\.users\s*\(id\)/);
});

test("type, recipient nullability, and content bounds are constrained", () => {
  assert.match(sql, /messages_type_check[\s\S]*?CHECK[\s\S]*?'direct'[\s\S]*?'announcement'/);
  assert.match(
    sql,
    /type = 'announcement' AND recipient_id IS NULL[\s\S]*?OR[\s\S]*?type = 'direct' AND recipient_id IS NOT NULL/
  );
  assert.match(sql, /messages_subject_check/);
  assert.match(sql, /messages_body_check/);
  assert.match(sql, /length\(subject\)\s*<=\s*200/);
  assert.match(sql, /length\(body\)\s*<=\s*5000/);
  assert.match(sql, /btrim\(subject\)\s*<>\s*''/);
  assert.match(sql, /btrim\(body\)\s*<>\s*''/);
});

test("messages table is indexed for inbox lookups", () => {
  assert.match(sql, /CREATE INDEX IF NOT EXISTS \w+\s+ON public\.messages\s*\(recipient_id\)/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS \w+\s+ON public\.messages\s*\(created_at DESC\)/);
});

test("row level security is enabled on messages", () => {
  assert.match(sql, /ALTER TABLE public\.messages ENABLE ROW LEVEL SECURITY;/);
});

test("messages has SELECT-only policies with approved-role boundaries", () => {
  const policies = statementsMatching(/\bCREATE POLICY\b/i);
  assert.ok(policies.length >= 3, "expected admin, recipient, and announcement SELECT policies");

  // The messages migration also owns its message_reads companion table;
  // every policy must stay SELECT-only and target one of those two tables.
  for (const policy of policies) {
    assert.match(policy, /FOR SELECT/i, "only SELECT policies are allowed on messages");
    assert.match(policy, /public\.messages\b|public\.message_reads\b/);
    assert.doesNotMatch(policy, /\bFOR (INSERT|UPDATE|DELETE)\b/i);
  }

  const allPolicies = policies.join("\n");
  assert.match(allPolicies, /= 'admin'/, "admin policy checks the admin role");
  assert.match(allPolicies, /= 'approved'/, "policies check approved status");
  assert.match(allPolicies, /recipient_id = auth\.uid\(\)/, "recipient policy is scoped to the caller");
  assert.match(allPolicies, /= 'announcement'/, "announcement policy is scoped to announcements");
});

test("no direct write path exists for anon or authenticated", () => {
  assert.doesNotMatch(sql, /GRANT\s+(ALL|INSERT|UPDATE|DELETE|TRUNCATE)\b[^;]*\bpublic\.messages\b/i);
  assert.doesNotMatch(sql, /\bFOR (INSERT|UPDATE|DELETE)\b[^;]*\bpublic\.messages\b/i);
  assert.doesNotMatch(sql, /CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE)/i);

  const tableRevoke = executableStatements.find((statement) =>
    /\bREVOKE\s[^;]*\bON\s+TABLE\s+public\.messages\b/i.test(statement)
  );
  assert.ok(tableRevoke, "write privileges on public.messages must be revoked explicitly");
  assert.match(
    tableRevoke,
    /\bALL\b/i,
    "REVOKE ALL is required so every default privilege (incl. writes) is dropped"
  );
  assert.match(tableRevoke, /\bPUBLIC\b/i);
  assert.match(tableRevoke, /\banon\b/i);
  assert.match(tableRevoke, /\bauthenticated\b/i);
});

test("table ACLs are least-privilege: no default privileges, SELECT only to authenticated", () => {
  const tableAclStatements = executableStatements.filter((statement) =>
    /\b(?:REVOKE|GRANT)\b[^;]*\bON\s+TABLE\s+public\.messages\b/i.test(statement)
  );

  const revokes = tableAclStatements.filter((statement) => /\bREVOKE\b/i.test(statement));
  const grants = tableAclStatements.filter((statement) => /\bGRANT\b/i.test(statement));

  assert.equal(
    revokes.length,
    1,
    "expected exactly one REVOKE on public.messages, covering PUBLIC, anon and authenticated"
  );
  assert.equal(
    normalize(revokes[0]),
    "REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated",
    "all default table privileges must be removed from PUBLIC, anon and authenticated"
  );

  assert.equal(
    grants.length,
    1,
    "expected exactly one GRANT on public.messages (SELECT to authenticated)"
  );
  assert.equal(
    normalize(grants[0]),
    "GRANT SELECT ON TABLE public.messages TO authenticated",
    "authenticated gets SELECT and nothing else; PUBLIC and anon get nothing"
  );

  // No residual default or write grant survives for the public API roles.
  assert.doesNotMatch(sql, /GRANT\s+ALL\s+ON\s+TABLE\s+public\.messages/i);
  assert.doesNotMatch(sql, /GRANT[^;]*\b(INSERT|UPDATE|DELETE|TRUNCATE)\b[^;]*\bpublic\.messages\b/i);
  assert.doesNotMatch(sql, /GRANT[^;]*\bON\s+TABLE\s+public\.messages[^;]*\bTO\s+(PUBLIC|anon)\b/i);

  // service_role keeps its Supabase service access: it must never be revoked.
  assert.doesNotMatch(sql, /\bREVOKE[^;]*\bservice_role\b/i);
});

test("migration does not widen other tables or existing policies", () => {
  // This migration owns public.messages and its own message_reads companion
  // table; every other table must stay untouched.
  assert.doesNotMatch(sql, /ALTER\s+TABLE\s+public\.(?!messages\b|message_reads\b)/i);
  assert.doesNotMatch(sql, /DROP\s+POLICY/i);
  assert.doesNotMatch(sql, /ALTER\s+POLICY/i);
  assert.doesNotMatch(sql, /GRANT\s[^;]*\bON\s+TABLE\s+public\.(?!messages\b|message_reads\b)/i);
  assert.doesNotMatch(sql, /\bREVOKE\s[^;]*\bON\s+TABLE\s+public\.(?!messages\b|message_reads\b)/i);
});

test("messages are stored in-app, not emailed", () => {
  assert.doesNotMatch(sql, /net\.http/i);
  assert.doesNotMatch(sql, /smtp|mailgun|sendgrid|resend|send_email/i);
});

test("recipient list RPC is admin-only and returns only id, name, email", () => {
  const fn = statements.find((statement) =>
    /CREATE OR REPLACE FUNCTION public\.admin_list_message_recipients\(\)/.test(statement)
  );
  assert.ok(fn, "expected public.admin_list_message_recipients()");

  assert.match(fn, /RETURNS TABLE \(\s*id uuid,\s*name text,\s*email text\s*\)/);
  assert.doesNotMatch(fn, /\brole\b\s*,|\bstatus\s*,/, "no profile role/status columns leak to the client");
  assert.match(fn, /SECURITY DEFINER/);
  assert.match(fn, /SET search_path = ''/);
  assert.match(fn, /lower\(btrim\(caller_profile\.status\)\) = 'approved'/);
  assert.match(fn, /FROM public\.profiles AS/);
  assert.match(fn, /JOIN auth\.users AS/);
});

test("send RPC validates input and inserts as auth.uid()", () => {
  const fn = statements.find((statement) =>
    /CREATE OR REPLACE FUNCTION public\.admin_send_message\(/.test(statement)
  );
  assert.ok(fn, "expected public.admin_send_message()");

  assert.match(fn, /SECURITY DEFINER/);
  assert.match(fn, /SET search_path = ''/);
  assert.match(fn, /'direct'/);
  assert.match(fn, /'announcement'/);
  assert.match(fn, /recipient_id IS NULL/);
  assert.match(fn, /lower\(btrim\(recipient_profile\.status\)\) = 'approved'/);
  assert.match(fn, /v_subject = ''|btrim\(coalesce\(p_subject/);
  assert.match(fn, /v_body = ''|btrim\(coalesce\(p_body/);
  assert.match(fn, /200/);
  assert.match(fn, /5000/);

  const insert = fn.match(/INSERT INTO public\.messages[\s\S]*/);
  assert.ok(insert, "send RPC inserts into public.messages");
  assert.match(insert[0], /auth\.uid\(\)/, "sender is the calling admin");
  assert.match(insert[0], /RETURNING id/);
});

test("both RPCs reuse the existing approved-admin role check verbatim", () => {
  const referenceBlock = normalize(referenceSql).match(
    /IF caller_id IS NULL OR NOT EXISTS \( SELECT 1 FROM public\.profiles AS caller_profile WHERE caller_profile\.id = caller_id AND lower\(btrim\(caller_profile\.role\)\) = 'admin' AND lower\(btrim\(caller_profile\.status\)\) = 'approved' \) THEN/
  );
  assert.ok(referenceBlock, "reference admin check should be extractable from the existing migration");

  const fns = statements.filter((statement) =>
    /CREATE OR REPLACE FUNCTION public\.admin_(list_message_recipients|send_message)\(/.test(statement)
  );
  assert.equal(fns.length, 2);
  for (const fn of fns) {
    assert.ok(
      normalize(fn).includes(normalize(referenceBlock[0])),
      "RPC must perform the exact admin role+status check used by admin_list_setlist_songs"
    );
  }
});

test("admin_send_message identity statements use its exact argument list", () => {
  const create = statements.find((statement) =>
    /CREATE OR REPLACE FUNCTION public\.admin_send_message\(/.test(statement)
  );
  assert.ok(create, "expected public.admin_send_message(...) to be declared");

  const declared = signatureOf(declaredArgTypes(create));
  assert.equal(
    declared,
    "(text, uuid, text, text)",
    "the overload is (text, uuid, text, text) and every identity statement must name it"
  );

  const identities = identityStatementsFor("admin_send_message");
  assert.equal(
    identities.length,
    3,
    "expected ALTER OWNER, REVOKE and GRANT statements for admin_send_message"
  );

  const wanted = {
    owner: `ALTER FUNCTION public.admin_send_message${declared} OWNER TO postgres`,
    revoke: `REVOKE ALL ON FUNCTION public.admin_send_message${declared} FROM PUBLIC, anon`,
    grant: `GRANT EXECUTE ON FUNCTION public.admin_send_message${declared} TO authenticated`
  };

  for (const [kind, expected] of Object.entries(wanted)) {
    assert.ok(
      identities.some((statement) => normalize(statement) === normalize(expected)),
      `${kind} must name the exact signature ${declared}; got: ${identities
        .map((statement) => normalize(statement))
        .join(" | ")}`
    );
  }

  // The suspected migration defect: identity statements naming a
  // no-argument signature that matches no declared overload.
  const bareReferences = executableStatements.filter((statement) =>
    /admin_send_message\s*\(\s*\)/.test(statement)
  );
  assert.deepEqual(
    bareReferences,
    [],
    "admin_send_message has no zero-argument overload, so `admin_send_message()` is a non-existent target"
  );

  // Executable only by authenticated; never re-opened to PUBLIC or anon.
  assert.doesNotMatch(sql, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.admin_send_message[^;]*\bTO\s+(PUBLIC|anon)\b/i);
});

test("RPC execute privileges are locked down and schema cache refreshed", () => {
  for (const [name, signature] of Object.entries(expectedFunctionSignatures)) {
    const identities = identityStatementsFor(name);
    assert.equal(
      identities.length,
      3,
      `${name} needs exactly ALTER OWNER, REVOKE and GRANT statements`
    );

    for (const statement of identities) {
      assert.match(
        statement,
        new RegExp(`public\\.${name}${escapeForRegex(signature)}(?![A-Za-z0-9_])`),
        `${name} identity statement must name the exact argument list ${signature}: ${normalize(statement)}`
      );
    }

    assert.ok(
      identities.some(
        (statement) =>
          normalize(statement) ===
          `ALTER FUNCTION public.${name}${signature} OWNER TO postgres`
      ),
      `${name} must be owned by postgres under signature ${signature}`
    );
    assert.ok(
      identities.some(
        (statement) =>
          normalize(statement) ===
          `REVOKE ALL ON FUNCTION public.${name}${signature} FROM PUBLIC, anon`
      ),
      `${name} must be revoked from PUBLIC and anon under signature ${signature}`
    );
    assert.ok(
      identities.some(
        (statement) =>
          normalize(statement) ===
          `GRANT EXECUTE ON FUNCTION public.${name}${signature} TO authenticated`
      ),
      `${name} must be granted to authenticated only under signature ${signature}`
    );
  }

  assert.match(sql, /NOTIFY pgrst, 'reload schema';/);
});

test("existing migrations keep their original admin RLS contract", () => {
  const setlistSql = fs.readFileSync(
    path.join(migrationsDir, "20261213072740_admin_list_setlist_songs.sql"),
    "utf8"
  );
  assert.match(setlistSql, /REVOKE ALL ON FUNCTION public\.admin_list_setlist_songs\(\) FROM PUBLIC, anon;/);
  assert.match(setlistSql, /GRANT EXECUTE ON FUNCTION public\.admin_list_setlist_songs\(\) TO authenticated;/);
  assert.match(setlistSql, /SET search_path = ''/);
});

/* ---------- per-user read state (badge + mark-read) ---------- */

test("message_reads table stores per-user read state", () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.message_reads\s*\(/);
  assert.match(sql, /message_id\s+uuid\s+NOT NULL/i);
  assert.match(sql, /user_id\s+uuid\s+NOT NULL/i);
  assert.match(sql, /read_at\s+timestamptz\s+NOT NULL\s+DEFAULT now\(\)/i);

  // Composite key: one row per user per message, so shared announcements
  // keep independent read state for every member.
  assert.match(sql, /PRIMARY KEY \(message_id, user_id\)/);

  assert.match(sql, /FOREIGN KEY \(message_id\)\s+REFERENCES public\.messages\s*\(id\)/);
  assert.match(sql, /FOREIGN KEY \(user_id\)\s+REFERENCES auth\.users\s*\(id\)/);
});

test("message_reads has RLS, self-only SELECT and no direct client writes", () => {
  assert.match(sql, /ALTER TABLE public\.message_reads ENABLE ROW LEVEL SECURITY;/);

  const policy = statementsMatching(/CREATE POLICY message_reads_select_own/)[0];
  assert.ok(policy, "expected a self-only SELECT policy on message_reads");
  assert.match(policy, /FOR SELECT/i);
  assert.match(policy, /public\.message_reads/);
  assert.match(policy, /user_id = auth\.uid\(\)/, "callers only ever read their own read rows");
  assert.match(policy, /lower\(btrim\(policy_profile\.status\)\) = 'approved'/);
  assert.doesNotMatch(policy, /\bFOR (INSERT|UPDATE|DELETE)\b/i);

  // Exactly one revoke (ALL) and one grant (SELECT) on the table.
  const tableStatements = executableStatements.filter((statement) =>
    /\b(?:REVOKE|GRANT)\b[^;]*\bON\s+TABLE\s+public\.message_reads\b/i.test(statement)
  );
  const revokes = tableStatements.filter((statement) => /\bREVOKE\b/i.test(statement));
  const grants = tableStatements.filter((statement) => /\bGRANT\b/i.test(statement));

  assert.equal(revokes.length, 1, "message_reads write privileges must be revoked explicitly");
  assert.equal(
    normalize(revokes[0]),
    "REVOKE ALL ON TABLE public.message_reads FROM PUBLIC, anon, authenticated"
  );
  assert.equal(grants.length, 1, "authenticated gets SELECT and nothing else on message_reads");
  assert.equal(
    normalize(grants[0]),
    "GRANT SELECT ON TABLE public.message_reads TO authenticated"
  );

  assert.doesNotMatch(sql, /GRANT\s+ALL\s+ON\s+TABLE\s+public\.message_reads/i);
  assert.doesNotMatch(sql, /GRANT[^;]*\b(INSERT|UPDATE|DELETE|TRUNCATE)\b[^;]*public\.message_reads/i);
  assert.doesNotMatch(sql, /CREATE POLICY[^;]*message_reads[^;]*FOR (INSERT|UPDATE|DELETE)/i);
  assert.doesNotMatch(sql, /\bREVOKE[^;]*\bservice_role\b/i);
});

test("mark_message_read only marks messages visible to the caller", () => {
  const fn = statements.find((statement) =>
    /CREATE OR REPLACE FUNCTION public\.mark_message_read\(/.test(statement)
  );
  assert.ok(fn, "expected public.mark_message_read()");

  // Narrow signature: the only argument is the message id, so the client can
  // never pass somebody else's user id.
  assert.equal(signatureOf(declaredArgTypes(fn)), "(uuid)");
  assert.match(fn, /RETURNS boolean/);
  assert.match(fn, /SECURITY DEFINER/);
  assert.match(fn, /SET search_path = ''/);

  // Explicit approved-user validation (role is deliberately not required:
  // every approved member marks their own messages).
  assert.match(fn, /caller_id IS NULL OR NOT EXISTS/);
  assert.match(fn, /lower\(btrim\(caller_profile\.status\)\) = 'approved'/);
  assert.doesNotMatch(fn, /caller_profile\.role/);

  // Visibility check: their direct message, or any announcement.
  assert.match(fn, /FROM public\.messages AS target/);
  assert.match(fn, /target\.recipient_id = caller_id/);
  assert.match(fn, /target\.type = 'announcement'/);
  assert.match(fn, /target\.recipient_id = caller_id[\s\S]*?OR[\s\S]*?target\.type = 'announcement'/);

  // The read row is always attributed to auth.uid() and is idempotent.
  const insert = fn.match(/INSERT INTO public\.message_reads[\s\S]*?;/);
  assert.ok(insert, "mark-read writes a message_reads row");
  assert.match(insert[0], /\(message_id, user_id\)/);
  assert.match(insert[0], /VALUES \(p_message_id, caller_id\)/);
  assert.match(insert[0], /ON CONFLICT \(message_id, user_id\) DO NOTHING/);
  assert.doesNotMatch(fn, /p_user_id|p_read_user_id/, "no parameter can target another user's read state");
});

test("message recipients use the latest approved access request and exclude removed accounts", () => {
  assert.ok(recipientMigrationPath, "expected a migration for the approved access-recipient source");
  const fn = splitStatements(recipientSql).find((statement) =>
    statement.includes("CREATE OR REPLACE FUNCTION public.admin_list_message_recipients()")
  );
  assert.ok(fn, "expected the existing recipient RPC to be replaced");
  assert.ok(fn.includes("RETURNS TABLE ("));
  assert.ok(fn.includes("id uuid") && fn.includes("name text") && fn.includes("email text"));
  assert.ok(fn.includes("SECURITY DEFINER"));
  assert.ok(fn.includes("SET search_path = ''"));
  assert.ok(fn.includes("caller_id IS NULL OR NOT EXISTS"));
  assert.ok(fn.includes("lower(btrim(caller_profile.role)) = 'admin'"));
  assert.ok(fn.includes("lower(btrim(caller_profile.status)) = 'approved'"));

  const cteStart = fn.indexOf("WITH latest_access AS (");
  const cteEnd = fn.indexOf("\n  )\n  SELECT", cteStart);
  assert.ok(cteStart >= 0 && cteEnd > cteStart, "latest access request must be selected before filtering status");
  const latestAccess = fn.slice(cteStart, cteEnd);
  assert.ok(latestAccess.includes("DISTINCT ON (lower(btrim(access_request.email)))"));
  assert.ok(latestAccess.includes("FROM public.access_requests AS access_request"));
  assert.ok(latestAccess.includes("access_request.created_at DESC"));
  assert.ok(latestAccess.includes("access_request.id DESC"));
  assert.ok(!latestAccess.includes("status ="), "filtering before latest-row selection could retain a kicked account");
  assert.ok(fn.indexOf("WHERE latest_access.status = 'Approved'::public.access_request_status") > cteEnd);
  assert.ok(fn.includes("JOIN auth.users AS member_account"));
  assert.ok(fn.includes("lower(btrim(member_account.email)) = lower(btrim(latest_access.email))"));
  assert.ok(fn.includes("member_account.deleted_at IS NULL"));
  assert.ok(fn.includes("member_account.banned_until IS NULL"));
  assert.ok(fn.includes("member_account.banned_until <= now()"));

  assert.ok(recipientSql.includes("ALTER FUNCTION public.admin_list_message_recipients() OWNER TO postgres;"));
  assert.ok(recipientSql.includes("REVOKE ALL ON FUNCTION public.admin_list_message_recipients() FROM PUBLIC, anon;"));
  assert.ok(recipientSql.includes("GRANT EXECUTE ON FUNCTION public.admin_list_message_recipients() TO authenticated;"));
  assert.ok(!/ALTER TABLE|CREATE POLICY|DROP POLICY|ALTER POLICY/i.test(recipientSql));
});

test("unread_message_count counts only the caller's visible unread messages", () => {
  const fn = statements.find((statement) =>
    /CREATE OR REPLACE FUNCTION public\.unread_message_count\(\)/.test(statement)
  );
  assert.ok(fn, "expected public.unread_message_count()");

  assert.match(fn, /RETURNS integer/);
  assert.match(fn, /SECURITY DEFINER/);
  assert.match(fn, /SET search_path = ''/);
  assert.match(fn, /caller_id IS NULL OR NOT EXISTS/);
  assert.match(fn, /lower\(btrim\(caller_profile\.status\)\) = 'approved'/, "approved-user validation");

  // Contract: direct messages to the caller plus every announcement...
  assert.match(fn, /FROM public\.messages AS unread_message/);
  assert.match(fn, /unread_message\.recipient_id = caller_id/);
  assert.match(fn, /unread_message\.type = 'announcement'/);
  assert.match(fn, /recipient_id = caller_id[\s\S]*?OR[\s\S]*?type = 'announcement'/);

  // ...excluding anything this same user already marked read.
  assert.match(fn, /NOT EXISTS/);
  assert.match(fn, /FROM public\.message_reads AS read_row/);
  assert.match(fn, /read_row\.message_id = unread_message\.id/);
  assert.match(fn, /read_row\.user_id = caller_id/, "read state is evaluated per user");
  assert.match(fn, /count\(\*\)/);

  // The count is only ever measured for the caller; no user id parameter.
  assert.equal(signatureOf(declaredArgTypes(fn)), "()");
  assert.doesNotMatch(fn, /p_user_id|p_count_user/, "no parameter can count another user's inbox");
});
