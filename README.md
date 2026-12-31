# Rising Radar

Roj navi launch thayeli (90 divas ni andar) ane top chart ma aaveli games/apps shodhe che. API key ke paid service ni jarur nathi.

## Setup (ek j vaar)

1. github.com par free account banavo. **New repository** > naam `rising-radar` > **Public** > Create.
2. **uploading an existing file** par click karo. ZIP unzip karine `index.html`, `scan.mjs`, `package.json`, `README.md` upload karo > **Commit changes**.
3. **Add file > Create new file**. Naam ma exact lakho: `.github/workflows/scan.yml`. `scan.yml` no badho text paste karo > **Commit changes**.
4. **Settings > Pages > Source** ma **GitHub Actions** select karo.
5. **Actions > Daily scan > Run workflow**. Pehlo scan lamba samay sudhi chali shake.
6. Puru thay pachi dashboard: `https://yagneshdhameliya001.github.io/rising-radar/`

Pachi roj savare aapmele update thashe. Repository **Public** rakhjo, jethi GitHub Actions ane Pages free rahe.

## Badlav

`scan.mjs` na `CONFIG` ma desho (`countries`) ane launch na divas (`maxAgeDays`) badli shakay. 90 thi vadhare divas karo to `index.html` na "Launched in" ma pan option umero.

## Samajva jevu

- Google Play no data unofficial library thi aave che. Google page badle ke request block kare to scan atki shake; `google-play-scraper` nu version update karvu pade.
- Automated access store na terms ma mana hoi shake. Personal research mate ochha request sathe vapro.
- "Offline" label store na description ane permissions par thi andaj che. Airplane mode ma test karjo.
- "Latest daily gain" bija scan pachi dekhay che.
- Computer par chalavva: Node.js 22, pachi `npm install` ane `npm run scan`.
