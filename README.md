# Valorant SQL Playground

Browser-based SQL playground over pro Valorant match data (`data/NewVLRDataRaw.csv`), powered by DuckDB-WASM.

```
python -m http.server 8123
```

Open http://localhost:8123. Tables: `games` (one row per map) and `team_games` (one row per team per map). Includes 13 graded challenges and example queries.
