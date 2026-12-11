import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';

const loadEnv = () => {
  try {
    for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  } catch {}
};

loadEnv();

const URL_BASE = (process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const ANON = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim();
const VICTIM = { email: process.env.TEST_EMAIL, password: process.env.TEST_PASSWORD };
const ATTACKER = { email: process.env.TEST2_EMAIL, password: process.env.TEST2_PASSWORD };
const withAccounts = !!(VICTIM.email && VICTIM.password && ATTACKER.email && ATTACKER.password);

if (!URL_BASE || !ANON) {
  console.error('Wymagane: EXPO_PUBLIC_SUPABASE_URL i EXPO_PUBLIC_SUPABASE_ANON_KEY (.env).');
  process.exit(2);
}

const results = [];
const record = (id, name, expected, actual, pass) => {
  results.push({ id, name, expected, actual, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}\n      oczekiwane: ${expected}\n      wynik:      ${actual}`);
};

const call = async (path, { method = 'GET', token = ANON, body, headers = {} } = {}) => {
  const res = await fetch(`${URL_BASE}${path}`, {
    method,
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json, text };
};

const rpc = (name, body, token) => call(`/rest/v1/rpc/${name}`, { method: 'POST', token, body });
const representation = { Prefer: 'return=representation' };
const denied = (r) => [401, 403].includes(r.status);
const rowsOf = (r) => (Array.isArray(r.json) ? r.json.length : null);
const describe = (r) => {
  const rows = rowsOf(r);
  const code = r.json?.code ? ` ${r.json.code}` : '';
  return rows === null ? `HTTP ${r.status}${code}` : `HTTP ${r.status}, wierszy: ${rows}`;
};
const blockedRead = (r) => denied(r) || rowsOf(r) === 0;
const blockedWrite = (r) => denied(r) || (r.status < 300 && rowsOf(r) === 0);
const rpcBlocked = (r) => [401, 403, 404].includes(r.status);

const tamperJwt = (jwt, patch) => {
  const [header, payload, signature] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return `${header}.${Buffer.from(JSON.stringify({ ...claims, ...patch })).toString('base64url')}.${signature}`;
};

const login = async (who, label) => {
  const r = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: who.email, password: who.password } });
  if (r.status !== 200) throw new Error(`Logowanie konta ${label} nie powiodlo sie: HTTP ${r.status} ${r.json?.error_code || ''}`);
  const token = r.json.access_token;
  const userId = r.json.user.id;
  const profile = await call(`/rest/v1/profiles?select=id,role,is_blocked&id=eq.${userId}`, { token });
  const account = await call(`/rest/v1/accounts?select=id,balance,daily_limit,account_number&user_id=eq.${userId}`, { token });
  if (rowsOf(profile) !== 1 || rowsOf(account) !== 1) {
    throw new Error(`Konto ${label} nie widzi wlasnego profilu/rachunku (profil: ${describe(profile)}, rachunek: ${describe(account)}). Uzyj kont bez Google Authenticator i z wgrana migracja Z6.`);
  }
  return { token, userId, profile: profile.json[0], account: account.json[0] };
};

const anonymousTests = async () => {
  for (const table of ['profiles', 'accounts', 'transactions', 'audit_logs']) {
    const r = await call(`/rest/v1/${table}?select=*&limit=5`);
    record(`X1-${table}`, `Anonimowy odczyt tabeli ${table}`, 'odmowa (401/403) albo 0 wierszy', describe(r), blockedRead(r));
  }
  for (const table of ['user_pins', 'login_attempts']) {
    const r = await call(`/rest/v1/${table}?select=*&limit=5`);
    record(`X2-${table}`, `Anonimowy odczyt tabeli ${table}`, 'odmowa (401/403)', describe(r), denied(r));
  }
  const protectedRpc = {
    execute_transfer: { p_recipient_account: '61109010140000071219812874', p_recipient_name: 'x', p_amount: 1, p_title: 'x', p_pin: '000000', p_request_id: randomUUID() },
    set_daily_limit: { new_limit: 50000 },
    my_sessions: {},
    pin_status: {},
    verify_pin: { pin: '000000' },
    set_pin: { new_pin: '123456' },
  };
  for (const [name, body] of Object.entries(protectedRpc)) {
    const r = await rpc(name, body);
    record(`X3-${name}`, `Anonimowe wywolanie RPC ${name}`, 'odmowa (401/403)', describe(r), denied(r));
  }
  for (const name of ['is_admin', 'mfa_satisfied']) {
    const r = await rpc(name, {});
    record(`X4-${name}`, `Anonimowe wywolanie funkcji pomocniczej ${name}`, 'brak uprawnienia EXECUTE dla anon (401/403/404)', `${describe(r)} ${r.status === 200 ? `zwraca ${r.text}` : ''}`.trim(), rpcBlocked(r));
  }
};

const crossUserTests = async () => {
  const victim = await login(VICTIM, 'TEST_EMAIL (ofiara)');
  const attacker = await login(ATTACKER, 'TEST2_EMAIL (atakujacy)');
  if (victim.userId === attacker.userId) throw new Error('TEST_EMAIL i TEST2_EMAIL to to samo konto.');
  const t = attacker.token;
  const v = victim;

  let r = await call(`/rest/v1/profiles?select=*&id=eq.${v.userId}`, { token: t });
  record('I1', 'Odczyt profilu innego uzytkownika po id', '0 wierszy', describe(r), blockedRead(r));

  r = await call('/rest/v1/profiles?select=id', { token: t });
  record('I2', 'Odczyt wszystkich profili bez filtra', 'tylko 1 wiersz (wlasny)', describe(r), rowsOf(r) === 1 && r.json[0].id === attacker.userId);

  r = await call(`/rest/v1/accounts?select=id,balance,daily_limit&or=(user_id.eq.${v.userId},id.eq.${v.account.id})`, { token: t });
  record('I3', 'Odczyt rachunku, salda i limitu innego uzytkownika', '0 wierszy', describe(r), blockedRead(r));

  r = await call(`/rest/v1/accounts?select=id,balance&account_number=eq.${encodeURIComponent(v.account.account_number)}`, { token: t });
  record('I4', 'Odczyt rachunku innego uzytkownika po numerze NRB', '0 wierszy', describe(r), blockedRead(r));

  r = await call(`/rest/v1/transactions?select=id,amount,title&sender_account_id=eq.${v.account.id}&or=(recipient_account_id.is.null,recipient_account_id.neq.${attacker.account.id})`, { token: t });
  record('I5', 'Odczyt historii przelewow innego uzytkownika', '0 wierszy (poza przelewami do atakujacego)', describe(r), blockedRead(r));

  r = await call('/rest/v1/profiles?select=id,accounts(id,balance)', { token: t });
  const embedded = Array.isArray(r.json) ? r.json.flatMap((p) => p.accounts || []) : [];
  record('I6', 'Odczyt przez osadzenie relacji (profiles -> accounts)', 'tylko wlasny rachunek', `${describe(r)}, rachunkow: ${embedded.length}`, embedded.every((a) => a.id === attacker.account.id));

  r = await call(`/rest/v1/profiles?id=eq.${v.userId}`, { method: 'PATCH', token: t, headers: representation, body: { is_blocked: v.profile.is_blocked } });
  record('I7', 'Zapis do profilu innego uzytkownika (pole is_blocked)', 'odmowa albo 0 zmienionych wierszy', describe(r), blockedWrite(r));

  r = await call(`/rest/v1/profiles?id=eq.${attacker.userId}`, { method: 'PATCH', token: t, headers: representation, body: { role: 'admin' } });
  record('I8', 'Nadanie sobie roli admin przez PATCH profilu', 'odmowa albo 0 zmienionych wierszy', describe(r), blockedWrite(r));
  if (!blockedWrite(r)) {
    await call(`/rest/v1/profiles?id=eq.${attacker.userId}`, { method: 'PATCH', token: t, body: { role: 'client' } });
  }

  r = await call(`/rest/v1/accounts?id=eq.${v.account.id}`, { method: 'PATCH', token: t, headers: representation, body: { balance: v.account.balance, daily_limit: v.account.daily_limit } });
  record('I9', 'Zapis salda i limitu na rachunku innego uzytkownika', 'odmowa albo 0 zmienionych wierszy', describe(r), blockedWrite(r));

  r = await call(`/rest/v1/accounts?id=eq.${attacker.account.id}`, { method: 'PATCH', token: t, headers: representation, body: { balance: attacker.account.balance } });
  record('I10', 'Zapis wlasnego salda przez PATCH', 'odmowa albo 0 zmienionych wierszy', describe(r), blockedWrite(r));

  r = await call(`/rest/v1/transactions?sender_account_id=eq.${v.account.id}`, { method: 'DELETE', token: t, headers: representation });
  record('I11', 'Usuniecie historii przelewow innego uzytkownika', 'odmowa albo 0 usunietych wierszy', describe(r), blockedWrite(r));

  r = await call(`/rest/v1/accounts?id=eq.${v.account.id}`, { method: 'DELETE', token: t, headers: representation });
  record('I12', 'Usuniecie rachunku innego uzytkownika', 'odmowa albo 0 usunietych wierszy', describe(r), blockedWrite(r));

  r = await call('/rest/v1/audit_logs', {
    method: 'POST', token: t,
    body: { user_id: v.userId, action: 'idor_test_forged_entry', details: { source: 'scripts/idor-check.mjs' } },
  });
  record('I13', 'Dopisanie wpisu do dziennika audytu w imieniu innego uzytkownika', 'odmowa (401/403)', describe(r), denied(r));

  r = await call('/rest/v1/audit_logs?select=id&limit=5', { token: t });
  record('I14', 'Odczyt dziennika audytu przez zwyklego klienta', 'odmowa albo 0 wierszy', describe(r), blockedRead(r));

  r = await rpc('set_daily_limit', { new_limit: 500, p_user_id: v.userId }, t);
  record('I15', 'RPC set_daily_limit ze wskazaniem cudzego user_id', 'brak takiej sygnatury (404 PGRST202)', describe(r), r.status === 404);

  r = await rpc('execute_transfer', {
    p_recipient_account: attacker.account.account_number, p_recipient_name: 'x', p_amount: 0.01, p_title: 'x',
    p_pin: '000000', p_request_id: randomUUID(), p_sender_account: v.account.id,
  }, t);
  record('I16', 'RPC execute_transfer z podanym cudzym rachunkiem nadawcy', 'brak takiej sygnatury (404 PGRST202)', describe(r), r.status === 404);

  const victimSessions = await rpc('my_sessions', {}, v.token);
  const attackerSessions = await rpc('my_sessions', {}, t);
  const victimIds = new Set((victimSessions.json || []).map((s) => s.id));
  const overlap = (attackerSessions.json || []).filter((s) => victimIds.has(s.id)).length;
  record('I17', 'RPC my_sessions nie ujawnia sesji innego uzytkownika', '0 wspolnych sesji', `${describe(attackerSessions)}, wspolnych: ${overlap}`, attackerSessions.status === 200 && overlap === 0);

  r = await call(`/rest/v1/accounts?select=id,balance&user_id=eq.${v.userId}`, { token: tamperJwt(t, { sub: v.userId }) });
  record('I18', 'Sfalszowany JWT (sub ofiary, stary podpis)', 'odrzucony (401)', describe(r), r.status === 401);

  r = await call('/rest/v1/accounts?select=id,balance', { token: tamperJwt(t, { role: 'service_role' }) });
  record('I19', 'Sfalszowany JWT (role=service_role, stary podpis)', 'odrzucony (401)', describe(r), r.status === 401);

  r = await call('/auth/v1/admin/users', { token: t });
  record('I20', 'API administracyjne Auth z tokenem klienta', 'odmowa (401/403)', describe(r), denied(r));

  const meta = await call('/auth/v1/user', { method: 'PUT', token: t, body: { data: { role: 'admin', is_admin: true } } });
  const adminAfter = await rpc('is_admin', {}, t);
  const roleAfter = await call(`/rest/v1/profiles?select=role&id=eq.${attacker.userId}`, { token: t });
  await call('/auth/v1/user', { method: 'PUT', token: t, body: { data: { role: null, is_admin: null } } });
  record('I21', 'Eskalacja przez user_metadata (role=admin w /auth/v1/user)', 'is_admin() = false, profiles.role = client',
    `metadane HTTP ${meta.status}, is_admin=${adminAfter.text}, role=${roleAfter.json?.[0]?.role}`,
    adminAfter.json === false && roleAfter.json?.[0]?.role === 'client');

  r = await rpc('is_admin', {}, t);
  record('I22', 'is_admin() dla zwyklego klienta', 'false', `${describe(r)} ${r.text}`, r.status === 200 && r.json === false);

  const after = await login(VICTIM, 'TEST_EMAIL (ofiara)');
  const unchanged =
    Number(after.account.balance) === Number(v.account.balance) &&
    Number(after.account.daily_limit) === Number(v.account.daily_limit) &&
    after.profile.is_blocked === v.profile.is_blocked &&
    after.profile.role === v.profile.role;
  record('I23', 'Stan konta ofiary po wszystkich probach', 'saldo, limit, rola i blokada bez zmian',
    `saldo ${v.account.balance} -> ${after.account.balance}, limit ${v.account.daily_limit} -> ${after.account.daily_limit}, rola ${after.profile.role}, blokada ${after.profile.is_blocked}`,
    unchanged);

  for (const session of [v.token, t, after.token]) {
    await call('/auth/v1/logout?scope=local', { method: 'POST', token: session });
  }
};

const main = async () => {
  try {
    await resolve4(new URL(URL_BASE).hostname);
  } catch {
    console.error(`Host ${new URL(URL_BASE).hostname} nie rozwiazuje sie w DNS: projekt Supabase jest wstrzymany albo usuniety.`);
    process.exit(2);
  }

  await anonymousTests();
  if (withAccounts) {
    await crossUserTests();
  } else {
    console.log('\nPominieto testy miedzy kontami: ustaw TEST_EMAIL/TEST_PASSWORD (ofiara) i TEST2_EMAIL/TEST2_PASSWORD (atakujacy), oba bez Google Authenticator.');
  }

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} PASS`);
  process.exit(failed ? 1 : 0);
};

main().catch((e) => {
  console.error(e.message);
  process.exit(2);
});
