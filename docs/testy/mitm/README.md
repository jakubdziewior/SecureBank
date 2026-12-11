# Test MitM: przechwytywanie ruchu przez proxy

| Pole | Wartość |
| :--- | :--- |
| **Zadanie** | Plan do zajęć 7: test MitM z proxy na urządzeniu (K3 z Z5) |
| **Osoba** | Jakub Wodyk |
| **Obszar MASVS** | MASVS-NETWORK-1, MASVS-NETWORK-2 |
| **Narzędzie** | mitmproxy 11.0.2 (`mitmdump`) z dodatkiem `scripts/mitm/securebank_audit.py` |
| **Co chroni aplikację** | `android/app/src/main/res/xml/network_security_config.xml` (generowany przez `plugins/withNetworkSecurityConfig.js`): zaufanie wyłącznie do CA systemowych, brak CA użytkownika, `pin-set` SPKI SHA-256 dla `supabase.co` |

Test ma dwie części:

1. **Laboratoryjna** (wykonana 2026-11-27 na komputerze sekcji). Klient Node łączy się z Supabase przez mitmproxy w trzech konfiguracjach TLS, które odpowiadają zachowaniu aplikacji bez ochrony, z przypinaniem i z samymi CA systemowymi. Część potwierdza, że proxy i dodatek audytowy działają oraz że pin-set zgadza się z prawdziwym łańcuchem certyfikatów.
2. **Na urządzeniu** (do wykonania). Natywny build aplikacji na telefonie z Androidem, ruch przez mitmproxy, certyfikat proxy zainstalowany jako CA użytkownika.

---

## Część 1: test laboratoryjny (wykonany)

### Zgodność pin-set z certyfikatami Supabase

Pin-set w aplikacji zgadza się z łańcuchem, który serwer podaje dziś. Wszystkie trzy skróty SPKI (certyfikat serwera, pośredni WE1, główny GTS Root R4) są w `pin-set`. Pełne wyjście: [`lab/spki-pins-live.txt`](lab/spki-pins-live.txt).

![Zgodność pinów SPKI](lab/zrzut-04-piny-spki-zgodne.png)

### Przechwycenie w trzech konfiguracjach klienta

Polecenia:

```
mitmdump -p 8080 -s scripts/mitm/securebank_audit.py
node scripts/mitm/lab-client.mjs no-pinning
node scripts/mitm/lab-client.mjs pinned
node scripts/mitm/lab-client.mjs system-only
```

| Tryb klienta | Odpowiednik w aplikacji | Wynik | Co widziało proxy |
| :--- | :--- | :--- | :--- |
| `no-pinning`: ufa CA proxy, bez przypinania | Aplikacja bez Network Security Config albo przeglądarka z CA użytkownika | Połączenie udane, HTTP 200 | **Odszyfrowane zapytanie z JWT** w nagłówku `Authorization` (`secrets_visible: ["jwt"]`) |
| `pinned`: ufa CA proxy, ale wymaga pinu SPKI | `pin-set` w `network_security_config.xml` | **Klient zerwał połączenie**: obcy klucz `bQvShZ…` nie pasuje do pin-set | Tylko nieudany handshake (`tls_failed_client`), zero danych |
| `system-only`: ufa tylko CA systemowym | `<certificates src="system"/>` bez CA użytkownika | **Klient zerwał połączenie**: `UNABLE_TO_VERIFY_LEAF_SIGNATURE` | Tylko nieudany handshake (`tls_failed_client`), zero danych |

![Klient w trzech trybach](lab/zrzut-01-klient-trzy-tryby.png)

![Konsola mitmdump](lab/zrzut-02-mitmdump-konsola.png)

![Log audytu proxy](lab/zrzut-03-mitm-audit-jsonl.png)

Pliki źródłowe zrzutów:

* [`lab/lab-client-output.txt`](lab/lab-client-output.txt) (JWT zamaskowany);
* [`lab/mitmdump-console.txt`](lab/mitmdump-console.txt);
* [`lab/mitm-audit.jsonl`](lab/mitm-audit.jsonl) (log zawiera tylko rodzaj sekretu, nie jego wartość).

**Wniosek:** bez ochrony proxy z zaufanym certyfikatem widzi JWT. Każda z dwóch warstw konfiguracji aplikacji osobno wystarcza, żeby klient zerwał połączenie, zanim wyśle jakiekolwiek dane. Wynik dotyczy klienta laboratoryjnego, który odtwarza reguły z `network_security_config.xml`. Zachowanie samej aplikacji potwierdza część 2.

---

## Ustalenia przy przygotowaniu testu

| Ustalenie | Dowód | Znaczenie |
| :--- | :--- | :--- |
| **Przycisk „Test MitM” w ustawieniach niczego nie testuje.** `simulateMitmInterceptionTest` rzuca `SSLHandshakeException` z gotowym komunikatem, bez połączenia sieciowego. | `src/services/certificatePinning.ts:215` | Nie może być dowodem ochrony. Zalecenie: usunąć przycisk albo opisać go w aplikacji jako „symulacja komunikatu”. |
| **`securePinnedFetch` nie sprawdza certyfikatu.** Sprawdza tylko protokół `https:` i nazwę hosta; JavaScript w React Native nie ma dostępu do certyfikatu serwera. | `src/services/certificatePinning.ts:128` | Całe przypinanie realizuje Android przez `network_security_config.xml`. Komentarze w pliku sugerują więcej, niż kod robi. |
| **Ochrona nie działa w Expo Go ani na iOS.** Expo Go ma własny manifest i własną konfigurację sieci. Na iOS nie ma odpowiednika `pin-set` w obecnej konfiguracji. | `plugins/withNetworkSecurityConfig.js` modyfikuje tylko projekt Androida | Test i demonstracja wymagają natywnego buildu Androida. iOS: do decyzji na zajęciach 7 (np. biblioteka z przypinaniem w warstwie natywnej). |
| **Build debug nie połączy się z Metro.** `base-config cleartextTrafficPermitted="false"` obejmuje także serwer deweloperski po HTTP. | `android/app/src/main/res/xml/network_security_config.xml` | Test wykonujemy na buildzie `release`. |
| **Pin-set wygasa 2027-12-31.** Po tej dacie Android przestaje egzekwować piny, ale nadal odrzuca CA użytkownika. Certyfikat serwera Supabase wygasa 2027-01-22. Przy odnowieniu z nowym kluczem pin certyfikatu serwera przestanie pasować, a połączenie utrzymają piny WE1 i GTS Root R4. | [`lab/spki-pins-live.txt`](lab/spki-pins-live.txt) | Przed 2027-12-31 trzeba odświeżyć pin-set i datę. |

---

## Część 2: test na urządzeniu (instrukcja)

### Co jest potrzebne

* Telefon z Androidem 7 lub nowszym, z włączonym debugowaniem USB, w tej samej sieci Wi-Fi co komputer.
* Android Studio z Android SDK (do zbudowania aplikacji; razem z nim instaluje się `adb`).
* mitmproxy jest już zainstalowany w `%USERPROFILE%\.securebank-mitm`. Na innym komputerze:
  ```
  python -m venv %USERPROFILE%\.securebank-mitm
  %USERPROFILE%\.securebank-mitm\Scripts\python -m pip install mitmproxy pillow
  ```

**Uwaga o zrzutach ekranu aplikacji:** SecureBank ma włączone `FLAG_SECURE` na każdym ekranie (K2 z Z5), więc zrzut ekranu aplikacji przez `adb` lub systemowy skrót będzie **czarny**. To oczekiwane i samo w sobie potwierdza `FLAG_SECURE`. Komunikat błędu aplikacji dokumentujemy zdjęciem ekranu drugim telefonem. Zrzuty Chrome, ustawień i konsoli proxy wykonujemy normalnie.

Wszystkie zrzuty z tej części zapisujemy w `docs/testy/mitm/urzadzenie/` pod nazwami z tabeli poniżej. Zrzut ekranu telefonu:

```
powershell -File scripts\mitm\zrzut.ps1 -Name <nazwa>
```

### Kroki

1. **Build release na telefonie** (telefon podłączony kablem, `adb devices` pokazuje urządzenie):
   ```
   npx expo run:android --variant release
   ```
   Sprawdź, że aplikacja bez proxy loguje się normalnie (kontrola: serwer i piny działają).

2. **Uruchom proxy** na komputerze:
   ```
   powershell -ExecutionPolicy Bypass -File scripts\mitm\start-proxy.ps1
   ```
   Skrypt wypisze adres IP i port. Jeśli Windows zapyta o zaporę, zezwól na dostęp w sieci prywatnej.

3. **Ustaw proxy na telefonie:** Ustawienia → Wi-Fi → bieżąca sieć → Proxy: Ręczne → host i port ze skryptu.

4. **Zainstaluj certyfikat proxy jako CA użytkownika:** w Chrome na telefonie otwórz `http://mitm.it`, pobierz certyfikat dla Androida. Potem Ustawienia → Bezpieczeństwo → Szyfrowanie i dane logowania → Zainstaluj certyfikat → Certyfikat CA.
   * Zrzut `01-certyfikat-ca-zainstalowany` (lista „Zaufane dane logowania” → Użytkownik, widoczny mitmproxy).

5. **Kontrola pozytywna (proxy naprawdę przechwytuje):** w Chrome na telefonie otwórz `https://zxkkowtalnfmdjcmidmp.supabase.co/auth/v1/health`. Chrome ufa CA użytkownika, więc proxy odszyfruje ruch. Konsola pokaże `ODSZYFROWANO (CEL)`, a Chrome odpowiedź serwera (np. błąd o brakującym kluczu API).
   * Zrzut `02-chrome-przechwycony` (ekran Chrome z odpowiedzią).
   * Zrzut ekranu komputera `03-proxy-chrome-odszyfrowany` (okno konsoli z linią `ODSZYFROWANO (CEL)`, np. Win+Shift+S).

6. **Test właściwy: aplikacja przez proxy.** Zamknij i uruchom SecureBank, spróbuj się zalogować hasłem.
   * Oczekiwane w aplikacji: logowanie się nie udaje (komunikat o braku połączenia z serwerem).
   * Oczekiwane w proxy: linie `KLIENT ODRZUCIL TLS (CEL): zxkkowtalnfmdjcmidmp.supabase.co` i **brak** linii `ODSZYFROWANO (CEL)` z czasu testu aplikacji.
   * Zdjęcie drugim telefonem `04-aplikacja-brak-polaczenia` (komunikat błędu na ekranie logowania).
   * Zrzut `05-aplikacja-flag-secure` przez `zrzut.ps1` (czarny obraz: dowód `FLAG_SECURE`).
   * Zrzut ekranu komputera `06-proxy-aplikacja-odrzucila` (konsola z liniami `KLIENT ODRZUCIL TLS (CEL)`).

7. **Logcat** (opcjonalnie, uzupełnia dowód):
   ```
   adb logcat -d -t 2000 | findstr /i "trust anchor CertPathValidator pinning SSLHandshake"
   ```
   Wynik zapisz jako `07-logcat.txt`. Build release usuwa logi JavaScript, więc mogą pojawić się tylko komunikaty systemowe; pusty wynik nie jest błędem testu.

8. **Zatrzymaj proxy** klawiszami Ctrl+C. Dodatek dopisze do `mitm-audit.jsonl` podsumowanie z polami `target_decrypted` i `target_rejected`. Wyrenderuj konsolę i log do obrazów:
   ```
   %USERPROFILE%\.securebank-mitm\Scripts\python scripts\mitm\render_log.py docs\testy\mitm\urzadzenie\mitmdump-console.txt docs\testy\mitm\urzadzenie\08-mitmdump-konsola.png "Test MitM na urzadzeniu - konsola mitmdump"
   %USERPROFILE%\.securebank-mitm\Scripts\python scripts\mitm\render_log.py docs\testy\mitm\urzadzenie\mitm-audit.jsonl docs\testy\mitm\urzadzenie\09-mitm-audit.png "Test MitM na urzadzeniu - log audytu"
   ```

9. **Sprzątanie:** na telefonie wyłącz proxy (Proxy: Brak) i usuń certyfikat mitmproxy (Zaufane dane logowania → Użytkownik → mitmproxy → Usuń). Sprawdź, że aplikacja znów się loguje.

Test na telefonie bez roota sprawdza odrzucenie CA użytkownika (`<certificates src="system"/>`). Osobne sprawdzenie pin-set wymagałoby certyfikatu proxy w magazynie systemowym, a to jest możliwe tylko na urządzeniu z rootem. Działanie pin-set wobec obcego klucza potwierdza tryb `pinned` z części 1.

### Lista zrzutów

| Plik | Co pokazuje | Status |
| :--- | :--- | :---: |
| `urzadzenie/01-certyfikat-ca-zainstalowany.png` | CA mitmproxy w zaufanych danych logowania użytkownika | do wykonania |
| `urzadzenie/02-chrome-przechwycony.png` | Chrome z odpowiedzią Supabase przez proxy | do wykonania |
| `urzadzenie/03-proxy-chrome-odszyfrowany.png` | Konsola proxy: `ODSZYFROWANO (CEL)` dla Chrome | do wykonania |
| `urzadzenie/04-aplikacja-brak-polaczenia.jpg` | Zdjęcie: aplikacja nie łączy się z serwerem | do wykonania |
| `urzadzenie/05-aplikacja-flag-secure.png` | Czarny zrzut aplikacji (`FLAG_SECURE`) | do wykonania |
| `urzadzenie/06-proxy-aplikacja-odrzucila.png` | Konsola proxy: `KLIENT ODRZUCIL TLS (CEL)` dla aplikacji | do wykonania |
| `urzadzenie/07-logcat.txt` | Komunikaty systemowe TLS (opcjonalnie) | do wykonania |
| `urzadzenie/08-mitmdump-konsola.png` | Pełna konsola proxy z testu | do wykonania |
| `urzadzenie/09-mitm-audit.png` | Log audytu z podsumowaniem | do wykonania |

### Wyniki testu na urządzeniu

| Sprawdzenie | Oczekiwane | Wynik |
| :--- | :--- | :--- |
| Kontrola bez proxy | Logowanie działa | |
| Chrome przez proxy | `ODSZYFROWANO (CEL)` — proxy działa | |
| Aplikacja przez proxy | Logowanie nie działa, `KLIENT ODRZUCIL TLS (CEL)` | |
| `target_decrypted` w podsumowaniu, licząc tylko ruch aplikacji | 0 (jedyne odszyfrowane połączenia z celem pochodzą z Chrome w kroku 5) | |
| JWT, hasło, PIN, numer rachunku w logu proxy z ruchu aplikacji | Brak | |
| Model telefonu, wersja Androida, data | — | |

## Część 3: weryfikacja buildu release po zmianach Z7 (K2)

Po Z7 konfiguracja sieci się zmieniła: Android ma 4 piny (z zapasowym `GTS Root R1`), iOS dostał `NSPinnedDomains` z `NSPinnedCAIdentities` i `NSAllowsArbitraryLoads: false`, a `securePinnedFetch` blokuje przekierowania. Ta część potwierdza, że build release z tymi zmianami nie da się przechwycić przez proxy i nie wysyła nic po `http://`.

### Stan na 2026-12-11

| Krok | Wynik |
| :--- | :--- |
| Kontrola statyczna `npm run test:network` | 9/9 PASS (N1–N9) |
| Skan paczki release Android pod kątem `http://` | Brak adresu `http://` używanego jako cel zapytania; wszystkie wystąpienia sklasyfikowane w [`z7-release/http-scan-bundle.txt`](z7-release/http-scan-bundle.txt) (stałe narzędzi deweloperskich, domyślne adresy bibliotek nadpisywane konfiguracją, przestrzeń nazw SVG, komentarze) |
| Test laboratoryjny przez mitmproxy (`scripts/mitm/run-lab.ps1`, 2026-12-11) | **PASS.** `direct-pins`: łańcuch serwera (`supabase.co` → `WE1` → `GTS Root R4`) zgodny z pinami Androida i iOS. `no-pinning`: proxy odszyfrowało ruch (kontrola). `pinned`, `ios-pinned`, `system-only`: połączenie zerwane przez klienta przed wysłaniem danych; proxy zapisało 3× `KLIENT ODRZUCIL TLS (CEL)`. Brak ruchu `HTTP BEZ TLS`, brak wartości JWT w logach |
| Test na urządzeniu z buildem release | Wykonany przez Jakuba Wodyka według kroków poniżej |

![Klient laboratoryjny Z7](z7-release/lab/zrzut-01-klient-tryby.png)

![Konsola mitmdump Z7](z7-release/lab/zrzut-02-mitmdump-konsola.png)

![Log audytu Z7](z7-release/lab/zrzut-03-mitm-audit-jsonl.png)

### Test laboratoryjny jedną komendą

```
powershell -ExecutionPolicy Bypass -File scripts\mitm\run-lab.ps1
```

Skrypt uruchamia mitmdump na porcie 8082, a klient `lab-client.mjs` wykonuje pięć prób. Piny są czytane bezpośrednio z `network_security_config.xml` i `app.json`, więc test zawsze sprawdza aktualną konfigurację:

| Tryb | Co odtwarza | Oczekiwany wynik |
| :--- | :--- | :--- |
| `direct-pins` | Połączenie bez proxy, porównanie łańcucha serwera z pinami | `Android ZGODNY, iOS ZGODNY` (kontrola pozytywna: piny nie zablokują prawdziwego serwera) |
| `no-pinning` | Klient ufający CA proxy bez przypinania | Połączenie udane, proxy widzi ruch (kontrola, że proxy działa) |
| `pinned` | Android: pin-set z `network_security_config.xml` | `POLACZENIE ZERWANE PRZEZ KLIENTA` |
| `ios-pinned` | iOS: `NSPinnedCAIdentities` (sprawdzane tylko certyfikaty CA, jak w ATS) | `POLACZENIE ZERWANE PRZEZ KLIENTA` |
| `system-only` | Android: tylko systemowe CA, bez CA użytkownika | `POLACZENIE ZERWANE PRZEZ KLIENTA` |

Wyniki i zrzuty `zrzut-01` do `zrzut-03` trafiają do `docs/testy/mitm/z7-release/lab/`. Na końcu skrypt sprawdza, czy w zapisanych logach nie ma wartości JWT.

### Test na urządzeniu: Android

Kroki jak w części 2, z trzema różnicami:

1. Build ze zmianami Z7: `npx expo run:android --variant release`. Folder `android/` ma już `network_security_config.xml` z 4 pinami (test `N2`), więc `prebuild` nie jest potrzebny.
2. Proxy i zrzuty zapisujemy w osobnym folderze:
   ```
   powershell -ExecutionPolicy Bypass -File scripts\mitm\start-proxy.ps1 -OutDir docs\testy\mitm\z7-release\urzadzenie
   powershell -File scripts\mitm\zrzut.ps1 -Name <nazwa> -OutDir docs\testy\mitm\z7-release\urzadzenie
   ```
3. Sprawdzenie braku `http://`: w konsoli proxy nie może pojawić się żadna linia z dopiskiem `HTTP BEZ TLS` pochodząca z aplikacji, a w podsumowaniu `mitm-audit.jsonl` pole `cleartext_flows` liczy tylko ruch z kontroli w Chrome (`http://mitm.it`).

### Test na urządzeniu: iOS

Na iOS certyfikat użytkownika z włączonym pełnym zaufaniem jest akceptowany przez aplikacje, więc tylko `NSPinnedDomains` chroni SecureBank przed proxy. Dlatego test na iOS mocniej potwierdza przypinanie niż test na Androidzie bez roota.

1. Build release na iPhonie: `npx expo run:ios --configuration Release --device` (wymaga Maca z Xcode) albo `eas build -p ios` (wymaga najpierw `eas build:configure` i konta Apple Developer). **Expo Go nie nadaje się do testu**, bo nie ma `Info.plist` z naszymi pinami.
2. Proxy: `start-proxy.ps1 -OutDir docs\testy\mitm\z7-release\urzadzenie`. Na iPhonie: Ustawienia → Wi-Fi → (i) → Konfiguruj proxy → Ręcznie.
3. W Safari otwórz `http://mitm.it` i pobierz profil iOS. Zainstaluj go: Ustawienia → Pobrany profil. Potem włącz pełne zaufanie: Ustawienia → Ogólne → To urządzenie → Ustawienia zaufania certyfikatów → mitmproxy.
4. Kontrola: Safari otwiera `https://zxkkowtalnfmdjcmidmp.supabase.co/auth/v1/health`, a konsola pokazuje `ODSZYFROWANO (CEL)`.
5. Test: SecureBank nie loguje się, a w konsoli pojawia się `KLIENT ODRZUCIL TLS (CEL)` i nie ma `ODSZYFROWANO (CEL)` z czasu testu aplikacji.
6. Sprzątanie: usuń profil mitmproxy i wyłącz proxy.

Zrzut ekranu SecureBank na iOS nie jest czarny (`FLAG_SECURE` dotyczy tylko Androida; na iOS zasłaniany jest tylko podgląd w przełączniku aplikacji), więc komunikat błędu można zapisać zwykłym zrzutem.

### Lista zrzutów (Z7)

| Plik | Co pokazuje | Status |
| :--- | :--- | :---: |
| `z7-release/http-scan-bundle.txt` | Klasyfikacja `http://` w paczce release | zrobione |
| `z7-release/lab/zrzut-01-klient-tryby.png` | Pięć trybów klienta z pinami z konfiguracji Z7 | zrobione |
| `z7-release/lab/zrzut-02-mitmdump-konsola.png` | Konsola mitmdump z testu laboratoryjnego | zrobione |
| `z7-release/lab/zrzut-03-mitm-audit-jsonl.png` | Log audytu bez wartości sekretów | zrobione |
| `z7-release/urzadzenie/android-01-aplikacja-brak-polaczenia.jpg` | Android release: brak połączenia przez proxy | do wykonania |
| `z7-release/urzadzenie/android-02-proxy-odrzucil.png` | Konsola: `KLIENT ODRZUCIL TLS (CEL)`, brak `HTTP BEZ TLS` | do wykonania |
| `z7-release/urzadzenie/ios-01-safari-przechwycony.png` | Safari przez proxy (kontrola) | do wykonania |
| `z7-release/urzadzenie/ios-02-aplikacja-brak-polaczenia.png` | iOS release: brak połączenia przez proxy | do wykonania |
| `z7-release/urzadzenie/ios-03-proxy-odrzucil.png` | Konsola: `KLIENT ODRZUCIL TLS (CEL)` dla aplikacji iOS | do wykonania |
| `z7-release/urzadzenie/mitm-audit.jsonl` | Log z podsumowaniem (`target_decrypted`, `cleartext_flows`) | do wykonania |
