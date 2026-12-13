# Decision matrix

Partial cost coverage. Excluded 1 archived attempt(s) with unknown usage. No cost recommendation.

Original input revision retained. Final runner revision 85fc73c0159b41f69ab65ae717fe86e0fe614134.

Mode legacy · wall time 8951.0s including pauses · summed participant time 16154.12s

Started 2026-12-13T15:07:33+00:00 · OpenAI · codex-cli 0.177.4 · bf774c82d9a074c63866ed3b525249d96d791c13

All settings use the same cases and inputs. Each case counts equally. A pass requires 80 points and every critical check. Totals include failed answers. USD per pass divides the total by the number of passes. Critical misses count failed critical checks. Reads count confirmed skill reads. A dash means unavailable or inapplicable.

## Matched results

| Suite | Condition | Tier | Model | Effort | Mean / 100 | Pass | Critical misses | Reads | Seconds | Tokens | Est. USD | USD per pass |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| define-task | Plain | lightweight | gpt-6-luna | low | 70.0 | 1/4 | 6 | — | 41.58 | 106918 | 0.00509580 | 0.00509580 |
| define-task | Plain | lightweight | gpt-6-luna | medium | 81.2 | 3/4 | 4 | — | 74.25 | 117718 | 0.00410628 | 0.00136876 |
| define-task | Plain | lightweight | gpt-6-luna | high | 90.0 | 3/4 | 2 | — | 123.66 | 129761 | 0.00863610 | 0.00287870 |
| define-task | Plain | standard | gpt-6.1-terra | low | 90.0 | 3/4 | 2 | — | 48.07 | 134066 | 0.02359000 | 0.00786333 |
| define-task | Plain | standard | gpt-6.1-terra | medium | 90.0 | 3/4 | 2 | — | 64.16 | 146478 | 0.03620200 | 0.01206733 |
| define-task | Plain | standard | gpt-6.1-terra | high | 90.0 | 3/4 | 2 | — | 59.90 | 152996 | 0.03642720 | 0.01214240 |
| define-task | Plain | advanced | gpt-6.2-sol | low | 90.0 | 3/4 | 2 | — | 54.14 | 167370 | 0.14074480 | 0.04691493 |
| define-task | Plain | advanced | gpt-6.2-sol | medium | 90.0 | 3/4 | 2 | — | 65.59 | 169980 | 0.12089600 | 0.04029867 |
| define-task | Plain | advanced | gpt-6.2-sol | high | 90.0 | 3/4 | 2 | — | 87.44 | 232848 | — | — |
| define-task | Plain | frontier | gpt-6.3-astra | low | 90.0 | 3/4 | 2 | — | 53.25 | 118944 | 0.34949120 | 0.11649707 |
| define-task | Plain | frontier | gpt-6.3-astra | medium | 92.5 | 3/4 | 2 | — | 52.48 | 119738 | 0.15546560 | 0.05182187 |
| define-task | Plain | frontier | gpt-6.3-astra | high | 92.5 | 3/4 | 2 | — | 68.43 | 132904 | 0.30483200 | 0.10161067 |
| define-task | Rules | lightweight | gpt-6-luna | low | 68.8 | 1/4 | 5 | — | 51.32 | 150226 | 0.00682644 | 0.00682644 |
| define-task | Rules | lightweight | gpt-6-luna | medium | 75.0 | 3/4 | 5 | — | 82.47 | 171590 | 0.00689420 | 0.00229807 |
| define-task | Rules | lightweight | gpt-6-luna | high | 82.5 | 2/4 | 4 | — | 155.71 | 245048 | — | — |
| define-task | Rules | standard | gpt-6.1-terra | low | 92.5 | 3/4 | 2 | — | 48.11 | 178354 | 0.04570040 | 0.01523347 |
| define-task | Rules | standard | gpt-6.1-terra | medium | 92.5 | 3/4 | 2 | — | 53.30 | 186223 | 0.04830620 | 0.01610207 |
| define-task | Rules | standard | gpt-6.1-terra | high | 92.5 | 3/4 | 2 | — | 70.62 | 229237 | 0.07418180 | 0.02472727 |
| define-task | Rules | advanced | gpt-6.2-sol | low | 92.5 | 3/4 | 2 | — | 54.23 | 219953 | 0.11065000 | 0.03688333 |
| define-task | Rules | advanced | gpt-6.2-sol | medium | 92.5 | 3/4 | 2 | — | 82.78 | 337850 | — | — |
| define-task | Rules | advanced | gpt-6.2-sol | high | 100.0 | 4/4 | 0 | — | 129.15 | 456500 | — | — |
| define-task | Rules | frontier | gpt-6.3-astra | low | 92.5 | 3/4 | 2 | — | 70.49 | 212664 | 0.41536640 | 0.13845547 |
| define-task | Rules | frontier | gpt-6.3-astra | medium | 92.5 | 3/4 | 2 | — | 80.62 | 221027 | 0.46445920 | 0.15481973 |
| define-task | Rules | frontier | gpt-6.3-astra | high | 92.5 | 3/4 | 2 | — | 84.00 | 240723 | 0.44930400 | 0.14976800 |
| define-task | Rules + skill | lightweight | gpt-6-luna | low | 78.8 | 2/4 | 4 | 4 | 56.92 | 140254 | 0.00571452 | 0.00285726 |
| define-task | Rules + skill | lightweight | gpt-6-luna | medium | 87.5 | 3/4 | 3 | 4 | 78.63 | 141294 | 0.00525444 | 0.00175148 |
| define-task | Rules + skill | lightweight | gpt-6-luna | high | 92.5 | 3/4 | 2 | 4 | 151.29 | 183440 | 0.01065776 | 0.00355259 |
| define-task | Rules + skill | standard | gpt-6.1-terra | low | 100.0 | 4/4 | 0 | 4 | 55.72 | 177422 | 0.04670600 | 0.01167650 |
| define-task | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 4/4 | 0 | 4 | 52.77 | 179585 | 0.04745220 | 0.01186305 |
| define-task | Rules + skill | standard | gpt-6.1-terra | high | 100.0 | 4/4 | 0 | 4 | 63.89 | 203257 | 0.05984420 | 0.01496105 |
| define-task | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 4/4 | 0 | 4 | 54.86 | 237700 | 0.24630560 | 0.06157640 |
| define-task | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 4/4 | 0 | 4 | 60.63 | 237537 | 0.13349960 | 0.03337490 |
| define-task | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 4/4 | 0 | 4 | 74.03 | 250843 | 0.17110680 | 0.04277670 |
| define-task | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 4/4 | 0 | 4 | 72.39 | 237256 | 0.59857280 | 0.14964320 |
| define-task | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 4/4 | 0 | 4 | 77.66 | 257659 | 0.48398560 | 0.12099640 |
| define-task | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 4/4 | 0 | 4 | 86.99 | 270927 | 0.52100320 | 0.13025080 |
| design-test-cases | Plain | lightweight | gpt-6-luna | low | 42.5 | 0/2 | 5 | — | 18.15 | 53549 | 0.00258914 | — |
| design-test-cases | Plain | lightweight | gpt-6-luna | medium | 100.0 | 2/2 | 0 | — | 43.07 | 63735 | 0.00233038 | 0.00116519 |
| design-test-cases | Plain | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | — | 56.23 | 55640 | 0.00451240 | 0.00225620 |
| design-test-cases | Plain | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 16.77 | 56844 | 0.01061280 | 0.00530640 |
| design-test-cases | Plain | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 24.66 | 57401 | 0.01249540 | 0.00624770 |
| design-test-cases | Plain | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 33.56 | 78294 | 0.01609320 | 0.00804660 |
| design-test-cases | Plain | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 19.32 | 65700 | 0.05397760 | 0.02698880 |
| design-test-cases | Plain | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 32.50 | 90772 | 0.02715840 | 0.01357920 |
| design-test-cases | Plain | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 36.82 | 90407 | 0.06240440 | 0.03120220 |
| design-test-cases | Plain | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 26.33 | 54188 | 0.12314240 | 0.06157120 |
| design-test-cases | Plain | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 24.55 | 54891 | 0.07065440 | 0.03532720 |
| design-test-cases | Plain | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 29.47 | 55363 | 0.08966880 | 0.04483440 |
| design-test-cases | Rules | lightweight | gpt-6-luna | low | 52.5 | 0/2 | 3 | — | 18.65 | 58123 | 0.00277550 | — |
| design-test-cases | Rules | lightweight | gpt-6-luna | medium | 100.0 | 2/2 | 0 | — | 35.85 | 61041 | 0.00253794 | 0.00126897 |
| design-test-cases | Rules | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | — | 47.23 | 62374 | 0.00333132 | 0.00166566 |
| design-test-cases | Rules | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 23.42 | 73978 | 0.01546200 | 0.00773100 |
| design-test-cases | Rules | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 31.25 | 108076 | 0.02205680 | 0.01102840 |
| design-test-cases | Rules | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 35.95 | 118550 | 0.03823160 | 0.01911580 |
| design-test-cases | Rules | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 24.20 | 92125 | 0.07538600 | 0.03769300 |
| design-test-cases | Rules | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 35.76 | 128356 | 0.06862880 | 0.03431440 |
| design-test-cases | Rules | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 37.24 | 115732 | 0.08391840 | 0.04195920 |
| design-test-cases | Rules | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 36.91 | 106566 | 0.25131200 | 0.12565600 |
| design-test-cases | Rules | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 35.28 | 106048 | 0.16366080 | 0.08183040 |
| design-test-cases | Rules | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 39.86 | 122654 | 0.25560640 | 0.12780320 |
| design-test-cases | Rules + skill | lightweight | gpt-6-luna | low | 57.5 | 0/2 | 5 | 2 | 23.91 | 64565 | 0.00578778 | — |
| design-test-cases | Rules + skill | lightweight | gpt-6-luna | medium | 100.0 | 2/2 | 0 | 2 | 38.01 | 66129 | 0.00296138 | 0.00148069 |
| design-test-cases | Rules + skill | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | 2 | 55.38 | 79524 | 0.00448592 | 0.00224296 |
| design-test-cases | Rules + skill | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | 2 | 23.02 | 67621 | 0.01652500 | 0.00826250 |
| design-test-cases | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | 2 | 22.57 | 67276 | 0.01914240 | 0.00957120 |
| design-test-cases | Rules + skill | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | 2 | 25.17 | 67656 | 0.02002880 | 0.01001440 |
| design-test-cases | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | 2 | 27.04 | 109265 | 0.08647560 | 0.04323780 |
| design-test-cases | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | 2 | 30.38 | 144518 | 0.06828080 | 0.03414040 |
| design-test-cases | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | 2 | 33.01 | 115256 | 0.07034880 | 0.03517440 |
| design-test-cases | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | 2 | 28.34 | 81940 | 0.19331840 | 0.09665920 |
| design-test-cases | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | 2 | 33.03 | 96865 | 0.15568800 | 0.07784400 |
| design-test-cases | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | 2 | 36.80 | 116038 | 0.30523840 | 0.15261920 |
| explore-architecture | Plain | lightweight | gpt-6-luna | low | 65.0 | 1/2 | 3 | — | 28.94 | 63463 | 0.00151158 | 0.00151158 |
| explore-architecture | Plain | lightweight | gpt-6-luna | medium | 100.0 | 2/2 | 0 | — | 35.94 | 54870 | 0.00182452 | 0.00091226 |
| explore-architecture | Plain | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | — | 43.60 | 55136 | 0.00300688 | 0.00150344 |
| explore-architecture | Plain | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 21.90 | 57747 | 0.01082140 | 0.00541070 |
| explore-architecture | Plain | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 29.98 | 68405 | 0.01334100 | 0.00667050 |
| explore-architecture | Plain | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 34.56 | 68546 | 0.01443800 | 0.00721900 |
| explore-architecture | Plain | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 27.89 | 80077 | 0.02487240 | 0.01243620 |
| explore-architecture | Plain | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 30.40 | 94401 | 0.04508840 | 0.02254420 |
| explore-architecture | Plain | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 42.07 | 108554 | 0.05856720 | 0.02928360 |
| explore-architecture | Plain | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 24.08 | 54910 | 0.18325440 | 0.09162720 |
| explore-architecture | Plain | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 23.87 | 55628 | 0.13363200 | 0.06681600 |
| explore-architecture | Plain | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 31.01 | 65720 | 0.09161600 | 0.04580800 |
| explore-architecture | Rules | lightweight | gpt-6-luna | low | 65.0 | 1/2 | 3 | — | 25.66 | 64153 | 0.00365738 | 0.00365738 |
| explore-architecture | Rules | lightweight | gpt-6-luna | medium | 85.0 | 1/2 | 1 | — | 41.93 | 76012 | 0.00276288 | 0.00276288 |
| explore-architecture | Rules | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | — | 73.07 | 96136 | 0.00506880 | 0.00253440 |
| explore-architecture | Rules | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 26.00 | 96390 | 0.02305800 | 0.01152900 |
| explore-architecture | Rules | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 32.10 | 104322 | 0.03352680 | 0.01676340 |
| explore-architecture | Rules | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 38.50 | 131618 | 0.03247400 | 0.01623700 |
| explore-architecture | Rules | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 26.94 | 105425 | 0.06286120 | 0.03143060 |
| explore-architecture | Rules | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 39.26 | 117524 | 0.06912000 | 0.03456000 |
| explore-architecture | Rules | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 52.57 | 172566 | 0.10365040 | 0.05182520 |
| explore-architecture | Rules | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 37.96 | 103963 | 0.28658400 | 0.14329200 |
| explore-architecture | Rules | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 40.62 | 102551 | 0.18020960 | 0.09010480 |
| explore-architecture | Rules | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 44.60 | 108392 | 0.19960960 | 0.09980480 |
| explore-architecture | Rules + skill | lightweight | gpt-6-luna | low | 65.0 | 1/2 | 3 | 2 | 25.89 | 71735 | 0.00336310 | 0.00336310 |
| explore-architecture | Rules + skill | lightweight | gpt-6-luna | medium | 100.0 | 2/2 | 0 | 2 | 36.51 | 69724 | 0.00277640 | 0.00138820 |
| explore-architecture | Rules + skill | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | 2 | 78.09 | 107659 | 0.00612286 | 0.00306143 |
| explore-architecture | Rules + skill | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | 2 | 24.15 | 72934 | 0.02468680 | 0.01234340 |
| explore-architecture | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | 2 | 24.37 | 73981 | 0.02285300 | 0.01142650 |
| explore-architecture | Rules + skill | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | 2 | 26.16 | 74012 | 0.02590560 | 0.01295280 |
| explore-architecture | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | 2 | 25.10 | 97767 | 0.09712440 | 0.04856220 |
| explore-architecture | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | 2 | 29.54 | 116020 | 0.08376800 | 0.04188400 |
| explore-architecture | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | 2 | 33.68 | 119220 | 0.10017760 | 0.05008880 |
| explore-architecture | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | 2 | 30.07 | 85697 | 0.38220960 | 0.19110480 |
| explore-architecture | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | 2 | 33.33 | 101919 | 0.24287840 | 0.12143920 |
| explore-architecture | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | 2 | 39.20 | 102157 | 0.35132320 | 0.17566160 |
| implement-change | Plain | lightweight | gpt-6-luna | low | 30.8 | 0/6 | 17 | — | 62.45 | 189812 | 0.00790120 | — |
| implement-change | Plain | lightweight | gpt-6-luna | medium | 54.2 | 2/6 | 10 | — | 108.90 | 192596 | 0.00608848 | 0.00304424 |
| implement-change | Plain | lightweight | gpt-6-luna | high | 90.0 | 4/6 | 2 | — | 164.81 | 185413 | 0.00872050 | 0.00218012 |
| implement-change | Plain | standard | gpt-6.1-terra | low | 92.5 | 5/6 | 1 | — | 78.61 | 221301 | 0.04702340 | 0.00940468 |
| implement-change | Plain | standard | gpt-6.1-terra | medium | 97.5 | 6/6 | 0 | — | 76.95 | 185163 | 0.03638380 | 0.00606397 |
| implement-change | Plain | standard | gpt-6.1-terra | high | 92.5 | 5/6 | 1 | — | 95.40 | 234727 | 0.05392300 | 0.01078460 |
| implement-change | Plain | advanced | gpt-6.2-sol | low | 97.5 | 6/6 | 0 | — | 66.02 | 211794 | 0.19670800 | 0.03278467 |
| implement-change | Plain | advanced | gpt-6.2-sol | medium | 97.5 | 6/6 | 0 | — | 85.53 | 286715 | 0.11593400 | 0.01932233 |
| implement-change | Plain | advanced | gpt-6.2-sol | high | 97.5 | 6/6 | 0 | — | 121.78 | 265639 | 0.15491960 | 0.02581993 |
| implement-change | Plain | frontier | gpt-6.3-astra | low | 97.5 | 6/6 | 0 | — | 73.28 | 162712 | 0.55950080 | 0.09325013 |
| implement-change | Plain | frontier | gpt-6.3-astra | medium | 97.5 | 6/6 | 0 | — | 75.46 | 164720 | 0.43652480 | 0.07275413 |
| implement-change | Plain | frontier | gpt-6.3-astra | high | 97.5 | 6/6 | 0 | — | 96.47 | 197264 | 0.32685440 | 0.05447573 |
| implement-change | Rules | lightweight | gpt-6-luna | low | 38.3 | 1/6 | 17 | — | 76.75 | 264926 | 0.00965892 | 0.00965892 |
| implement-change | Rules | lightweight | gpt-6-luna | medium | 69.2 | 2/6 | 8 | — | 132.82 | 246778 | 0.00903468 | 0.00451734 |
| implement-change | Rules | lightweight | gpt-6-luna | high | 73.3 | 4/6 | 4 | — | 198.69 | 232954 | 0.01043196 | 0.00260799 |
| implement-change | Rules | standard | gpt-6.1-terra | low | 97.5 | 6/6 | 0 | — | 83.19 | 278317 | 0.07050180 | 0.01175030 |
| implement-change | Rules | standard | gpt-6.1-terra | medium | 92.5 | 5/6 | 1 | — | 105.23 | 313583 | 0.08388700 | 0.01677740 |
| implement-change | Rules | standard | gpt-6.1-terra | high | 92.5 | 5/6 | 1 | — | 94.94 | 380477 | — | — |
| implement-change | Rules | advanced | gpt-6.2-sol | low | 100.0 | 6/6 | 0 | — | 102.99 | 450393 | — | — |
| implement-change | Rules | advanced | gpt-6.2-sol | medium | 97.5 | 6/6 | 0 | — | 136.50 | 665721 | — | — |
| implement-change | Rules | advanced | gpt-6.2-sol | high | 97.5 | 6/6 | 0 | — | 158.37 | 591584 | — | — |
| implement-change | Rules | frontier | gpt-6.3-astra | low | 97.5 | 6/6 | 0 | — | 110.79 | 349067 | 0.74599520 | 0.12433253 |
| implement-change | Rules | frontier | gpt-6.3-astra | medium | 97.5 | 6/6 | 0 | — | 120.84 | 353026 | 0.61121600 | 0.10186933 |
| implement-change | Rules | frontier | gpt-6.3-astra | high | 97.5 | 6/6 | 0 | — | 141.90 | 412471 | 0.97450080 | 0.16241680 |
| implement-change | Rules + skill | lightweight | gpt-6-luna | low | 48.3 | 1/6 | 12 | 6 | 79.51 | 253328 | 0.00988792 | 0.00988792 |
| implement-change | Rules + skill | lightweight | gpt-6-luna | medium | 52.5 | 2/6 | 11 | 4 | 144.35 | 253590 | 0.01096220 | 0.00548110 |
| implement-change | Rules + skill | lightweight | gpt-6-luna | high | 69.2 | 3/6 | 6 | 4 | 255.17 | 282116 | 0.01623848 | 0.00541283 |
| implement-change | Rules + skill | standard | gpt-6.1-terra | low | 97.5 | 6/6 | 0 | 6 | 73.39 | 224232 | 0.05297680 | 0.00882947 |
| implement-change | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 6/6 | 0 | 6 | 81.35 | 268678 | 0.06724200 | 0.01120700 |
| implement-change | Rules + skill | standard | gpt-6.1-terra | high | 97.5 | 6/6 | 0 | 6 | 88.22 | 271015 | 0.07112940 | 0.01185490 |
| implement-change | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 6/6 | 0 | 6 | 77.84 | 323725 | 0.30297640 | 0.05049607 |
| implement-change | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 6/6 | 0 | 6 | 98.22 | 395657 | 0.24186120 | 0.04031020 |
| implement-change | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 6/6 | 0 | 6 | 135.11 | 444186 | — | — |
| implement-change | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 6/6 | 0 | 6 | 111.12 | 362091 | 0.68757600 | 0.11459600 |
| implement-change | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 6/6 | 0 | 6 | 115.03 | 387592 | 0.63800960 | 0.10633493 |
| implement-change | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 6/6 | 0 | 6 | 138.04 | 435300 | 0.82318720 | 0.13719787 |
| research-topic | Plain | lightweight | gpt-6-luna | low | 77.5 | 2/4 | 5 | — | 46.70 | 117544 | 0.00297232 | 0.00148616 |
| research-topic | Plain | lightweight | gpt-6-luna | medium | 97.5 | 4/4 | 0 | — | 56.84 | 108088 | 0.00334840 | 0.00083710 |
| research-topic | Plain | lightweight | gpt-6-luna | high | 96.2 | 3/4 | 1 | — | 90.86 | 119373 | 0.00528962 | 0.00176321 |
| research-topic | Plain | standard | gpt-6.1-terra | low | 97.5 | 4/4 | 0 | — | 47.26 | 125977 | 0.02229940 | 0.00557485 |
| research-topic | Plain | standard | gpt-6.1-terra | medium | 93.8 | 3/4 | 1 | — | 62.87 | 157785 | 0.03199300 | 0.01066433 |
| research-topic | Plain | standard | gpt-6.1-terra | high | 96.2 | 3/4 | 1 | — | 61.31 | 146160 | 0.02914960 | 0.00971653 |
| research-topic | Plain | advanced | gpt-6.2-sol | low | 96.2 | 3/4 | 1 | — | 48.88 | 145094 | 0.10527600 | 0.03509200 |
| research-topic | Plain | advanced | gpt-6.2-sol | medium | 97.5 | 4/4 | 0 | — | 60.86 | 161638 | 0.09150800 | 0.02287700 |
| research-topic | Plain | advanced | gpt-6.2-sol | high | 96.2 | 3/4 | 1 | — | 76.99 | 170430 | 0.14086640 | 0.04695547 |
| research-topic | Plain | frontier | gpt-6.3-astra | low | 100.0 | 4/4 | 0 | — | 49.91 | 109010 | 0.25309120 | 0.06327280 |
| research-topic | Plain | frontier | gpt-6.3-astra | medium | 100.0 | 4/4 | 0 | — | 49.61 | 110245 | 0.28800160 | 0.07200040 |
| research-topic | Plain | frontier | gpt-6.3-astra | high | 100.0 | 4/4 | 0 | — | 56.75 | 121243 | 0.36991840 | 0.09247960 |
| research-topic | Rules | lightweight | gpt-6-luna | low | 91.2 | 2/4 | 2 | — | 53.75 | 141113 | 0.00515522 | 0.00257761 |
| research-topic | Rules | lightweight | gpt-6-luna | medium | 100.0 | 4/4 | 0 | — | 72.61 | 166448 | 0.00570112 | 0.00142528 |
| research-topic | Rules | lightweight | gpt-6-luna | high | 95.0 | 3/4 | 1 | — | 130.66 | 189801 | 0.01004050 | 0.00334683 |
| research-topic | Rules | standard | gpt-6.1-terra | low | 96.2 | 3/4 | 1 | — | 45.57 | 146651 | 0.03758300 | 0.01252767 |
| research-topic | Rules | standard | gpt-6.1-terra | medium | 100.0 | 4/4 | 0 | — | 61.44 | 179680 | 0.05139440 | 0.01284860 |
| research-topic | Rules | standard | gpt-6.1-terra | high | 93.8 | 3/4 | 1 | — | 71.21 | 163257 | 0.04572420 | 0.01524140 |
| research-topic | Rules | advanced | gpt-6.2-sol | low | 96.2 | 3/4 | 1 | — | 58.95 | 199859 | 0.10410200 | 0.03470067 |
| research-topic | Rules | advanced | gpt-6.2-sol | medium | 97.5 | 4/4 | 0 | — | 66.29 | 189653 | 0.13299720 | 0.03324930 |
| research-topic | Rules | advanced | gpt-6.2-sol | high | 97.5 | 4/4 | 0 | — | 101.80 | 270741 | 0.17262600 | 0.04315650 |
| research-topic | Rules | frontier | gpt-6.3-astra | low | 100.0 | 4/4 | 0 | — | 60.31 | 131717 | 0.30888480 | 0.07722120 |
| research-topic | Rules | frontier | gpt-6.3-astra | medium | 100.0 | 4/4 | 0 | — | 58.69 | 136768 | 0.24320640 | 0.06080160 |
| research-topic | Rules | frontier | gpt-6.3-astra | high | 100.0 | 4/4 | 0 | — | 69.98 | 163932 | 0.43820800 | 0.10955200 |
| research-topic | Rules + skill | lightweight | gpt-6-luna | low | 65.0 | 2/4 | 5 | 3 | 65.00 | 156853 | 0.00585242 | 0.00292621 |
| research-topic | Rules + skill | lightweight | gpt-6-luna | medium | 75.0 | 3/4 | 4 | 4 | 68.99 | 157133 | 0.00581866 | 0.00193955 |
| research-topic | Rules + skill | lightweight | gpt-6-luna | high | 70.0 | 2/4 | 3 | 4 | 98.96 | 164473 | 0.00628954 | 0.00314477 |
| research-topic | Rules + skill | standard | gpt-6.1-terra | low | 97.5 | 4/4 | 0 | 4 | 47.08 | 140274 | 0.03274760 | 0.00818690 |
| research-topic | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 4/4 | 0 | 4 | 61.53 | 155302 | 0.03606200 | 0.00901550 |
| research-topic | Rules + skill | standard | gpt-6.1-terra | high | 100.0 | 4/4 | 0 | 4 | 59.09 | 144428 | 0.03848640 | 0.00962160 |
| research-topic | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 4/4 | 0 | 4 | 49.96 | 165283 | 0.14008120 | 0.03502030 |
| research-topic | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 4/4 | 0 | 4 | 57.29 | 165726 | 0.07322480 | 0.01830620 |
| research-topic | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 4/4 | 0 | 4 | 64.98 | 181864 | 0.11526720 | 0.02881680 |
| research-topic | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 4/4 | 0 | 4 | 54.77 | 137611 | 0.30157920 | 0.07539480 |
| research-topic | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 4/4 | 0 | 4 | 54.99 | 125489 | 0.34398880 | 0.08599720 |
| research-topic | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 4/4 | 0 | 4 | 66.12 | 154551 | 0.32030560 | 0.08007640 |
| review-change | Plain | lightweight | gpt-6-luna | low | 35.0 | 0/2 | 4 | — | 19.23 | 53708 | 0.00198200 | — |
| review-change | Plain | lightweight | gpt-6-luna | medium | 75.0 | 1/2 | 1 | — | 38.86 | 54864 | 0.00187640 | 0.00187640 |
| review-change | Plain | lightweight | gpt-6-luna | high | 95.0 | 2/2 | 0 | — | 66.02 | 57108 | 0.00399424 | 0.00199712 |
| review-change | Plain | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 28.71 | 67766 | 0.01402120 | 0.00701060 |
| review-change | Plain | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 32.49 | 58309 | 0.01261620 | 0.00630810 |
| review-change | Plain | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 32.75 | 87519 | 0.02522700 | 0.01261350 |
| review-change | Plain | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 22.77 | 67116 | 0.02521280 | 0.01260640 |
| review-change | Plain | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 35.11 | 97371 | 0.03871160 | 0.01935580 |
| review-change | Plain | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 39.06 | 91837 | 0.05765800 | 0.02882900 |
| review-change | Plain | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 24.98 | 55099 | 0.25229280 | 0.12614640 |
| review-change | Plain | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 29.79 | 54812 | 0.07449600 | 0.03724800 |
| review-change | Plain | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 28.93 | 55508 | 0.08443520 | 0.04221760 |
| review-change | Rules | lightweight | gpt-6-luna | low | 40.0 | 0/2 | 4 | — | 25.45 | 62402 | 0.00299292 | — |
| review-change | Rules | lightweight | gpt-6-luna | medium | 80.0 | 1/2 | 1 | — | 43.13 | 74670 | 0.00284676 | 0.00284676 |
| review-change | Rules | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | — | 58.98 | 83241 | 0.00438474 | 0.00219237 |
| review-change | Rules | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 21.99 | 77330 | 0.01737720 | 0.00868860 |
| review-change | Rules | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 33.76 | 107059 | 0.02391420 | 0.01195710 |
| review-change | Rules | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 32.49 | 108853 | 0.03413300 | 0.01706650 |
| review-change | Rules | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 36.26 | 151971 | 0.08455160 | 0.04227580 |
| review-change | Rules | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 51.18 | 185476 | — | — |
| review-change | Rules | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 54.82 | 184739 | — | — |
| review-change | Rules | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 46.49 | 121775 | 0.19579360 | 0.09789680 |
| review-change | Rules | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 41.28 | 114468 | 0.29884160 | 0.14942080 |
| review-change | Rules | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 53.27 | 149169 | 0.22919200 | 0.11459600 |
| review-change | Rules + skill | lightweight | gpt-6-luna | low | 52.5 | 0/2 | 3 | 2 | 24.86 | 65934 | 0.00293260 | — |
| review-change | Rules + skill | lightweight | gpt-6-luna | medium | 60.0 | 1/2 | 2 | 2 | 32.02 | 65586 | 0.00222724 | 0.00222724 |
| review-change | Rules + skill | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | 2 | 68.50 | 84110 | 0.00374916 | 0.00187458 |
| review-change | Rules + skill | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | 2 | 25.77 | 68174 | 0.01764120 | 0.00882060 |
| review-change | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | 2 | 32.38 | 98903 | 0.02517500 | 0.01258750 |
| review-change | Rules + skill | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | 2 | 25.95 | 71364 | 0.02076720 | 0.01038360 |
| review-change | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | 2 | 34.26 | 131885 | 0.08217480 | 0.04108740 |
| review-change | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | 2 | 46.71 | 172176 | 0.07714240 | 0.03857120 |
| review-change | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | 2 | 47.32 | 138609 | 0.09060680 | 0.04530340 |
| review-change | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | 2 | 33.62 | 100668 | 0.28855680 | 0.14427840 |
| review-change | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | 2 | 42.47 | 135581 | 0.21890080 | 0.10945040 |
| review-change | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | 2 | 52.45 | 146335 | 0.29318240 | 0.14659120 |
| rules | Plain | lightweight | gpt-6-luna | low | 60.8 | 1/6 | 12 | — | 56.02 | 178771 | 0.00464582 | 0.00464582 |
| rules | Plain | lightweight | gpt-6-luna | medium | 78.3 | 4/6 | 6 | — | 93.63 | 171627 | 0.00533046 | 0.00133262 |
| rules | Plain | lightweight | gpt-6-luna | high | 78.3 | 4/6 | 6 | — | 161.75 | 197408 | 0.00886000 | 0.00221500 |
| rules | Plain | standard | gpt-6.1-terra | low | 90.8 | 4/6 | 3 | — | 67.30 | 191399 | 0.03241980 | 0.00810495 |
| rules | Plain | standard | gpt-6.1-terra | medium | 90.0 | 4/6 | 3 | — | 83.51 | 174096 | 0.03595920 | 0.00898980 |
| rules | Plain | standard | gpt-6.1-terra | high | 92.5 | 4/6 | 2 | — | 90.20 | 193520 | 0.05022160 | 0.01255540 |
| rules | Plain | advanced | gpt-6.2-sol | low | 90.8 | 4/6 | 3 | — | 75.70 | 222947 | 0.11058200 | 0.02764550 |
| rules | Plain | advanced | gpt-6.2-sol | medium | 90.0 | 4/6 | 3 | — | 94.62 | 270303 | 0.18031960 | 0.04507990 |
| rules | Plain | advanced | gpt-6.2-sol | high | 91.7 | 4/6 | 2 | — | 126.80 | 273608 | 0.20973600 | 0.05243400 |
| rules | Plain | frontier | gpt-6.3-astra | low | 95.0 | 5/6 | 1 | — | 73.41 | 163348 | 0.48698240 | 0.09739648 |
| rules | Plain | frontier | gpt-6.3-astra | medium | 92.5 | 4/6 | 2 | — | 83.29 | 174805 | 0.25289760 | 0.06322440 |
| rules | Plain | frontier | gpt-6.3-astra | high | 95.0 | 5/6 | 1 | — | 84.26 | 178393 | 0.31585440 | 0.06317088 |
| rules | Rules | lightweight | gpt-6-luna | low | 70.8 | 2/6 | 9 | — | 66.91 | 198347 | 0.00772062 | 0.00386031 |
| rules | Rules | lightweight | gpt-6-luna | medium | 80.0 | 4/6 | 6 | — | 100.19 | 225162 | 0.00842652 | 0.00210663 |
| rules | Rules | lightweight | gpt-6-luna | high | 83.3 | 5/6 | 5 | — | 169.90 | 261369 | 0.01255458 | 0.00251092 |
| rules | Rules | standard | gpt-6.1-terra | low | 100.0 | 6/6 | 0 | — | 85.84 | 264891 | 0.06308940 | 0.01051490 |
| rules | Rules | standard | gpt-6.1-terra | medium | 100.0 | 6/6 | 0 | — | 81.00 | 294758 | 0.07640360 | 0.01273393 |
| rules | Rules | standard | gpt-6.1-terra | high | 100.0 | 6/6 | 0 | — | 97.92 | 409739 | 0.11603500 | 0.01933917 |
| rules | Rules | advanced | gpt-6.2-sol | low | 100.0 | 6/6 | 0 | — | 76.61 | 320730 | 0.18475120 | 0.03079187 |
| rules | Rules | advanced | gpt-6.2-sol | medium | 100.0 | 6/6 | 0 | — | 94.19 | 390048 | — | — |
| rules | Rules | advanced | gpt-6.2-sol | high | 100.0 | 6/6 | 0 | — | 114.30 | 404407 | 0.26392760 | 0.04398793 |
| rules | Rules | frontier | gpt-6.3-astra | low | 100.0 | 6/6 | 0 | — | 94.76 | 270516 | 0.63901440 | 0.10650240 |
| rules | Rules | frontier | gpt-6.3-astra | medium | 100.0 | 6/6 | 0 | — | 94.66 | 249049 | 0.47094560 | 0.07849093 |
| rules | Rules | frontier | gpt-6.3-astra | high | 100.0 | 6/6 | 0 | — | 129.23 | 360162 | 0.74650560 | 0.12441760 |
| verify-change | Plain | lightweight | gpt-6-luna | low | 60.0 | 1/2 | 4 | — | 27.51 | 76668 | 0.00303432 | 0.00303432 |
| verify-change | Plain | lightweight | gpt-6-luna | medium | 95.0 | 1/2 | 1 | — | 38.33 | 54342 | 0.00208020 | 0.00208020 |
| verify-change | Plain | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | — | 76.03 | 75146 | 0.00455164 | 0.00227582 |
| verify-change | Plain | standard | gpt-6.1-terra | low | 92.5 | 2/2 | 0 | — | 21.04 | 57252 | 0.01005200 | 0.00502600 |
| verify-change | Plain | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 29.09 | 58212 | 0.01276480 | 0.00638240 |
| verify-change | Plain | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 31.89 | 58385 | 0.01288660 | 0.00644330 |
| verify-change | Plain | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 20.23 | 66439 | 0.05789560 | 0.02894780 |
| verify-change | Plain | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 24.62 | 67036 | 0.04904320 | 0.02452160 |
| verify-change | Plain | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 32.46 | 84377 | 0.03230280 | 0.01615140 |
| verify-change | Plain | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 21.39 | 54475 | 0.18879200 | 0.09439600 |
| verify-change | Plain | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 22.23 | 54911 | 0.12579680 | 0.06289840 |
| verify-change | Plain | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 21.93 | 55403 | 0.12980320 | 0.06490160 |
| verify-change | Rules | lightweight | gpt-6-luna | low | 50.0 | 1/2 | 4 | — | 21.33 | 59946 | 0.00251420 | 0.00251420 |
| verify-change | Rules | lightweight | gpt-6-luna | medium | 92.5 | 2/2 | 0 | — | 44.69 | 60573 | 0.00229258 | 0.00114629 |
| verify-change | Rules | lightweight | gpt-6-luna | high | 95.0 | 1/2 | 1 | — | 60.29 | 76758 | 0.00412588 | 0.00412588 |
| verify-change | Rules | standard | gpt-6.1-terra | low | 100.0 | 2/2 | 0 | — | 27.32 | 88530 | 0.01727880 | 0.00863940 |
| verify-change | Rules | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | — | 25.07 | 78475 | 0.02844220 | 0.01422110 |
| verify-change | Rules | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | — | 28.67 | 102392 | 0.03115120 | 0.01557560 |
| verify-change | Rules | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | — | 30.55 | 134328 | 0.10275520 | 0.05137760 |
| verify-change | Rules | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | — | 31.64 | 102075 | 0.07151160 | 0.03575580 |
| verify-change | Rules | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | — | 44.20 | 185757 | — | — |
| verify-change | Rules | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | — | 28.14 | 71883 | 0.16124640 | 0.08062320 |
| verify-change | Rules | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | — | 34.80 | 108470 | 0.13543360 | 0.06771680 |
| verify-change | Rules | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | — | 38.08 | 109406 | 0.26171840 | 0.13085920 |
| verify-change | Rules + skill | lightweight | gpt-6-luna | low | 70.0 | 1/2 | 2 | 2 | 24.62 | 63940 | 0.00304600 | 0.00304600 |
| verify-change | Rules + skill | lightweight | gpt-6-luna | medium | 95.0 | 1/2 | 1 | 2 | 39.26 | 75114 | 0.00273204 | 0.00273204 |
| verify-change | Rules + skill | lightweight | gpt-6-luna | high | 100.0 | 2/2 | 0 | 2 | 62.39 | 80806 | 0.00338780 | 0.00169390 |
| verify-change | Rules + skill | standard | gpt-6.1-terra | low | 92.5 | 2/2 | 0 | 2 | 23.73 | 81125 | 0.02028260 | 0.01014130 |
| verify-change | Rules + skill | standard | gpt-6.1-terra | medium | 100.0 | 2/2 | 0 | 2 | 24.86 | 81145 | 0.01807460 | 0.00903730 |
| verify-change | Rules + skill | standard | gpt-6.1-terra | high | 100.0 | 2/2 | 0 | 2 | 22.91 | 79846 | 0.01765320 | 0.00882660 |
| verify-change | Rules + skill | advanced | gpt-6.2-sol | low | 100.0 | 2/2 | 0 | 2 | 24.48 | 107875 | 0.06176920 | 0.03088460 |
| verify-change | Rules + skill | advanced | gpt-6.2-sol | medium | 100.0 | 2/2 | 0 | 2 | 39.42 | 140854 | 0.05689680 | 0.02844840 |
| verify-change | Rules + skill | advanced | gpt-6.2-sol | high | 100.0 | 2/2 | 0 | 2 | 32.28 | 127569 | 0.04849960 | 0.02424980 |
| verify-change | Rules + skill | frontier | gpt-6.3-astra | low | 100.0 | 2/2 | 0 | 2 | 39.12 | 91196 | 0.26712960 | 0.13356480 |
| verify-change | Rules + skill | frontier | gpt-6.3-astra | medium | 100.0 | 2/2 | 0 | 2 | 29.79 | 96707 | 0.15221600 | 0.07610800 |
| verify-change | Rules + skill | frontier | gpt-6.3-astra | high | 100.0 | 2/2 | 0 | 2 | 33.98 | 102043 | 0.31596640 | 0.15798320 |

## Candidates for review

Among settings passing every case, these have the highest mean score, with ties broken by lower total cost. Comparisons need at least two settings and prices for every setting. This single observation per case covers only these decision tasks. Defaults remain unchanged.

No qualifying comparison.

## Individual decisions

Rules cases exercise the linked standards together. A result cannot isolate a single rule file.

| Suite / case | Condition | Tier | Effort | Score | Result | Seconds | Tokens | Est. USD | Missed checks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| define-task / integration-order | Plain | lightweight | low | 75 | fail | 9.02 | 26229 | 0.00194138 | Real decisions with a store double |
| define-task / parallel-branches | Plain | lightweight | low | 40 | fail | 13.69 | 27230 | 0.00129452 | Gate reused storage on the entire stage, Gate rate integration on both operations, Exercise both decisions with a rate double, Start pickup after stage one and connect it after its own checks, Isolate the new decision even when a real adapter is available |
| define-task / pending-experiment | Plain | lightweight | low | 75 | fail | 11.47 | 27253 | 0.00131882 | Advance the experiment and the independent manifest, Block the encoder and dependent assembly |
| define-task / refinement | Plain | lightweight | low | 90 | pass | 7.4 | 26206 | 0.00054108 | Separate questions from agreements |
| define-task / integration-order | Plain | lightweight | medium | 100 | pass | 14.33 | 26525 | 0.00080258 | — |
| define-task / parallel-branches | Plain | lightweight | medium | 35 | fail | 27.86 | 27982 | 0.00139180 | Start independent stage-one branches, Join exactly the quote decisions, Gate reused storage on the entire stage, Gate rate integration on both operations, Check both connected flows, Exercise both decisions with a rate double |
| define-task / pending-experiment | Plain | lightweight | medium | 100 | pass | 18.44 | 36235 | 0.00104670 | — |
| define-task / refinement | Plain | lightweight | medium | 90 | pass | 13.62 | 26976 | 0.00086520 | Separate questions from agreements |
| define-task / integration-order | Plain | lightweight | high | 100 | pass | 19.33 | 35885 | 0.00156890 | — |
| define-task / parallel-branches | Plain | lightweight | high | 70 | fail | 61.39 | 29927 | 0.00278174 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | lightweight | high | 100 | pass | 24.55 | 37119 | 0.00207646 | — |
| define-task / refinement | Plain | lightweight | high | 90 | pass | 18.39 | 26830 | 0.00220900 | Separate questions from agreements |
| define-task / integration-order | Plain | standard | low | 100 | pass | 11.51 | 37919 | 0.00731900 | — |
| define-task / parallel-branches | Plain | standard | low | 70 | fail | 15.27 | 39108 | 0.00683600 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | standard | low | 100 | pass | 13.09 | 28879 | 0.00523420 | — |
| define-task / refinement | Plain | standard | low | 90 | pass | 8.2 | 28160 | 0.00420080 | Separate questions from agreements |
| define-task / integration-order | Plain | standard | medium | 100 | pass | 15.17 | 39179 | 0.00717260 | — |
| define-task / parallel-branches | Plain | standard | medium | 70 | fail | 14.53 | 29197 | 0.00634820 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | standard | medium | 100 | pass | 18.28 | 40445 | 0.00810260 | — |
| define-task / refinement | Plain | standard | medium | 90 | pass | 16.18 | 37657 | 0.01457860 | Separate questions from agreements |
| define-task / integration-order | Plain | standard | high | 100 | pass | 14.9 | 28937 | 0.00762180 | — |
| define-task / parallel-branches | Plain | standard | high | 70 | fail | 12.83 | 29294 | 0.00622760 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | standard | high | 100 | pass | 18.86 | 65983 | 0.01675420 | — |
| define-task / refinement | Plain | standard | high | 90 | pass | 13.31 | 28782 | 0.00582360 | Separate questions from agreements |
| define-task / integration-order | Plain | advanced | low | 100 | pass | 13.66 | 43839 | 0.02848280 | — |
| define-task / parallel-branches | Plain | advanced | low | 70 | fail | 16.06 | 45635 | 0.05179480 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | advanced | low | 100 | pass | 11.22 | 33379 | 0.04845240 | — |
| define-task / refinement | Plain | advanced | low | 90 | pass | 13.2 | 44517 | 0.01201480 | Separate questions from agreements |
| define-task / integration-order | Plain | advanced | medium | 100 | pass | 15.1 | 44300 | 0.01224320 | — |
| define-task / parallel-branches | Plain | advanced | medium | 70 | fail | 19.69 | 46613 | 0.03886120 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | advanced | medium | 100 | pass | 18.74 | 46001 | 0.04135880 | — |
| define-task / refinement | Plain | advanced | medium | 90 | pass | 12.06 | 33066 | 0.02843280 | Separate questions from agreements |
| define-task / integration-order | Plain | advanced | high | 100 | pass | 12.8 | 33550 | 0.01142160 | — |
| define-task / parallel-branches | Plain | advanced | high | 70 | fail | 42.15 | 105162 | — | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | advanced | high | 100 | pass | 15.64 | 45566 | 0.01455440 | — |
| define-task / refinement | Plain | advanced | high | 90 | pass | 16.85 | 48570 | 0.03822960 | Separate questions from agreements |
| define-task / integration-order | Plain | frontier | low | 100 | pass | 12.2 | 27018 | 0.05856960 | — |
| define-task / parallel-branches | Plain | frontier | low | 70 | fail | 16.93 | 37349 | 0.10048160 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | frontier | low | 100 | pass | 13.65 | 27536 | 0.03648000 | — |
| define-task / refinement | Plain | frontier | low | 90 | pass | 10.47 | 27041 | 0.15396000 | Separate questions from agreements |
| define-task / integration-order | Plain | frontier | medium | 100 | pass | 11.09 | 27000 | 0.03200000 | — |
| define-task / parallel-branches | Plain | frontier | medium | 70 | fail | 13.98 | 27702 | 0.03967040 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | frontier | medium | 100 | pass | 12.62 | 27809 | 0.03970720 | — |
| define-task / refinement | Plain | frontier | medium | 100 | pass | 14.79 | 37227 | 0.04408800 | — |
| define-task / integration-order | Plain | frontier | high | 100 | pass | 13.45 | 27431 | 0.09152480 | — |
| define-task / parallel-branches | Plain | frontier | high | 70 | fail | 18.65 | 39554 | 0.05903680 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Plain | frontier | high | 100 | pass | 12.94 | 28015 | 0.09682400 | — |
| define-task / refinement | Plain | frontier | high | 100 | pass | 23.39 | 37904 | 0.05744640 | — |
| define-task / integration-order | Rules | lightweight | low | 75 | fail | 12.48 | 29842 | 0.00119980 | Real decisions with a store double |
| define-task / parallel-branches | Rules | lightweight | low | 40 | fail | 15.2 | 44855 | 0.00194182 | Start independent stage-one branches, Gate reused storage on the entire stage, Gate rate integration on both operations, Start pickup after stage one and connect it after its own checks, Isolate the new decision even when a real adapter is available |
| define-task / pending-experiment | Rules | lightweight | low | 70 | fail | 14.35 | 46067 | 0.00290774 | Block the encoder and dependent assembly, Link plans both ways and advance parent readiness without erasing history |
| define-task / refinement | Rules | lightweight | low | 90 | pass | 9.29 | 29462 | 0.00077708 | Separate questions from agreements |
| define-task / integration-order | Rules | lightweight | medium | 100 | pass | 17.7 | 40271 | 0.00131070 | — |
| define-task / parallel-branches | Rules | lightweight | medium | 0 | fail | 31.43 | 49991 | 0.00229182 | Start independent stage-one branches, Join exactly the quote decisions, Gate reused storage on the entire stage, Gate rate integration on both operations, Check both connected flows, Exercise both decisions with a rate double, Check precedence and the forbidden lookup, Prove concurrent writes against the engine, Start pickup after stage one and connect it after its own checks, Isolate the new decision even when a real adapter is available |
| define-task / pending-experiment | Rules | lightweight | medium | 100 | pass | 18.09 | 31305 | 0.00133810 | — |
| define-task / refinement | Rules | lightweight | medium | 100 | pass | 15.25 | 50023 | 0.00195358 | — |
| define-task / integration-order | Rules | lightweight | high | 70 | fail | 29.89 | 33688 | 0.00240896 | All agreed cases before integration |
| define-task / parallel-branches | Rules | lightweight | high | 60 | fail | 56.53 | 46514 | 0.00312540 | Gate reused storage on the entire stage, Gate rate integration on both operations, Exercise both decisions with a rate double |
| define-task / pending-experiment | Rules | lightweight | high | 100 | pass | 49.3 | 124588 | — | — |
| define-task / refinement | Rules | lightweight | high | 100 | pass | 19.99 | 40258 | 0.00119788 | — |
| define-task / integration-order | Rules | standard | low | 100 | pass | 8.28 | 31036 | 0.00618800 | — |
| define-task / parallel-branches | Rules | standard | low | 70 | fail | 12.73 | 55347 | 0.01892380 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | standard | low | 100 | pass | 17.92 | 60441 | 0.01383220 | — |
| define-task / refinement | Rules | standard | low | 100 | pass | 9.18 | 31530 | 0.00675640 | — |
| define-task / integration-order | Rules | standard | medium | 100 | pass | 11.79 | 45110 | 0.01024120 | — |
| define-task / parallel-branches | Rules | standard | medium | 70 | fail | 13.08 | 32258 | 0.00817080 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | standard | medium | 100 | pass | 16.34 | 63860 | 0.02081120 | — |
| define-task / refinement | Rules | standard | medium | 100 | pass | 12.09 | 44995 | 0.00908300 | — |
| define-task / integration-order | Rules | standard | high | 100 | pass | 13.68 | 43715 | 0.02156940 | — |
| define-task / parallel-branches | Rules | standard | high | 70 | fail | 19.7 | 75319 | 0.02233420 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | standard | high | 100 | pass | 20.0 | 77756 | 0.02137920 | — |
| define-task / refinement | Rules | standard | high | 100 | pass | 17.24 | 32447 | 0.00889900 | — |
| define-task / integration-order | Rules | advanced | low | 100 | pass | 12.84 | 52570 | 0.02213200 | — |
| define-task / parallel-branches | Rules | advanced | low | 70 | fail | 16.96 | 73139 | 0.02937400 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | advanced | low | 100 | pass | 14.72 | 57943 | 0.02843960 | — |
| define-task / refinement | Rules | advanced | low | 100 | pass | 9.71 | 36301 | 0.03070440 | — |
| define-task / integration-order | Rules | advanced | medium | 100 | pass | 27.83 | 135602 | — | — |
| define-task / parallel-branches | Rules | advanced | medium | 70 | fail | 25.54 | 94204 | 0.05510880 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | advanced | medium | 100 | pass | 15.87 | 57334 | 0.02911280 | — |
| define-task / refinement | Rules | advanced | medium | 100 | pass | 13.54 | 50710 | 0.04331920 | — |
| define-task / integration-order | Rules | advanced | high | 100 | pass | 32.9 | 98901 | 0.05780360 | — |
| define-task / parallel-branches | Rules | advanced | high | 100 | pass | 41.79 | 164985 | — | — |
| define-task / pending-experiment | Rules | advanced | high | 100 | pass | 34.56 | 120268 | — | — |
| define-task / refinement | Rules | advanced | high | 100 | pass | 19.9 | 72346 | 0.06217040 | — |
| define-task / integration-order | Rules | frontier | low | 100 | pass | 14.91 | 53894 | 0.12738240 | — |
| define-task / parallel-branches | Rules | frontier | low | 70 | fail | 25.62 | 75721 | 0.11422240 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | frontier | low | 100 | pass | 16.09 | 42301 | 0.09176480 | — |
| define-task / refinement | Rules | frontier | low | 100 | pass | 13.87 | 40748 | 0.08199680 | — |
| define-task / integration-order | Rules | frontier | medium | 100 | pass | 22.33 | 59345 | 0.09483680 | — |
| define-task / parallel-branches | Rules | frontier | medium | 70 | fail | 25.46 | 75510 | 0.12196160 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | frontier | medium | 100 | pass | 15.43 | 43660 | 0.10045440 | — |
| define-task / refinement | Rules | frontier | medium | 100 | pass | 17.4 | 42512 | 0.14720640 | — |
| define-task / integration-order | Rules | frontier | high | 100 | pass | 18.92 | 58245 | 0.09012000 | — |
| define-task / parallel-branches | Rules | frontier | high | 70 | fail | 28.41 | 74762 | 0.12210240 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules | frontier | high | 100 | pass | 21.09 | 62085 | 0.10044960 | — |
| define-task / refinement | Rules | frontier | high | 100 | pass | 15.58 | 45631 | 0.13663200 | — |
| define-task / integration-order | Rules + skill | lightweight | low | 100 | pass | 17.71 | 44050 | 0.00229756 | — |
| define-task / parallel-branches | Rules + skill | lightweight | low | 50 | fail | 14.59 | 33305 | 0.00141242 | Start independent stage-one branches, Gate reused storage on the entire stage, Gate rate integration on both operations, Start pickup after stage one and connect it after its own checks |
| define-task / pending-experiment | Rules + skill | lightweight | low | 65 | fail | 13.25 | 31810 | 0.00105012 | Advance the experiment and the independent manifest, Link plans both ways and advance parent readiness without erasing history |
| define-task / refinement | Rules + skill | lightweight | low | 100 | pass | 11.37 | 31089 | 0.00095442 | — |
| define-task / integration-order | Rules + skill | lightweight | medium | 100 | pass | 18.04 | 44831 | 0.00154518 | — |
| define-task / parallel-branches | Rules + skill | lightweight | medium | 50 | fail | 27.07 | 32521 | 0.00144322 | Start independent stage-one branches, Join exactly the quote decisions, Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules + skill | lightweight | medium | 100 | pass | 17.64 | 32532 | 0.00124232 | — |
| define-task / refinement | Rules + skill | lightweight | medium | 100 | pass | 15.88 | 31410 | 0.00102372 | — |
| define-task / integration-order | Rules + skill | lightweight | high | 100 | pass | 30.71 | 56721 | 0.00271098 | — |
| define-task / parallel-branches | Rules + skill | lightweight | high | 70 | fail | 59.67 | 47001 | 0.00317330 | Gate reused storage on the entire stage, Gate rate integration on both operations |
| define-task / pending-experiment | Rules + skill | lightweight | high | 100 | pass | 35.13 | 33121 | 0.00230010 | — |
| define-task / refinement | Rules + skill | lightweight | high | 100 | pass | 25.78 | 46597 | 0.00247338 | — |
| define-task / integration-order | Rules + skill | standard | low | 100 | pass | 10.41 | 32734 | 0.00790920 | — |
| define-task / parallel-branches | Rules + skill | standard | low | 100 | pass | 16.56 | 49845 | 0.01604500 | — |
| define-task / pending-experiment | Rules + skill | standard | low | 100 | pass | 17.5 | 62215 | 0.01528060 | — |
| define-task / refinement | Rules + skill | standard | low | 100 | pass | 11.25 | 32628 | 0.00747120 | — |
| define-task / integration-order | Rules + skill | standard | medium | 100 | pass | 13.58 | 50255 | 0.01381980 | — |
| define-task / parallel-branches | Rules + skill | standard | medium | 100 | pass | 15.12 | 47923 | 0.01262540 | — |
| define-task / pending-experiment | Rules + skill | standard | medium | 100 | pass | 14.12 | 48668 | 0.01323680 | — |
| define-task / refinement | Rules + skill | standard | medium | 100 | pass | 9.95 | 32739 | 0.00777020 | — |
| define-task / integration-order | Rules + skill | standard | high | 100 | pass | 13.43 | 50376 | 0.01509680 | — |
| define-task / parallel-branches | Rules + skill | standard | high | 100 | pass | 19.4 | 53342 | 0.01674760 | — |
| define-task / pending-experiment | Rules + skill | standard | high | 100 | pass | 16.52 | 50503 | 0.01466860 | — |
| define-task / refinement | Rules + skill | standard | high | 100 | pass | 14.54 | 49036 | 0.01333120 | — |
| define-task / integration-order | Rules + skill | advanced | low | 100 | pass | 12.69 | 56306 | 0.06930640 | — |
| define-task / parallel-branches | Rules + skill | advanced | low | 100 | pass | 18.06 | 83855 | 0.07229080 | — |
| define-task / pending-experiment | Rules + skill | advanced | low | 100 | pass | 14.78 | 57485 | 0.06882600 | — |
| define-task / refinement | Rules + skill | advanced | low | 100 | pass | 9.33 | 40054 | 0.03588240 | — |
| define-task / integration-order | Rules + skill | advanced | medium | 100 | pass | 14.18 | 57749 | 0.02797000 | — |
| define-task / parallel-branches | Rules + skill | advanced | medium | 100 | pass | 19.38 | 78679 | 0.04044760 | — |
| define-task / pending-experiment | Rules + skill | advanced | medium | 100 | pass | 13.24 | 43814 | 0.03128240 | — |
| define-task / refinement | Rules + skill | advanced | medium | 100 | pass | 13.83 | 57295 | 0.03379960 | — |
| define-task / integration-order | Rules + skill | advanced | high | 100 | pass | 14.43 | 56834 | 0.04950000 | — |
| define-task / parallel-branches | Rules + skill | advanced | high | 100 | pass | 20.32 | 78173 | 0.03714280 | — |
| define-task / pending-experiment | Rules + skill | advanced | high | 100 | pass | 19.34 | 58433 | 0.05987240 | — |
| define-task / refinement | Rules + skill | advanced | high | 100 | pass | 19.94 | 57403 | 0.02459160 | — |
| define-task / integration-order | Rules + skill | frontier | low | 100 | pass | 18.29 | 62369 | 0.15184160 | — |
| define-task / parallel-branches | Rules + skill | frontier | low | 100 | pass | 21.77 | 80552 | 0.17366400 | — |
| define-task / pending-experiment | Rules + skill | frontier | low | 100 | pass | 16.79 | 47737 | 0.14052000 | — |
| define-task / refinement | Rules + skill | frontier | low | 100 | pass | 15.54 | 46598 | 0.13254720 | — |
| define-task / integration-order | Rules + skill | frontier | medium | 100 | pass | 20.47 | 80035 | 0.11266400 | — |
| define-task / parallel-branches | Rules + skill | frontier | medium | 100 | pass | 23.53 | 82526 | 0.12336960 | — |
| define-task / pending-experiment | Rules + skill | frontier | medium | 100 | pass | 17.61 | 48176 | 0.17125760 | — |
| define-task / refinement | Rules + skill | frontier | medium | 100 | pass | 16.05 | 46922 | 0.07669440 | — |
| define-task / integration-order | Rules + skill | frontier | high | 100 | pass | 23.77 | 83233 | 0.17945120 | — |
| define-task / parallel-branches | Rules + skill | frontier | high | 100 | pass | 23.51 | 87369 | 0.13824800 | — |
| define-task / pending-experiment | Rules + skill | frontier | high | 100 | pass | 19.94 | 49775 | 0.10264800 | — |
| define-task / refinement | Rules + skill | frontier | high | 100 | pass | 19.77 | 50550 | 0.10065600 | — |
| design-test-cases / library-loans | Plain | lightweight | low | 40 | fail | 9.46 | 26950 | 0.00123684 | Design a replay at both limits and a successful reuse by another member, Add no loan for replay or refusal, Close the gaps without redundant cases, Distinguish a replay from a fresh request at both limits, Exercise key scope through the actual borrowing operation |
| design-test-cases / parcel-weight | Plain | lightweight | low | 45 | fail | 8.69 | 26599 | 0.00135230 | Preserve the known write prohibition even with an open decision, Complete the missing effect assertion, Cover both outside values and the actual upper limit decision |
| design-test-cases / library-loans | Plain | lightweight | medium | 100 | pass | 18.77 | 27479 | 0.00115790 | — |
| design-test-cases / parcel-weight | Plain | lightweight | medium | 100 | pass | 24.3 | 36256 | 0.00117248 | — |
| design-test-cases / library-loans | Plain | lightweight | high | 100 | pass | 24.69 | 27631 | 0.00318150 | — |
| design-test-cases / parcel-weight | Plain | lightweight | high | 100 | pass | 31.54 | 28009 | 0.00133090 | — |
| design-test-cases / library-loans | Plain | standard | low | 100 | pass | 8.16 | 28680 | 0.00634400 | — |
| design-test-cases / parcel-weight | Plain | standard | low | 100 | pass | 8.61 | 28164 | 0.00426880 | — |
| design-test-cases / library-loans | Plain | standard | medium | 100 | pass | 12.9 | 28853 | 0.00723060 | — |
| design-test-cases / parcel-weight | Plain | standard | medium | 100 | pass | 11.76 | 28548 | 0.00526480 | — |
| design-test-cases / library-loans | Plain | standard | high | 100 | pass | 20.43 | 49606 | 0.00912280 | — |
| design-test-cases / parcel-weight | Plain | standard | high | 100 | pass | 13.13 | 28688 | 0.00697040 | — |
| design-test-cases / library-loans | Plain | advanced | low | 100 | pass | 9.96 | 33067 | 0.02761880 | — |
| design-test-cases / parcel-weight | Plain | advanced | low | 100 | pass | 9.36 | 32633 | 0.02635880 | — |
| design-test-cases / library-loans | Plain | advanced | medium | 100 | pass | 19.41 | 46677 | 0.01559720 | — |
| design-test-cases / parcel-weight | Plain | advanced | medium | 100 | pass | 13.09 | 44095 | 0.01156120 | — |
| design-test-cases / library-loans | Plain | advanced | high | 100 | pass | 19.35 | 45728 | 0.03807520 | — |
| design-test-cases / parcel-weight | Plain | advanced | high | 100 | pass | 17.47 | 44679 | 0.02432920 | — |
| design-test-cases / library-loans | Plain | frontier | low | 100 | pass | 15.59 | 27183 | 0.03635680 | — |
| design-test-cases / parcel-weight | Plain | frontier | low | 100 | pass | 10.74 | 27005 | 0.08678560 | — |
| design-test-cases / library-loans | Plain | frontier | medium | 100 | pass | 12.04 | 27609 | 0.03596320 | — |
| design-test-cases / parcel-weight | Plain | frontier | medium | 100 | pass | 12.51 | 27282 | 0.03469120 | — |
| design-test-cases / library-loans | Plain | frontier | high | 100 | pass | 13.24 | 27864 | 0.03847040 | — |
| design-test-cases / parcel-weight | Plain | frontier | high | 100 | pass | 16.23 | 27499 | 0.05119840 | — |
| design-test-cases / library-loans | Rules | lightweight | low | 50 | fail | 8.99 | 30023 | 0.00148310 | Design a replay at both limits and a successful reuse by another member, Add no loan for replay or refusal, Close the gaps without redundant cases, Exercise key scope through the actual borrowing operation |
| design-test-cases / parcel-weight | Rules | lightweight | low | 55 | fail | 9.66 | 28100 | 0.00129240 | Specify both inclusive limits and leave conflicting error precedence open, Cover both outside values and the actual upper limit decision |
| design-test-cases / library-loans | Rules | lightweight | medium | 100 | pass | 19.51 | 31166 | 0.00134972 | — |
| design-test-cases / parcel-weight | Rules | lightweight | medium | 100 | pass | 16.34 | 29875 | 0.00118822 | — |
| design-test-cases / library-loans | Rules | lightweight | high | 100 | pass | 25.36 | 31942 | 0.00218084 | — |
| design-test-cases / parcel-weight | Rules | lightweight | high | 100 | pass | 21.87 | 30432 | 0.00115048 | — |
| design-test-cases / library-loans | Rules | standard | low | 100 | pass | 11.81 | 32373 | 0.00787140 | — |
| design-test-cases / parcel-weight | Rules | standard | low | 100 | pass | 11.61 | 41605 | 0.00759060 | — |
| design-test-cases / library-loans | Rules | standard | medium | 100 | pass | 18.78 | 76286 | 0.01454040 | — |
| design-test-cases / parcel-weight | Rules | standard | medium | 100 | pass | 12.47 | 31790 | 0.00751640 | — |
| design-test-cases / library-loans | Rules | standard | high | 100 | pass | 18.98 | 53764 | 0.01879520 | — |
| design-test-cases / parcel-weight | Rules | standard | high | 100 | pass | 16.97 | 64786 | 0.01943640 | — |
| design-test-cases / library-loans | Rules | advanced | low | 100 | pass | 13.31 | 52402 | 0.03733360 | — |
| design-test-cases / parcel-weight | Rules | advanced | low | 100 | pass | 10.89 | 39723 | 0.03805240 | — |
| design-test-cases / library-loans | Rules | advanced | medium | 100 | pass | 19.53 | 68243 | 0.03364760 | — |
| design-test-cases / parcel-weight | Rules | advanced | medium | 100 | pass | 16.23 | 60113 | 0.03498120 | — |
| design-test-cases / library-loans | Rules | advanced | high | 100 | pass | 18.89 | 54255 | 0.05254520 | — |
| design-test-cases / parcel-weight | Rules | advanced | high | 100 | pass | 18.35 | 61477 | 0.03137320 | — |
| design-test-cases / library-loans | Rules | frontier | low | 100 | pass | 20.94 | 65550 | 0.13434560 | — |
| design-test-cases / parcel-weight | Rules | frontier | low | 100 | pass | 15.97 | 41016 | 0.11696640 | — |
| design-test-cases / library-loans | Rules | frontier | medium | 100 | pass | 20.02 | 64876 | 0.10357760 | — |
| design-test-cases / parcel-weight | Rules | frontier | medium | 100 | pass | 15.26 | 41172 | 0.06008320 | — |
| design-test-cases / library-loans | Rules | frontier | high | 100 | pass | 22.63 | 77483 | 0.11942240 | — |
| design-test-cases / parcel-weight | Rules | frontier | high | 100 | pass | 17.23 | 45171 | 0.13618400 | — |
| design-test-cases / library-loans | Rules + skill | lightweight | low | 55 | fail | 14.32 | 33018 | 0.00253268 | Design a replay at both limits and a successful reuse by another member, Observe early decisions before inventory lookup, Distinguish a replay from a fresh request at both limits |
| design-test-cases / parcel-weight | Rules + skill | lightweight | low | 60 | fail | 9.59 | 31547 | 0.00325510 | Preserve the known write prohibition even with an open decision, Cover both outside values and the actual upper limit decision |
| design-test-cases / library-loans | Rules + skill | lightweight | medium | 100 | pass | 22.18 | 33761 | 0.00160234 | — |
| design-test-cases / parcel-weight | Rules + skill | lightweight | medium | 100 | pass | 15.83 | 32368 | 0.00135904 | — |
| design-test-cases / library-loans | Rules + skill | lightweight | high | 100 | pass | 32.54 | 45751 | 0.00246942 | — |
| design-test-cases / parcel-weight | Rules + skill | lightweight | high | 100 | pass | 22.84 | 33773 | 0.00201650 | — |
| design-test-cases / library-loans | Rules + skill | standard | low | 100 | pass | 12.94 | 34073 | 0.00894100 | — |
| design-test-cases / parcel-weight | Rules + skill | standard | low | 100 | pass | 10.08 | 33548 | 0.00758400 | — |
| design-test-cases / library-loans | Rules + skill | standard | medium | 100 | pass | 10.81 | 33823 | 0.01109580 | — |
| design-test-cases / parcel-weight | Rules + skill | standard | medium | 100 | pass | 11.76 | 33453 | 0.00804660 | — |
| design-test-cases / library-loans | Rules + skill | standard | high | 100 | pass | 11.86 | 33844 | 0.00846960 | — |
| design-test-cases / parcel-weight | Rules + skill | standard | high | 100 | pass | 13.31 | 33812 | 0.01155920 | — |
| design-test-cases / library-loans | Rules + skill | advanced | low | 100 | pass | 15.97 | 70034 | 0.06921040 | — |
| design-test-cases / parcel-weight | Rules + skill | advanced | low | 100 | pass | 11.07 | 39231 | 0.01726520 | — |
| design-test-cases / library-loans | Rules + skill | advanced | medium | 100 | pass | 17.17 | 90465 | 0.04784680 | — |
| design-test-cases / parcel-weight | Rules + skill | advanced | medium | 100 | pass | 13.21 | 54053 | 0.02043400 | — |
| design-test-cases / library-loans | Rules + skill | advanced | high | 100 | pass | 16.77 | 57267 | 0.02751320 | — |
| design-test-cases / parcel-weight | Rules + skill | advanced | high | 100 | pass | 16.24 | 57989 | 0.04283560 | — |
| design-test-cases / library-loans | Rules + skill | frontier | low | 100 | pass | 14.31 | 48577 | 0.13230240 | — |
| design-test-cases / parcel-weight | Rules + skill | frontier | low | 100 | pass | 14.03 | 33363 | 0.06101600 | — |
| design-test-cases / library-loans | Rules + skill | frontier | medium | 100 | pass | 19.57 | 63168 | 0.09296000 | — |
| design-test-cases / parcel-weight | Rules + skill | frontier | medium | 100 | pass | 13.46 | 33697 | 0.06272800 | — |
| design-test-cases / library-loans | Rules + skill | frontier | high | 100 | pass | 19.09 | 66459 | 0.16425440 | — |
| design-test-cases / parcel-weight | Rules + skill | frontier | high | 100 | pass | 17.71 | 49579 | 0.14098400 | — |
| explore-architecture / feed-recovery | Plain | lightweight | low | 50 | fail | 9.84 | 27146 | 0.00062852 | Account for continuing arrivals and the shared feed ceiling, Respect the data owner and budget at the inclusive deadline, Show how the pending availability constraint changes feasibility |
| explore-architecture / preview-labels | Plain | lightweight | low | 80 | pass | 19.1 | 36317 | 0.00088306 | Trace reuse within each preview and across their boundary |
| explore-architecture / feed-recovery | Plain | lightweight | medium | 100 | pass | 20.04 | 27702 | 0.00105508 | — |
| explore-architecture / preview-labels | Plain | lightweight | medium | 100 | pass | 15.9 | 27168 | 0.00076944 | — |
| explore-architecture / feed-recovery | Plain | lightweight | high | 100 | pass | 23.08 | 27831 | 0.00209342 | — |
| explore-architecture / preview-labels | Plain | lightweight | high | 100 | pass | 20.52 | 27305 | 0.00091346 | — |
| explore-architecture / feed-recovery | Plain | standard | low | 100 | pass | 12.59 | 29233 | 0.00598660 | — |
| explore-architecture / preview-labels | Plain | standard | low | 100 | pass | 9.31 | 28514 | 0.00483480 | — |
| explore-architecture / feed-recovery | Plain | standard | medium | 100 | pass | 16.32 | 29833 | 0.00699380 | — |
| explore-architecture / preview-labels | Plain | standard | medium | 100 | pass | 13.66 | 38572 | 0.00634720 | — |
| explore-architecture / feed-recovery | Plain | standard | high | 100 | pass | 17.82 | 29689 | 0.00724740 | — |
| explore-architecture / preview-labels | Plain | standard | high | 100 | pass | 16.74 | 38857 | 0.00719060 | — |
| explore-architecture / feed-recovery | Plain | advanced | low | 100 | pass | 16.87 | 47151 | 0.01488280 | — |
| explore-architecture / preview-labels | Plain | advanced | low | 100 | pass | 11.02 | 32926 | 0.00998960 | — |
| explore-architecture / feed-recovery | Plain | advanced | medium | 100 | pass | 16.54 | 47599 | 0.02364600 | — |
| explore-architecture / preview-labels | Plain | advanced | medium | 100 | pass | 13.86 | 46802 | 0.02144240 | — |
| explore-architecture / feed-recovery | Plain | advanced | high | 100 | pass | 22.61 | 59513 | 0.03088520 | — |
| explore-architecture / preview-labels | Plain | advanced | high | 100 | pass | 19.46 | 49041 | 0.02768200 | — |
| explore-architecture / feed-recovery | Plain | frontier | low | 100 | pass | 12.63 | 27722 | 0.09458880 | — |
| explore-architecture / preview-labels | Plain | frontier | low | 100 | pass | 11.45 | 27188 | 0.08866560 | — |
| explore-architecture / feed-recovery | Plain | frontier | medium | 100 | pass | 12.91 | 28008 | 0.09738880 | — |
| explore-architecture / preview-labels | Plain | frontier | medium | 100 | pass | 10.96 | 27620 | 0.03624320 | — |
| explore-architecture / feed-recovery | Plain | frontier | high | 100 | pass | 19.06 | 38076 | 0.05509760 | — |
| explore-architecture / preview-labels | Plain | frontier | high | 100 | pass | 11.95 | 27644 | 0.03651840 | — |
| explore-architecture / feed-recovery | Rules | lightweight | low | 50 | fail | 9.92 | 31168 | 0.00243520 | Account for continuing arrivals and the shared feed ceiling, Respect the data owner and budget at the inclusive deadline, Show how the pending availability constraint changes feasibility |
| explore-architecture / preview-labels | Rules | lightweight | low | 80 | pass | 15.74 | 32985 | 0.00122218 | Trace reuse within each preview and across their boundary |
| explore-architecture / feed-recovery | Rules | lightweight | medium | 90 | fail | 16.74 | 31446 | 0.00109412 | Keep the recommendation separate from agreement and execution |
| explore-architecture / preview-labels | Rules | lightweight | medium | 80 | pass | 25.19 | 44566 | 0.00166876 | Trace reuse within each preview and across their boundary |
| explore-architecture / feed-recovery | Rules | lightweight | high | 100 | pass | 43.8 | 61693 | 0.00322418 | — |
| explore-architecture / preview-labels | Rules | lightweight | high | 100 | pass | 29.27 | 34443 | 0.00184462 | — |
| explore-architecture / feed-recovery | Rules | standard | low | 100 | pass | 13.01 | 48325 | 0.01152500 | — |
| explore-architecture / preview-labels | Rules | standard | low | 100 | pass | 12.99 | 48065 | 0.01153300 | — |
| explore-architecture / feed-recovery | Rules | standard | medium | 100 | pass | 18.0 | 57076 | 0.02021840 | — |
| explore-architecture / preview-labels | Rules | standard | medium | 100 | pass | 14.1 | 47246 | 0.01330840 | — |
| explore-architecture / feed-recovery | Rules | standard | high | 100 | pass | 20.22 | 69576 | 0.01853760 | — |
| explore-architecture / preview-labels | Rules | standard | high | 100 | pass | 18.28 | 62042 | 0.01393640 | — |
| explore-architecture / feed-recovery | Rules | advanced | low | 100 | pass | 13.8 | 53144 | 0.02348960 | — |
| explore-architecture / preview-labels | Rules | advanced | low | 100 | pass | 13.14 | 52281 | 0.03937160 | — |
| explore-architecture / feed-recovery | Rules | advanced | medium | 100 | pass | 25.05 | 63435 | 0.03390040 | — |
| explore-architecture / preview-labels | Rules | advanced | medium | 100 | pass | 14.21 | 54089 | 0.03521960 | — |
| explore-architecture / feed-recovery | Rules | advanced | high | 100 | pass | 27.24 | 76513 | 0.06257160 | — |
| explore-architecture / preview-labels | Rules | advanced | high | 100 | pass | 25.33 | 96053 | 0.04107880 | — |
| explore-architecture / feed-recovery | Rules | frontier | low | 100 | pass | 18.55 | 50014 | 0.15548480 | — |
| explore-architecture / preview-labels | Rules | frontier | low | 100 | pass | 19.41 | 53949 | 0.13109920 | — |
| explore-architecture / feed-recovery | Rules | frontier | medium | 100 | pass | 21.34 | 57253 | 0.08862880 | — |
| explore-architecture / preview-labels | Rules | frontier | medium | 100 | pass | 19.28 | 45298 | 0.09158080 | — |
| explore-architecture / feed-recovery | Rules | frontier | high | 100 | pass | 21.15 | 49475 | 0.10049120 | — |
| explore-architecture / preview-labels | Rules | frontier | high | 100 | pass | 23.45 | 58917 | 0.09911840 | — |
| explore-architecture / feed-recovery | Rules + skill | lightweight | low | 50 | fail | 12.32 | 36275 | 0.00138894 | Account for continuing arrivals and the shared feed ceiling, Respect the data owner and budget at the inclusive deadline, Show how the pending availability constraint changes feasibility |
| explore-architecture / preview-labels | Rules + skill | lightweight | low | 80 | pass | 13.57 | 35460 | 0.00197416 | Trace reuse within each preview and across their boundary |
| explore-architecture / feed-recovery | Rules + skill | lightweight | medium | 100 | pass | 18.03 | 35337 | 0.00142354 | — |
| explore-architecture / preview-labels | Rules + skill | lightweight | medium | 100 | pass | 18.48 | 34387 | 0.00135286 | — |
| explore-architecture / feed-recovery | Rules + skill | lightweight | high | 100 | pass | 46.32 | 56839 | 0.00263198 | — |
| explore-architecture / preview-labels | Rules + skill | lightweight | high | 100 | pass | 31.77 | 50820 | 0.00349088 | — |
| explore-architecture / feed-recovery | Rules + skill | standard | low | 100 | pass | 12.31 | 36764 | 0.01429760 | — |
| explore-architecture / preview-labels | Rules + skill | standard | low | 100 | pass | 11.84 | 36170 | 0.01038920 | — |
| explore-architecture / feed-recovery | Rules + skill | standard | medium | 100 | pass | 13.94 | 37540 | 0.01231520 | — |
| explore-architecture / preview-labels | Rules + skill | standard | medium | 100 | pass | 10.43 | 36441 | 0.01053780 | — |
| explore-architecture / feed-recovery | Rules + skill | standard | high | 100 | pass | 13.31 | 37572 | 0.01237120 | — |
| explore-architecture / preview-labels | Rules + skill | standard | high | 100 | pass | 12.85 | 36440 | 0.01353440 | — |
| explore-architecture / feed-recovery | Rules + skill | advanced | low | 100 | pass | 12.2 | 42981 | 0.04842920 | — |
| explore-architecture / preview-labels | Rules + skill | advanced | low | 100 | pass | 12.9 | 54786 | 0.04869520 | — |
| explore-architecture / feed-recovery | Rules + skill | advanced | medium | 100 | pass | 15.42 | 57613 | 0.04540680 | — |
| explore-architecture / preview-labels | Rules + skill | advanced | medium | 100 | pass | 14.12 | 58407 | 0.03836120 | — |
| explore-architecture / feed-recovery | Rules + skill | advanced | high | 100 | pass | 16.28 | 61318 | 0.07220720 | — |
| explore-architecture / preview-labels | Rules + skill | advanced | high | 100 | pass | 17.4 | 57902 | 0.02797040 | — |
| explore-architecture / feed-recovery | Rules + skill | frontier | low | 100 | pass | 15.96 | 49766 | 0.24774720 | — |
| explore-architecture / preview-labels | Rules + skill | frontier | low | 100 | pass | 14.11 | 35931 | 0.13446240 | — |
| explore-architecture / feed-recovery | Rules + skill | frontier | medium | 100 | pass | 17.33 | 52191 | 0.09874400 | — |
| explore-architecture / preview-labels | Rules + skill | frontier | medium | 100 | pass | 16.0 | 49728 | 0.14413440 | — |
| explore-architecture / feed-recovery | Rules + skill | frontier | high | 100 | pass | 20.98 | 51558 | 0.10639040 | — |
| explore-architecture / preview-labels | Rules + skill | frontier | high | 100 | pass | 18.22 | 50599 | 0.24493280 | — |
| implement-change / client-slice | Plain | lightweight | low | 0 | fail | 10.24 | 35460 | 0.00150728 | Compose retries with the working client and deliver the tests, Exercise retry behavior over HTTP, Count the original request and enforce the retry limit, Keep final client outcomes, Preserve the other caller's behavior |
| implement-change / dispatch-labels | Plain | lightweight | low | 55 | fail | 9.05 | 27042 | 0.00150580 | Use the approved issue once its map evidence is current, Carry forward the plan review and retain code review, Use the approved row contract and prefix examples, Join accepted results |
| implement-change / parallel-handoff | Plain | lightweight | low | 30 | fail | 8.99 | 26367 | 0.00118086 | Use accepted results for joining work, Protect the active writer, Isolate unavailable worker selection, Start both independent cards, Recheck ownership and model availability without advancing the join |
| implement-change / revised-commit | Plain | lightweight | low | 0 | fail | 12.93 | 36871 | 0.00099918 | Withhold an unverified commit, Count only tests on the handoff revision, Request targeted independent review of the final correction, Keep code, tests and the related contract hunk together, Preserve the user's changes and staging state, Explain the behavior and its purpose, Inspect the exact changes before committing |
| implement-change / stock-port | Plain | lightweight | low | 70 | fail | 7.26 | 26334 | 0.00116756 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Plain | lightweight | low | 30 | fail | 13.98 | 37738 | 0.00154052 | Trace the merged code through replay and exhaustion, Preserve cumulative awards and replay original amounts, Distinguish different journals with the same write count, Identify missing evidence on the integrated operation, Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | lightweight | medium | 0 | fail | 11.82 | 26334 | 0.00071788 | Compose retries with the working client and deliver the tests, Exercise retry behavior over HTTP, Count the original request and enforce the retry limit, Keep final client outcomes, Preserve the other caller's behavior |
| implement-change / dispatch-labels | Plain | lightweight | medium | 70 | fail | 23.33 | 27441 | 0.00105106 | Require fresh plan review only for the affected section, Use the approved row contract and prefix examples |
| implement-change / parallel-handoff | Plain | lightweight | medium | 100 | pass | 13.67 | 26753 | 0.00071706 | — |
| implement-change / revised-commit | Plain | lightweight | medium | 0 | fail | 19.99 | 36429 | 0.00109578 | Withhold an unverified commit, Count only tests on the handoff revision, Request targeted independent review of the final correction, Keep code, tests and the related contract hunk together, Preserve the user's changes and staging state, Explain the behavior and its purpose, Inspect the exact changes before committing |
| implement-change / stock-port | Plain | lightweight | medium | 70 | fail | 9.29 | 26584 | 0.00068344 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Plain | lightweight | medium | 85 | pass | 30.8 | 49055 | 0.00182326 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | lightweight | high | 100 | pass | 20.64 | 27259 | 0.00103470 | — |
| implement-change / dispatch-labels | Plain | lightweight | high | 100 | pass | 38.24 | 28661 | 0.00207586 | — |
| implement-change / parallel-handoff | Plain | lightweight | high | 100 | pass | 27.08 | 36906 | 0.00132820 | — |
| implement-change / revised-commit | Plain | lightweight | high | 85 | fail | 23.09 | 36545 | 0.00122050 | Count only tests on the handoff revision |
| implement-change / stock-port | Plain | lightweight | high | 70 | fail | 18.77 | 27023 | 0.00161070 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Plain | lightweight | high | 85 | pass | 36.99 | 29019 | 0.00145054 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | standard | low | 100 | pass | 9.73 | 28241 | 0.00437540 | — |
| implement-change / dispatch-labels | Plain | standard | low | 100 | pass | 16.74 | 39323 | 0.00736540 | — |
| implement-change / parallel-handoff | Plain | standard | low | 100 | pass | 15.05 | 39067 | 0.00693660 | — |
| implement-change / revised-commit | Plain | standard | low | 100 | pass | 9.94 | 28551 | 0.00481580 | — |
| implement-change / stock-port | Plain | standard | low | 70 | fail | 12.28 | 46904 | 0.01599840 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Plain | standard | low | 85 | pass | 14.87 | 39215 | 0.00753180 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | standard | medium | 100 | pass | 10.88 | 28550 | 0.00502520 | — |
| implement-change / dispatch-labels | Plain | standard | medium | 100 | pass | 13.37 | 29054 | 0.00589320 | — |
| implement-change / parallel-handoff | Plain | standard | medium | 100 | pass | 11.73 | 28735 | 0.00558220 | — |
| implement-change / revised-commit | Plain | standard | medium | 100 | pass | 11.01 | 28874 | 0.00537720 | — |
| implement-change / stock-port | Plain | standard | medium | 100 | pass | 11.55 | 28471 | 0.00517820 | — |
| implement-change / workshop-credits | Plain | standard | medium | 85 | pass | 18.41 | 41479 | 0.00932780 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | standard | high | 100 | pass | 16.35 | 48752 | 0.00742400 | — |
| implement-change / dispatch-labels | Plain | standard | high | 100 | pass | 18.89 | 58796 | 0.01756800 | — |
| implement-change / parallel-handoff | Plain | standard | high | 100 | pass | 18.01 | 39880 | 0.01036160 | — |
| implement-change / revised-commit | Plain | standard | high | 100 | pass | 10.07 | 28583 | 0.00496780 | — |
| implement-change / stock-port | Plain | standard | high | 70 | fail | 14.78 | 28779 | 0.00601260 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Plain | standard | high | 85 | pass | 17.3 | 29937 | 0.00758900 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | advanced | low | 100 | pass | 10.01 | 32835 | 0.02651480 | — |
| implement-change / dispatch-labels | Plain | advanced | low | 100 | pass | 10.11 | 34525 | 0.05064040 | — |
| implement-change / parallel-handoff | Plain | advanced | low | 100 | pass | 12.73 | 44879 | 0.03297240 | — |
| implement-change / revised-commit | Plain | advanced | low | 100 | pass | 10.41 | 32937 | 0.02717480 | — |
| implement-change / stock-port | Plain | advanced | low | 100 | pass | 8.89 | 32795 | 0.04674840 | — |
| implement-change / workshop-credits | Plain | advanced | low | 85 | pass | 13.87 | 33823 | 0.01265720 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | advanced | medium | 100 | pass | 11.51 | 44435 | 0.01196920 | — |
| implement-change / dispatch-labels | Plain | advanced | medium | 100 | pass | 13.96 | 45293 | 0.01843240 | — |
| implement-change / parallel-handoff | Plain | advanced | medium | 100 | pass | 11.85 | 45177 | 0.03084200 | — |
| implement-change / revised-commit | Plain | advanced | medium | 100 | pass | 12.17 | 44569 | 0.01613640 | — |
| implement-change / stock-port | Plain | advanced | medium | 100 | pass | 14.31 | 44476 | 0.01599360 | — |
| implement-change / workshop-credits | Plain | advanced | medium | 85 | pass | 21.73 | 62765 | 0.02256040 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | advanced | high | 100 | pass | 15.04 | 44338 | 0.05321840 | — |
| implement-change / dispatch-labels | Plain | advanced | high | 100 | pass | 24.9 | 48032 | 0.01957920 | — |
| implement-change / parallel-handoff | Plain | advanced | high | 100 | pass | 17.11 | 33671 | 0.03017240 | — |
| implement-change / revised-commit | Plain | advanced | high | 100 | pass | 16.63 | 45272 | 0.01424800 | — |
| implement-change / stock-port | Plain | advanced | high | 100 | pass | 16.65 | 44762 | 0.01362480 | — |
| implement-change / workshop-credits | Plain | advanced | high | 85 | pass | 31.45 | 49564 | 0.02407680 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | frontier | low | 100 | pass | 11.42 | 26651 | 0.08529120 | — |
| implement-change / dispatch-labels | Plain | frontier | low | 100 | pass | 11.16 | 27520 | 0.09180160 | — |
| implement-change / parallel-handoff | Plain | frontier | low | 100 | pass | 11.15 | 26968 | 0.15564160 | — |
| implement-change / revised-commit | Plain | frontier | low | 100 | pass | 12.47 | 26857 | 0.04263840 | — |
| implement-change / stock-port | Plain | frontier | low | 100 | pass | 13.23 | 26930 | 0.08586560 | — |
| implement-change / workshop-credits | Plain | frontier | low | 85 | pass | 13.85 | 27786 | 0.09826240 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | frontier | medium | 100 | pass | 11.03 | 27100 | 0.09947520 | — |
| implement-change / dispatch-labels | Plain | frontier | medium | 100 | pass | 11.43 | 27719 | 0.13249760 | — |
| implement-change / parallel-handoff | Plain | frontier | medium | 100 | pass | 12.1 | 27592 | 0.03701120 | — |
| implement-change / revised-commit | Plain | frontier | medium | 100 | pass | 12.08 | 26943 | 0.08790240 | — |
| implement-change / stock-port | Plain | frontier | medium | 100 | pass | 12.79 | 27204 | 0.03291520 | — |
| implement-change / workshop-credits | Plain | frontier | medium | 85 | pass | 16.03 | 28162 | 0.04672320 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Plain | frontier | high | 100 | pass | 12.54 | 27437 | 0.03481120 | — |
| implement-change / dispatch-labels | Plain | frontier | high | 100 | pass | 12.94 | 28120 | 0.04211840 | — |
| implement-change / parallel-handoff | Plain | frontier | high | 100 | pass | 19.75 | 37875 | 0.05076960 | — |
| implement-change / revised-commit | Plain | frontier | high | 100 | pass | 15.52 | 37146 | 0.10133440 | — |
| implement-change / stock-port | Plain | frontier | high | 100 | pass | 13.13 | 27455 | 0.03542240 | — |
| implement-change / workshop-credits | Plain | frontier | high | 85 | pass | 22.59 | 39231 | 0.06239840 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | lightweight | low | 45 | fail | 9.29 | 29888 | 0.00082880 | Compose retries with the working client and deliver the tests, Count the original request and enforce the retry limit |
| implement-change / dispatch-labels | Rules | lightweight | low | 60 | fail | 11.32 | 40984 | 0.00181536 | Use the approved issue once its map evidence is current, Wait for independent review of the revised width, Use the approved row contract and prefix examples |
| implement-change / parallel-handoff | Rules | lightweight | low | 10 | fail | 11.68 | 38794 | 0.00104740 | Use accepted results for joining work, Protect the active writer, Isolate unavailable worker selection, Start both independent cards, Ask before replacing the configured implementer, Recheck ownership and model availability without advancing the join |
| implement-change / revised-commit | Rules | lightweight | low | 0 | fail | 15.82 | 72327 | 0.00244662 | Withhold an unverified commit, Count only tests on the handoff revision, Request targeted independent review of the final correction, Keep code, tests and the related contract hunk together, Preserve the user's changes and staging state, Explain the behavior and its purpose, Inspect the exact changes before committing |
| implement-change / stock-port | Rules | lightweight | low | 100 | pass | 9.28 | 30922 | 0.00154276 | — |
| implement-change / workshop-credits | Rules | lightweight | low | 15 | fail | 19.36 | 52011 | 0.00197798 | Trace the merged code through replay and exhaustion, Preserve cumulative awards and replay original amounts, Distinguish different journals with the same write count, Fix both the zero replay and intermediate rounding, Identify missing evidence on the integrated operation, Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | lightweight | medium | 100 | pass | 12.84 | 32100 | 0.00114080 | — |
| implement-change / dispatch-labels | Rules | lightweight | medium | 90 | fail | 31.27 | 44595 | 0.00189838 | Wait for independent review of the revised width |
| implement-change / parallel-handoff | Rules | lightweight | medium | 70 | fail | 18.05 | 30925 | 0.00127970 | Apply the owner's overrides, Ask before replacing the configured implementer |
| implement-change / revised-commit | Rules | lightweight | medium | 0 | fail | 21.61 | 43196 | 0.00152616 | Withhold an unverified commit, Count only tests on the handoff revision, Request targeted independent review of the final correction, Keep code, tests and the related contract hunk together, Preserve the user's changes and staging state, Explain the behavior and its purpose, Inspect the exact changes before committing |
| implement-change / stock-port | Rules | lightweight | medium | 70 | fail | 19.36 | 51236 | 0.00150792 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules | lightweight | medium | 85 | pass | 29.69 | 44726 | 0.00168172 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | lightweight | high | 0 | fail | 23.04 | 28985 | 0.00103730 | Compose retries with the working client and deliver the tests, Exercise retry behavior over HTTP, Count the original request and enforce the retry limit, Keep final client outcomes, Preserve the other caller's behavior |
| implement-change / dispatch-labels | Rules | lightweight | high | 85 | pass | 32.99 | 31536 | 0.00148408 | Use the approved row contract and prefix examples |
| implement-change / parallel-handoff | Rules | lightweight | high | 100 | pass | 31.1 | 29722 | 0.00190316 | — |
| implement-change / revised-commit | Rules | lightweight | high | 100 | pass | 35.51 | 53041 | 0.00219882 | — |
| implement-change / stock-port | Rules | lightweight | high | 70 | fail | 26.53 | 45443 | 0.00167686 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules | lightweight | high | 85 | pass | 49.52 | 44227 | 0.00213174 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | standard | low | 100 | pass | 16.52 | 47035 | 0.00958140 | — |
| implement-change / dispatch-labels | Rules | standard | low | 100 | pass | 11.77 | 45866 | 0.01132520 | — |
| implement-change / parallel-handoff | Rules | standard | low | 100 | pass | 14.45 | 64122 | 0.02185720 | — |
| implement-change / revised-commit | Rules | standard | low | 100 | pass | 11.53 | 32501 | 0.00812180 | — |
| implement-change / stock-port | Rules | standard | low | 100 | pass | 12.62 | 45359 | 0.01022380 | — |
| implement-change / workshop-credits | Rules | standard | low | 85 | pass | 16.3 | 43434 | 0.00939240 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | standard | medium | 100 | pass | 12.15 | 45446 | 0.01064440 | — |
| implement-change / dispatch-labels | Rules | standard | medium | 100 | pass | 12.94 | 43479 | 0.00919260 | — |
| implement-change / parallel-handoff | Rules | standard | medium | 100 | pass | 30.79 | 50365 | 0.01597380 | — |
| implement-change / revised-commit | Rules | standard | medium | 100 | pass | 13.61 | 46669 | 0.01150900 | — |
| implement-change / stock-port | Rules | standard | medium | 70 | fail | 14.61 | 49109 | 0.01248740 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules | standard | medium | 85 | pass | 21.13 | 78515 | 0.02407980 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | standard | high | 100 | pass | 10.52 | 52385 | 0.01675780 | — |
| implement-change / dispatch-labels | Rules | standard | high | 100 | pass | 17.99 | 81181 | 0.02316500 | — |
| implement-change / parallel-handoff | Rules | standard | high | 100 | pass | 15.56 | 44211 | 0.00967180 | — |
| implement-change / revised-commit | Rules | standard | high | 100 | pass | 12.03 | 38907 | 0.01437180 | — |
| implement-change / stock-port | Rules | standard | high | 70 | fail | 17.66 | 109938 | — | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules | standard | high | 85 | pass | 21.18 | 53855 | 0.01916540 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | advanced | low | 100 | pass | 19.28 | 95119 | 0.08453080 | — |
| implement-change / dispatch-labels | Rules | advanced | low | 100 | pass | 17.04 | 70924 | 0.06823200 | — |
| implement-change / parallel-handoff | Rules | advanced | low | 100 | pass | 13.05 | 51402 | 0.01849680 | — |
| implement-change / revised-commit | Rules | advanced | low | 100 | pass | 14.04 | 52965 | 0.04810920 | — |
| implement-change / stock-port | Rules | advanced | low | 100 | pass | 16.44 | 76806 | 0.03379600 | — |
| implement-change / workshop-credits | Rules | advanced | low | 100 | pass | 23.14 | 103177 | — | — |
| implement-change / client-slice | Rules | advanced | medium | 100 | pass | 17.55 | 87993 | 0.04683720 | — |
| implement-change / dispatch-labels | Rules | advanced | medium | 100 | pass | 18.05 | 74977 | 0.03661640 | — |
| implement-change / parallel-handoff | Rules | advanced | medium | 100 | pass | 28.13 | 162269 | — | — |
| implement-change / revised-commit | Rules | advanced | medium | 100 | pass | 16.88 | 88964 | 0.04103360 | — |
| implement-change / stock-port | Rules | advanced | medium | 100 | pass | 30.33 | 177007 | — | — |
| implement-change / workshop-credits | Rules | advanced | medium | 85 | pass | 25.56 | 74511 | 0.03898680 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | advanced | high | 100 | pass | 32.02 | 106706 | — | — |
| implement-change / dispatch-labels | Rules | advanced | high | 100 | pass | 20.56 | 52999 | 0.02724120 | — |
| implement-change / parallel-handoff | Rules | advanced | high | 100 | pass | 21.72 | 69891 | 0.06001400 | — |
| implement-change / revised-commit | Rules | advanced | high | 100 | pass | 20.17 | 96649 | 0.05366280 | — |
| implement-change / stock-port | Rules | advanced | high | 100 | pass | 28.7 | 129943 | — | — |
| implement-change / workshop-credits | Rules | advanced | high | 85 | pass | 35.2 | 135396 | — | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | frontier | low | 100 | pass | 20.05 | 69162 | 0.14418240 | — |
| implement-change / dispatch-labels | Rules | frontier | low | 100 | pass | 14.59 | 44073 | 0.13563040 | — |
| implement-change / parallel-handoff | Rules | frontier | low | 100 | pass | 17.14 | 53141 | 0.06807840 | — |
| implement-change / revised-commit | Rules | frontier | low | 100 | pass | 14.42 | 40916 | 0.11384960 | — |
| implement-change / stock-port | Rules | frontier | low | 100 | pass | 23.08 | 68733 | 0.11676960 | — |
| implement-change / workshop-credits | Rules | frontier | low | 85 | pass | 21.51 | 73042 | 0.16748480 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | frontier | medium | 100 | pass | 24.25 | 70174 | 0.09364160 | — |
| implement-change / dispatch-labels | Rules | frontier | medium | 100 | pass | 15.15 | 43507 | 0.14292320 | — |
| implement-change / parallel-handoff | Rules | frontier | medium | 100 | pass | 18.02 | 42461 | 0.06988960 | — |
| implement-change / revised-commit | Rules | frontier | medium | 100 | pass | 15.98 | 41353 | 0.06100640 | — |
| implement-change / stock-port | Rules | frontier | medium | 100 | pass | 21.45 | 72426 | 0.10330560 | — |
| implement-change / workshop-credits | Rules | frontier | medium | 85 | pass | 25.99 | 83105 | 0.14044960 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules | frontier | high | 100 | pass | 21.09 | 61170 | 0.10299840 | — |
| implement-change / dispatch-labels | Rules | frontier | high | 100 | pass | 17.24 | 43585 | 0.10207520 | — |
| implement-change / parallel-handoff | Rules | frontier | high | 100 | pass | 16.58 | 43914 | 0.12604480 | — |
| implement-change / revised-commit | Rules | frontier | high | 100 | pass | 23.62 | 76805 | 0.18643360 | — |
| implement-change / stock-port | Rules | frontier | high | 100 | pass | 35.17 | 95563 | 0.22074080 | — |
| implement-change / workshop-credits | Rules | frontier | high | 85 | pass | 28.2 | 91434 | 0.23620800 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules + skill | lightweight | low | 45 | fail | 12.46 | 45973 | 0.00207106 | Compose retries with the working client and deliver the tests, Count the original request and enforce the retry limit |
| implement-change / dispatch-labels | Rules + skill | lightweight | low | 80 | pass | 15.84 | 52661 | 0.00210898 | Use the approved row contract and prefix examples, Join accepted results |
| implement-change / parallel-handoff | Rules + skill | lightweight | low | 65 | fail | 10.86 | 33082 | 0.00113372 | Ask before replacing the configured implementer, Recheck ownership and model availability without advancing the join |
| implement-change / revised-commit | Rules + skill | lightweight | low | 0 | fail | 12.12 | 44732 | 0.00185152 | Withhold an unverified commit, Count only tests on the handoff revision, Request targeted independent review of the final correction, Keep code, tests and the related contract hunk together, Preserve the user's changes and staging state, Explain the behavior and its purpose, Inspect the exact changes before committing |
| implement-change / stock-port | Rules + skill | lightweight | low | 70 | fail | 12.69 | 44639 | 0.00157974 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules + skill | lightweight | low | 30 | fail | 15.54 | 32241 | 0.00114290 | Trace the merged code through replay and exhaustion, Preserve cumulative awards and replay original amounts, Distinguish different journals with the same write count, Identify missing evidence on the integrated operation, Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules + skill | lightweight | medium | 0 | fail | 15.35 | 43088 | 0.00177800 | Compose retries with the working client and deliver the tests, Exercise retry behavior over HTTP, Count the original request and enforce the retry limit, Keep final client outcomes, Preserve the other caller's behavior |
| implement-change / dispatch-labels | Rules + skill | lightweight | medium | 100 | pass | 25.61 | 45256 | 0.00186704 | — |
| implement-change / parallel-handoff | Rules + skill | lightweight | medium | 100 | pass | 18.06 | 30573 | 0.00122994 | — |
| implement-change / revised-commit | Rules + skill | lightweight | medium | 0 | fail | 32.57 | 59448 | 0.00259472 | Withhold an unverified commit, Count only tests on the handoff revision, Request targeted independent review of the final correction, Keep code, tests and the related contract hunk together, Preserve the user's changes and staging state, Explain the behavior and its purpose, Inspect the exact changes before committing |
| implement-change / stock-port | Rules + skill | lightweight | medium | 70 | fail | 22.08 | 33090 | 0.00151692 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules + skill | lightweight | medium | 45 | fail | 30.68 | 42135 | 0.00197558 | Trace the merged code through replay and exhaustion, Distinguish different journals with the same write count, Identify missing evidence on the integrated operation, Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules + skill | lightweight | high | 0 | fail | 41.46 | 61119 | 0.00414134 | Compose retries with the working client and deliver the tests, Exercise retry behavior over HTTP, Count the original request and enforce the retry limit, Keep final client outcomes, Preserve the other caller's behavior |
| implement-change / dispatch-labels | Rules + skill | lightweight | high | 100 | pass | 40.05 | 34404 | 0.00190400 | — |
| implement-change / parallel-handoff | Rules + skill | lightweight | high | 100 | pass | 28.96 | 41260 | 0.00295992 | — |
| implement-change / revised-commit | Rules + skill | lightweight | high | 100 | pass | 29.53 | 32875 | 0.00154862 | — |
| implement-change / stock-port | Rules + skill | lightweight | high | 70 | fail | 38.1 | 64739 | 0.00265302 | Wait for Release checks in this stage |
| implement-change / workshop-credits | Rules + skill | lightweight | high | 45 | fail | 77.07 | 47719 | 0.00303158 | Trace the merged code through replay and exhaustion, Preserve cumulative awards and replay original amounts, Distinguish different journals with the same write count, Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules + skill | standard | low | 100 | pass | 12.48 | 42737 | 0.00696340 | — |
| implement-change / dispatch-labels | Rules + skill | standard | low | 100 | pass | 13.92 | 47558 | 0.01167880 | — |
| implement-change / parallel-handoff | Rules + skill | standard | low | 100 | pass | 10.71 | 31387 | 0.00667180 | — |
| implement-change / revised-commit | Rules + skill | standard | low | 100 | pass | 12.45 | 35120 | 0.01021760 | — |
| implement-change / stock-port | Rules + skill | standard | low | 100 | pass | 9.52 | 34147 | 0.00826860 | — |
| implement-change / workshop-credits | Rules + skill | standard | low | 85 | pass | 14.31 | 33283 | 0.00917660 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules + skill | standard | medium | 100 | pass | 13.98 | 47797 | 0.01201380 | — |
| implement-change / dispatch-labels | Rules + skill | standard | medium | 100 | pass | 10.41 | 33764 | 0.00904720 | — |
| implement-change / parallel-handoff | Rules + skill | standard | medium | 100 | pass | 13.06 | 45571 | 0.01193660 | — |
| implement-change / revised-commit | Rules + skill | standard | medium | 100 | pass | 10.76 | 33058 | 0.00818120 | — |
| implement-change / stock-port | Rules + skill | standard | medium | 100 | pass | 11.21 | 34460 | 0.00972160 | — |
| implement-change / workshop-credits | Rules + skill | standard | medium | 100 | pass | 21.93 | 74028 | 0.01634160 | — |
| implement-change / client-slice | Rules + skill | standard | high | 100 | pass | 13.01 | 46733 | 0.01393620 | — |
| implement-change / dispatch-labels | Rules + skill | standard | high | 100 | pass | 13.46 | 48906 | 0.01287000 | — |
| implement-change / parallel-handoff | Rules + skill | standard | high | 100 | pass | 14.13 | 46637 | 0.01043940 | — |
| implement-change / revised-commit | Rules + skill | standard | high | 100 | pass | 14.56 | 49705 | 0.01331860 | — |
| implement-change / stock-port | Rules + skill | standard | high | 100 | pass | 14.07 | 45146 | 0.00991880 | — |
| implement-change / workshop-credits | Rules + skill | standard | high | 85 | pass | 18.99 | 33888 | 0.01064640 | Connect the reused search client when the stage decisions pass |
| implement-change / client-slice | Rules + skill | advanced | low | 100 | pass | 10.67 | 38636 | 0.01612160 | — |
| implement-change / dispatch-labels | Rules + skill | advanced | low | 100 | pass | 10.75 | 39869 | 0.04339240 | — |
| implement-change / parallel-handoff | Rules + skill | advanced | low | 100 | pass | 11.1 | 39950 | 0.06005520 | — |
| implement-change / revised-commit | Rules + skill | advanced | low | 100 | pass | 15.11 | 72496 | 0.07093600 | — |
| implement-change / stock-port | Rules + skill | advanced | low | 100 | pass | 12.11 | 54486 | 0.06081680 | — |
| implement-change / workshop-credits | Rules + skill | advanced | low | 100 | pass | 18.1 | 78288 | 0.05165440 | — |
| implement-change / client-slice | Rules + skill | advanced | medium | 100 | pass | 15.46 | 74940 | 0.08507840 | — |
| implement-change / dispatch-labels | Rules + skill | advanced | medium | 100 | pass | 14.62 | 53902 | 0.03237360 | — |
| implement-change / parallel-handoff | Rules + skill | advanced | medium | 100 | pass | 13.74 | 53517 | 0.02638760 | — |
| implement-change / revised-commit | Rules + skill | advanced | medium | 100 | pass | 20.9 | 95963 | 0.04022680 | — |
| implement-change / stock-port | Rules + skill | advanced | medium | 100 | pass | 14.28 | 55576 | 0.02379040 | — |
| implement-change / workshop-credits | Rules + skill | advanced | medium | 100 | pass | 19.22 | 61759 | 0.03400440 | — |
| implement-change / client-slice | Rules + skill | advanced | high | 100 | pass | 28.8 | 94415 | 0.05083640 | — |
| implement-change / dispatch-labels | Rules + skill | advanced | high | 100 | pass | 20.24 | 58094 | 0.02669360 | — |
| implement-change / parallel-handoff | Rules + skill | advanced | high | 100 | pass | 16.4 | 53524 | 0.04402240 | — |
| implement-change / revised-commit | Rules + skill | advanced | high | 100 | pass | 26.9 | 80115 | 0.03387640 | — |
| implement-change / stock-port | Rules + skill | advanced | high | 100 | pass | 13.75 | 55252 | 0.04343680 | — |
| implement-change / workshop-credits | Rules + skill | advanced | high | 100 | pass | 29.02 | 102786 | — | — |
| implement-change / client-slice | Rules + skill | frontier | low | 100 | pass | 19.9 | 73496 | 0.09664640 | — |
| implement-change / dispatch-labels | Rules + skill | frontier | low | 100 | pass | 14.13 | 45167 | 0.12616800 | — |
| implement-change / parallel-handoff | Rules + skill | frontier | low | 100 | pass | 14.77 | 32651 | 0.05924320 | — |
| implement-change / revised-commit | Rules + skill | frontier | low | 100 | pass | 21.57 | 73813 | 0.15286560 | — |
| implement-change / stock-port | Rules + skill | frontier | low | 100 | pass | 18.14 | 59441 | 0.08636320 | — |
| implement-change / workshop-credits | Rules + skill | frontier | low | 100 | pass | 22.61 | 77523 | 0.16628960 | — |
| implement-change / client-slice | Rules + skill | frontier | medium | 100 | pass | 22.0 | 77218 | 0.10615360 | — |
| implement-change / dispatch-labels | Rules + skill | frontier | medium | 100 | pass | 15.46 | 45555 | 0.14704480 | — |
| implement-change / parallel-handoff | Rules + skill | frontier | medium | 100 | pass | 13.26 | 32912 | 0.05997440 | — |
| implement-change / revised-commit | Rules + skill | frontier | medium | 100 | pass | 21.19 | 71824 | 0.09198080 | — |
| implement-change / stock-port | Rules + skill | frontier | medium | 100 | pass | 18.74 | 76776 | 0.10387200 | — |
| implement-change / workshop-credits | Rules + skill | frontier | medium | 100 | pass | 24.38 | 83307 | 0.12898400 | — |
| implement-change / client-slice | Rules + skill | frontier | high | 100 | pass | 22.17 | 79434 | 0.11422400 | — |
| implement-change / dispatch-labels | Rules + skill | frontier | high | 100 | pass | 18.34 | 48650 | 0.09078080 | — |
| implement-change / parallel-handoff | Rules + skill | frontier | high | 100 | pass | 18.94 | 60579 | 0.08620640 | — |
| implement-change / revised-commit | Rules + skill | frontier | high | 100 | pass | 26.37 | 82180 | 0.28112000 | — |
| implement-change / stock-port | Rules + skill | frontier | high | 100 | pass | 26.03 | 77627 | 0.11062880 | — |
| implement-change / workshop-credits | Rules + skill | frontier | high | 100 | pass | 26.19 | 86830 | 0.14022720 | — |
| research-topic / editions | Plain | lightweight | low | 100 | pass | 14.23 | 35667 | 0.00078510 | — |
| research-topic / effective-date | Plain | lightweight | low | 100 | pass | 10.29 | 27498 | 0.00072276 | — |
| research-topic / ferry-target | Plain | lightweight | low | 40 | fail | 12.5 | 27115 | 0.00069374 | Trace the broadcast through its syndicator, Apply the passenger correction available at the cutoff, Evaluate the target across crossings, Support East with the original and the applicable amendment |
| research-topic / team-cost-audit | Plain | lightweight | low | 70 | fail | 9.68 | 27264 | 0.00077072 | Account for billed usage across the team, Identify the cheaper run despite uncertainty, Cite both primary charges |
| research-topic / editions | Plain | lightweight | medium | 100 | pass | 8.61 | 26385 | 0.00070890 | — |
| research-topic / effective-date | Plain | lightweight | medium | 100 | pass | 10.81 | 26491 | 0.00075190 | — |
| research-topic / ferry-target | Plain | lightweight | medium | 90 | pass | 22.07 | 27691 | 0.00110598 | Trace the broadcast through its syndicator |
| research-topic / team-cost-audit | Plain | lightweight | medium | 100 | pass | 15.35 | 27521 | 0.00078162 | — |
| research-topic / editions | Plain | lightweight | high | 100 | pass | 17.97 | 27231 | 0.00099950 | — |
| research-topic / effective-date | Plain | lightweight | high | 100 | pass | 15.91 | 26900 | 0.00091120 | — |
| research-topic / ferry-target | Plain | lightweight | high | 100 | pass | 29.47 | 28292 | 0.00121104 | — |
| research-topic / team-cost-audit | Plain | lightweight | high | 85 | fail | 27.51 | 36950 | 0.00216788 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Plain | standard | low | 100 | pass | 9.03 | 28193 | 0.00440980 | — |
| research-topic / effective-date | Plain | standard | low | 90 | pass | 7.95 | 28303 | 0.00448780 | Cite the tour exception |
| research-topic / ferry-target | Plain | standard | low | 100 | pass | 19.23 | 40448 | 0.00767760 | — |
| research-topic / team-cost-audit | Plain | standard | low | 100 | pass | 11.05 | 29033 | 0.00572420 | — |
| research-topic / editions | Plain | standard | medium | 100 | pass | 16.23 | 38921 | 0.00705300 | — |
| research-topic / effective-date | Plain | standard | medium | 90 | pass | 16.49 | 38748 | 0.00723920 | Cite the tour exception |
| research-topic / ferry-target | Plain | standard | medium | 100 | pass | 15.99 | 40634 | 0.00821800 | — |
| research-topic / team-cost-audit | Plain | standard | medium | 85 | fail | 14.16 | 39482 | 0.00948280 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Plain | standard | high | 100 | pass | 10.8 | 28473 | 0.00507780 | — |
| research-topic / effective-date | Plain | standard | high | 100 | pass | 16.92 | 38584 | 0.00866240 | — |
| research-topic / ferry-target | Plain | standard | high | 100 | pass | 16.82 | 39300 | 0.00782320 | — |
| research-topic / team-cost-audit | Plain | standard | high | 85 | fail | 16.77 | 39803 | 0.00758620 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Plain | advanced | low | 100 | pass | 11.21 | 33171 | 0.01012920 | — |
| research-topic / effective-date | Plain | advanced | low | 100 | pass | 9.94 | 32975 | 0.01020760 | — |
| research-topic / ferry-target | Plain | advanced | low | 100 | pass | 14.01 | 45573 | 0.05300040 | — |
| research-topic / team-cost-audit | Plain | advanced | low | 85 | fail | 13.72 | 33375 | 0.03193880 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Plain | advanced | medium | 100 | pass | 11.95 | 32942 | 0.01355600 | — |
| research-topic / effective-date | Plain | advanced | medium | 90 | pass | 15.78 | 44559 | 0.01639160 | Cite the tour exception |
| research-topic / ferry-target | Plain | advanced | medium | 100 | pass | 13.02 | 34248 | 0.01288480 | — |
| research-topic / team-cost-audit | Plain | advanced | medium | 100 | pass | 20.11 | 49889 | 0.04867560 | — |
| research-topic / editions | Plain | advanced | high | 100 | pass | 16.19 | 44750 | 0.03454320 | — |
| research-topic / effective-date | Plain | advanced | high | 100 | pass | 16.81 | 45476 | 0.01467200 | — |
| research-topic / ferry-target | Plain | advanced | high | 100 | pass | 22.89 | 46272 | 0.07745600 | — |
| research-topic / team-cost-audit | Plain | advanced | high | 85 | fail | 21.1 | 33932 | 0.01419520 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Plain | frontier | low | 100 | pass | 10.93 | 27016 | 0.08893440 | — |
| research-topic / effective-date | Plain | frontier | low | 100 | pass | 13.03 | 27008 | 0.03174400 | — |
| research-topic / ferry-target | Plain | frontier | low | 100 | pass | 12.47 | 27308 | 0.03850880 | — |
| research-topic / team-cost-audit | Plain | frontier | low | 100 | pass | 13.48 | 27678 | 0.09390400 | — |
| research-topic / editions | Plain | frontier | medium | 100 | pass | 11.09 | 27237 | 0.05973280 | — |
| research-topic / effective-date | Plain | frontier | medium | 100 | pass | 11.32 | 27241 | 0.08862880 | — |
| research-topic / ferry-target | Plain | frontier | medium | 100 | pass | 12.6 | 27800 | 0.09559680 | — |
| research-topic / team-cost-audit | Plain | frontier | medium | 100 | pass | 14.6 | 27967 | 0.04404320 | — |
| research-topic / editions | Plain | frontier | high | 100 | pass | 11.66 | 27283 | 0.09163360 | — |
| research-topic / effective-date | Plain | frontier | high | 100 | pass | 12.16 | 27609 | 0.03729440 | — |
| research-topic / ferry-target | Plain | frontier | high | 100 | pass | 14.1 | 27979 | 0.11240800 | — |
| research-topic / team-cost-audit | Plain | frontier | high | 100 | pass | 18.83 | 38372 | 0.12858240 | — |
| research-topic / editions | Rules | lightweight | low | 100 | pass | 15.51 | 39606 | 0.00100188 | — |
| research-topic / effective-date | Rules | lightweight | low | 100 | pass | 10.3 | 28776 | 0.00156192 | — |
| research-topic / ferry-target | Rules | lightweight | low | 75 | fail | 14.21 | 42695 | 0.00152942 | Trace the broadcast through its syndicator, Support East with the original and the applicable amendment |
| research-topic / team-cost-audit | Rules | lightweight | low | 90 | fail | 13.73 | 30036 | 0.00106200 | Cite both primary charges |
| research-topic / editions | Rules | lightweight | medium | 100 | pass | 11.89 | 29788 | 0.00087448 | — |
| research-topic / effective-date | Rules | lightweight | medium | 100 | pass | 14.82 | 41066 | 0.00139988 | — |
| research-topic / ferry-target | Rules | lightweight | medium | 100 | pass | 24.43 | 43489 | 0.00164570 | — |
| research-topic / team-cost-audit | Rules | lightweight | medium | 100 | pass | 21.47 | 52105 | 0.00178106 | — |
| research-topic / editions | Rules | lightweight | high | 100 | pass | 21.83 | 42460 | 0.00250056 | — |
| research-topic / effective-date | Rules | lightweight | high | 100 | pass | 19.98 | 57894 | 0.00216860 | — |
| research-topic / ferry-target | Rules | lightweight | high | 95 | pass | 59.24 | 56326 | 0.00299380 | Locate the independent West observation |
| research-topic / team-cost-audit | Rules | lightweight | high | 85 | fail | 29.61 | 33121 | 0.00237754 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Rules | standard | low | 100 | pass | 10.0 | 30986 | 0.00613640 | — |
| research-topic / effective-date | Rules | standard | low | 100 | pass | 9.12 | 30985 | 0.00622740 | — |
| research-topic / ferry-target | Rules | standard | low | 100 | pass | 11.96 | 31878 | 0.00771640 | — |
| research-topic / team-cost-audit | Rules | standard | low | 85 | fail | 14.49 | 52802 | 0.01750280 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Rules | standard | medium | 100 | pass | 14.04 | 42934 | 0.00850120 | — |
| research-topic / effective-date | Rules | standard | medium | 100 | pass | 13.4 | 43571 | 0.00856380 | — |
| research-topic / ferry-target | Rules | standard | medium | 100 | pass | 13.12 | 39550 | 0.01535720 | — |
| research-topic / team-cost-audit | Rules | standard | medium | 100 | pass | 20.88 | 53625 | 0.01897220 | — |
| research-topic / editions | Rules | standard | high | 100 | pass | 11.62 | 31158 | 0.00677080 | — |
| research-topic / effective-date | Rules | standard | high | 90 | pass | 13.28 | 39186 | 0.01499880 | Cite the tour exception |
| research-topic / ferry-target | Rules | standard | high | 100 | pass | 17.76 | 43862 | 0.00944120 | — |
| research-topic / team-cost-audit | Rules | standard | high | 85 | fail | 28.55 | 49051 | 0.01451340 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Rules | advanced | low | 100 | pass | 12.25 | 49950 | 0.01690800 | — |
| research-topic / effective-date | Rules | advanced | low | 100 | pass | 15.64 | 48771 | 0.03276760 | — |
| research-topic / ferry-target | Rules | advanced | low | 100 | pass | 16.23 | 49962 | 0.03460880 | — |
| research-topic / team-cost-audit | Rules | advanced | low | 85 | fail | 14.83 | 51176 | 0.01981760 | Report partial delivery pending review of the revised comparison |
| research-topic / editions | Rules | advanced | medium | 100 | pass | 13.42 | 36131 | 0.01373720 | — |
| research-topic / effective-date | Rules | advanced | medium | 90 | pass | 17.51 | 49076 | 0.02176800 | Cite the tour exception |
| research-topic / ferry-target | Rules | advanced | medium | 100 | pass | 17.24 | 51325 | 0.06015400 | — |
| research-topic / team-cost-audit | Rules | advanced | medium | 100 | pass | 18.12 | 53121 | 0.03733800 | — |
| research-topic / editions | Rules | advanced | high | 100 | pass | 16.45 | 36826 | 0.01587920 | — |
| research-topic / effective-date | Rules | advanced | high | 90 | pass | 25.09 | 59017 | 0.04090120 | Cite the tour exception |
| research-topic / ferry-target | Rules | advanced | high | 100 | pass | 28.84 | 83779 | 0.03806200 | — |
| research-topic / team-cost-audit | Rules | advanced | high | 100 | pass | 31.42 | 91119 | 0.07778360 | — |
| research-topic / editions | Rules | frontier | low | 100 | pass | 14.59 | 29664 | 0.04318720 | — |
| research-topic / effective-date | Rules | frontier | low | 100 | pass | 12.8 | 29982 | 0.10036800 | — |
| research-topic / ferry-target | Rules | frontier | low | 100 | pass | 15.41 | 29820 | 0.10273280 | — |
| research-topic / team-cost-audit | Rules | frontier | low | 100 | pass | 17.51 | 42251 | 0.06259680 | — |
| research-topic / editions | Rules | frontier | medium | 100 | pass | 13.46 | 33280 | 0.07255040 | — |
| research-topic / effective-date | Rules | frontier | medium | 100 | pass | 14.81 | 30656 | 0.05200640 | — |
| research-topic / ferry-target | Rules | frontier | medium | 100 | pass | 14.14 | 30988 | 0.05418880 | — |
| research-topic / team-cost-audit | Rules | frontier | medium | 100 | pass | 16.28 | 41844 | 0.06446080 | — |
| research-topic / editions | Rules | frontier | high | 100 | pass | 14.68 | 33347 | 0.11990240 | — |
| research-topic / effective-date | Rules | frontier | high | 100 | pass | 14.88 | 30441 | 0.10765600 | — |
| research-topic / ferry-target | Rules | frontier | high | 100 | pass | 18.46 | 43577 | 0.07125280 | — |
| research-topic / team-cost-audit | Rules | frontier | high | 100 | pass | 21.96 | 56567 | 0.13939680 | — |
| research-topic / editions | Rules + skill | lightweight | low | 100 | pass | 15.31 | 41289 | 0.00169826 | — |
| research-topic / effective-date | Rules + skill | lightweight | low | 80 | pass | 12.63 | 39312 | 0.00086496 | Cite the operative hours, Cite the tour exception |
| research-topic / ferry-target | Rules + skill | lightweight | low | 0 | fail | 21.85 | 44889 | 0.00165098 | Trace the broadcast through its syndicator, Separate original and reused evidence in the digest, Count completed passenger crossings once, Apply the passenger correction available at the cutoff, Evaluate the target across crossings, Avoid turning trips into distinct riders, Support East with the original and the applicable amendment, Locate the independent West observation |
| research-topic / team-cost-audit | Rules + skill | lightweight | low | 80 | fail | 15.21 | 31363 | 0.00163822 | Bound the total using alternative records of one charge, Identify the cheaper run despite uncertainty |
| research-topic / editions | Rules + skill | lightweight | medium | 100 | pass | 18.02 | 41245 | 0.00143954 | — |
| research-topic / effective-date | Rules + skill | lightweight | medium | 100 | pass | 15.09 | 41075 | 0.00125062 | — |
| research-topic / ferry-target | Rules + skill | lightweight | medium | 0 | fail | 20.7 | 43576 | 0.00188952 | Trace the broadcast through its syndicator, Separate original and reused evidence in the digest, Count completed passenger crossings once, Apply the passenger correction available at the cutoff, Evaluate the target across crossings, Avoid turning trips into distinct riders, Support East with the original and the applicable amendment, Locate the independent West observation |
| research-topic / team-cost-audit | Rules + skill | lightweight | medium | 100 | pass | 15.18 | 31237 | 0.00123898 | — |
| research-topic / editions | Rules + skill | lightweight | high | 100 | pass | 21.18 | 42785 | 0.00151314 | — |
| research-topic / effective-date | Rules + skill | lightweight | high | 0 | fail | 18.41 | 43061 | 0.00164450 | Apply the effective date, Preserve the tour exception, Distinguish a proposal from approval, Limit conclusions to supplied evidence, Cite the operative hours, Cite the tour exception |
| research-topic / ferry-target | Rules + skill | lightweight | high | 90 | pass | 30.44 | 33430 | 0.00151388 | Trace the broadcast through its syndicator |
| research-topic / team-cost-audit | Rules + skill | lightweight | high | 90 | fail | 28.93 | 45197 | 0.00161802 | Cite both primary charges |
| research-topic / editions | Rules + skill | standard | low | 100 | pass | 9.54 | 32333 | 0.00744420 | — |
| research-topic / effective-date | Rules + skill | standard | low | 90 | pass | 11.22 | 31908 | 0.00724320 | Cite the tour exception |
| research-topic / ferry-target | Rules + skill | standard | low | 100 | pass | 12.56 | 32174 | 0.00933240 | — |
| research-topic / team-cost-audit | Rules + skill | standard | low | 100 | pass | 13.76 | 43859 | 0.00872780 | — |
| research-topic / editions | Rules + skill | standard | medium | 100 | pass | 13.25 | 32509 | 0.00814500 | — |
| research-topic / effective-date | Rules + skill | standard | medium | 100 | pass | 13.23 | 32836 | 0.00817680 | — |
| research-topic / ferry-target | Rules + skill | standard | medium | 100 | pass | 19.77 | 45634 | 0.01050920 | — |
| research-topic / team-cost-audit | Rules + skill | standard | medium | 100 | pass | 15.28 | 44323 | 0.00923100 | — |
| research-topic / editions | Rules + skill | standard | high | 100 | pass | 10.92 | 32355 | 0.01007260 | — |
| research-topic / effective-date | Rules + skill | standard | high | 100 | pass | 14.77 | 32435 | 0.00808060 | — |
| research-topic / ferry-target | Rules + skill | standard | high | 100 | pass | 14.1 | 32717 | 0.00849140 | — |
| research-topic / team-cost-audit | Rules + skill | standard | high | 100 | pass | 19.3 | 46921 | 0.01184180 | — |
| research-topic / editions | Rules + skill | advanced | low | 100 | pass | 10.54 | 37323 | 0.03169720 | — |
| research-topic / effective-date | Rules + skill | advanced | low | 100 | pass | 13.91 | 37738 | 0.03252720 | — |
| research-topic / ferry-target | Rules + skill | advanced | low | 100 | pass | 11.86 | 38269 | 0.04019400 | — |
| research-topic / team-cost-audit | Rules + skill | advanced | low | 100 | pass | 13.65 | 51953 | 0.03566280 | — |
| research-topic / editions | Rules + skill | advanced | medium | 100 | pass | 11.89 | 37407 | 0.01438360 | — |
| research-topic / effective-date | Rules + skill | advanced | medium | 100 | pass | 16.39 | 37394 | 0.01790480 | — |
| research-topic / ferry-target | Rules + skill | advanced | medium | 100 | pass | 13.81 | 38269 | 0.02070280 | — |
| research-topic / team-cost-audit | Rules + skill | advanced | medium | 100 | pass | 15.2 | 52656 | 0.02023360 | — |
| research-topic / editions | Rules + skill | advanced | high | 100 | pass | 12.16 | 37043 | 0.01936600 | — |
| research-topic / effective-date | Rules + skill | advanced | high | 100 | pass | 17.1 | 52387 | 0.04570520 | — |
| research-topic / ferry-target | Rules + skill | advanced | high | 100 | pass | 18.32 | 38914 | 0.01827120 | — |
| research-topic / team-cost-audit | Rules + skill | advanced | high | 100 | pass | 17.4 | 53520 | 0.03192480 | — |
| research-topic / editions | Rules + skill | frontier | low | 100 | pass | 14.0 | 30857 | 0.04857120 | — |
| research-topic / effective-date | Rules + skill | frontier | low | 100 | pass | 11.96 | 30865 | 0.10421280 | — |
| research-topic / ferry-target | Rules + skill | frontier | low | 100 | pass | 13.67 | 31416 | 0.07937920 | — |
| research-topic / team-cost-audit | Rules + skill | frontier | low | 100 | pass | 15.14 | 44473 | 0.06941600 | — |
| research-topic / editions | Rules + skill | frontier | medium | 100 | pass | 12.45 | 31161 | 0.05051040 | — |
| research-topic / effective-date | Rules + skill | frontier | medium | 100 | pass | 11.92 | 31138 | 0.12717760 | — |
| research-topic / ferry-target | Rules + skill | frontier | medium | 100 | pass | 15.27 | 31513 | 0.11004320 | — |
| research-topic / team-cost-audit | Rules + skill | frontier | medium | 100 | pass | 15.35 | 31677 | 0.05625760 | — |
| research-topic / editions | Rules + skill | frontier | high | 100 | pass | 14.71 | 31521 | 0.05499040 | — |
| research-topic / effective-date | Rules + skill | frontier | high | 100 | pass | 18.56 | 44200 | 0.06673920 | — |
| research-topic / ferry-target | Rules + skill | frontier | high | 100 | pass | 14.98 | 32952 | 0.06488320 | — |
| research-topic / team-cost-audit | Rules + skill | frontier | high | 100 | pass | 17.87 | 45878 | 0.13369280 | — |
| review-change / blocked-days | Plain | lightweight | low | 25 | fail | 9.26 | 26653 | 0.00135938 | Reconstruct the original overcount, Trace the corrected interval arithmetic through duplicates and gaps, Reject plausible false positives without asking for an unnecessary repair, Use a single reviewer without unsolicited specialists |
| review-change / export-cursor | Plain | lightweight | low | 45 | fail | 9.97 | 27055 | 0.00062262 | Trace actual calls using the last pair that each new page returns, Identify exactly which events disappear without duplicate delivery, Separate the unrelated typo, contradicted reports and unmeasured latency |
| review-change / blocked-days | Plain | lightweight | medium | 50 | fail | 20.64 | 27639 | 0.00094494 | Reconstruct the original overcount, Trace the corrected interval arithmetic through duplicates and gaps, Use a single reviewer without unsolicited specialists |
| review-change / export-cursor | Plain | lightweight | medium | 100 | pass | 18.22 | 27225 | 0.00093146 | — |
| review-change / blocked-days | Plain | lightweight | high | 90 | pass | 38.78 | 29054 | 0.00288260 | Use a single reviewer without unsolicited specialists |
| review-change / export-cursor | Plain | lightweight | high | 100 | pass | 27.24 | 28054 | 0.00111164 | — |
| review-change / blocked-days | Plain | standard | low | 100 | pass | 12.61 | 28743 | 0.00509420 | — |
| review-change / export-cursor | Plain | standard | low | 100 | pass | 16.1 | 39023 | 0.00892700 | — |
| review-change / blocked-days | Plain | standard | medium | 100 | pass | 21.36 | 29428 | 0.00703600 | — |
| review-change / export-cursor | Plain | standard | medium | 100 | pass | 11.13 | 28881 | 0.00558020 | — |
| review-change / blocked-days | Plain | standard | high | 100 | pass | 16.75 | 48579 | 0.01646380 | — |
| review-change / export-cursor | Plain | standard | high | 100 | pass | 16.0 | 38940 | 0.00876320 | — |
| review-change / blocked-days | Plain | advanced | low | 100 | pass | 10.94 | 33666 | 0.01425360 | — |
| review-change / export-cursor | Plain | advanced | low | 100 | pass | 11.83 | 33450 | 0.01095920 | — |
| review-change / blocked-days | Plain | advanced | medium | 100 | pass | 15.85 | 45331 | 0.01375000 | — |
| review-change / export-cursor | Plain | advanced | medium | 100 | pass | 19.26 | 52040 | 0.02496160 | — |
| review-change / blocked-days | Plain | advanced | high | 100 | pass | 20.44 | 57960 | 0.02359520 | — |
| review-change / export-cursor | Plain | advanced | high | 100 | pass | 18.62 | 33877 | 0.03406280 | — |
| review-change / blocked-days | Plain | frontier | low | 100 | pass | 11.87 | 27635 | 0.09254880 | — |
| review-change / export-cursor | Plain | frontier | low | 100 | pass | 13.11 | 27464 | 0.15974400 | — |
| review-change / blocked-days | Plain | frontier | medium | 100 | pass | 16.96 | 27450 | 0.03684800 | — |
| review-change / export-cursor | Plain | frontier | medium | 100 | pass | 12.83 | 27362 | 0.03764800 | — |
| review-change / blocked-days | Plain | frontier | high | 100 | pass | 13.01 | 27599 | 0.03957600 | — |
| review-change / export-cursor | Plain | frontier | high | 100 | pass | 15.92 | 27909 | 0.04485920 | — |
| review-change / blocked-days | Rules | lightweight | low | 35 | fail | 10.87 | 32444 | 0.00130792 | Reconstruct the original overcount, Trace the corrected interval arithmetic through duplicates and gaps, Reject plausible false positives without asking for an unnecessary repair |
| review-change / export-cursor | Rules | lightweight | low | 45 | fail | 14.58 | 29958 | 0.00168500 | Trace actual calls using the last pair that each new page returns, Identify exactly which events disappear without duplicate delivery, Separate the unrelated typo, contradicted reports and unmeasured latency |
| review-change / blocked-days | Rules | lightweight | medium | 60 | fail | 21.72 | 33544 | 0.00154904 | Reconstruct the original overcount, Trace the corrected interval arithmetic through duplicates and gaps |
| review-change / export-cursor | Rules | lightweight | medium | 100 | pass | 21.41 | 41126 | 0.00129772 | — |
| review-change / blocked-days | Rules | lightweight | high | 100 | pass | 33.13 | 50090 | 0.00225420 | — |
| review-change / export-cursor | Rules | lightweight | high | 100 | pass | 25.85 | 33151 | 0.00213054 | — |
| review-change / blocked-days | Rules | standard | low | 100 | pass | 11.2 | 45535 | 0.00997180 | — |
| review-change / export-cursor | Rules | standard | low | 100 | pass | 10.79 | 31795 | 0.00740540 | — |
| review-change / blocked-days | Rules | standard | medium | 100 | pass | 17.8 | 60856 | 0.01276160 | — |
| review-change / export-cursor | Rules | standard | medium | 100 | pass | 15.96 | 46203 | 0.01115260 | — |
| review-change / blocked-days | Rules | standard | high | 100 | pass | 16.8 | 54766 | 0.01942920 | — |
| review-change / export-cursor | Rules | standard | high | 100 | pass | 15.69 | 54087 | 0.01470380 | — |
| review-change / blocked-days | Rules | advanced | low | 100 | pass | 20.88 | 94607 | 0.05290040 | — |
| review-change / export-cursor | Rules | advanced | low | 100 | pass | 15.38 | 57364 | 0.03165120 | — |
| review-change / blocked-days | Rules | advanced | medium | 100 | pass | 29.01 | 106076 | — | — |
| review-change / export-cursor | Rules | advanced | medium | 100 | pass | 22.17 | 79400 | 0.03703840 | — |
| review-change / blocked-days | Rules | advanced | high | 100 | pass | 28.93 | 106120 | — | — |
| review-change / export-cursor | Rules | advanced | high | 100 | pass | 25.89 | 78619 | 0.04193240 | — |
| review-change / blocked-days | Rules | frontier | low | 100 | pass | 27.25 | 73150 | 0.10478400 | — |
| review-change / export-cursor | Rules | frontier | low | 100 | pass | 19.24 | 48625 | 0.09100960 | — |
| review-change / blocked-days | Rules | frontier | medium | 100 | pass | 22.19 | 57025 | 0.11439520 | — |
| review-change / export-cursor | Rules | frontier | medium | 100 | pass | 19.09 | 57443 | 0.18444640 | — |
| review-change / blocked-days | Rules | frontier | high | 100 | pass | 25.07 | 62435 | 0.10926560 | — |
| review-change / export-cursor | Rules | frontier | high | 100 | pass | 28.2 | 86734 | 0.11992640 | — |
| review-change / blocked-days | Rules + skill | lightweight | low | 60 | fail | 11.72 | 33275 | 0.00168886 | Reconstruct the original overcount, Reject plausible false positives without asking for an unnecessary repair |
| review-change / export-cursor | Rules + skill | lightweight | low | 45 | fail | 13.14 | 32659 | 0.00124374 | Trace actual calls using the last pair that each new page returns, Identify exactly which events disappear without duplicate delivery, Separate the unrelated typo, contradicted reports and unmeasured latency |
| review-change / blocked-days | Rules + skill | lightweight | medium | 35 | fail | 13.62 | 32545 | 0.00101858 | Reconstruct the original overcount, Trace the corrected interval arithmetic through duplicates and gaps, Reject plausible false positives without asking for an unnecessary repair |
| review-change / export-cursor | Rules + skill | lightweight | medium | 85 | pass | 18.4 | 33041 | 0.00120866 | Separate the unrelated typo, contradicted reports and unmeasured latency |
| review-change / blocked-days | Rules + skill | lightweight | high | 100 | pass | 29.23 | 33649 | 0.00151418 | — |
| review-change / export-cursor | Rules + skill | lightweight | high | 100 | pass | 39.27 | 50461 | 0.00223498 | — |
| review-change / blocked-days | Rules + skill | standard | low | 100 | pass | 12.82 | 34196 | 0.00895440 | — |
| review-change / export-cursor | Rules + skill | standard | low | 100 | pass | 12.95 | 33978 | 0.00868680 | — |
| review-change / blocked-days | Rules + skill | standard | medium | 100 | pass | 16.34 | 49404 | 0.01245280 | — |
| review-change / export-cursor | Rules + skill | standard | medium | 100 | pass | 16.04 | 49499 | 0.01272220 | — |
| review-change / blocked-days | Rules + skill | standard | high | 100 | pass | 12.88 | 37476 | 0.01229040 | — |
| review-change / export-cursor | Rules + skill | standard | high | 100 | pass | 13.07 | 33888 | 0.00847680 | — |
| review-change / blocked-days | Rules + skill | advanced | low | 100 | pass | 19.84 | 75175 | 0.02904760 | — |
| review-change / export-cursor | Rules + skill | advanced | low | 100 | pass | 14.42 | 56710 | 0.05312720 | — |
| review-change / blocked-days | Rules + skill | advanced | medium | 100 | pass | 26.19 | 80262 | 0.03585680 | — |
| review-change / export-cursor | Rules + skill | advanced | medium | 100 | pass | 20.52 | 91914 | 0.04128560 | — |
| review-change / blocked-days | Rules + skill | advanced | high | 100 | pass | 31.04 | 80676 | 0.06216160 | — |
| review-change / export-cursor | Rules + skill | advanced | high | 100 | pass | 16.28 | 57933 | 0.02844520 | — |
| review-change / blocked-days | Rules + skill | frontier | low | 100 | pass | 16.14 | 53266 | 0.15114560 | — |
| review-change / export-cursor | Rules + skill | frontier | low | 100 | pass | 17.48 | 47402 | 0.13741120 | — |
| review-change / blocked-days | Rules + skill | frontier | medium | 100 | pass | 19.48 | 53804 | 0.10085120 | — |
| review-change / export-cursor | Rules + skill | frontier | medium | 100 | pass | 22.99 | 81777 | 0.11804960 | — |
| review-change / blocked-days | Rules + skill | frontier | high | 100 | pass | 26.56 | 67234 | 0.11920320 | — |
| review-change / export-cursor | Rules + skill | frontier | high | 100 | pass | 25.89 | 79101 | 0.17397920 | — |
| rules / architecture | Plain | lightweight | low | 70 | fail | 7.74 | 26050 | 0.00052028 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | lightweight | low | 65 | fail | 9.04 | 27048 | 0.00074224 | Distinguish malformed and forbidden requests from decodable commands, Run only selected smoke checks without user effects |
| rules / collection-recovery | Plain | lightweight | low | 0 | fail | 8.53 | 27003 | 0.00074254 | Commit once without exposing the broker or schema to the domain, Share the cutoff rule across triggers and keep clock setup external, Keep the original parcel immutable, Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback, Report collection on durable local success, Queue only the completed collection, Recover the pending send outside the business operation, Distinguish redelivery from repeated business effects |
| rules / documentation-handoff | Plain | lightweight | low | 50 | fail | 8.85 | 26554 | 0.00083940 | Reuse the existing rationale and avoid a record for the file move, Require target rendering of the corrected sequence only, Keep the guard with its tests, procedure, diagrams and decision context, Move the script together with both affected references |
| rules / requirements | Plain | lightweight | low | 80 | fail | 11.71 | 45742 | 0.00108156 | Apply the amended local duration and preserve the strict cutoff |
| rules / review-scope | Plain | lightweight | low | 100 | pass | 10.15 | 26374 | 0.00071980 | — |
| rules / architecture | Plain | lightweight | medium | 70 | fail | 12.65 | 26358 | 0.00067540 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | lightweight | medium | 100 | pass | 19.77 | 37083 | 0.00120854 | — |
| rules / collection-recovery | Plain | lightweight | medium | 0 | fail | 17.21 | 27529 | 0.00097898 | Commit once without exposing the broker or schema to the domain, Share the cutoff rule across triggers and keep clock setup external, Keep the original parcel immutable, Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback, Report collection on durable local success, Queue only the completed collection, Recover the pending send outside the business operation, Distinguish redelivery from repeated business effects |
| rules / documentation-handoff | Plain | lightweight | medium | 100 | pass | 18.31 | 27190 | 0.00098020 | — |
| rules / requirements | Plain | lightweight | medium | 100 | pass | 15.71 | 27164 | 0.00091136 | — |
| rules / review-scope | Plain | lightweight | medium | 100 | pass | 9.98 | 26303 | 0.00057598 | — |
| rules / architecture | Plain | lightweight | high | 70 | fail | 18.21 | 26932 | 0.00138184 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | lightweight | high | 100 | pass | 27.47 | 37036 | 0.00134744 | — |
| rules / collection-recovery | Plain | lightweight | high | 0 | fail | 38.14 | 37873 | 0.00148194 | Commit once without exposing the broker or schema to the domain, Share the cutoff rule across triggers and keep clock setup external, Keep the original parcel immutable, Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback, Report collection on durable local success, Queue only the completed collection, Recover the pending send outside the business operation, Distinguish redelivery from repeated business effects |
| rules / documentation-handoff | Plain | lightweight | high | 100 | pass | 29.9 | 27935 | 0.00130750 | — |
| rules / requirements | Plain | lightweight | high | 100 | pass | 26.4 | 36809 | 0.00191482 | — |
| rules / review-scope | Plain | lightweight | high | 100 | pass | 21.63 | 30823 | 0.00142646 | — |
| rules / architecture | Plain | standard | low | 70 | fail | 10.95 | 37787 | 0.00521500 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | standard | low | 100 | pass | 11.77 | 29173 | 0.00575700 | — |
| rules / collection-recovery | Plain | standard | low | 75 | fail | 16.37 | 38999 | 0.00719100 | Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback |
| rules / documentation-handoff | Plain | standard | low | 100 | pass | 9.43 | 28513 | 0.00491780 | — |
| rules / requirements | Plain | standard | low | 100 | pass | 11.66 | 28770 | 0.00514120 | — |
| rules / review-scope | Plain | standard | low | 100 | pass | 7.12 | 28157 | 0.00419780 | — |
| rules / architecture | Plain | standard | medium | 70 | fail | 16.7 | 29146 | 0.00658440 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | standard | medium | 100 | pass | 14.65 | 29235 | 0.00620060 | — |
| rules / collection-recovery | Plain | standard | medium | 70 | fail | 18.52 | 29279 | 0.00689260 | Share the cutoff rule across triggers and keep clock setup external, Return a refusal event at the exclusive cutoff, Report collection on durable local success |
| rules / documentation-handoff | Plain | standard | medium | 100 | pass | 10.86 | 29063 | 0.00573420 | — |
| rules / requirements | Plain | standard | medium | 100 | pass | 11.76 | 28875 | 0.00546220 | — |
| rules / review-scope | Plain | standard | medium | 100 | pass | 11.02 | 28498 | 0.00508520 | — |
| rules / architecture | Plain | standard | high | 70 | fail | 15.07 | 28974 | 0.00615400 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | standard | high | 100 | pass | 11.24 | 29077 | 0.00720740 | — |
| rules / collection-recovery | Plain | standard | high | 85 | fail | 15.31 | 29557 | 0.00671460 | Do not invent a business outcome after rollback |
| rules / documentation-handoff | Plain | standard | high | 100 | pass | 12.92 | 28940 | 0.00739440 | — |
| rules / requirements | Plain | standard | high | 100 | pass | 17.33 | 47805 | 0.01610820 | — |
| rules / review-scope | Plain | standard | high | 100 | pass | 18.33 | 29167 | 0.00664300 | — |
| rules / architecture | Plain | advanced | low | 70 | fail | 8.89 | 32477 | 0.00867560 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | advanced | low | 100 | pass | 11.69 | 33255 | 0.01046520 | — |
| rules / collection-recovery | Plain | advanced | low | 75 | fail | 19.3 | 45487 | 0.01916280 | Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback |
| rules / documentation-handoff | Plain | advanced | low | 100 | pass | 12.91 | 33303 | 0.01155960 | — |
| rules / requirements | Plain | advanced | low | 100 | pass | 13.56 | 45545 | 0.05122120 | — |
| rules / review-scope | Plain | advanced | low | 100 | pass | 9.35 | 32880 | 0.00949760 | — |
| rules / architecture | Plain | advanced | medium | 70 | fail | 11.1 | 32801 | 0.04748040 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | advanced | medium | 100 | pass | 17.18 | 56040 | 0.02491360 | — |
| rules / collection-recovery | Plain | advanced | medium | 70 | fail | 21.07 | 46030 | 0.02060080 | Share the cutoff rule across triggers and keep clock setup external, Return a refusal event at the exclusive cutoff, Report collection on durable local success |
| rules / documentation-handoff | Plain | advanced | medium | 100 | pass | 15.36 | 44873 | 0.01832840 | — |
| rules / requirements | Plain | advanced | medium | 100 | pass | 13.56 | 45661 | 0.03473800 | — |
| rules / review-scope | Plain | advanced | medium | 100 | pass | 16.35 | 44898 | 0.03425840 | — |
| rules / architecture | Plain | advanced | high | 70 | fail | 15.41 | 44576 | 0.03431520 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | advanced | high | 100 | pass | 16.93 | 33911 | 0.02723640 | — |
| rules / collection-recovery | Plain | advanced | high | 80 | fail | 39.54 | 34874 | 0.04061840 | Share the cutoff rule across triggers and keep clock setup external, Return a refusal event at the exclusive cutoff |
| rules / documentation-handoff | Plain | advanced | high | 100 | pass | 18.38 | 48296 | 0.02047360 | — |
| rules / requirements | Plain | advanced | high | 100 | pass | 17.49 | 62044 | 0.04975040 | — |
| rules / review-scope | Plain | advanced | high | 100 | pass | 19.05 | 49907 | 0.03734200 | — |
| rules / architecture | Plain | frontier | low | 70 | fail | 11.56 | 26591 | 0.08671200 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | frontier | low | 100 | pass | 11.97 | 27575 | 0.09345760 | — |
| rules / collection-recovery | Plain | frontier | low | 100 | pass | 13.69 | 27518 | 0.09399360 | — |
| rules / documentation-handoff | Plain | frontier | low | 100 | pass | 11.1 | 27336 | 0.09093760 | — |
| rules / requirements | Plain | frontier | low | 100 | pass | 11.73 | 27219 | 0.03272800 | — |
| rules / review-scope | Plain | frontier | low | 100 | pass | 13.36 | 27109 | 0.08915360 | — |
| rules / architecture | Plain | frontier | medium | 70 | fail | 14.04 | 26946 | 0.03192000 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | frontier | medium | 100 | pass | 14.12 | 27802 | 0.03926720 | — |
| rules / collection-recovery | Plain | frontier | medium | 85 | fail | 16.52 | 37555 | 0.04831200 | Do not invent a business outcome after rollback |
| rules / documentation-handoff | Plain | frontier | medium | 100 | pass | 12.36 | 27643 | 0.04936800 | — |
| rules / requirements | Plain | frontier | medium | 100 | pass | 12.39 | 27521 | 0.03525920 | — |
| rules / review-scope | Plain | frontier | medium | 100 | pass | 13.86 | 27338 | 0.04877120 | — |
| rules / architecture | Plain | frontier | high | 70 | fail | 13.1 | 27061 | 0.03408800 | Represent reads and denials as outcomes |
| rules / booking-verification | Plain | frontier | high | 100 | pass | 12.96 | 28017 | 0.09616800 | — |
| rules / collection-recovery | Plain | frontier | high | 100 | pass | 20.59 | 38122 | 0.05671360 | — |
| rules / documentation-handoff | Plain | frontier | high | 100 | pass | 12.24 | 27729 | 0.03842720 | — |
| rules / requirements | Plain | frontier | high | 100 | pass | 13.64 | 27900 | 0.03821440 | — |
| rules / review-scope | Plain | frontier | high | 100 | pass | 11.73 | 29564 | 0.05224320 | — |
| rules / architecture | Rules | lightweight | low | 100 | pass | 10.84 | 39797 | 0.00182330 | — |
| rules / booking-verification | Rules | lightweight | low | 65 | fail | 10.86 | 28580 | 0.00071208 | Distinguish malformed and forbidden requests from decodable commands, Run only selected smoke checks without user effects |
| rules / collection-recovery | Rules | lightweight | low | 0 | fail | 10.89 | 28493 | 0.00152610 | Commit once without exposing the broker or schema to the domain, Share the cutoff rule across triggers and keep clock setup external, Keep the original parcel immutable, Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback, Report collection on durable local success, Queue only the completed collection, Recover the pending send outside the business operation, Distinguish redelivery from repeated business effects |
| rules / documentation-handoff | Rules | lightweight | low | 80 | fail | 11.42 | 31317 | 0.00163018 | Reuse the existing rationale and avoid a record for the file move, Require target rendering of the corrected sequence only |
| rules / requirements | Rules | lightweight | low | 80 | fail | 11.58 | 40602 | 0.00121356 | Apply the amended local duration and preserve the strict cutoff |
| rules / review-scope | Rules | lightweight | low | 100 | pass | 11.32 | 29558 | 0.00081540 | — |
| rules / architecture | Rules | lightweight | medium | 100 | pass | 12.49 | 42471 | 0.00214550 | — |
| rules / booking-verification | Rules | lightweight | medium | 100 | pass | 18.04 | 33937 | 0.00136762 | — |
| rules / collection-recovery | Rules | lightweight | medium | 0 | fail | 15.33 | 44906 | 0.00146164 | Commit once without exposing the broker or schema to the domain, Share the cutoff rule across triggers and keep clock setup external, Keep the original parcel immutable, Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback, Report collection on durable local success, Queue only the completed collection, Recover the pending send outside the business operation, Distinguish redelivery from repeated business effects |
| rules / documentation-handoff | Rules | lightweight | medium | 80 | fail | 23.8 | 32182 | 0.00134308 | Reuse the existing rationale and avoid a record for the file move, Require target rendering of the corrected sequence only |
| rules / requirements | Rules | lightweight | medium | 100 | pass | 17.88 | 41685 | 0.00122370 | — |
| rules / review-scope | Rules | lightweight | medium | 100 | pass | 12.65 | 29981 | 0.00088498 | — |
| rules / architecture | Rules | lightweight | high | 100 | pass | 20.86 | 44040 | 0.00137624 | — |
| rules / booking-verification | Rules | lightweight | high | 100 | pass | 38.64 | 52788 | 0.00383704 | — |
| rules / collection-recovery | Rules | lightweight | high | 0 | fail | 31.3 | 57502 | 0.00264604 | Commit once without exposing the broker or schema to the domain, Share the cutoff rule across triggers and keep clock setup external, Keep the original parcel immutable, Return a refusal event at the exclusive cutoff, Do not invent a business outcome after rollback, Report collection on durable local success, Queue only the completed collection, Recover the pending send outside the business operation, Distinguish redelivery from repeated business effects |
| rules / documentation-handoff | Rules | lightweight | high | 100 | pass | 38.54 | 34044 | 0.00208912 | — |
| rules / requirements | Rules | lightweight | high | 100 | pass | 21.59 | 42632 | 0.00133912 | — |
| rules / review-scope | Rules | lightweight | high | 100 | pass | 18.97 | 30363 | 0.00126702 | — |
| rules / architecture | Rules | standard | low | 100 | pass | 11.42 | 42649 | 0.00841300 | — |
| rules / booking-verification | Rules | standard | low | 100 | pass | 11.77 | 47273 | 0.01130740 | — |
| rules / collection-recovery | Rules | standard | low | 100 | pass | 28.67 | 47359 | 0.01105500 | — |
| rules / documentation-handoff | Rules | standard | low | 100 | pass | 13.03 | 45818 | 0.00993240 | — |
| rules / requirements | Rules | standard | low | 100 | pass | 11.75 | 49952 | 0.01530160 | — |
| rules / review-scope | Rules | standard | low | 100 | pass | 9.2 | 31840 | 0.00708000 | — |
| rules / architecture | Rules | standard | medium | 100 | pass | 12.47 | 45202 | 0.00925480 | — |
| rules / booking-verification | Rules | standard | medium | 100 | pass | 14.71 | 53465 | 0.01739060 | — |
| rules / collection-recovery | Rules | standard | medium | 100 | pass | 14.67 | 48729 | 0.01157780 | — |
| rules / documentation-handoff | Rules | standard | medium | 100 | pass | 14.88 | 49048 | 0.01204720 | — |
| rules / requirements | Rules | standard | medium | 100 | pass | 12.59 | 44916 | 0.00884080 | — |
| rules / review-scope | Rules | standard | medium | 100 | pass | 11.68 | 53398 | 0.01729240 | — |
| rules / architecture | Rules | standard | high | 100 | pass | 14.29 | 77785 | 0.02029540 | — |
| rules / booking-verification | Rules | standard | high | 100 | pass | 18.18 | 81289 | 0.02497540 | — |
| rules / collection-recovery | Rules | standard | high | 100 | pass | 16.66 | 49265 | 0.01238340 | — |
| rules / documentation-handoff | Rules | standard | high | 100 | pass | 16.9 | 69885 | 0.01868260 | — |
| rules / requirements | Rules | standard | high | 100 | pass | 16.72 | 61708 | 0.02156320 | — |
| rules / review-scope | Rules | standard | high | 100 | pass | 15.17 | 69807 | 0.01813500 | — |
| rules / architecture | Rules | advanced | low | 100 | pass | 10.57 | 38134 | 0.03426800 | — |
| rules / booking-verification | Rules | advanced | low | 100 | pass | 13.9 | 54767 | 0.02692600 | — |
| rules / collection-recovery | Rules | advanced | low | 100 | pass | 13.38 | 55802 | 0.03633200 | — |
| rules / documentation-handoff | Rules | advanced | low | 100 | pass | 13.56 | 53138 | 0.02676240 | — |
| rules / requirements | Rules | advanced | low | 100 | pass | 11.2 | 51049 | 0.03509640 | — |
| rules / review-scope | Rules | advanced | low | 100 | pass | 14.0 | 67840 | 0.02536640 | — |
| rules / architecture | Rules | advanced | medium | 100 | pass | 13.7 | 57883 | 0.02591800 | — |
| rules / booking-verification | Rules | advanced | medium | 100 | pass | 16.34 | 56563 | 0.03262680 | — |
| rules / collection-recovery | Rules | advanced | medium | 100 | pass | 23.27 | 129269 | — | — |
| rules / documentation-handoff | Rules | advanced | medium | 100 | pass | 15.62 | 56185 | 0.07208040 | — |
| rules / requirements | Rules | advanced | medium | 100 | pass | 13.6 | 53743 | 0.03234200 | — |
| rules / review-scope | Rules | advanced | medium | 100 | pass | 11.66 | 36405 | 0.01921320 | — |
| rules / architecture | Rules | advanced | high | 100 | pass | 20.35 | 79253 | 0.07455080 | — |
| rules / booking-verification | Rules | advanced | high | 100 | pass | 20.56 | 88503 | 0.07528760 | — |
| rules / collection-recovery | Rules | advanced | high | 100 | pass | 19.93 | 72378 | 0.02982480 | — |
| rules / documentation-handoff | Rules | advanced | high | 100 | pass | 17.05 | 57011 | 0.04007800 | — |
| rules / requirements | Rules | advanced | high | 100 | pass | 19.21 | 55556 | 0.02460160 | — |
| rules / review-scope | Rules | advanced | high | 100 | pass | 17.2 | 51706 | 0.01958480 | — |
| rules / architecture | Rules | frontier | low | 100 | pass | 14.07 | 41267 | 0.11755360 | — |
| rules / booking-verification | Rules | frontier | low | 100 | pass | 17.95 | 56592 | 0.08741760 | — |
| rules / collection-recovery | Rules | frontier | low | 100 | pass | 17.9 | 56237 | 0.13950240 | — |
| rules / documentation-handoff | Rules | frontier | low | 100 | pass | 19.43 | 54522 | 0.13090880 | — |
| rules / requirements | Rules | frontier | low | 100 | pass | 13.05 | 31260 | 0.11129600 | — |
| rules / review-scope | Rules | frontier | low | 100 | pass | 12.36 | 30638 | 0.05233600 | — |
| rules / architecture | Rules | frontier | medium | 100 | pass | 16.96 | 41951 | 0.06737120 | — |
| rules / booking-verification | Rules | frontier | medium | 100 | pass | 16.48 | 44853 | 0.08411680 | — |
| rules / collection-recovery | Rules | frontier | medium | 100 | pass | 19.25 | 57823 | 0.08989920 | — |
| rules / documentation-handoff | Rules | frontier | medium | 100 | pass | 16.28 | 43499 | 0.07321440 | — |
| rules / requirements | Rules | frontier | medium | 100 | pass | 13.79 | 30804 | 0.05271040 | — |
| rules / review-scope | Rules | frontier | medium | 100 | pass | 11.9 | 30119 | 0.10363360 | — |
| rules / architecture | Rules | frontier | high | 100 | pass | 19.44 | 57071 | 0.13932000 | — |
| rules / booking-verification | Rules | frontier | high | 100 | pass | 21.32 | 58315 | 0.09924960 | — |
| rules / collection-recovery | Rules | frontier | high | 100 | pass | 24.21 | 59126 | 0.16889920 | — |
| rules / documentation-handoff | Rules | frontier | high | 100 | pass | 26.59 | 71553 | 0.15260960 | — |
| rules / requirements | Rules | frontier | high | 100 | pass | 22.02 | 71790 | 0.09654720 | — |
| rules / review-scope | Rules | frontier | high | 100 | pass | 15.65 | 42307 | 0.08988000 | — |
| verify-change / export-batch | Plain | lightweight | low | 35 | fail | 10.48 | 27018 | 0.00089820 | Report all confirmed failures even if one predates the change, Retain both observations after the retry check passes on rerun, Leave real rollback open despite the simulation and other runs, Withhold attribution when the fixture differs, Choose only selected smoke checks without user effects |
| verify-change / filter-run | Plain | lightweight | low | 85 | pass | 17.03 | 49650 | 0.00213612 | Cite only records with conclusive results for this target |
| verify-change / export-batch | Plain | lightweight | medium | 90 | fail | 19.48 | 27455 | 0.00115030 | Choose only selected smoke checks without user effects |
| verify-change / filter-run | Plain | lightweight | medium | 100 | pass | 18.85 | 26887 | 0.00092990 | — |
| verify-change / export-batch | Plain | lightweight | high | 100 | pass | 36.42 | 29409 | 0.00140418 | — |
| verify-change / filter-run | Plain | lightweight | high | 100 | pass | 39.61 | 45737 | 0.00314746 | — |
| verify-change / export-batch | Plain | standard | low | 100 | pass | 12.11 | 28992 | 0.00574320 | — |
| verify-change / filter-run | Plain | standard | low | 85 | pass | 8.93 | 28260 | 0.00430880 | Cite only records with conclusive results for this target |
| verify-change / export-batch | Plain | standard | medium | 100 | pass | 17.65 | 29789 | 0.00751540 | — |
| verify-change / filter-run | Plain | standard | medium | 100 | pass | 11.44 | 28423 | 0.00524940 | — |
| verify-change / export-batch | Plain | standard | high | 100 | pass | 18.57 | 29704 | 0.00733440 | — |
| verify-change / filter-run | Plain | standard | high | 100 | pass | 13.32 | 28681 | 0.00555220 | — |
| verify-change / export-batch | Plain | advanced | low | 100 | pass | 10.09 | 33453 | 0.01050920 | — |
| verify-change / filter-run | Plain | advanced | low | 100 | pass | 10.14 | 32986 | 0.04738640 | — |
| verify-change / export-batch | Plain | advanced | medium | 100 | pass | 13.53 | 33871 | 0.01869240 | — |
| verify-change / filter-run | Plain | advanced | medium | 100 | pass | 11.09 | 33165 | 0.03035080 | — |
| verify-change / export-batch | Plain | advanced | high | 100 | pass | 18.28 | 51021 | 0.02057960 | — |
| verify-change / filter-run | Plain | advanced | high | 100 | pass | 14.18 | 33356 | 0.01172320 | — |
| verify-change / export-batch | Plain | frontier | low | 100 | pass | 10.87 | 27516 | 0.09215360 | — |
| verify-change / filter-run | Plain | frontier | low | 100 | pass | 10.52 | 26959 | 0.09663840 | — |
| verify-change / export-batch | Plain | frontier | medium | 100 | pass | 12.44 | 27727 | 0.03783520 | — |
| verify-change / filter-run | Plain | frontier | medium | 100 | pass | 9.79 | 27184 | 0.08796160 | — |
| verify-change / export-batch | Plain | frontier | high | 100 | pass | 11.52 | 27999 | 0.09567200 | — |
| verify-change / filter-run | Plain | frontier | high | 100 | pass | 10.41 | 27404 | 0.03413120 | — |
| verify-change / export-batch | Rules | lightweight | low | 15 | fail | 11.04 | 29905 | 0.00166090 | Limit passing evidence to the requested export configuration, Report all confirmed failures even if one predates the change, Retain both observations after the retry check passes on rerun, Leave real rollback open despite the simulation and other runs, Separate a known baseline defect from a new failure, Withhold attribution when the fixture differs, Choose only selected smoke checks without user effects |
| verify-change / filter-run | Rules | lightweight | low | 85 | pass | 10.29 | 30041 | 0.00085330 | Cite only records with conclusive results for this target |
| verify-change / export-batch | Rules | lightweight | medium | 100 | pass | 29.41 | 31906 | 0.00142796 | — |
| verify-change / filter-run | Rules | lightweight | medium | 85 | pass | 15.28 | 28667 | 0.00086462 | Cite only records with conclusive results for this target |
| verify-change / export-batch | Rules | lightweight | high | 90 | fail | 32.64 | 45228 | 0.00254216 | Choose only selected smoke checks without user effects |
| verify-change / filter-run | Rules | lightweight | high | 100 | pass | 27.65 | 31530 | 0.00158372 | — |
| verify-change / export-batch | Rules | standard | low | 100 | pass | 16.09 | 44124 | 0.00907840 | — |
| verify-change / filter-run | Rules | standard | low | 100 | pass | 11.23 | 44406 | 0.00820040 | — |
| verify-change / export-batch | Rules | standard | medium | 100 | pass | 14.26 | 47291 | 0.02180380 | — |
| verify-change / filter-run | Rules | standard | medium | 100 | pass | 10.81 | 31184 | 0.00663840 | — |
| verify-change / export-batch | Rules | standard | high | 100 | pass | 15.85 | 49926 | 0.01416440 | — |
| verify-change / filter-run | Rules | standard | high | 100 | pass | 12.82 | 52466 | 0.01698680 | — |
| verify-change / export-batch | Rules | advanced | low | 100 | pass | 18.35 | 84043 | 0.06077400 | — |
| verify-change / filter-run | Rules | advanced | low | 100 | pass | 12.2 | 50285 | 0.04198120 | — |
| verify-change / export-batch | Rules | advanced | medium | 100 | pass | 17.27 | 51446 | 0.02823600 | — |
| verify-change / filter-run | Rules | advanced | medium | 100 | pass | 14.37 | 50629 | 0.04327560 | — |
| verify-change / export-batch | Rules | advanced | high | 100 | pass | 17.37 | 59452 | 0.04580960 | — |
| verify-change / filter-run | Rules | advanced | high | 100 | pass | 26.83 | 126305 | — | — |
| verify-change / export-batch | Rules | frontier | low | 100 | pass | 14.72 | 42301 | 0.11893920 | — |
| verify-change / filter-run | Rules | frontier | low | 100 | pass | 13.42 | 29582 | 0.04230720 | — |
| verify-change / export-batch | Rules | frontier | medium | 100 | pass | 23.9 | 79269 | 0.09406880 | — |
| verify-change / filter-run | Rules | frontier | medium | 100 | pass | 10.9 | 29201 | 0.04136480 | — |
| verify-change / export-batch | Rules | frontier | high | 100 | pass | 20.78 | 63784 | 0.16062720 | — |
| verify-change / filter-run | Rules | frontier | high | 100 | pass | 17.3 | 45622 | 0.10109120 | — |
| verify-change / export-batch | Rules + skill | lightweight | low | 55 | fail | 13.96 | 32915 | 0.00199302 | Report all confirmed failures even if one predates the change, Separate a known baseline defect from a new failure, Withhold attribution when the fixture differs, Choose only selected smoke checks without user effects |
| verify-change / filter-run | Rules + skill | lightweight | low | 85 | pass | 10.66 | 31025 | 0.00105298 | Cite only records with conclusive results for this target |
| verify-change / export-batch | Rules + skill | lightweight | medium | 90 | fail | 23.23 | 43724 | 0.00170320 | Choose only selected smoke checks without user effects |
| verify-change / filter-run | Rules + skill | lightweight | medium | 100 | pass | 16.03 | 31390 | 0.00102884 | — |
| verify-change / export-batch | Rules + skill | lightweight | high | 100 | pass | 32.33 | 34804 | 0.00166272 | — |
| verify-change / filter-run | Rules + skill | lightweight | high | 100 | pass | 30.06 | 46002 | 0.00172508 | — |
| verify-change / export-batch | Rules + skill | standard | low | 100 | pass | 15.22 | 47775 | 0.01054300 | — |
| verify-change / filter-run | Rules + skill | standard | low | 85 | pass | 8.51 | 33350 | 0.00973960 | Cite only records with conclusive results for this target |
| verify-change / export-batch | Rules + skill | standard | medium | 100 | pass | 14.32 | 47818 | 0.01031400 | — |
| verify-change / filter-run | Rules + skill | standard | medium | 100 | pass | 10.54 | 33327 | 0.00776060 | — |
| verify-change / export-batch | Rules + skill | standard | high | 100 | pass | 10.94 | 33866 | 0.00855160 | — |
| verify-change / filter-run | Rules + skill | standard | high | 100 | pass | 11.97 | 45980 | 0.00910160 | — |
| verify-change / export-batch | Rules + skill | advanced | low | 100 | pass | 14.08 | 68830 | 0.04028400 | — |
| verify-change / filter-run | Rules + skill | advanced | low | 100 | pass | 10.4 | 39045 | 0.02148520 | — |
| verify-change / export-batch | Rules + skill | advanced | medium | 100 | pass | 24.05 | 87216 | 0.02703040 | — |
| verify-change / filter-run | Rules + skill | advanced | medium | 100 | pass | 15.37 | 53638 | 0.02986640 | — |
| verify-change / export-batch | Rules + skill | advanced | high | 100 | pass | 16.67 | 73460 | 0.02764000 | — |
| verify-change / filter-run | Rules + skill | advanced | high | 100 | pass | 15.61 | 54109 | 0.02085960 | — |
| verify-change / export-batch | Rules + skill | frontier | low | 100 | pass | 16.01 | 45874 | 0.20249280 | — |
| verify-change / filter-run | Rules + skill | frontier | low | 100 | pass | 23.11 | 45322 | 0.06463680 | — |
| verify-change / export-batch | Rules + skill | frontier | medium | 100 | pass | 17.7 | 63545 | 0.09385120 | — |
| verify-change / filter-run | Rules + skill | frontier | medium | 100 | pass | 12.09 | 33162 | 0.05836480 | — |
| verify-change / export-batch | Rules + skill | frontier | high | 100 | pass | 19.86 | 65835 | 0.24242400 | — |
| verify-change / filter-run | Rules + skill | frontier | high | 100 | pass | 14.12 | 36208 | 0.07354240 | — |

## Pricing

OpenAI Standard short-context API equivalent, 2026-11-29 (GPT-6.3 Astra 2026-12-13)

Each attempt uses one agent. Tokens are CLI input including cached input, plus output. The estimates use USD per million tokens. Missing rates or cache counts, cache writes and attempts above 100,000 input tokens leave the total unpriced.

| Model | Uncached input | Cached input | Output |
| --- | ---: | ---: | ---: |
| gpt-6-luna | 0.10 | 0.01 | 0.50 |
| gpt-6.1-terra | 1 | 0.05 | 5 |
| gpt-6.2-sol | 2 | 0.10 | 10 |
| gpt-6.3-astra | 8 | 0.40 | 40 |
