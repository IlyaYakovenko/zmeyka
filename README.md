# Zmeyka для Battlesnake

Zmeyka выбирает ходы перебором одновременных действий и оценкой территории, мобильности, длины и доступности еды. Дуэли, Standard, Royale и Constrictor обслуживает один процесс. В Royale оценка учитывает опасные клетки. В Constrictor она учитывает рост и чередование клеток на шахматной раскраске.

## Быстрый старт

Требуется Node.js 24 или новее. Для запуска достаточно одной команды из корня репозитория.

```sh
node src/server.mjs
```

Адрес по умолчанию — `http://127.0.0.1:8080`. Переменная `PORT` меняет порт. Для контейнера по умолчанию используется профиль `sandbox` с более коротким поиском.

## Проверка

```sh
npm test
node scripts/lab.mjs smoke
node scripts/lab.mjs tune
node scripts/lab.mjs bench
```

На Linux запустите замер через `taskset -c <разрешённое ядро> node scripts/lab.mjs bench`. На Windows ограничьте запускающий PowerShell одним ядром перед командой Node.js.

```powershell
$benchProcess = Get-Process -Id $PID
$benchMask = $benchProcess.ProcessorAffinity.ToInt64()
$benchProcess.ProcessorAffinity = [IntPtr]($benchMask -band (-$benchMask))
node scripts/lab.mjs bench
```

По умолчанию замер использует обычный локальный профиль. Для замера контейнерного профиля установите `SEARCH_PROFILE=sandbox`. На одном ядре локальный профиль показал p99 229,7 мс и максимум 286,1 мс. У профиля `sandbox` p99 составил 122 мс, максимум — 162,2 мс. На каждый профиль пришлось по 400 запросов. В сериях по четыре параллельных запроса использовались начальные позиции и позиции с длинными телами.

Команды `smoke` и `tune` используют локальную симуляцию и встроенные стратегии. Подбор параметров рекомендует улучшение только при положительном результате на отложенных дуэлях и отсутствии ухудшения в двух дополнительных режимах.

Команда `node scripts/lab.mjs tournament` сравнивает четыре профиля в попарных дуэлях. Каждая пара играет на одинаковых начальных полях со сменой стартовых сторон. Бюджет поиска совпадает с опубликованным Worker.

- **PITON** использует исходную оценку.
- **PITON Hunt** активнее ищет еду и набирает длину.
- **PITON Control** отдаёт приоритет доступному пространству и запасным выходам.
- **PITON Press** предпочитает позиции, в которых у соперника мало вариантов продолжения.

Для проверки по реальным правилам загрузите [официальный Battlesnake CLI](https://github.com/BattlesnakeOfficial/rules/releases/tag/v1.2.3), запустите Zmeyka и укажите адрес соперника.

```powershell
./scripts/duels.ps1 -Cli 'C:/tools/battlesnake.exe' -Opponent 'http://127.0.0.1:8081'
```

Скрипт проводит 11 матчей, чередует порядок змей и возвращает код успеха при числе побед строго больше числа поражений. В Linux и macOS один матч можно запустить напрямую.

```sh
battlesnake play --width 11 --height 11 --gametype standard --map standard --timeout 500 --seed 9100 --name Zmeyka --url http://127.0.0.1:8080 --name Opponent --url http://127.0.0.1:8081
```

## Бесплатное развёртывание

- **Northflank Sandbox.** Подключите репозиторий к комбинированному сервису, выберите сборку из корневого `Dockerfile` и откройте публичный порт HTTP 8080. Для проверки готовности используйте путь `/health`. HTTPS завершает Northflank.
- **Cloudflare Workers Free.** Используйте `npx wrangler login` и `npx wrangler deploy` в корне проекта. Конфигурация публикует Worker на `workers.dev`. У Workers на запрос отдельный CPU-лимит, поэтому этот вариант использует меньший бюджет поиска.

До регистрации проверьте, что `GET /` возвращает метаданные змейки, и запустите `node scripts/lab.mjs bench https://ВАШ-АДРЕС`. После регистрации в [Battlesnake Arena](https://arena.battlesnake.com/) добавьте змейку в Duels, Standard, Royale и Constrictor. Проверьте первые матчи на таймауты.
