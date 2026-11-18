# Proxy TMDB su Cloudflare Workers (gratuito)

Questo Worker custodisce la tua chiave API TMDB sul server di Cloudflare, così chi usa **Film Finder** (da APK o Web App) non deve registrarsi su TMDB né inserire alcuna chiave.

## Come attivarlo in 3 minuti

1. Crea un account gratuito su [dash.cloudflare.com](https://dash.cloudflare.com).
2. Nel menu a sinistra vai su **Workers & Pages** → **Create** → **Create Worker**.
3. Dai un nome (es. `film-finder-tmdb`) e premi **Deploy**.
4. Premi **Edit code**, incolla tutto il contenuto di [`worker.js`](./worker.js) e premi **Deploy**.
5. Vai nelle impostazioni del Worker → **Settings** → **Variables and Secrets** → **+ Add**:
   - **Type:** `Secret`
   - **Variable name:** `TMDB_API_KEY`
   - **Value:** incolla la tua chiave API TMDB (v3 auth) e salva.
6. Copia l'URL del tuo Worker (es. `https://film-finder-tmdb.tuo-nome.workers.dev`).

## Collegarlo all'app (Web + APK)

Una volta ottenuto l'URL del Worker:
- **Per l'APK (EAS Build):** imposta la variabile d'ambiente `EXPO_PUBLIC_TMDB_PROXY_URL` su Expo (`eas env:create`) o in `eas.json`.
- **Per la Web App (GitHub Pages):** aggiungi `EXPO_PUBLIC_TMDB_PROXY_URL` nei **Repository Secrets** (o Variables) su GitHub e passala allo step `Export Expo web app` in `.github/workflows/deploy.yml`.

Da quel momento l'app salterà automaticamente la richiesta della chiave API al primo avvio!
