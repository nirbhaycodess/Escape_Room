# Horror 4v1

Three.js client and Node.js WebSocket server for a 1 Ghost vs 4 Survivors game.

## Local development

```powershell
cd server
npm install
npm run dev

cd ../client
npm install
npm run dev
```

For a deployed server, create `client/.env` with:

```env
VITE_WS_URL=wss://your-service.onrender.com
```
