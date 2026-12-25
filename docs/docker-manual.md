# Docker-manual til Vejr

Denne manual beskriver den eksisterende opsætning til en agent, der skal installere eller drive Vejr med Docker Compose. Kør kommandoerne fra projektets rodmappe. Kontrollér altid de aktuelle filer `compose.yaml` og `Dockerfile`, hvis manualen og opsætningen er blevet ændret uafhængigt af hinanden.

## Krav og opbygning

- En vært med Docker Engine, Docker Compose-pluginet og internetadgang til at hente baseimage, npm-pakker og vejrdata. Browseren skal desuden kunne tilgå visse eksterne kort- og billedtjenester.
- Tilstrækkelig vedvarende diskplads. Rå vejrdata gemmes normalt i 30 dage og kan fylde adskillige snese GB; SQLite-filen bliver ikke nødvendigvis mindre ved automatisk oprydning. Overvåg pladsforbruget.
- `compose.yaml`, `Dockerfile`, `package.json`, `package-lock.json`, `vite.config.js` og `src/` skal være til stede i projektkopien.

Compose starter én service, `weather`. Docker bygger SvelteKit-applikationen med Node.js 24 og starter dens Node-adapter på `0.0.0.0:3000` inde i containeren. Runtime-containeren kører som brugeren `node` (UID/GID 1000), med `/data` som arbejdsmappe og en navngiven volume monteret dér. En separat databasecontainer, PHP-server og cron-job er ikke en del af opsætningen. De ældre PHP-filer er ikke produktionsappen.

Kør kun én instans af servicen, så den automatiske indsamling ikke duplikeres. Indsamlingen starter ved serverstart og fortsætter, selv om ingen har siden åben.

## Start og kontrol

```sh
docker compose config
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 weather
```

Åbn `http://localhost:3000/` på Docker-værten. Standardbindingen er kun `127.0.0.1:3000` på værten; containerens port er altid 3000 i den eksisterende Compose-konfiguration. Hvis Docker-værten er en anden maskine, skal adgang ske via en reverse proxy, en sikker tunnel eller en bevidst ændret netværksbinding.

Kontrollér både, at siden svarer, og at loggen ikke viser vedvarende indsamlings- eller lagringsfejl. Et HTTP-svar alene beviser ikke, at alle eksterne datakilder eller den automatiske indsamling fungerer. Et nyt, tomt volumen indeholder ingen historik, og indsamling af kort og målinger kan tage tid; leverandørfejl eller manglende data kan også give huller.

Følg loggen med `docker compose logs -f weather`; afslut logvisningen med Ctrl+C. For at opdatere efter ændringer i projektet køres `docker compose up -d --build` igen. `docker compose down` stopper og fjerner containeren, men beholder som udgangspunkt volumenet.

Ved SIGTERM og SIGINT stopper indsamleren planlægning af nye jobs og afventer
aktive jobs og snapshots. Længere DMI- og Yr-indsamlinger stopper mellem
forespørgsler; allerede påbegyndte kald får mulighed for at afslutte og gemme
cachetilstand. Compose giver containeren to minutter. Værten og Dockers
systemd-service skal også tillade mindst denne tid. En fastlåst forespørgsel,
en kortere værtsfrist eller strømsvigt kan stadig efterlade låse; kontrollér
status og logs efter nedlukning og følg proceduren for efterladte låse.

## Konfiguration

Compose læser disse valgfrie variabler fra shellmiljøet eller en `.env`-fil i projektmappen:

| Variabel | Standard | Betydning |
| --- | --- | --- |
| `VEJR_BIND_ADDRESS` | `127.0.0.1` | Værtens IP-adresse til portbindingen. `0.0.0.0` eksponerer porten på alle IPv4-netværksinterfaces. |
| `VEJR_PORT` | `3000` | Værtens port; porten inde i containeren er stadig 3000. |
| `ORIGIN` | Ikke sat | Appens præcise eksterne origin, f.eks. `https://vejr.example.dk`, når den tilgås via en offentlig reverse proxy. |
| `WEATHER_COLLECTION_ENABLED` | Ikke sat; indsamling aktiv | Den præcise værdi `0` slår automatisk indsamling fra. Oprydning fortsætter, og sideforespørgsler kan stadig gemme historik. |

Eksempel på `.env` ved en lokal reverse proxy:

```dotenv
VEJR_BIND_ADDRESS=127.0.0.1
VEJR_PORT=3000
ORIGIN=https://vejr.example.dk
```

Erstat origin med den faktiske adresse, inklusive `http` eller `https` og eventuel ikke-standardport, men uden sti. Konfigurér reverse proxy, TLS og firewall separat; de følger ikke med Compose-filen. Undlad at eksponere porten på netværket uden at have taget stilling til adgangsbeskyttelse. Efter ændringer anvendes konfigurationen med `docker compose up -d`; brug `docker compose config` til at kontrollere de opløste værdier.

## Data, backup og flytning

Volumenet `weather-data` monteres på `/data`. Compose giver normalt det faktiske volumen et projektnavn som præfiks; kontrollér det med `docker compose config`, især hvis projektmappen eller Compose-projektnavnet ændres. Et andet projektnavn kan give et nyt, tomt volumen.

Data placeres relativt til `/data`, blandt andet:

- `.env.forecast-history/history.sqlite`: historik, komplette rå JSON-svar og udfyldte, følsomme URL-parametre redigeret fra forespørgsels-URL'er; rådata beholdes i 30 dage.
- `.env.dmi-site-cache/cache.sqlite`, `.env.yr-site-cache/cache.sqlite` og de øvrige `.env.*`-mapper: SQLite-cache med cacheposter og indsamlingsstatus.
- `.env.dmi-radar-frames/`, `.env.dmi-satellite-frames/`, `.env.dmi-wms-frames/` og `.env.dmi-map-images/`: SQLite-arkiver med DMI-radar-, satellit-, WMS- og kortbilleder, som beholdes i 24 timer.
- `.env.met-cache/`: MET Norways direkte JSON-prognoser og radarbillede; delt, persistent cache og fillåse.
- `.env.rainviewer-tiles/tiles.sqlite`: efterspurgte RainViewer-kortfliser i en begrænset cache.
- Øvrige `.env.*`-mapper: persistente caches og koordinering af indsamlingsjob.

Disse mapper er applikationsdata, ikke miljøvariabelfiler. Eksisterende lokale data importeres ikke automatisk til Docker-volumenet. Ved flytning skal relevante databasefiler **og** cachemapper flyttes sammen med en konsistent backup og være tilgængelige for UID/GID 1000. Kontrollér ejerskab og rettigheder før opstart; overskriv ikke eksisterende data uden først at sikre dem.

### Offline backup og gendannelsestest

Stop **alle** processer, der skriver til volumenet, inklusive indsamling og manuelle bagudindlæsninger. Brug ikke en filkopi af en aktiv SQLite-database. Kontrollér det faktiske volumen med `docker inspect` på Compose-containerens mounts. Følgende Linux-shell-eksempel bruger en eksisterende backupmappe uden for datavolumenet og overskriver ikke en eksisterende backup:

```sh
set -eu
docker compose stop weather
docker inspect "$(docker compose ps -aq weather)" --format '{{json .Mounts}}'
VOLUME='indsæt-det-faktiske-volumennavn'
BACKUP_DIR='/absolut/sti/til/backup'
docker volume inspect "$VOLUME" >/dev/null
test -d "$BACKUP_DIR"
test ! -e "$BACKUP_DIR/vejr-data.tar"
docker run --rm --user 0:0 \
  --mount "type=volume,src=$VOLUME,dst=/data,readonly" \
  --mount "type=bind,src=$BACKUP_DIR,dst=/backup" \
  --entrypoint tar node:24-bookworm-slim -cpf /backup/vejr-data.tar -C /data .
```

Kør kommandoerne med fejlkontrol, og fortsæt ikke efter en fejl. Kontrollér arkivet og gendan det til et **nyt**, tomt testvolumen, aldrig oven i det eksisterende:

```sh
RESTORE_VOLUME="$(docker volume create)"
echo "$RESTORE_VOLUME"
docker run --rm --user 0:0 \
  --mount "type=bind,src=$BACKUP_DIR,dst=/backup,readonly" \
  --entrypoint tar node:24-bookworm-slim -tf /backup/vejr-data.tar
docker run --rm --user 0:0 \
  --mount "type=volume,src=$RESTORE_VOLUME,dst=/data" \
  --mount "type=bind,src=$BACKUP_DIR,dst=/backup,readonly" \
  --entrypoint tar node:24-bookworm-slim -xpf /backup/vejr-data.tar -C /data
docker run --rm --user 0:0 \
  --mount "type=volume,src=$RESTORE_VOLUME,dst=/data,readonly" \
  --entrypoint node node:24-bookworm-slim -e '
const fs = require("node:fs"), path = require("node:path"), { DatabaseSync } = require("node:sqlite");
function check(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) check(file);
    else if (entry.isFile() && file.endsWith(".sqlite")) {
      const db = new DatabaseSync(file, { readOnly: true });
      const result = db.prepare("PRAGMA integrity_check").all();
      db.close();
      if (result.length !== 1 || result[0].integrity_check !== "ok") throw new Error(file + ": integrity check failed");
      console.log(file + ": ok");
    }
  }
}
check("/data");
'
```

Kontrollér også, at de forventede databaser og cachemapper findes, og afprøv appen med testvolumenet, før backupen betragtes som brugbar. En tom backup kan ellers bestå integritetskontrollen. Bevar testvolumenets navn, til resultatet er verificeret. Start derefter den oprindelige service igen med `docker compose start weather`. Gendannelse i produktion kræver et bevidst skift til det nye volumen og kontrol af ejerskab for UID/GID 1000; overskriv ikke originale data. Opbevar backup på et separat medie med tilstrækkelig plads.

Ved opgradering fra JSON-baserede DMI-/indsamlingscaches til SQLite må en
ældre image ikke blot genstartes på det opgraderede volumen: den kan overse
nyere cacheposter og leverandørfrister. Bevar både backup og aktuelle data,
og gennemfør kun rollback eller fornyet opgradering efter en manuel,
databevidst afstemning. Modstridende JSON- og SQLite-poster blokerer kaldet,
indtil de er undersøgt. Cacheposter med aktive frister og afbrudte eller
ugyldige tilstande slettes ikke af den almindelige cacheoprydning.

`docker compose down -v` sletter Compose-volumenet og dermed de gemte data: brug ikke kommandoen uden udtrykkelig accept og en verificeret backup.

Kommandoen `npm run backfill:dmi` er ikke installeret i produktionscontaineren. Bagudindlæsning kræver en kildekopi med adgang til den ønskede database; se projektets README før brug. Undgå samtidig almindelig indsamling, hvis DMI-forespørgslerne skal køre sekventielt.

## Drift og fejlsøgning

- **Porten er optaget eller siden kan ikke nås:** Kontrollér `docker compose ps`, binding og `VEJR_PORT` med `docker compose config`, samt reverse proxy og firewall. Ændr værtsporten, ikke containerporten.
- **Containeren genstarter eller data kan ikke gemmes:** Undersøg `docker compose logs --tail=100 weather`, ledig diskplads og rettigheder til `/data`. Servicen har `restart: unless-stopped`; genstart er ikke det samme som en fungerende applikation.
- **Manglende eller gamle data:** Kontrollér loggen, udgående internetforbindelse og leverandørernes tilgængelighed. Historik opbygges over tid, og indsamling sker ikke, mens serveren er stoppet. `WEATHER_COLLECTION_ENABLED=0` deaktiverer indsamlingen.
- **Open-Meteo HTTP 429:** Modeller og byer deler en pause i `.env.open-meteo-cache/cache.sqlite`. Pausen er mindst én time, øges ved gentagne afvisninger og respekterer en gyldig `Retry-After`. En ugyldig frist blokerer nye kald, indtil en administrator har undersøgt leverandørens svar og cachetilstanden. Bevar cachefilen og omgå ikke pausen. Friske cachesvar kan stadig bruges; løsningen garanterer ikke, at forbruget er inden for leverandørens kvote.
- **Diskplads:** Driftsoverblikket og `/api/collection-status` viser ledig plads og den aktuelle grænse. Rå JSON-svar og deres URL'er beholdes altid i 30 dage; når pladsen både er under 5 GiB og under 10 %, reduceres kun den bearbejdede observations- og prognosehistorik til 14 dage. Billeder fjernes efter 24 timer. Manglende diskmåling stopper oprydningen og logges. SQLite genbruger typisk slettede sider internt, men frigiver dem ikke nødvendigvis til filsystemet; frigør selv plads og kontrollér loggen.
- **Låst indsamling:** SQLite-låse er pr. ressource og frigives ved processtop. Efterladte JSON-cachefiler og `.lock`-mapper fra ældre versioner kan ryddes efter standsning af alle serverprocesser, migrering af gyldige cacheposter og sikker afklaring af leverandørfrister. Den aktive installations gamle DMI-JSON-cachefiler, tomme låsemapper og afbrudte legacy-radarpost er ryddet med administratorens tilladelse; databasearkiver og moderne cooldown-poster er bevaret. Slet ikke `*.lock.sqlite`-filer eller aktive cachedata under drift.
- **Billeder mangler eller animationen er kort:** Billedindsamlingen har højst to samtidige ressourcer, radar tidligt i køen og separate vedvarende låse. Satellit og WMS henter højst 24 manglende billeder pr. lag pr. runde, nyere observationer først; efterfølgende runder fortsætter tidsserien uden genhentning. WMS-prognoser omfatter alle annoncerede tider for den aktuelle modelkørsel. Runder forsøges mindst hvert 15. minut uafhængigt af den almindelige vejrindsamling, men en lang billedrunde skal først afsluttes. Kontrollér `/api/collection-status` og `docker compose logs --tail=100 weather`. Siden viser vellykkede lokale billeder løbende og bevarer afspilningspositionen ved minutvis opdatering. Det kan tage flere runder at nå DMI's fulde serie, og upstream-fejl eller DMI's begrænsede tidsvindue kan give huller. Billeder udløber efter 24 timer.
- **Leverandørvilkår og MET-cache:** Før første MET-forespørgsel skal en ansvarlig person læse, forstå og acceptere [MET Norways brugsvilkår](https://api.met.no/doc/TermsOfService). Direkte MET-JSON og radar genbruger cachede svar indtil HTTP `Expires` og genvaliderer derefter med `If-Modified-Since`, hvis `Last-Modified` findes; uden en senere `Expires` er minimumsintervallerne 30 minutter for prognoser og 5 minutter for radar. Cachemappen `.env.met-cache` skal bevares i det delte, vedvarende volumen ved genstart og ved flere processer. Brug et filsystem med fungerende SQLite-låsning. Efter et afbrudt kald med sikkert registrerede, gyldige headers ventes mindst 30 minutter fra kaldets start og til eventuelle gemte `Expires`- eller `Retry-After`-tidspunkter. Timeout eller nedbrud før sikker registrering af headers samt ugyldige fristheaders blokerer ressourcen uden automatisk genforsøg, også efter genstart; manglende headers i et fuldt registreret svar er tilladt. Ved opgradering skal alle ældre versioner stoppes; gamle `in-progress`- og `cooldown`-tilstande har ikke sikker dokumentation for fristerne og kræver administratorgennemgang, ligesom gamle blokerede tilstande og efterladte `.lock`-mapper. Bevar cachedata, og genoptag først efter manuel undersøgelse og sikker afklaring af leverandørens frister; ventetid alene dokumenterer ikke en ukendt frist. SQLite-låsene frigives automatisk ved nedbrud. Cachefejl følger endpointets eksisterende fejlsvar. MET Nordic via Open-Meteo benytter sin separate Open-Meteo-cache. Kontrollér også vilkårene for øvrige tjenester inden drift.
