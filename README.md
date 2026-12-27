# Commons

Open projects built on public data. Started by cyberpfunk, using 0asys.

## First project: Where help needs a map

Shows current disasters, the hospitals OpenStreetMap knows within 50 km, and the volunteer mapping projects nearby. A gap on the map is something a volunteer can fill in on OpenStreetMap.

**Not for emergency use.** The data can be late, incomplete or wrong. "0 hospitals" means none are recorded on OpenStreetMap, not that there are none.

## What is here

| File | What it is |
|---|---|
| `commons.db` | SQLite database with everything collected |
| `collect.mjs` | The collector: Node 22.13 or newer, no packages |
| `data/latest.json` | The current data in the short form the map reads |
| `data/*.csv` | The same data as plain tables, listed below |
| `index.html` | The map |
| `wrangler.jsonc` | Puts the map online with Cloudflare |
| `globe.jpg`, `globe-height.png` | Picture and heights for the globe |
| `.github/workflows/collect.yml` | Can run the collector on GitHub. Switched off for now: the maintainer runs it every six hours and pushes the result here |

Run it yourself with `node collect.mjs`. To see the map, serve the folder with any local web server and open `index.html`.

## Files you can load straight away

Each address stays the same and always gives the newest data. No account is needed.

| File | Contents |
|---|---|
| [past-disasters.csv](https://raw.githubusercontent.com/0asys-substrate/commons/main/data/past-disasters.csv) | Disasters since 2001, from GDACS |
| [flood-rain.csv](https://raw.githubusercontent.com/0asys-substrate/commons/main/data/flood-rain.csv) | Rain each day from 30 days before a flood to a week after. Being filled in, current and serious floods first |
| [events-now.csv](https://raw.githubusercontent.com/0asys-substrate/commons/main/data/events-now.csv) | Current events |
| [earthquakes.csv](https://raw.githubusercontent.com/0asys-substrate/commons/main/data/earthquakes.csv) | Earthquakes of magnitude 4.5 and up |
| [hospitals.csv](https://raw.githubusercontent.com/0asys-substrate/commons/main/data/hospitals.csv) | Hospitals within 50 km of an event, and which facts are filled in |
| [mapping-projects.csv](https://raw.githubusercontent.com/0asys-substrate/commons/main/data/mapping-projects.csv) | Volunteer mapping projects |

In Google Sheets: `=IMPORTDATA("address")`. In Python: `pandas.read_csv("address")`. In R: `read.csv("address")`.

## Tables

| Table | Contents |
|---|---|
| `event` | Disasters and active volcanoes, with when each began |
| `event_change` | Every change of an event's alert level or severity, from 27 December 2026 |
| `past_event` | Disasters since 2001 |
| `flood_rain` | Rain before each flood, day by day, and the usual amount for serious and recent ones |
| `past_year` | Which past years have been collected |
| `quake` | Earthquakes of magnitude 4.5 and up, kept for one year |
| `project` | Volunteer mapping projects |
| `hospital`, `hospital_check` | Hospitals within 50 km of an event, and when each place was checked |
| `weather` | Latest weather at the checked places |
| `run` | Whether each source answered on each run |

Hospitals are looked up for at most four places per run, because the OpenStreetMap query server is run by volunteers.

## Research use

The map is at https://commons.0asys.com. It has a 90-day timeline, and each place lists what else happened within 300 km. Events, earthquakes and each place's surroundings can be downloaded there as CSV.

- Close in place and time doesn't mean one event caused the other.
- Past disasters come from the GDACS archive. It starts at a different year for each kind, and later years are reported more fully, so more records don't have to mean more disasters.
- Left out of the past list: earthquakes with a green alert (they are in the earthquakes file, for the last months) and wildfires with a green alert (one to two thousand a month).
- Floods, wildfires and droughts are one point each, at the middle of the area they cover.
- GDACS can date a flood a few days before its heaviest rain, so the rain file covers the week after as well. The rain comes from a weather model, at one point in the middle of the flooded area. Rain upstream, melting snow and dam failures don't show, and short cloudbursts can be missed. "Usual" is the average of the same dates in the five years before.
- The earthquake record starts 90 days before collection began, in late September 2026.
- Only earthquakes of magnitude 4.5 and up are included.

## Sources

Each source keeps its own terms. Check them before you reuse the data.

| Source | Used for |
|---|---|
| [GDACS](https://www.gdacs.org) | Disaster alerts |
| [NASA EONET](https://eonet.gsfc.nasa.gov) | Active volcanoes |
| [USGS](https://earthquake.usgs.gov) | Earthquakes |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Hospitals. © OpenStreetMap contributors, available under the Open Database License |
| [HOT Tasking Manager](https://tasks.hotosm.org) | Volunteer mapping projects |
| [Open-Meteo](https://open-meteo.com) | Weather, rain before floods, and place search from [GeoNames](https://www.geonames.org) |
| [EOX](https://s2maps.eu) | Map and satellite tiles. Sentinel-2 cloudless 2016, contains modified Copernicus Sentinel data 2016 |
| [NASA Blue Marble](https://visibleearth.nasa.gov/collection/1484/blue-marble) | Picture on the globe |
| [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | Heights and sea floor, from SRTM, GMTED2010, ETOPO1 and other public surveys |

## Help out

See [CONTRIBUTING.md](CONTRIBUTING.md). Most of it needs no code.

## Licence

The code is under the [MIT licence](LICENSE). The collected data is not: it keeps the terms of each source above, and the hospital data stays under the Open Database License.
