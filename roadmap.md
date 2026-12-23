# Roadmap — akko-webdriver

Цель: веб-драйвер (TypeScript + Vite + WebHID, Chromium) для полной конфигурации
Akko 5075 V5 TMR (id 3800, 0x3151:0x5030, платформа Rongyuan RY5088/RY1049):
per-key actuation/RT, SOCD, keymap/слои, макросы, подсветка, системные настройки,
firmware update. Дизайн — тёмный дашборд (Wooting Hub-стиль) с живой SVG-клавиатурой.
Деплой на Pages. Разработка — на ноутбуке с клавиатурой.

## Этап 0 — Разведка протокола
- [x] Понимание задачи: scope (паритет с Akko Cloud v4 + FW), стек, дизайн, доставка
- [x] Собраны официальные стеки: hubx/AULA (530 JS), rongyuan (бандлы MonsGeek/Akko)
- [x] Распакован Akko Cloud v4 372.2.35 (research/akko-cloud-v4, JS без обфускации)
- [x] Твоя модель в базе: `ry5088_akko_5075_us_tmr_3m_8k_8k_ry1049es`, vid 0x3151 pid 0x5030,
      magnetism, 4 слоя, ход 0.1–3.3 мм шаг 0.001, свитчи/knob
- [x] Выяснено: протокол в Rust-менеджере (grpc-web SendMsg), не в JS приложения
- [x] WebIOT-нитка: web-драйверы Rongyuan говорят с локальным хелпером grpc-web :3814; протокол ЦЕЛИКОМ в JS бандле (helper=транспорт)
- [x] Отпечаток железа (на сервере): 38ee:0001, 3 HID-интерфейса, config=hidraw2 (feature 64B без ID), udev-правило установлено
- [x] Живой зонд: GET_INFOR→model 3800; чексумма BIT7 подтверждена (capture в research/PROTOCOL.md)
- [x] research/PROTOCOL.md (транспорт, идентификация, таблица команд 133, чексуммы)
- [ ] Read-only дампы GET_* (profile/keymatrix/magnetism) → векторы для тестов этапа 1
- [x] Реверс GET per-key RT: 0xE5 `[cmd,param,1,page]` → u16le×32, страницы p0..p3 (128 слотов)
- [x] Версия прошивки decode: fwVersion=d[7]|d[8]<<8=1298 → шаг-множитель 200 → 0.005мм (round-trip live)
- [x] Реверс SET_MAGNETISM_BY_ARR (0x65): `[65,param,1,page,last,0,0,ckz]+56B u16×28`,
      запись 28-слотовыми чанками (byte-offset); live round-trip 2026-12-22: write→read→restore == снапшот

## Этап 1 — Библиотека протокола (TS)
- [x] `src/protocol`: checksum (BIT7/8), client (retry), GET-команды; 8 тестов vitest на реальных captures
- [x] `src/transport`: WebHID-реализация + `MockTransport` (проигрывает captures)
- [x] `scripts/probe.py` — read-only CLI-проверка железа (живые байты == captures == тесты)
- [x] `index.html`+`src/main.ts` — страница подключения (затравка UI этапа 2)
- Проверка: pnpm test=0 lint=0 build=0
- [x] Магнитные SET: `setMagnetismChunk` (28 слотов, BIT7) + `setMagnetismSlots` (diff-write)
      + `MagnetismMockTransport` (эмулятор побайтовой семантики); тесты 15/15
- [ ] (на этапе 2) SET-команды: keymap/lighting — по одной, с проверкой на железе

## Этап 2 — Фичи в UI
- [x] 2.0 протокол per-key RT (чтение+запись) — фундамент редактора (этапы 1.1–1.2)
- [x] 2.1 Подключение + device info — ПРОГНАНО В БРАУЗЕРЕ (Chromium 159/Mac): 3800/v1298/шаг 0.005;
      ключевой фикт: метод чтения = receiveFeatureReport (НЕ getFeatureReport!)
- [x] 2.2a Карта слот↔клавиша: слот = raw-индекс квада defaultMatrix класса J8 (ca6eb213.js),
      87 addressable слотов, порядок — столбцами матрицы; `src/device/keymap.json` +
      `scripts/extract-keymap.py` (SVG-геометрия из 4791d641.js); тесты-якоря в model.test.ts
- [x] 2.2b UI дашборда: SVG-клавиатура (реальный layout 5075 + knob), клик по клавише →
      редактор (актуация/отпускание/RT-вниз/RT-вверх, шаг 0.005 мм), окраска клавиш по актуации,
      diff-write через setMagnetismSlots + read-back verification, кнопка «на все клавиши»;
      28/28 тестов, lint/tsc/build = 0
- [x] 2.2c-чтение: проверено в браузере (Chromium/Mac): «Подключено», 4 параметра прочитаны,
      значения реальные (400/20), якоря подтверждены (слот 80 = \| usage 0x31); фиксы: убрать
      мёртвый $('workspace'), raw-индикация слайдеров, подпись ноба
- [x] 2.2c-запись: «Применить» проверено живьём (\, актуация раньше срабатывает, возврат ок);
      добавлена кнопка «Сброс» (клавиша → 2.00/2.00/0.10/0.10 тем же путём с read-back)
- [x] SOCD /Advanced key settings — Snap-пары: KEYMODE(7)=1байт/слот (fire|mode, snap=7),
      SNAP(9)=u16 индекс партнёра; SIMPLE per-slot write [65,param,0,slot,last,...];
      listSnapPairs/setSnapPair/clearSnapPair + read-back; UI-панель (клик A→B, список, убрать);
      mock width-aware (keymode u8/travel u16), 6 тестов snap + acceptZero для magnetism-GET
- [ ] Keymap + слои (+ knob)
- [ ] Макросы
- [x] Подсветка — эффекты/скорость/яркость/color/dazzle: кодек light.ts (mirror official),
      GET 0x87/SET 0x07 (BIT8!), option-color override, white=0xFAFFFA, user picture read (0x8c);
      панель #light (эффект select, слайдеры, color, dazzle, Применить); 10 тестов на capture
- [x] СЕМЕЙНЫЙ FIX подсветки (2.6): J8→i→t (не base!). MAXSPEED=3, DAZZLE=7/NORMAL=8,
      LightList 26 эфф. (UserPicture=13,MusicFollow2=22), COMMONCOLOR i; LIGHT_LAYOUT (ge,
      23 эфф. + опции); picture формат [8c,layer,255,page]×6 / [0c,layer,255,page,size,hi]
      (page6 size=42 → байты 378..383 нe пишутся); travel max 3.4, RT 0.005..2.5
- [x] per-key RGB (запись user picture 0x0c) + окраска SVG по картинке: setLightPicBytes
      (7 кадров, family-заголовок +56B, BIT7, read-back), mock picture,
      color-picker в редакторе, тумблер 🌡 Ход / 🎨 Картинка
- [x] Системные настройки: KBOPTION (win-lock/WASD-swap/RT-стаб 0..125), sleep 0x12/0x92
      (u16le@8/10/12/14), report rate 0x03/0x83 (enum 0..6=8k..125; GET_BATTERY был ошибкой);
      write+read-back; панель #system; 0x83→⚡частота в шапке; 6 тестов (53/53)
- Проверка: тесты на mock + ручная на железе

## Этап 3 — Firmware update
- [ ] Найти OTA-эндпоинты/формат пакетов (asar-аналог: dist/js + helper'ы)
- [ ] Показ версии, дабл-подтверждения, прогресс, recovery-путь
- Гейт: не писать flash-код без подтверждённого формата пакетов

## Этап 4 — Дизайн и доставка
- [x] UI-доводка раунд А (фонд): ui-review/run-2 — axe 0, hscroll 0, tiny/small 0,
      reduced-motion+contrast; демо-режим ?demo=1, референсы research/design/
- [x] UI-доводка раунд Б (вкладки Ход/SOCD/Подсветка/Система + sticky-клавиатура,
      run-3 без регрессий)
- [x] UI-доводка раунд В (heat-легенда, RT-индикаторы, токены; run-4 чистый)
- [x] Косметика: русские sleep-подписи, h1 в одну строку, подпись RT-точки (run-5 чистый)
- [x] Макросы (0x0B/0x8B): кодек + вкладка «Макросы», слоты 0–49 лениво; 64/64, run-6 чистый
- [x] Keymap/layers (0x09/0x89): чтение 512 Б/слой, per-slot quad + read-back,
      вкладка «Раскладка» (key/forbidden/macro); 70/70, run-7 чистый
- [x] Живые проверки (hidraw, scripts/live-write-check.py 7/7): макросы (write+clear, пустой=0xFF), keymap, snap, подсветка, система, report rate — 2026-12-23; семейство t (KBOPTION 9/137, sleep 17/145, keymatrix 10/138)
- [x] Этап 3 — прошивка USB (boot 0x7F, BA C0/C2, чанки 64Б); UI с двойным подтверждением
- [x] Этап 4 — доставка: README, GitHub Actions (lint/test/build), wrangler.toml.
      CI зелёный (run 51117381570). Репозиторий в SHA-256 — CI делает ручной
      checkout с --object-format=sha256. Осталось вручную: создать проект
      Cloudflare Pages (сборка `pnpm build`, вывод `dist`)
- [x] Система перегруппирована в секции (49ed4f1), живая анимация
      нажатий из HID 0x07 inputreport (декодер + тест, фильтрация по
      reportId коллекций 0x07); доставка репортов браузером — проверить
      на Mac при живом подключении. CI 51169520807 зелёный
- [x] Полировка по замечаниям (41dd074): 3D-клавиши двумя частями +
      анимация нажатия по указателю (press() API готов к input-репортам),
      диаграмма свитча-сечение, раскладка: источник кликом (без списка
      из 80), макросы в 2 колонки, focus-visible акцент, max-width 1600;
      3.4 мм — подтверждено бандлом (travelSetting max 3.4), CI 51165085125 зелёный
- [x] Дизайн «Приборная панель» (BRIEF.md) — заменён референс-редизайном
      MONSGEEK-класса: оболочка nav/инспектор/дек (03ed3cc), 3D-клавиатура
      (8f34302), редактор-деск (472df87); CI зелёные, run-15..17 чистые
      клавиатура-испытуемый, модули 01–07, состояния; run-13 чистый,
      CI 51139451810 зелёный
- [ ] Живые проверки в браузере (WebHID): HID-анимация нажатий, прошивка (boot VID/PID)
- [ ] Дизайн-токены, темы, пустые/ошибочные состояния, адаптив
- [ ] udev-правило + README (Linux/Chrome)
- [ ] CI + деплой на Pages, лицензия, дисклеймер

## Риск-лист
- Протокол зашит в Rust-бинарь → зависимость от live-захвата (главный риск, снимается usbmon)
- OTA может требовать сервер Akko / подписанные пакеты
- BT из WebHID недоступен → конфиг wired/2.4G
- Публичный деплой: ответственность за чужие клавиатуры (бэкап конфига, дисклеймер)
