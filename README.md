# LeaveManagerAndroid

Aplikacja Android do zarządzania urlopami pracowników.

## Technologia
- Kotlin
- Jetpack Compose
- Firebase Authentication
- Cloud Firestore
- Firebase Cloud Functions
- Firebase Cloud Messaging

## Status
Projekt jest w fazie początkowej. Logowanie, rejestracja i obsługa wniosków wymagają podłączenia Firebase.

## Konfiguracja Firebase
1. Utwórz projekt w Firebase Console.
2. Dodaj aplikację Android z identyfikatorem `pl.leavemanager.android`.
3. Pobierz `google-services.json` i umieść go w katalogu `app/`.
4. Włącz Email/Password w Firebase Authentication.
5. Utwórz bazę Cloud Firestore i skonfiguruj restrykcyjne reguły dostępu.

Nigdy nie przechowuj haseł w Firestore. Operacje zatwierdzania wniosków i zmiany sald powinny być wykonywane po stronie backendu.
