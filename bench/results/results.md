# Kintsugi benchmark

18 repositories · 3 errors/warnings at HEAD · precision 100% (3 true, 0 false, 0 unlabelled)

Coverage: 40/1604 quantitative sentences checked (2.5%).

Raw-number baseline would flag 113 doc figures at HEAD (no literal twin in code or config).

Mutation recall: 100% vs baseline 0% over 6 mutations; 1 collateral flags.

Competing risks (Aalen–Johansen): of 97 claims, 62 were edited or removed before anything else happened. Real chance a claim has gone false within a year: 1.3% (naive 1 − KM says 2%); within two years 5% vs 9.8%.

Truth half-life (pooled): 97 prose claims followed, 3 turned false with their text unchanged; median not reached in 3614 days; still true after a year: 98%.

History: 16 doc-only numeric fixes by humans; 4 were on sentences Kintsugi binds; 2 were flagged before the fix.

| repo | facts | checked/quantitative | flags (tp/fp) | baseline flags | mutation | history: claims, deaths, median days |
|---|---|---|---|---|---|---|
| MQTT.js | 52 | 0/67 | 0 (0/0) | 8 | 0/0 (base 0) | 0, 0, — |
| axios | 65 | 0/96 | 0 (0/0) | 9 | 0/0 (base 0) | 1, 0, — |
| body-parser | 17 | 0/44 | 0 (0/0) | 2 | 0/0 (base 0) | 1, 0, — |
| engine.io | 0 | 0/0 | 0 (0/0) | 0 | 0/0 (base 0) | 2, 0, — |
| go-redis | 236 | 15/440 | 0 (0/0) | 10 | 3/3 (base 0) | 6, 0, — |
| gunicorn | 175 | 9/320 | 1 (1/0) | 18 | 2/2 (base 0) | 7, 0, — |
| helmet | 68 | 0/11 | 0 (0/0) | 3 | 0/0 (base 0) | 0, 0, — |
| httpx | 50 | 2/63 | 2 (2/0) | 9 | 0/0 (base 0) | 10, 2, 507 |
| ioredis | 71 | 1/76 | 0 (0/0) | 12 | 1/1 (base 0) | 3, 0, — |
| multer | 23 | 0/13 | 0 (0/0) | 2 | 0/0 (base 0) | 48, 0, — |
| node-fetch | 20 | 1/47 | 0 (0/0) | 2 | 0/0 (base 0) | 1, 0, — |
| nodemailer | 166 | 8/119 | 0 (0/0) | 5 | 0/0 (base 0) | 4, 0, — |
| pino | 16 | 1/84 | 0 (0/0) | 15 | 0/0 (base 0) | 1, 0, — |
| requests | 51 | 2/78 | 0 (0/0) | 7 | 0/0 (base 0) | 11, 1, — |
| session | 43 | 0/14 | 0 (0/0) | 1 | 0/0 (base 0) | 0, 0, — |
| uvicorn | 110 | 1/71 | 0 (0/0) | 7 | 0/0 (base 0) | 2, 0, — |
| viper | 102 | 0/10 | 0 (0/0) | 0 | 0/0 (base 0) | 0, 0, — |
| ws | 18 | 0/51 | 0 (0/0) | 3 | 0/0 (base 0) | 0, 0, — |
