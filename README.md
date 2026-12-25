# Vejr

Et SvelteKit-dashboard med observationer fra DMI og prognoser fra MET Norway, DWD og DMI.

## Start lokalt

Kræver Node.js 22.13 eller nyere med det indbyggede `node:sqlite`. SQLite-modulet kan give en experimental-advarsel afhængigt af Node-versionen.

```sh
npm install
npm run dev
```

Åbn adressen, som vises i terminalen. Serveren stiller DMI-observationer og MET Norways prognoser til rådighed via `/api/weather` og `/api/long-forecast`. Under udvikling læses vejr-JSON først fra SQLite-arkivet. Mangler et svar, forsøger serveren et livekald og gemmer et gyldigt svar i arkivet til næste gang; eksisterende arkivsvar kan stadig være forældede. Den automatiske indsamler henter fortsat data separat som beskrevet nedenfor. OpenStreetMap-fliser og Yr-meteogrammet hentes direkte af browseren; RainViewer-fliser, MET's nordiske radar og DMI's billeder til regnadvarslen hentes af serveren og caches, også under udvikling.

Stationsobservationer læses først fra råarkivet ved side- og API-forespørgsler. Mangler et snapshot, hentes observationen live og gemmes; delvist manglende data rapporteres i `observationError`, mens tilgængelige målinger og MET-prognosen bevares. MET-svar caches i SQLite mindst 30 minutter og længere, hvis leverandørens `Expires`-header kræver det; efter udløb bruges `If-Modified-Since` ved genvalidering.

## Produktion

```sh
npm run build
npm start
```

### Docker på MeLE

Se også [Docker-manualen til agenter](docs/docker-manual.md) for krav, konfiguration og drift.

Kopiér projektet til serveren, og kør i projektmappen:

```sh
docker compose up -d --build
docker compose logs -f weather
```

Som standard lytter appen kun på serverens `127.0.0.1:3000`. Sæt `VEJR_BIND_ADDRESS` og eventuelt `VEJR_PORT`, hvis den skal nås fra netværket; beskyt adgangen med firewall eller reverse proxy. Ved en offentlig reverse proxy sættes `ORIGIN` til den præcise eksterne adresse. `WEATHER_COLLECTION_ENABLED=0` slår indsamling fra; oprydningen fortsætter. Kør kun én instans, så indsamlingen ikke duplikeres.

Docker-volumenet `weather-data` indeholder historik, kortbilleder og persistente cachemapper i `/data` og overlever genoprettelse af containeren og `docker compose down`. Kommandoen `docker compose down -v` sletter derimod volumenet. Ved nedlukning stopper indsamleren nye jobs og afventer igangværende arbejde; Compose giver den højst to minutter. Det beskytter ikke mod strømsvigt, værtsnedlukning med kortere frist eller et job, som ikke afsluttes inden fristen. [Docker-manualen](docs/docker-manual.md#data-backup-og-flytning) beskriver offline backup og gendannelsestest til et nyt volumen. Eksisterende lokale data importeres ikke automatisk; ved flytning skal databaserne og cachemapperne kopieres, og filerne skal ejes af UID/GID 1000. Containeren kører uden root.

Under “Drift og dataindsamling” kan status hentes efter behov: seneste forsøg, succes og fejl pr. registreret indsamlingsjob samt ledig diskplads. Et vellykket job er ikke nødvendigvis en ny leverandørhentning; cachehits indgår ikke som nye jobforsøg. En fejl ved adgang til jobcachen registreres som en jobfejl, også når ingen leverandør blev kontaktet. Status og diskplads kan også læses via `/api/collection-status`. En fejl i statusopslaget vises eksplicit.

Løsningen bruger SvelteKits Node-adapter og kræver en vært, der kan køre Node.js. DMI's radar-, satellit-, prognose-, lufttryks- og dagskort vises fra det lokale billedarkiv. Dagskortene bruger datoen i dansk tid og er ikke nødvendigvis tilgængelige endnu. Yr-meteogrammet hentes direkte fra Yr.

Navigationen vælger Aarhus, Silkeborg, Langå, Laurbjerg, Hadsten, Sparkær eller Hurghada i Egypten. Siden bruger `?city=aarhus`, `silkeborg`, `langaa`, `laurbjerg`, `hadsten`, `sparkaer` eller `hurghada`; uden parameter vælges Aarhus. De samme bynøgler bruges af `/api/weather`, `/api/historical-forecast`, `/api/long-forecast`, `/api/icon-forecast`, `/api/met-model`, `/api/dmi-forecast`, `/api/dmi-site`, `/api/yr-site`, `/api/european-forecasts` og `/api/dmi-climate`; ukendte eller gentagne byparametre afvises, og tjenester uden geografisk dækning afvises særskilt. Stederne er defineret i `src/lib/cities.js` med koordinater, Yr-id, tidszone og geografisk dækning. Hurghada bruger DMI's og Yr's stedprognoser samt globale prognosemodeller; DMI HARMONIE, stationsmålinger, kommuneværdier og regionale DMI-kort er fortsat slået fra, da de ikke er dokumenteret tilgængelige dér. De tidligere feriesider er fjernet. Den daglige temperaturvisning sammenfatter MET Norways tilgængelige prognosetidspunkter, ikke observerede døgnminimum og -maksimum.

DMI-målinger vises for den valgte station; tidspunktet vises for hver måling, og manglende parametre vises ikke som nul. Navigationslisten indeholder Ødum (06072), Galten (06039), Isenvad (06068), Grønbæk (05135), Vestbirk (05205), Hald Vest (06049), Foulum (06069) og Flyvestation Karup (06060). Stationerne kan vælges med `?station=<id>`. Da der ikke er særskilte byprognoser for stationerne, bruges prognoser og kommuneværdier for en nærliggende by: Ødum–Hadsten, Galten–Aarhus, Isenvad–Silkeborg, Grønbæk–Silkeborg, Vestbirk–Silkeborg, Hald Vest–Langå, Foulum–Sparkær og Flyvestation Karup–Sparkær. Den anvendte by vises på siden; dens prognose er ikke en punktprognose for stationen. Ved almindeligt byvalg vises en nærliggende station. Stationerne måler ikke nødvendigvis alle parametre; Grønbæk og Vestbirk er nedbørstationer.

De 21 døgnperioder er MET Norways [Subseasonal-prognose](https://docs.api.met.no/doc/subseasonal/datamodel); perioderne følger API'ets UTC-tider, og nedbørsrisikoen angiver sandsynligheden for mere end 0,5 mm. Data fra de to tjenester må ikke forveksles med lokale målinger eller en sikker langtidsprognose. Appen henter ikke vejrdata fra TV 2 eller AccuWeather.

Den samlede oversigt “Time for time – [by]” viser DMI's afsluttede kommuneværdier fra tidligere i dag og prognoser for resten af i dag og hele i morgen i dansk tid. For afsluttede timer vises også gemte prognoser for temperatur, nedbør og vind: for hver kilde vælges den seneste gemte prognose for timen, som var arkiveret før timens start. Kendte hente- og udgivelsestidspunkter skal også ligge før timen. Tynde linjer viser de enkelte kilder for temperatur og vind, og detaljer viser afvigelsen som prognose minus kommuneværdi. Historikken kan mangle, især før indsamlingen begyndte; der genskabes ikke prognoser ud fra senere data.

BBC Weather indsamles for Aarhus og Hurghada, hvis ejerens tilladelse dækker brugen. Andre byer er endnu ikke verificeret: fem af de øvrige sted-id'er svarede HTTP 503 ved kontrol. Prognosen vises i en særskilt oversigt og i sammenligningen; vindhastigheder omregnes fra km/t til m/s. Nedbørsrisiko er ikke nedbørsmængde, og BBC-tryk og -nedbørsmængder indgår ikke i graferne, da deres betydning ikke er verificeret. Tvetydige eller ugyldige lokale tidspunkter ved sommertid udelades frem for at få en forkert UTC-tid. BBC's uofficielle webendpoint kan ændre sig. Rå JSON og URL arkiveres i 30 dage, og et separat job pr. by genbruger cache i mindst 15 minutter samt længere ved relevante HTTP-cachefrister. Når en ny hentning fejler, vises den senest gemte prognose fra de seneste 30 dage med hentetidspunkt og en tydelig fejlmeddelelse; jobstatus registrerer fejlen.

BBC-vejrkortene viser tilgængelige britiske og globale lag med automatisk animation, tidslinje og manuel pause. Indsamleren henter op til 24 fliser pr. runde fordelt på produkterne; baggrundskort og andre zoomniveauer hentes efter behov. Kortindeks, observations-JSON og de udførte forespørgsels-URL'er arkiveres i 30 dage uden legitimationsoplysninger. Fliser gemmes højst 24 timer i `.env.bbc-maps/bbc-maps.sqlite`, men kan slettes tidligere ved grænsen på 8.000 fliser eller 256 MiB. Ufuldstændige billeder vises med en advarsel. Et fejlende produkt sættes på pause uafhængigt af de andre; HTTP 429 kan dog sætte alle nye BBC-flisehentninger på pause. Kortets dækning opbygges gradvist og er ikke en garanti for, at alle tidspunkter, produkter og zoomniveauer er arkiveret.

Temperatur, nedbør og vind i både den gemte og den aktuelle prognose bruger tilgængelige kilder og samme gennemsnits- og deduplikeringsregler som sammenligningen nedenfor. Har kun én kilde en værdi, vises den med kildens navn i stedet for som et gennemsnit. Vindstød og nedbørsrisiko kommer alene fra MET Norways aktuelle punktprognose. Nedbør gælder den efterfølgende time, og manglende værdier er ikke nul. Kommuneværdier er arealværdier, ikke lokale punktmålinger; de vises separat fra prognoserne og kan revideres. Afvigelser mellem punktprognose og kommuneværdi er derfor ikke en entydig fejlmåling.

Det europæiske radarkort bruger [RainViewers Weather Maps API](https://www.rainviewer.com/api/weather-maps-api.html), som sammenstiller radarobservationer fra flere lande, herunder kilder fra DMI, Meteorologisk institutt og DWD i Tyskland. Dækningen varierer og vises med et separat dækningslag. Den historiske animation viser højst hvert andet tilgængelige tidspunkt; den er ikke en automatisk fremskrivning eller et ekstra grundlag for regnadvarslen. RainViewers API er til [personlig og uddannelsesmæssig brug](https://www.rainviewer.com/api.html); baggrundskortet er fra [OpenStreetMap](https://www.openstreetmap.org/copyright) og hentes direkte af browseren. RainViewer-tidslinjen genbruges fra SQLite i op til fem minutter, hvis dens data stadig er aktuelle. Kun de RainViewer-fliser, der efterspørges til kortet, hentes gennem serveren og gemmes i `.env.rainviewer-tiles/tiles.sqlite`: højst 400 fliser, hver højst 1 MiB. Cacheheaders respekteres, og fliser gemmes højst syv døgn; uden udløbsheader bruges ti minutter for radar og ét døgn for dækning. Udløbne fliser slettes, når en ny flise gemmes. Cachen deles ved genstart, men samtidige forespørgsler fra forskellige processer kan hente samme manglende flise. OpenStreetMap fraråder proxying af deres fliser; de forhentes ikke.

DMI's arkiverede radarbilleder afspilles efter hinanden og vises separat fra MET Norways nordiske tre-timers radaranimation. DMI-animationen mærker observationer og fremskrivninger hver for sig; en fremskrivning er ikke en faktisk observation. MET-animationen hentes via serveren og caches mindst fem minutter og til `Expires` med betinget genvalidering efter `Last-Modified`. Kilderne har forskellig dækning og kan bygge på overlappende radarer; de er ikke uafhængige prognoser.

Det særskilte DMI-kortlag viser radar, europæisk radar, føremelding, nedbør, skydække, vind, vindstød, temperatur og havkort. Alle annoncerede tidspunkter hentes gradvist; prognosekort omfatter hele den aktuelle modelkørsels tidsserie, også fremtidige tidspunkter. Billederne forindlæses kronologisk fra det lokale arkiv, og byerne vises som prikker. DMI's WMS-metadata deles med kortindsamlingen og regnadvarslen; hvert lag indsamles med sin egen cache/lås, og billeder beholdes i 24 timer.

Kortets valg **Baggrund** kan vise DMI's `osm_dmidk` og `states_dmidk` for det samme faste kortudsnit som vejrkortet. Baggrundsbillederne hentes i separate baggrundsjob og genbruges fra SQLite i op til 24 timer; browseren henter dem kun fra appen. Kortdata er fra OpenStreetMaps bidragsydere. Når kortbaggrunden er valgt, vises vejrbilledet delvist gennemsigtigt, fordi de arkiverede DMI-vejrbilleder er uigennemsigtige. Dette er ikke DMI's fulde flisebaserede kort: zoom forstørrer det eksisterende billede og henter ikke nye kortudsnit.

Kortanimationerne starter automatisk, når mindst to billeder er indlæst. Pause eller et manuelt valg på tidsskyderen stopper afspilningen, også efter opdatering af tidslinjen; Afspil starter den igen. Skjulte faner stopper animationerne midlertidigt. Browseren kontrollerer de lokale billedtidslinjer hvert minut uden at springe tilbage til slutningen af animationen eller hente nye billeder direkte fra DMI. Polarsat, Radar-GIF og lufttryk indsamles med separate jobnøgler og cooldowns, så et cachehit på ét produkt ikke udsætter de andre.

Satellitkortet viser DMI's lag `sattest`, `msg_hrv`, `msg_ir`, `cloud_top` og `hr_overview` med observationstid i dansk tid. Indsamleren henter løbende op til 24 manglende frames pr. lag pr. runde, nyere observationer først; senere runder fortsætter bagudindlæsningen. Et tilgængeligt billede vises, så snart det er indlæst; de øvrige billeder forindlæses fra det lokale arkiv, før animationen kan startes. Billeder, der ikke kan indlæses, udelades med en advarsel. Byerne vises som prikker, og zoom forstørrer det eksisterende billede omkring den valgte by uden at hente yderligere detaljer. Arkivet opbygges løbende, så der kan mangle historik efter første start eller ved indsamlingsfejl. Synligt lys kan være mørkt om natten.

[Yr beskriver sit nedbørskort](https://hjelp.yr.no/hc/no/articles/209295525-N%C3%A5varsel-for-nedb%C3%B8r-i-kart-og-graf) med observationer og op til 90 minutters fremskrivning for blandt andet store dele af Danmark. Linket i Vejr åbner Yr's eget kort, hvor man kan vælge “Nå” eller prognosen “3 dager”; kortet er ikke den samme visning som MET-radaranimationen i Vejr. Yr's hjemmeside bruger observeret separate fliselag til observationer, korttidsfremskrivning og nedbørsprognose. Disse Yr-kortendpoints er ikke integreret: en stabil API-kontrakt og brugsvilkår for netop disse ressourcer er ikke verificeret. Manglende kortdækning er ikke det samme som tørvejr. [MET Norways Nowcast API](https://api.met.no/weatherapi/nowcast/2.0/documentation) er et dokumenteret punktprodukt, ikke dokumentation for Yr-kortlaget.

Regnadvarslen vises kun for Aarhus og er en vejledende farveanalyse af DMI's kortfremskrivning i et kvadrat ca. 10 km fra Aarhus' centrum i hver retning. Den undersøger de tilgængelige femminutters trin op til 90 minutter frem og viser, hvis kortserien kun delvist kunne hentes. Farverne er ikke numeriske målinger og kan ændres eller overse nedbør; advarslen er ikke et officielt varsel. Siden kontrollerer kun, mens den er synlig, og browserbeskeder kræver brugerens tilladelse. Resultater caches op til fem minutter pr. serverproces; ved ufuldstændige resultater ét minut. WMS-lagenes metadata deles med kortindsamlingen og caches persistent i mindst 15 minutter, også ved fejl. Selve radarbillederne følger fortsat femminuttersopdateringen. Bliver de cachede metadata for gamle til en pålidelig advarsel, vises en fejl i stedet for at bruge dem.

Før der sendes forespørgsler til MET Norway, skal en ansvarlig person læse, forstå og acceptere [brugsvilkårene](https://api.met.no/doc/TermsOfService). MET Norways direkte JSON-prognoser og radarbillede deler `.env.met-cache/met-cache.sqlite`: svar genbruges mindst til HTTP `Expires` og genvalideres derefter med `If-Modified-Since`, når tjenesten har leveret `Last-Modified`. Uden en senere `Expires` bruges mindst 30 minutter for prognoser og 5 minutter for radar. SQLite-låse koordinerer processer, der deler mappen, og frigives ved procesnedbrud. Mappen skal ligge på vedvarende, delt lager med fungerende SQLite-låsning. Eksisterende MET-JSON-cache importeres til SQLite og den gamle fil fjernes først efter den vellykkede databasekopi. Efter et afbrudt kald med gemte, gyldige headers ventes mindst 30 minutter fra kaldets start og til eventuelle gemte `Expires`- eller `Retry-After`-tidspunkter. Ved timeout eller nedbrud før sikker registrering af headers, eller ved ugyldig `Expires` eller `Retry-After`, blokeres ressourcen uden automatisk genforsøg, også efter genstart. Manglende headers i et fuldt registreret svar er ikke ugyldige. Stop alle ældre versioner før opdatering; gamle `in-progress`- og `cooldown`-tilstande kan ikke sikkert skelnes fra ukendte frister og kræver derfor administratorgennemgang, ligesom gamle blokerede tilstande og efterladte `.lock`-mapper. Bevar cachedata, og genoptag først efter manuel undersøgelse og sikker afklaring af leverandørens frister; ventetid alene dokumenterer ikke en ukendt frist. Ugyldig eller ulæselig cache afvises eksplicit. MET Nordic via Open-Meteo benytter sin separate Open-Meteo-cache.

Graferne sammenligner Yr's og DMI's direkte byprognoser og MET Norways punktprognose med modeller fra DWD, MET Norway, DMI, KNMI, ECMWF, Météo-France, CHMI, Met Office, NOAA, Canada og JMA via [Open-Meteo](https://open-meteo.com/). Nedbør og de øvrige målinger vises som kurver; den stiplede hvide linje angiver prognosegennemsnittet. Vælg en enkelt dag op til 10 dage tilbage, i dag, 3, 12, 18 eller 24 timer på hver side af nu, i morgen, i overmorgen, tre dage i dagdele eller 7, 14 eller 21 dage. Døgnene følger byens lokale tidszone, også ved skift mellem sommer- og vintertid. Timevisningerne har en lodret streg og et lokalt klokkeslæt for hver time, også hvor data mangler. Historiske prognosepunkter er tidligere gemte prognoser: pr. kilde og tidspunkt bruges et snapshot gemt før timens start. Der vises kun tilgængelige punkter, og kildernes rækkevidde varierer.

I visningerne med historik vises desuden arkiverede DMI-observationer fra den valgte station og timeværdier fra den valgte bys kommune som særskilte serier. Målekurverne tegnes oven på prognoserne, også hvor disse er fremhævet. Stationspunkter vises på deres faktiske tidspunkt med op til ti minutters opløsning, når de er tilgængelige; kommunepunkter er arealværdier for den viste time, ikke målinger på stationen. Stationsnedbør dækker den foregående time og placeres ved periodens start: ti minutters punkter er dermed overlappende, rullende timetal, ikke nedbør i ti minutter. Kommunens timenedbør placeres tilsvarende ved timens start. Ingen af de to faktiske dataserier indgår i prognosegennemsnittet, og manglende data interpoleres ikke. Kommuneværdien `mean_pressure` vises ikke i grafen for tryk ved havniveau, fordi denne betydning ikke er verificeret. Prognose- og målehistorikken opdateres fra det lokale arkiv hvert kvarter, mens siden er åben. Graferne læser normalt op til 50 timers historik; ved valg af forgårs eller en tidligere dag udvides til 266 timer, så hele dagen for 10 dage siden kan dækkes. Data findes kun, hvis de er gemt i arkivet; bagudindlæsning kan tilføje ældre DMI-målinger, men ikke genskabe historiske prognoser.

For hver graf angives seneste tilgængelige stations- og kommuneværdi i den valgte periode; værdier over to timer gamle markeres. Et datapunkts tooltip viser kendt oprindeligt hentetidspunkt og, for historiske prognoser, arkiveringstidspunktet. Ukendte tidspunkter opfindes ikke.

For hver måling fremhæves de sammenlignede historiske punkter på den prognose, der har lavest gennemsnitlig absolut afvigelse fra DMI-stationens værdier. Hvis stationen ikke giver tilstrækkeligt sammenligningsgrundlag, bruges kommunens værdier i stedet; de to blandes ikke. Der kræves mindst to prognosekilder og mindst tre fælles, afsluttede timer med prognoser gemt før timens start. Kilder med færre end tre fælles punkter med referencen udelades, og de resterende sammenlignes alene på tidspunkter, hvor alle har en værdi. Ved lighed fremhæves alle de nærmeste, også når en kurve overlapper en anden. Yr og DMI's hjemmeside-nedbør indgår ikke i denne beregning, fordi deres nedbørsintervaller ikke er officielt verificeret. Resultatet er vejledende for netop de tilgængelige timer: stationsmålinger kan være fra en anden placering, kommuneværdier er areal- og timegennemsnit, observationer kan revideres, og prognosernes tidshorisont kan variere. Markeringen ændrer ikke gennemsnittet eller dets vægte.

Dagdele og dage følger den valgte bys tidszone: nat 00–06, morgen 06–10, middag 10–13, eftermiddag 13–18 og aften 18–24. Grafpunkterne for dagdele og dage er simple gennemsnit af de tilgængelige punkter fra hver kilde, ikke tidsvægtede middelværdier; antallet kan variere, og der beregnes ikke et samlet gennemsnit på tværs af kilder for disse perioder. Nedbør summeres kun for kilder med kendt timenedbør og komplet dækning af hele perioden; Yr's og DMI's hjemmeside-data summeres ikke, da deres intervalbetydning ikke er officielt verificeret. De særskilte Open-Meteo-døgnprognoser følger UTC-døgn; MET Norways langtidsprognose har egne 24-timers perioder. Deres perioder er ikke nødvendigvis direkte sammenlignelige. Der interpoleres ikke mellem manglende prognosepunkter.

MET Norway er Norges meteorologiske institut; Yr er instituttets vejrtjeneste sammen med NRK. MET Nordic er en beslægtet model og ikke nødvendigvis den samme prognose som Yr. MET Nordic kan indgå, selv når MET-punktprognosen mangler, men leverer ikke nedbørsrisiko eller vindstød til timevisningen. DMI HARMONIE kan vises, selv når DMI's byprognose mangler. DWD er Tysklands meteorologiske tjeneste, og ICON er dens vejrmodel. Open-Meteo-prognoser caches i 30 minutter i `.env.open-meteo-cache/cache.sqlite` med hele forespørgsels-URL'en som nøgle og oprindeligt hentetidspunkt. Ved HTTP 429 deles en vedvarende pause mellem modeller og byer: mindst en time, stigende ved gentagne afvisninger og aldrig kortere end en gyldig `Retry-After`. En ugyldig `Retry-After` kræver manuel undersøgelse. Friske cachesvar kan stadig bruges; fejl skjules ikke ved at udgive udløbne data som friske. Ved udviklingsforespørgsler bruges fortsat udelukkende råarkivet. Cachede svar og pausen deles efter genstart, men samtidige processer kan hente det samme udløbne svar eller allerede have forespørgsler i gang, når en afvisning modtages. Open-Meteos gratis API er til [ikke-kommerciel brug](https://open-meteo.com/en/terms); kommerciel anvendelse kræver en passende aftale. Modellerne er ikke nødvendigvis statistisk uafhængige, og “føles som” kan beregnes forskelligt.

Gennemsnittet er det simple gennemsnit af mindst to tilgængelige prognoseværdier for samme tidspunkt og variabel. Præcist identiske værdier tælles kun én gang inden for familierne Yr/MET Norway/MET Nordic og DMI/DMI HARMONIE. En anden værdi indgår; mangler den direkte værdi, bruges de øvrige kilder. Tilfældige sammenfald mellem forskellige kildefamilier bevares. Det fjerner ikke modellernes mulige afhængighed af fælles data. Open-Meteos timenedbør gælder den foregående time; undersøgelser af DMI's timetal tyder på det samme, men det er ikke officielt dokumenteret. Begge forskydes én time, hvor nabopunkter ligger præcis en time fra hinanden, for at kunne sammenlignes med MET Norways prognose for den efterfølgende time. Yr's timenedbør sammenlignes fra intervallets start. Enheder og tidssemantik for Yr's og DMI's hjemmeside-data bygger på undersøgelser af brugen, ikke officiel dokumentation af disse endpoints. Manglende værdier bliver ikke til nul; Yr bidrager kun med temperatur, vind og nedbør, og DMI's direkte byprognose bidrager ikke til tryk, skydække eller “føles som”, da felterne ikke er tilstrækkeligt verificeret. DMI's stationsobservationer blandes ikke med punktprognoserne. TV 2 og AccuWeather indgår ikke i gennemsnittet: TV 2 angiver MET Norway som kilde, men der er ikke verificeret en selvstændig TV 2-datakilde med passende adgang.

## API'er og eksterne ressourcer i brug

Oversigten gælder den aktuelle SvelteKit-løsning, ikke de ældre PHP-filer. Stier under `/api/` er vores egne backend-endpoints; eksterne URL'er hentes som angivet enten af serveren eller direkte af browseren. `{id}` er byens GeoNames-id, mens `{lat}` og `{lon}` er dens koordinater. URL'er med pladsholdere er mønstre, ikke komplette forespørgsler.

### Appens backend-endpoints

Eksemplerne nedenfor bruger Docker-standardadressen `http://localhost:3000`; udskift porten med den, som vises ved `npm run dev`. By-endpoints accepterer valgfrit `city` og bruger Aarhus som standard. Eksempler med billeder kræver, at det pågældende billede er indsamlet og endnu ikke slettet.

| URL / mønster | Formål | Eksempel med data |
| --- | --- | --- |
| `/api/weather` | DMI-stationsobservationer og MET Norways punktprognose. | [Aarhus og Ødum](http://localhost:3000/api/weather?city=aarhus&station=06072) |
| `/api/historical-forecast` | Lokale prognoser fra før dagens afsluttede timer. | [Aarhus](http://localhost:3000/api/historical-forecast?city=aarhus) |
| `/api/forecast-graph-history` | Arkiverede prognoser pr. kilde og time; kun snapshots fra før tidspunktet. Standard er 12 timer; `hours=50` og `hours=266` udvider historikken. | [Aarhus](http://localhost:3000/api/forecast-graph-history?city=aarhus&hours=50) |
| `/api/actual-graph-history` | Arkiverede stationsmålinger og kommuneværdier for de seneste 12 timer; `hours=50` og `hours=266` udvider historikken. Kilder og mangler vises særskilt. | [Aarhus og Ødum](http://localhost:3000/api/actual-graph-history?city=aarhus&station=06072&hours=50) · [Sparkær](http://localhost:3000/api/actual-graph-history?city=sparkaer&hours=50) |
| `/api/collection-status` | Registrerede indsamlingsforsøg og diskplads. | [Driftsstatus](http://localhost:3000/api/collection-status) |
| `/api/long-forecast` | MET Norways Subseasonal-prognose. | [Aarhus](http://localhost:3000/api/long-forecast?city=aarhus) |
| `/api/icon-forecast` | DWD ICON via Open-Meteo. | [Aarhus](http://localhost:3000/api/icon-forecast?city=aarhus) |
| `/api/met-model` | MET Nordic via Open-Meteo. | [Aarhus](http://localhost:3000/api/met-model?city=aarhus) |
| `/api/dmi-forecast` | DMI HARMONIE via Open-Meteo. | [Aarhus](http://localhost:3000/api/dmi-forecast?city=aarhus) |
| `/api/european-forecasts` | KNMI HARMONIE, Met Office, ECMWF IFS, Météo-France og CHMI ALADIN via Open-Meteo. | [Aarhus](http://localhost:3000/api/european-forecasts?city=aarhus) |
| `/api/global-forecasts` | NOAA GFS, Canada GEM, JMA GSM og CMA GRAPES Global via Open-Meteo. | [Hurghada](http://localhost:3000/api/global-forecasts?city=hurghada) |
| `/api/dmi-site` | DMI's byprognose, sted og varsler for Aarhus og Hurghada; havnevandstand kun for Aarhus. | [Aarhus](http://localhost:3000/api/dmi-site?city=aarhus) · [Hurghada](http://localhost:3000/api/dmi-site?city=hurghada) |
| `/api/yr-site` | Yr's byprognose, sted, varsler og kalenderdata. | [Aarhus](http://localhost:3000/api/yr-site?city=aarhus) · [Hurghada](http://localhost:3000/api/yr-site?city=hurghada) |
| `/api/dmi-climate` | Timevise kommuneværdier. | [Aarhus](http://localhost:3000/api/dmi-climate?city=aarhus) |
| `/api/rain-alert` | Vejledende analyse af DMI's radarfremskrivning. | [Regnadvarsel](http://localhost:3000/api/rain-alert) |
| `/api/radar-timeline` | RainViewers tidspunkter og flisestier. | [Tidslinje](http://localhost:3000/api/radar-timeline) |
| `/api/rainviewer-tile/{type}/{frame}/{z}/{x}/{y}` | Efterspurgt RainViewer-radar- eller dækningsflise fra serverens cache. | [Dækningsflise](http://localhost:3000/api/rainviewer-tile/coverage/0/5/16/9) |
| `/api/nordic-radar` | MET Norways radaranimation som GIF. | [Nordisk radar](http://localhost:3000/api/nordic-radar) |
| `/api/dmi-radar-frames` | Lokalt arkiverede DMI-radarbilleder. | [Tidslinje](http://localhost:3000/api/dmi-radar-frames) |
| `/api/dmi-radar-frames/{time}` | Arkiveret radarobservation. | [Observation](http://localhost:3000/api/dmi-radar-frames/1797703500000) |
| `/api/dmi-radar-frames/forecast-{referenceTime}-{time}` | Arkiveret radarprognose. | [Prognose](http://localhost:3000/api/dmi-radar-frames/forecast-1797708600000-1797714000000) |
| `/api/dmi-satellite-frames/{lag}` | Arkiverede satellitobservationer for et DMI-lag. | [Satellittidslinje](http://localhost:3000/api/dmi-satellite-frames/sattest) |
| `/api/dmi-satellite-frames/{lag}/{time}` | Et arkiveret satellitbillede. | Brug billed-URL'en i tidslinjen. |
| `/api/dmi-map-images/{type}/{nøgle}` | Arkiverede lufttryks- og klimakort samt ældre satellitbilleder. | [Lufttrykstidslinje](http://localhost:3000/api/dmi-map-images/pressure/frames) · [seneste lufttryk](http://localhost:3000/api/dmi-map-images/pressure/latest) · [billede 14](http://localhost:3000/api/dmi-map-images/pressure/frame-14) · [døgnkort](http://localhost:3000/api/dmi-map-images/climate/101-20261219) |

Udskiftelige værdier: `city` er en af bynøglerne ovenfor; `station` er et af stations-id'erne, f.eks. `06072`. `{time}` er billedets tidspunkt i Unix-millisekunder, mens `{referenceTime}` er prognosekørslens tidspunkt. Satellitkortets `{lag}` er `sattest`, `msg_hrv`, `msg_ir` eller `cloud_top`. For de ældre kort-API'er er `{type}` `satellite`, `pressure` eller `climate`; `{nøgle}` kan være `frames`, `latest`, `frame-{id}` eller et døgnkorts kort-id og dato `ÅÅÅÅMMDD`, afhængigt af typen.

Brug URL'erne i `frames`-svaret til aktuelle radar-, satellit- og lufttryksbilleder. De konkrete billed-id'er ovenfor er eksempler fra 19. december 2026 og udløber, når billederne fjernes efter ét døgn. Under udvikling kan `/api/radar-timeline` og `/api/rain-alert` fejle, hvis de arkiverede tidslinje- eller WMS-metadata er for gamle eller mangler.

`/api/weather` returnerer HTTP 200 også ved fejl i en eller begge datakilder. Svaret indeholder altid `stationId`, `observations` (objekt), `updatedAt` (tidspunkt eller `null`), `forecast`, `forecastExtended` og `dailyForecast` (arrays) samt `forecastUpdatedAt` (tidspunkt eller `null`). `observationError` og `forecastError` er separate fejltekster, som kun findes ved fejl. Ved delvis observationsfejl bevares tilgængelige parametre, og `observationErrors` indeholder fejl pr. manglende parameter. Ved total observationsfejl er `observations` tomt; ved prognosefejl er alle tre prognosearrays tomme. Ugyldig by eller station giver HTTP 400.

### Eksterne API'er, serveren henter

Tabellen bevarer URL-mønstret og har et konkret eksempel i sin egen kolonne. DMI's og Yr's JSON-eksempler er sammenholdt med tidligere gemte svar, men tjenesterne kan senere fejle eller returnere tomme data. De forkortede Open-Meteo-eksempler er ikke testet særskilt live. Respektér cachefristerne, og undgå gentagne testkald.

| Kilde | URL / mønster | Eksempel med data |
| --- | --- | --- |
| DMI, stationsobservationer | `https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId={station}&parameterId={parameter}&limit=1000&sortorder=observed,DESC&datetime={fra}/{til}` | [Temperatur på Ødum, 18.–19. december 2026](https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry&limit=1000&sortorder=observed%2CDESC&datetime=2026-12-18T20%3A05%3A33.630Z%2F2026-12-19T20%3A05%3A33.630Z) |
| DMI, tidligere sidestørrelse | `https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId={station}&parameterId={parameter}&limit=100&sortorder=observed,DESC&datetime={fra}/{til}` | [Temperatur på Ødum med 100 pr. side](https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry&limit=100&sortorder=observed%2CDESC&datetime=2026-12-18T19%3A23%3A00.754Z%2F2026-12-19T19%3A23%3A00.754Z) |
| DMI, klimadata | `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId={kommune-id}&parameterId={parameter}&timeResolution={opløsning}&datetime={fra}/{til}` | [Aarhus' timemiddeltemperatur](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0751&parameterId=mean_temp&timeResolution=hour&datetime=2026-12-17T19%3A56%3A10.125Z%2F2026-12-19T19%3A56%3A10.125Z&limit=200) |
| DMI, byprognose | `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id={id}` | [Aarhus](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2624652) |
| DMI, stedoplysninger | `https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/{id}` | [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/2624652) |
| DMI, lokale varsler | `https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/{id}` | [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2624652) |
| DMI, steder på kortet | `https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/{zoom}/{syd}/{nord}/{vest}/{øst}` | [Danmark](https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/7/52.9/59.0/3.9/16.6) · [Jylland 1](https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/9/55.5/57.0/8.5/11.5) · [Jylland 2](https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/9/55.5/57.1/8.2/11.2) |
| DMI, stedprognose på kortet | `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id={id}&tz=Europe/Copenhagen` | [Viborg](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2610319&tz=Europe%2FCopenhagen) |
| DMI, vandstand | `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype={type}` | [Observation](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs) · [prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=fcst) |
| DMI, WMS-metadata | `https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities` | [Lag og tidspunkter](https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities) |
| DMI, radarbillede | `https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS={lag}&TIME={tidspunkt}&REFERENCE_TIME={udgivelsestid}&BBOX={område}&FORMAT=image/png&WIDTH=512&HEIGHT=512&SRS=EPSG:3575` | [Observation](https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&FORMAT=image%2Fpng&TRANSPARENT=false&TIME=2026-12-19T19%3A35%3A00.000Z&LAYERS=prectype&WIDTH=512&HEIGHT=512&SRS=EPSG%3A3575&BBOX=-130000%2C-3860000%2C220000%2C-3570000) · [prognose](https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&FORMAT=image%2Fpng&TRANSPARENT=false&TIME=2026-12-19T21%3A00%3A00.000Z&REFERENCE_TIME=2026-12-19T19%3A30%3A00.000Z&LAYERS=nowcast_radar&WIDTH=512&HEIGHT=512&SRS=EPSG%3A3575&BBOX=-130000%2C-3860000%2C220000%2C-3570000) · [regnadvarslens udsnit](https://www.dmi.dk/ZoombareKort/map?REQUEST=GetMap&SERVICE=WMS&VERSION=1.1.1&FORMAT=image%2Fpng&STYLES=&TRANSPARENT=true&TIME=2026-12-19T21%3A00%3A00.000Z&REFERENCE_TIME=2026-12-19T19%3A30%3A00.000Z&LAYERS=nowcast_radar&WIDTH=512&HEIGHT=512&SRS=EPSG%3A3575&BBOX=3691%2C-3731293%2C23691%2C-3711293) |
| DMI, satellit | `https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS={lag}&TIME={tidspunkt}&BBOX={område}&FORMAT=image/png&WIDTH=512&HEIGHT=512&SRS=EPSG:3575` | Lag og aktuelle tidspunkter fremgår af WMS-metadataene. |
| DMI, lufttryk | `https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/Lufttryk` | [Aktuelt lufttrykskort](https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/Lufttryk) |
| DMI, døgnkort | `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/{kort-id}/interpolated_1/{år}/{måned}/{ååååmmdd}.png` | [Middeltemperatur 19. december 2026](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/101/interpolated_1/2026/12/20261219.png) |
| MET Norway, punktprognose | `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat={lat}&lon={lon}` | [Aarhus](https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108) |
| MET Norway, langtidsprognose | `https://api.met.no/weatherapi/subseasonal/1.0/complete?lat={lat}&lon={lon}` | [Aarhus](https://api.met.no/weatherapi/subseasonal/1.0/complete?lat=56.1572&lon=10.2108) |
| MET Norway, radar | `https://api.met.no/weatherapi/radar/2.0/5level_reflectivity.gif?area=nordic` | [Nordisk radaranimation](https://api.met.no/weatherapi/radar/2.0/5level_reflectivity.gif?area=nordic) |
| Yr, prognose | `https://www.yr.no/api/v0/locations/2-{id}/forecast` | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/forecast) |
| Yr, sted | `https://www.yr.no/api/v0/locations/2-{id}?language=nb` | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652?language=nb) |
| Yr, varsler | `https://www.yr.no/api/v0/locations/2-{id}/warnings?language=nb` | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/warnings?language=nb) |
| Yr, kalender | `https://www.yr.no/api/v0/locations/2-{id}/celestialeventsmultipledays` | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/celestialeventsmultipledays) |
| Open-Meteo | `https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&models={model}&hourly={timeparametre}&daily={døgnparametre}` | [DWD ICON](https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_seamless&hourly=temperature_2m&daily=temperature_2m_max&timezone=UTC&forecast_days=16) · [MET Nordic](https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=metno_nordic&hourly=temperature_2m&daily=temperature_2m_max&timezone=UTC&forecast_days=16) · [DMI](https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dmi_harmonie_arome_europe&hourly=temperature_2m&daily=temperature_2m_max&timezone=UTC&forecast_days=16) · [KNMI](https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=knmi_harmonie_arome_europe&hourly=temperature_2m&daily=temperature_2m_max&timezone=UTC&forecast_days=16) · [Met Office](https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=ukmo_global_deterministic_10km&hourly=temperature_2m&daily=temperature_2m_max&timezone=UTC&forecast_days=16) |
| RainViewer | `https://api.rainviewer.com/public/weather-maps.json` | [Tidslinje med aktuelle flisestier](https://api.rainviewer.com/public/weather-maps.json) |
| RainViewer, fliser | `https://tilecache.rainviewer.com/v2/{radar-eller-coverage}/{frame}/512/{z}/{x}/{y}/{farve}/{valg}.png` | [Dækning omkring Danmark](https://tilecache.rainviewer.com/v2/coverage/0/512/5/16/9/0/0_0.png) |

**Værdier, der kan udskiftes:**

- `{station}` er et stations-id, f.eks. `06072`; `{parameter}` er en måletype, f.eks. `temp_dry`, `precip_past1h`, `humidity`, `pressure_at_sea`, `wind_speed`, `wind_dir`, `temp_dew` eller `wind_gust_always_past1h`. Indsamleren søger i de seneste 24 timer og henter eventuelle efterfølgende sider. `limit` er det ønskede antal resultater pr. side; `sortorder=observed,DESC` giver nyeste først.
- `{kommune-id}` er f.eks. `0751` for Aarhus eller `0740` for Silkeborg. For klimadata er `{parameter}` f.eks. `mean_temp`, `acc_precip` eller `mean_wind_speed`; `{opløsning}` er `hour` eller `day` for de værdier, appen indsamler. `{fra}/{til}` er intervallets UTC-tidspunkter i ISO 8601-format. Flere parametre og kommuner står under DMI-klimadata nedenfor.
- `{id}` er et GeoNames-id, f.eks. `2624652` for Aarhus eller `2614030` for Silkeborg. `tz=Europe/Copenhagen` angiver tidszonen i DMI-kortets stedprognoser. Vandstandens `stations=22331` er Aarhus Havn, og `{type}` er `obs` for observationer eller `fcst` for prognoser.
- `{lat}` og `{lon}` er bredde- og længdegrad i decimalgrader, f.eks. `56.1572` og `10.2108` for Aarhus. `{zoom}` og `{syd}/{nord}/{vest}/{øst}` angiver henholdsvis kortets zoomniveau og afgrænsning i geografiske grader.
- For WMS er `{lag}` `prectype` for observation eller `nowcast_radar` for fremskrivning. `TIME` er billedets tidspunkt, og `REFERENCE_TIME` er prognosens udgivelsestidspunkt; sidstnævnte bruges kun til fremskrivning. `BBOX` er kortudsnittets fire koordinater i `SRS`-koordinatsystemet; `WIDTH`, `HEIGHT`, `FORMAT` og `TRANSPARENT` styrer billedet. Se aktuelle tider i GetCapabilities. Farveanalysen er ikke et officielt varsel.
- For Open-Meteo er `{model}` et af modellernes id'er i eksemplerne; `{timeparametre}` og `{døgnparametre}` er kommaseparerede variable, f.eks. `temperature_2m` og `temperature_2m_max`. `forecast_days=16` anmoder om op til 16 dage, men den faktiske rækkevidde afhænger af modellen. For `ecmwf_ifs` bruger appen `forecast_days=15`; for `meteofrance_seamless` og `chmi_aladin_central_europe_2km` bruges `forecast_days=4`. Appen anmoder om flere variable samt Unix-tid og bestemte enheder.
- Døgnkortets `{kort-id}` angiver korttypen, f.eks. `101` for middeltemperatur. `{år}`, `{måned}` og `{ååååmmdd}` er datoen, f.eks. `2026`, `12` og `20261219`.

Flere DMI- og Yr-JSON-endpoints og konkrete eksempler findes i tabellerne med registrerede endpoints nedenfor. NRK-telemetri hentes ikke som vejrdata.

Open-Meteo-eksemplerne er kortere end appens forespørgsler: appen beder om mange flere time- og døgnvariable samt Unix-tid og bestemte enheder. MET Norway kræver en identificerende `User-Agent` for automatiske klienter. De to landsdækkende WMS-GetMap-eksempler svarer til billeder, der blev arkiveret 19. december 2026; regnadvarslens udsnit bruger samme tider, men er ikke særskilt verificeret. DMI kan fjerne gamle tidspunkter. Find derfor aktuelle `TIME`-værdier i GetCapabilities; til `nowcast_radar` skal `REFERENCE_TIME` passe til lagets aktuelle `reference_time`. Der er ikke verificeret et aktuelt satellitsvar.

### Ressourcer, browseren henter direkte

| URL / mønster | Formål | Eksempel med data |
| --- | --- | --- |
| `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Baggrundsflise. | [Danmark](https://tile.openstreetmap.org/5/16/9.png) |
| `https://www.yr.no/nb/innhold/2-{id}/meteogram.svg` | Meteogram for byen. | [Aarhus](https://www.yr.no/nb/innhold/2-2624652/meteogram.svg) |

`{z}` er zoomniveau, og `{x}` og `{y}` er flisens koordinater på dette zoomniveau. `{frame}` er radarstidspunktets sti-id fra [RainViewers tidslinje](https://api.rainviewer.com/public/weather-maps.json); det ændres løbende. `{id}` er byens GeoNames-id.

Disse direkte billed- og flisekald går ikke gennem vores backend eller dens cache, heller ikke under udvikling. De lokalt arkiverede DMI-billeder er også tilgængelige under udvikling. Almindelige links til andre vejrsider er ikke automatiske API-kald. Cacheintervaller og leverandørernes vilkår er beskrevet i de relevante afsnit nedenfor.

Andre links i brugerfladen åbner leverandørernes egne sider frem for at hente data til appen:

| URL / mønster | Formål | Eksempel |
| --- | --- | --- |
| `https://www.yr.no/nb/v%C3%A6rvarsel/daglig-tabell/2-{id}` | Yr, daglig tabel. | [Aarhus](https://www.yr.no/nb/v%C3%A6rvarsel/daglig-tabell/2-2624652) |
| `https://www.yr.no/nb/v%C3%A6rvarsel/graf/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus` | Yr, graf. | [Aarhus](https://www.yr.no/nb/v%C3%A6rvarsel/graf/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus) |
| `https://www.yr.no/nb/21-dagersvarsel/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus` | Yr, 21 dage. | [Aarhus](https://www.yr.no/nb/21-dagersvarsel/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus) |
| `https://www.yr.no/nb/detaljer/graf/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus` | Yr, detaljeret graf. | [Aarhus](https://www.yr.no/nb/detaljer/graf/2-2624652/Danmark/Region%20Midtjylland/Aarhus%20Kommune/%C3%85rhus) |
| `https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-2624652/Danmark/Region%20Midtjylland/%C3%85rhus/%C3%85rhus` | Yr, udskrift. | [Aarhus](https://www.yr.no/nb/utskrift/v%C3%A6rvarsel/2-2624652/Danmark/Region%20Midtjylland/%C3%85rhus/%C3%85rhus) |
| `https://www.yr.no/nb/kart/radar/2-{id}` | Yr, radarkort. | [Aarhus](https://www.yr.no/nb/kart/radar/2-2624652) |
| `https://www.dmi.dk/lokation/show/DK/2624652/Aarhus/` | DMI, byvejr. | [Aarhus](https://www.dmi.dk/lokation/show/DK/2624652/Aarhus/) |
| `https://www.dmi.dk/lokationarkiv/show/DK/2624652/Aarhus/#arkiv` | DMI, vejrarkiv. | [Aarhus](https://www.dmi.dk/lokationarkiv/show/DK/2624652/Aarhus/#arkiv) |
| `https://www.dmi.dk/#radar` | DMI, radar. | [Radar](https://www.dmi.dk/#radar) |
| `https://www.dmi.dk/varsler` | DMI, varsler. | [Varsler](https://www.dmi.dk/varsler) |
| `https://www.dmi.dk/vandstand` | DMI, vandstand. | [Vandstand](https://www.dmi.dk/vandstand) |
| `https://vejr.tv2.dk/vejr/aarhus-2624652` | TV 2, byvejr. | [Aarhus](https://vejr.tv2.dk/vejr/aarhus-2624652) |
| `https://vejr.tv2.dk/radar-fra-dmi-nedboer-i-danmark-lige-nu` | TV 2, radar. | [Radar](https://vejr.tv2.dk/radar-fra-dmi-nedboer-i-danmark-lige-nu) |
| `https://www.accuweather.com/da/dk/aarhus/124594/weather-radar/124594` | AccuWeather, radar. | [Aarhus](https://www.accuweather.com/da/dk/aarhus/124594/weather-radar/124594) |
| `https://www.buienradar.nl/` | Buienradar. | [Åbn](https://www.buienradar.nl/) |
| `https://www.wetteronline.de/` | WetterOnline. | [Åbn](https://www.wetteronline.de/) |
| `https://www.meteo.be/` | RMI/KMI. | [Åbn](https://www.meteo.be/) |
| `https://www.smhi.se/` | SMHI. | [Åbn](https://www.smhi.se/) |

## Historik og DMI-klimadata

Serveren indsamler automatisk data for de seks danske byer og Hurghada, også når siden ikke er åben. Prognoserne kommer fra Yr, MET Norway, DMI, DWD ICON, MET Nordic, DMI HARMONIE, KNMI, Met Office, ECMWF, Météo-France, CHMI, NOAA GFS, Canada GEM, JMA og CMA GRAPES, afhængigt af geografisk dækning; DMI's kommuneværdier og observationer for de otte stationer indsamles separat. Hver station indsamles én gang pr. runde, selv om den er relevant for flere byer. Der forespørges på op til elleve parametre pr. station, og alle tilgængelige sider for de seneste 24 timer indsamles sekventielt med tilfældige pauser på normalt 1–3 sekunder. Vestbirk (05205) er en nedbørstation; enkelte stationer kan mangle målinger for nogle parametre. Delvise målinger gemmes selv ved fejl. Der indsamles også langtidsprognoser, varsler og øvrige DMI- og Yr-JSON-data som beskrevet nedenfor. Indsamlingen starter ved serverstart; efterfølgende runder starter tidligst 15 minutter efter forrige rundes start med op til to minutters tilfældigt tillæg. Rækkefølgen af byer og kilder blandes, og forespørgslerne spredes med tilfældige pauser. En delt persistent jobcache begrænser gentagne forsøg på samme job til mindst 15 minutter efter det foregående forsøg, også ved fejl. Leverandørernes individuelle cachefrister gælder fortsat og kan være længere. En langsom runde eller en fejl kan give længere huller; der indsamles ikke, mens serveren er stoppet.

DMI's døgnværdier kan begynde ét millisekund efter midnat og bruge seks decimaler i tidsstemplet. Disse tidsstempler bevares, når decimalerne er præcise på millisekundniveau; ugyldige perioder afvises fortsat.

Til en særskilt bagudindlæsning af de seneste 30 døgn køres fra projektmappen:

```sh
npm run backfill:dmi
```

Kommandoen henter de elleve stationsparametre for de otte konfigurerede stationer, de tolv kommuneparametre nedenfor som time- og døgnværdier for de fem kommuner samt `stationValue` for de konfigurerede stationer og stationerne `06180` og `05202`. Den bruger sekventielle forespørgsler med pauser, så den kan tage lang tid; stop eventuelt den almindelige indsamler under kørslen for ikke at lave samtidige DMI-forespørgsler. Komplette svar og sider gemmes separat i råarkivet og erstatter ikke de nyeste live-svar. Fejl pr. ressource og en samlet status vises i terminalen, og kommandoen afsluttes med fejlkode ved fejl. En genkørsel starter forfra og kan gemme dubletter. Tomme svar betyder ikke nødvendigvis en fejl: stationer og kommuner har forskellig tilgængelighed. Graferne anvender stationsobservationer og timevise kommuneværdier, ikke de øvrige rå klimaværdier. Kommandoen skal køres i en kildekopi med adgang til den ønskede database; den er ikke installeret i produktionscontaineren.

De komplette JSON-svar, som faktisk modtages fra tjenesterne, gemmes i tabellen `raw_weather_snapshots` i SQLite-databasen `.env.forecast-history/history.sqlite`, med kilde, ressource, by hvor relevant, den udfyldte forespørgsels-URL og faktisk hentetidspunkt. Nøgler som API-nøgler og tokens fjernes fra de gemte URL'er. Både time- og døgnfelter og hele den modtagne prognose bevares, også uden for grafens tidsrum. DMI-prognoser for andre GeoNames-id'er end de valgbare byer får et id-specifikt ressourcenavn i råarkivet, så stederne ikke overskriver hinanden. Der er fortsat kun data for de parametre, tidsrum, steder og endpoints, som appen faktisk forespørger på; manglende data eller ikke-understøttede modelvariable kan ikke genskabes. En selvstændig timer gemmer desuden senest kendte svar hvert 15. minut, også mens en indsamling er i gang. Det oprindelige hentetidspunkt bevares, så et cachet svar ikke ser ud som en ny leverandørmåling. JSON-svar og forespørgsels-URL'er beholdes i 30 dage, også når disken har begrænset plads; overvåg derfor diskforbruget. Der kan opstå huller ved stop, fejl eller langsom indsamling. Billeder og kortfliser gemmes ikke her.

DMI's radar-, satellit-, WMS-, lufttryks- og døgnkortbilleder gemmes i SQLite i `.env.dmi-radar-frames`, `.env.dmi-satellite-frames`, `.env.dmi-wms-frames` og `.env.dmi-map-images` i højst 24 timer plus tiden til næste oprydning. Et separat baggrundsjob forsøger at hente billedserier mindst hvert 15. minut uafhængigt af den almindelige vejrindsamling. Højst to billedressourcer indsamles samtidig, med tilfældige pauser og radar tidligt i køen. Satellit og WMS henter højst 24 manglende billeder pr. lag pr. runde; senere runder fortsætter tidsserien uden genhentning. Den separate radarindsamler henter alle annoncerede observationer og fremskrivninger, også uden for 90-minuttersvinduet. Hver ressource har sin egen persistente SQLite-lås og cooldown. Ved HTTP 429 eller 503 startes ikke flere jobs i runden; igangværende jobs stopper før næste billedforespørgsel, og `Retry-After` overholdes for den berørte ressource. Manglende eller fejlede billeder kan give huller, men vellykkede billeder bevares og vises løbende. En fuld DMI-serie er derfor ikke nødvendigvis tilgængelig straks efter opstart. DMI's offentliggjorte tidsvindue begrænser, hvor langt tilbage der kan hentes. Fremskrivninger med et mere end 30 minutter gammelt udgivelsestidspunkt vises ikke i den separate radarafspiller. Lufttryk hentes højst én gang pr. runde; døgnkort genforsøges tidligst efter seks timer. RainViewer- og OpenStreetMap-fliser arkiveres ikke.

Rå snapshots, herunder vejrkortets JSON og metadata, slettes 30 dage efter arkivering. Da et komplet svar kan indeholde tidligere observationer, kan observationernes egne datoer være ældre end arkivdatoen. En rå kopi ændres ikke efterfølgende; den eksisterende bearbejdede historik nedenfor fjerner derimod gamle observations- og prognosepunkter. Beregn pladsforbruget og overvåg diskpladsen: komplette svar for flere dage og byer fylder væsentligt mere end de bearbejdede snapshots.

Vejrkortets vedhæftede forespørgsler omfatter områdeafgrænsningerne `7/52.9/59.0/3.9/16.6`, `9/55.5/57.0/8.5/11.5` og `9/55.5/57.1/8.2/11.2`, WMS-metadata og 147 forskellige sted-id'er; gentagne URL'er og id'er tælles kun én gang. Tre stedprognoser dækkes allerede af byindsamlingen. De øvrige 144 steder indsamles med højst 20 pr. runde og tilfældige pauser; rækkefølgen huskes ved genstart, så en fuld gennemgang kræver mindst otte runder. Yderligere id'er opdages ikke automatisk.

De komplette svar gemmes med kilde og faktisk hentetidspunkt, ikke som fortolkede punktmålinger. De særskilte kortsvar har kilden `dmi-map`; stedprognoser har ressourcen `forecast-{id}`, og WMS-svaret gemmes som XML i JSON-feltet `xml`. Kortsvar indgår også i 15-minutters snapshots; hentetidspunktet viser, om et snapshot genbruger et tidligere svar. 30 dage med komplette snapshots for alle kilder kan fylde adskillige snese GB, afhængigt af svarstørrelse og indsamling. Indeks og øvrige data kommer oveni. SQLite kan genbruge plads fra slettede data, men databasefilen bliver ikke nødvendigvis mindre ved oprydning.

Historikken gemmes i SQLite-filen `.env.forecast-history/history.sqlite`. Der gemmes normalt første tilgængelige snapshot pr. kilde, by og UTC-time, også når et cachet svar genbruges. Arkiveringstidspunkt samt tilgængeligt oprindeligt hentetidspunkt eller udgivelsestidspunkt bevares, så et gammelt cachesvar ikke forveksles med en ny prognose. Rå JSON-svar og deres URL'er bevares i 30 dage. Bearbejdede observations- og prognosepunkter bevares normalt i 30 dage; kun når den tilgængelige diskplads både er under 5 GiB og under 10 % af filsystemets størrelse, reduceres denne bearbejdede historik til 14 dage. Ved næste oprydning med tilstrækkelig plads bruges igen 30 dage; slettede data kan ikke genskabes. Kan diskpladsen ikke måles, springes oprydningen over og fejlen logges. SQLite kan genbruge frigjorte sider, men sletning frigiver ikke nødvendigvis plads til filsystemet: frigør selv plads ved advarsel. Oprydningen kan ligge op til en indsamlingsrunde efter udløbet og kører ikke, mens serveren er stoppet. Eksisterende JSON-historik importeres til databasen; gamle JSON-filer fjernes ved udløb eller, hvis de indeholder udløbne punkter, efter at deres øvrige indhold er sikret i databasen.

Databasen og cachemapperne skal ligge på vedvarende lager. Ved flere processer skal de dele et filsystem med fungerende SQLite-låsning og atomisk `rename`; ellers må der kun køre én instans. `.env.weather-collector-cache` koordinerer indsamlingen mellem processer med en SQLite-lås pr. ressource. Forskellige stationsjob kan dog køre samtidig i forskellige processer; brug én aktiv indsamler, hvis forespørgslerne også skal være sekventielle på tværs af processer. Efter et afbrudt henteforsøg frigives SQLite-låsen, men en ufuldstændig cachetilstand blokerer fortsat nye kald, indtil den er undersøgt. Ældre `.lock`-mapper undersøges særskilt; se DMI-cacheafsnittet nedenfor. Lagrings- og indsamlingsfejl logges; lagringsfejl fra sideforespørgsler vises desuden på siden ved normal drift. Sørg for plads og en backup med passende slettepolitik. Indsamlingen kan slås fra med miljøvariablen `WEATHER_COLLECTION_ENABLED=0`; oprydningen fortsætter. Ved normal drift kan sideforespørgsler stadig gemme historik, men udviklingsserverens databaseopslag gør det ikke.

`/api/dmi-climate` henter DMI's timevise kommuneværdier for middeltemperatur, akkumuleret nedbør og middelvind. Aarhus bruger Aarhus Kommune (`0751`), Silkeborg Silkeborg Kommune (`0740`), Langå Randers Kommune (`0730`), Laurbjerg og Hadsten Favrskov Kommune (`0710`) og Sparkær Viborg Kommune (`0791`). Hvert parameter caches separat pr. kommune og persistent i `.env.dmi-climate-cache` i mindst 30 minutter efter hvert henteforsøg, også ved fejl; byer i samme kommune deler cachen. Ved kørsel i flere processer eller på flere værter gælder de samme krav til fælles persistent filsystem og forsigtig håndtering af låse som for DMI's hjemmeside-cache nedenfor. Ved en testforespørgsel 19. december 2026 kl. 17.36 dansk tid blev Aarhus' temperatur undersøgt; yderligere forespørgsler på dette parameter er spærret indtil kl. 17.47. Tilgængelige svar arkiveres med interval, kvalitetsstatus og hentetidspunkt. De seneste værdier vises på siden.

Råarkivet bruges under udvikling og er grundlag for senere analyse; ved normal drift bruges det ikke generelt som fallback, hvis en tjeneste er nede. Der beregnes ikke **point eller vægtede gennemsnit**. Den vejledende fremhævning i graferne med historik er ikke en generel rangering af modellerne: en sådan kræver blandt andet sammenlignelige steder og intervaller, tilstrækkelig historik, ens prognosetidshorisont og håndtering af reviderede observationer. Det eksisterende simple gennemsnit bevares.

[DMI Climate Data API](https://www.dmi.dk/friedata/dokumentation/apis/climate-data-api-1) har ressourcen `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items`. De oplyste forespørgsler bruger `municipalityId=0751`, `0740` eller `0175`. For `0175` blev kun temperatureksempler oplyst; dette id bruges ikke af appens byer. De konkrete eksempler havde følgende `parameterId`:

- URL-mønster: `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId={kommune-id}&parameterId={parameter-id}&timeResolution={opløsning}&datetime={fra}/{til}`. I `10years`-eksemplerne er `datetime` udeladt.
- Temperatur: `min_temp`, `max_temp_w_date`, `mean_temp`.
- Nedbør, fugtighed og lufttryk: `acc_precip`, `mean_relative_hum`, `mean_pressure`.
- Vind: `mean_wind_speed`, `max_wind_speed_10min`, `max_wind_speed_3sec`, `mean_wind_dir`.
- Sol og lyn: `bright_sunshine`, `no_lightning_strikes`.

Stationsklimaværdier hentes ved bagudindlæsning med `https://opendataapi.dmi.dk/v2/climateData/collections/stationValue/items?stationId={station-id}&parameterId={parameter-id}&datetime={fra}/{til}&sortorder=from,DESC&limit=20000`. Parametrene er `min_temp`, `mean_temp`, `max_temp_w_date`, `mean_relative_hum`, `max_wind_speed_10min`, `max_wind_speed_3sec`, `mean_wind_dir` og `acc_precip`. Svarene gemmes som rå data og vises ikke som stationens ti-minutters observationer.

De oplyste adresser indeholdt også Danmarks Miljøportals `https://vandah.miljoeportal.dk/api/water-levels?stationId=02001038&from={fra}&to={til}`. Det er ikke et DMI-endpoint og indsamles ikke; vandstand er ikke integreret i vejrhistorikkens grafer.

De observerede tidsopløsninger og eksempler på tilhørende `datetime`-intervaller i UTC var:

| `timeResolution` | Eksempel på `datetime` |
| --- | --- |
| `hour` | `2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z` |
| `day` | `2026-11-30T23:00:00.000Z/2026-12-31T11:00:00.000Z` |
| `month` | `2025-12-31T23:00:00.000Z/2026-12-30T23:00:00.000Z` |
| `year` | `2010-12-31T23:00:00.000Z/2026-12-19T17:00:26.308Z` |
| `10years` | Intet `datetime` i de oplyste eksempler. |

For `day`, `month` og `year` blev `min_temp`, `max_temp_w_date` og `mean_temp` oplyst for `0751`. For `10years` blev `acc_precip`, `mean_temp` og `bright_sunshine` oplyst for `0751`. Timeeksemplerne for de foregående dage brugte intervallerne `2026-12-17T23:00:00.000Z/2026-12-18T22:00:00.000Z` og `2026-12-16T23:00:00.000Z/2026-12-17T22:00:00.000Z`. Indsamleren forsøger de tolv oplistede parametre som time- og døgnværdier for de understøttede kommuner: de seneste 48 timer for timeværdier og 30 dage for døgnværdier. De tre timeværdier i visningen bruger de eksisterende kald; de øvrige forespørgsler caches særskilt pr. kommune, parameter og opløsning. Der indsamles nu også `10years`-værdier for `acc_precip`, `mean_temp` og `bright_sunshine`, med 24 timers minimumsinterval mellem hentninger. Måneds- og årsværdier er fortsat kun dokumenteret, ikke indsamlet. Eksempeldatoer er faste og bliver historiske; udskift dem med det ønskede UTC-tidsinterval. Kommunenummeret følger ikke altid bynavnet: `0751` er Aarhus, `0740` Silkeborg, `0730` Randers, `0710` Favrskov og `0791` Viborg. Byerne Langå, Laurbjerg og Hadsten bruger henholdsvis Randers, Favrskov og Favrskov kommuneværdier.

Et eksempel er `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0751&parameterId=mean_temp&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z`. `0751` er Aarhus og `0740` Silkeborg. Ifølge [DMI](https://www.dmi.dk/friedata/dokumentation/climate-data) er kommuneværdier arealvægtede, interpolerede værdier, ikke målinger på prognosens koordinater. `mean_temp` er middeltemperatur i °C, `mean_wind_speed` middelvind i m/s og `acc_precip` akkumuleret nedbør i mm; se hvert svars `from` og `to` for intervallet. Værdierne kan efterfølgende ændres ved kvalitetskontrol. De er ikke direkte sammenlignelige med en punktprognose. En enkelt testforespørgsel til `mean_temp` blev udført 19. december 2026 kl. 17.36 dansk tid.

| URL / mønster | Formål / indsamling | Eksempler |
| --- | --- | --- |
| `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/{kort-id}/interpolated_1/{år}/{måned}/{ååååmmdd}.png` | Døgnkort. Appens kortindsamler henter id'erne `101`, `201`, `401`, `301`, `601`, `504`, `212` og `680`; `906` er også føjet til kortindsamlingen. | [101](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/101/interpolated_1/2026/12/20261219.png) · [201](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/201/interpolated_1/2026/12/20261219.png) · [401](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/401/interpolated_1/2026/12/20261219.png) · [301](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/301/interpolated_1/2026/12/20261219.png) · [601](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/601/interpolated_1/2026/12/20261219.png) · [504](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/504/interpolated_1/2026/12/20261219.png) · [212](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/212/interpolated_1/2026/12/20261219.png) · [680](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/680/interpolated_1/2026/12/20261219.png) · [906](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/906/interpolated_1/2026/12/20261219.png) |
| `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/month/{kort-id}/interpolated_1/{år}/{ååååmm}.png` | Månedskort, kun dokumenteret; ikke indsamlet af appen. | [101 · december 2025](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/month/101/interpolated_1/2025/202512.png), ikke verificeret |
| `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/year/101/interpolated_1/{år}.png` | Årskort, kun dokumenteret; ikke indsamlet af appen. | [101 · 2025](https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/year/101/interpolated_1/2025.png), ikke verificeret |

`{kort-id}` angiver korttypen. De ekstra oplyste døgn-id'er er `112`, `122`, `302`, `305` og `371`; månedskort er oplyst for `101` og `906`. `{år}`, `{måned}`, `{ååååmmdd}` og `{ååååmm}` er datoen opdelt som i eksemplerne. Betydningen af `906` er ikke verificeret. Eksempeldatoerne er faste og kan være historiske eller utilgængelige; billederne er ikke numeriske observationsdata.

## Registrerede DMI-hjemmeside-endpoints

Følgende URL-mønstre bruger `{id}` som GeoNames-id; eksemplerne bruger `2624652` for Aarhus. De er ikke dokumenteret her som et stabilt offentligt API.

| URL / mønster | Formål | Eksempel med data |
| --- | --- | --- |
| `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id={id}` | Byprognose. | [Aarhus](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2624652) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/{id}` | Stedoplysninger. | [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/2624652) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/{id}` | Varsler for stedet. | [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2624652) |
| `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs` | Vandstandsobservationer ved Aarhus Havn. | [Observationer](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs) |
| `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=fcst` | Vandstandsprognose ved Aarhus Havn. | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=fcst) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/{id}` | Vejrtekster. | [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2624652) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/vandstand/active` | Aktive vandstandsstationer. | [Stationer](https://www.dmi.dk/dmidk_byvejrWS/rest/vandstand/active) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview` | Varslingsoversigt. | [Danmark](https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview) |

De fem første bruges i visningen; indsamleren forsøger også de tre sidste og arkiverer eventuelle JSON-svar. Varslingsoversigten er dermed indsamlet, mens GeoNames-eksemplerne ud over de konfigurerede byer ikke automatisk indsamles.

### DMI Open Data: stationer og observationer

Appens indsamler henter både aktive metObs- og oceanObs-stationskataloger, følger alle sider og cacher hver ressource i mindst 30 minutter. Stationskatalogernes `datetime` er et UTC-tidspunkt. De faste observationseksempler nedenfor viser intervaller i UTC og kan blive historiske; udskift dem efter behov.

| URL / mønster | Ressource / indsamling | Eksempel |
| --- | --- | --- |
| `https://opendataapi.dmi.dk/v2/metObs/collections/station/items?status=Active&datetime={tidspunkt}` | Aktive meteorologiske stationer; alle sider indsamles, mindst 30 minutters cache. | [Stationer · 19. december 2026](https://opendataapi.dmi.dk/v2/metObs/collections/station/items?status=Active&datetime=2026-12-19T22:59:44.976Z) |
| `https://opendataapi.dmi.dk/v2/oceanObs/collections/station/items?status=Active&datetime={tidspunkt}` | Aktive oceanografiske stationer; alle sider indsamles, mindst 30 minutters cache. | [Stationer · 19. december 2026](https://opendataapi.dmi.dk/v2/oceanObs/collections/station/items?status=Active&datetime=2026-12-19T22:59:44.976Z) |
| `https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId={station-id}&parameterId={parameter-id}&datetime={fra}/{til}&sortorder=observed,DESC&limit={limit}` | Meteorologiske observationer. Den løbende indsamler henter 24 timer; den særskilte bagudindlæsning henter 30 dage. | [Dag · 06072 · temp_dry](https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry&datetime=2026-12-18T00:00:00.000Z/2026-12-19T00:00:00.000Z&sortorder=observed,DESC&limit=1000) · [Uge · eksempel](https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry&datetime=2026-12-12T00:00:00.000Z/2026-12-19T00:00:00.000Z&sortorder=observed,DESC&limit=1000) · [Måned · eksempel](https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry&datetime=2026-11-19T00:00:00.000Z/2026-12-19T00:00:00.000Z&sortorder=observed,DESC&limit=1000) |

De oplyste station-id'er er `06072`, `05135`, `05205`, `06068` og `06060`; alle fem indgår i stationsvalget og indsamlingen. `05205` er Vestbirk, en nedbørstation ifølge DMI's stationsmetadata. Brug id'erne som `{station-id}` og `temp_dry`, `humidity`, `wind_speed`, `wind_max`, `wind_dir`, `precip_past1h`, `sun_last1h_glob` eller `radia_glob_past1h` som `{parameter-id}`. Indsamleren forsøger alle otte oplistede parametre samt `pressure_at_sea`, `temp_dew` og `wind_gust_always_past1h`—op til elleve parametre pr. station. `{limit}` er maksimum antal resultater; den løbende indsamling bruger `1000`, mens bagudindlæsningen bruger `20000`. Begge sorterer nyeste observation først.

### Supplerende endpoint-eksempler og indsamlingsstatus

| URL / mønster | Formål / indsamling | Eksempel |
| --- | --- | --- |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview` | DMI's nationale varslingsoversigt; indsamleren henter og arkiverer svaret. | [Danmark](https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview) |
| `https://www.yr.no/api/v0/locations/2-{id}/forecast` | Yr's byprognose; indsamles for appens konfigurerede byer. | [Aarhus · GeoNames 2624652](https://www.yr.no/api/v0/locations/2-2624652/forecast) |

Eksemplerne viser URL-formen, ikke garanteret aktuel datatilgængelighed. Brug et andet GeoNames-id for en anden placering; kun id'er, der er konfigureret i appen, er del af dens automatiske indsamling.

### Yderligere oplyste DMI-adresser

Disse adresser supplerer mønstrene ovenfor. De er oplyst som eksempler og er ikke alle knyttet til appens valgbare byer eller indsamling. De er ikke blevet testet med nye forespørgsler; et svar kan være tomt eller ikke længere tilgængeligt.

| URL / mønster | Formål | Eksempel |
| --- | --- | --- |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/land` | Landsdata. | [Danmark](https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/land) |
| `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=obj&wmo={stations-id}` | Oplyst stationsressource, ikke indsamlet. | [Ødum](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=obj&wmo=06072) |
| `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=obj&south={syd}&north={nord}&west={vest}&east={øst}` | Oplyst områderessource, ikke indsamlet. | [Danmark](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=obj&south=54.1&north=57.9&west=5.5&east=17.9) |
| `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon={lon}&lat={lat}&hrs={timer}` | Prognose for koordinater. | [10,23° øst, 56,16° nord, 24 timer](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon=10.23&lat=56.16&hrs=24) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/{zoom}/{syd}/{nord}/{vest}/{øst}` | Steder inden for et kortudsnit. | [Oplyst Danmark-udsnit](https://www.dmi.dk/dmidk_byvejrWS/rest/location/area/7/52.8/59.1/5.4/18.1) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/{id}` | Vejrtekster for et sted. | [Silkeborg](https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2614030) · [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2624652) |
| `https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/{id}` | Stedoplysninger. | [Silkeborg](https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/2614030) · [Aarhus](https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/2624652) |

`{lon}` og `{lat}` er længde- og breddegrad i decimalgrader, og `{timer}` er værdien for `hrs`. Kortudsnittets værdier og `{id}` er forklaret ovenfor.

De oplyste GeoNames-id'er kan sættes ind i både prognose- og varslingsmønstret:

| GeoNames-id | `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id={id}` | `https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/{id}` |
| --- | --- | --- |
| `2624652` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2624652) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2624652) |
| `3421319` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=3421319) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/3421319) |
| `2614030` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2614030) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2614030) |
| `2988507` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2988507) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2988507) |
| `6940424` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=6940424) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/6940424) |
| `2618425` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2618425) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2618425) |
| `2611396` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2611396) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2611396) |
| `2615876` | [Prognose](https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2615876) | [Varsler](https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2615876) |

For klimadata er der også oplyst følgende konkrete time- og tiårsforespørgsler. Tidsintervallet i timeeksemplerne er 18.–19. december 2026 i UTC; tiårseksemplerne har intet `datetime`. `0740` er Silkeborg Kommune og `0751` Aarhus Kommune. Se parameterforklaringerne under DMI-klimadata ovenfor.

| URL / mønster | Parameter | Eksempel | Indsamling |
| --- | --- | --- | --- |
| `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId={kommune-id}&parameterId={parameter-id}&timeResolution=hour&datetime={fra}/{til}&limit={limit}` | `min_temp` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=min_temp&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `max_temp_w_date` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=max_temp_w_date&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `mean_temp` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=mean_temp&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `mean_relative_hum` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=mean_relative_hum&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `mean_pressure` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=mean_pressure&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `mean_wind_speed` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=mean_wind_speed&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `max_wind_speed_10min` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=max_wind_speed_10min&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `max_wind_speed_3sec` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=max_wind_speed_3sec&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `mean_wind_dir` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=mean_wind_dir&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `acc_precip` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=acc_precip&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `bright_sunshine` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=bright_sunshine&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| Samme timemønster | `no_lightning_strikes` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0740&parameterId=no_lightning_strikes&timeResolution=hour&datetime=2026-12-18T23:00:00.000Z/2026-12-19T22:00:00.000Z&limit=200) | Ja, time og døgn |
| `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?parameterId={parameter-id}&timeResolution=10years&municipalityId={kommune-id}` | `acc_precip` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?parameterId=acc_precip&timeResolution=10years&municipalityId=0740) | Ja, 24 timers cache |
| Samme tiårsmønster | `mean_temp` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?parameterId=mean_temp&timeResolution=10years&municipalityId=0740) | Ja, 24 timers cache |
| Samme tiårsmønster | `bright_sunshine` | [Silkeborg](https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?parameterId=bright_sunshine&timeResolution=10years&municipalityId=0740) | Ja, 24 timers cache |

## Registrerede Yr-endpoints

Yr henviser udviklere til [MET Norways dokumenterede API](https://developer.yr.no/). Følgende observerede Yr-hjemmeside-endpoints er ikke dokumenteret som et stabilt offentligt API. Forecast, location, warnings og celestialeventsmultipledays bruges i visningen; indsamleren forsøger også de øvrige Yr-JSON-endpoints. `{id}` er et GeoNames-id; eksemplerne bruger Aarhus `2624652`, bortset fra kalenderdata for flere dage, hvor der er gemt et svar for Silkeborg `2614030`. `language=nb` beder om norsk bokmål.

| URL / mønster | Formål | Eksempel med data |
| --- | --- | --- |
| `https://www.yr.no/api/v0/locations/2-{id}/forecast` | Byprognose. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/forecast) |
| `https://www.yr.no/api/v0/locations/2-{id}/forecast/currenthour` | Aktuel time. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/forecast/currenthour) |
| `https://www.yr.no/api/v0/locations/2-{id}?language=nb` | Stedoplysninger. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/warnings?language=nb` | Varsler. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/warnings?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/warnings/extreme?language=nb` | Ekstremvarsler. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/warnings/extreme?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/celestialeventsmultipledays` | Kalenderdata for flere dage. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/celestialeventsmultipledays) |
| `https://www.yr.no/api/v0/locations/2-{id}/celestialeventssingleday?language=nb` | Kalenderdata for én dag. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/celestialeventssingleday?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/cameras?language=nb` | Kameraer. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/cameras?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/observations` | Observationer. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/observations) |
| `https://www.yr.no/api/v0/locations/2-{id}/subseasonalforecast` | Langtidsprognose. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/subseasonalforecast) |
| `https://www.yr.no/api/v0/articles?language=nb` | Artikler. | [Artikler](https://www.yr.no/api/v0/articles?language=nb) |
| `https://www.yr.no/api/v0/serviceannouncements/web?language=nb` | Servicemeddelelser. | [Servicemeddelelser](https://www.yr.no/api/v0/serviceannouncements/web?language=nb) |
| `https://data.nrk.no/nrk/wd6` | Observeret på siden; ikke identificeret som en prognosekilde og hentes ikke af appen. | Intet verificeret vejrdataset. |

Byernes GeoNames-id'er er Aarhus `2624652`, Silkeborg `2614030`, Langå `2617981`, Laurbjerg `2617873`, Hadsten `2620956`, Sparkær `2612829` og Hurghada `361291`. Det oplyste Viborg-id `2610319` er ikke en af appens valgbare byer.

### Yderligere oplyste Yr-adresser

Følgende konkrete adresser supplerer mønstrene ovenfor. De er oplyst i den vedhæftede liste, ikke testet med nye kald; et svar kan være tomt eller ikke længere tilgængeligt. Et link her betyder ikke, at appen henter eller gemmer ressourcen.

| Sted / GeoNames-id | `https://www.yr.no/api/v0/locations/2-{id}/forecast` | `https://www.yr.no/api/v0/locations/2-{id}?language=nb` | `https://www.yr.no/api/v0/locations/2-{id}/warnings?language=nb` |
| --- | --- | --- | --- |
| Aarhus `2624652` | [Prognose](https://www.yr.no/api/v0/locations/2-2624652/forecast) | [Sted](https://www.yr.no/api/v0/locations/2-2624652?language=nb) | [Varsler](https://www.yr.no/api/v0/locations/2-2624652/warnings?language=nb) |
| Sparkær `2612829` | [Prognose](https://www.yr.no/api/v0/locations/2-2612829/forecast) | [Sted](https://www.yr.no/api/v0/locations/2-2612829?language=nb) | [Varsler](https://www.yr.no/api/v0/locations/2-2612829/warnings?language=nb) |
| Hadsten `2620956` | [Prognose](https://www.yr.no/api/v0/locations/2-2620956/forecast) | [Sted](https://www.yr.no/api/v0/locations/2-2620956?language=nb) | [Varsler](https://www.yr.no/api/v0/locations/2-2620956/warnings?language=nb) |
| Langå `2617981` | [Prognose](https://www.yr.no/api/v0/locations/2-2617981/forecast) | [Sted](https://www.yr.no/api/v0/locations/2-2617981?language=nb) | [Varsler](https://www.yr.no/api/v0/locations/2-2617981/warnings?language=nb) |
| Viborg `2610319` | [Prognose](https://www.yr.no/api/v0/locations/2-2610319/forecast) | [Sted](https://www.yr.no/api/v0/locations/2-2610319?language=nb) | [Varsler](https://www.yr.no/api/v0/locations/2-2610319/warnings?language=nb) |
| Silkeborg `2614030` | [Prognose](https://www.yr.no/api/v0/locations/2-2614030/forecast) | [Sted](https://www.yr.no/api/v0/locations/2-2614030?language=nb) | [Varsler](https://www.yr.no/api/v0/locations/2-2614030/warnings?language=nb) |

| URL / mønster | Formål | Eksempler |
| --- | --- | --- |
| `https://www.yr.no/api/v0/locations/2-{id}/warnings/extreme?language=nb` | Ekstremvarsler. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/warnings/extreme?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/forecast/currenthour` | Aktuel time. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/forecast/currenthour) |
| `https://www.yr.no/api/v0/locations/2-{id}/celestialeventsmultipledays` | Kalenderdata for flere dage. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/celestialeventsmultipledays) · [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/celestialeventsmultipledays) |
| `https://www.yr.no/api/v0/locations/2-{id}/celestialeventssingleday?language=nb` | Kalenderdata for én dag. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/celestialeventssingleday?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/cameras?language=nb` | Kameraer. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/cameras?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/observations` | Observationer. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/observations) |
| `https://www.yr.no/api/v0/locations/2-{id}/subseasonalforecast` | Langtidsprognose. | [Silkeborg](https://www.yr.no/api/v0/locations/2-2614030/subseasonalforecast) |
| `https://www.yr.no/api/v0/locations/2-{id}/forecast/coast?language=nb` | Kystprognose. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/forecast/coast?language=nb) |
| `https://www.yr.no/api/v0/locations/2-{id}/waterlevel?language=nb` | Vandstand. | [Aarhus](https://www.yr.no/api/v0/locations/2-2624652/waterlevel?language=nb) |

Kystprognose og vandstand er observeret i listen, men indsamles ikke af appen. `{id}` og `language=nb` er beskrevet ovenfor.

### Observerede Yr-kortressourcer

Disse URL'er stammer fra den oplyste liste over kald på Yr's hjemmeside. Kortdataene er ikke integreret i eller arkiveret af appen, og eksemplerne er ikke verificeret med nye kald. PBF-filer er binære kort- eller skrifttypedata, ikke JSON-vejrobservationer.

| URL / mønster | Formål | Eksempel |
| --- | --- | --- |
| `https://tiles.yr.no/api/precipitation-nowcast/available.json` | Tilgængelige nedbørsfremskrivninger. | [JSON](https://tiles.yr.no/api/precipitation-nowcast/available.json) |
| `https://tiles.yr.no/api/precipitation-observations/available.json` | Tilgængelige nedbørsobservationer. | [JSON](https://tiles.yr.no/api/precipitation-observations/available.json) |
| `https://tiles.yr.no/styles/basic/sprite@2x.json` | Sprite-metadata. | [JSON](https://tiles.yr.no/styles/basic/sprite@2x.json) |
| `https://tiles.yr.no/styles/basic/sprite@2x.png` | Sprite-billede. | [PNG](https://tiles.yr.no/styles/basic/sprite@2x.png) |
| `https://tiles.yr.no/data/hillshade_world_v1_z01-12.json` | Hillshade-metadata. | [JSON](https://tiles.yr.no/data/hillshade_world_v1_z01-12.json) |
| `https://tiles.yr.no/data/planet_v1_yr.json` | Kortlagets metadata. | [JSON](https://tiles.yr.no/data/planet_v1_yr.json) |
| `https://tiles.yr.no/data/sme_names.json` | Metadata for stednavnelag. | [JSON](https://tiles.yr.no/data/sme_names.json) |
| `https://tiles.yr.no/data/boundary2024.json` | Grænselagets metadata. | [JSON](https://tiles.yr.no/data/boundary2024.json) |
| `https://tiles.yr.no/data/stadnamn_overrides.json` | Metadata for stednavne. | [JSON](https://tiles.yr.no/data/stadnamn_overrides.json) |

Kortfliserne følger mønstret `https://tiles.yr.no/data/{lag}/{z}/{x}/{y}.pbf`. `{lag}` er et af de fire lag i tabellen, `{z}` er zoomniveau, og `{x}` og `{y}` er flisekoordinater. Alle de oplyste eksempler har `z=5`:

| `x/y` | `hillshade_world_v1_z01-12` | `planet_v1_yr` | `boundary2024` | `stadnamn_overrides` |
| --- | --- | --- | --- | --- |
| `16/9` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/16/9.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/16/9.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/16/9.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/16/9.pbf) |
| `16/10` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/16/10.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/16/10.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/16/10.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/16/10.pbf) |
| `17/9` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/17/9.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/17/9.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/17/9.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/17/9.pbf) |
| `17/10` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/17/10.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/17/10.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/17/10.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/17/10.pbf) |
| `15/9` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/15/9.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/15/9.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/15/9.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/15/9.pbf) |
| `16/8` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/16/8.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/16/8.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/16/8.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/16/8.pbf) |
| `15/10` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/15/10.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/15/10.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/15/10.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/15/10.pbf) |
| `17/8` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/17/8.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/17/8.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/17/8.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/17/8.pbf) |
| `18/9` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/18/9.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/18/9.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/18/9.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/18/9.pbf) |
| `18/10` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/18/10.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/18/10.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/18/10.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/18/10.pbf) |
| `15/8` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/15/8.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/15/8.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/15/8.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/15/8.pbf) |
| `18/8` | [Flise](https://tiles.yr.no/data/hillshade_world_v1_z01-12/5/18/8.pbf) | [Flise](https://tiles.yr.no/data/planet_v1_yr/5/18/8.pbf) | [Flise](https://tiles.yr.no/data/boundary2024/5/18/8.pbf) | [Flise](https://tiles.yr.no/data/stadnamn_overrides/5/18/8.pbf) |

| URL / mønster | Formål | Eksempler |
| --- | --- | --- |
| `https://tiles.yr.no/fonts/{skrifttype}/{interval}.pbf` | Skrifttyper til kortet. | [Medium Italic 0–255](https://tiles.yr.no/fonts/NRK%20Sans%20Medium%20Italic/0-255.pbf) · [Medium 0–255](https://tiles.yr.no/fonts/NRK%20Sans%20Medium/0-255.pbf) · [Medium 256–511](https://tiles.yr.no/fonts/NRK%20Sans%20Medium/256-511.pbf) · [Medium 512–767](https://tiles.yr.no/fonts/NRK%20Sans%20Medium/512-767.pbf) |

`{skrifttype}` er det URL-kodede skrifttypenavn, og `{interval}` er det ønskede tegninterval.

## Europæiske og globale datakilder

`/api/european-forecasts?city=aarhus` henter prognoser gennem Open-Meteo, ikke direkte fra institutionerne. Modellerne omfatter [KNMI HARMONIE-AROME Europe](https://open-meteo.com/en/docs/knmi-api), [Met Office Global 10 km](https://open-meteo.com/en/docs/ukmo-api), [ECMWF IFS](https://open-meteo.com/en/docs/ecmwf-api) og ECMWF IFS Open Data (`ecmwf_ifs025`), DWD ICON Global, AICON Global og de regionale ICON Europe, ICON-D2 og ICON-D2 RUC, samt Météo-France Seamless, ARPEGE Europe og ARPEGE World. CHMI ALADIN er også med. ECMWF, Met Office, DWD Global/AICON, Météo-France Seamless/World og ECMWF Open Data er globale dækninger i appen; de regionale DWD-varianter, KNMI og CHMI samt Météo-France ARPEGE Europe er begrænset til deres understøttede område. De regionale modeller vises ikke for Hurghada. DWD ICON Global/AICON anmodes med op til otte dage, ICON Europe fem, ICON-D2 tre og ICON-D2 RUC to; ECMWF IFS og IFS Open Data op til 15 dage; og ARPEGE-varianterne fire UTC-døgn. De enkelte modelløb kan have kortere faktisk prognosehorisont, og manglende værdier bliver ikke udfyldt kunstigt. KNMI er beslægtet med DMI HARMONIE, men ikke nødvendigvis samme modelkørsel. DWD ICON-D2 RUC kan gentage ICON-D2 for samme tidspunkt og måling; identiske værdier deduplikeres i gennemsnittet. Open-Meteo interpolerer nogle tidspunkter og beregner visse felter. Met Office's åbne data er ifølge Open-Meteo cirka fire timer forsinkede. Hver prognose eller fejl vises separat, så de øvrige kilder fortsat fungerer, hvis én fejler.

Météo-Frances `meteofrance_seamless` kombinerer AROME og ARPEGE efter dækning; i Danmark og Hurghada bruges ARPEGE, med op til fire UTC-døgn. `meteofrance_arpege_europe` er den særskilte regionale variant, mens `meteofrance_arpege_world` er den globale variant. CHMI's `chmi_aladin_central_europe_2km` dækker de seks danske byer, men ikke Hurghada. Der anmodes om fire UTC-døgn for at medtage den tilgængelige prognose på op til tre dage; manglende værdier herefter udfyldes ikke. Den regionale model bruges direkte frem for `chmi_aladin_seamless`, der ellers supplerer med ECMWF. Prognoserne gemmes med de øvrige kilder i SQLite og indgår i grafer og historik, efterhånden som de indsamles. Modelvarianter fra samme leverandør (bl.a. DWD, ECMWF og Météo-France) grupperes i gennemsnittet, så flere beslægtede modeller ikke automatisk tæller som flere uafhængige leverandører.

`/api/global-forecasts` henter [NOAA GFS](https://open-meteo.com/en/docs/gfs-api), [Canada GEM](https://open-meteo.com/en/docs/gem-api), [JMA GSM](https://open-meteo.com/en/docs/jma-api) og [CMA GRAPES Global](https://open-meteo.com/en/docs/cma-api) for både Danmark og Hurghada. Der bruges `ncep_gfs_seamless` med op til 16 døgn, `cmc_gem_seamless` med op til 10 døgn, `jma_seamless` med op til 11 døgn og `cma_grapes_global` med op til 10 døgn. CMA leverer native værdier i tretimers intervaller; Open-Meteo kan interpolere til timer. Modellerne gemmes separat i SQLite og indgår i grafer og historik. De er ikke nødvendigvis statistisk uafhængige af andre kilder.

Hver ressource caches i mindst 30 minutter efter hvert afsluttet henteforsøg, også ved fejl, pr. model og by. For ECMWF IFS Open Data, GFS, GEM, JMA og CMA genbruges et vellykket svar i mindst to timer for at begrænse forespørgsler. Samtidige forespørgsler deles. `.env.european-forecast-cache` er persistent og kræver samme delte filsystem, atomiske operationer, korrekte systemtid og forsigtige administratorhåndtering som DMI-cachen beskrevet nedenfor. Cache skjuler ikke brugen. [Open-Meteos brugsvilkår](https://open-meteo.com/en/terms) gælder.

Open-Meteo advarer om, at CMA's åbne datatjeneste har haft driftsproblemer. CMA GRAPES hentes derfor som en isoleret kilde: hvis den er utilgængelig, vises fejlen særskilt, mens de øvrige modeller fortsat bruges.

ECMWF-data, KNMI-data og Open-Meteo er under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Powered by Met Office data: Met Office-data er ifølge [Open-Meteo](https://open-meteo.com/en/docs/ukmo-api) under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); bearbejdelser, herunder beregninger baseret på dem, skal deles under samme eller en kompatibel licens. Data er bearbejdet af Open-Meteo og videre bearbejdet til sammenligning og gennemsnit i appen.

**Øvrige ønskede kilder:** SMHI og belgiske RMI/KMI/IRM er ikke integreret direkte: et egnet tilgængeligt dataset med dokumenteret dansk dækning og tilhørende vilkår er ikke verificeret. [Buienradars gratis data](https://www.buienradar.nl/overbuienradar/gratis-weerdata) er begrænset til ikke-kommerciel brug med kildeangivelse og kræver særlig tilladelse til mobil eller kommerciel brug; koordinatfeedets dækning af Danmark er ikke dokumenteret. [WetterOnlines vilkår](https://www.wetteronline.de/agb) giver ikke generel adgang til at kopiere eller cache data. Appen linker til tjenesterne, men henter ikke deres data. Cache alene giver ikke adgangstilladelse.

## Yr's hjemmeside-data

`/api/yr-site?city=aarhus` henter via backend Yr's prognose, stedoplysninger og varsler. Sol- og måneopgang samt -nedgang vises fra arkiverede kalenderdata i byens lokale tidszone, med hentetidspunkt for hver hændelse. Manglende tider vises som `—`. Indsamleren opdaterer fortsat kalenderarkivet under overholdelse af cachefristerne; visningen henter det ikke selv fra Yr. Kun en gyldig, eksplicit tom varslingsliste vises som et svar uden varsler; øvrige varslingssvar, der ikke kan fortolkes sikkert, vises som utilgængelige. Kontrollér altid aktuelle varsler direkte hos Yr.

Yr's observationssvar arkiveres også, når indsamleren modtager dem. De gemte svar indeholder nærliggende stationer, afstande og observationstider, men enhederne og måleperioderne for felterne er ikke verificeret. Tallene vises derfor ikke som sammenlignelige DMI-målinger. Stationerne ligger ikke nødvendigvis i den valgte by; [Yr beskriver sit stationsvalg her](https://hjelp.yr.no/hc/no/articles/360010436859-Hvordan-vi-velger-m%C3%A5lestasjoner-p%C3%A5-Yr).

Brugeren har oplyst, at der er givet tilladelse til at bruge Yr-data, når der højst hentes én gang hvert tiende minut. Hver ressource caches mindst ti minutter efter afsluttet henteforsøg, også ved fejl, og længere, hvis Yr's `Cache-Control` eller `Expires` angiver det. Tidligere undersøgelser af Aarhus medfører en midlertidig spærring indtil de observerede cachefrister er udløbet. Samtidige forespørgsler deles. `.env.yr-site-cache` er persistent og kræver samme delte filsystem, atomiske operationer, korrekte systemtid og forsigtige administratorhåndtering som DMI-cachen beskrevet nedenfor. Cache skjuler ikke brugen. Eventuel anden drift kræver, at den ansvarlige selv sikrer passende adgang og overholdelse af leverandørens vilkår.

## DMI's hjemmeside-data

`/api/dmi-site?city=aarhus` henter DMI's byprognose, regionaludsigt med soltider og varsler for byen samt observationer og prognose for vandstand ved Aarhus Havn. Vandstand vises i centimeter i forhold til DVR90; automatiske prognoser er ikke officielle varsler. Hvert delresultat har sit eget hentetidspunkt eller en eksplicit fejl. Kun en gyldig tom varslingsliste vises som et svar uden varsler. Siden opdaterer ikke disse data automatisk; kontrollér altid aktuelle varsler direkte hos DMI.

For Hurghada leverer DMI's sted-API byprognose, soltider og varsler, men ikke en regionaludsigt. Soltider og hentetidspunkter vises i byens lokale tidszone.

Hver DMI-ressource caches i mindst ti minutter efter afsluttet henteforsøg, også ved fejl. Cacheindhold, status og den udfyldte forespørgsels-URL gemmes i `cache.sqlite` i `.env.dmi-site-cache`; URL-parametre, der indeholder nøgler eller tokens, redigeres. Cacheposter bevares i 30 dage. Samtidige forespørgsler deles, og SQLite koordinerer serverprocesser med en separat lås pr. ressource. Ved drift på separate servere eller containere skal mappen derfor være persistent og delt på et filsystem med fungerende SQLite-låsning; ellers gælder begrænsningen ikke på tværs af dem. Samme mekanisme bruges også til Yr, klimadata og indsamlerens jobcache. Korrekt systemtid er nødvendig, og cachen eller `*.lock.sqlite`-filerne må ikke slettes eller ændres under drift.

Indsamleren gemmer også DMI's landsudsigt, UV-feeds, koordinatprognose, vandstandsdata for station 20676 og de øvrige observerede varslingsendpoints i råarkivet med udfyldte forespørgsels-URL'er; rå JSON-data beholdes i 30 dage. Byprognoserne fra NinJo roteres med 20 separate lokationer pr. runde, så de 491 ekstra lokationer fra de observerede DMI-kald gennemløbes over cirka seks til syv timer. DMI's GIF-billeder gemmes efter deres faktiske filsignatur, også når DMI fejlagtigt angiver PNG som indholdstype.

SQLite frigiver ressourcelåsen ved processtop, også ved nedbrud. En afbrudt skrivning eller en ugyldig cachepost stopper dog stadig nye kald til den berørte ressource frem for at risikere for hyppige forespørgsler. Ældre JSON-cachefiler importeres til SQLite, når de kan valideres. Ukendte leverandørfrister og efterladte `*.lock`-mapper fra tidligere versioner kræver administratorundersøgelse; de fjernes ikke automatisk. Stop alle ældre serverprocesser før opdatering, da de gamle og nye låse ikke koordinerer med hinanden. Bevar cachedata, og genoptag først efter sikker afklaring af leverandørens frister; ventetid alene dokumenterer ikke en ukendt frist. DMI's hjemmeside-data kræver en passende aftale med DMI; cache skjuler ikke brugen.

Kør testene med `npm test`.
