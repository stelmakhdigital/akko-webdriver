# PROTOCOL — Akko 5075 V5 TMR (Rongyuan RY5088)

## Транспорт (подтверждён на живом железе 2026-12-21)
- USB `38ee:0001` "Akko Keyboard", 3 интерфейса, все IN-эндпоинты 64B @1ms (8K family).
- **Config-канал = interface 2 / hidraw2**: usage page 0xFFFF, usage 0x02,
  FEATURE report **без report ID, ровно 64 байта** (data 0x81-0x3F... = 64).
  - отправка: `ioctl(HIDIOCSFEATURE, buf64)` — buffer 64, БЕЗ id-байта;
  - ответ:    `ioctl(HIDIOCGFEATURE, buf65)` — buf[0]=0, buf[1..64]=данные.
    (GET с 64 байтами → EOVERFLOW; только 65!)
- hidraw0 — boot keyboard; hidraw1 — composite (consumer/мышь) + вендорный
  input report ID 0x05 (31 байт, usage 0xFF00/usage 0xFFFF) — живой ход клавиши,
  раскладка подтверждена (секция «Живой ход» ниже).

## Идентификация
- Запрос: `[0]=0x8F (GET_INFOR), [7]=checksum(BIT7)`.
- Ответ (64B): `[0]=0x8F`, `[1..4]=u32le model_id`, далее версия/прочее.
- **Наш capture**: sent `8f00000000000070` → resp `00 8f d80e0000 00000000 12 05 00...`
  model_id = 0x0ED8 = **3800** = `ry5088_akko_5075_us_tmr_3m_8k_8k_ry1049es` ("5075 V5 HE TMR").
- bytes[10..11] = 0x12 0x05 — вероятно версия прошивки (18.5?) — уточнить.

## Чексуммы (из web-драйвера Rongyuan; CheckSumType BIT7=0, BIT8=1, NONE=2)
BIT7: d[7] = 0xFF - sum(d[0..6]); BIT8: d[8] = 0xFF - sum(d[0..7]).
Web-драйвер шлёт BIT7 для GET-команд (подтверждено GET_INFOR: d[7]=0x70).

## Команды (выдержка; полная таблица 133 команды в таблице ниже)
SET (even) / GET (=SET|0x80 или +0x80):
0x02 RESET, 0x05 PROFILE, 0x06 KBOPTION, 0x07 LEDPARAM, 0x08 SLEDPARAM,
0x09 KEYMATRIX, 0x0A KEYENABLE, 0x0B MACRO, 0x0C USERPIC, 0x10 FN,
0x11 DEBOUNCE, 0x12 SLEEPTIME, 0x13 KEYMATRIX_SIMPLE, 0x15 FN_SIMPLE,
0x16 MACRO_SIMPLE,
**магнитные**: 0x1A MAGNETISM_MODE, 0x1B MAGNETISM_REPOR(T), 0x1C MAGNETISM_CAL,
0x1D KEY_MAGNETISM_MODE, 0x1E MAGNETISM_CAL(MAX), 0x1F MAGNETISM_FAST,
0x65 MAGNETISM_BY_ARR; GET: 0x9C CAL, 0x9D KEY_MAGNETISM_MODE, 0x9E CALMAX,
0x9F FAST, 0xE5 MAGNETISM_BY_ARR.
**bootloader/OTA**: 0x30 OLED_BOOT, 0x31 OLED_BOOTSTART, 0x40 MLED_BOOTLOADER,
0x43 NORDIC_BOOT, 0x44 NORDIC_BOOTSTART, 0x7F SET_BOOTLOADER; GET 0xC3/0xC4/0xC5 NORDIC_*.
Полная таблица: research/commands.tsv (133).

## Команда-конструктор паттерн (из web-драйвера)
1. buf = alloc(64); buf[0]=CMD; поля u8/u16le по офсетам;
2. sendFeature(buf, checksum=BIT7|BIT8|NONE);
3. readRawFeatureCmd(100) — перечитать до непустого ответа (retry до 10 раз),
   ответы-дубли отбрасывать (как в akko-cloud для 2.4G).

## Артефакты
- research/webdrivers/ry/main.pretty.js — полный web-драйвер Rongyuan (читаемый);
  константы FEA_CMD_* в строках ~571939-572072; построители команд вокруг них.
- research/akko-cloud-v4/app — десктоп Akko Cloud v4 (grpc-web :3814, Rust-хелпер common_hid_rs).
- hid_desc_raw.txt, akko_fp.txt — дескрипторы.

## Магнитные per-key параметры (GET 0xE5 / SET 0x65 MAGNETISM_BY_ARR)
- Запрос: `[0xE5, PARAM, 1, page]` BIT7. Ответ: **чистый u16le-массив 32 значений**,
  без заголовка/ЧКЗ.
- Единица **0.005 мм — ПОДТВЕРЖДЕНА официально** (round-trip 2026-12-22 + алгоритм
  official app): версия прошивки = `d[7] | d[8]<<8` (GET_INFOR) = 1298 у нашей клавиатуры;
  шаг-множитель приложения: `v<768→10, 768..1279→100, >=1280→200`
  (research/akko-cloud-v4/app/dist/js/295b1b1f.js, `get磁轴行程步进倍数`).
  400 raw = 2.00 мм UI × 200. UI-значение = raw / 200 для этой прошивки.
- PARAM (Wf): 0 TRIGGER(актуация), 1 RELEASE, 2 RT_TRIGGER, 3 RT_RELEASE,
  4 DYN_START, 5 MT_HOLD, 6 DEADZONE, 7 KEYMODE, 8 DYN_FLAG, 9 SNAP.
- Дефолты с железа: trigger/release=400 (2.00 мм), RT-параметры=20 (0.10 мм),
  deadzone=20 (0.10 мм; official формула `UI*10-1` для v<768 — для v>=1280 проверить),
  SNAP=0xffff, MT_HOLD/KEYMODE/DYN_FLAG — пустой ответ (нулевые значения).
- Векторы: research/captures/MAG_{TRIGGER,RT_TRIGGER,SNAP}_p{0,1}.hex,
  RT_TRIGGER_SNAP.json (полный снапшот param 2, 4 страницы).
- pages: на живом железе валидны p0..p3 (128 слотов), p4+ возвращают неактуальный буфер — читать ровно 4.
- GET_KEYMATRIX [0x89,profile,page]: ответ = только заголовок-эхо, данные нулевые — лэйаут данных
  НЕ известен.
- **SET 0x65 — ФОРМАТ ПОДТВЕРЖДЁН ЖИВОМ (round-trip 2026-12-22):**
  кадр 64B = `[0x65, PARAM, 1, page, last, 0, 0, CKZ(BIT7)] + 56B данных (u16le × 28)`,
  byte offset = page*56. **WRITE-страницы 28 слотов (56B), READ-страницы 32 слота (64B)** —
  адресация записи байтовая и перекрывает read-страницы; писать можно только выровненными
  28-слотовыми чанками от слота 0 (официалы всегда пишут весь массив с байта 0).
  last=1 на последнем кадре батча. Девайс молча отвергает неверные кадры (storage не меняется),
  восстановим; кира не наблюдался — только bootloader/OTA команды опасны.
- SIMPLE per-slot write (2026-12-23, из `_sendMagnetismInfoSimpleCMD`, 295b1b1f.js):
  `[0x65, PARAM, 0, SLOT, last, ...bytes]` — байт [2]=0 вместо 1 = одиночный слот
  ([2]=1 — страничный режим выше). Ширина значения: travel/deadzone = u16le
  `[lo,hi]`, KEYMODE = 1 байт, SNAP = 1 байт (индекс партнёра ≤127).
  used официально для всех per-key правок режимов. Клиент: setMagnetismSlotSimple.
- KEYMODE(7) — 1 БАЙТ/СЛОТ (не u16!): `_getMulitMagnetismCMD(7,2)` = 2 страницы по
  64 Б, `t[slot]` напрямую. Байт = (mode & 0x7f) | fire<<7; modes: 0 normal, 2 dks,
  3 mt, 4 tgl_hold, 5 tgl_dots, 7 snap. Клиент: getKeyModes()/KeyMode.
- SNAP pair (SOCD fast-stop): на оба ключа keymode=snap, snap[A]=B, snap[B]=A
  (per-slot simple writes, последний last=1). Распад = keymode→0 на оба (snap-байты
  остаются, режим ими управляет). Клиент: listSnapPairs/setSnapPair/clearSnapPair
  с read-back верификацией; UI-панель SOCD (создание: клик клавиша A → клавиша B).
- Все zero-page GET в magnetism принимаются как валидные (acceptZero) — пустые
  слоты реально нулевые; ретрай «девайс не ответил» для них ложный.
- Отладочный урок: после SET deвайс не отвечает — читать GET только после drain() буфера,
  иначе ловишь устаревшие ответы (ложные «повреждения», 741=0x02E5 — эхо запроса).
- Клиент: `AkkoClient.setMagnetismChunk/setMagnetismSlots` + `MagnetismMockTransport`
  (эмулятор побайтовой семантики, 4 теста) — 15/15 зелёные.

## Живой ход клавиши (input report 0x05) — РАЗОБРАН ИЗ ОФИЦИАЛОВ 2026-12-24
- Официальный режим называется «磁轴.模拟测试» (аналоговый тест). Включение:
  feature `[0x1B, on, 0,0,0,0,0, CKZ(BIT7)]` (FEA_CMD_SET_MAGNETISM_REPOR=27),
  после переключения нужен settle ~150 мс, иначе ближайший GET съедает эхо.
- Поток: input report **id 5** на hidraw1. Байты (payload БЕЗ id, как его отдаёт
  hidraw-чтение и `POST /input` моста): `[0] = 0x1B` — маркер команды,
  `[1..2] = u16le` ход в единицах шага, `мм = u16le / шаг-множитель`
  (fw 1298 → 200 → 0.005 мм), `[3]` = **индекс слота** движущейся клавиши.
- Раскадровка сверена по ДВУМ реализациям: `ry/main.pretty.js:152836` берёт
  `getMsg_asU8().slice(1,4)` (байт 0 — id репорта, дальше 0x1B и значение),
  `akko-cloud-v4 index.291e3a00.js` читает `value[2]` при множителе 10 и
  `(value[3]<<8|value[2])` иначе. Итог: при множителе 10 значение — один байт.
- **Индекс клавиши в репорте ЕСТЬ, это байт [3]** — ошибочный вывод «его нет»
  следовал из того, что официалы его не читают (они крутят прогресс выбранной
  клавиши). Живой захват 2026-12-24 закрыл вопрос: нажатия Escape / F1 / Digit3 /
  Digit6 дали в байтах [3] значения 0 / 6 / 19 / 37 — ровно слоты нашей карты
  keymap.json, и boot-репорт в те же моменты говорил 0x29 / 0x3A / 0x20 / 0x23
  за те же клавиши. Байты 4..30 во всех 226 кадрах нулевые.
- Следствие: аналог не нужно привязывать к «текущей выбранной» — он сам называет
  клавишу, и разрез переезжает на неё (то же правило «следуй за пальцем», что у
  пресс-репортов: не трогаем выбор, пока фокус в поле ввода).
- В покое клавиатура не шлёт ничего: стрим появляется только на движении клавиши.
  Значит «клавиша отпущена» нельзя вывести из нулевого репорта — клиент обязан
  парковать шток по таймауту тишины (watchdog 400 мс в редакторе).
- Побочный эффект: с включённым режимом клавиатура может не печатать, пока её не
  выключить (официальная подсказка). Поэтому страница гасит канал на `pagehide`
  keepalive-запросом (`sendFeatureFinal`), а выбор пользователя живёт в
  `localStorage['akko.live-travel']` и восстанавливается при переподключении.
- Подводный камень keepalive: запрос, уходящий вместе со страницей, не может
  сделать CORS-preflight. Через мост (другой origin) это значило, что «выключение»
  молча бросалось браузером. Лечится двумя слоями: `Content-Type: text/plain;charset=UTF-8`
  (запрос остаётся «простым», preflight не нужен) и `Access-Control-Max-Age: 600`
  на мосту (preflight с токеном берётся из кэша). Проверено логиом моста:
  `1b01` при включении -> `1b00` на pagehide -> `1b01` при следующем открытии.
  Playwright такой запрос не увидит вообще: их дописывает процесс браузера,
  поэтому мерить надо логом моста, а не route-перехватом.
- Мост помечает канал полем `kind`: `kbd` (usage page 0x07) — пресс-репорты,
  `vendor` (usage page >= 0xFF00) — аналог. kind обязателен: без него 31-байтовый
  репорт разбирается как NKR-bitmap и рисует фантомные нажатия (A + соседние).
- Клиент: `AkkoClient.setKeyMagnetismReport/releaseKeyMagnetismReport`,
  парсер `parseTravelReport` (отдаёт `{mm, slot}`), UI-контракт — `editor.liveTravel(mm)`.
- Ловушка декодера: пресс-репорты — это строго id 0 и id 1. Любую «длинную»
  репорту раньше трактовали как bitmap, и 31-байтовный аналог раскладывался в
  фантомные нажатия, которые красиво пересыпались клавишами при опускании и в
  обратную сторону при отпускании. Сейчас чужие id отбрасываются сразу.

## Карта слотов (slot ↔ клавиша) — РЕШЕНА из исходников Akko Cloud v4
- Индекс магнитного массива = **сырой индекс квада в `defaultMatrix` класса J8**
  (`ca6eb213.js`, модель `ry5088_akko_5075_us_tmr_3m_8k_8k_ry1049es`). Официалы строит
  `l=new Array(128)`, `l[findIndexInDefaultMatrix(original,index)]=n`, пустые квады
  уходят в прошивку нулями; `setMultiMagnetismInfo` пишет `ceil(128*2/56)=5` WRITE-страниц.
- Квад 4 байта: `[0,0,usage,0]` — обычный HID usage; `[3,0,233/234,0]` — consumer
  VolumeUp/VolumeDown (повороты ноба); `[10,14,0,0]` — нажатие ноба (键盘亮度3);
  `[13,2,1/2,0]` — LEDBIRINC/LEDBIRDEC. Всего **87 addressable слотов** в 128-позиционном
  массиве (пустые: 84, 93..95, 98..127), порядок — **столбцами матрицы**, НЕ row-major.
- Проверка: 82 keycap-слова из SVG-компонента 5075 (`4791d641.js`, `<g id="#Keycode"><rect/>`)
  сопоставлены usage'ами; usage-таблица взята из `{code,value,x,y,w,h}`-таблиц того же приложения.
- Итог: `src/device/keymap.json` (87 записей: slot, key, usage, knob, x/y/w/h, label),
  генератор `scripts/extract-keymap.py` (воспроизводимо из dist/js).
- Примеры (raw-индексы, пустые квады: 10, 23, 29, 35, 47, 53, 75, 84, 93..95, 98..127):
  Escape=0, Tab=2, LShift=4, Q=8, Space=41, Fn=65, F12=72, Delete=78, Enter=81,
  ArrowRight=89, VolUp=90, VolDn=91, KnobPress=92, LED+/−=96/97; полный список — в `keymap.json`.

## Подсветка (0x87 GET / 0x07 SET LEDPARAM, user picture 0x8c/0x0c)
**Цепочка наследования J8 (модель 3800): `J8 → i (ca6eb213.js) → t (295b1b1f.js)`** —
зеркалить надо семейство t+i, НЕ базовый класс 0b4a2403.js (это ДРУГОЕ семейство;
первая версия light.ts была снята с него и содержала неверные константы).
Семейные константы J8: **MAXSPEED=4** (унаследован от t; i/J8 не переопределяют;
3 — только у `u0 extends i`, ry5088_k0026), **DAZZLE=7, NORMAL=8** (i),
LightList — объект t на **26 эффектов** (0 LightOff, 1 AlwaysOn, 2 Breath, 3 Neon,
4 Wave, 5 Ripple, 6 Raindrop, 7 Snake, 8 PressAction, 9 Converage, 10 SineWave,
11 Kaleidoscope, 12 LineWave, **13 UserPicture**, 14 Laser, 15 CircleWave, 16 Dazzing,
17 RainDown, 18 Meteor, 19 PressActionOff, 20 MusicFollow3, 21 ScreenColor,
22 MusicFollow2, 23 Train, 24 FireWorks, 25 UserColor).
- GET-ответ: данные с байта 1 (cmd-эхо в [0]); ЧКЗ в GET отсутствует.
  [1]=эффект, [2]=MAXSPEED(4)-speed, [3]=bright, [4]=option<<4|mode, [5..7]=RGB.
- mode (младший ниббл [4]): **7=DAZZLE, 8=NORMAL** — RGB как есть; при 0..6 цвет
  ЗАМЕНИТЬ на COMMONCOLOR[mode] класса i: {0:red,1:green,2:blue,3:0xFFCC00,
  4:0x7700FF,5:0xFFFF00,6:white} (кроме MusicFollow2/3 — там RGB как есть и
  dazzle = mode==0). Белый на проводе = 0xFAFFFA (16449530) ⇄ 0xFFFFFF в UI.
- MusicFollow2/3 (22/20): dazzle→ниббл 0, normal→ниббл 4; LightUserPicture(13):
  byte4=option<<4 (схемы 1..5), RGB-байты на SET фиксированы 0/200/200;
  LightScreenColor(21): byte4=0. SET остальных: option<<4|(dazzle?7:8).
- **SET (0x07) — чексума BIT8 (байт [8]), не BIT7!** sendMsg(t, Bit8) в классе t.
- lightLayout модели 3800 = `ge` (index.js): 23 эффекта в порядке UI, maxValue=4
  (яркость 0..4), maxSpeed=4 (AlwaysOn/UserPicture/ScreenColor — 0), русские опции
  эффектов (Змейка: Зигзаг/Петля; Волна: null,null,Вниз,Вверх; Кольца: против/по
  ч.с.; Фейерверк: вправо/влево; UserPicture: схемы 1..5; MusicFollow2:
  upright/separate/intersect). В UI этой модели MusicFollow3 и UserColor НЕ входят.
  normalizeLightOption: невалидный option → первый ненулевой индекс.
- User picture, семейный формат (t._getLightPic/_setLightPic):
  GET `[8c, layer, 255, page]` ×6 страниц, ответ — чистые 64B RGB (3 байта/слот,
  итого 384B=128 слотов). SET `[0c, layer, 255, page, size, sizeHi]` + 56B данных
  с байта 8, 7 кадров, BIT7, без last; **size=56, кроме page6: 42/hi=1**
  (жёстко зашитая длина 126-клавищной раскладки 378B — аппаратно байты 378..383
  не перезаписываются). Клиент setLightPicBytes + read-back всего стора.
  UI: color-picker в редакторе клавиши, тумблер 🌡 Ход / 🎨 Картинка.
- Live-проверка: capture GET_LEDPARAM (`87 01 02 04 01 04 ff 00`…) = LightAlwaysOn(1),
  speed=3-2=1, bright=4, byte4=0x01 → option=0, mode=1 → COMMONCOLOR[1]=зелёный
  (перехват с реального устройства подтверждает семейные константы).
  Кодек: src/protocol/light.ts + LIGHT_LAYOUT; тесты tests/light.test.ts.
- **Карточка модели 3800 (index.js)**: travel 0.1–3.4 step 0.005 default 2;
  firePress/fireLift 0.005–2.5 (default fireLift 1.5); sleep 24/BT: 60..3600 c,
  deep BT 600..3600; knobKeyCodes AudioVolumeDown/Mute/Up; layer:4.

## Система (KBOPTION / SLEEPTIME / REPORT)
- **KBOPTION** SET 0x06 / GET 0x86 (класс t): GET-ответ: [1]=system (0 win,1 mac,
  2 ios,3 android), [2]=fnIndex, [3]=win-lock (防误触), [4]=RTStab raw (>5 → 0,
  иначе ×25 мс), [5]=WASD↔стрелки. SET: `[06, 0, fnIndex, lock, RTStab/25, wasd]`
  BIT7 — system не пишет. Capture GET_KBOPTION: все нули + ЧКЗ 0x79 в [7] (эхо-форма).
- **SLEEPTIME** SET 0x12 / GET 0x92: u16le ×4 по офсетам **8/10/12/14** =
  time_bt, time_24g, deep_bt, deep_24 (секунды). Capture 0x92 с USB — нули
  (спящие параметры wireless-домена); capture 0x91 (debounce) понёс данные
  {120,120,780,780} — подозреван пайплайн ответов; проверять живьём.
  Карточка 3800: sleep 60..3600, deep 600..3600.
- **REPORT** SET 0x03 / GET 0x83: enum в [2]: 0=8k,1=4k,2=2k,3=1k,4=500,5=250,6=125.
  Прежний `GET_BATTERY=0x83` был ошибкой — в семействе НЕТ battery; capture
  `83 00 00...` = 8000 Гц. Смена частоты может переподключить HID — клиент
  возвращает false при неудачном read-back, не бросает.
- UI панель «Система»: частота (применить), win-lock, WASD↔стрелки, RT-стабильность
  0/25..125, таймеры сна (24Г/BT 1..60 мин, deep BT 10..60); write+read-back.
- В семействе нет getBattery/debounce-в-классе; debounce 0x91 только raw-геттер.

## Следующие шаги
- [x] Дамп GET_* (0x82 profile) — см. ниже этапы.
- [x] Реверс формата MAGNETISM_BY_ARR (0x65/0xE5) — закрыт (этот файл, секции выше).
- [x] Карта слотов — закрыта (секция выше).
- [x] input report 0x05: включить live-ход — закрыт (секция «Живой ход клавиши»).
## Прошивка (USB, класс kd + upgrade_usb; исследовано 2026-12-23)
Пакет с сервера: API `/get_fw_version` -> zip (firmwareFile.bin = main MCU,
firmwareRF/Nordic/Oled/Mled/Flash/Wh6051f — прочие чипы). Наш scope: только
main MCU через USB, файл выбирает человек на своей машине (не зависим от бэкенда Akko).
1. **Boot**: feature `[0x7F, 85, 170, 85, 170, 0, 0, BIT7]` (SET_BOOTLOADER +
   магия 55 AA 55 AA) -> устройство переинициализируется в boot-режим.
   `findBootDevice` ищет устройство с тем же VID/PID/usage/usagePage, что в
   реестре; точный boot PID для 3800 не подтверждён (для wh6051f: 0x4353/0x8000).
2. **Старт**: `[0xBA, 0xC0, u16le packetCount, u32le payloadLen]` BIT7, retry
   10x1с. Payload = файл **без первых 20480 байт** (offset для USB в t-классе;
   RF = 65536). packetCount = ceil(payloadLen / 64).
3. **Данные**: сырые 64-байтные чанки payload через sendFeature **без**
   контрольной суммы (Qt.None), по 64 Б.
4. **Проверка**: `[0xBA, 0xC2, u16le packetCount, u32le byteSum, u32le payloadLen]`
   (byteSum — просто сумма байтов payload, не CRC), ответ [4]===85 (0x55).
Риск: прерывание на шаге 2-3 = кирпич до восстановления через boot-режим;
двойные подтверждения в UI обязательны. ЖИВОЕ ПОДТВЕРЖДЕНИЕ НУЖНО.

- [ ] OTA: разбор 0x7F/0x30/0x31 + iot_manager (sled db, "HID Update Filters").

## Приёмник 2.4G `38ee:0000` — радио-реле (ПОДТВЕРЖДЕНО на живом железе 2026-12-26)
- Перечисляется как `38ee:0000` "Akko 2.4G Wireless Keyboard", 2 HID-интерфейса:
  int0 = consumer(0x0c/1)+мышь(0x01/2)+vendor 0xffff/usage1 (без feature —
  HIDIOCSFEATURE → EPERM/NotAllowedError), int1 = vendor 0xffff/usage2, 64B
  feature — тот же командный интерфейс, что у провода, но это РЕЛЕ, не плата.
- Напрямую `GET_INFOR` в int1: запись проходит, GET возвращает **нули вечно**
  (буфер не чем менять — клавиатурный ответ по воздуху не мостится без танца).
- Танец реле (из класса Dongle официального Akko Cloud, воспроизведено probe'ом):
  - `[0xF7]` статус: `d[0]==1` canRead, `d[1]` батарея %, `d[3]==0` клавa онлайн,
    `d[5]==1` canSend, `d[6]` тип (1=клава, 2=мышь, 3=оба), `d[8]` RF-boot.
  - перед КАЖДОЙ записью FEA: дождаться canSend (F7, до 5× по 100мс) → `[0xF6,10]`
    (маршрут реле на клавиатуру; 5=мышь, 13=освободить) → запись команды;
  - перед КАЖДЫМ чтением ответа: дождаться canRead → `[0xFC]` («забираю буфер») → GET.
  - F6/FC/F7 — feature-отчёты с обнулённым телом; чексумма в d[7] не мешает.
- После танца `GET_INFOR` отвечает байт-в-байт как провод: `8f d80e0000 … 12 05`,
  `GET_PROFILE` → `84 … 7b`. То есть весь FEA-протокол поверх реле работает как есть.
- F7 после отправки команды кратковременно `canRead:0,canSend:0` (радио занято) —
  перечитывать циклом, как в официальном клиенте.
- В драйвере реализовано в `WebHidTransport` (флаг `isDongle` по `38ee:0000`),
  тесты: `tests/transport.test.ts` «2.4G receiver relay».

