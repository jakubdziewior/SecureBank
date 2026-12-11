import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const results = [];
const check = (id, name, ok, detail) => {
  results.push({ id, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name} — ${detail}`);
};

const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');

const walk = (dir, exts) => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, exts);
    return exts.test(entry.name) ? [full] : [];
  });
};

const schema = read('supabase/schema.sql');

const expectedTables = ['profiles', 'accounts', 'transactions', 'audit_logs', 'user_pins', 'login_attempts'];
const missingRls = expectedTables.filter(
  (t) => !new RegExp(`ALTER TABLE public\\.${t} ENABLE ROW LEVEL SECURITY;`).test(schema)
);
check(
  'A1',
  'Wszystkie tabele public maja wlaczone Row Level Security',
  missingRls.length === 0,
  missingRls.length === 0 ? `tabele=${expectedTables.length}` : `brak RLS: ${missingRls.join(', ')}`
);

const missingAnonRevoke = expectedTables.filter(
  (t) =>
    !new RegExp(`REVOKE ALL ON .*public\\.${t}.*FROM.*anon`).test(schema)
);
check(
  'A2',
  'Rola anon ma odebrane uprawnienia do tabel z danymi i stanem',
  missingAnonRevoke.length === 0,
  missingAnonRevoke.length === 0 ? 'REVOKE ALL FROM anon dla 6 tabel' : `brak REVOKE: ${missingAnonRevoke.join(', ')}`
);

const writeLockedTables = ['profiles', 'accounts', 'transactions', 'audit_logs'];
const missingWriteRevoke = writeLockedTables.filter(
  (t) => !new RegExp(`REVOKE INSERT, UPDATE, DELETE ON public\\.${t} FROM anon, authenticated;`).test(schema)
);
const hasOpenAuditInsert = /CREATE POLICY\s+"audit_logs_insert_all"/i.test(schema);
check(
  'A3',
  'Bezposrednie zapisy (INSERT/UPDATE/DELETE) przez PostgREST sa zablokowane',
  missingWriteRevoke.length === 0 && !hasOpenAuditInsert,
  missingWriteRevoke.length === 0 && !hasOpenAuditInsert
    ? 'zapis tylko przez trigger i RPC'
    : `problem: write=${missingWriteRevoke.join(',')} openAudit=${hasOpenAuditInsert}`
);

const fnBlocks = [
  ...schema.matchAll(
    /CREATE OR REPLACE FUNCTION public\.([a-z_]+)\([\s\S]*?\$\$\s*LANGUAGE plpgsql\s+([^;]+);/g
  ),
];
const badSearchPath = fnBlocks
  .filter((m) => /SECURITY DEFINER/i.test(m[2]) && !/SET search_path\s*=\s*''/i.test(m[2]))
  .map((m) => m[1]);
check(
  'A4',
  'Kazda funkcja SECURITY DEFINER ustawia pusty search_path',
  badSearchPath.length === 0,
  badSearchPath.length === 0
    ? `funkcji=${fnBlocks.filter((m) => /SECURITY DEFINER/i.test(m[2])).length}`
    : `brak search_path: ${badSearchPath.join(', ')}`
);

const protectedFns = [
  'is_admin()',
  'mfa_satisfied()',
  'session_active()',
  'recent_password_login(INT)',
  'pin_status()',
  'verify_pin(TEXT)',
  'set_pin(TEXT, TEXT)',
  'set_daily_limit(NUMERIC, TEXT)',
  'execute_transfer(TEXT, TEXT, NUMERIC, TEXT, TEXT, UUID)',
  'my_sessions()',
];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const missingFnRevoke = protectedFns.filter(
  (sig) => !new RegExp(`REVOKE ALL ON FUNCTION public\\.${escapeRe(sig)} FROM PUBLIC,\\s*anon;`).test(schema)
);
check(
  'A5',
  'Funkcje pomocnicze i chronione RPC maja odebrane EXECUTE od PUBLIC i anon',
  missingFnRevoke.length === 0,
  missingFnRevoke.length === 0 ? `funkcji=${protectedFns.length}` : `brak REVOKE: ${missingFnRevoke.join(', ')}`
);

const homeScreen = read('src/screens/HomeScreen.tsx');
const hasSelectStar = /\.select\(\s*['"]\*['"]\s*\)/.test(homeScreen);
check(
  'A6',
  'Ekran glowny uzywa jawnej projekcji kolumn zamiast select(*)',
  !hasSelectStar && !homeScreen.includes("pesel"),
  !hasSelectStar ? 'jawne kolumny, brak pesel' : 'wykryto select(*)'
);

const codeFiles = [
  ...walk(join(process.cwd(), 'src'), /\.(ts|tsx|js)$/),
  join(process.cwd(), 'App.tsx'),
  join(process.cwd(), 'app.json'),
  ...walk(join(process.cwd(), 'supabase'), /\.sql$/),
  ...walk(join(process.cwd(), 'scripts'), /\.(js|mjs)$/),
];
const secretHits = [];
for (const file of codeFiles) {
  const txt = readFileSync(file, 'utf8');
  if (/postgres(?:ql)?:\/\/[^\s"'`]+/i.test(txt)) secretHits.push(`${file}:postgres_uri`);
  if (/BEGIN [A-Z ]*PRIVATE KEY/.test(txt)) secretHits.push(`${file}:private_key`);
  const jwts = txt.match(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g) || [];
  if (jwts.length > 0) secretHits.push(`${file}:jwt`);
}
check(
  'A7',
  'Brak sekretow, JWT i hasel polaczeniowych DB w kodzie, skryptach i SQL',
  secretHits.length === 0,
  `znaleziono=${secretHits.length}`
);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
