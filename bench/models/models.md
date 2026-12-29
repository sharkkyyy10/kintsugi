# Kintsugi model benchmark

| model | asked | raw accuracy | healed accuracy | wrong answers healed | fossils / confusions / fabrications | tokens in / out |
|---|---|---|---|---|---|---|
| m1 | 189 | 12.2% | 22.2% | 25% | 0 / 8 / 12 | 8666 / 3541 |
| m2 | 189 | 23.8% | 40.2% | 30.1% | 0 / 14 / 19 | 12258 / 3794 |
| m3 | 189 | 22.2% | 48.7% | 50.5% | 0 / 19 / 34 | 9107 / 4720 |

Snowballing (branching process over checkable sentences; ρ = P(crack after crack) − P(crack after clean), expected cascade 1 / (1 − ρ)):

| model | p0 | p1 | ρ | expected cascade |
|---|---|---|---|---|
| m1 | n/a | 100% | n/a | n/a |
| m2 | 63.6% | 84.6% | 0.210 | 1.27 |
| m3 | 50% | 87.3% | 0.373 | 1.59 |

Top phantom names: `updates.open-pull-requests-limit` (2 models), `body.validations.min_length` (2 models), `broker_transport_options.wait_time_seconds` (2 models), `DefaultCSRFConfig.TokenLength` (2 models), `DefaultRateLimiterMemoryStoreConfig.ExpiresIn` (2 models), `licenses.confidence-threshold` (2 models), `MULTI_DB_DEFAULTS.gracePeriod` (2 models), `MULTI_DB_DEFAULTS.healthCheck.numProbes` (2 models), `transport_option.connect_timeout` (2 models), `circuitBreaker.minRequestCount` (1 models)
