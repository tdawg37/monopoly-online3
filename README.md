# Monopoly Online (private game)

Real-time multiplayer Monopoly for 2–6 players. The server is the referee: every
roll, payment and rule check happens there, so nobody can cheat from their browser.

## Run it

Needs Node.js 18 or newer (https://nodejs.org).

```bash
npm install
npm start
```

Open http://localhost:3000, enter your name and click **Create game**. Send
friends the invite link (or the 5-letter code). The host clicks **Start game**
once everyone's in.

### Letting friends connect

- **Same Wi-Fi:** friends open `http://<your-computer's-local-IP>:3000`
  (find it with `ipconfig` on Windows or `ipconfig getifaddr en0` on Mac).
- **Over the internet, from your machine:** run a free tunnel such as
  `npx cloudflared tunnel --url http://localhost:3000` and share the URL it prints.
- **Always-on hosting:** push this folder to GitHub and create a free Web
  Service on Render (render.com): build command `npm install`, start command
  `npm start`. Railway and Fly.io work the same way. Only people with the
  link and a game code can join.

Set the `PORT` environment variable to use a port other than 3000.

## What's included

- Lobby with room codes, invite links, and host-controlled start
- Character picker: Ancient Greece, Naruto, One Piece, Dior Sauvage and Yerba Madre
  pieces (each one can only be taken once), or upload your own picture
- Animated pieces that walk square by square, tumbling dice, floating money
  changes, card flips, and a Board size slider (saved per browser)
- Rent challenges (host can switch off in the lobby): when you owe rent, pay it
  or challenge the owner to a random mini-game, double or nothing. Ten games:
  Rock Paper Scissors, Coin Flip, Dice Duel, Quick Draw, Math Race, Tug of War,
  Balloon Pump, Stop the Meter, Memory Arrows and Perfect 5 Seconds. Space bar
  and arrow keys work too. Three ties in a row calls it off at normal rent.
- Sound effects for everyone (🔊 button to mute): `public/sounds/house.mp3` when a
  house or hotel is built, `buy.mp3` when a property is bought after landing on it,
  and `trade.mp3` when a trade is proposed. Replace a file to change its sound.
- Dice with doubles (3 doubles = Jail), passing GO for $200
- Buying, or auctioning if the player declines (12-second auction clock that
  resets on each bid)
- Rent: double for a full color set, houses/hotels, railroads, and utilities (4×/10×)
- Building and selling evenly across a set, mortgaging and unmortgaging (10% interest)
- Jail: roll doubles, pay $50, or use a Get Out of Jail Free card; forced
  $50 after three failed tries
- Full Chance and Community Chest decks
- Trading properties, cash and jail cards, with accept/reject/cancel
- Debt and bankruptcy: assets go to the creditor, or back to the bank
- Reconnect: refresh or rejoin with the same link and you keep your seat
- The host can remove an offline player so the game doesn't stall
- Chat, game log, title deeds (click any space), net worth display

## Files

- `server.js`: game engine and multiplayer server (Express + Socket.io)
- `public/board.js`: board spaces, rents, cards and the character list, shared by
  server and client. Edit this to rename streets, change prices or add characters.
- `public/client.js`, `public/index.html`, `public/style.css`: the browser UI

Games are kept in memory. Restarting the server ends any games in progress,
and games that sit idle with nobody connected for 6 hours are cleared.
