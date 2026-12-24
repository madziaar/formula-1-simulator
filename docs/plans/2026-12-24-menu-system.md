# Plan: prostsze menu z podmenu i opcjami gry

**Cel:** zamienić zatłoczony ekran główny w lekki hub z dużym „Play", a tryby wyścigu, rekordy i opcje przenieść do spójnych podmenu.

**Architektura:** `GameOverlays` dostaje prosty stan strony (`home`, `modes`, `quick`, `timetrial`, `season`, `friends`, `records`, `options`). Każda strona jest budowana z tych samych klocków (pasek górny, panel, przycisk Back). Opcje zmieniają istniejące pola `profile.settings` i od razu działają w grze przez nowy callback `onSetSetting`.

**Stos:** TypeScript + Vite + czysty CSS. Bez nowych bibliotek.

## Wzorce z innych gier wyścigowych
- Hub z jedną główną akcją (Play) i krótką listą drugorzędnych wejść (Race modes, Garage, Records, Options) — jak w konsolowych ścigałkach.
- Płytka hierarchia: maksymalnie dwa poziomy (hub → tryb → ustawienia trybu).
- Spójny Back w każdym podmenu i te same kafelki w całym menu.
- Opcje w kategoriach: Driving, Audio, Display; zmiana działa od razu i zapisuje się w profilu.

## Ograniczenia
- Zachować identyfikatory `#btn-play-now`, `#input-join-code`, `#btn-create-room`, `#home-board` i istniejące callbacki.
- Nie zmieniać logiki wyścigu, zapisu ani chmury.
- Układ mobilny: jedna kolumna z przewijaniem.

## Pliki
- `src/ui/overlays.ts` — strony menu, podmenu, panel opcji, nawigacja.
- `src/ui/icons.ts` — ikona `settings`.
- `src/main.ts` — callback `onSetSetting`, reset strony menu po powrocie, `resetTitleNavigation`.
- `src/style.css` — nowy blok menu (hub, podmenu, opcje) zamiast starego bloku title screen.
- `src/game/types.ts`, `src/game/profile.ts` — bez zmian (używamy istniejących pól `settings`).

## Zadania
### 1. Stan strony i wspólne elementy menu
- [x] Dodać `titlePage`, `titleParams`, `resetTitleNavigation()` w `GameOverlays`.
- [x] Pasek górny (logo, profil, dock) współdzielony przez wszystkie strony.

### 2. Strona główna (hub)
- [x] Karta wybranego toru (mapa, fakty, tagi, best/target) + kompaktowy wybór 7 torów + pasek Daily hotlap.
- [x] Panel: duży Play, Laps i Rivals, lista: Race modes, Garage, Records, Options.

### 3. Podmenu
- [x] Race modes: Quick race, Time trial, Season, Friends room.
- [x] Quick race / Time trial: wybór toru, ustawienia, Start.
- [x] Season: następna runda, tabela, Start rundy.
- [x] Friends: kod pokoju, Join, Race friends, Fill with AI.
- [x] Records: pełna tablica wyników z zakładkami.
- [x] Options: Driving, Audio, Display (istniejące `settings`).

### 4. Podłączenie w grze
- [x] `onSetSetting(patch)` w `main.ts`: zapis profilu i natychmiastowe zastosowanie (audio, kamera, kierownica, auto-gaz, DRS).
- [x] `resetTitleNavigation()` w `openTitleScreen`.

### 5. Weryfikacja
- [x] `bun run typecheck`, `bun run test` (80/80), `bun run build`.
- [x] Przeglądarka: hub, każde podmenu, zmiana opcji, start wyścigu, widok telefonu.

## Przegląd planu
- Opcje: każda zmiana musi działać bez restartu gry i zapisać się w profilu. Sprawdzone w przeglądarce i w `saveProgress`.
- Nawigacja: Back zawsze wraca o jeden poziom; wejście w wyścig i powrót do menu otwiera hub.
