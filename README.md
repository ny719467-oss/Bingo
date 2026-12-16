# Bingo Party: multiplayer Bingo for GitHub Pages

Plain HTML + CSS + JavaScript. **No Firebase, no server, no login, no build step.**

## Put it online (GitHub Pages, free)

1. Create a new GitHub repository and upload **all files in this folder** (keep the `css/` and `js/` folders; `index.html` must be at the top level of the repo).
2. Repo **Settings → Pages → Build and deployment → Source: "Deploy from a branch"**, branch `main`, folder `/ (root)` → **Save**.
3. After about a minute your game is live at `https://YOUR-NAME.github.io/REPO-NAME/`.

Share that link. Anyone can play on phone, tablet or desktop.

## How to play

1. Enter your name → **Create a room** (you are the host) or enter a friend's Room ID → **Join**.
2. Share the Room ID or the **invite link**.
3. Host presses **Start game** (needs 2+ players). Everyone gets a different random card.
4. Host presses **Call next number** or turns on **Auto-call**. Numbers appear on every screen.
5. Auto-mark is on by default; switch it off to tap numbers yourself (uncalled numbers can't be marked).
6. First complete row, column or diagonal wins. The host can start a **New game**.

## How it works without a backend

The **host's browser is the game server**. Players connect directly to it over WebRTC. The free public PeerJS service is used only to introduce the browsers to each other, and it needs no account. The Room ID is the host's connection ID. Each player is identified by a random ID stored in their browser.

Because of this:

- **The host must keep their tab open** (and their phone awake). If the host leaves, the room closes.
- Players who refresh or lose connection rejoin their card automatically.
- Games are not stored anywhere; closing the host's tab ends the room.
- Rarely, strict school/office networks or some mobile carriers block direct WebRTC connections. Players then see "Could not reach the host". A different network (e.g. phone hotspot) fixes it.

## Files

```
index.html        all screens
css/style.css     styling and animations
js/main.js        app controller
js/host.js        game rules/server logic (runs in the host's browser)
js/db.js          networking (PeerJS / WebRTC)
js/game.js        boards, lines, win checks
js/ui.js          rendering, confetti
js/sound.js       sound effects + voice announcer
```

Settings (min/max players) are at the top of `js/game.js`. Set `MIN_PLAYERS` to `1` to test alone.

## Testing locally

ES modules need a web server (not `file://`): run `python3 -m http.server 8080` in this folder and open `http://localhost:8080`. Open it in two browsers (or one normal + one private window) to play against yourself.
