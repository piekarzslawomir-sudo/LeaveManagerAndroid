# LeaveManagerAndroid

Aplikacja Android do zarządzania urlopami pracowników jednej firmy (docelowo ok. 50–300 kont).

## Technologia
- Android: Kotlin, Jetpack Compose, MVVM (rozwój warstwami)
- Uwierzytelnianie: Firebase Authentication (Email/Password)
- Dane: Cloud Firestore
- Operacje zaufane: Firebase Cloud Functions
- Powiadomienia push: Firebase Cloud Messaging; tokeny urządzeń rejestruje i usuwa backend, a wysyłka powiadomień nie blokuje transakcji urlopowych.
- CI: GitHub Actions (testy i budowanie debug APK)

## Aktualny stan
- Logowanie, rejestracja, reset hasła i wymagana weryfikacja adresu e-mail przez Firebase Authentication (e-mail/hasło).
- Pracownik: pobieranie profilu, salda i historii wniosków z Cloud Functions; historia jest stronicowana, a kolejne strony można doładowywać bez utraty salda i już pobranych rekordów; składanie wniosku przez backend.
- Kierownik: stronicowana historia wniosków z wyszukiwaniem i filtrami statusu, miesięczny kalendarz nieobecności zespołu oraz zatwierdzanie/odrzucanie oczekujących wniosków podległych pracowników. Backend wiąże kursory z zakresem firmy, statusem i uprawnieniami kierownika.
- Administrator: katalog do 300 pracowników z wyszukiwaniem i filtrami działu/roli/statusu konta oraz stronicowaniem; edycja profili, przypisywanie działu i kierownika, role pracownik/kierownik, limity urlopu, aktywacja/dezaktywacja kont, zarządzanie działami i świętami firmowymi oraz podgląd audytu.
- Role są odczytywane ze zweryfikowanych Firebase custom claims. Panel administratora nie pozwala nadawać kolejnej roli administratora.
- Salda i wnioski są zmieniane wyłącznie przez zaufane Cloud Functions.
- Demonstracyjny pulpit nadal działa lokalnie i nie zapisuje danych w Firestore.
- Powiadomienia push dla kierownika po złożeniu wniosku oraz dla pracownika po zatwierdzeniu lub odrzuceniu; aplikacja prosi o zgodę na powiadomienia i wyrejestrowuje token przy wylogowaniu.
- Obliczanie dni roboczych pomija weekendy i ustawowe święta w Polsce oraz święta firmowe zapisane w Firestore.
- Stronicowanie historii pracownika, historii kierownika, kolejki oczekujących i katalogu administratora wykorzystuje stabilne kursory; testy emulatora sprawdzają granice stron, błędne kursory i izolację kursora pomiędzy kierownikami.
- Testy jednostkowe domeny urlopowej i testy integracyjne E2E w Firebase Emulator Suite: izolacja firm, reguły Firestore, składanie, zatwierdzanie i odrzucanie wniosków, nakładanie terminów, saldo oraz operacje administratora. GitHub Actions buduje również debug APK.
- Reguły Firestore w trybie restrykcyjnym; indeksy wymagane przez zapytania są opisane w `firestore.indexes.json`.
- Konfiguracja Android Firebase (`app/google-services.json`) jest dodana; w Firebase Console trzeba włączyć dostawcę E-mail/hasło.
- Konta Firebase Authentication muszą zostać wcześniej utworzone i zweryfikować adres e-mail. Administrator przypisuje istniejące konto do firmy, podając jego UID.

## Role i model danych
Role przekazywane w zweryfikowanych Firebase custom claims:
- `employee` – pracownik widzi własny profil, saldo i wnioski.
- `manager` – dodatkowo widzi wnioski podległych pracowników i może podejmować decyzje.
- `admin` – zarządza firmą, użytkownikami, strukturą i kalendarzem.

Kolekcje Firestore:
- `companies/{companyId}` – ustawienia firmy.
- `employees/{uid}` – profil pracownika; `companyId`, `managerUid`, `department`, `role`, `active`.
- `departments/{departmentId}` – działy firmy.
- `leaveRequests/{requestId}` – wnioski; `companyId`, `employeeUid`, `managerUid`, daty, liczba dni, status i znaczniki czasu.
- `leaveBalances/{employeeUid}` – saldo pracownika.
- `holidays/{holidayId}` – święta i dodatkowe dni wolne przypisane do firmy.
- `auditLogs/{logId}` – historia decyzji i operacji administracyjnych.

## Zasady bezpieczeństwa
- Hasła przechowuje wyłącznie Firebase Authentication – nigdy Firestore.
- Klient nie może bezpośrednio tworzyć, zatwierdzać ani odrzucać wniosków.
- Klient nie może zmieniać sald ani dziennika audytowego.
- Decyzje kierownika, sprawdzanie nakładania się urlopów, walidacja salda i jego aktualizacja są wykonywane przez Cloud Functions z użyciem transakcji.
- Reguły `firestore.rules` domyślnie odmawiają dostępu; odczyt wymaga uwierzytelnienia i zgodności firmy/roli.

## Konfiguracja Firebase
1. Utwórz projekt w Firebase Console.
2. Dodaj aplikację Android z identyfikatorem `pl.leavemanager.android`.
3. Konfiguracja `app/google-services.json` jest już dodana do repozytorium dla projektu `leavemanager-a31a2`. To konfiguracja klienta Android, nie klucz konta serwisowego. Nigdy nie dodawaj do repozytorium kluczy prywatnych kont serwisowych ani plików z sekretami.
4. Włącz dostawcę Email/Password w Firebase Authentication. Rejestracja w aplikacji wysyła link weryfikacyjny; użytkownik musi potwierdzić adres przed zalogowaniem.
5. Utwórz Cloud Firestore.
6. Zainstaluj Firebase CLI.
7. Skonfiguruj custom claims dla kont pracowników, kierowników i administratora przed dopuszczeniem ich do danych.
8. W katalogu `functions/` wykonaj `npm install`, a następnie z katalogu głównego `firebase deploy --only functions,firestore:rules,firestore:indexes`.
9. Dla powiadomień push włącz Firebase Cloud Messaging API w projekcie Google Cloud i upewnij się, że konto serwisowe używane przez Cloud Functions ma uprawnienia do wysyłania wiadomości FCM.
10. Administrator projektu może ustawić custom claims konta poleceniem `node functions/scripts/set-user-claims.js <uid> <companyId> <employee|manager|admin>`. W PowerShell przed uruchomieniem ustaw `$env:GCLOUD_PROJECT="leavemanager-a31a2"` oraz `$env:GOOGLE_APPLICATION_CREDENTIALS="C:\sciezka\do\klucza-serwisowego.json"` (w Bash odpowiednio `export GCLOUD_PROJECT=leavemanager-a31a2` i `export GOOGLE_APPLICATION_CREDENTIALS=/sciezka/do/klucza-serwisowego.json`). Konto musi istnieć, być aktywne i mieć potwierdzony e-mail. Skrypt odmawia pracy dla innego projektu i przy ustawionych emulatorach. Klucza nie wolno dodawać do repozytorium. Po zmianie ról użytkownik musi odświeżyć token logowania.

Funkcje callable: `submitLeaveRequest`, `getMyLeaveData`, `getPendingLeaveRequests`, `getManagerLeaveRequests`, `getTeamLeaveCalendar`, `approveLeaveRequest`, `rejectLeaveRequest`, `getAdminDirectory`, `saveEmployeeProfile`, `setEmployeeActive`, `saveDepartment`, `deleteDepartment`, `saveCompanyHoliday`, `deleteCompanyHoliday`, `registerFcmToken`, `unregisterFcmToken`. Działają w regionie `europe-west1`. Kierownik rozpatruje wyłącznie wnioski podległych osób. Administrator może konfigurować profile pracowników i kierowników oraz ich limity. Konto Firebase Authentication musi już istnieć i mieć potwierdzony e-mail; aplikacja nie tworzy automatycznie kont ani administratorów.

## Wdrożenie Firebase (produkcyjne)

Wdrożenie backendu jest dostępne jako ręcznie uruchamiany workflow GitHub Actions: **Deploy Firebase (manual)**. Workflow wdraża Cloud Functions, reguły Firestore i indeksy do projektu `leavemanager-a31a2`; nie jest uruchamiany automatycznie przy zwykłym pushu.

Przed pierwszym uruchomieniem:
1. W ustawieniach repozytorium GitHub utwórz Environment o nazwie `production`.
2. Dodaj do tego Environment sekret `FIREBASE_SERVICE_ACCOUNT_JSON` zawierający JSON dedykowanego konta serwisowego z uprawnieniami do wdrażania Cloud Functions, reguł i indeksów Firestore.
3. Zalecane jest skonfigurowanie wymaganych reviewerów dla Environment `production`, aby wdrożenie wymagało zatwierdzenia.
4. W Actions wybierz workflow **Deploy Firebase (manual)**, uruchom go dla gałęzi `main` i wpisz potwierdzenie `DEPLOY`. Pozostawienie wartości `no` nie uruchomi wdrożenia.

Sekret jest przekazywany wyłącznie do procesu GitHub Actions i zapisywany tymczasowo na runnerze; nie należy commitować klucza JSON do repozytorium. Samo dodanie workflow nie wdraża żadnych zmian produkcyjnych.

## Testowe konta lokalne (Firebase Emulator Suite)

Repozytorium zawiera seed danych demonstracyjnych. Konta testowe są tworzone wyłącznie w lokalnych emulatorach Auth i Firestore — skrypt celowo odmawia pracy, jeśli Auth i Firestore nie wskazują na lokalne hosty `localhost`/`127.0.0.1` albo identyfikator projektu nie zgadza się z konfiguracją aplikacji.

1. Zainstaluj Firebase CLI lokalnie lub globalnie.
2. W pierwszym terminalu, w katalogu głównym, uruchom emulatory:
   `firebase emulators:start --project leavemanager-a31a2 --only auth,firestore,functions`
3. W drugim terminalu uruchom seed.

   PowerShell (Windows):
   ```powershell
   $env:FIREBASE_AUTH_EMULATOR_HOST="127.0.0.1:9099"
   $env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"
   $env:GCLOUD_PROJECT="leavemanager-a31a2"
   npm --prefix functions run seed:emulator
   ```

   macOS/Linux:
   ```bash
   FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 GCLOUD_PROJECT=leavemanager-a31a2 npm --prefix functions run seed:emulator
   ```
4. Zbuduj i uruchom debug APK na emulatorze Android. Debug APK łączy się z usługami Firebase Emulator Suite przez `10.0.2.2`; release APK nadal korzysta z produkcyjnego Firebase. Dla fizycznego telefonu ustaw adres IP komputera w sieci lokalnej: `gradlew assembleDebug -PfirebaseEmulatorHost=ADRES_IP_KOMPUTERA`.
5. W emulatorze zostaną utworzone konta administratora, kierownika, pracowników oraz dodatkowe konto bez potwierdzonego adresu e-mail do testów bezpieczeństwa, profile, salda i przykładowy oczekujący wniosek. Dane logowania testowego (hasło wspólne): `TestOnly-2026!`.

| Rola | E-mail |
|---|---|
| Administrator | `admin@leavemanager.test` |
| Kierownik | `manager@leavemanager.test` |
| Pracownik 1 | `pracownik1@leavemanager.test` |
| Pracownik 2 | `pracownik2@leavemanager.test` |
| Pracownik innej firmy | `pracownik-inna-firma@leavemanager.test` |
| Konto bez weryfikacji e-mail (test bezpieczeństwa) | `niezweryfikowany@leavemanager.test` |

Dodatkowe konto `pracownik-inna-firma@leavemanager.test` należy do odrębnej firmy testowej i służy do sprawdzania izolacji danych między firmami. Konto `niezweryfikowany@leavemanager.test` ma celowo niepotwierdzony adres e-mail i służy do sprawdzania blokady odczytu Firestore oraz wywołań Cloud Functions. Tożsamości i dane są zapisywane wyłącznie w lokalnych emulatorach lub tymczasowym środowisku CI — mimo użycia tego samego identyfikatora projektu nie są wysyłane do produkcyjnego Firebase. Nie używaj tych haseł ani adresów w prawdziwej firmie.

## Obliczanie urlopu
Kalkulator uwzględnia soboty, niedziele i ustawowe święta w Polsce, w tym ruchome święta wyznaczane od daty Wielkanocy. Dodatkowe dni wolne ustalane przez pracodawcę muszą być dodane do firmowego kalendarza; nie są automatycznie wyprowadzane z sobotnich świąt.

## Budowanie APK
GitHub Actions uruchamia testy jednostkowe i buduje `app-debug.apk` po zmianach w gałęzi `main`. Plik APK jest dostępny jako artefakt danego uruchomienia workflow:
[GitHub Actions](https://github.com/piekarzslawomir-sudo/LeaveManagerAndroid/actions).


## Podpisywanie wersji release

Workflow Android zawsze kompiluje wariant release, ale bez klucza podpisującego wynik jest niepodpisany i nie nadaje się do instalacji jako wydanie produkcyjne. Aby automatycznie uzyskać podpisany APK:

1. W bezpiecznym miejscu wygeneruj własny, trwały klucz (nie na runnerze CI):
   `keytool -genkeypair -v -keystore leavemanager-release.jks -keyalg RSA -keysize 4096 -validity 10000 -alias leavemanager`.
2. Zachowaj kopię zapasową pliku keystore i haseł w menedżerze haseł. Utrata klucza uniemożliwi aktualizowanie aplikacji podpisanej tym kluczem.
3. W ustawieniach repozytorium GitHub dodaj sekrety:
   - `ANDROID_KEYSTORE_BASE64` – zawartość pliku JKS zakodowana Base64 (PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("leavemanager-release.jks"))`; Bash: `base64 -w 0 leavemanager-release.jks`).
   - `ANDROID_KEYSTORE_PASSWORD` – hasło keystore.
   - `ANDROID_KEY_ALIAS` – alias klucza (w przykładzie `leavemanager`).
   - `ANDROID_KEY_PASSWORD` – hasło klucza.
4. Uruchom workflow **Android build** ponownie. Przy komplecie sekretów opublikuje artefakt `LeaveManager-release`; bez sekretów nadal sprawdzi kompilację release, ale nie opublikuje niepodpisanego APK jako gotowego wydania.
5. Nigdy nie commituj pliku JKS, haseł ani ich kopii do repozytorium. Klucz nie jest tworzony ani odzyskiwany przez CI.

Wersja produkcyjna wymaga dodatkowo sprawdzenia konfiguracji Firebase Console, uprawnień konta serwisowego, testu na fizycznym urządzeniu i zatwierdzonego wdrożenia backendu. Workflow **Deploy Firebase (manual)** jest oddzielny i nie uruchamia się przy zwykłym pushu.

## Lokalny Firebase Emulator i konta testowe

Debug APK jest skonfigurowany tak, aby łączyć się wyłącznie z lokalnymi emulatorami Auth, Firestore i Cloud Functions. Wariant release nie przełącza się na emulatory.

1. Zainstaluj Firebase CLI i zależności Functions:
   `npm install --prefix functions`
2. W terminalu w katalogu głównym uruchom emulatory:
   `firebase emulators:start --project leavemanager-a31a2 --only auth,firestore,functions`
3. W drugim terminalu, również w katalogu głównym, utwórz demonstracyjne konta i dane:
   - PowerShell: `$env:GCLOUD_PROJECT="leavemanager-a31a2"; $env:FIREBASE_AUTH_EMULATOR_HOST="127.0.0.1:9099"; $env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"; npm --prefix functions run seed:emulator`
   - Bash: `GCLOUD_PROJECT=leavemanager-a31a2 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm --prefix functions run seed:emulator`
4. Zbuduj i uruchom wariant debug na emulatorze Android:
   `./gradlew installDebug -PfirebaseEmulatorHost=10.0.2.2`
   Na Windows użyj `gradlew.bat installDebug -PfirebaseEmulatorHost=10.0.2.2`.
   Dla fizycznego telefonu podaj adres IP komputera w lokalnej sieci zamiast `10.0.2.2` i zezwól na połączenia z portów emulatorów.

### Uruchomienie debug APK na fizycznym telefonie (testowe konto administratora)

Ważne: konta `@leavemanager.test` istnieją wyłącznie w lokalnym Firebase Emulator Suite na Twoim komputerze. APK z domyślnego builda GitHub używa `10.0.2.2`, które działa tylko w emulatorze Android, a nie na fizycznym telefonie. Dlatego telefon musi dostać osobny debug APK skonfigurowany z adresem IPv4 komputera.

1. Połącz telefon i komputer z tą samą prywatną siecią Wi-Fi. Na komputerze Windows uruchom `ipconfig` i odczytaj adres IPv4 karty Wi-Fi (np. `192.168.1.25`). Nie używaj adresu bramy ani `127.0.0.1`.
2. Uruchom emulatory z katalogu repozytorium: `firebase emulators:start --project leavemanager-a31a2 --only auth,firestore,functions`. Konfiguracja emulatorów nasłuchuje na interfejsach sieciowych, aby telefon mógł się połączyć.
3. W drugim terminalu PowerShell uruchom seed:
   ```powershell
   $env:GCLOUD_PROJECT="leavemanager-a31a2"
   $env:FIREBASE_AUTH_EMULATOR_HOST="127.0.0.1:9099"
   $env:FIRESTORE_EMULATOR_HOST="127.0.0.1:8080"
   npm --prefix functions run seed:emulator
   ```
4. W GitHub Actions otwórz workflow **Android build**, wybierz **Run workflow** i w polu `firebase_emulator_host` wpisz IPv4 komputera, bez portu, np. `192.168.1.25`. Pobierz artefakt `LeaveManager-debug` z tego uruchomienia i zainstaluj go na telefonie.
5. Jeśli Windows Firewall zapyta o dostęp, zezwól na połączenia przychodzące dla Firebase Emulator Suite wyłącznie w profilu sieci prywatnej. Jeśli nie zapyta, dodaj reguły TCP dla portów `9099`, `8080` i `5001` ograniczone do sieci prywatnej/LAN.
6. Zaloguj się danymi: `admin@leavemanager.test` / `TestOnly-2026!`.

Nie wystawiaj portów emulatorów do Internetu ani nie przekierowuj ich na routerze. Telefon i komputer muszą być w tej samej zaufanej sieci. Po zakończeniu testów zatrzymaj emulatory. Gdy adres IP komputera się zmieni, zbuduj APK ponownie z nowym adresem.

### Konta demonstracyjne

Seed tworzy/odświeża 7 kont w emulatorze Auth: administratora, dwóch kierowników, dwóch pracowników w firmie demonstracyjnej, pracownika w odizolowanej drugiej firmie oraz konto z niezweryfikowanym adresem do testów odmowy dostępu. Dodaje też profile, salda oraz przykładowy oczekujący wniosek.

| Rola / przeznaczenie | E-mail |
|---|---|
| Administrator | `admin@leavemanager.test` |
| Kierownik | `manager@leavemanager.test` |
| Drugi kierownik | `manager2@leavemanager.test` |
| Pracownik 1 | `pracownik1@leavemanager.test` |
| Pracownik 2 | `pracownik2@leavemanager.test` |
| Pracownik innej firmy (test izolacji) | `pracownik-inna-firma@leavemanager.test` |
| Konto niezweryfikowane (test odmowy) | `niezweryfikowany@leavemanager.test` |

Wszystkie powyższe konta testowe używają hasła `TestOnly-2026!`. Hasło jest przeznaczone wyłącznie do lokalnego emulatora i nie może być używane w prawdziwych kontach. Seed odmawia działania, jeśli projekt lub adresy emulatorów nie wskazują jawnie na lokalne środowisko. Dane emulatora są tymczasowe i znikają po wyczyszczeniu jego danych; ponowne uruchomienie seeda odtworzy konta.

Firebase Emulator UI: `http://localhost:4000` (Auth, Firestore i Functions). Nie uruchamiaj tego seeda na produkcyjnym Firebase.
