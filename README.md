# LeaveManagerAndroid

Aplikacja Android do zarządzania urlopami pracowników jednej firmy (docelowo ok. 50–300 kont).

## Technologia
- Android: Kotlin, Jetpack Compose, MVVM (rozwój warstwami)
- Uwierzytelnianie: Firebase Authentication (Email/Password)
- Dane: Cloud Firestore
- Operacje zaufane: Firebase Cloud Functions
- Powiadomienia: Firebase Cloud Messaging
- CI: GitHub Actions (testy i budowanie debug APK)

## Aktualny stan
- Ekran startowy i demonstracyjny pulpit pracownika.
- Formularz wniosku urlopowego z walidacją dat i limitu.
- Obliczanie dni roboczych z pominięciem weekendów i ustawowych świąt w Polsce.
- Testy jednostkowe kalkulatora.
- Reguły Firestore w trybie restrykcyjnym.
- Cloud Functions: składanie wniosków, zatwierdzanie i odrzucanie z transakcjami, kontrolą salda i kolizji terminów.
- Logowanie, rejestracja i synchronizacja danych wymagają konfiguracji projektu Firebase.
- Wnioski w aktualnym ekranie demonstracyjnym są przechowywane wyłącznie w pamięci aplikacji.

## Role i model danych (plan)
Role przekazywane w zweryfikowanych Firebase custom claims:
- `employee` – pracownik widzi własny profil, saldo i wnioski.
- `manager` – dodatkowo widzi wnioski podległych pracowników i może podejmować decyzje.
- `admin` – zarządza firmą, użytkownikami, strukturą i kalendarzem.

Kolekcje Firestore:
- `companies/{companyId}` – ustawienia firmy.
- `employees/{uid}` – profil pracownika; `companyId`, `managerUid`, `departmentId`, `active`.
- `departments/{departmentId}` – działy firmy.
- `leaveRequests/{requestId}` – wnioski; `companyId`, `employeeUid`, `managerUid`, daty, liczba dni, status i znaczniki czasu.
- `leaveBalances/{employeeUid}` – saldo pracownika.
- `holidays/{holidayId}` – święta i dodatkowe dni wolne przypisane do firmy.
- `auditLogs/{logId}` – historia decyzji i operacji administracyjnych.

## Zasady bezpieczeństwa
- Hasła przechowuje wyłącznie Firebase Authentication – nigdy Firestore.
- Klient nie może bezpośrednio tworzyć, zatwierdzać ani odrzucać wniosków.
- Klient nie może zmieniać sald ani dziennika audytowego.
- Decyzje kierownika, sprawdzanie nakładania się urlopów i zmiany sald będą wykonywane przez Cloud Functions z użyciem transakcji.
- Reguły `firestore.rules` domyślnie odmawiają dostępu; odczyt wymaga uwierzytelnienia i zgodności firmy/roli.

## Konfiguracja Firebase
1. Utwórz projekt w Firebase Console.
2. Dodaj aplikację Android z identyfikatorem `pl.leavemanager.android`.
3. Pobierz `google-services.json` i umieść go w katalogu `app/` (plik nie powinien być dodawany do repozytorium).
4. Włącz Email/Password w Firebase Authentication.
5. Utwórz Cloud Firestore.
6. Zainstaluj Firebase CLI i wykonaj `firebase deploy --only firestore:rules`.
7. Skonfiguruj custom claims dla kont pracowników, kierowników i administratora przed dopuszczeniem ich do danych.
8. W katalogu `functions/` wykonaj `npm install`, a następnie z katalogu głównego `firebase deploy --only functions,firestore:rules`.
9. Administrator projektu może ustawić custom claims konta poleceniem `node functions/scripts/set-user-claims.js <uid> <companyId> <employee|manager|admin>`, po wcześniejszym ustawieniu `GOOGLE_APPLICATION_CREDENTIALS` na lokalny klucz konta serwisowego. Klucza nie wolno dodawać do repozytorium. Po zmianie ról użytkownik musi odświeżyć token logowania.

Funkcje callable: `submitLeaveRequest`, `approveLeaveRequest`, `rejectLeaveRequest`. Działają w regionie `europe-west1`. Konto pracownika lub kierownika może złożyć wniosek; kierownik rozpatruje wyłącznie wnioski podległych osób.

## Obliczanie urlopu
Kalkulator uwzględnia soboty, niedziele i ustawowe święta w Polsce, w tym ruchome święta wyznaczane od daty Wielkanocy. Dodatkowe dni wolne ustalane przez pracodawcę muszą być dodane do firmowego kalendarza; nie są automatycznie wyprowadzane z sobotnich świąt.

## Budowanie APK
GitHub Actions uruchamia testy jednostkowe i buduje `app-debug.apk` po zmianach w gałęzi `main`. Plik APK jest dostępny jako artefakt danego uruchomienia workflow:
[GitHub Actions](https://github.com/piekarzslawomir-sudo/LeaveManagerAndroid/actions).
