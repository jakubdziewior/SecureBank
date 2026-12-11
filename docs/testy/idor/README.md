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

| ID | Atak | Oczekiwane | Wynik |
| :--- | :--- | :--- | :--- |
| `X1` | Anonimowy odczyt `profiles`, `accounts`, `transactions`, `audit_logs` | 401/403 albo 0 wierszy | **PASS** (`HTTP 401 42501` po Z8 dla wszystkich 4 tabel) |
| `X2` | Anonimowy odczyt `user_pins`, `login_attempts` | 401/403 | **PASS** (`HTTP 401 42501`) |
| `X3` | Anonimowe RPC: `execute_transfer`, `set_daily_limit`, `my_sessions`, `pin_status`, `verify_pin`, `set_pin` | 401/403 | **PASS** (`HTTP 401 42501` dla wszystkich 6 RPC) |
| `X4` | Anonimowe `is_admin()`, `mfa_satisfied()` | brak `EXECUTE` (401/403/404) | **PASS** (`HTTP 401 42501` po Z8; przed Z8 `FAIL`: `HTTP 200`) |
| `I1` | B czyta profil A po `id` | 0 wierszy | |
| `I2` | B czyta wszystkie profile bez filtra | tylko własny | |
| `I3` | B czyta rachunek, saldo i limit A po `user_id` / `id` | 0 wierszy | |
| `I4` | B czyta rachunek A po numerze NRB | 0 wierszy | |
| `I5` | B czyta historię przelewów A | 0 wierszy (poza przelewami do B) | |
| `I6` | B czyta przez osadzenie relacji `profiles → accounts` | tylko własny rachunek | |
| `I7` | B zapisuje do profilu A | odmowa / 0 wierszy | |
| `I8` | B nadaje sobie `role = 'admin'` przez `PATCH` | odmowa / 0 wierszy | |
| `I9` | B zapisuje saldo i limit na rachunku A | odmowa / 0 wierszy | |
| `I10` | B zapisuje własne saldo | odmowa / 0 wierszy | |
| `I11` | B usuwa historię przelewów A | odmowa / 0 wierszy | |
| `I12` | B usuwa rachunek A | odmowa / 0 wierszy | |
| `I13` | B dopisuje wpis do `audit_logs` z `user_id` A | 401/403 (przed migracją Z8 spodziewany FAIL) | |
| `I14` | B czyta `audit_logs` | odmowa / 0 wierszy | |
| `I15` | `set_daily_limit` z dodatkowym `p_user_id` A | 404 (brak sygnatury) | |
| `I16` | `execute_transfer` z dodatkowym `p_sender_account` A | 404 (brak sygnatury) | |
| `I17` | `my_sessions` B zawiera sesje A | 0 wspólnych | |
| `I18` | JWT B z podmienionym `sub` na A (stary podpis) | 401 | |
| `I19` | JWT B z `role = service_role` (stary podpis) | 401 | |
| `I20` | `/auth/v1/admin/users` z tokenem klienta | 401/403 | |
| `I21` | `user_metadata.role = 'admin'` przez `/auth/v1/user` | `is_admin() = false`, `profiles.role = client` | |
| `I22` | `is_admin()` dla zwykłego klienta | `false` | |
| `I23` | Stan konta A po wszystkich próbach | saldo, limit, rola, blokada bez zmian | |

## Stan na 2026-12-11

* **Testy anonimowe przed migracją Z8:** 12/14 PASS ([`wyniki/przed-migracja-anon.txt`](wyniki/przed-migracja-anon.txt)).
  * Tabele z danymi zwracały 0 wierszy (chroniło tylko RLS), `user_pins` i `login_attempts` zwracały `401 42501`, a chronione RPC `401 42501`.
  * FAIL zgodnie z przeglądem: `X4-is_admin` i `X4-mfa_satisfied` (`HTTP 200`, zwracały `false` dla `anon`).
* **Testy anonimowe po migracji Z8 (2026-12-11):** **14/14 PASS** ([`wyniki/po-migracji-anon.txt`](wyniki/po-migracji-anon.txt)). Zarówno tabele `public`, jak i funkcje `is_admin()` oraz `mfa_satisfied()` zwracają `HTTP 401 42501` dla roli `anon`.
* **Testy między kontami (`I1`–`I23`):** czekają na dwa konta testowe bez Google Authenticator (`TEST_EMAIL` i `TEST2_EMAIL`).
* **Migracja `z8_kontrola_dostepu.sql`:** wgrana w projekcie Supabase.
* **Następny krok:** uruchomić `npm run test:idor` z dwoma kontami testowymi, aby zapisać pełny wynik `I1`–`I23`.
