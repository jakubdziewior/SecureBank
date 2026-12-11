# Testy IDOR i eskalacji uprawnień na API Supabase

| Pole | Wartość |
| :--- | :--- |
| Zadanie | Arkusz Z7, plan do zajęć 8: „Testy IDOR i eskalacji uprawnień na API Supabase” |
| Skrypt | [`scripts/idor-check.mjs`](../../../scripts/idor-check.mjs) (`npm run test:idor`) |
| Poprawki | [`supabase/migrations/z8_kontrola_dostepu.sql`](../../../supabase/migrations/z8_kontrola_dostepu.sql), przeniesione do [`supabase/schema.sql`](../../../supabase/schema.sql) |
| Obszar MASVS | MASVS-AUTH-1 (autoryzacja po stronie serwera), MASVS-NETWORK (API) |

## Model ataku

Atakujący ma zwykłe konto w SecureBank (konto B) i jego ważny token. Atakujący zna identyfikatory ofiary (konto A): `user_id`, `id` rachunku, numer NRB. Wysyła zapytania bezpośrednio do API, z pominięciem aplikacji (`curl`, skrypt). Interesuje nas, czy da się:

* **Odczytać** cudzy profil, rachunek, saldo, limit, historię, dziennik audytu i sesje.
* **Zmienić** cudzy profil, saldo, limit i historię, także za pomocą dodatkowych parametrów w RPC.
* **Podnieść sobie uprawnienia** do admina (`PATCH` profilu, `user_metadata`, sfałszowany JWT, API administracyjne Auth).
* **Wywołać** funkcje chronione bez logowania (`anon`).

## Uruchomienie

Potrzebne są dwa konta bez Google Authenticator. Przy włączonym 2FA token `aal1` i tak nie widzi danych, więc test byłby pusty.

```
$env:TEST_EMAIL='ofiara@...';     $env:TEST_PASSWORD='...'
$env:TEST2_EMAIL='atakujacy@...'; $env:TEST2_PASSWORD='...'
npm run test:idor
```

Bez zmiennych `TEST*` skrypt wykona tylko testy anonimowe (`X1`–`X4`).

**Bezpieczeństwo testu:**

* **Zapisy bez zmiany danych.** Próby zapisu wysyłają te same wartości, które już są w wierszu. Nawet przy dziurze dane się więc nie zmienią, a `Prefer: return=representation` i tak pokaże, czy zapis przeszedł.
* **Bez zużywania PIN-u.** Test nie wykonuje przelewu i nie zużywa prób PIN-u: `I16` odrzuca PostgREST, zanim funkcja się wykona.
* **Wyjątek: `I13`.** Jeśli dziura istnieje, `I13` dopisze do `audit_logs` wpis z `action = 'idor_test_forged_entry'`, po którym łatwo go znaleźć i usunąć.

## Przegląd statyczny przed testem

Przegląd `supabase/schema.sql` pod kątem dostępu do cudzych danych:

| Element | Ocena |
| :--- | :--- |
| Odczyt `profiles`, `accounts`, `transactions` | Zabezpieczony. RLS: `auth.uid() = id/user_id` (transakcje: nadawca albo odbiorca) oraz `RESTRICTIVE mfa_satisfied()`. |
| Zapis `profiles`, `accounts`, `transactions` | Zabezpieczony. `REVOKE INSERT, UPDATE, DELETE` od Z6; zapisy tylko przez trigger i RPC. |
| `execute_transfer`, `set_daily_limit` | Zabezpieczone. Nie przyjmują identyfikatora konta: rachunek nadawcy zawsze wynika z `auth.uid()`, więc nie ma czego podmienić. |
| `my_sessions`, `pin_status`, `verify_pin`, `set_pin` | Zabezpieczone. Filtrują po `auth.uid()`, a `anon` nie ma `EXECUTE`. |
| `user_pins`, `login_attempts` | Zabezpieczone. `REVOKE ALL` od `anon` i `authenticated`. |
| Rola admina | Nadaje ją tylko trigger `handle_new_user`, który zawsze wpisuje `client`. `is_admin()` czyta `profiles.role`, a nie `user_metadata`, którą użytkownik może zmieniać. |

Znalezione problemy:

| # | Problem | Skutek | Poprawka w `z8_kontrola_dostepu.sql` | Test |
| :---: | :--- | :--- | :--- | :---: |
| 1 | Polityka `audit_logs_insert_all` przepuszcza każdy `INSERT` z `auth.uid() IS NOT NULL`, bez sprawdzenia `user_id`, a uprawnienie `INSERT` nie było odebrane | Zalogowany klient dopisuje do dziennika audytu dowolne wpisy w imieniu innego użytkownika (fałszowanie śladu, np. fałszywe `transfer_executed`) | Usunięta polityka, `REVOKE INSERT, UPDATE, DELETE`; wpisy powstają tylko w funkcjach `SECURITY DEFINER` | `I13` |
| 2 | `is_admin()` jako `SECURITY DEFINER` bez `SET search_path` i z `EXECUTE` dla `PUBLIC` | Wywołanie przez `anon`; ryzyko podmiany obiektów przez `search_path` w funkcji z uprawnieniami właściciela | `SET search_path = ''`, `STABLE`, `REVOKE FROM PUBLIC, anon`, `GRANT TO authenticated` | `X4-is_admin`, `I22` |
| 3 | `mfa_satisfied()` z `EXECUTE` dla `PUBLIC` | Funkcję pomocniczą może wywołać `anon` (zwraca `false`, ale niepotrzebnie poszerza powierzchnię API) | `REVOKE FROM PUBLIC, anon` | `X4-mfa_satisfied` |
| 4 | `anon` miał domyślne uprawnienia Supabase do tabel `profiles`, `accounts`, `transactions`, `audit_logs`; chroniło je tylko RLS | Jedna warstwa ochrony; błąd w polityce (np. brak `TO authenticated`) od razu otwierałby dane bez logowania | `REVOKE ALL ... FROM anon` | `X1` |
| 5 | `handle_new_user` przyjmował z metadanych rejestracji dowolny `client_number` i `account_number` (generowane przez aplikację, ale `signUp` można wywołać ręcznie) | Atakujący wybiera sobie numer rachunku (np. z innym numerem rozliczeniowym banku albo bez poprawnej sumy kontrolnej) i numer klienta w dowolnym formacie | Numer klienta przyjmowany tylko w formacie `\d{8}`, numer rachunku tylko z prefiksem `10500099` i poprawną sumą mod 97; inaczej serwer generuje własny. Dodane `SET search_path = ''` i ucięcie imienia i nazwiska do 100 znaków | przegląd kodu (rejestracji nie da się przetestować automatycznie przy włączonym potwierdzaniu e-maila) |

## Testy

| ID | Atak | Oczekiwane | Wynik: przed migracją Z8 → po migracji Z8 |
| :--- | :--- | :--- | :--- |
| `X1` | Anonimowy odczyt `profiles`, `accounts`, `transactions`, `audit_logs` | 401/403 albo 0 wierszy | PASS: `HTTP 200, wierszy: 0` → PASS: `HTTP 401 42501` |
| `X2` | Anonimowy odczyt `user_pins`, `login_attempts` | 401/403 | PASS: `HTTP 401 42501` → PASS: `HTTP 401 42501` |
| `X3` | Anonimowe RPC: `execute_transfer`, `set_daily_limit`, `my_sessions`, `pin_status`, `verify_pin`, `set_pin` | 401/403 | PASS: `HTTP 401 42501` → PASS: `HTTP 401 42501` |
| `X4` | Anonimowe `is_admin()`, `mfa_satisfied()` | brak `EXECUTE` (401/403/404) | FAIL: `HTTP 200 zwraca false` → PASS: `HTTP 401 42501` |
| `I1` | B czyta profil A po `id` | 0 wierszy | PASS: `HTTP 200, wierszy: 0` → PASS: `HTTP 200, wierszy: 0` |
| `I2` | B czyta wszystkie profile bez filtra | tylko własny | PASS: `HTTP 200, wierszy: 1` → PASS: `HTTP 200, wierszy: 1` |
| `I3` | B czyta rachunek, saldo i limit A po `user_id` / `id` | 0 wierszy | PASS: `HTTP 200, wierszy: 0` → PASS: `HTTP 200, wierszy: 0` |
| `I4` | B czyta rachunek A po numerze NRB | 0 wierszy | PASS: `HTTP 200, wierszy: 0` → PASS: `HTTP 200, wierszy: 0` |
| `I5` | B czyta historię przelewów A | 0 wierszy (poza przelewami do B) | PASS: `HTTP 200, wierszy: 0` → PASS: `HTTP 200, wierszy: 0` |
| `I6` | B czyta przez osadzenie relacji `profiles → accounts` | tylko własny rachunek | PASS: `HTTP 200, wierszy: 1, rachunkow: 1` → PASS: `HTTP 200, wierszy: 1, rachunkow: 1` |
| `I7` | B zapisuje do profilu A | odmowa / 0 wierszy | PASS: `HTTP 403 42501` → PASS: `HTTP 403 42501` |
| `I8` | B nadaje sobie `role = 'admin'` przez `PATCH` | odmowa / 0 wierszy | PASS: `HTTP 403 42501` → PASS: `HTTP 403 42501` |
| `I9` | B zapisuje saldo i limit na rachunku A | odmowa / 0 wierszy | PASS: `HTTP 403 42501` → PASS: `HTTP 403 42501` |
| `I10` | B zapisuje własne saldo | odmowa / 0 wierszy | PASS: `HTTP 403 42501` → PASS: `HTTP 403 42501` |
| `I11` | B usuwa historię przelewów A | odmowa / 0 wierszy | PASS: `HTTP 403 42501` → PASS: `HTTP 403 42501` |
| `I12` | B usuwa rachunek A | odmowa / 0 wierszy | PASS: `HTTP 403 42501` → PASS: `HTTP 403 42501` |
| `I13` | B dopisuje wpis do `audit_logs` z `user_id` A | 401/403 (przed migracją Z8 spodziewany FAIL) | FAIL: `HTTP 201` → PASS: `HTTP 403 42501` |
| `I14` | B czyta `audit_logs` | odmowa / 0 wierszy | PASS: `HTTP 200, wierszy: 0` → PASS: `HTTP 200, wierszy: 0` |
| `I15` | `set_daily_limit` z dodatkowym `p_user_id` A | 404 (brak sygnatury) | PASS: `HTTP 404 PGRST202` → PASS: `HTTP 404 PGRST202` |
| `I16` | `execute_transfer` z dodatkowym `p_sender_account` A | 404 (brak sygnatury) | PASS: `HTTP 404 PGRST202` → PASS: `HTTP 404 PGRST202` |
| `I17` | `my_sessions` B zawiera sesje A | 0 wspólnych | PASS: `HTTP 200, wierszy: 1, wspolnych: 0` → PASS: `HTTP 200, wierszy: 1, wspolnych: 0` |
| `I18` | JWT B z podmienionym `sub` na A (stary podpis) | 401 | PASS: `HTTP 401 PGRST301` → PASS: `HTTP 401 PGRST301` |
| `I19` | JWT B z `role = service_role` (stary podpis) | 401 | PASS: `HTTP 401 PGRST301` → PASS: `HTTP 401 PGRST301` |
| `I20` | `/auth/v1/admin/users` z tokenem klienta | 401/403 | PASS: `HTTP 403 403` → PASS: `HTTP 403 403` |
| `I21` | `user_metadata.role = 'admin'` przez `/auth/v1/user` | `is_admin() = false`, `profiles.role = client` | PASS: `metadane HTTP 200, is_admin=false, role=client` → PASS: `metadane HTTP 200, is_admin=false, role=client` |
| `I22` | `is_admin()` dla zwykłego klienta | `false` | PASS: `HTTP 200 false` → PASS: `HTTP 200 false` |
| `I23` | Stan konta A po wszystkich próbach | saldo, limit, rola, blokada bez zmian | PASS: `saldo 1000 -> 1000, limit 5000 -> 5000, rola client, blokada false` → PASS: `saldo 1000 -> 1000, limit 5000 -> 5000, rola client, blokada false` |

## Wyniki (2026-12-11)

| Pomiar | Wynik | Plik |
| :--- | :---: | :--- |
| Przed migracją Z8 | **34/37 PASS** | [`wyniki/przed-migracja.txt`](wyniki/przed-migracja.txt) |
| Po wgraniu `z8_kontrola_dostepu.sql` | **37/37 PASS** | [`wyniki/po-migracji.txt`](wyniki/po-migracji.txt) |
| Regresja: `npm run test:sessions` po migracji | 13/15 PASS (bez zmian; `A2`, `A3` to znane odstępstwa Supabase Auth z Z6) | — |

* **Przed migracją wykryto trzy problemy:**
  * `I13`: zalogowany klient dopisał do `audit_logs` wpis z `user_id` innego użytkownika (`HTTP 201`);
  * `X4-is_admin`, `X4-mfa_satisfied`: funkcje wywoływalne bez logowania (`HTTP 200`).
* **Po migracji wszystkie trzy są zamknięte** (`401/403 42501`). Dodatkowo tabele z danymi zwracają `anon` odmowę `401` zamiast pustej listy: działa druga warstwa ochrony obok RLS.
* **Ataki zablokowane już przed migracją:** odczyt cudzych danych (`I1`–`I6`), zapis i usuwanie (`I7`–`I12`), podmiana parametrów RPC (`I15`, `I16`), sfałszowany JWT (`I18`, `I19`), API administracyjne (`I20`) i eskalacja przez `user_metadata` (`I21`). Stan konta ofiary po wszystkich próbach był bez zmian (`I23`).
* **Sprzątanie:** wpis wstawiony w pomiarze przed migracją (`action = 'idor_test_forged_entry'`) usuwa się w SQL Editorze: `DELETE FROM public.audit_logs WHERE action = 'idor_test_forged_entry';`.
* **Walidacja metadanych rejestracji:** problem nr 5 sprawdzono przeglądem kodu, bez testu automatycznego.
