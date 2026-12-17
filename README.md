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
- Pracownik: pobieranie profilu, salda i historii wniosków z Cloud Functions; składanie wniosku przez backend.
- Kierownik: lista oczekujących wniosków oraz zatwierdzanie/odrzucanie wniosków podległych pracowników.
- Administrator: katalog do 300 pracowników, edycja profili, przypisywanie działu i kierownika, role pracownik/kierownik, limity urlopu, aktywacja/dezaktywacja kont, zarządzanie działami i świętami firmowymi oraz podgląd audytu.
- Role są odczytywane ze zweryfikowanych Firebase custom claims. Panel administratora nie pozwala nadawać kolejnej roli administratora.
- Salda i wnioski są zmieniane wyłącznie przez zaufane Cloud Functions.
- Demonstracyjny pulpit nadal działa lokalnie i nie zapisuje danych w Firestore.
- Powiadomienia push dla kierownika po złożeniu wniosku oraz dla pracownika po zatwierdzeniu lub odrzuceniu; aplikacja prosi o zgodę na powiadomienia i wyrejestrowuje token przy wylogowaniu.
- Obliczanie dni roboczych pomija weekendy i ustawowe święta w Polsce oraz święta firmowe zapisane w Firestore.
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

Funkcje callable: `submitLeaveRequest`, `getMyLeaveData`, `getPendingLeaveRequests`, `approveLeaveRequest`, `rejectLeaveRequest`, `getAdminDirectory`, `saveEmployeeProfile`, `setEmployeeActive`, `saveDepartment`, `deleteDepartment`, `saveCompanyHoliday`, `deleteCompanyHoliday`, `registerFcmToken`, `unregisterFcmToken`. Działają w regionie `europe-west1`. Kierownik rozpatruje wyłącznie wnioski podległych osób. Administrator może konfigurować profile pracowników i kierowników oraz ich limity. Konto Firebase Authentication musi już istnieć i mieć potwierdzony e-mail; aplikacja nie tworzy automatycznie kont ani administratorów.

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
