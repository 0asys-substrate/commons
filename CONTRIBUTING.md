# How to help

You don't have to write code. Pick what suits you. If you would rather give money, [Donate](https://commons.0asys.com/#donate) links to relief and mapping organisations; no money passes through this project.

| What | You need | Where |
|---|---|---|
| Trace buildings and roads from satellite pictures | A computer and a free OpenStreetMap account | [Contribute](https://commons.0asys.com/#help) lists the projects nearest to today's disasters |
| Fill in a hospital's phone, beds or emergency care | To know the place, or the hospital's own website, and a free OpenStreetMap account | Open a place on [the map](https://commons.0asys.com) and choose Edit beside the hospital |
| Suggest a public source | The link, and a free GitHub account | [Suggest data](https://github.com/0asys-substrate/commons/issues/new?template=suggest-data.yml) |
| Report a mistake | A free GitHub account | [Report a mistake](https://github.com/0asys-substrate/commons/issues/new?template=report-mistake.yml) |
| Work on the code | Node 22.13 or newer | Below |

On OpenStreetMap, don't guess and don't copy from other maps.

## Run it on your computer

1. Clone the repo. There is nothing to install.
2. Serve the folder with any local web server and open `index.html`. The data in the repo is enough to work on the map.
3. Only if you are changing the collector: `node collect.mjs`. It asks the real sources, so don't run it in a loop.

## Where things are

- `collect.mjs` asks each source, saves to `commons.db`, then writes the files in `data/`. Each source is its own `collect('name', ...)` block. When one fails, the others carry on.
- `index.html` is the whole page. It reads `data/latest.json` and `data/past-disasters.csv`.

## What is needed next

- Dry days before each fire. The Open-Meteo archive has them, and `collect.mjs` already does the same for rain before floods.
- A longer earthquake record, so that "more than usual" can be measured.
- Dated copies of the database that researchers can cite.
- Hospitals around past disasters, without putting more load on the OpenStreetMap query server.

## Adding a source

- It must be public, free to use, and need no key or account.
- Ask as little as you can: once per run, with pauses, and stop when it says "too many requests".
- Check every value before saving it. Leave out a record you can't trust, and count it in the `run` table.
- Add the source and its terms to the README and to the list on the page.

## Sending a change

Open a pull request that says what changed and how you checked it. Keep it to one thing. Code is under the [MIT licence](LICENSE).
