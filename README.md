# Fayez Chess

The game supports the original local two-player mode and private online rooms. A single Node.js process serves the original page and the Socket.IO game server.

## Run locally

From the repository root:

```sh
cd chess
npm ci
npm start
```

Open http://localhost:3000 in two tabs. Use **Online Multiplayer → Create Room** in one tab and the invitation link or room code in the other. Use separate tabs or browser profiles for the two seats. Run `npm test` from `chess` to run the multiplayer integration tests.

The server reads `PORT` (default `3000`). Render sets it automatically. The health endpoint is `GET /health`. The game requires no API keys or database.

## Deploy to Render

1. Push the updated branch to [fayez2011/FAYEZCHESS](https://github.com/fayez2011/FAYEZCHESS).
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint**.
3. Connect GitHub if prompted and grant Render access to **fayez2011/FAYEZCHESS**. Select that repository and the branch containing the root `render.yaml`.
4. Choose a Blueprint name, review that the web service is on the **Free** plan, and deploy.
5. Wait for the service to become live. Open its `.onrender.com` URL and check that `/health` returns `{"status":"ok"}`.
6. Open the deployed game in two separate browser sessions, create a room, join with the invitation link, and verify both clients receive the same moves, clocks, and result. Refresh one client and verify it resumes its seat.
7. Point the Fayez Chess Play button on Fayez Arcade to the verified Render service URL.

For a manual setup, choose **New → Web Service**, select the same repository and branch, set root directory to `chess`, build command to `npm ci --omit=dev`, start command to `npm start`, plan to **Free**, health check to `/health`, and set `NODE_ENV=production` and `NODE_VERSION=24.15.0`.

## Room behavior

Clocks start when the second player joins and keep running through disconnects. A player can resume their seat in the same tab for ten minutes. Rematches require both players and switch colors. Threefold repetition and the fifty-move rule are applied automatically. Rooms are held in memory and expire after 30 minutes with no connected players. A service restart or deploy clears rooms. Free Render services can take roughly a minute to wake up after idling.

Time controls with a plus sign add the indicated number of seconds after each move, similar to [Lichess increment controls](https://lichess.org/forum/general-chess-discussion/time-control-3). See [Render's free instance limits](https://render.com/docs/free) and [Blueprint setup](https://render.com/docs/infrastructure-as-code).
