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
- [ ] 2.2 Per-key actuation / RT: карта слот↔клавиша (defaultMatrix 3800), SVG 5075, редактор
      поверх setMagnetismSlots (diff+read-back), окраска по значению; батарея 0%→«—»
- [ ] SOCD /Advanced key settings
- [ ] Keymap + слои (+ knob)
- [ ] Макросы
- [ ] Подсветка (per-key RGB, эффекты)
- [ ] Системные настройки (polling rate, sleep, win-lock...)
- Проверка: тесты на mock + ручная на железе

## Этап 3 — Firmware update
- [ ] Найти OTA-эндпоинты/формат пакетов (asar-аналог: dist/js + helper'ы)
- [ ] Показ версии, дабл-подтверждения, прогресс, recovery-путь
- Гейт: не писать flash-код без подтверждённого формата пакетов

## Этап 4 — Дизайн и доставка
- [ ] Дизайн-токены, темы, пустые/ошибочные состояния, адаптив
- [ ] udev-правило + README (Linux/Chrome)
- [ ] CI + деплой на Pages, лицензия, дисклеймер

## Риск-лист
- Протокол зашит в Rust-бинарь → зависимость от live-захвата (главный риск, снимается usbmon)
- OTA может требовать сервер Akko / подписанные пакеты
- BT из WebHID недоступен → конфиг wired/2.4G
- Публичный деплой: ответственность за чужие клавиатуры (бэкап конфига, дисклеймер)
