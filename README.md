# ORBIT – The Explorer's Guardian Angel

Practice project on the Nuit de l'Info 2018 challenge: digital assistance for an explorer alone in the Namib desert.

## Run it (locally or on the VPS)
```bash
cp .env.example .env      # then change the secrets
docker compose up -d --build
```
- Explorer app: `https://<DOMAIN>/`
- Star Command (HQ): `https://<DOMAIN>/hq/`
- API: `https://<DOMAIN>/api/health`

On the VPS: point a DNS A record at the server, set `DOMAIN` in `.env`, and open ports 80 and 443. Caddy gets the HTTPS certificate on its own. HTTPS is required for phone sensors.

## Services
| Service | Role |
|---|---|
| `caddy` | HTTPS, serves `explorer/dist` and `hq/dist`, proxies `/api` and `/socket.io` |
| `api` | Fastify + Socket.IO + vigilance engine (TypeScript) |
| `db` | PostgreSQL 16 |
| `sim` | Moves robot QrX16 when dispatched; CH2019 patrols camp and spots snakes |

## Vigilance engine
Every 5 s the server computes a 0–100 score from immobility, gait irregularity, reaction time vs. the explorer's own baseline, heat index (live Open-Meteo weather) and overdue tasks. Silence (no data) forces it to 25.

Escalation: score < 70 → nudge · < 50 → "Stéphane, ça va ?" · no answer → HQ alarm · still none → QrX16 auto-dispatched. Shorten the timings in `.env` for demos.

## Main API
| Method | Path | |
|---|---|---|
| POST | `/api/telemetry` | `{lat, lon, motion, cadence, cadenceVar, reactionMs, battery}` |
| GET | `/api/explorer/state` | score, level, phase, factors |
| POST | `/api/explorer/ok` · `/api/sos` | explorer answers / SOS |
| GET | `/api/weather` | live Namib weather + 5-day forecast |
| GET/POST | `/api/trips` · `/api/trips/:id/packlist` · `/verdict` · `/depart` | trip planning |
| POST | `/api/packlist/scan` | `{tripId, code}` from QR scan |
| POST | `/api/gear/:id/battery` | `{battery}` 0..1 |
| GET/POST | `/api/tasks` · `/api/tasks/:id/done` | mission routines |
| GET | `/api/alerts` · `/api/blackbox?minutes=30` | alert feed, replay |
| POST | `/api/hq/ping` · `/api/hq/dispatch` · `/api/alerts/:id/ack` | HQ actions (`x-hq-token` if `HQ_TOKEN` set) |

Socket events: `state:update`, `telemetry:update`, `alert:raised`, `explorer:nudge`, `explorer:prompt`, `explorer:ok`, `dispatch`, `robot:position`, `packlist:update`. Connect with `auth: { role: 'explorer' | 'hq', token }`.
