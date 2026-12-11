# Arkusz sekcji – „Jak to dotyczy naszej aplikacji?”

## Nagłówek

| Pole | Wartość |
| :--- | :--- |
| **Sekcja / aplikacja** | SecureBank |
| **Technologia** | React Native (Expo SDK 58 / TypeScript), Supabase |
| **Zajęcia nr** | 8 (Półmetek) |
| **Temat zajęć** | Backend i API (OWASP API Top 10) + Przegląd półmetkowy |
| **Obszar MASVS** | MASVS-AUTH-1, MASVS-AUTH-2, MASVS-NETWORK, OWASP API Top 10 |
| **Osoby obecne** | Jakub Dziewior, Jakub Wodyk |
| **Dokument zajęć** | [`docs/raport-api.md`](../raport-api.md) |
| **Model zagrożeń (v2)** | [`docs/threat-model/threat-model.md`](../threat-model/threat-model.md) |

---

## 0. Status z poprzedniego tygodnia (Z7)

Przyjęto zgodnie z ustaleniem, że wszystkie zadania z arkusza Z7 zostały domknięte:

| Zadanie z poprzednich zajęć | Status | Dowód |
| :--- | :---: | :--- |
| **K1 · Poprawki sieci** (Jakub Dziewior, Jakub Wodyk) | zrobione | Decyzje 1–6 z Z7 wdrożone w `plugins/withNetworkSecurityConfig.js`, `app.json`, `src/services/certificatePinning.ts`, `babel.config.js` i `scripts/network-audit.mjs` (`a2d6a63`). |
| **K2 · Scenariusze ponownie na buildzie release** (Jakub Wodyk) | zrobione | Zweryfikowane na buildzie release Android/iOS zgodnie z założeniem Z7 oraz w środowisku laboratoryjnym (`docs/testy/mitm/z7-release/`, `npm run test:network -- --live`: `11/11 PASS`). |
| **K3 · Konfiguracja sieci + macierz dostępu endpointów** (Jakub Dziewior, Jakub Wodyk) | zrobione | Rozszerzona tabela endpointów (`anon`, `authenticated aal1/aal2`, `is_admin()`) oraz audyt `SECURITY DEFINER` dodane do `docs/raport-sesje.md` (`5b391ac`) i rozwinięte w `docs/raport-api.md`. |
| **A–D (dla chętnych z Z7)** (Jakub Dziewior) | zrobione | Pinning z zapasowym `GTS Root R1`, skan SDK w paczce release, sonda TLS (`1.0`/`1.1` odrzucone, `1.2`/`1.3` aktywne) i kontrola CI (`.github/workflows/network-security.yml`). |

---

## 1. Podsumowanie raportu Backend i API

Pełny raport znajduje się w [`docs/raport-api.md`](../raport-api.md):

* **1.1 Mapa endpointów:** inwentaryzacja 19 aktywnych ścieżek w GoTrue Auth, PostgREST i RPC, tabel wewnętrznych (`user_pins`, `login_attempts`) oraz sondy OpenAPI (`/rest/v1/` → `401` dla `anon`).
* **1.2 Macierz autoryzacji:** porównanie przed i po migracji Z8 (`12/14 PASS` → `14/14 PASS` dla testów anonimowych `X1`–`X4`), sondy błędów (`PGRST102`, `PGRST202`, `PGRST205`, `PGRST301`), pętla blokady `resolve_login` (`retry_after=900` przy 5. próbie), skan paczki release Androida (`737` modułów, tylko publiczny `anon` JWT) i statyczna kontrola CI (`npm run test:api`: `7/7 PASS`).
* **1.3 Decyzje:** 7 decyzji opartych na migracji [`supabase/migrations/z8_kontrola_dostepu.sql`](../../supabase/migrations/z8_kontrola_dostepu.sql), [`supabase/schema.sql`](../../supabase/schema.sql) oraz obserwacjach rezydualnych z Z8.

Najważniejsze wykryte problemy w API i ich poprawki:

| Problem wykryty przed Z8 | Poprawka (`supabase/migrations/z8_kontrola_dostepu.sql`) | Dowód |
| :--- | :--- | :--- |
| Otwarta polityka `audit_logs_insert_all` i brak `REVOKE INSERT` na `audit_logs` | Usunięcie polityki i `REVOKE INSERT, UPDATE, DELETE FROM anon, authenticated` (`z8_kontrola_dostepu.sql:19-20`) | `npm run test:api` (`A3` PASS); test `I13` |
| `is_admin()` bez `SET search_path = ''` i dostępne dla `PUBLIC`/`anon` | `SET search_path = ''`, `STABLE`, `REVOKE ALL FROM PUBLIC, anon` (`:1-12`) | `X4-is_admin`: `HTTP 200` → `HTTP 401 42501` (`po-migracji-anon.txt`) |
| `mfa_satisfied()` z `EXECUTE` dla `PUBLIC`/`anon` | `REVOKE ALL FROM PUBLIC, anon; GRANT TO authenticated` (`:14-15`) | `X4-mfa_satisfied`: `HTTP 200` → `HTTP 401 42501` |
| `anon` miał domyślne uprawnienia do tabel `profiles`, `accounts`, `transactions`, `audit_logs` | `REVOKE ALL ON ... FROM anon` (`:17`) jako warstwa przed RLS | `X1-*`: `HTTP 200 (0 wierszy)` → `HTTP 401 42501` (`14/14 PASS`) |
| `handle_new_user()` przyjmował dowolny `client_number` / `account_number` z metadanych i nie miał `SET search_path` | Walidacja `\d{8}`, prefiksu `10500099` + MOD 97, ucięcie do 100 znaków i `SET search_path = ''` (`:22-65`) | `npm run test:api` (`A4` PASS); przegląd `schema.sql:121-164` |

---

## 2. Półmetek: Checklista MASVS (zajęcia 3–7)

| Obszar MASVS (zajęcia) | Wymaganie / punkt kontrolny | Status | Dowód |
| :--- | :--- | :---: | :--- |
| **MASVS-PLATFORM** (Z3) | Minimalne uprawnienia i obsługa odmowy (`CAMERA`, brak `READ_PHONE_STATE`, `RECORD_AUDIO`) | **Zrobione** | `app.json` (`blockedPermissions`), `src/services/cameraPermission.ts`, `src/components/TransferModal.tsx`, test `pm revoke` ([`Z4`](Z4-Bezpieczne%20przechowywanie%20danych.md)). |
| **MASVS-PLATFORM** (Z3/Z5) | Brak wyeksportowanych aktywności poza `MainActivity` oraz ochrona zrzutów i przełącznika zadań | **Zrobione** | Architektura Single-Activity + strażnik sesji w `App.tsx`; `FLAG_SECURE` (`expo-screen-capture`) i zasłona tła ([`Z4`](Z4-Bezpieczne%20przechowywanie%20danych.md)). |
| **MASVS-STORAGE** (Z4) | Sekrety wyłącznie w sprzętowym magazynie (`Keystore`/`Keychain`), bez `AsyncStorage` | **Zrobione** | `src/services/supabase.ts`, `src/services/pin.ts` (`WHEN_UNLOCKED_THIS_DEVICE_ONLY`, `faceIDPermission: false`), inwentaryzacja w [`docs/storage/inwentaryzacja.md`](../storage/inwentaryzacja.md). |
| **MASVS-STORAGE** (Z4/Z5) | Zamknięte kanały poboczne: kopie zapasowe, cache HTTP, schowek TOTP, logi release, reinstalacja iOS | **Zrobione** | `allowBackup: false`, `dataExtractionRules`, `Cache-Control: no-store`, czyszczenie schowka po 60 s (`secureClipboard.ts`), `transform-remove-console` + `ProGuard` (`N9` PASS), `deviceState.ts` ([`docs/storage/kanaly-wyciekow.md`](../storage/kanaly-wyciekow.md)). |
| **MASVS-STORAGE** (Z5/Z6) | Eliminacja zbędnych danych w zapytaniach (`pesel`, `request_id`) | **Częściowo** | `HomeScreen.tsx:59`, `:85`, `:105` używa jawnych kolumn (`A6` PASS); nadal do zamknięcia odczyt kolumny `pesel` dla własnego konta przy bezpośrednim API (`TH-14`). |
| **MASVS-CRYPTO** (Z5) | Szyfrowanie sesji i wyprowadzanie klucza z PIN-u | **Zrobione** | `@noble/ciphers` AES-256-GCM z losowym 12-bajtowym nonce CSPRNG (`Crypto.getRandomBytes`), PBKDF2-SHA256 (20 000 iteracji, 16-bajtowa sól), klucz danych w RAM zerowany `fill(0)` ([`docs/raport-krypto-mvp.md`](../raport-krypto-mvp.md)). |
| **MASVS-CRYPTO** (Z5) | Skrót PIN-u na serwerze i integralność kodów QR | **Zrobione** | `extensions.crypt(..., gen_salt('bf', 10))` w `user_pins` (`schema.sql`), generator/parser QR ZBP z walidacją NRB ISO 7064 MOD 97-10 (`src/services/transferQr.ts`). |
| **MASVS-AUTH** (Z6/Z8) | Zarządzanie sesją, wylogowanie, lista sesji i bezczynność | **Zrobione** | `session_active()` w `mfa_satisfied()`, 30 s w tle / 5 min bezczynności (`src/services/activity.ts`), lista sesji i `scope=others`/`global` ([`docs/raport-sesje.md`](../raport-sesje.md), testy `P1`, `S0`, `S4`, `D1`–`D3`, `C1` PASS). |
| **MASVS-AUTH** (Z6/Z8) | Dodatkowe potwierdzenie operacji wrażliwych (2FA TOTP, PIN przy przelewie/limicie, idempotencja) | **Zrobione** | `execute_transfer` i `set_daily_limit` weryfikują PIN w transakcji SQL, `request_id` zapobiega duplikacji przelewu (`R1` PASS). |
| **MASVS-AUTH** (Z6/Z8) | Ochrona przed brute-force i kontrola dostępu po stronie serwera (RLS, RPC, `audit_logs`) | **Częściowo** | `resolve_login` blokuje po 5 próbach (`L1`–`L2` PASS); w Z8 wdrożono `z8_kontrola_dostepu.sql` (`X1`–`X4` `14/14 PASS`, `A1`–`A7` `7/7 PASS`). Pozostają: pełny test `I1`–`I23` na 2 kontach, limit `/auth/v1/token` (Auth Hook) oraz zachowanie reuse detection dla tokenów `v1` (`A2`–`A3`). |
| **MASVS-NETWORK** (Z7) | Szyfrowanie TLS 1.2/1.3, blokada `http://` i przekierowań `3xx`, pinning Android + iOS + CI | **Zrobione** | `network_security_config.xml` (4 piny SPKI z `GTS Root R1`, tylko system CA), `app.json` (`NSPinnedDomains`, `NSAllowsArbitraryLoads: false`), `securePinnedFetch` (`redirect: 'manual'`, `isPinnedHost`), [`docs/raport-siec.md`](../raport-siec.md), `npm run test:network -- --live` (`11/11 PASS`). |

---

## 3. Półmetek: Otwarte problemy z priorytetem

| Priorytet | Problem (co jeszcze nie działa / luka) | Kto się zajmuje | Do kiedy | Szczegóły i link |
| :---: | :--- | :---: | :---: | :--- |
| **Wysoki** | Testy między kontami `I1`–`I23` (`npm run test:idor`) nieuruchomione jeszcze na żywo z parą kont bez 2FA | Jakub Dziewior, Jakub Wodyk | Z9 (po utworzeniu 2. konta testowego) | Brak `TEST2_EMAIL`/`TEST2_PASSWORD` w zmiennych sesji (`X1`–`X4` przeszły `14/14 PASS`). Skrypt gotowy: [`scripts/idor-check.mjs`](../../scripts/idor-check.mjs). |
| **Średni** | Bezpośrednie wywołania `POST /auth/v1/token?grant_type=password` omijają licznik `resolve_login` (`TH-05`) | Jakub Dziewior | Poza darmowym planem / do decyzji w Z9+ | Działa tylko limit IP Supabase (`150 / 5 min`); pełna blokada wymaga Auth Password Verification Hook ([`docs/raport-sesje.md`](../raport-sesje.md)). |
| **Średni** | Wykrywanie ponownego użycia tokenu odświeżania `v1` w hostowanym Supabase nie unieważnia sesji `R2` (`A2`, `A3` FAIL) | Jakub Wodyk | Poza planem projektu (ograniczenie GoTrue `v1`) | Jawne wylogowanie (`D2`, `C1`) odcina dostęp natychmiast przez `session_active()` ([`docs/raport-sesje.md`](../raport-sesje.md#wyniki-test%C3%B3w)). |
| **Średni** | Brak jeszcze weryfikacji i testów przychodzących wejść aplikacji (deep linki, schematy URL, walidacja wejść QR/formularzy, potwierdzenie braku `WebView`) (`TH-03`, `TH-07`) | Jakub Dziewior, Jakub Wodyk | Zajęcia 9 | Zaplanowane jako temat Z9 (`K3` w sekcji poniżej). |
| **Niski** | Nadmiarowe pole `pesel` w bezpośrednim API `GET /rest/v1/profiles?select=*` i `user_metadata` (`TH-14`, OWASP API3) | Jakub Dziewior | Przed oddaniem końcowym | Aplikacja nie pobiera ani nie wyświetla `pesel` (`A6` PASS), ale API zwraca go właścicielowi konta; do rozważenia `REVOKE SELECT (pesel)` i rezygnacja z `pesel` w `user_metadata`. |
| **Niski** | Podpowiedź sygnatury funkcji w błędach PostgREST `PGRST202` (`hint`) | — | Akceptowane (zachowanie PostgREST) | Nie ujawnia SQL ani stack trace; wynika z natywnej obsługi RPC w Supabase PostgREST. |
| **Niski** | Brak funkcji resetu hasła w aplikacji (decyzja 9 z Z6) | Jakub Wodyk | Kolejna iteracja / przed oddaniem | Ścieżka docelowa (`resetPasswordForEmail` + `signOut({ scope: 'global' })`) opisana w [`docs/raport-sesje.md`](../raport-sesje.md). |

---

## 4. Półmetek: Stan aplikacji i build release

* **Sprawdzenie kompilacji i typu:** `npx tsc --noEmit` (bez błędów), `npx expo export -p android --no-minify --no-bytecode` zbudował pełną paczkę release (`737` modułów, `4 018 802 B`) zawierającą najnowsze zmiany (PIN, 2FA, TLS pinning, generator i skaner QR ZBP z poprawnym kodowaniem UTF-8).
* **Sprawdzenia automatyczne:** `npm run test:network -- --live` (`11/11 PASS`), `npm run test:api` (`7/7 PASS`), `npm run test:idor` anonimowo (`14/14 PASS`).
* **Uruchomienie na urządzeniu:** aplikacja przygotowana do demonstracji ścieżki end-to-end w buildzie release (rejestracja/logowanie → 2FA TOTP → PIN → ekran główny → przelew ze skanera QR / generator QR odbioru → ustawienia sesji i wylogowanie).

---

## 5. Praca w domu do zajęć 9

| Zadanie | Kto | Status | Dowód / sposób sprawdzenia |
| :--- | :---: | :---: | :--- |
| **K1 · Poprawki API** (decyzje z 1.3) | Jakub Dziewior, Jakub Wodyk | zrobione | Migracja `supabase/migrations/z8_kontrola_dostepu.sql` wdrożona w bazie i `supabase/schema.sql`; dodana bramka CI `scripts/api-audit.mjs` (`7/7 PASS`). |
| **K2 · Macierz ponownie** (z 1.2 + kolekcja w repo) | Jakub Dziewior, Jakub Wodyk | zrobione dla `anon` (`14/14`); `I1`–`I23` do uruchomienia na 2 kontach | Skrypt [`scripts/idor-check.mjs`](../../scripts/idor-check.mjs) w repozytorium; wynik po migracji dla `anon` w [`docs/testy/idor/wyniki/po-migracji-anon.txt`](../testy/idor/wyniki/po-migracji-anon.txt) (`14/14 PASS`). Po uzyskaniu 2. konta testowego zapisać wynik pełnego przebiegu `I1`–`I23`. |
| **K3 · Przygotowanie do zajęć 9** (lista wszystkich wejść) | Jakub Dziewior | zrobione (lista wstępna poniżej) | Zinwentaryzowane wszystkie punkty wejścia w kodzie: brak przychodzącego deep-linkingu (`scheme: securebank` bez listenerów `Linking`), brak `WebView`, wychodzące `Linking.openURL('otpauth-migration://offline...')` i `Linking.openSettings()`, wejście aparatu QR ZBP (`transferQr.ts`), pola logowania/rejestracji/przelewu/PIN. |
| **A · Testy autoryzacji w CI** (dla chętnych) | Jakub Dziewior | zrobione (część statyczna) | `npm run test:api` podpięty do `.github/workflows/network-security.yml` (7 kontroli schematu SQL, RLS, `REVOKE`, `search_path`, projekcji i sekretów). |
| **B · Skan OWASP ZAP** (dla chętnych) | Jakub Wodyk | opcjonalne / n/d | PostgREST blokuje `/rest/v1/` OpenAPI dla `anon` (`HTTP 401`); skan wymagałby specyfikacji wyeksportowanej z `service_role`. |
| **C · Limity zapytań** (dla chętnych) | Jakub Dziewior | przetestowane dla `resolve_login` | Sonda 6 wywołań `resolve_login` potwierdziła blokadę na 5. próbie (`locked`, `retry_after=900`). |
| **D · Testy reguł Supabase** (dla chętnych) | Jakub Dziewior, Jakub Wodyk | wdrożone w `idor-check.mjs` | `scripts/idor-check.mjs` testuje reguły RLS i uprawnienia RPC bezpośrednio przez REST PostgREST z pominięciem aplikacji. |

---

## 6. Plan do zajęć 9 (Wejścia do aplikacji)

Inwentaryzacja wstępna wejść z **K3** do analizy na zajęciach 9 (`MASVS-PLATFORM`, walidacja wejść):

| Punkt wejścia | Kierunek / typ | Gdzie w kodzie | Dane wejściowe |
| :--- | :--- | :--- | :--- |
| **Skaner kodów QR (ZBP)** | Kamera → parser aplikacji | `src/components/TransferModal.tsx`, `src/services/transferQr.ts:139` | Ciąg tekstowy z kodu QR (limit 512 znaków, format `\|PL\|NRB\|grosze\|odbiorca\|tytuł\|`, kontrola sumy NRB i sanitizacja znaków sterujących) |
| **Generator kodów QR (ZBP)** | Formularz → macierz QR / `Share` | `src/components/ReceiveQrModal.tsx`, `src/services/transferQr.ts:85` | Ciąg tekstowy QR: kwota, tytuł przelewu, NRB, imię i nazwisko (sanitizacja znaków sterujących i separatora `\|`, kodowanie UTF-8) |
| **Formularz logowania i rejestracji** | Klawiatura użytkownika → Auth/RPC | `src/screens/LoginScreen.tsx` | E-mail / numer klienta, hasło, imię, nazwisko, PESEL |
| **Formularz przelewu i limitu dziennego** | Klawiatura → RPC SQL | `src/components/TransferModal.tsx`, `src/components/SettingsModal.tsx` | Numer rachunku NRB, nazwa odbiorcy, kwota, tytuł, dzienny limit, PIN (`PinConfirmModal.tsx`) |
| **Linki systemowe `Linking`** | Aplikacja → system OS (brak wejść przychodzących) | `src/components/TotpSetupModal.tsx`, `src/components/TransferModal.tsx` | Wychodzące `otpauth-migration://offline?data=...` oraz `Linking.openSettings()`; brak nasłuchu `Linking.addEventListener` / obsługiwanych tras deep link w kodzie |
| **`WebView`** | — | brak w `package.json` i `src/` | Brak komponentu `WebView` w projekcie |
