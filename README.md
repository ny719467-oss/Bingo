# Bingo Party: multiplayer Bingo for GitHub Pages

Plain HTML + CSS + JavaScript. **No Firebase, no server, no login, no build step.**

## How the game works

1. **Join a room.** Enter your name, then create a room (you become the host) or join with a friend's Room ID.
2. **Fill your own card.** An empty 5×5 grid opens. Tap squares in any order: your 1st tap puts **1**, the 2nd puts **2** … up to **25**. (Undo, Clear and Auto-fill buttons help.)
3. **Press "Ready to Go".** Your card is then locked and shows READY next to your name. Cards stay private until the game starts, then everyone's grid is locked and visible.
4. **Host starts** once every player (host included) is ready.
5. **Random turn order.** The bar at the top shows who is 1st, 2nd, 3rd… and whose turn it is.
6. **Pick a number.** On your turn, tap any unpicked number on your own card (they glow gold). It is crossed off on **every** player's card.
7. **Lines.** Every complete row, column or diagonal is a line and lights a letter of B-I-N-G-O. The first player to reach **5 lines** is 1st, the next is 2nd, then 3rd. If several players reach 5 lines on the same pick, the one with more lines ranks higher, then turn order.
8. Players who qualify keep taking their turns but never get a second rank. The game ends when 1st, 2nd and 3rd are decided (or when every player has finished, if fewer than 3 play). A final leaderboard is shown and the host can **Restart**: everyone fills a fresh card and gets a new random turn order.
9. Tap any player in the list on the right to view their card in the centre. Completed lines are highlighted in gold, and a congratulation message appears when someone reaches 5 lines.

If a player is away on their turn, the host gets a **Skip turn (random pick)** button in the top bar, and an offline player's turn is skipped automatically after 10 seconds. Other players' cards stay secret.

## Put it online (GitHub Pages, free)

Push all files to a public GitHub repo, then **Settings → Pages → Deploy from a branch → `main` / `(root)`**. `index.html` must be at the top level of the repo.

## How multiplayer works without a backend

The **host's browser is the game server**. Players connect directly to it over WebRTC. The free public PeerJS service is used only to introduce browsers to each other (no account needed). The Room ID is the host's connection ID.

- **The host must keep their tab open** (and their phone awake). If the host leaves, the room closes.
- Players who refresh or lose connection rejoin their card automatically.
- Rarely, strict school/office networks block direct WebRTC connections ("Could not reach the host"). A phone hotspot fixes it.

## Files

```
index.html        all screens
css/style.css     styling, full-page responsive layout
js/main.js        app controller (screens, events)
js/host.js        game rules / server logic (runs in the host's browser)
js/db.js          networking (PeerJS / WebRTC)
js/game.js        card validation, lines, settings
js/ui.js          rendering, confetti
js/sound.js       sound effects + voice announcer
```

Settings are at the top of `js/game.js`: `MIN_PLAYERS` (default 2; set 1 to test alone), `MAX_PLAYERS`, `LINES_TO_WIN`, `PODIUM`.

## Testing locally

ES modules need a web server (not `file://`): run `python3 -m http.server 8080` here and open `http://localhost:8080` in two browsers (or one normal + one private window).
