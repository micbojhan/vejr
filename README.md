# Vejr

Et SvelteKit-dashboard med observationer fra DMI og prognoser fra MET Norway, DWD og DMI.

## Start lokalt

Kræver Node.js 22.13 eller nyere med det indbyggede `node:sqlite`. SQLite-modulet kan give en experimental-advarsel afhængigt af Node-versionen.

```sh
npm install
npm run dev
```

Åbn adressen, som vises i terminalen. Serveren stiller DMI-observationer og MET Norways prognoser til rådighed via `/api/weather` og `/api/long-forecast`. Under udvikling læses de gemte JSON-svar fra databasen, så sidevisninger og tests mod udviklingsserveren ikke selv henter nye svar hos leverandørerne. Mangler et svar i databasen, vises en fejl i stedet for at hente det live; data kan være forældede. Den automatiske indsamler henter fortsat data separat som beskrevet nedenfor.

Stationsobservationer læses altid fra råarkivet ved side- og API-forespørgsler, også i produktion; kun indsamleren henter live observationer. Delvist manglende arkivdata rapporteres i `observationError`, mens tilgængelige målinger og MET-prognosen bevares. MET-svar caches mindst 30 minutter og længere, hvis leverandørens `Expires`-header kræver det; efter udløb bruges `If-Modified-Since` ved genvalidering. MET-cachen er i hukommelsen, deles ikke mellem serverprocesser og nulstilles ved genstart.

## Produktion

```sh
npm run build
npm start
```

### Docker på MeLE

Kopiér projektet til serveren, og kør i projektmappen:

```sh
docker compose up -d --build
docker compose logs -f weather
```

Som standard lytter appen kun på serverens `127.0.0.1:3000`. Sæt `VEJR_BIND_ADDRESS` og eventuelt `VEJR_PORT`, hvis den skal nås fra netværket; beskyt adgangen med firewall eller reverse proxy. Ved en offentlig reverse proxy sættes `ORIGIN` til den præcise eksterne adresse. `WEATHER_COLLECTION_ENABLED=0` slår indsamling fra; oprydningen fortsætter. Kør kun én instans, så indsamlingen ikke duplikeres.

Docker-volumenet `weather-data` indeholder historik, kortbilleder og persistente cachemapper i `/data` og overlever genoprettelse af containeren og `docker compose down`. Kommandoen `docker compose down -v` sletter derimod volumenet. Tag en SQLite-sikker backup, eller en konsistent backup mens serveren er stoppet. Eksisterende lokale data importeres ikke automatisk; ved flytning skal databaserne og cachemapperne kopieres, og filerne skal ejes af UID/GID 1000. Containeren kører uden root.

Løsningen bruger SvelteKits Node-adapter og kræver en vært, der kan køre Node.js. DMI's radar-, satellit-, lufttryks- og dagskort vises fra det lokale billedarkiv. Dagskortene bruger datoen i dansk tid og er ikke nødvendigvis tilgængelige endnu. Yr-meteogrammet hentes direkte fra Yr.

Navigationen vælger Aarhus, Silkeborg, Langå, Laurbjerg, Hadsten, Sparkær eller Hurghada i Egypten. Siden bruger `?city=aarhus`, `silkeborg`, `langaa`, `laurbjerg`, `hadsten`, `sparkaer` eller `hurghada`; uden parameter vælges Aarhus. De samme bynøgler bruges af `/api/weather`, `/api/historical-forecast`, `/api/long-forecast`, `/api/icon-forecast`, `/api/met-model`, `/api/dmi-forecast`, `/api/dmi-site`, `/api/yr-site`, `/api/european-forecasts` og `/api/dmi-climate`; ukendte eller gentagne byparametre afvises, og tjenester uden geografisk dækning afvises særskilt. Stederne er defineret i `src/lib/cities.js` med koordinater, Yr-id, tidszone og geografisk dækning. Hurghada bruger lokal tid og globale prognoser; danske DMI-observationer og regionale kort vises ikke som lokale målinger. De tidligere feriesider er fjernet. Den daglige temperaturvisning sammenfatter MET Norways tilgængelige prognosetidspunkter, ikke observerede døgnminimum og -maksimum.

DMI-målinger vises for den valgte station; tidspunktet vises for hver måling, og manglende parametre vises ikke som nul. Navigationslisten indeholder Ødum (06072), Galten (06039), Isenvad (06068), Grønbæk (05135), Hald Vest (06049), Foulum (06069) og Flyvestation Karup (06060). Stationerne kan vælges med `?station=<id>`. Da der ikke er særskilte byprognoser for stationerne, bruges prognoser og kommuneværdier for en nærliggende by: henholdsvis Hadsten, Aarhus, Silkeborg, Silkeborg, Langå, Sparkær og Sparkær. Den anvendte by vises på siden; dens prognose er ikke en punktprognose for stationen. Ved almindeligt byvalg vises en nærliggende station. Stationerne måler ikke nødvendigvis alle parametre; Grønbæk er bl.a. en nedbørstation.

De 21 døgnperioder er MET Norways [Subseasonal-prognose](https://docs.api.met.no/doc/subseasonal/datamodel); perioderne følger API'ets UTC-tider, og nedbørsrisikoen angiver sandsynligheden for mere end 0,5 mm. Data fra de to tjenester må ikke forveksles med lokale målinger eller en sikker langtidsprognose. Appen henter ikke vejrdata fra TV 2 eller AccuWeather.

Den samlede oversigt “Time for time – [by]” viser DMI's afsluttede kommuneværdier fra tidligere i dag og prognoser for resten af i dag og hele i morgen i dansk tid. For afsluttede timer vises også gemte prognoser for temperatur, nedbør og vind: for hver kilde vælges den seneste gemte prognose for timen, som var arkiveret før timens start. Kendte hente- og udgivelsestidspunkter skal også ligge før timen. Tynde linjer viser de enkelte kilder for temperatur og vind, og detaljer viser afvigelsen som prognose minus kommuneværdi. Historikken kan mangle, især før indsamlingen begyndte; der genskabes ikke prognoser ud fra senere data.

Temperatur, nedbør og vind i både den gemte og den aktuelle prognose bruger tilgængelige kilder og samme gennemsnits- og deduplikeringsregler som sammenligningen nedenfor. Har kun én kilde en værdi, vises den med kildens navn i stedet for som et gennemsnit. Vindstød og nedbørsrisiko kommer alene fra MET Norways aktuelle punktprognose. Nedbør gælder den efterfølgende time, og manglende værdier er ikke nul. Kommuneværdier er arealværdier, ikke lokale punktmålinger; de vises separat fra prognoserne og kan revideres. Afvigelser mellem punktprognose og kommuneværdi er derfor ikke en entydig fejlmåling.

Det europæiske radarkort bruger [RainViewers Weather Maps API](https://www.rainviewer.com/api/weather-maps-api.html), som sammenstiller radarobservationer fra flere lande, herunder kilder fra DMI, Meteorologisk institutt og DWD i Tyskland. Dækningen varierer og vises med et separat dækningslag. Den historiske animation viser højst hvert andet tilgængelige tidspunkt; den er ikke en automatisk fremskrivning eller et ekstra grundlag for regnadvarslen. RainViewers API er til [personlig og uddannelsesmæssig brug](https://www.rainviewer.com/api.html); baggrundskortet er fra [OpenStreetMap](https://www.openstreetmap.org/copyright). Browseren henter kortfliser direkte fra de to tjenester. Tidslinjen caches i fem minutter pr. serverproces.

DMI's arkiverede radarbilleder afspilles efter hinanden og vises separat fra MET Norways nordiske tre-timers radaranimation. DMI-animationen mærker observationer og fremskrivninger hver for sig; en fremskrivning er ikke en faktisk observation. MET-animationen hentes via serveren og caches mindst fem minutter og til `Expires` med betinget genvalidering efter `Last-Modified`. Kilderne har forskellig dækning og kan bygge på overlappende radarer; de er ikke uafhængige prognoser.

Regnadvarslen vises kun for Aarhus og er en vejledende farveanalyse af DMI's kortfremskrivning i et kvadrat ca. 10 km fra Aarhus' centrum i hver retning. Den undersøger de tilgængelige femminutters trin op til 90 minutter frem og viser, hvis kortserien kun delvist kunne hentes. Farverne er ikke numeriske målinger og kan ændres eller overse nedbør; advarslen er ikke et officielt varsel. Siden kontrollerer kun, mens den er synlig, og browserbeskeder kræver brugerens tilladelse. Resultater caches op til fem minutter pr. serverproces; ved ufuldstændige resultater ét minut. WMS-lagenes metadata deles med kortindsamlingen og caches persistent i mindst 15 minutter, også ved fejl. Selve radarbillederne følger fortsat femminuttersopdateringen. Bliver de cachede metadata for gamle til en pålidelig advarsel, vises en fejl i stedet for at bruge dem.

MET Norways [brugsvilkår](https://api.met.no/doc/TermsOfService) kræver, at en ansvarlig person læser og accepterer vilkårene. Ved drift med flere processer eller efter genstart kræves en delt, persistent cache for at overholde leverandørens opdateringsintervaller.

Grafen sammenligner Yr's og DMI's direkte byprognoser og MET Norways punktprognose med modeller fra DWD, MET Norway, DMI, KNMI og Met Office via [Open-Meteo](https://open-meteo.com/) for de næste 24 timer. MET Norway er Norges meteorologiske institut; Yr er instituttets vejrtjeneste sammen med NRK. MET Nordic er en beslægtet model og ikke nødvendigvis den samme prognose som Yr. MET Nordic kan indgå, selv når MET-punktprognosen mangler, men leverer ikke nedbørsrisiko eller vindstød til timevisningen. DMI HARMONIE kan vises, selv når DMI's byprognose mangler. DWD er Tysklands meteorologiske tjeneste, og ICON er dens vejrmodel. De eksisterende DWD-, MET Nordic- og DMI-modeller fra Open-Meteo caches i 30 minutter pr. koordinat og serverproces. Open-Meteos gratis API er til [ikke-kommerciel brug](https://open-meteo.com/en/terms); kommerciel anvendelse kræver en passende aftale. Modellerne er ikke nødvendigvis statistisk uafhængige, og “føles som” kan beregnes forskelligt.

Gennemsnittet er det simple gennemsnit af mindst to tilgængelige prognoseværdier for samme tidspunkt og variabel. Præcist identiske værdier tælles kun én gang inden for familierne Yr/MET Norway/MET Nordic og DMI/DMI HARMONIE. En anden værdi indgår; mangler den direkte værdi, bruges de øvrige kilder. Tilfældige sammenfald mellem forskellige kildefamilier bevares. Det fjerner ikke modellernes mulige afhængighed af fælles data. Open-Meteos timenedbør gælder den foregående time; undersøgelser af DMI's timetal tyder på det samme, men det er ikke officielt dokumenteret. Begge forskydes én time, hvor nabopunkter ligger præcis en time fra hinanden, for at kunne sammenlignes med MET Norways prognose for den efterfølgende time. Yr's timenedbør sammenlignes fra intervallets start. Enheder og tidssemantik for Yr's og DMI's hjemmeside-data bygger på undersøgelser af brugen, ikke officiel dokumentation af disse endpoints. Manglende værdier bliver ikke til nul; Yr bidrager kun med temperatur, vind og nedbør, og DMI's direkte byprognose bidrager ikke til tryk, skydække eller “føles som”, da felterne ikke er tilstrækkeligt verificeret. DMI's stationsobservationer blandes ikke med punktprognoserne. TV 2 og AccuWeather indgår ikke i gennemsnittet: TV 2 angiver MET Norway som kilde, men der er ikke verificeret en selvstændig TV 2-datakilde med passende adgang.

## API'er og eksterne ressourcer i brug

Oversigten gælder den aktuelle SvelteKit-løsning, ikke de ældre PHP-filer. Stier under `/api/` er vores egne backend-endpoints; eksterne URL'er hentes som angivet enten af serveren eller direkte af browseren. `{id}` er byens GeoNames-id, mens `{lat}` og `{lon}` er dens koordinater. URL'er med pladsholdere er mønstre, ikke komplette forespørgsler.

### Appens backend-endpoints

De første ni endpoints accepterer valgfrit `?city={by}` med en af bynøglerne ovenfor og bruger Aarhus som standard.

| Endpoint | Formål og ekstern kilde |
| --- | --- |
| `/api/weather` | Observationer fra den valgte DMI-station (`station`, standard `06072`) og en punktprognose fra MET Norway for den valgte by (`city`). Svaret indeholder `stationId`. |
| `/api/historical-forecast` | Gemte prognoser før dagens afsluttede timer, læst fra den lokale historik uden eksterne kald. |
| `/api/long-forecast` | Op til 21 døgnperioder fra MET Norways Subseasonal-prognose. |
| `/api/icon-forecast` | DWD ICON-prognose via Open-Meteo. |
| `/api/met-model` | MET Nordic-modelprognose via Open-Meteo. |
| `/api/dmi-forecast` | DMI HARMONIE-modelprognose via Open-Meteo. |
| `/api/european-forecasts` | KNMI HARMONIE og Met Office via Open-Meteo; resultaterne håndteres hver for sig. |
| `/api/dmi-site` | DMI's byprognose, stedoplysninger, varsler og for Aarhus vandstand ved havnen. |
| `/api/yr-site` | Yr's byprognose, stedoplysninger, varsler og kalenderdata. |
| `/api/dmi-climate` | DMI's timevise kommuneværdier for temperatur, nedbør og vind. |
| `/api/rain-alert` | Serverens vejledende farveanalyse af DMI's radarfremskrivning nær Aarhus. |
| `/api/radar-timeline` | RainViewers tidspunkter og flisestier til radaranimationen. |
| `/api/nordic-radar` | MET Norways nordiske radaranimation som GIF. |
| `/api/dmi-radar-frames` | Lokalt arkiverede DMI-radarbilleder og deres tidspunkter. |
| `/api/dmi-map-images/{type}/{nøgle}` | Lokalt arkiverede satellit-, lufttryks- og klimakort. |

`/api/weather` returnerer HTTP 200 også ved fejl i en eller begge datakilder. Svaret indeholder altid `stationId`, `observations` (objekt), `updatedAt` (tidspunkt eller `null`), `forecast`, `forecastExtended` og `dailyForecast` (arrays) samt `forecastUpdatedAt` (tidspunkt eller `null`). `observationError` og `forecastError` er separate fejltekster, som kun findes ved fejl. Ved delvis observationsfejl bevares tilgængelige parametre, og `observationErrors` indeholder fejl pr. manglende parameter. Ved total observationsfejl er `observations` tomt; ved prognosefejl er alle tre prognosearrays tomme. Ugyldig by eller station giver HTTP 400.

### Eksterne API'er, serveren henter

- **DMI observationer:** `https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId={station}&parameterId={parameter}&limit=100&sortorder=observed,DESC&datetime={fra}/{til}`. Serveren søger i de seneste 24 timer efter hver af `temp_dry`, `precip_past1h`, `humidity`, `pressure_at_sea`, `wind_speed`, `wind_dir`, `temp_dew` og `wind_gust_always_past1h` for de syv stationer.
- **DMI klimadata:** `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId={kommune-id}&parameterId={parameter}&timeResolution={opløsning}&datetime={fra}/{til}`. De anvendte time- og døgnparametre samt kommunetilknytninger er beskrevet under DMI-klimadata nedenfor.
- **DMI byvejr:** `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id={id}` giver byprognosen; `https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/{id}` giver stedoplysninger og regionaludsigt; `https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/{id}` giver stedets varsler.
- **DMI vejrkort:** Kortets stedlister bruger `https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/{zoom}/{syd}/{nord}/{vest}/{øst}` og de tilhørende stedprognoser byvejr-endpointet ovenfor. `https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities` beskriver WMS-kortlagene som XML; det er ikke selve kortbilledet.
- **DMI vandstand:** `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs` henter observationer, og samme URL med `datatype=fcst` henter prognosen for Aarhus Havn.
- **DMI radarfremskrivning:** `https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities` oplyser tilgængelige tidspunkter. Samme WMS-endpoint bruges med `REQUEST=GetMap`, `LAYERS=nowcast_radar`, `TIME`, `REFERENCE_TIME` og et beregnet `BBOX` til billederne, som serveren farveanalyserer. Dette er ikke et officielt varsel.
- **DMI kortbilleder:** Indsamleren henter radarbilleder fra WMS med `REQUEST=GetMap` og `LAYERS=prectype` for observationer eller `LAYERS=nowcast_radar` og `REFERENCE_TIME` for fremskrivninger, satellit fra `https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/polarsat`, lufttryk fra `https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/Lufttryk` og døgnkort efter mønstret under klimadata nedenfor.
- **MET Norway punktprognose:** `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat={lat}&lon={lon}` leverer prognoser for den valgte by.
- **MET Norway langtidsprognose:** `https://api.met.no/weatherapi/subseasonal/1.0/complete?lat={lat}&lon={lon}` leverer døgnperioder til 21-dages visningen.
- **MET Norway radar:** `https://api.met.no/weatherapi/radar/2.0/5level_reflectivity.gif?area=nordic` leverer den nordiske radaranimation.
- **Yr:** `https://www.yr.no/api/v0/locations/2-{id}/forecast`, `https://www.yr.no/api/v0/locations/2-{id}?language=nb`, `https://www.yr.no/api/v0/locations/2-{id}/warnings?language=nb` og `https://www.yr.no/api/v0/locations/2-{id}/celestialeventsmultipledays` leverer henholdsvis prognose, sted, varsler og kalenderdata. De observerede hjemmeside-endpoints og deres begrænsninger er beskrevet nedenfor.
- **Flere DMI- og Yr-data:** Indsamleren henter også de øvrige DMI- og Yr-JSON-endpoints, der er oplistet under deres registrerede hjemmeside-endpoints nedenfor. NRK-telemetri og billeder hentes ikke som vejrdata.
- **Open-Meteo:** `https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&models={model}&hourly={timeparametre}&daily={døgnparametre}` leverer modelprognoser. Appen bruger `dwd_icon_seamless`, `metno_nordic`, `dmi_harmonie_arome_europe`, `knmi_harmonie_arome_europe` og `ukmo_global_deterministic_10km`. Der anmodes om op til 16 dage i UTC/Unix-tid; den faktiske rækkevidde og tilgængelige variable afhænger af modellen.
- **RainViewer tidslinje:** `https://api.rainviewer.com/public/weather-maps.json` leverer tidspunkter og stier til de historiske radarfliser. Selve fliserne hentes af browseren som beskrevet nedenfor.

### Ressourcer, browseren henter direkte

- **RainViewer:** `https://tilecache.rainviewer.com/v2/radar/{frame}/512/{z}/{x}/{y}/2/1_0.png` er radarfliserne; `https://tilecache.rainviewer.com/v2/coverage/0/512/{z}/{x}/{y}/0/0_0.png` viser dækningen.
- **OpenStreetMap:** `https://tile.openstreetmap.org/{z}/{x}/{y}.png` leverer radarkortets baggrundsfliser.
- **Yr meteogram:** `https://www.yr.no/nb/innhold/2-{id}/meteogram.svg` viser meteogrammet for den valgte by.

Ved normal drift går disse direkte billed- og flisekald ikke gennem vores backend eller dens cache. Under udvikling vises de ikke; de lokalt arkiverede DMI-billeder er derimod også tilgængelige under udvikling. Almindelige links til andre vejrsider er ikke automatiske API-kald. Cacheintervaller og leverandørernes vilkår er beskrevet i de relevante afsnit nedenfor.

## Historik og DMI-klimadata

Serveren indsamler automatisk data for de seks danske byer og Hurghada, også når siden ikke er åben. Prognoserne kommer fra Yr, MET Norway, DMI, DWD ICON, MET Nordic, DMI HARMONIE, KNMI og Met Office, afhængigt af geografisk dækning; DMI's kommuneværdier og observationer for de syv stationer indsamles separat. Hver station indsamles én gang pr. runde, selv om den er relevant for flere byer. Der forespørges på otte parametre pr. station, og alle tilgængelige sider for de seneste 24 timer indsamles sekventielt med tilfældige pauser på normalt 1–3 sekunder. Delvise målinger gemmes selv ved fejl. Der indsamles også langtidsprognoser, varsler og øvrige DMI- og Yr-JSON-data som beskrevet nedenfor. Indsamlingen starter ved serverstart; efterfølgende runder starter tidligst 15 minutter efter forrige rundes start med op til to minutters tilfældigt tillæg. Rækkefølgen af byer og kilder blandes, og forespørgslerne spredes med tilfældige pauser. En delt persistent jobcache begrænser gentagne forsøg på samme job til mindst 15 minutter efter det foregående forsøg, også ved fejl. Leverandørernes individuelle cachefrister gælder fortsat og kan være længere. En langsom runde eller en fejl kan give længere huller; der indsamles ikke, mens serveren er stoppet.

De komplette JSON-svar, som faktisk modtages fra tjenesterne, gemmes i tabellen `raw_weather_snapshots` i samme SQLite-database, med kilde, ressource, by hvor relevant og faktisk hentetidspunkt. Både time- og døgnfelter og hele den modtagne prognose bevares, også uden for grafens tidsrum. Der er fortsat kun data for de parametre, tidsrum, steder og endpoints, som appen faktisk forespørger på; manglende data eller ikke-understøttede modelvariable kan ikke genskabes. En selvstændig timer gemmer desuden senest kendte svar hvert 15. minut, også mens en indsamling er i gang. Det oprindelige hentetidspunkt bevares, så et cachet svar ikke ser ud som en ny leverandørmåling. Cachede svar fra mere end 30 dage siden kopieres ikke. Der kan opstå huller ved stop, fejl eller langsom indsamling. Billeder og kortfliser gemmes ikke her.

DMI's radar-, satellit-, lufttryks- og døgnkortbilleder gemmes separat i `.env.dmi-radar-frames` og `.env.dmi-map-images` i højst ét døgn plus tiden til næste oprydning. Radar-, satellit- og lufttryksbilleder kan afspilles enkeltvis i browseren; døgnkortene vises som dagsbilleder. Radarindsamleren henter alle aktuelle tidspunkter, som DMI oplyser for observationer og fremskrivning, også uden for 90-minuttersvinduet. Billederne hentes ét ad gangen med tilfældige pauser på 5–15 sekunder, og allerede gemte billeder fra samme tidspunkt og prognosekørsel genbruges. Radaren indsamles sideløbende med de øvrige job, så en lang billedserie ikke blokerer dem; en hel runde venter dog på begge dele. En indsamling forsøges tidligst 15 minutter efter den forrige, også ved fejl; første indsamling kan tage lang tid. Ved HTTP 429 eller 503 stoppes billedhentningen, og et eventuelt `Retry-After` overholdes. Fremskrivninger med et mere end 30 minutter gammelt udgivelsestidspunkt vises ikke, og manglende billeder kan give huller. Satellit og lufttryk hentes højst én gang pr. runde; døgnkort genforsøges tidligst efter seks timer, hvis de ikke er tilgængelige. RainViewer- og OpenStreetMap-fliser arkiveres ikke.

Rå snapshots, herunder vejrkortets JSON og metadata, slettes 30 dage efter arkivering. Da et komplet svar kan indeholde tidligere observationer, kan observationernes egne datoer være ældre end arkivdatoen. En rå kopi ændres ikke efterfølgende; den eksisterende bearbejdede historik nedenfor fjerner derimod gamle observations- og prognosepunkter. Beregn pladsforbruget og overvåg diskpladsen: komplette svar for flere dage og byer fylder væsentligt mere end de bearbejdede snapshots.

Vejrkortets vedhæftede forespørgsler omfatter områdeafgrænsningerne `7/52.9/59.0/3.9/16.6`, `9/55.5/57.0/8.5/11.5` og `9/55.5/57.1/8.2/11.2`, WMS-metadata og 147 forskellige sted-id'er; gentagne URL'er og id'er tælles kun én gang. Tre stedprognoser dækkes allerede af byindsamlingen. De øvrige 144 steder indsamles med højst 20 pr. runde og tilfældige pauser; rækkefølgen huskes ved genstart, så en fuld gennemgang kræver mindst otte runder. Yderligere id'er opdages ikke automatisk.

De komplette svar gemmes med kilde og faktisk hentetidspunkt, ikke som fortolkede punktmålinger. De særskilte kortsvar har kilden `dmi-map`; stedprognoser har ressourcen `forecast-{id}`, og WMS-svaret gemmes som XML i JSON-feltet `xml`. Kortsvar indgår også i 15-minutters snapshots; hentetidspunktet viser, om et snapshot genbruger et tidligere svar. 30 dage med komplette snapshots for alle kilder kan fylde adskillige snese GB, afhængigt af svarstørrelse og indsamling. Indeks og øvrige data kommer oveni. SQLite kan genbruge plads fra slettede data, men databasefilen bliver ikke nødvendigvis mindre ved oprydning.

Historikken gemmes i SQLite-filen `.env.forecast-history/history.sqlite`. Der gemmes normalt første tilgængelige snapshot pr. kilde, by og UTC-time, også når et cachet svar genbruges. Arkiveringstidspunkt samt tilgængeligt oprindeligt hentetidspunkt eller udgivelsestidspunkt bevares, så et gammelt cachesvar ikke forveksles med en ny prognose. Snapshots ældre end 30 dage og ældre prognose- og observationspunkter i øvrige snapshots fjernes automatisk under indsamlingen. Oprydningen kan ligge op til en indsamlingsrunde efter udløbet og kører ikke, mens serveren er stoppet. Eksisterende JSON-historik importeres til databasen; gamle JSON-filer fjernes ved udløb eller, hvis de indeholder udløbne punkter, efter at deres øvrige indhold er sikret i databasen.

Databasen og cachemapperne skal ligge på vedvarende lager. Ved flere processer skal de dele et filsystem med fungerende SQLite-låsning samt atomisk `mkdir` og `rename`; ellers må der kun køre én instans. `.env.weather-collector-cache` koordinerer indsamlingen mellem processer. Forskellige stationsjob kan dog køre samtidig i forskellige processer; brug én aktiv indsamler, hvis forespørgslerne også skal være sekventielle på tværs af processer. Ved et afbrudt henteforsøg kan en efterladt `.lock` blokere den berørte indsamling; undersøg den først og fjern den kun, når alle processer er stoppet, og mindst 30 minutter er gået. Lagrings- og indsamlingsfejl logges; lagringsfejl fra sideforespørgsler vises desuden på siden ved normal drift. Sørg for plads og en backup med passende slettepolitik. Indsamlingen kan slås fra med miljøvariablen `WEATHER_COLLECTION_ENABLED=0`; oprydningen fortsætter. Ved normal drift kan sideforespørgsler stadig gemme historik, men udviklingsserverens databaseopslag gør det ikke.

`/api/dmi-climate` henter DMI's timevise kommuneværdier for middeltemperatur, akkumuleret nedbør og middelvind. Aarhus bruger Aarhus Kommune (`0751`), Silkeborg Silkeborg Kommune (`0740`), Langå Randers Kommune (`0730`), Laurbjerg og Hadsten Favrskov Kommune (`0710`) og Sparkær Viborg Kommune (`0791`). Hvert parameter caches separat pr. kommune og persistent i `.env.dmi-climate-cache` i mindst 30 minutter efter hvert henteforsøg, også ved fejl; byer i samme kommune deler cachen. Ved kørsel i flere processer eller på flere værter gælder de samme krav til fælles persistent filsystem og forsigtig håndtering af låse som for DMI's hjemmeside-cache nedenfor. Ved en testforespørgsel 19. december 2026 kl. 17.36 dansk tid blev Aarhus' temperatur undersøgt; yderligere forespørgsler på dette parameter er spærret indtil kl. 17.47. Tilgængelige svar arkiveres med interval, kvalitetsstatus og hentetidspunkt. De seneste værdier vises på siden.

Råarkivet bruges under udvikling og er grundlag for senere analyse; ved normal drift bruges det ikke generelt som fallback, hvis en tjeneste er nede. Der beregnes heller ikke **point eller vægtede gennemsnit** endnu. DMI's arealværdier er ikke punktmålinger, temperatur er et timegennemsnit, og stationerne ligger ikke nødvendigvis i de valgte byer. Før en retvisende rangering kræves blandt andet sammenlignelige steder og intervaller, tilstrækkelig historik, ens prognosetidshorisont og håndtering af reviderede observationer. Indtil da bevares det eksisterende simple gennemsnit.

Følgende eksempler er gemt til senere undersøgelse. [DMI Climate Data API](https://www.dmi.dk/friedata/dokumentation/apis/climate-data-api-1) har ressourcen `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items`. De oplyste forespørgsler bruger `municipalityId=0751`, `0740` eller `0175`. For `0175` blev kun temperatureksempler oplyst; dette id bruges ikke af appens byer. De konkrete eksempler havde følgende `parameterId`:

- URL-mønster: `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId={kommune-id}&parameterId={parameter-id}&timeResolution={opløsning}&datetime={fra}/{til}`. I `10years`-eksemplerne er `datetime` udeladt.
- Temperatur: `min_temp`, `max_temp_w_date`, `mean_temp`.
- Nedbør, fugtighed og lufttryk: `acc_precip`, `mean_relative_hum`, `mean_pressure`.
- Vind: `mean_wind_speed`, `max_wind_speed_10min`, `max_wind_speed_3sec`, `mean_wind_dir`.
- Sol og lyn: `bright_sunshine`, `no_lightning_strikes`.

De observerede tidsopløsninger og eksempler på tilhørende `datetime`-intervaller i UTC var:

| `timeResolution` | Eksempel på `datetime` |
| --- | --- |
| `hour` | `2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z` |
| `day` | `2026-11-30T23:00:00.000Z/2026-12-31T11:00:00.000Z` |
| `month` | `2025-12-31T23:00:00.000Z/2026-12-30T23:00:00.000Z` |
| `year` | `2010-12-31T23:00:00.000Z/2026-12-19T17:00:26.308Z` |
| `10years` | Intet `datetime` i de oplyste eksempler. |

For `day`, `month` og `year` blev `min_temp`, `max_temp_w_date` og `mean_temp` oplyst for `0751`. For `10years` blev `acc_precip`, `mean_temp` og `bright_sunshine` oplyst for `0751`. Timeeksemplerne for de foregående dage brugte intervallerne `2026-12-17T23:00:00.000Z/2026-12-18T22:00:00.000Z` og `2026-12-16T23:00:00.000Z/2026-12-17T22:00:00.000Z`. Indsamleren henter nu de tolv oplistede parametre som time- og døgnværdier for kommunerne: de seneste 48 timer for timeværdier og 30 dage for døgnværdier. De tre timeværdier i visningen bruger de eksisterende kald; de øvrige forespørgsler caches særskilt pr. kommune, parameter og opløsning. Måneds-, års- og tiårsværdier er fortsat kun registreret.

Et eksempel er `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0751&parameterId=mean_temp&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z`. `0751` er Aarhus og `0740` Silkeborg. Ifølge [DMI](https://www.dmi.dk/friedata/dokumentation/climate-data) er kommuneværdier arealvægtede, interpolerede værdier, ikke målinger på prognosens koordinater. `mean_temp` er middeltemperatur i °C, `mean_wind_speed` middelvind i m/s og `acc_precip` akkumuleret nedbør i mm; se hvert svars `from` og `to` for intervallet. Værdierne kan efterfølgende ændres ved kvalitetskontrol. De er ikke direkte sammenlignelige med en punktprognose. En enkelt testforespørgsel til `mean_temp` blev udført 19. december 2026 kl. 17.36 dansk tid.

De oplyste døgnkort følger mønstret `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/{kort-id}/interpolated_1/{år}/{måned}/{ååååmmdd}.png` med kort-id `101`, `112`, `122`, `201`, `212`, `301`, `302`, `305`, `371`, `401`, `504`, `601`, `680` og `906`. Der var også månedskort med mønstret `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/month/{kort-id}/interpolated_1/{år}/{ååååmm}.png` for `101` og `906` samt et årskort `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/year/101/interpolated_1/{år}.png`. Betydningen af `906` er ikke verificeret. De øvrige døgnkort vises allerede i appen; billederne er ikke numeriske observationsdata.

## Registrerede DMI-hjemmeside-endpoints

Følgende observerede hjemmeside-endpoints er gemt uden gentagelser. `{id}` er et GeoNames-id; det oplyste eksempel `2624652` er Aarhus. De er ikke dokumenteret her som et stabilt offentligt API.

- `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id={id}` — byprognose.
- `https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/{id}` — stedoplysninger.
- `https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/{id}` — varsler for stedet.
- `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs` — vandstandsobservationer ved Aarhus Havn.
- `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=fcst` — vandstandsprognose ved Aarhus Havn.
- `https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/{id}`
- `https://www.dmi.dk/dmidk_byvejrWS/rest/vandstand/active`
- `https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview`

De fem første bruges i visningen; indsamleren forsøger også de tre sidste og arkiverer eventuelle JSON-svar.

## Registrerede Yr-endpoints

Yr henviser udviklere til [MET Norways dokumenterede API](https://developer.yr.no/). Følgende observerede Yr-hjemmeside-endpoints er ikke dokumenteret som et stabilt offentligt API. Forecast, location, warnings og celestialeventsmultipledays bruges i visningen; indsamleren forsøger også de øvrige Yr-JSON-endpoints. NRK-adressen er ikke en identificeret vejrkilde og hentes ikke af appen. `{id}` er et GeoNames-id; de oplyste eksempler var `2624652`, `683844`, `6940253`, `5550114`, `5809844` og `5296391`.

- `https://www.yr.no/api/v0/locations/2-{id}/forecast`
- `https://www.yr.no/api/v0/locations/2-{id}/forecast/currenthour`
- `https://www.yr.no/api/v0/locations/2-{id}?language=nb`
- `https://www.yr.no/api/v0/locations/2-{id}/warnings?language=nb`
- `https://www.yr.no/api/v0/locations/2-{id}/warnings/extreme?language=nb`
- `https://www.yr.no/api/v0/locations/2-{id}/celestialeventsmultipledays`
- `https://www.yr.no/api/v0/locations/2-{id}/celestialeventssingleday?language=nb`
- `https://www.yr.no/api/v0/locations/2-{id}/cameras?language=nb`
- `https://www.yr.no/api/v0/locations/2-{id}/observations`
- `https://www.yr.no/api/v0/locations/2-{id}/subseasonalforecast`
- `https://www.yr.no/api/v0/articles?language=nb`
- `https://www.yr.no/api/v0/serviceannouncements/web?language=nb`
- `https://data.nrk.no/nrk/wd6` (observeret på siden; ikke identificeret som en prognosekilde).

Byernes GeoNames-id'er er Aarhus `2624652`, Silkeborg `2614030`, Langå `2617981`, Laurbjerg `2617873`, Hadsten `2620956`, Sparkær `2612829` og Hurghada `361291`. Det oplyste Viborg-id `2610319` er ikke en af appens valgbare byer.

## Europæiske datakilder

`/api/european-forecasts?city=aarhus` henter [KNMI HARMONIE-AROME Europe](https://open-meteo.com/en/docs/knmi-api) og [Met Office Global 10 km](https://open-meteo.com/en/docs/ukmo-api) via Open-Meteo, ikke direkte fra institutionerne. Begge modeller dækker Danmark. KNMI-modellen er beslægtet med DMI's HARMONIE-model, men er ikke nødvendigvis samme modelkørsel. Open-Meteo oplyser, at Met Office's åbne data er cirka fire timer forsinkede. Hver prognose eller fejl vises separat, så den ene kilde fortsat fungerer, hvis den anden fejler.

Begge ressourcer caches i mindst 30 minutter efter hvert afsluttet henteforsøg, også ved fejl, pr. model og by. Samtidige forespørgsler deles. `.env.european-forecast-cache` er persistent og kræver samme delte filsystem, atomiske operationer, korrekte systemtid og forsigtige administratorhåndtering som DMI-cachen beskrevet nedenfor. Cache skjuler ikke brugen. [Open-Meteos brugsvilkår](https://open-meteo.com/en/terms) gælder.

KNMI-data og Open-Meteo er under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Powered by Met Office data: Met Office-data er ifølge [Open-Meteo](https://open-meteo.com/en/docs/ukmo-api) under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); bearbejdelser, herunder beregninger baseret på dem, skal deles under samme eller en kompatibel licens. Data er bearbejdet af Open-Meteo og videre bearbejdet til sammenligning og gennemsnit i appen.

**Øvrige ønskede kilder:** DWD ICON findes allerede via Open-Meteo, og RainViewer-kortet sammenstiller blandt andet DWD-radardata. SMHI og belgiske RMI/KMI/IRM er ikke integreret direkte: et egnet tilgængeligt dataset med dokumenteret dansk dækning og tilhørende vilkår er ikke verificeret. [Buienradars gratis data](https://www.buienradar.nl/overbuienradar/gratis-weerdata) er begrænset til ikke-kommerciel brug med kildeangivelse og kræver særlig tilladelse til mobil eller kommerciel brug; koordinatfeedets dækning af Danmark er ikke dokumenteret. [WetterOnlines vilkår](https://www.wetteronline.de/agb) giver ikke generel adgang til at kopiere eller cache data. Appen linker til tjenesterne, men henter ikke deres data. Cache alene giver ikke adgangstilladelse.

## Yr's hjemmeside-data

`/api/yr-site?city=aarhus` henter via backend Yr's prognose, stedoplysninger, varsler og kalenderdata. Kun en gyldig, eksplicit tom varslingsliste vises som et svar uden varsler; øvrige varslingssvar, der ikke kan fortolkes sikkert, vises som utilgængelige. Sol- og månehændelser fortolkes endnu ikke. Kontrollér altid aktuelle varsler direkte hos Yr.

Brugeren har oplyst, at der er givet tilladelse til at bruge Yr-data, når der højst hentes én gang hvert tiende minut. Hver ressource caches mindst ti minutter efter afsluttet henteforsøg, også ved fejl, og længere, hvis Yr's `Cache-Control` eller `Expires` angiver det. Tidligere undersøgelser af Aarhus medfører en midlertidig spærring indtil de observerede cachefrister er udløbet. Samtidige forespørgsler deles. `.env.yr-site-cache` er persistent og kræver samme delte filsystem, atomiske operationer, korrekte systemtid og forsigtige administratorhåndtering som DMI-cachen beskrevet nedenfor. Cache skjuler ikke brugen. Eventuel anden drift kræver, at den ansvarlige selv sikrer passende adgang og overholdelse af leverandørens vilkår.

## DMI's hjemmeside-data

`/api/dmi-site?city=aarhus` henter DMI's byprognose, regionaludsigt med soltider og varsler for byen samt observationer og prognose for vandstand ved Aarhus Havn. Vandstand vises i centimeter i forhold til DVR90; automatiske prognoser er ikke officielle varsler. Hvert delresultat har sit eget hentetidspunkt eller en eksplicit fejl. Kun en gyldig tom varslingsliste vises som et svar uden varsler. Siden opdaterer ikke disse data automatisk; kontrollér altid aktuelle varsler direkte hos DMI.

Hver DMI-ressource caches i mindst ti minutter efter afsluttet henteforsøg, også ved fejl. Samtidige forespørgsler deles. Cachen i `.env.dmi-site-cache` bevares ved genstart og koordinerer serverprocesser, der deler samme arbejdsmappe og filsystem. Ved drift på separate servere eller containere skal mappen derfor være persistent og delt på et filsystem med atomisk `mkdir` og `rename`; ellers gælder begrænsningen ikke på tværs af dem. Korrekt systemtid er nødvendig, og cachen må ikke slettes eller ændres under drift.

En afbrudt skrivning eller en ugyldig cachefil stopper nye kald til den berørte ressource frem for at risikere for hyppige forespørgsler. En administrator kan, når alle serverprocesser er stoppet, og mindst ti minutter er gået siden standsningen, undersøge og fjerne den pågældende ressources låsemappe (`*.lock`) og eventuelle ugyldige JSON-fil. DMI's hjemmeside-data kræver en passende aftale med DMI; cache skjuler ikke brugen.

Kør testene med `npm test`.
